import { z } from "zod";
import type { FlintApi } from "../api";
import { FlintError, type AccountId } from "../types";
import { inverseFlagged, inverseMove, inverseSeen } from "./actionOps";
import { blockedApi } from "./blocked";
import { categoriesApi } from "./categories";
import type { ServiceContext } from "./context";
import { ensureRoleFolders } from "./roleFolders";
import { unsubscribe } from "./unsubscribe";

export type ActionsApi = Pick<FlintApi,
  "markRead" | "setPinned" | "archive" | "trash" | "deleteForever" | "emptyTrash" | "markSpam" | "moveToFolder" | "moveToInbox" | "snooze" | "unsnooze" |
  "setMuted" | "setCategory" | "undo" | "unsubscribe" | "blockSender" | "unblockSender" | "listBlocked">;

const threadIds = z.array(z.number().int().positive()).max(5000);

export function actionsApi(ctx: ServiceContext): ActionsApi {
  const { store } = ctx;
  const run = ctx.optimistic.run;
  const move = inverseMove(store);
  const categories = categoriesApi(ctx);

  async function purgeLocations(locs: ReturnType<typeof store.getThreadMessageLocations>): Promise<{ deleted: number }> {
    if (locs.length === 0) return { deleted: 0 };

    const byAccount = new Map<AccountId, typeof locs>();
    for (const loc of locs) {
      const list = byAccount.get(loc.accountId);
      if (list) list.push(loc);
      else byAccount.set(loc.accountId, [loc]);
    }

    const failedIds = new Set<number>();
    const errors: string[] = [];
    for (const [accountId, group] of byAccount) {
      try {
        const report = await ctx.syncs.get(accountId).actions.deleteForever(group);
        for (const id of report.failedMessageIds) failedIds.add(id);
        for (const err of report.errors) errors.push(err.message);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        for (const loc of group) failedIds.add(loc.messageRowId);
      }
    }

    const succeeded = locs.filter((l) => !failedIds.has(l.messageRowId));
    if (succeeded.length > 0) {
      const touched = new Set(store.purgeMessages(succeeded.map((l) => l.messageRowId)));
      const threadsByAccount = new Map<AccountId, Set<number>>();
      for (const loc of succeeded) {
        if (!touched.has(loc.threadId)) continue;
        let set = threadsByAccount.get(loc.accountId);
        if (!set) threadsByAccount.set(loc.accountId, (set = new Set()));
        set.add(loc.threadId);
      }
      for (const [accountId, ids] of threadsByAccount) {
        ctx.emit({ type: "mail_changed", accountId, threadIds: [...ids] });
      }
    }

    if (failedIds.size > 0) {
      const first = errors[0] ?? "Could not permanently delete all messages on the server.";
      throw new FlintError("network", `${first}${succeeded.length > 0 ? ` (${succeeded.length} deleted, ${failedIds.size} failed)` : ""}`);
    }
    return { deleted: succeeded.length };
  }

  return {
    async markRead(ids, read) {
      const t = threadIds.parse(ids);
      return run({ label: read ? "标为已读" : "标为未读", local: () => store.markRead(t, read), server: (a, l) => a.setSeen(l, read), op: { kind: "seen", arg: read }, inverse: inverseSeen });
    },

    async setPinned(ids, pinned) {
      const t = threadIds.parse(ids);
      return run({ label: pinned ? "星标" : "取消星标", local: () => store.setPinned(t, pinned), server: (a, l) => a.setFlagged(l, pinned), op: { kind: "flagged", arg: pinned }, inverse: inverseFlagged });
    },

    async archive(ids) {
      const t = threadIds.parse(ids);
      return run({ label: "归档", local: () => store.moveThreads(t, { kind: "archive" }), server: (a, l) => a.archive(l), op: { kind: "archive" }, inverse: move });
    },

    async trash(ids) {
      const t = threadIds.parse(ids);
      ensureRoleFolders(ctx, t, "trash");
      return run({ label: "移至已删除", local: () => store.moveThreads(t, { kind: "trash" }), server: (a, l) => a.trash(l), op: { kind: "trash" }, inverse: move });
    },

    async deleteForever(ids) {
      const t = threadIds.parse(ids);
      if (t.length === 0) return { deleted: 0 };
      return purgeLocations(store.getThreadMessageLocations(t));
    },

    async emptyTrash(accountId) {
      if (accountId !== undefined && !store.getAccount(accountId)) {
        throw new FlintError("not_found", "That account no longer exists.");
      }
      return purgeLocations(store.getTrashMessageLocations(accountId));
    },

    async markSpam(ids, spam) {
      const t = threadIds.parse(ids);
      if (spam) ensureRoleFolders(ctx, t, "spam");
      return run(spam
        ? { label: "标为垃圾邮件", local: () => store.moveThreads(t, { kind: "spam" }), server: (a, l) => a.spam(l), op: { kind: "spam" }, inverse: move }
        : { label: "移出垃圾邮件", local: () => store.moveThreads(t, { kind: "inbox" }), server: (a, l) => a.unspam(l), op: { kind: "unspam" }, inverse: move });
    },

    async moveToFolder(ids, folderId) {
      const t = threadIds.parse(ids);
      return run({ label: "移动邮件", local: () => store.moveThreads(t, { kind: "folder", folderId }), server: (a, l) => a.moveToFolder(l, folderId), op: { kind: "move_folder", arg: folderId }, inverse: move });
    },

    async moveToInbox(ids) {
      const t = threadIds.parse(ids);
      return run({ label: "移回收件箱", local: () => store.moveThreads(t, { kind: "inbox" }), server: (a, l) => a.moveToInbox(l), op: { kind: "move_inbox" }, inverse: move });
    },

    async snooze(ids, until) {
      const t = threadIds.parse(ids);
      const out = await run({ label: "稍后提醒", local: () => store.snooze(t, z.number().int().positive().parse(until)) });
      ctx.scheduler.poke();
      return out;
    },

    async unsnooze(ids) {
      const t = threadIds.parse(ids);
      const out = await run({ label: "取消稍后提醒", local: () => store.unsnooze(t) });
      ctx.scheduler.poke();
      return out;
    },

    async setMuted(ids, muted) {
      const t = threadIds.parse(ids);
      return run({ label: muted ? "静音" : "取消静音", local: () => store.setMuted(t, muted) });
    },

    async undo(token) {
      try {
        await ctx.optimistic.undo(token);
      } catch (err) {
        categories.forget(token);
        throw err;
      }
      categories.onUndo(token);
      ctx.scheduler.poke();
    },

    setCategory: categories.api.setCategory,

    unsubscribe: (messageId) => unsubscribe(ctx, messageId),
    ...blockedApi(ctx),
  };
}
