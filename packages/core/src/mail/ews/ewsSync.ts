import { simpleParser } from "mailparser";
import { decodeIcs, isCalendarAttachment, MAX_ICS_BYTES, ownAddressesOf, parseAndStore } from "../../calendar/capture";
import { logger } from "../../log";
import { inTargets, type ParsedSearch } from "../../search";
import type { Store } from "../../store";
import type { IngestAttachment, IngestMessage } from "../../store/types";
import { FlintError, type Account, type AccountId, type AccountQuota, type Folder, type FlintEvent, type MailboxRole, type SyncStatus, type ThreadId } from "../../types";
import type { MailAuth } from "../connect";
import { attachmentPath, readCached, writeCached } from "../sync/attachments";
import type { Batch } from "../sync/folderSync";
import type { BackfillResult } from "../sync/history";
import { applyOutcomeActions, newMailEvents } from "../sync/outcomes";
import { EwsServerActions } from "./actions";
import { EwsClient, EwsError, resolveEwsUrl, type EwsAttachmentMeta, type EwsMessageHeader } from "./client";

const log = logger("mail.ews.sync");
const DAY = 24 * 60 * 60 * 1000;
const ROLE_ORDER: MailboxRole[] = ["inbox", "drafts", "sent", "archive", "spam", "trash"];
const MAX_SYNCSTATE_WALK_PAGES = 12; // Up to ~6,144 items for initial SyncState baseline.
const INITIAL_FOLDER_LIMIT = 150;
const PREFETCH_BODIES = 15;
const AUTH_RETRIES = 3;

const isAuthError = (e: unknown): boolean => e instanceof FlintError && e.code === "auth";
const isNetworkError = (e: unknown): boolean => e instanceof FlintError && e.code === "network";

export type EwsAccountSyncOptions = {
  store: Store;
  accountId: AccountId;
  getAuth: () => Promise<MailAuth>;
  emit: (event: FlintEvent) => void;
  dataDir: string;
  now?: () => number;
  createClient?: (account: Account, auth: MailAuth) => EwsClient;
  pollMs?: number;
  getPollMs?: () => number;
  inboxPollMs?: number;
  backoff?: { minMs: number; maxMs: number };
};

function toIngestAttachments(list: EwsAttachmentMeta[]): IngestAttachment[] {
  return list.map((a) => ({
    part: a.id,
    filename: a.filename,
    contentType: a.contentType,
    size: a.size,
    contentId: a.contentId,
    inline: a.inline,
  }));
}

function headerToIngest(h: EwsMessageHeader, uid: number): IngestMessage {
  return {
    uid,
    gmMsgid: h.itemId,
    gmThrid: null,
    messageId: h.messageId,
    inReplyTo: h.inReplyTo,
    references: h.references,
    subject: h.subject,
    from: h.from,
    to: h.to,
    cc: h.cc,
    bcc: h.bcc,
    replyTo: h.replyTo,
    date: h.date,
    flags: { seen: h.seen, flagged: h.flagged, answered: h.answered, draft: h.draft },
    size: h.size,
    hasAttachments: h.hasAttachments,
    headers: h.headers,
    attachments: toIngestAttachments(h.attachments),
  };
}

/** Translates Flint's parsed search query into an Exchange AQS QueryString. */
export function buildEwsQueryString(parsed: ParsedSearch): string | null {
  const parts: string[] = [];
  const quote = (s: string) => (s.includes(" ") ? `"${s.replace(/"/g, "")}"` : s);
  for (const t of parsed.terms) {
    if (!t.text.trim()) continue;
    const token = t.phrase || t.text.includes(" ") ? `"${t.text.replace(/"/g, "")}"` : t.text;
    parts.push(t.negated ? `NOT ${token}` : token);
  }
  for (const f of parsed.from) parts.push(`${f.negated ? "NOT " : ""}from:${quote(f.value)}`);
  for (const t of parsed.to) parts.push(`${t.negated ? "NOT " : ""}to:${quote(t.value)}`);
  for (const c of parsed.cc) parts.push(`${c.negated ? "NOT " : ""}cc:${quote(c.value)}`);
  for (const s of parsed.subject) parts.push(`${s.negated ? "NOT " : ""}subject:${quote(s.value)}`);
  if (parsed.hasAttachment === true) parts.push("hasattachment:true");
  else if (parsed.hasAttachment === false) parts.push("hasattachment:false");
  if (parsed.unread === true) parts.push("isread:false");
  else if (parsed.unread === false) parts.push("isread:true");
  if (parsed.after) parts.push(`received>=${new Date(parsed.after).toISOString().slice(0, 10)}`);
  if (parsed.before) parts.push(`received<${new Date(parsed.before).toISOString().slice(0, 10)}`);
  const q = parts.join(" ").trim();
  return q || null;
}

/**
 * Keeps an Exchange EWS account's local store synchronized with Exchange Server:
 * folder discovery, initial window sync, incremental SyncFolderItems deltas,
 * on-demand bodies/attachments/raw MIME, history backfill, and server search.
 */
export class EwsAccountSync {
  readonly #o: EwsAccountSyncOptions;
  readonly #now: () => number;
  #status: SyncStatus;
  #stopped = true;
  #closing = false;
  #loop: Promise<void> | null = null;
  #wakeResolve: (() => void) | null = null;
  #stopResolve: (() => void) | null = null;
  #pendingWake = false;
  #resumed = false;
  #cycle: Promise<void> = Promise.resolve();
  #activeSync: Promise<void> | null = null;
  #inboxPollTimer: ReturnType<typeof setInterval> | null = null;
  #inboxFastRunning = false;
  #client: { key: string; client: EwsClient } | null = null;
  readonly #bodyFetches = new Map<number, Promise<void>>();
  readonly actions: EwsServerActions;

  constructor(options: EwsAccountSyncOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#status = { accountId: options.accountId, state: "idle" };
    this.actions = new EwsServerActions(options.store, options.accountId, () => this.getClient());
  }

  status(): SyncStatus {
    return this.#status;
  }

  async getQuota(): Promise<{ server: AccountQuota["server"]; serverNote?: string }> {
    return { server: null, serverNote: "Exchange EWS does not expose mailbox quota via IMAP QUOTA." };
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#closing = false;
    this.#loop = this.#runLoop();
  }

  resume(): void {
    if (this.#stopped) return;
    this.#resumed = true;
    this.#wake();
  }

  /** Triggers a lightweight INBOX-only incremental delta pull if this account is running. */
  pokeInbox(): void {
    if (this.#stopped || this.#inboxFastRunning || this.#activeSync) return;
    this.#inboxFastRunning = true;
    const run = this.#cycle.catch(() => undefined).then(() => this.#syncInboxFast());
    this.#cycle = run;
    void run.finally(() => { this.#inboxFastRunning = false; });
  }

  refreshSchedule(): void {
    if (this.#stopped) return;
    if (this.#effectivePollMs() <= 0) {
      this.#clearInboxPoll();
    } else {
      this.#ensureInboxPoll();
    }
    this.#wake();
  }

  resetConnection(): void {
    this.#closeClient();
  }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#closing = true;
    this.#clearInboxPoll();
    this.#closeClient();
    this.#wake();
    this.#stopResolve?.();
    await this.#loop?.catch(() => undefined);
    this.#loop = null;
  }

  syncNow(): Promise<void> {
    if (this.#activeSync) return this.#activeSync;
    const next = this.#cycle.catch(() => undefined).then(() => this.#syncCycle());
    this.#cycle = next;
    this.#activeSync = next;
    const clear = (): void => {
      if (this.#activeSync === next) this.#activeSync = null;
    };
    next.then(clear, clear);
    return next;
  }

  async syncFolderNow(folderId: number): Promise<void> {
    const folder = this.#o.store.requireFolder(folderId);
    const client = await this.getClient();
    const batches: Batch[] = [];
    await this.#syncOneFolder(client, folder, batches);
    await this.#afterBatches(batches);
  }

  async loadOlder(folderIds: number[], batch = 100): Promise<BackfillResult> {
    const { store, accountId } = this.#o;
    const client = await this.getClient();
    const total: BackfillResult = { loaded: 0, hasMore: false };
    const batches: Batch[] = [];

    for (const id of folderIds) {
      const folder = store.requireFolder(id);
      let offset = store.countInFolder(folder.id);
      let folderMore = false;
      // Advance at most 3 pages if earlier searchServer hits overlapped the current offset.
      for (let attempt = 0; attempt < 3; attempt++) {
        const found = await client.findItems(folder.path, { offset, limit: batch });
        const newIds = found.itemIds.filter((itemId) => !store.findByRemoteId(accountId, itemId));
        const remaining = Math.max(0, found.totalCount - (offset + found.itemIds.length));
        folderMore = !found.includesLastItem && remaining > 0;
        if (newIds.length > 0) {
          const headers = await client.getItemHeaders(newIds);
          const ingestItems = this.#headersToIngest(folder.id, headers);
          const outcomes = store.ingestMessages(accountId, folder.id, ingestItems, { evaluate: false, now: this.#now() });
          batches.push({ folder, items: ingestItems, outcomes, structures: new Map(), evaluated: false });
          total.loaded += ingestItems.length;
          this.#emitChanged(outcomes.map((o) => o.threadId));
          store.setFolderSyncState(folder.id, { syncedMinUid: folderMore ? remaining + 1 : 1 });
          break;
        }
        store.setFolderSyncState(folder.id, { syncedMinUid: folderMore ? remaining + 1 : 1 });
        if (!folderMore || found.itemIds.length === 0) break;
        offset = found.nextOffset;
      }
      total.hasMore = total.hasMore || folderMore;
    }

    await this.#afterBatches(batches);
    return total;
  }

  async searchServer(parsed: ParsedSearch): Promise<{ found: number; added: number }> {
    const { store, accountId } = this.#o;
    const queryString = buildEwsQueryString(parsed);
    if (!queryString) return { found: 0, added: 0 };
    const client = await this.getClient();
    const { roles, names } = inTargets(parsed);
    const allFolders = store.listFolders(accountId);
    const folders = roles.length || names.length
      ? allFolders.filter((f) => (f.role !== null && roles.includes(f.role)) || names.includes(f.name.toLowerCase()))
      : allFolders.filter((f) => f.role === "inbox" || f.role === "sent" || f.role === "archive" || f.role === null);
    const total = { found: 0, added: 0 };

    for (const folder of folders) {
      const res = await client.findItems(folder.path, { offset: 0, limit: 50, queryString });
      total.found += res.itemIds.length;
      const missing = res.itemIds.filter((id) => !store.findByRemoteId(accountId, id));
      if (missing.length === 0) continue;
      const headers = await client.getItemHeaders(missing);
      const items = this.#headersToIngest(folder.id, headers);
      const outcomes = store.ingestMessages(accountId, folder.id, items, { evaluate: false, now: this.#now() });
      total.added += outcomes.filter((o) => o.isNew).length;
      this.#emitChanged(outcomes.map((o) => o.threadId));
    }

    return total;
  }

  async refreshHeaders(targets: { folderId: number; folderPath: string; uids: number[] }[]): Promise<number> {
    const { store } = this.#o;
    const client = await this.getClient();
    let updated = 0;
    for (const t of targets) {
      const itemIds: { uid: number; itemId: string }[] = [];
      for (const uid of t.uids) {
        const m = store.findByFolderUid(t.folderId, uid);
        // EWS stores its ItemId in the shared gmMsgid column.
        if (m?.gmMsgid) itemIds.push({ uid: m.uid, itemId: m.gmMsgid });
      }
      if (itemIds.length === 0) continue;
      const headers = await client.getItemHeaders(itemIds.map((x) => x.itemId));
      const byId = new Map(headers.map((h) => [h.itemId, h]));
      const patches: { uid: number; headers: Record<string, string> }[] = [];
      for (const { uid, itemId } of itemIds) {
        const h = byId.get(itemId);
        if (h && Object.keys(h.headers).length > 0) patches.push({ uid, headers: h.headers });
      }
      if (patches.length > 0) updated += store.mergeHeaders(t.folderId, patches);
    }
    return updated;
  }

  fetchBody(messageRowId: number): Promise<void> {
    const existing = this.#bodyFetches.get(messageRowId);
    if (existing) return existing;
    const job = this.#doFetchBody(messageRowId).finally(() => {
      if (this.#bodyFetches.get(messageRowId) === job) this.#bodyFetches.delete(messageRowId);
    });
    this.#bodyFetches.set(messageRowId, job);
    return job;
  }

  async #doFetchBody(messageRowId: number): Promise<void> {
    const { store, accountId } = this.#o;
    const msg = store.getMessage(messageRowId);
    if (!msg) throw new FlintError("not_found", "That message no longer exists.");
    if (msg.bodyLoaded) return;
    if (!msg.gmMsgid) throw new FlintError("not_found", "This message has no Exchange item id.");

    const client = await this.getClient();
    const body = await client.getItemBody(msg.gmMsgid);
    store.setBody(messageRowId, {
      text: body.text,
      html: body.html,
      attachments: toIngestAttachments(body.attachments),
    });

    // Capture calendar invites (.ics attachments or native Exchange MeetingRequest MIME).
    try {
      const parts = store.calendarAttachments(messageRowId).filter((p) => p.size <= MAX_ICS_BYTES).slice(0, 3);
      const account = store.getAccount(accountId);
      if (!account) {
        store.markInviteChecked([messageRowId]);
      } else {
        let captured = false;
        const own = ownAddressesOf(account);
        for (const part of parts) {
          const data = await client.getAttachment(part.part);
          if (parseAndStore(decodeIcs(data), { store, accountId, messageId: messageRowId, ownAddresses: own, now: this.#now() })) {
            captured = true;
            break;
          }
        }
        // Native Exchange MeetingRequest / MeetingCancellation / MeetingResponse items carry text/calendar in MimeContent rather than FileAttachment.
        if (!captured && body.isMeetingItem) {
          const mime = await client.getItemMime(msg.gmMsgid);
          const parsed = await simpleParser(mime);
          for (const att of parsed.attachments) {
            if (att.content.length > MAX_ICS_BYTES) continue;
            if (!isCalendarAttachment({ contentType: att.contentType, filename: att.filename ?? "" })) continue;
            if (parseAndStore(decodeIcs(att.content), { store, accountId, messageId: messageRowId, ownAddresses: own, now: this.#now() })) {
              captured = true;
              break;
            }
          }
        }
        if (!captured) store.markInviteChecked([messageRowId]);
      }
    } catch (error) {
      log.debug("could not capture calendar part for EWS message", { messageId: messageRowId, reason: (error as Error).message });
    }

    this.#emitChanged([msg.threadId]);
  }

  async fetchAttachment(attachmentId: number): Promise<Buffer> {
    const { store, dataDir } = this.#o;
    const att = store.getAttachment(attachmentId);
    if (!att) throw new FlintError("not_found", "That attachment no longer exists.");
    const cached = await readCached(att.cachedPath);
    if (cached) return cached;
    const msg = store.getMessage(att.messageRowId);
    if (!msg) throw new FlintError("not_found", "That message no longer exists.");
    const client = await this.getClient();
    const data = await client.getAttachment(att.part);
    const path = attachmentPath(dataDir, msg.accountId, msg.id, att.id, att.filename);
    await writeCached(path, data);
    store.setAttachmentCachedPath(att.id, path);
    return data;
  }

  async createFolder(name: string): Promise<Folder> {
    const clean = name.trim();
    if (!clean) throw new FlintError("invalid", "Folder name cannot be empty.");
    const client = await this.getClient();
    const created = await client.createFolder(clean);
    const folder = this.#o.store.upsertFolder(this.#o.accountId, { path: created.id, name: created.name, role: null });
    this.#o.emit({ type: "mail_changed", accountId: this.#o.accountId, threadIds: [] });
    return folder;
  }

  async fetchRawMessage(messageRowId: number): Promise<Buffer> {
    const msg = this.#o.store.getMessage(messageRowId);
    if (!msg) throw new FlintError("not_found", "That message no longer exists.");
    if (!msg.gmMsgid) throw new FlintError("not_found", "This message has no Exchange item id.");
    const client = await this.getClient();
    return client.getItemMime(msg.gmMsgid);
  }

  /** Returns a cached authenticated EwsClient (reuses keep-alive NTLM socket across calls). */
  async getClient(): Promise<EwsClient> {
    const account = this.#o.store.requireAccount(this.#o.accountId);
    const auth = await this.#o.getAuth();
    if (this.#o.createClient) return this.#o.createClient(account, auth);
    if (!("pass" in auth)) throw new FlintError("auth", "Exchange EWS requires a password.");
    const url = resolveEwsUrl(account);
    const key = `${url}\0${auth.user}\0${auth.pass}`;
    if (this.#client?.key === key) return this.#client.client;
    this.#closeClient();
    const client = new EwsClient(url, { username: auth.user, password: auth.pass });
    this.#client = { key, client };
    return client;
  }

  #closeClient(): void {
    if (this.#client) {
      this.#client.client.close();
      this.#client = null;
    }
  }

  // ---- sync loop ----

  #effectivePollMs(): number {
    return this.#o.getPollMs ? this.#o.getPollMs() : (this.#o.pollMs ?? 15 * 60 * 1000);
  }

  #clearInboxPoll(): void {
    if (this.#inboxPollTimer) {
      clearInterval(this.#inboxPollTimer);
      this.#inboxPollTimer = null;
    }
  }

  #ensureInboxPoll(): void {
    if (this.#stopped || this.#inboxPollTimer || this.#effectivePollMs() <= 0) return;
    const base = this.#o.inboxPollMs ?? 20_000;
    if (base <= 0) return;
    const ms = base >= 10_000 ? Math.round(base * (0.9 + Math.random() * 0.2)) : base;
    this.#inboxPollTimer = setInterval(() => {
      if (this.#stopped || this.#inboxFastRunning || this.#activeSync || this.#effectivePollMs() <= 0) return;
      this.pokeInbox();
    }, ms);
    this.#inboxPollTimer.unref?.();
  }

  async #syncInboxFast(): Promise<void> {
    const inbox = this.#o.store.getFolderByRole(this.#o.accountId, "inbox");
    if (!inbox) return;
    try {
      const client = await this.getClient();
      const batches: Batch[] = [];
      await this.#syncOneFolder(client, inbox, batches);
      if (batches.length > 0) await this.#afterBatches(batches);
      this.#setStatus({ state: "idle", lastSyncAt: this.#now() });
    } catch (error) {
      if (this.#stopped) return;
      const msg = (error as Error).message;
      log.warn("EWS fast inbox poll failed", { account: this.#o.accountId, reason: msg });
      this.#closeClient();
      if (isAuthError(error)) {
        // Hand off to the main sync loop so AUTH_RETRIES / backoff runs consistently.
        this.#setStatus({ state: "error", error: msg });
        this.#wake();
        return;
      }
      this.#setStatus({ state: isNetworkError(error) ? "offline" : "error", error: msg });
    }
  }

  async #runLoop(): Promise<void> {
    const min = this.#o.backoff?.minMs ?? 5_000;
    const max = this.#o.backoff?.maxMs ?? 5 * 60_000;
    let delay = min;
    let authAttempts = 0;

    while (!this.#stopped) {
      this.#resumed = false;
      try {
        await this.syncNow();
        delay = min;
        authAttempts = 0;
        if (this.#stopped) break;
        const pollMs = this.#effectivePollMs();
        if (pollMs > 0) {
          this.#ensureInboxPoll();
        } else {
          this.#clearInboxPoll();
        }
        await this.#wait(pollMs > 0 ? pollMs : null);
      } catch (error) {
        if (this.#stopped) break;
        this.#closeClient();
        if (this.#resumed) {
          this.#resumed = false;
          delay = min;
          continue;
        }
        const msg = (error as Error).message;
        if (isAuthError(error)) {
          authAttempts++;
          log.warn("EWS sign-in rejected", { account: this.#o.accountId, attempt: authAttempts, reason: msg });
          this.#setStatus(
            authAttempts >= AUTH_RETRIES
              ? { state: "auth_error", error: msg }
              : { state: "error", error: msg },
          );
          const waitMs = Math.min(30_000 * 2 ** (authAttempts - 1), max);
          await this.#wait(this.#effectivePollMs() > 0 ? waitMs : null);
          continue;
        }
        authAttempts = 0;
        log.warn("EWS sync failed", { account: this.#o.accountId, reason: msg });
        this.#setStatus({ state: isNetworkError(error) ? "offline" : "error", error: msg });
        const pollMs = this.#effectivePollMs();
        await this.#wait(pollMs > 0 ? Math.max(delay, pollMs) : null);
        delay = Math.min(delay * 2, max);
      }
    }
    this.#clearInboxPoll();
  }

  async #syncCycle(): Promise<void> {
    const { store, accountId } = this.#o;
    this.#setStatus({ state: "syncing" });
    const client = await this.getClient();

    // 1. Discover and upsert Exchange folders.
    const serverFolders = await client.listFolders();
    const serverTotals = new Map<string, number>();
    for (const f of serverFolders) {
      serverTotals.set(f.id, f.totalCount);
      store.upsertFolder(accountId, { path: f.id, name: f.name, role: f.role });
    }

    // 2. Sync core folders (and any user folders already synced previously).
    const all = store.listFolders(accountId);
    const byRole = (r: MailboxRole) => all.find((f) => f.role === r);
    const ordered: Folder[] = [
      ...ROLE_ORDER.map(byRole).filter((f): f is Folder => f !== undefined),
      ...all.filter((f) => f.role === null && store.getFolderSyncState(f.id).uidNext !== null),
    ];

    const batches: Batch[] = [];
    for (const folder of ordered) {
      if (this.#closing) break;
      if (folder.role === "inbox") {
        // Flush INBOX notifications & body prefetch immediately instead of waiting for every other folder.
        const inboxBatches: Batch[] = [];
        await this.#syncOneFolder(client, folder, inboxBatches, serverTotals.get(folder.path));
        if (inboxBatches.length > 0) await this.#afterBatches(inboxBatches);
      } else {
        await this.#syncOneFolder(client, folder, batches, serverTotals.get(folder.path));
      }
    }

    await this.#afterBatches(batches);
    this.#setStatus({ state: "idle", lastSyncAt: this.#now() });
  }

  async #walkSyncStateBaseline(client: EwsClient, folder: Folder): Promise<string | null> {
    try {
      let token: string | null = null;
      for (let page = 0; page < MAX_SYNCSTATE_WALK_PAGES; page++) {
        const delta = await client.syncFolderItems(folder.path, token, 512);
        token = delta.syncState;
        if (delta.includesLastItem) return token || null;
      }
    } catch (error) {
      log.debug("could not establish EWS SyncState baseline", { folder: folder.name, reason: (error as Error).message });
    }
    return null;
  }

  async #syncOneFolder(client: EwsClient, folder: Folder, batches: Batch[], serverTotalCount?: number): Promise<void> {
    const { store } = this.#o;
    const state = store.getFolderSyncState(folder.id);
    if (state.uidNext === null) {
      await this.#initialFolderSync(client, folder, batches, serverTotalCount);
    } else if (state.highestModseq) {
      await this.#incrementalFolderSync(client, folder, state.highestModseq, batches);
    } else {
      await this.#pollFolderTop(client, folder, batches);
    }
  }

  async #initialFolderSync(client: EwsClient, folder: Folder, batches: Batch[], serverTotalCount?: number): Promise<void> {
    const { store, accountId } = this.#o;
    const initialDays = store.getSettings().sync.initialDays;
    const sinceMs = initialDays > 0 ? this.#now() - initialDays * DAY : undefined;
    let found = await client.findItems(folder.path, { offset: 0, limit: INITIAL_FOLDER_LIMIT, ...(sinceMs ? { sinceMs } : {}) });
    let usedDateWindow = sinceMs !== undefined;
    // If the date window is empty (e.g. a quiet folder), still show the newest 25 items if any exist.
    if (found.itemIds.length === 0 && sinceMs) {
      found = await client.findItems(folder.path, { offset: 0, limit: 25 });
      usedDateWindow = false;
    }

    if (found.itemIds.length > 0) {
      const headers = await client.getItemHeaders(found.itemIds);
      const items = this.#headersToIngest(folder.id, headers);
      const outcomes = store.ingestMessages(accountId, folder.id, items, { evaluate: false, now: this.#now() });
      batches.push({ folder, items, outcomes, structures: new Map(), evaluated: false });
      this.#emitChanged(outcomes.map((o) => o.threadId));
    }

    // Establish a SyncFolderItems baseline token when folder size is reasonable so future syncs are instant deltas.
    const syncState = await this.#walkSyncStateBaseline(client, folder);

    // Note: when a date Restriction is applied, FindItem.totalCount only reflects items inside the window.
    // Use the folder's true TotalCount from listFolders (or a lightweight GetFolder call) so `olderOnServer` is accurate.
    const totalInFolder = serverTotalCount
      ?? (usedDateWindow ? (await client.getFolderTotalCount(folder.path).catch(() => null)) : null)
      ?? found.totalCount;
    const moreOlder = totalInFolder > found.itemIds.length || !found.includesLastItem;
    const currentNext = store.allocateUids(folder.id, 0);
    store.setFolderSyncState(folder.id, {
      uidNext: currentNext,
      highestModseq: syncState,
      syncedMinUid: moreOlder ? Math.max(2, totalInFolder - found.itemIds.length + 1) : 1,
      lastSyncAt: this.#now(),
    });
  }

  async #incrementalFolderSync(client: EwsClient, folder: Folder, syncState: string, batches: Batch[]): Promise<void> {
    const { store, accountId } = this.#o;
    let token: string | null = syncState;
    const createdIds: string[] = [];
    const updatedIds: string[] = [];
    const deletedIds: string[] = [];
    const readFlags: { itemId: string; isRead: boolean }[] = [];

    try {
      for (let page = 0; page < 10; page++) {
        const delta = await client.syncFolderItems(folder.path, token, 100);
        token = delta.syncState;
        createdIds.push(...delta.created);
        updatedIds.push(...delta.updated);
        deletedIds.push(...delta.deleted);
        readFlags.push(...delta.readFlags);
        if (delta.includesLastItem) break;
      }
    } catch (error) {
      if (error instanceof EwsError && error.responseCode === "ErrorInvalidSyncStateData") {
        log.warn("EWS SyncState expired; resyncing top window and rebuilding baseline", { folder: folder.name });
        await this.#pollFolderTop(client, folder, batches);
        const fresh = await this.#walkSyncStateBaseline(client, folder);
        store.setFolderSyncState(folder.id, { highestModseq: fresh, lastSyncAt: this.#now() });
        return;
      }
      throw error;
    }

    const touchedThreads = new Set<ThreadId>();

    // Process deletions.
    if (deletedIds.length > 0) {
      const deadUids: number[] = [];
      for (const itemId of deletedIds) {
        const existing = store.findByRemoteIdInFolder(folder.id, itemId);
        if (existing) deadUids.push(existing.uid);
      }
      if (deadUids.length > 0) {
        for (const t of store.removeUids(folder.id, deadUids)) touchedThreads.add(t);
      }
    }

    // Process read flag changes.
    if (readFlags.length > 0) {
      const updates: { uid: number; seen: boolean }[] = [];
      for (const rf of readFlags) {
        const existing = store.findByRemoteIdInFolder(folder.id, rf.itemId);
        if (existing) updates.push({ uid: existing.uid, seen: rf.isRead });
      }
      if (updates.length > 0) {
        for (const t of store.applyFlags(folder.id, updates)) touchedThreads.add(t);
      }
    }

    // Process creations and updates.
    const fetchIds = [...new Set([...createdIds, ...updatedIds])];
    if (fetchIds.length > 0) {
      const headers = await client.getItemHeaders(fetchIds);
      const items = this.#headersToIngest(folder.id, headers);
      const outcomes = store.ingestMessages(accountId, folder.id, items, { evaluate: true, now: this.#now() });
      batches.push({ folder, items, outcomes, structures: new Map(), evaluated: true });
      for (const o of outcomes) touchedThreads.add(o.threadId);
    }

    store.setFolderSyncState(folder.id, { highestModseq: token, lastSyncAt: this.#now() });
    if (touchedThreads.size > 0) this.#emitChanged([...touchedThreads]);
  }

  async #pollFolderTop(client: EwsClient, folder: Folder, batches: Batch[]): Promise<void> {
    const { store, accountId } = this.#o;
    const found = await client.findItems(folder.path, { offset: 0, limit: 50 });
    const touched = new Set<ThreadId>();
    if (found.itemIds.length > 0) {
      const headers = await client.getItemHeaders(found.itemIds);
      const missing: EwsMessageHeader[] = [];
      const flagUpdates: { uid: number; seen: boolean; flagged: boolean; answered: boolean }[] = [];
      for (const h of headers) {
        const existing = store.findByRemoteIdInFolder(folder.id, h.itemId);
        if (existing) {
          flagUpdates.push({ uid: existing.uid, seen: h.seen, flagged: h.flagged, answered: h.answered });
        } else {
          missing.push(h);
        }
      }
      if (flagUpdates.length > 0) {
        for (const t of store.applyFlags(folder.id, flagUpdates)) touched.add(t);
      }
      if (missing.length > 0) {
        const items = this.#headersToIngest(folder.id, missing);
        const outcomes = store.ingestMessages(accountId, folder.id, items, { evaluate: true, now: this.#now() });
        batches.push({ folder, items, outcomes, structures: new Map(), evaluated: true });
        for (const o of outcomes) touched.add(o.threadId);
      }
    }
    store.setFolderSyncState(folder.id, { lastSyncAt: this.#now() });
    if (touched.size > 0) this.#emitChanged([...touched]);
  }

  async #afterBatches(batches: Batch[]): Promise<void> {
    const { store, accountId, emit } = this.#o;
    if (batches.length === 0) return;

    // Prefetch bodies for recent messages so the reading pane and snippets populate immediately.
    const recentDays = store.getSettings().sync.bodiesForRecentDays;
    const cutoff = this.#now() - recentDays * DAY;
    let prefetched = 0;
    for (const b of batches) {
      if (b.folder.role === "spam" || b.folder.role === "trash") continue;
      for (const o of b.outcomes) {
        if (prefetched >= PREFETCH_BODIES) break;
        const msg = store.getMessage(o.messageRowId);
        if (!msg || msg.bodyLoaded || msg.date < cutoff || !msg.gmMsgid) continue;
        try {
          await this.fetchBody(msg.id);
          prefetched++;
        } catch (error) {
          log.debug("EWS body prefetch skipped", { messageId: msg.id, reason: (error as Error).message });
        }
      }
    }

    // Apply rule & blocked-sender server actions and emit new_mail notifications for evaluated (incremental) batches.
    const inboxPath = store.getFolderByRole(accountId, "inbox")?.path ?? null;
    for (const b of batches) {
      if (!b.evaluated) continue;
      const acted = await applyOutcomeActions({ store, accountId, actions: this.actions, emit }, b.outcomes);
      if (acted.length > 0) this.#emitChanged(acted);
      for (const ev of newMailEvents({ store, accountId }, b, inboxPath, this.#now())) emit(ev);
    }
  }

  // ---- store helpers ----

  /** Converts a batch of EWS headers into IngestMessages, reserving all new synthetic UIDs in one Store call. */
  #headersToIngest(folderId: number, headers: EwsMessageHeader[]): IngestMessage[] {
    const { store } = this.#o;
    const existingUids = headers.map((h) => store.findByRemoteIdInFolder(folderId, h.itemId)?.uid ?? null);
    const needed = existingUids.filter((u) => u === null).length;
    let nextUid = needed > 0 ? store.allocateUids(folderId, needed) : 0;
    return headers.map((h, idx) => headerToIngest(h, existingUids[idx] ?? nextUid++));
  }

  #setStatus(patch: Omit<SyncStatus, "accountId">): void {
    const prev = this.#status;
    this.#status = { accountId: this.#o.accountId, ...patch, lastSyncAt: patch.lastSyncAt ?? prev.lastSyncAt };
    this.#o.emit({ type: "sync", status: this.#status });
  }

  #emitChanged(threadIds: ThreadId[]): void {
    const unique = [...new Set(threadIds)];
    if (unique.length > 0) this.#o.emit({ type: "mail_changed", accountId: this.#o.accountId, threadIds: unique });
  }

  #wake(): void {
    if (this.#wakeResolve) {
      const r = this.#wakeResolve;
      this.#wakeResolve = null;
      r();
    } else {
      this.#pendingWake = true;
    }
  }

  #wait(ms: number | null): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    if (this.#pendingWake) {
      this.#pendingWake = false;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = (): void => {
        if (timer) clearTimeout(timer);
        this.#wakeResolve = null;
        this.#stopResolve = null;
        resolve();
      };
      this.#wakeResolve = done;
      this.#stopResolve = done;
      if (ms !== null) {
        timer = setTimeout(done, ms);
        timer.unref?.();
      }
    });
  }
}
