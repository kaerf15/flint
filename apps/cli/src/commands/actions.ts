import { FlintError } from "@flint/core/types";
import { emit, parseId, parseIds, plural, resolveAccountId, type CliClient, type Ctx } from "../ctx";
import { formatFull, parseFuture } from "../time";

type Verb = { past: string; run(c: CliClient, ids: number[]): Promise<{ undoToken: string }> };

export const VERBS: Record<string, Verb> = {
  archive: { past: "Archived", run: (c, ids) => c.archive(ids) },
  trash: { past: "Moved to trash:", run: (c, ids) => c.trash(ids) },
  pin: { past: "Pinned", run: (c, ids) => c.setPinned(ids, true) },
  unpin: { past: "Unpinned", run: (c, ids) => c.setPinned(ids, false) },
  "mark-read": { past: "Marked read:", run: (c, ids) => c.markRead(ids, true) },
  unread: { past: "Marked unread:", run: (c, ids) => c.markRead(ids, false) },
  spam: { past: "Marked as spam:", run: (c, ids) => c.markSpam(ids, true) },
  mute: { past: "Muted", run: (c, ids) => c.setMuted(ids, true) },
  unmute: { past: "Unmuted", run: (c, ids) => c.setMuted(ids, false) },
  unsnooze: { past: "Unsnoozed", run: (c, ids) => c.unsnooze(ids) },
};

/** Appends the undo hint to a result line. */
export const withUndo = (line: string, undoToken: string): string => `${line} Undo: flint undo ${undoToken}`;

export async function act(ctx: Ctx, verb: string, idsRaw: string[]): Promise<void> {
  const v = VERBS[verb];
  if (!v) throw new FlintError("internal", `Unknown action ${verb}.`);
  const ids = parseIds(idsRaw);
  const r = await v.run(ctx.client, ids);
  if (verb === "trash") {
    emit(
      ctx,
      { ...r, threadIds: ids, permanent: false, freesQuota: false },
      () => withUndo(
        `Moved ${plural(ids.length, "thread")} to Trash (recoverable; does NOT free mailbox quota — use "flint delete-forever --yes" or "flint empty-trash --yes" to permanently erase).`,
        r.undoToken,
      ),
    );
    return;
  }
  emit(ctx, { ...r, threadIds: ids }, () => withUndo(`${v.past} ${plural(ids.length, "thread")}.`, r.undoToken));
}

export async function snooze(ctx: Ctx, idRaw: string, when: string): Promise<void> {
  const id = parseId(idRaw);
  const until = parseFuture(when, ctx.now);
  const r = await ctx.client.snooze([id], until);
  emit(ctx, { ...r, threadIds: [id], until }, () => withUndo(`Snoozed thread ${id} until ${formatFull(until)}.`, r.undoToken));
}

export async function move(ctx: Ctx, idRaw: string, folder: string): Promise<void> {
  const id = parseId(idRaw);
  const thread = await ctx.client.getThread(id);
  const want = folder.toLowerCase();
  if (want === "inbox") {
    const r = await ctx.client.moveToInbox([id]);
    return emit(ctx, { ...r, threadIds: [id] }, () => withUndo(`Moved thread ${id} to the inbox.`, r.undoToken));
  }
  const folders = await ctx.client.listFolders(thread.accountId);
  const hit = folders.find((f) => f.name.toLowerCase() === want || f.path.toLowerCase() === want || f.role === want);
  if (!hit) {
    throw new FlintError("not_found", `No folder "${folder}" in this account. Folders: ${folders.map((f) => f.name).join(", ") || "none"}.`);
  }
  const r = await ctx.client.moveToFolder([id], hit.id);
  emit(ctx, { ...r, threadIds: [id], folder: hit.name }, () => withUndo(`Moved thread ${id} to ${hit.name}.`, r.undoToken));
}

const CATEGORIES = ["people", "notifications", "newsletters"] as const;

/** flint categorize <threadId> <people|notifications|newsletters> [--sender] */
export async function categorize(ctx: Ctx, idRaw: string, categoryRaw: string, opts: { sender?: boolean }): Promise<void> {
  const id = parseId(idRaw);
  const category = CATEGORIES.find((c) => c === categoryRaw.toLowerCase());
  if (!category) throw new FlintError("invalid", `Category must be one of: ${CATEGORIES.join(", ")}.`);
  const r = await ctx.client.setCategory([id], category, opts.sender ? { sender: true } : undefined);
  const tail = opts.sender ? " Mail from the same sender goes there from now on." : "";
  emit(ctx, { ...r, threadIds: [id], category }, () => withUndo(`Moved thread ${id} to ${category}.${tail}`, r.undoToken));
}

export async function deleteForever(ctx: Ctx, idsRaw: string[], opts: { yes?: boolean }): Promise<void> {
  const ids = parseIds(idsRaw);
  if (!opts.yes) {
    throw new FlintError("invalid", `Permanently deleting ${plural(ids.length, "thread")} cannot be undone. Re-run with --yes to confirm.`);
  }
  const r = await ctx.client.deleteForever(ids);
  emit(ctx, { ...r, threadIds: ids, permanent: true }, (res) => `Permanently deleted ${plural(res.deleted, "message")} from ${plural(ids.length, "thread")}.`);
}

export async function emptyTrash(ctx: Ctx, opts: { account?: string; yes?: boolean }): Promise<void> {
  if (!opts.yes) {
    throw new FlintError("invalid", "Emptying Trash permanently deletes mail and cannot be undone. Re-run with --yes to confirm.");
  }
  const accountId = await resolveAccountId(ctx, opts.account);
  const r = await ctx.client.emptyTrash(accountId);
  emit(ctx, { ...r, accountId: accountId ?? null, permanent: true }, (res) =>
    res.deleted > 0 ? `Emptied Trash: permanently deleted ${plural(res.deleted, "message")}.` : "Trash is already empty.",
  );
}
