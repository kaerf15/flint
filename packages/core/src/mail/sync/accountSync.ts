import type { ImapFlow, SearchObject } from "imapflow";
import { logger } from "../../log";
import type { Store } from "../../store";
import { FlintError, type Account, type AccountId, type AccountQuota, type Folder, type FlintEvent, type MailboxRole, type SyncStatus, type ThreadId } from "../../types";
import { ServerActions } from "../actions";
import { createImapClient, describeConnectError, isConnectionDroppedError, isConnectionLimitError, type MailAuth } from "../connect";
import { refreshSystemProxy, resolveSystemProxyAsync } from "../proxy";
import { withMailbox, type ImapRunner } from "../runner";
import { attachmentPath, downloadPart, readCached, writeCached } from "./attachments";
import { loadBody } from "./body";
import { captureInvite } from "./inviteCapture";
import { chunks, reconcileExpunges, syncFolder, type Batch, type FolderSyncDeps } from "./folderSync";
import { FETCH_HEADERS, parseHeaders } from "./headers";
import { classifyMailboxes, gmailLabelPaths } from "./folders";
import { backfillFolder, searchFolder, type BackfillResult } from "./history";
import { buildGmailRaw, buildImapCriteria, inTargets, type ParsedSearch } from "../../search";
import { applyOutcomeActions, newMailEvents } from "./outcomes";

const log = logger("mail.sync");
const DAY = 24 * 60 * 60 * 1000;

export type AccountSyncOptions = {
  store: Store;
  accountId: AccountId;
  getAuth: () => Promise<MailAuth>;
  emit: (event: FlintEvent) => void;
  dataDir: string;
  now?: () => number;
  createClient?: (account: Account, auth: MailAuth) => ImapFlow;
  /** Poll interval when IDLE is not available (or when `useIdle` is false). */
  pollMs?: number;
  /** Dynamic poll interval in ms (0 = manual refresh only; waits until `syncNow()` / `resume()`). */
  getPollMs?: () => number;
  /** Keep a persistent IMAP IDLE connection that wakes full-account sync on any mailbox event. Defaults to true when omitted. */
  useIdle?: boolean;
  /**
   * Lightweight fast-track IDLE mode: listens ONLY to INBOX `exists` (new mail / verification codes),
   * runs a single-folder incremental sync on arrival, and silently stays idle on disconnects without
   * triggering full multi-folder syncs or offline alerts. Servers without IMAP IDLE fall back to a
   * lightweight INBOX-only poll at `inboxPollMs`.
   */
  inboxOnlyIdle?: boolean;
  /** Lightweight INBOX-only poll interval when `inboxOnlyIdle` is on and the server does not advertise IDLE. Defaults to 20s. */
  inboxPollMs?: number;
  /** Poll interval as a safety net while IDLE is active. */
  idlePollMs?: number;
  backoff?: { minMs: number; maxMs: number };
};

const ROLE_ORDER: MailboxRole[] = ["inbox", "drafts", "sent", "archive", "spam", "trash"];
const GENERIC_ROLES = new Set<MailboxRole>(ROLE_ORDER);
const GMAIL_SYNC_ROLES: MailboxRole[] = ["trash", "spam", "all"]; // All Mail last: label and location changes settle first

const isAuthError = (e: unknown): boolean => e instanceof FlintError && e.code === "auth";
const isNetworkError = (e: unknown): boolean => e instanceof FlintError && e.code === "network";

/**
 * Consecutive rejected logins before the account shows "Sign in again". Gmail refuses a valid app password for a while
 * when it sees many logins close together, so the first few count as temporary.
 */
const AUTH_RETRIES = 4;
/** First wait after a rejected login; it doubles up to the backoff maximum. */
const AUTH_BACKOFF_MS = 30_000;
/** Messages whose bodies are prefetched per mailbox lock. */
const PREFETCH_CHUNK = 5;
/** Pause secondary IDLE connections for 5 minutes after the server reports a simultaneous-connection limit. */
const IDLE_LIMIT_COOLDOWN_MS = 5 * 60_000;
/** Probe an idle main socket with NOOP if unused for longer than common network/NAT idle timeouts. */
const CLIENT_KEEPALIVE_IDLE_MS = 45_000;
const KEEPALIVE_TIMEOUT_MS = 4_000;
const LOGOUT_TIMEOUT_MS = 1_500;

/** Gracefully logs out an IMAP client while bounding the wait so half-open sockets never leak. */
function closeClientGracefully(client: ImapFlow): void {
  if (typeof client.logout !== "function") {
    try { client.close(); } catch { /* ignore */ }
    return;
  }
  let done = false;
  const finish = (): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    try { client.close(); } catch { /* ignore */ }
  };
  const timer = setTimeout(finish, LOGOUT_TIMEOUT_MS);
  timer.unref?.();
  client.logout().then(finish, finish);
}

/**
 * Keeps one account's local store in step with its IMAP server: initial and incremental sync, IDLE,
 * reconnect with backoff, on-demand bodies and attachments. Also the account's ImapRunner for server actions.
 */
export class AccountSync implements ImapRunner {
  readonly #o: AccountSyncOptions;
  readonly #now: () => number;
  #status: SyncStatus;
  #client: ImapFlow | null = null;
  #connecting: Promise<ImapFlow> | null = null;
  #idleClient: ImapFlow | null = null;
  #idleConnecting: Promise<void> | null = null;
  #idleRetryTimer: ReturnType<typeof setTimeout> | null = null;
  #idleRetryDelay = 5000;
  #connectionLimitUntil = 0;
  #lastActivityAt = 0;
  #epoch = 0;
  #inboxPollTimer: ReturnType<typeof setInterval> | null = null;
  #inboxFastRunning = false;
  #stopped = true;
  #closing = false;
  #loop: Promise<void> | null = null;
  #wakeResolve: (() => void) | null = null;
  #stopResolve: (() => void) | null = null;
  #pendingWake = false;
  #resumed = false;
  #cycle: Promise<void> = Promise.resolve();
  #activeSync: Promise<void> | null = null;
  /** EXISTS and UIDNEXT at each folder's last expunge check. */
  #lastSeen = new Map<number, string>();
  readonly #bodyFetches = new Map<number, Promise<void>>();
  #cycles = 0;
  readonly actions: ServerActions;

  constructor(options: AccountSyncOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#status = { accountId: options.accountId, state: "idle" };
    this.actions = new ServerActions(options.store, options.accountId, this);
  }

  status(): SyncStatus {
    return this.#status;
  }

  /** Starts the sync loop. Returns at once; progress arrives as sync events. */
  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#closing = false;
    this.#loop = this.#runLoop();
  }

  #effectivePollMs(): number {
    if (this.#o.useIdle !== false) return this.#o.pollMs ?? 2 * 60 * 1000;
    return this.#o.getPollMs ? this.#o.getPollMs() : (this.#o.pollMs ?? 15 * 60 * 1000);
  }

  #stopIdle(): void {
    this.#clearIdleRetry();
    this.#clearInboxPoll();
    const idle = this.#idleClient;
    this.#idleClient = null;
    if (idle) closeClientGracefully(idle);
  }

  /** The computer woke or the network/VPN route changed: drop stale sockets, refresh proxy state, and reconnect when background sync is enabled. */
  resume(): void {
    if (this.#stopped) return;
    this.#connectionLimitUntil = 0;
    this.#closeClients();
    void refreshSystemProxy();
    if (this.#o.useIdle !== false || this.#effectivePollMs() > 0) {
      this.#resumed = true;
      this.#wake();
    }
  }

  /** Triggers a lightweight INBOX-only incremental pull if this account is running. */
  pokeInbox(): void {
    if (!this.#stopped) void this.#syncInboxFast(true);
  }

  /** Applies an updated poll interval without tearing down healthy sockets or forcing a sync when switching to manual-only mode. */
  refreshSchedule(): void {
    if (this.#stopped || this.#o.useIdle !== false) return;
    const pollMs = this.#effectivePollMs();
    if (pollMs <= 0) {
      this.#stopIdle();
      return;
    }
    if (this.#o.inboxOnlyIdle === true) void this.#startIdle();
    this.#wake();
  }

  /** Tears down the main IMAP socket (e.g. after a body fetch timeout) so the next operation opens a clean connection. */
  resetConnection(): void {
    this.#epoch += 1;
    const c = this.#client;
    this.#client = null;
    this.#connecting = null;
    this.#lastActivityAt = 0;
    if (c) closeClientGracefully(c);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#closing = true;
    this.#stopResolve?.();
    this.#wake();
    this.#closeClients();
    await this.#loop?.catch(() => undefined);
    this.#loop = null;
  }

  /** Runs one full sync cycle now and resolves when it finishes. Coalesces concurrent triggers into one in-flight cycle. */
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

  /** Syncs one folder on demand, such as a user folder opened for the first time. It stays in the sync set afterwards. */
  async syncFolderNow(folderId: number): Promise<void> {
    const folder = this.#o.store.requireFolder(folderId);
    const client = await this.#ensureClient();
    const gmail = this.#isGmail(client);
    await this.#syncOneFolder(client, folder, gmail);
  }

  /**
   * Fetches the next batch of older mail for these folders (history below what was synced). Resolves with how many
   * messages arrived and whether any folder still has older mail on the server.
   */
  async loadOlder(folderIds: number[], batch?: number): Promise<BackfillResult> {
    const client = await this.#ensureClient();
    const gmail = this.#gmailMode(client);
    const pending: Batch[] = [];
    const total: BackfillResult = { loaded: 0, hasMore: false };
    for (const id of folderIds) {
      const folder = this.#o.store.requireFolder(id);
      const r = await this.#withFolderLock(client, folder, gmail, pending, (d, f) => backfillFolder(d, f, batch));
      total.loaded += r.loaded;
      total.hasMore = total.hasMore || r.hasMore;
    }
    await this.#afterBatches(pending, gmail);
    return total;
  }

  /**
   * Asks the server to search for a parsed query and ingests matching messages that are not local yet. Gmail gets
   * X-GM-RAW; other servers get IMAP criteria in the folders the query points at.
   */
  async searchServer(parsed: ParsedSearch): Promise<{ found: number; added: number }> {
    const { store } = this.#o;
    const client = await this.#ensureClient();
    const gmail = this.#gmailMode(client);
    const pending: Batch[] = [];
    const total = { found: 0, added: 0 };
    const plan = gmail ? this.#gmailSearchPlan(parsed) : this.#imapSearchPlan(parsed);
    for (const { folder, criteria } of plan) {
      const r = await this.#withFolderLock(client, store.requireFolder(folder.id), gmail, pending, (d, f) => searchFolder(d, f, criteria));
      total.found += r.found;
      total.added += r.added;
    }
    await this.#afterBatches(pending, gmail);
    return total;
  }

  #gmailMode(client: ImapFlow): boolean {
    const { store, accountId } = this.#o;
    return this.#isGmail(client) && store.getFolderByRole(accountId, "all") !== null;
  }

  #gmailSearchPlan(parsed: ParsedSearch): { folder: Folder; criteria: SearchObject }[] {
    const { store, accountId } = this.#o;
    const raw = buildGmailRaw(parsed);
    if (!raw) return [];
    const wants = inTargets(parsed).roles;
    const role: MailboxRole = wants.includes("trash") ? "trash" : wants.includes("spam") ? "spam" : "all";
    const folder = store.getFolderByRole(accountId, role);
    return folder ? [{ folder, criteria: { gmraw: raw } }] : [];
  }

  #imapSearchPlan(parsed: ParsedSearch): { folder: Folder; criteria: SearchObject }[] {
    const { store, accountId } = this.#o;
    const criteria = buildImapCriteria(parsed);
    if (!criteria) return [];
    const { roles, names } = inTargets(parsed);
    const synced = store.listFolders(accountId).filter((f) => store.getFolderSyncState(f.id).uidNext !== null);
    const picked = roles.length || names.length
      ? synced.filter((f) => (f.role !== null && roles.includes(f.role)) || names.includes(f.name.toLowerCase()))
      : synced.filter((f) => f.role === "inbox" || f.role === "sent" || f.role === "archive" || f.role === null);
    return picked.map((folder) => ({ folder, criteria }));
  }

  async #withFolderLock<T>(client: ImapFlow, folder: Folder, gmail: boolean, pending: Batch[], fn: (d: FolderSyncDeps, f: Folder) => Promise<T>): Promise<T> {
    const { store, accountId } = this.#o;
    const deps: FolderSyncDeps = {
      store, accountId, client, gmail, now: this.#now,
      labelPaths: (labels) => gmailLabelPaths(labels, (role) => store.getFolderByRole(accountId, role)?.path ?? null),
      initialDays: () => store.getSettings().sync.initialDays,
      collect: (b) => pending.push(b),
      changed: (ids) => this.#emitChanged(ids),
      progress: () => undefined,
    };
    const lock = await client.getMailboxLock(folder.path, { readOnly: true });
    try {
      return await fn(deps, folder);
    } finally {
      lock.release();
    }
  }

  async run<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = await this.#ensureClient();
    try {
      const res = await fn(client);
      this.#lastActivityAt = this.#now();
      return res;
    } catch (error) {
      if (!this.#closing && isConnectionDroppedError(error)) {
        if (this.#client === client) this.#client = null;
        this.#lastActivityAt = 0;
        closeClientGracefully(client);
        void refreshSystemProxy();
        const fresh = await this.#ensureClient();
        const res = await fn(fresh);
        this.#lastActivityAt = this.#now();
        return res;
      }
      throw error;
    }
  }

  /** Queries RFC 2087/9208 IMAP QUOTA on INBOX. Never throws: unsupported or offline servers return server: null with a note. */
  async getQuota(): Promise<{ server: AccountQuota["server"]; serverNote?: string }> {
    try {
      const res = await this.run((c) => c.getQuota("INBOX"));
      if (!res) return { server: null, serverNote: "Server does not advertise IMAP QUOTA." };
      const usedBytes = typeof res.storage?.usage === "number" ? res.storage.usage : null;
      const limitBytes = typeof res.storage?.limit === "number" ? res.storage.limit : null;
      const percent = usedBytes !== null && limitBytes !== null && limitBytes > 0
        ? Math.round((usedBytes / limitBytes) * 1000) / 10
        : null;
      return {
        server: {
          usedBytes,
          limitBytes,
          percent,
          ...(res.quotaRoot ? { root: res.quotaRoot } : {}),
        },
      };
    } catch (error) {
      const message = (error as Error).message || "Could not query server quota.";
      log.warn("quota query failed", { reason: message });
      return { server: null, serverNote: message };
    }
  }

  /**
   * Re-fetches the categorization headers (FETCH_HEADERS) for stored messages and merges them in. Older syncs
   * stored fewer headers; this lets a newer categorizer see the same signals new mail has. Returns messages updated.
   */
  async refreshHeaders(targets: { folderId: number; folderPath: string; uids: number[] }[]): Promise<number> {
    let updated = 0;
    for (const t of targets) {
      for (const part of chunks(t.uids, 200)) {
        const fetched = await this.run((c) => withMailbox(c, t.folderPath, () => c.fetchAll(part.join(","), { uid: true, headers: [...FETCH_HEADERS] }, { uid: true }), true));
        const items = fetched.map((m) => {
          const { references: _refs, ...selected } = parseHeaders(m.headers);
          return { uid: m.uid, headers: selected };
        });
        updated += this.#o.store.mergeHeaders(t.folderId, items);
      }
    }
    return updated;
  }

  // ---------- bodies and attachments ----------

  /**
   * Downloads and stores the text and html of a message. No-op when the body is already stored. Concurrent callers
   * requesting the same message share one download.
   */
  fetchBody(messageRowId: number): Promise<void> {
    const pending = this.#bodyFetches.get(messageRowId);
    if (pending) return pending;
    const fetching = this.#downloadBody(messageRowId).finally(() => this.#bodyFetches.delete(messageRowId));
    this.#bodyFetches.set(messageRowId, fetching);
    return fetching;
  }

  async #downloadBody(messageRowId: number): Promise<void> {
    const { store } = this.#o;
    const msg = store.getMessage(messageRowId);
    if (!msg) throw new FlintError("not_found", "That message no longer exists.");
    if (msg.bodyLoaded) return;
    const loc = store.getMessageLocations([messageRowId])[0];
    if (!loc) throw new FlintError("not_found", "That message no longer exists.");
    const body = await this.run((c) => withMailbox(c, loc.folderPath, async () => {
      const loaded = await loadBody(c, loc.uid);
      if (loaded) await captureInvite(c, { store, accountId: loc.accountId, messageRowId, uid: loc.uid, now: this.#now() });
      return loaded;
    }, true));
    if (!body) throw new FlintError("not_found", "That message is no longer on the server.");
    store.setBody(messageRowId, { text: body.text, html: body.html });
    this.#emitChanged([loc.threadId]);
  }

  /** The attachment's bytes. Downloaded once, then served from dataDir/attachments. */
  async fetchAttachment(attachmentId: number): Promise<Buffer> {
    const { store, dataDir } = this.#o;
    const att = store.getAttachment(attachmentId);
    if (!att) throw new FlintError("not_found", "That attachment no longer exists.");
    const cached = await readCached(att.cachedPath);
    if (cached) return cached;
    const loc = store.getMessageLocations([att.messageRowId])[0];
    if (!loc) throw new FlintError("not_found", "That message no longer exists.");
    const data = await this.run((c) => withMailbox(c, loc.folderPath, () => downloadPart(c, loc.uid, att.part), true));
    const path = attachmentPath(dataDir, loc.accountId, att.messageRowId, att.id, att.filename);
    await writeCached(path, data);
    store.setAttachmentCachedPath(att.id, path);
    return data;
  }

  /** Creates a new IMAP folder on the server and records it in the local store. */
  async createFolder(name: string): Promise<import("../../types").Folder> {
    const trimmed = name.trim();
    if (!trimmed) throw new FlintError("invalid", "Enter a folder name.");
    const { store, accountId } = this.#o;
    const delimiter = "/";
    await this.run(async (c) => {
      await c.mailboxCreate(trimmed);
    });
    const folder = store.upsertFolder(accountId, {
      path: trimmed,
      name: trimmed.split(delimiter).pop() || trimmed,
      delimiter,
      role: null,
      specialUse: null,
    });
    this.#o.emit({ type: "mail_changed", accountId, threadIds: [] });
    return folder;
  }

  /** Downloads the raw RFC822 message source (.eml) from IMAP. */
  async fetchRawMessage(messageRowId: number): Promise<Buffer> {
    const { store } = this.#o;
    const loc = store.getMessageLocations([messageRowId])[0];
    if (!loc) throw new FlintError("not_found", "That message no longer exists.");
    return this.run((c) =>
      withMailbox(c, loc.folderPath, async () => {
        const res = await c.download(String(loc.uid), undefined, { uid: true });
        if (!res?.content) throw new FlintError("not_found", "That message is no longer on the server.");
        const chunks: Buffer[] = [];
        for await (const chunk of res.content) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return Buffer.concat(chunks);
      }, true),
    );
  }

  // ---------- loop ----------

  #setStatus(patch: Partial<SyncStatus>): void {
    const next: SyncStatus = { ...this.#status, ...patch };
    if (patch.error === undefined && "error" in patch) delete next.error;
    if (patch.progress === undefined && "progress" in patch) delete next.progress;
    this.#status = next;
    this.#o.emit({ type: "sync", status: next });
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

  #sleepUntilWake(ms: number | null): Promise<void> {
    if (this.#pendingWake || this.#stopped) {
      this.#pendingWake = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = ms === null ? null : setTimeout(() => { this.#wakeResolve = null; resolve(); }, ms);
      this.#wakeResolve = () => { if (timer) clearTimeout(timer); resolve(); };
    });
  }

  /** Waits `ms`, ending early only when sync stops. Mail events and wakes don't cut it short. */
  #pause(ms: number): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#stopResolve = null; resolve(); }, ms);
      this.#stopResolve = () => { clearTimeout(timer); this.#stopResolve = null; resolve(); };
    });
  }

  async #runLoop(): Promise<void> {
    const useIdle = this.#o.useIdle !== false;
    const inboxOnlyIdle = this.#o.inboxOnlyIdle === true;
    const backoff = this.#o.backoff ?? (useIdle ? { minMs: 5000, maxMs: 5 * 60 * 1000 } : { minMs: 60_000, maxMs: 15 * 60 * 1000 });
    const authStart = Math.max(backoff.minMs, Math.min(AUTH_BACKOFF_MS, backoff.maxMs));
    let delay = backoff.minMs;
    let authDelay = authStart;
    let authFailures = 0;
    while (!this.#stopped) {
      this.#resumed = false;
      try {
        await this.syncNow();
        delay = backoff.minMs;
        authDelay = authStart;
        authFailures = 0;
        if (useIdle) {
          await this.#startIdle();
          await this.#sleepUntilWake(this.#idleClient ? (this.#o.idlePollMs ?? 10 * 60 * 1000) : (this.#o.pollMs ?? 2 * 60 * 1000));
        } else {
          const pollMs = this.#effectivePollMs();
          if (pollMs > 0) {
            if (inboxOnlyIdle) void this.#startIdle();
          } else {
            // Manual-only refresh: stop any active IDLE socket or INBOX poll timer.
            this.#stopIdle();
          }
          await this.#sleepUntilWake(pollMs > 0 ? pollMs : null);
        }
      } catch (error) {
        if (this.#stopped) break;
        this.#closeClients();
        if (this.#resumed) {
          this.#resumed = false;
          delay = backoff.minMs;
          // A wake or network/VPN switch intentionally tore down the previous connection; retry immediately on the new route.
          continue;
        }
        // A rejected login is often temporary (Gmail refusing a burst of logins, a Google 5xx). Say "Sign in again" only
        // after several in a row, and keep retrying after that too, so a refusal that clears on its own needs nothing
        // from the user. Wakes don't shorten the wait, or a run of mail events would become a run of logins.
        if (isAuthError(error)) {
          authFailures += 1;
          const showSignIn = authFailures > AUTH_RETRIES;
          log.warn("sign-in rejected", { account: this.#o.accountId, attempt: authFailures, reason: (error as Error).message });
          this.#setStatus(showSignIn
            ? { state: "auth_error", error: "Sign in again.", progress: undefined }
            : { state: "error", error: "The server refused the sign-in. Trying again shortly.", progress: undefined });
          await this.#pause(authDelay);
          authDelay = Math.min(authDelay * 2, backoff.maxMs);
          continue;
        }
        const msg = (error as Error).message;
        const serverRefusal = isConnectionLimitError(error) || /并发连接数已达上限|服务器繁忙|server is busy/i.test(msg);
        const offline = !serverRefusal && (isNetworkError(error) || isConnectionDroppedError(error));
        this.#setStatus({ state: offline ? "offline" : "error", error: msg, progress: undefined });
        log.warn("sync failed", { account: this.#o.accountId, reason: (error as Error).message });
        if (!useIdle) {
          const pollMs = this.#o.getPollMs ? this.#o.getPollMs() : (this.#o.pollMs ?? 15 * 60 * 1000);
          await this.#sleepUntilWake(pollMs > 0 ? Math.max(delay, pollMs) : null);
        } else {
          await this.#sleepUntilWake(delay);
        }
        delay = Math.min(delay * 2, backoff.maxMs);
      }
    }
  }

  // ---------- connections ----------

  async #probeAlive(client: ImapFlow): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("noop timeout")), KEEPALIVE_TIMEOUT_MS);
        timer.unref?.();
      });
      await Promise.race([client.noop(), timeout]);
      return client.usable;
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async #ensureClient(): Promise<ImapFlow> {
    const current = this.#client;
    if (current?.usable) {
      if (
        typeof current.noop === "function"
        && this.#lastActivityAt > 0
        && this.#now() - this.#lastActivityAt >= CLIENT_KEEPALIVE_IDLE_MS
      ) {
        const alive = await this.#probeAlive(current);
        if (alive) {
          this.#lastActivityAt = this.#now();
          return current;
        }
        if (this.#client === current) this.#client = null;
        this.#lastActivityAt = 0;
        closeClientGracefully(current);
      } else {
        return current;
      }
    }
    if (this.#connecting) return this.#connecting;
    this.#connecting = this.#connect().finally(() => { this.#connecting = null; });
    return this.#connecting;
  }

  #handleConnectionLimit(): void {
    this.#connectionLimitUntil = this.#now() + IDLE_LIMIT_COOLDOWN_MS;
    this.#clearIdleRetry();
    const idle = this.#idleClient;
    this.#idleClient = null;
    if (idle) closeClientGracefully(idle);
  }

  async #open(): Promise<ImapFlow> {
    const account = this.#o.store.requireAccount(this.#o.accountId);
    const [auth, proxy] = await Promise.all([
      this.#o.getAuth(),
      resolveSystemProxyAsync(account.imapHost, account.imapPort),
    ]);
    const client = (this.#o.createClient ?? ((a, au) => createImapClient(a, au, proxy ?? null)))(account, auth);
    client.on("error", (e: Error) => log.warn("imap error", { account: account.id, reason: e.message }));
    try {
      await client.connect();
    } catch (error) {
      client.close();
      if (isConnectionLimitError(error)) this.#handleConnectionLimit();
      throw describeConnectError(error, "IMAP", account.imapHost);
    }
    this.#adoptGmailProvider(account, client);
    return client;
  }

  /**
   * A server that advertises X-GM-EXT-1 is Gmail (Workspace, a custom domain, an IMAP account added by hand). Mark the
   * account so label-aware sync is used. Only before any mail is stored: switching later would re-ingest everything.
   */
  #adoptGmailProvider(account: Account, client: ImapFlow): void {
    const { store, accountId } = this.#o;
    if (account.provider === "gmail" || !client.capabilities.has("X-GM-EXT-1") || store.accountHasMessages(accountId)) return;
    store.updateAccount(accountId, { provider: "gmail" });
    log.info("server is Gmail, using label-aware sync", { account: accountId });
  }

  async #connect(): Promise<ImapFlow> {
    const epoch = this.#epoch;
    const client = await this.#open();
    if (this.#closing || epoch !== this.#epoch) {
      client.close();
      throw new FlintError("network", "Sync stopped.");
    }
    client.on("close", () => {
      if (this.#client === client) {
        this.#client = null;
        this.#lastActivityAt = 0;
        if (!this.#stopped && this.#o.useIdle !== false) this.#wake();
      }
    });
    this.#client = client;
    this.#lastActivityAt = this.#now();
    return client;
  }

  #clearIdleRetry(): void {
    if (this.#idleRetryTimer) {
      clearTimeout(this.#idleRetryTimer);
      this.#idleRetryTimer = null;
    }
  }

  #clearInboxPoll(): void {
    if (this.#inboxPollTimer) {
      clearInterval(this.#inboxPollTimer);
      this.#inboxPollTimer = null;
    }
  }

  #startInboxPoll(): void {
    if (this.#stopped || this.#inboxPollTimer) return;
    const base = this.#o.inboxPollMs ?? 20_000;
    if (base <= 0) return;
    const ms = base >= 10_000 ? Math.round(base * (0.9 + Math.random() * 0.2)) : base;
    log.info("server does not support IDLE, polling INBOX", { account: this.#o.accountId, intervalMs: ms });
    this.#inboxPollTimer = setInterval(() => {
      if (!this.#stopped) void this.#syncInboxFast(true);
    }, ms);
    this.#inboxPollTimer.unref?.();
  }

  #scheduleIdleReconnect(overrideDelayMs?: number): void {
    if (this.#stopped || this.#idleRetryTimer || this.#idleClient?.usable) return;
    const wait = overrideDelayMs ?? this.#idleRetryDelay;
    if (overrideDelayMs === undefined) this.#idleRetryDelay = Math.min(this.#idleRetryDelay * 2, 60_000);
    this.#idleRetryTimer = setTimeout(() => {
      this.#idleRetryTimer = null;
      if (!this.#stopped) void this.#startIdle(true);
    }, wait);
    this.#idleRetryTimer.unref?.();
  }

  #startIdle(catchUpOnConnect = false): Promise<void> {
    if (this.#idleClient?.usable || this.#inboxPollTimer || this.#stopped) return Promise.resolve();
    if (this.#idleConnecting) return this.#idleConnecting;
    const run = this.#startIdleInner(catchUpOnConnect).finally(() => {
      if (this.#idleConnecting === run) this.#idleConnecting = null;
    });
    this.#idleConnecting = run;
    return run;
  }

  async #startIdleInner(catchUpOnConnect: boolean): Promise<void> {
    if (this.#idleClient?.usable || this.#inboxPollTimer || this.#stopped) return;
    const inboxOnly = this.#o.inboxOnlyIdle === true && this.#o.useIdle === false;
    const remainingCooldown = this.#connectionLimitUntil - this.#now();
    if (remainingCooldown > 0) {
      if (inboxOnly && !this.#stopped) this.#scheduleIdleReconnect(remainingCooldown);
      return;
    }
    this.#clearIdleRetry();
    this.#idleClient = null;
    // If the main client is already connected and advertises no IDLE, fall back directly without opening a second login.
    if (inboxOnly && this.#client?.usable && !this.#client.capabilities.has("IDLE")) {
      this.#startInboxPoll();
      return;
    }
    const epoch = this.#epoch;
    let client: ImapFlow;
    try {
      client = await this.#open();
    } catch (error) {
      log.debug("idle connection skipped", { reason: (error as Error).message });
      if (inboxOnly && !this.#stopped) {
        const cooldown = this.#connectionLimitUntil - this.#now();
        this.#scheduleIdleReconnect(cooldown > 0 ? cooldown : undefined);
      }
      return;
    }
    if (this.#stopped || epoch !== this.#epoch) {
      client.close();
      return;
    }
    if (!client.capabilities.has("IDLE")) {
      closeClientGracefully(client);
      if (inboxOnly && !this.#stopped) this.#startInboxPoll();
      return;
    }
    try {
      await client.mailboxOpen("INBOX", { readOnly: true });
    } catch (error) {
      log.debug("idle could not open the inbox", { reason: (error as Error).message });
      client.close();
      if (inboxOnly && !this.#stopped) this.#scheduleIdleReconnect();
      return;
    }
    if (this.#stopped || epoch !== this.#epoch) {
      client.close();
      return;
    }
    this.#idleRetryDelay = 5000;
    if (inboxOnly) {
      // Fast track: react immediately to newly arrived INBOX mail (verification codes, new messages).
      // If the IDLE socket drops (e.g. proxy or server idle timeout), self-heal quietly within seconds
      // without triggering full multi-folder syncs or offline alerts.
      client.on("exists", () => {
        if (!this.#stopped) void this.#syncInboxFast();
      });
      client.on("close", () => {
        if (this.#idleClient === client) {
          this.#idleClient = null;
          if (!this.#stopped) this.#scheduleIdleReconnect();
        }
      });
      if (catchUpOnConnect) void this.#syncInboxFast();
    } else {
      const wake = () => this.#wake();
      client.on("exists", wake);
      client.on("expunge", wake);
      client.on("flags", wake);
      client.on("close", () => {
        if (this.#idleClient === client) {
          this.#idleClient = null;
          if (!this.#stopped) this.#wake();
        }
      });
    }
    this.#idleClient = client;
    void (async () => {
      try {
        while (!this.#stopped && this.#idleClient === client && client.usable) await client.idle();
      } catch (error) {
        log.debug("idle ended", { reason: (error as Error).message });
      } finally {
        if (inboxOnly && this.#idleClient === client) {
          this.#idleClient = null;
          client.close();
          if (!this.#stopped) this.#scheduleIdleReconnect();
        }
      }
    })();
  }

  /** Fast incremental pull of newly arrived INBOX mail only (triggered by lightweight IDLE `exists` or non-IDLE INBOX poll). */
  #syncInboxFast(coalesce = false): Promise<void> {
    if (coalesce && this.#inboxFastRunning) return this.#cycle;
    this.#inboxFastRunning = true;
    const next = this.#cycle.catch(() => undefined).then(async () => {
      try {
        if (this.#stopped) return;
        const pullOnce = async () => {
          const client = await this.#ensureClient();
          const { store, accountId } = this.#o;
          const allFolder = store.getFolderByRole(accountId, "all");
          const gmail = this.#isGmail(client) && Boolean(allFolder);
          const target = gmail ? allFolder : store.getFolderByRole(accountId, "inbox");
          if (!target) return;
          await this.#syncOneFolder(client, target, gmail, undefined, true);
        };
        try {
          await pullOnce();
        } catch (firstError) {
          // The main IMAP socket may have gone stale between polls; reset and retry once immediately.
          this.resetConnection();
          try {
            await pullOnce();
          } catch (retryError) {
            log.debug("fast inbox sync skipped", { account: this.#o.accountId, reason: (retryError as Error).message || (firstError as Error).message });
          }
        }
      } finally {
        this.#inboxFastRunning = false;
      }
    });
    this.#cycle = next;
    return next;
  }

  #closeClients(): void {
    this.#epoch += 1;
    this.#clearIdleRetry();
    this.#clearInboxPoll();
    const clients = [this.#client, this.#idleClient];
    this.#client = null;
    this.#idleClient = null;
    this.#connecting = null;
    this.#lastActivityAt = 0;
    for (const c of clients) {
      if (!c) continue;
      closeClientGracefully(c);
    }
  }

  // ---------- cycle ----------

  #isGmail(client: ImapFlow): boolean {
    return this.#o.store.requireAccount(this.#o.accountId).provider === "gmail" && client.capabilities.has("X-GM-EXT-1");
  }

  #emitChanged(threadIds: ThreadId[]): void {
    if (threadIds.length) this.#o.emit({ type: "mail_changed", accountId: this.#o.accountId, threadIds: [...new Set(threadIds)] });
  }

  #discoverFolders(list: Awaited<ReturnType<ImapFlow["list"]>>): Folder[] {
    const { store, accountId } = this.#o;
    return classifyMailboxes(list).map((e) => store.upsertFolder(accountId, { path: e.path, name: e.name, delimiter: e.delimiter, role: e.role, specialUse: e.specialUse }));
  }

  #targets(folders: Folder[], gmail: boolean): Folder[] {
    if (gmail) {
      const byRole = new Map(folders.filter((f) => f.role).map((f) => [f.role!, f] as const));
      return GMAIL_SYNC_ROLES.map((r) => byRole.get(r)).filter((f): f is Folder => Boolean(f));
    }
    const picked = new Map<MailboxRole, Folder>();
    for (const f of folders) if (f.role && GENERIC_ROLES.has(f.role) && !picked.has(f.role)) picked.set(f.role, f);
    const ordered = ROLE_ORDER.map((r) => picked.get(r)).filter((f): f is Folder => Boolean(f));
    const extra = folders.filter((f) => !f.role && this.#o.store.getFolderSyncState(f.id).uidValidity !== null);
    return [...ordered, ...extra];
  }

  async #syncCycle(): Promise<void> {
    const client = await this.#ensureClient();
    this.#setStatus({ state: "syncing", error: undefined });
    const folders = this.#discoverFolders(await client.list());
    // Gmail sync reads All Mail. When the user hides it from IMAP there is nothing to read the inbox from, so fall
    // back to the generic folder set (INBOX, Sent, ...) instead of syncing an empty mailbox without any error.
    const gmail = this.#isGmail(client) && folders.some((f) => f.role === "all");
    if (this.#isGmail(client) && !gmail) log.warn("Gmail hides All Mail from IMAP; syncing folders directly", { account: this.#o.accountId });
    const targets = this.#targets(folders, gmail);
    const pending: Batch[] = [];
    try {
      for (const folder of targets) {
        const isPriority = folder.role === "inbox" || (gmail && folder.role === "all");
        if (isPriority) {
          // Flush INBOX / All Mail notifications & body prefetch immediately instead of waiting for every other folder and reconcile.
          await this.#syncOneFolder(client, folder, gmail);
        } else {
          await this.#syncOneFolder(client, folder, gmail, pending);
        }
      }
      this.#cycles += 1;
      for (const folder of targets) await this.#reconcile(client, folder);
    } catch (error) {
      // A dropped connection mid-sync must not lose the follow-up work for batches that were already ingested
      // (their rows exist, so a retry would not collect them again).
      await this.#afterBatches(pending, gmail).catch((e: Error) => log.warn("follow-up after interrupted sync failed", { reason: e.message }));
      throw error;
    }
    await this.#afterBatches(pending, gmail);
    this.#lastActivityAt = this.#now();
    this.#setStatus({ state: "idle", error: undefined, progress: undefined, lastSyncAt: this.#now() });
  }

  async #syncOneFolder(client: ImapFlow, folder: Folder, gmail: boolean, sink?: Batch[], newOnly = false): Promise<void> {
    const { store, accountId } = this.#o;
    const pending: Batch[] = sink ?? [];
    const deps: FolderSyncDeps = {
      store, accountId, client, gmail, now: this.#now,
      labelPaths: (labels) => gmailLabelPaths(labels, (role) => store.getFolderByRole(accountId, role)?.path ?? null),
      initialDays: () => store.getSettings().sync.initialDays,
      collect: (b) => pending.push(b),
      changed: (ids) => this.#emitChanged(ids),
      progress: (progress) => this.#setStatus({ state: "syncing", progress }),
    };
    const prevMailbox = client.mailbox;
    const lock = await client.getMailboxLock(folder.path);
    try {
      // ImapFlow skips SELECT when the same mailbox is already selected on this socket, leaving
      // client.mailbox.uidNext / highestModseq stale across fast INBOX polls and IDLE wakes.
      if (prevMailbox && client.mailbox === prevMailbox && typeof client.mailboxOpen === "function") {
        await client.mailboxOpen(folder.path);
      }
      await syncFolder(deps, store.requireFolder(folder.id), { newOnly });
    } finally {
      lock.release();
    }
    if (!sink) await this.#afterBatches(pending, gmail);
  }

  async #reconcile(client: ImapFlow, folder: Folder): Promise<void> {
    const lock = await client.getMailboxLock(folder.path, { readOnly: true });
    try {
      // The count alone misses one message arriving while another is expunged (a late server Sent copy that
      // fileSentCopy then deletes); UIDNEXT moves on every arrival.
      const seen = client.mailbox ? `${client.mailbox.exists}:${client.mailbox.uidNext}` : "0:0";
      const periodic = this.#cycles % 15 === 0;
      if (!periodic && this.#lastSeen.get(folder.id) === seen) return;
      await reconcileExpunges({ store: this.#o.store, client, changed: (ids) => this.#emitChanged(ids) }, folder);
      this.#lastSeen.set(folder.id, seen);
    } finally {
      lock.release();
    }
  }

  /** Work that talks to the server again (rule actions, body prefetch) runs after the mailbox lock is released. */
  async #afterBatches(batches: Batch[], gmail: boolean): Promise<void> {
    const { store, accountId, emit } = this.#o;
    const inboxPath = store.getFolderByRole(accountId, "inbox")?.path ?? null;
    const windowMs = store.getSettings().sync.bodiesForRecentDays * DAY;
    for (const batch of batches) {
      await this.#prefetchBodies(batch, gmail, inboxPath, windowMs);
      if (batch.evaluated) {
        const touched = await applyOutcomeActions({ store, accountId, actions: this.actions, emit }, batch.outcomes);
        this.#emitChanged(touched);
        for (const event of newMailEvents({ store, accountId }, batch, inboxPath, this.#now())) emit(event);
      }
    }
  }

  async #prefetchBodies(batch: Batch, gmail: boolean, inboxPath: string | null, windowMs: number): Promise<void> {
    const cutoff = this.#now() - windowMs;
    const byUid = new Map(batch.items.map((i) => [i.uid, i]));
    const wanted = batch.outcomes.filter((o) => {
      const item = byUid.get(o.uid);
      if (!item || item.date < cutoff) return false;
      return gmail ? Boolean(item.gmLabels && inboxPath && item.gmLabels.includes(inboxPath)) : batch.folder.role === "inbox";
    });
    if (wanted.length === 0) return;
    // Small chunks, each under its own mailbox lock, so thread opens, attachment downloads and server actions
    // queued on the same connection are served between chunks instead of waiting for the whole batch.
    for (let i = 0; i < wanted.length; i += PREFETCH_CHUNK) {
      const chunk = wanted.slice(i, i + PREFETCH_CHUNK);
      try {
        await this.run((c) => withMailbox(c, batch.folder.path, async () => {
          const changed: ThreadId[] = [];
          for (const o of chunk) {
            try {
              const body = await loadBody(c, o.uid, batch.structures.get(o.uid));
              if (!body) continue;
              this.#o.store.setBody(o.messageRowId, { text: body.text, html: body.html });
              await captureInvite(c, { store: this.#o.store, accountId: this.#o.accountId, messageRowId: o.messageRowId, uid: o.uid, now: this.#now() });
              changed.push(o.threadId);
            } catch (error) {
              log.debug("body prefetch skipped a message", { reason: (error as Error).message });
            }
          }
          this.#emitChanged(changed);
        }, true));
      } catch (error) {
        log.warn("body prefetch failed", { reason: (error as Error).message });
        return;
      }
    }
  }
}
