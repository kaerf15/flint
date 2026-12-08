import { buildMime, newMessageId } from "../mail/compose";
import { EwsAccountSync } from "../mail/ews";
import { deleteDraftByUid, replaceDraft } from "../mail/send";
import { AccountSync } from "../mail/sync/accountSync";
import { logger } from "../log";
import type { DraftMeta } from "../store";
import type { ServiceContext } from "./context";
import { draftMimeInput } from "./compose-mime";

const log = logger("service.drafts");

/** SPEC section 3: the server Drafts copy is replaced at most every 10 seconds while a draft is being edited. */
export const SERVER_DRAFT_DELAY_MS = 10_000;

export type ServerDrafts = {
  /** Marks the draft as edited; its server copy is refreshed once the delay passes. */
  touch(draftId: number): void;
  /** Waits for a running upload, cancels a pending one and removes the server copy. Call before deleting the local row. */
  remove(draftId: number): Promise<void>;
  /** Uploads now (tests, shutdown). */
  flush(draftId: number): Promise<void>;
  /** Uploads every pending draft now, bounded by a short timeout so shutdown never hangs offline. */
  flushAll(timeoutMs?: number): Promise<void>;
};

export function createServerDrafts(ctx: ServiceContext, delayMs: number = SERVER_DRAFT_DELAY_MS): ServerDrafts {
  const { store } = ctx;
  const timers = new Map<number, NodeJS.Timeout>();
  const running = new Map<number, Promise<void>>();
  /** Tracks EWS ItemIds for server drafts uploaded during this session (no schema migration required). */
  const ewsDraftItems = new Map<number, string>();

  const isBlank = (d: { to: unknown[]; cc: unknown[]; bcc: unknown[]; subject: string; html: string; attachments: unknown[] }): boolean =>
    d.to.length + d.cc.length + d.bcc.length + d.attachments.length === 0 && !d.subject.trim() && !d.html.replace(/<[^>]*>/g, "").trim();

  function findEwsDraftItemId(accountId: string, folderId: number | null, draftId: number, meta: DraftMeta): string | null {
    const cached = ewsDraftItems.get(draftId);
    if (cached) return cached;
    if (folderId !== null && meta.serverUid !== null) {
      const byUid = store.findByFolderUid(folderId, meta.serverUid);
      if (byUid?.gmMsgid) return byUid.gmMsgid;
    }
    if (meta.serverMessageId) {
      const hit = store.findByMessageId(accountId, meta.serverMessageId).find((m) => m.draft && m.gmMsgid);
      if (hit?.gmMsgid) return hit.gmMsgid;
    }
    return null;
  }

  /** The replaced copy is gone from the server; drop the local mirror of it now so the Drafts view never lists both until the next sync. */
  function dropReplacedCopy(accountId: string, folderId: number, previous: DraftMeta, newUid: number | null): void {
    const stale = [
      ...(previous.serverMessageId ? store.findByMessageId(accountId, previous.serverMessageId) : []),
      ...(previous.serverUid !== null ? [store.findByFolderUid(folderId, previous.serverUid)] : []),
    ].filter((m): m is NonNullable<typeof m> => m !== null && m.draft && !(m.folderId === folderId && m.uid === newUid));
    const threads = new Set<number>();
    for (const folder of new Set(stale.map((m) => m.folderId))) {
      for (const id of store.removeUids(folder, stale.filter((m) => m.folderId === folder).map((m) => m.uid))) threads.add(id);
    }
    if (threads.size) ctx.emit({ type: "mail_changed", accountId, threadIds: [...threads] });
  }

  async function upload(draftId: number): Promise<void> {
    const draft = store.getDraft(draftId);
    if (!draft || isBlank(draft)) return;
    const account = store.getAccount(draft.accountId);
    if (!account) return;
    const sync = ctx.syncs.get(account.id);
    try {
      const input = draftMimeInput(store, draft, account, false);
      const messageId = newMessageId(draft.from);
      const mime = await buildMime({ ...input, messageId, keepBcc: true, date: new Date(ctx.now()) });

      if (sync instanceof EwsAccountSync) {
        const folder = store.getFolderByRole(account.id, "drafts");
        const meta = store.getDraftMeta(draftId);
        const prevItemId = findEwsDraftItemId(account.id, folder?.id ?? null, draftId, meta);
        const client = await sync.getClient();
        const newItemId = await client.saveMimeToFolder(mime, "drafts");
        if (store.getDraft(draftId)) {
          if (newItemId) ewsDraftItems.set(draftId, newItemId);
          store.setDraftMeta(draftId, { serverUid: null, serverMessageId: messageId });
          if (prevItemId) await client.deleteItems([prevItemId], true).catch((e: Error) => log.warn("old Exchange draft not removed", { reason: e.message }));
          if (folder) dropReplacedCopy(account.id, folder.id, meta, null);
        } else if (newItemId) {
          await client.deleteItems([newItemId], true).catch(() => undefined);
        }
        return;
      }

      if (!(sync instanceof AccountSync)) return;
      const folder = store.ensureFolderByRole(account.id, "drafts");
      const meta = store.getDraftMeta(draftId);
      const uid = await replaceDraft(sync, folder.path, meta.serverUid, mime);
      if (store.getDraft(draftId)) {
        store.setDraftMeta(draftId, { serverUid: uid, serverMessageId: messageId });
        dropReplacedCopy(account.id, folder.id, meta, uid);
      }
      else if (uid !== null) await deleteDraftByUid(sync, folder.path, uid);
    } catch (error) {
      log.warn("could not save a draft to the server", { draftId, reason: (error as Error).message });
    }
  }

  function start(draftId: number): Promise<void> {
    const job = upload(draftId).finally(() => { running.delete(draftId); });
    running.set(draftId, job);
    return job;
  }

  return {
    touch(draftId) {
      if (timers.has(draftId)) return;
      const timer = setTimeout(() => {
        timers.delete(draftId);
        const previous = running.get(draftId) ?? Promise.resolve();
        void previous.then(() => start(draftId));
      }, delayMs);
      timer.unref();
      timers.set(draftId, timer);
    },

    async flush(draftId) {
      const timer = timers.get(draftId);
      if (timer) { clearTimeout(timer); timers.delete(draftId); }
      await (running.get(draftId) ?? Promise.resolve());
      await start(draftId);
    },

    async flushAll(timeoutMs = 2_500) {
      const pendingIds = [...timers.keys()];
      for (const id of pendingIds) {
        const timer = timers.get(id);
        if (timer) clearTimeout(timer);
        timers.delete(id);
      }
      const jobs = [
        ...running.values(),
        ...pendingIds.map((id) => (running.get(id) ?? Promise.resolve()).then(() => start(id))),
      ];
      if (jobs.length === 0) return;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled(jobs),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); timer.unref?.(); }),
      ]);
      if (timer) clearTimeout(timer);
    },

    async remove(draftId) {
      const timer = timers.get(draftId);
      if (timer) { clearTimeout(timer); timers.delete(draftId); }
      await (running.get(draftId) ?? Promise.resolve());
      const draft = store.getDraft(draftId);
      if (!draft) { ewsDraftItems.delete(draftId); return; }
      const meta = store.getDraftMeta(draftId);
      try {
        const folder = store.getFolderByRole(draft.accountId, "drafts");
        const sync = ctx.syncs.get(draft.accountId);
        if (sync instanceof EwsAccountSync) {
          const itemId = findEwsDraftItemId(draft.accountId, folder?.id ?? null, draftId, meta);
          ewsDraftItems.delete(draftId);
          if (itemId) {
            const client = await sync.getClient();
            await client.deleteItems([itemId], true);
            if (folder) dropReplacedCopy(draft.accountId, folder.id, meta, null);
          }
          return;
        }
        if (meta.serverUid !== null && folder && sync instanceof AccountSync) {
          await deleteDraftByUid(sync, folder.path, meta.serverUid);
        }
      } catch (error) {
        log.warn("could not remove a draft from the server", { draftId, reason: (error as Error).message });
      }
    },
  };
}
