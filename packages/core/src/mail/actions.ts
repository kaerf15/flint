import type { Store } from "../store";
import type { MessageLocation } from "../store/types";
import { FlintError, type AccountId, type FolderId, type MailboxRole } from "../types";
import { logger } from "../log";
import type { ImapFlow } from "imapflow";
import { withMailbox, type ImapRunner } from "./runner";

const log = logger("mail.actions");

export type ActionError = { op: string; messageRowId: number; folderPath: string; uid: number; message: string };
export type ActionReport = {
  ok: boolean;
  errors: ActionError[];
  /** Messages whose server operation failed. The service restores their threads from the action snapshot. */
  failedMessageIds: number[];
};

type Group = { folderId: FolderId; path: string; locs: MessageLocation[] };
type Target = { id: FolderId; path: string };

const GMAIL_INBOX_LABEL = "\\Inbox";
export const ACTION_BATCH_SIZE = 100;
const DEFAULT_RETRY_DELAY_MS = 750;
const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Compresses a list of numeric UIDs into an RFC 3501 sequence set (e.g. [1,2,3,7,8,10] -> "1:3,7:8,10"). */
export function formatUidSet(uids: readonly number[]): string {
  if (uids.length === 0) return "";
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0]!;
  let prev = start;
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]!;
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? String(start) : `${start}:${prev}`);
      start = cur;
      prev = cur;
    }
  }
  ranges.push(start === prev ? String(start) : `${start}:${prev}`);
  return ranges.join(",");
}

export function chunkLocations<T>(items: readonly T[], size = ACTION_BATCH_SIZE): T[][] {
  if (items.length === 0) return [];
  const step = Math.max(1, size);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += step) out.push(items.slice(i, i + step));
  return out;
}

function groupByFolder(locs: MessageLocation[]): Group[] {
  const map = new Map<FolderId, Group>();
  for (const loc of locs) {
    const g = map.get(loc.folderId) ?? { folderId: loc.folderId, path: loc.folderPath, locs: [] };
    g.locs.push(loc);
    map.set(loc.folderId, g);
  }
  return [...map.values()];
}

const uidSet = (g: Group): string => formatUidSet(g.locs.map((l) => l.uid));
const isGmail = (l: MessageLocation): boolean => l.provider === "gmail";
const inTrashOrSpam = (l: MessageLocation): boolean => l.folderRole === "trash" || l.folderRole === "spam";
const staysPut = (l: MessageLocation): boolean => l.folderRole === "sent" || l.folderRole === "drafts";

export type ServerActionsLike = Pick<
  ServerActions,
  "setSeen" | "setFlagged" | "setAnswered" | "archive" | "trash" | "deleteForever" | "spam" | "unspam" | "moveToInbox" | "moveToFolder"
>;

export type ServerActionsOptions = {
  batchSize?: number;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Executes thread actions on the server for the messages the store reports in ActionResult.locations.
 * Work is batched per source folder in bounded chunks using compressed UID ranges, with one automatic retry
 * on transient refusal. Failures are returned per message; nothing throws for a server error.
 */
export class ServerActions {
  readonly #batchSize: number;
  readonly #retryDelayMs: number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly store: Store,
    private readonly accountId: AccountId,
    private readonly runner: ImapRunner,
    options: ServerActionsOptions = {},
  ) {
    this.#batchSize = Math.max(1, options.batchSize ?? ACTION_BATCH_SIZE);
    this.#retryDelayMs = Math.max(0, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
    this.#sleep = options.sleep ?? defaultSleep;
  }

  setSeen(locs: MessageLocation[], seen: boolean): Promise<ActionReport> {
    return this.#flag(locs, "\\Seen", seen, "setSeen");
  }

  setFlagged(locs: MessageLocation[], flagged: boolean): Promise<ActionReport> {
    return this.#flag(locs, "\\Flagged", flagged, "setFlagged");
  }

  setAnswered(locs: MessageLocation[]): Promise<ActionReport> {
    return this.#flag(locs, "\\Answered", true, "setAnswered");
  }

  /** Gmail removes the Inbox label; other servers MOVE to the Archive folder, created when missing. */
  async archive(locs: MessageLocation[]): Promise<ActionReport> {
    const errors: ActionError[] = [];
    const gmail = locs.filter(isGmail);
    const generic = locs.filter((l) => !isGmail(l) && !staysPut(l) && l.folderRole !== "archive");
    await this.#each(groupByFolder(gmail.filter((l) => !inTrashOrSpam(l))), "archive", errors, (c, g) =>
      c.messageFlagsRemove(uidSet(g), [GMAIL_INBOX_LABEL], { uid: true, useLabels: true }));
    await this.#restoreFromTrash(gmail.filter(inTrashOrSpam), null, "archive", errors);
    if (generic.length) {
      const target = this.#roleTarget(generic[0]!.accountId, "archive", errors, generic, "archive");
      if (target) await this.#move(generic, target, "archive", errors);
    }
    return report(errors);
  }

  async trash(locs: MessageLocation[]): Promise<ActionReport> {
    return this.#toRole(locs.filter((l) => l.folderRole !== "trash"), "trash");
  }

  /**
   * Permanently expunges messages from the server. Generic IMAP expunges directly in each source folder;
   * Gmail expunges directly in Trash/Spam and moves other mail to Trash first before expunging.
   */
  async deleteForever(locs: MessageLocation[]): Promise<ActionReport> {
    const errors: ActionError[] = [];
    const gmailDirect = locs.filter((l) => isGmail(l) && inTrashOrSpam(l));
    const gmailOther = locs.filter((l) => isGmail(l) && !inTrashOrSpam(l));
    const generic = locs.filter((l) => !isGmail(l));

    await this.#each(groupByFolder([...gmailDirect, ...generic]), "deleteForever", errors, (c, g) =>
      c.messageDelete(uidSet(g), { uid: true }));

    if (gmailOther.length) {
      const target = this.#roleTarget(gmailOther[0]!.accountId, "trash", errors, gmailOther, "deleteForever");
      if (target) {
        for (const g of groupByFolder(gmailOther)) {
          if (g.locs.some((l) => l.accountId !== this.accountId)) {
            pushAll(errors, g.locs, "deleteForever", "That message belongs to another account.");
            continue;
          }
          for (const locs of chunkLocations(g.locs, this.#batchSize)) {
            const batch: Group = { ...g, locs };
            try {
              const res = await this.#runWithRetry("deleteForever", g.path, () =>
                this.runner.run((c) => withMailbox(c, g.path, () => moveCreating(c, uidSet(batch), target.path))),
              );
              const movedUids = res?.uidMap ? [...res.uidMap.values()] : [];
              if (movedUids.length === 0) throw new Error("Gmail moved the message to Trash but did not report its new UID.");
              const movedSet = formatUidSet(movedUids);
              const delRes = await this.#runWithRetry("deleteForever", target.path, () =>
                this.runner.run((c) => withMailbox(c, target.path, () => c.messageDelete(movedSet, { uid: true }))),
              );
              if (delRes === false) throw new Error("Gmail refused to expunge the message from Trash.");
            } catch (error) {
              const message = (error as Error).message || "The server refused to delete the message permanently.";
              log.warn("gmail permanent delete failed", { folder: g.path, reason: message });
              pushAll(errors, locs, "deleteForever", message);
            }
          }
        }
      }
    }
    return report(errors);
  }

  async spam(locs: MessageLocation[]): Promise<ActionReport> {
    return this.#toRole(locs.filter((l) => l.folderRole !== "spam"), "spam");
  }

  /** Not spam: back to the inbox. */
  unspam(locs: MessageLocation[]): Promise<ActionReport> {
    return this.moveToInbox(locs);
  }

  async moveToInbox(locs: MessageLocation[]): Promise<ActionReport> {
    const errors: ActionError[] = [];
    const gmail = locs.filter(isGmail);
    const inAllMail = gmail.filter((l) => l.folderRole !== "trash" && l.folderRole !== "spam");
    const inTrashOrSpam = gmail.filter((l) => l.folderRole === "trash" || l.folderRole === "spam");
    await this.#each(groupByFolder(inAllMail), "moveToInbox", errors, (c, g) => c.messageFlagsAdd(uidSet(g), [GMAIL_INBOX_LABEL], { uid: true, useLabels: true }));
    // Gmail copies mail out of Trash and Spam into INBOX; the next sync reconciles the location.
    await this.#each(groupByFolder(inTrashOrSpam), "moveToInbox", errors, async (c, g) => { await c.messageMove(uidSet(g), "INBOX", { uid: true }); return true; });
    const generic = locs.filter((l) => !isGmail(l) && !staysPut(l) && l.folderRole !== "inbox");
    if (generic.length) {
      const target = this.#roleTarget(generic[0]!.accountId, "inbox", errors, generic, "moveToInbox");
      if (target) await this.#move(generic, target, "moveToInbox", errors);
    }
    return report(errors);
  }

  async moveToFolder(locs: MessageLocation[], folderId: FolderId): Promise<ActionReport> {
    const errors: ActionError[] = [];
    const folder = this.store.getFolder(folderId);
    if (!folder) return failAll(locs, "moveToFolder", "That folder no longer exists.");
    if (folder.role === "trash" || folder.role === "spam") return this.#toRole(locs, folder.role);
    if (folder.role === "archive" || folder.role === "all") return this.archive(locs);
    if (folder.role === "inbox") return this.moveToInbox(locs);
    const gmail = locs.filter(isGmail);
    await this.#restoreFromTrash(gmail.filter(inTrashOrSpam), folder.path, "moveToFolder", errors);
    // A Gmail label: apply it and take the message out of the inbox.
    await this.#each(groupByFolder(gmail.filter((l) => !inTrashOrSpam(l))), "moveToFolder", errors, async (c, g) => {
      await c.messageFlagsAdd(uidSet(g), [folder.path], { uid: true, useLabels: true });
      return c.messageFlagsRemove(uidSet(g), [GMAIL_INBOX_LABEL], { uid: true, useLabels: true });
    });
    const generic = locs.filter((l) => !isGmail(l) && !staysPut(l));
    await this.#move(generic, { id: folder.id, path: folder.path }, "moveToFolder", errors);
    return report(errors);
  }

  // ---- internals

  /**
   * Gmail keeps trashed and spam mail out of All Mail, so labels cannot be edited in place. Move it to the inbox,
   * then (using the new UIDs) add the target label and drop \\Inbox. Failing to learn the new UIDs is reported, never
   * swallowed: the mail is then safe in the inbox but not where the caller asked.
   */
  async #restoreFromTrash(locs: MessageLocation[], label: string | null, op: string, errors: ActionError[]): Promise<void> {
    for (const g of groupByFolder(locs)) {
      if (g.locs.some((l) => l.accountId !== this.accountId)) {
        pushAll(errors, g.locs, op, "That message belongs to another account.");
        continue;
      }
      for (const chunk of chunkLocations(g.locs, this.#batchSize)) {
        const batch: Group = { ...g, locs: chunk };
        try {
          // Two separate lock scopes: imapflow queues mailbox locks, so INBOX cannot be opened while Trash is held.
          const res = await this.#runWithRetry(op, g.path, () =>
            this.runner.run((c) => withMailbox(c, g.path, () => c.messageMove(uidSet(batch), "INBOX", { uid: true }))),
          );
          if (!res || !res.uidMap || res.uidMap.size === 0) throw new Error("The server restored the message to the inbox but did not report where it went.");
          const moved = formatUidSet([...res.uidMap.values()]);
          await this.#runWithRetry(op, "INBOX", () =>
            this.runner.run((c) => withMailbox(c, "INBOX", async () => {
              if (label) await c.messageFlagsAdd(moved, [label], { uid: true, useLabels: true });
              await c.messageFlagsRemove(moved, [GMAIL_INBOX_LABEL], { uid: true, useLabels: true });
            })),
          );
        } catch (error) {
          const message = (error as Error).message || "The server refused the change.";
          log.warn("restore from trash failed", { op, folder: g.path, reason: message });
          pushAll(errors, chunk, op, message);
        }
      }
    }
  }

  async #toRole(locs: MessageLocation[], role: "trash" | "spam"): Promise<ActionReport> {
    const errors: ActionError[] = [];
    if (locs.length === 0) return report(errors);
    const target = this.#roleTarget(locs[0]!.accountId, role, errors, locs, role);
    if (target) await this.#move(locs, target, role, errors);
    return report(errors);
  }

  #roleTarget(accountId: AccountId, role: MailboxRole, errors: ActionError[], locs: MessageLocation[], op: string): Target | null {
    try {
      const folder = this.store.ensureFolderByRole(accountId, role);
      return { id: folder.id, path: folder.path };
    } catch (error) {
      pushAll(errors, locs, op, error instanceof FlintError ? error.message : `No ${role} folder.`);
      return null;
    }
  }

  async #move(locs: MessageLocation[], target: Target, op: string, errors: ActionError[]): Promise<void> {
    const groups = groupByFolder(locs.filter((l) => l.folderId !== target.id));
    await this.#each(groups, op, errors, async (c, g) => {
      const res = await moveCreating(c, uidSet(g), target.path);
      if (res && res.uidMap) {
        for (const loc of g.locs) {
          const newUid = res.uidMap.get(loc.uid);
          if (newUid !== undefined) this.store.relocateMessage(loc.messageRowId, target.id, newUid);
        }
      }
      return true;
    });
  }

  async #flag(locs: MessageLocation[], flag: string, on: boolean, op: string): Promise<ActionReport> {
    const errors: ActionError[] = [];
    await this.#each(groupByFolder(locs), op, errors, (c, g) =>
      on ? c.messageFlagsAdd(uidSet(g), [flag], { uid: true }) : c.messageFlagsRemove(uidSet(g), [flag], { uid: true }));
    return report(errors);
  }

  async #each(groups: Group[], op: string, errors: ActionError[], fn: (c: ImapFlow, g: Group) => Promise<unknown>): Promise<void> {
    for (const g of groups) {
      if (g.locs.some((l) => l.accountId !== this.accountId)) {
        pushAll(errors, g.locs, op, "That message belongs to another account.");
        continue;
      }
      for (const locs of chunkLocations(g.locs, this.#batchSize)) {
        const batch: Group = { ...g, locs };
        try {
          await this.#runWithRetry(op, g.path, async () => {
            const result = await this.runner.run((c) => withMailbox(c, g.path, () => fn(c, batch)));
            if (result === false) throw new Error("The server refused the change.");
          });
        } catch (error) {
          const message = (error as Error).message || "The server refused the change.";
          log.warn("server action failed", { op, folder: g.path, reason: message });
          pushAll(errors, locs, op, message);
        }
      }
    }
  }

  /** Runs an IMAP chunk operation once, retrying once after a short backoff on transient refusal/failure. */
  async #runWithRetry<T>(op: string, folder: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      log.warn("server action chunk failed, retrying once", { op, folder, reason: (error as Error).message });
      if (this.#retryDelayMs > 0) await this.#sleep(this.#retryDelayMs);
      return await fn();
    }
  }
}

/** MOVE to a folder. When the server refuses, create the folder (it may not exist yet) and try once more. */
async function moveCreating(c: ImapFlow, uids: string, path: string): Promise<Exclude<Awaited<ReturnType<ImapFlow["messageMove"]>>, false>> {
  const attempt = async () => c.messageMove(uids, path, { uid: true }).catch(() => false as const);
  const first = await attempt();
  if (first) return first;
  await c.mailboxCreate(path).catch(() => undefined);
  const second = await attempt();
  if (second) return second;
  throw new Error("The server refused to move the message.");
}

function pushAll(errors: ActionError[], locs: MessageLocation[], op: string, message: string): void {
  for (const l of locs) errors.push({ op, messageRowId: l.messageRowId, folderPath: l.folderPath, uid: l.uid, message });
}

function report(errors: ActionError[]): ActionReport {
  return { ok: errors.length === 0, errors, failedMessageIds: [...new Set(errors.map((e) => e.messageRowId))] };
}

function failAll(locs: MessageLocation[], op: string, message: string): ActionReport {
  const errors: ActionError[] = [];
  pushAll(errors, locs, op, message);
  return report(errors);
}
