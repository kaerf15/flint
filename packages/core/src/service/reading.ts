import { z } from "zod";
import type { FlintApi } from "../api";
import { logger } from "../log";
import { FlintError, type MessageRowId, type MessageView, type ThreadId, type ThreadQuery } from "../types";
import { exportMessage, openAttachment, saveAttachment } from "./attachments";
import type { ServiceContext } from "./context";
import { hasOlderOnServer } from "./historyFolders";
import { allowImages } from "./imagePolicy";
import { badgeFor, scanThreadOnOpen } from "./codes";
import { chipsForThreads, ensureInvitesFor, withInvite } from "./invites-read";
import { toMessageView, viewEnv } from "./messageView";

const log = logger("service.reading");

export type ReadingApi = Pick<FlintApi,
  "getSidebar" | "listThreads" | "getThread" | "getMessage" | "allowRemoteImages" | "listFolders" | "createFolder" |
  "saveAttachment" | "openAttachment" | "exportMessage" | "suggestContacts" | "listContacts" | "saveContact" | "deleteContact">;

/** How long opening a thread waits for missing bodies before showing what it has. */
export const BODY_WAIT_MS = 1_500;

const id = z.number().int().positive();

export function readingApi(ctx: ServiceContext): ReadingApi {
  const { store } = ctx;
  const syncedFolders = new Set<number>();

  /** First time a user folder is opened its mail is not local yet: pull it, then list. */
  async function syncUserFolderOnce(query: ThreadQuery): Promise<void> {
    if (query.view !== "folder" || query.folderId === undefined) return;
    const folder = store.getFolder(query.folderId);
    if (!folder || folder.role !== null || syncedFolders.has(folder.id)) return;
    if (store.getFolderSyncState(folder.id).lastSyncAt !== null) return;
    syncedFolders.add(folder.id);
    try {
      await ctx.syncs.get(folder.accountId).syncFolderNow(folder.id);
    } catch (error) {
      syncedFolders.delete(folder.id);
      log.warn("could not sync a folder on first open", { folderId: folder.id, reason: (error as Error).message });
    }
  }

  /**
   * The thread with the bodies it needs. Agents get every message in the thread; the desktop reader only eagerly
   * fetches the messages shown expanded on open (newest + newest unread) so collapsed older messages never flood the server
   * and are fetched on demand via getMessage() when clicked. Sync emits mail_changed only when a body lands.
   */
  async function loadThread(threadId: ThreadId) {
    const first = store.getThreadRows(threadId);
    if (!first) throw new FlintError("not_found", "That conversation no longer exists.");
    let missing: MessageRowId[];
    if (ctx.caller()) {
      missing = first.messages.filter((m) => !m.bodyLoaded).map((m) => m.id).reverse();
    } else {
      const want = new Set<MessageRowId>();
      const last = first.messages.at(-1);
      if (last && !last.bodyLoaded) want.add(last.id);
      const newestUnread = [...first.messages].reverse().find((m) => !m.seen);
      if (newestUnread && !newestUnread.bodyLoaded) want.add(newestUnread.id);
      missing = [...want];
    }
    if (missing.length === 0) return first;
    const fetching = ctx.ensureBodies(missing);
    if (ctx.caller()) {
      await fetching;
    } else {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        fetching,
        new Promise<void>((resolve) => { timer = setTimeout(resolve, BODY_WAIT_MS); timer.unref(); }),
      ]);
      clearTimeout(timer);
      fetching.catch(() => undefined);
    }
    return store.getThreadRows(threadId) ?? first;
  }

  async function messageView(messageId: MessageRowId) {
    const row = store.getMessage(messageId);
    if (!row) throw new FlintError("not_found", "That message no longer exists.");
    if (!row.bodyLoaded) await ctx.ensureBodies([messageId]);
    const rows = store.getThreadRows(row.threadId);
    const stored = rows?.messages.find((m) => m.id === messageId);
    if (!stored) throw new FlintError("not_found", "That message no longer exists.");
    const view = toMessageView(viewEnv(store, ctx.getSettings()), stored, stored.flagged);
    await ensureInvitesFor(ctx, [view]);
    return withInvite(ctx, withBadge(view));
  }

  /** Adds the message's unexpired verification code, when it has one. */
  function withBadge(view: MessageView): MessageView {
    const verificationCode = badgeFor(ctx, { messageId: view.id });
    return verificationCode ? { ...view, verificationCode } : view;
  }

  return {
    async getSidebar() {
      const data = store.getSidebarData(ctx.now());
      return {
        counts: data.counts,
        accounts: data.accounts.map((a) => ({ ...a, sync: ctx.syncs.status(a.account.id) })),
      };
    },

    async listThreads(query) {
      await syncUserFolderOnce(query);
      const listed = store.listThreads(query, ctx.now());
      const chips = chipsForThreads(ctx, listed.items.map((t) => t.id));
      const page = {
        ...listed,
        items: listed.items.map((t) => {
          const verificationCode = badgeFor(ctx, { threadId: t.id });
          const invite = chips.get(t.id);
          return { ...t, ...(verificationCode ? { verificationCode } : {}), ...(invite ? { invite } : {}) };
        }),
      };
      return page.nextCursor ? page : { ...page, olderOnServer: hasOlderOnServer(store, query) };
    },

    async getThread(threadId) {
      id.parse(threadId);
      const rows = await loadThread(threadId);
      scanThreadOnOpen(ctx, threadId);
      const env = viewEnv(store, ctx.getSettings());
      const views = rows.messages.map((m) => toMessageView(env, m));
      await ensureInvitesFor(ctx, views);
      return {
        id: rows.id,
        accountId: rows.accountId,
        subject: rows.subject,
        category: rows.category,
        pinned: rows.pinned,
        muted: rows.muted,
        snoozedUntil: rows.snoozedUntil,
        messages: views.map((v) => withInvite(ctx, withBadge(v))),
        draftIds: rows.draftIds,
        outgoing: rows.outgoing,
      };
    },

    async getMessage(messageId) {
      return messageView(messageId);
    },

    async allowRemoteImages(messageId, always) {
      const row = store.getMessage(messageId);
      if (!row) throw new FlintError("not_found", "That message no longer exists.");
      allowImages(store, messageId, row.from, always);
      ctx.emit({ type: "mail_changed", accountId: row.accountId, threadIds: [row.threadId] });
      return messageView(messageId);
    },

    async listFolders(accountId) {
      store.requireAccount(accountId);
      return store.listFolders(accountId);
    },

    async createFolder(accountId, name) {
      store.requireAccount(accountId);
      return ctx.syncs.get(accountId).createFolder(name);
    },

    saveAttachment: (attachmentId, path) => saveAttachment(ctx, attachmentId, path),
    openAttachment: (attachmentId) => openAttachment(ctx, attachmentId),
    exportMessage: (messageId, path) => exportMessage(ctx, messageId, path),

    async suggestContacts(prefix, limit) {
      return store.suggestContacts(prefix, limit);
    },

    async listContacts(query, limit) {
      return store.listContacts(query, limit);
    },

    async saveContact(input) {
      const saved = store.saveContact(input);
      ctx.emit({ type: "contacts_changed" });
      return saved;
    },

    async deleteContact(email) {
      store.deleteContact(email);
      ctx.emit({ type: "contacts_changed" });
    },
  };
}
