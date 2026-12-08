import { resolveSrv } from "node:dns/promises";
import { logger } from "../../log";
import { FlintError, formatEwsUrl, type Address, type MailboxRole } from "../../types";
import { refreshSystemProxy } from "../proxy";
import { NtlmSession, type HttpResponse, type NtlmPostOptions } from "./ntlm";
import { decodeElementText, elementText, escapeXml, findElement, findElements, soapEnvelope, unescapeXml } from "./xml";

const log = logger("mail.ews");

export type EwsPost = (opts: NtlmPostOptions) => Promise<HttpResponse>;

export type EwsAuth = { username: string; password: string };

export type EwsFolder = {
  id: string;
  name: string;
  role: MailboxRole | null;
  folderClass: string | null;
  totalCount: number;
  unreadCount: number;
};

export type EwsAttachmentMeta = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  contentId: string | null;
  inline: boolean;
};

export type EwsMessageHeader = {
  itemId: string;
  changeKey: string | null;
  conversationId: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  subject: string;
  from: Address[];
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  date: number;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  hasAttachments: boolean;
  size: number;
  headers: Record<string, string>;
  attachments: EwsAttachmentMeta[];
};

export type EwsMessageBody = {
  html: string | null;
  text: string | null;
  attachments: EwsAttachmentMeta[];
  /** True when Exchange returned a MeetingRequest / MeetingCancellation / MeetingResponse item. */
  isMeetingItem?: boolean;
};

export type EwsSyncResult = {
  syncState: string;
  includesLastItem: boolean;
  created: string[];
  updated: string[];
  deleted: string[];
  readFlags: { itemId: string; isRead: boolean }[];
};

export type EwsFindResult = {
  itemIds: string[];
  totalCount: number;
  includesLastItem: boolean;
  nextOffset: number;
};

const WANTED_HEADERS = new Set([
  "list-unsubscribe",
  "list-unsubscribe-post",
  "list-id",
  "precedence",
  "auto-submitted",
  "x-flint-ref",
]);

const DISTINGUISHED_ROLES: readonly [string, MailboxRole][] = [
  ["inbox", "inbox"],
  ["sentitems", "sent"],
  ["drafts", "drafts"],
  ["deleteditems", "trash"],
  ["junkemail", "spam"],
  ["archive", "archive"],
];

const EXCHANGE_SYSTEM_FOLDERS = /^(Conversation Action Settings|Quick Step Settings|ExternalContacts|Recipient Cache|Sync Issues|同步问题|Conflicts|Local Failures|Server Failures|Social Activity Notifications|PersonMetadata|Yammer Root|Yammer 根目录|Feeds|RSS Feeds|RSS 源|RSS 订阅|Conversation History|对话历史记录|Inbound|Outbound|Files|文件|Outbox|发件箱|Notes|便笺|Journal|日记)$/i;

/** Resolves the EWS SOAP endpoint URL from a ServerConfig (re-exported from `@flint/core/types`). */
export { formatEwsUrl as resolveEwsUrl };

/** Discovers an Exchange hostname from `_autodiscover._tcp.<domain>` SRV records. */
export async function discoverEwsHostBySrv(
  domain: string,
  srvLookup: (name: string) => Promise<{ name: string; port: number; priority: number; weight: number }[]> = resolveSrv,
): Promise<{ host: string; port: number } | null> {
  try {
    const records = await srvLookup(`_autodiscover._tcp.${domain}`);
    if (!records.length) return null;
    records.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
    const best = records[0]!;
    const host = best.name.replace(/\.$/, "").toLowerCase();
    if (!host) return null;
    return { host, port: best.port || 443 };
  } catch {
    return null;
  }
}

function parseMailboxes(containerXml: string | null): Address[] {
  if (!containerXml) return [];
  const out: Address[] = [];
  for (const mb of findElements(containerXml, "Mailbox")) {
    const address = (elementText(mb.inner, "EmailAddress") ?? "").trim();
    if (!address) continue;
    const name = (elementText(mb.inner, "Name") ?? "").trim();
    out.push({ name: name === address ? "" : name, address });
  }
  return out;
}

function parseAttachments(xml: string): EwsAttachmentMeta[] {
  const attBlock = findElement(xml, "Attachments");
  if (!attBlock) return [];
  const out: EwsAttachmentMeta[] = [];
  for (const el of [...findElements(attBlock.inner, "FileAttachment"), ...findElements(attBlock.inner, "ItemAttachment")]) {
    const idEl = findElement(el.inner, "AttachmentId");
    const id = idEl?.attrs["Id"];
    if (!id) continue;
    const filename = (elementText(el.inner, "Name") ?? "attachment").trim() || "attachment";
    const contentType = (elementText(el.inner, "ContentType") ?? (el.name === "ItemAttachment" ? "message/rfc822" : "application/octet-stream")).trim().toLowerCase();
    const size = Number(elementText(el.inner, "Size") ?? "0") || 0;
    const rawCid = elementText(el.inner, "ContentId");
    const contentId = rawCid ? rawCid.trim().replace(/^<|>$/g, "") || null : null;
    const inline = (elementText(el.inner, "IsInline") ?? "").toLowerCase() === "true";
    out.push({ id, filename, contentType, size, contentId, inline });
  }
  return out;
}

function parseReferences(raw: string | null): string[] {
  if (!raw) return [];
  const ids = raw.match(/<[^>]+>/g);
  if (ids) return ids.map((s) => s.slice(1, -1).trim()).filter(Boolean);
  return raw.split(/\s+/).map((s) => s.replace(/^<|>$/g, "").trim()).filter(Boolean);
}

function parseMessageHeader(msgXml: string): EwsMessageHeader | null {
  const idEl = findElement(msgXml, "ItemId");
  const itemId = idEl?.attrs["Id"];
  if (!itemId) return null;
  const changeKey = idEl.attrs["ChangeKey"] ?? null;
  const convEl = findElement(msgXml, "ConversationId");
  const conversationId = convEl?.attrs["Id"] ?? null;

  const subject = elementText(msgXml, "Subject") ?? "";
  const receivedStr = elementText(msgXml, "DateTimeReceived") ?? elementText(msgXml, "DateTimeSent") ?? elementText(msgXml, "DateTimeCreated");
  const parsedDate = receivedStr ? Date.parse(receivedStr) : NaN;
  const date = Number.isFinite(parsedDate) ? parsedDate : Date.now();
  const size = Number(elementText(msgXml, "Size") ?? "0") || 0;
  const seen = (elementText(msgXml, "IsRead") ?? "").toLowerCase() === "true";
  const draft = (elementText(msgXml, "IsDraft") ?? "").toLowerCase() === "true";
  const hasAttachments = (elementText(msgXml, "HasAttachments") ?? "").toLowerCase() === "true";

  const flagBlock = findElement(msgXml, "Flag");
  const flagged = (flagBlock ? elementText(flagBlock.inner, "FlagStatus") : null) === "Flagged";

  // PR_LAST_VERB_EXECUTED (0x1081): 102 = ReplyToSender, 103 = ReplyToAll.
  let answered = false;
  for (const ext of findElements(msgXml, "ExtendedProperty")) {
    const uri = findElement(ext.inner, "ExtendedFieldURI");
    if (uri?.attrs["PropertyTag"]?.toLowerCase() === "0x1081") {
      const val = Number(elementText(ext.inner, "Value") ?? "0");
      if (val === 102 || val === 103) answered = true;
    }
  }

  const fromBlock = findElement(msgXml, "From") ?? findElement(msgXml, "Sender");
  const from = parseMailboxes(fromBlock?.inner ?? null);
  const to = parseMailboxes(findElement(msgXml, "ToRecipients")?.inner ?? null);
  const cc = parseMailboxes(findElement(msgXml, "CcRecipients")?.inner ?? null);
  const bcc = parseMailboxes(findElement(msgXml, "BccRecipients")?.inner ?? null);
  const replyTo = parseMailboxes(findElement(msgXml, "ReplyTo")?.inner ?? null);

  const headers: Record<string, string> = {};
  let headerInReplyTo: string | null = null;
  let headerRefs: string | null = null;
  let headerMsgId: string | null = null;
  const headerBlock = findElement(msgXml, "InternetMessageHeaders");
  if (headerBlock) {
    for (const h of findElements(headerBlock.inner, "InternetMessageHeader")) {
      const name = (h.attrs["HeaderName"] ?? "").trim().toLowerCase();
      const val = unescapeXml(h.inner).trim();
      if (!name || !val) continue;
      if (WANTED_HEADERS.has(name) && !(name in headers)) headers[name] = val;
      if (name === "in-reply-to" && !headerInReplyTo) headerInReplyTo = val;
      if (name === "references" && !headerRefs) headerRefs = val;
      if (name === "message-id" && !headerMsgId) headerMsgId = val;
    }
  }

  const messageId = (elementText(msgXml, "InternetMessageId") ?? headerMsgId)?.trim() || null;
  const inReplyTo = (elementText(msgXml, "InReplyTo") ?? headerInReplyTo)?.trim() || null;
  const references = parseReferences(elementText(msgXml, "References") ?? headerRefs);
  const attachments = parseAttachments(msgXml);

  return {
    itemId,
    changeKey,
    conversationId,
    messageId,
    inReplyTo,
    references,
    subject,
    from,
    to,
    cc,
    bcc,
    replyTo,
    date,
    seen,
    flagged,
    answered,
    draft,
    hasAttachments: hasAttachments || attachments.some((a) => !a.inline),
    size,
    headers,
    attachments,
  };
}

export class EwsError extends FlintError {
  constructor(code: FlintError["code"], message: string, public readonly responseCode?: string) {
    super(code, message);
    this.name = "EwsError";
  }
}

function describeTransportError(err: unknown): FlintError {
  if (err instanceof FlintError) return err;
  const e = err as { code?: string; message?: string };
  const code = e?.code ?? "";
  const msg = e?.message ?? String(err);
  log.warn("EWS request failed", { code, message: msg.slice(0, 300) });
  if (["ENOTFOUND", "EAI_AGAIN"].includes(code)) {
    return new FlintError("network", "Could not find the Exchange server. Check the server address.");
  }
  if (/certificate|self.signed|CERT_|SSL|TLS/i.test(code + msg)) {
    return new FlintError("network", "The Exchange server's security certificate was not accepted.");
  }
  void refreshSystemProxy();
  return new FlintError("network", "Could not connect to the Exchange EWS server. Check the server address and network.");
}

const WRITE_BATCH_SIZE = 50;
const FOLDER_PAGE_SIZE = 200;
const MAX_FOLDER_PAGES = 5;

export class EwsClient {
  readonly url: string;
  readonly #auth: EwsAuth;
  readonly #post: EwsPost | null;
  readonly #session: NtlmSession | null;
  readonly #timeoutMs: number;

  constructor(url: string, auth: EwsAuth, opts: { post?: EwsPost; timeoutMs?: number } = {}) {
    this.url = url;
    this.#auth = auth;
    this.#post = opts.post ?? null;
    this.#session = opts.post ? null : new NtlmSession(url, auth.username, auth.password);
    this.#timeoutMs = opts.timeoutMs ?? 30_000;
  }

  /** Closes the underlying persistent keep-alive socket (if any). */
  close(): void {
    this.#session?.close();
  }

  async soap(bodyXml: string, soapAction?: string): Promise<string> {
    let res: HttpResponse;
    const body = soapEnvelope(bodyXml);
    const headers: Record<string, string> = soapAction ? { SOAPAction: `"${soapAction}"` } : {};
    try {
      res = this.#post
        ? await this.#post({
          url: this.url,
          username: this.#auth.username,
          password: this.#auth.password,
          body,
          headers,
          timeoutMs: this.#timeoutMs,
        })
        : await this.#session!.post({ body, headers, timeoutMs: this.#timeoutMs });
    } catch (error) {
      throw describeTransportError(error);
    }

    if (res.status === 401) {
      throw new EwsError("auth", "The Exchange server rejected the username or password.");
    }
    if (res.status === 403) {
      throw new EwsError("auth", "Exchange EWS access is denied for this account.");
    }
    if (res.status === 404) {
      throw new EwsError("network", "Exchange EWS endpoint was not found at this server address.");
    }
    if (res.status >= 500) {
      const fault = elementText(res.body, "faultstring") ?? elementText(res.body, "MessageText");
      const code = elementText(res.body, "ResponseCode") ?? undefined;
      if (code === "ErrorNonExistentMailbox" || /nonexistentmailbox/i.test(res.body)) {
        throw new EwsError("auth", "The Exchange server has no mailbox for this account.", code);
      }
      throw new EwsError("network", fault ? `Exchange server error: ${fault.slice(0, 180)}` : `Exchange server returned HTTP ${res.status}.`, code);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new EwsError("network", `Exchange server returned HTTP ${res.status}.`);
    }
    return res.body;
  }

  /** Verifies credentials and mailbox access by fetching the Inbox folder metadata. */
  async testConnection(): Promise<{ displayName: string; totalCount: number; unreadCount: number }> {
    const xml = await this.soap(
      `<m:GetFolder><m:FolderShape><t:BaseShape>Default</t:BaseShape></m:FolderShape>`
      + `<m:FolderIds><t:DistinguishedFolderId Id="inbox"/></m:FolderIds></m:GetFolder>`,
    );
    const msg = findElement(xml, "GetFolderResponseMessage");
    if (!msg || msg.attrs["ResponseClass"] !== "Success") {
      const code = msg ? elementText(msg.inner, "ResponseCode") ?? undefined : undefined;
      const text = msg ? elementText(msg.inner, "MessageText") ?? "Could not open Inbox." : "Unexpected Exchange response.";
      throw new EwsError(code === "ErrorAccessDenied" ? "auth" : "network", text, code);
    }
    const folder = findElement(msg.inner, "Folder");
    return {
      displayName: (folder ? elementText(folder.inner, "DisplayName") : null) ?? "Inbox",
      totalCount: Number(folder ? elementText(folder.inner, "TotalCount") : "0") || 0,
      unreadCount: Number(folder ? elementText(folder.inner, "UnreadCount") : "0") || 0,
    };
  }

  /** Lists well-known mail folders plus all user-created mail folders (`IPF.Note`). */
  async listFolders(): Promise<EwsFolder[]> {
    const distinguishedXml = DISTINGUISHED_ROLES
      .map(([id]) => `<t:DistinguishedFolderId Id="${id}"/>`)
      .join("");
    const wellKnownRes = await this.soap(
      `<m:GetFolder><m:FolderShape><t:BaseShape>Default</t:BaseShape></m:FolderShape>`
      + `<m:FolderIds>${distinguishedXml}</m:FolderIds></m:GetFolder>`,
    );

    const byId = new Map<string, EwsFolder>();
    const messages = findElements(wellKnownRes, "GetFolderResponseMessage");
    messages.forEach((msg, idx) => {
      if (msg.attrs["ResponseClass"] !== "Success") return;
      const folderEl = findElement(msg.inner, "Folder");
      if (!folderEl) return;
      const id = findElement(folderEl.inner, "FolderId")?.attrs["Id"];
      if (!id) return;
      const role = DISTINGUISHED_ROLES[idx]?.[1] ?? null;
      byId.set(id, {
        id,
        name: elementText(folderEl.inner, "DisplayName") ?? role ?? "Folder",
        role,
        folderClass: elementText(folderEl.inner, "FolderClass"),
        totalCount: Number(elementText(folderEl.inner, "TotalCount") ?? "0") || 0,
        unreadCount: Number(elementText(folderEl.inner, "UnreadCount") ?? "0") || 0,
      });
    });

    // Discover user-created mail folders recursively under msgfolderroot (paginated up to 1,000 folders).
    let offset = 0;
    for (let page = 0; page < MAX_FOLDER_PAGES; page++) {
      const findRes = await this.soap(
        `<m:FindFolder Traversal="Deep">`
        + `<m:FolderShape><t:BaseShape>Default</t:BaseShape></m:FolderShape>`
        + `<m:IndexedPageFolderView MaxEntriesReturned="${FOLDER_PAGE_SIZE}" Offset="${offset}" BasePoint="Beginning"/>`
        + `<m:ParentFolderIds><t:DistinguishedFolderId Id="msgfolderroot"/></m:ParentFolderIds>`
        + `</m:FindFolder>`,
      );
      const findMsg = findElement(findRes, "FindFolderResponseMessage");
      if (findMsg?.attrs["ResponseClass"] !== "Success") break;
      const root = findElement(findMsg.inner, "RootFolder");
      for (const folderEl of findElements(findMsg.inner, "Folder")) {
        const id = findElement(folderEl.inner, "FolderId")?.attrs["Id"];
        if (!id || byId.has(id)) continue;
        const folderClass = elementText(folderEl.inner, "FolderClass");
        // Keep mail folders only (skip IPF.Appointment, IPF.Contact, IPF.Task, IPF.StickyNote, etc.).
        if (folderClass && !/^IPF\.Note(\.|$)/i.test(folderClass)) continue;
        const name = (elementText(folderEl.inner, "DisplayName") ?? "").trim();
        const totalCount = Number(elementText(folderEl.inner, "TotalCount") ?? "0") || 0;
        if (!name || (EXCHANGE_SYSTEM_FOLDERS.test(name) && totalCount === 0)) continue;
        byId.set(id, {
          id,
          name,
          role: null,
          folderClass,
          totalCount,
          unreadCount: Number(elementText(folderEl.inner, "UnreadCount") ?? "0") || 0,
        });
      }
      const includesLast = (root?.attrs["IncludesLastItemInRange"] ?? "true").toLowerCase() === "true";
      if (includesLast) break;
      const next = Number(root?.attrs["IndexedPagingOffset"] ?? String(offset + FOLDER_PAGE_SIZE));
      if (!Number.isFinite(next) || next <= offset) break;
      offset = next;
    }

    return [...byId.values()];
  }

  /** Returns the total number of items in one folder (lightweight GetFolder call). */
  async getFolderTotalCount(folderId: string): Promise<number | null> {
    const xml = await this.soap(
      `<m:GetFolder><m:FolderShape><t:BaseShape>Default</t:BaseShape></m:FolderShape>`
      + `<m:FolderIds><t:FolderId Id="${escapeXml(folderId)}"/></m:FolderIds></m:GetFolder>`,
    );
    const msg = findElement(xml, "GetFolderResponseMessage");
    if (!msg || msg.attrs["ResponseClass"] !== "Success") return null;
    const raw = elementText(msg.inner, "TotalCount");
    const n = raw !== null ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : null;
  }

  /** Lists item IDs in a folder sorted newest-first, with optional date cutoff or AQS search query. */
  async findItems(
    folderId: string,
    opts: { offset?: number; limit?: number; sinceMs?: number; queryString?: string } = {},
  ): Promise<EwsFindResult> {
    const offset = Math.max(0, opts.offset ?? 0);
    const limit = Math.max(1, Math.min(200, opts.limit ?? 100));
    const restriction = opts.sinceMs !== undefined && !opts.queryString
      ? `<m:Restriction><t:IsGreaterThanOrEqualTo><t:FieldURI FieldURI="item:DateTimeReceived"/><t:FieldURIOrConstant><t:Constant Value="${escapeXml(new Date(opts.sinceMs).toISOString())}"/></t:FieldURIOrConstant></t:IsGreaterThanOrEqualTo></m:Restriction>`
      : "";
    const sortOrder = `<m:SortOrder><t:FieldOrder Order="Descending"><t:FieldURI FieldURI="item:DateTimeReceived"/></t:FieldOrder></m:SortOrder>`;
    const query = opts.queryString ? `<m:QueryString>${escapeXml(opts.queryString)}</m:QueryString>` : "";

    const xml = await this.soap(
      `<m:FindItem Traversal="Shallow">`
      + `<m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape>`
      + `<m:IndexedPageItemView MaxEntriesReturned="${limit}" Offset="${offset}" BasePoint="Beginning"/>`
      + restriction
      + sortOrder
      + `<m:ParentFolderIds><t:FolderId Id="${escapeXml(folderId)}"/></m:ParentFolderIds>`
      + query
      + `</m:FindItem>`,
    );

    const msg = findElement(xml, "FindItemResponseMessage");
    if (!msg || msg.attrs["ResponseClass"] !== "Success") {
      const code = msg ? elementText(msg.inner, "ResponseCode") ?? undefined : undefined;
      const text = msg ? elementText(msg.inner, "MessageText") ?? "FindItem failed." : "Unexpected FindItem response.";
      throw new EwsError("network", text, code);
    }
    const root = findElement(msg.inner, "RootFolder");
    const totalCount = Number(root?.attrs["TotalItemsInView"] ?? "0") || 0;
    const includesLastItem = (root?.attrs["IncludesLastItemInRange"] ?? "true").toLowerCase() === "true";
    const nextOffset = Number(root?.attrs["IndexedPagingOffset"] ?? String(offset + limit)) || (offset + limit);
    const itemIds: string[] = [];
    const itemsEl = root ? findElement(root.inner, "Items") : null;
    if (itemsEl) {
      for (const idEl of findElements(itemsEl.inner, "ItemId")) {
        const id = idEl.attrs["Id"];
        if (id) itemIds.push(id);
      }
    }
    return { itemIds, totalCount, includesLastItem, nextOffset };
  }

  /** Incremental folder item sync via EWS SyncFolderItems. */
  async syncFolderItems(folderId: string, syncState: string | null, maxChanges = 100): Promise<EwsSyncResult> {
    const stateXml = syncState ? `<m:SyncState>${escapeXml(syncState)}</m:SyncState>` : "";
    const xml = await this.soap(
      `<m:SyncFolderItems>`
      + `<m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape>`
      + `<m:SyncFolderId><t:FolderId Id="${escapeXml(folderId)}"/></m:SyncFolderId>`
      + stateXml
      + `<m:MaxChangesReturned>${Math.max(1, Math.min(512, maxChanges))}</m:MaxChangesReturned>`
      + `</m:SyncFolderItems>`,
    );
    const msg = findElement(xml, "SyncFolderItemsResponseMessage");
    if (!msg || msg.attrs["ResponseClass"] !== "Success") {
      const code = msg ? elementText(msg.inner, "ResponseCode") ?? undefined : undefined;
      const text = msg ? elementText(msg.inner, "MessageText") ?? "SyncFolderItems failed." : "Unexpected SyncFolderItems response.";
      throw new EwsError("network", text, code);
    }
    const nextSyncState = elementText(msg.inner, "SyncState") ?? "";
    const includesLastItem = (elementText(msg.inner, "IncludesLastItemInRange") ?? "true").toLowerCase() === "true";
    const changesEl = findElement(msg.inner, "Changes");
    const created: string[] = [];
    const updated: string[] = [];
    const deleted: string[] = [];
    const readFlags: { itemId: string; isRead: boolean }[] = [];

    if (changesEl) {
      for (const el of findElements(changesEl.inner, "Create")) {
        const id = findElement(el.inner, "ItemId")?.attrs["Id"];
        if (id) created.push(id);
      }
      for (const el of findElements(changesEl.inner, "Update")) {
        const id = findElement(el.inner, "ItemId")?.attrs["Id"];
        if (id) updated.push(id);
      }
      for (const el of findElements(changesEl.inner, "Delete")) {
        const id = findElement(el.inner, "ItemId")?.attrs["Id"];
        if (id) deleted.push(id);
      }
      for (const el of findElements(changesEl.inner, "ReadFlagChange")) {
        const id = findElement(el.inner, "ItemId")?.attrs["Id"];
        const isRead = (elementText(el.inner, "IsRead") ?? "").toLowerCase() === "true";
        if (id) readFlags.push({ itemId: id, isRead });
      }
    }

    return { syncState: nextSyncState, includesLastItem, created, updated, deleted, readFlags };
  }

  /** Fetches structured headers, flags, recipients, and attachment metadata for a batch of item IDs. */
  async getItemHeaders(itemIds: string[]): Promise<EwsMessageHeader[]> {
    if (itemIds.length === 0) return [];
    const out: EwsMessageHeader[] = [];
    const chunkSize = 25;
    for (let i = 0; i < itemIds.length; i += chunkSize) {
      const batch = itemIds.slice(i, i + chunkSize);
      const idsXml = batch.map((id) => `<t:ItemId Id="${escapeXml(id)}"/>`).join("");
      const xml = await this.soap(
        `<m:GetItem>`
        + `<m:ItemShape>`
        + `<t:BaseShape>IdOnly</t:BaseShape>`
        + `<t:AdditionalProperties>`
        + `<t:FieldURI FieldURI="item:Subject"/>`
        + `<t:FieldURI FieldURI="item:DateTimeReceived"/>`
        + `<t:FieldURI FieldURI="item:DateTimeSent"/>`
        + `<t:FieldURI FieldURI="item:Size"/>`
        + `<t:FieldURI FieldURI="item:HasAttachments"/>`
        + `<t:FieldURI FieldURI="item:Attachments"/>`
        + `<t:FieldURI FieldURI="item:ConversationId"/>`
        + `<t:FieldURI FieldURI="item:IsDraft"/>`
        + `<t:FieldURI FieldURI="item:Flag"/>`
        + `<t:FieldURI FieldURI="item:InternetMessageHeaders"/>`
        + `<t:FieldURI FieldURI="message:From"/>`
        + `<t:FieldURI FieldURI="message:Sender"/>`
        + `<t:FieldURI FieldURI="message:ToRecipients"/>`
        + `<t:FieldURI FieldURI="message:CcRecipients"/>`
        + `<t:FieldURI FieldURI="message:BccRecipients"/>`
        + `<t:FieldURI FieldURI="message:ReplyTo"/>`
        + `<t:FieldURI FieldURI="message:IsRead"/>`
        + `<t:FieldURI FieldURI="message:InternetMessageId"/>`
        + `<t:FieldURI FieldURI="message:References"/>`
        + `<t:FieldURI FieldURI="item:InReplyTo"/>`
        + `<t:ExtendedFieldURI PropertyTag="0x1081" PropertyType="Integer"/>`
        + `</t:AdditionalProperties>`
        + `</m:ItemShape>`
        + `<m:ItemIds>${idsXml}</m:ItemIds>`
        + `</m:GetItem>`,
      );

      for (const msg of findElements(xml, "GetItemResponseMessage")) {
        if (msg.attrs["ResponseClass"] !== "Success") continue;
        const itemsEl = findElement(msg.inner, "Items");
        if (!itemsEl) continue;
        // Exchange returns <t:Message>, <t:MeetingRequest>, <t:MeetingResponse>, <t:MeetingCancellation>, <t:PostItem>, etc.
        const parsed = parseMessageHeader(itemsEl.inner);
        if (parsed) out.push(parsed);
      }
    }
    return out;
  }

  /** Fetches the HTML/text body and full attachment metadata for one message. */
  async getItemBody(itemId: string): Promise<EwsMessageBody> {
    const xml = await this.soap(
      `<m:GetItem>`
      + `<m:ItemShape>`
      + `<t:BaseShape>IdOnly</t:BaseShape>`
      + `<t:BodyType>Best</t:BodyType>`
      + `<t:AdditionalProperties>`
      + `<t:FieldURI FieldURI="item:Body"/>`
      + `<t:FieldURI FieldURI="item:TextBody"/>`
      + `<t:FieldURI FieldURI="item:Attachments"/>`
      + `</t:AdditionalProperties>`
      + `</m:ItemShape>`
      + `<m:ItemIds><t:ItemId Id="${escapeXml(itemId)}"/></m:ItemIds>`
      + `</m:GetItem>`,
    );
    const msg = findElement(xml, "GetItemResponseMessage");
    if (!msg || msg.attrs["ResponseClass"] !== "Success") {
      const code = msg ? elementText(msg.inner, "ResponseCode") ?? undefined : undefined;
      if (code === "ErrorItemNotFound") throw new FlintError("not_found", "That message is no longer on the server.");
      throw new EwsError("network", (msg && elementText(msg.inner, "MessageText")) || "Could not load message body.", code);
    }
    const itemsEl = findElement(msg.inner, "Items");
    const inner = itemsEl?.inner ?? msg.inner;
    const isMeetingItem = /<(?:[A-Za-z_][\w.-]*:)?Meeting(?:Request|Cancellation|Response)(?=[\s/>])/i.test(inner);
    const bodyEl = findElement(inner, "Body");
    const bodyType = (bodyEl?.attrs["BodyType"] ?? "Text").toLowerCase();
    const rawBody = bodyEl ? decodeElementText(bodyEl.inner) : null;
    const textBody = elementText(inner, "TextBody");
    const html = bodyType === "html" ? (rawBody ?? null) : null;
    const text = bodyType === "html" ? (textBody ?? null) : (rawBody ?? textBody ?? null);
    const attachments = parseAttachments(inner);
    return { html, text, attachments, ...(isMeetingItem ? { isMeetingItem } : {}) };
  }

  /** Downloads the full raw RFC822 MIME message (used for `.eml` export and `.ics` invite parsing). */
  async getItemMime(itemId: string): Promise<Buffer> {
    const xml = await this.soap(
      `<m:GetItem>`
      + `<m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:IncludeMimeContent>true</t:IncludeMimeContent></m:ItemShape>`
      + `<m:ItemIds><t:ItemId Id="${escapeXml(itemId)}"/></m:ItemIds>`
      + `</m:GetItem>`,
    );
    const msg = findElement(xml, "GetItemResponseMessage");
    if (!msg || msg.attrs["ResponseClass"] !== "Success") {
      throw new FlintError("not_found", "That message is no longer on the server.");
    }
    const b64 = elementText(msg.inner, "MimeContent");
    if (!b64) throw new FlintError("not_found", "The server returned no raw MIME content for this message.");
    return Buffer.from(b64.replace(/\s+/g, ""), "base64");
  }

  /** Downloads one attachment's raw bytes by EWS AttachmentId. */
  async getAttachment(attachmentId: string): Promise<Buffer> {
    const xml = await this.soap(
      `<m:GetAttachment>`
      + `<m:AttachmentShape><t:IncludeMimeContent>true</t:IncludeMimeContent></m:AttachmentShape>`
      + `<m:AttachmentIds><t:AttachmentId Id="${escapeXml(attachmentId)}"/></m:AttachmentIds>`
      + `</m:GetAttachment>`,
    );
    const msg = findElement(xml, "GetAttachmentResponseMessage");
    if (!msg || msg.attrs["ResponseClass"] !== "Success") {
      throw new FlintError("not_found", "That attachment is no longer on the server.");
    }
    const b64 = elementText(msg.inner, "Content") ?? elementText(msg.inner, "MimeContent");
    if (b64 === null) throw new FlintError("not_found", "That attachment has no downloadable content.");
    return Buffer.from(b64.replace(/\s+/g, ""), "base64");
  }

  async #runBatched(
    itemIds: string[],
    buildSoap: (batch: string[]) => string,
    responseTag: string,
    fallbackError: string,
    ignoreCodes: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    for (let i = 0; i < itemIds.length; i += WRITE_BATCH_SIZE) {
      const batch = itemIds.slice(i, i + WRITE_BATCH_SIZE);
      const xml = await this.soap(buildSoap(batch));
      const failed = findElements(xml, responseTag).find((m) => {
        if (m.attrs["ResponseClass"] === "Success") return false;
        const code = elementText(m.inner, "ResponseCode") ?? "";
        return !ignoreCodes.has(code);
      });
      if (failed) {
        throw new EwsError(
          "network",
          elementText(failed.inner, "MessageText") ?? fallbackError,
          elementText(failed.inner, "ResponseCode") ?? undefined,
        );
      }
    }
  }

  /** Marks items as read or unread on Exchange (batched to stay within Exchange request limits). */
  async setRead(itemIds: string[], read: boolean): Promise<void> {
    await this.#runBatched(
      itemIds,
      (batch) => {
        const changes = batch.map((id) =>
          `<t:ItemChange><t:ItemId Id="${escapeXml(id)}"/>`
          + `<t:Updates><t:SetItemField><t:FieldURI FieldURI="message:IsRead"/>`
          + `<t:Message><t:IsRead>${read ? "true" : "false"}</t:IsRead></t:Message>`
          + `</t:SetItemField></t:Updates></t:ItemChange>`,
        ).join("");
        return `<m:UpdateItem ConflictResolution="AlwaysOverwrite" MessageDisposition="SaveOnly"><m:ItemChanges>${changes}</m:ItemChanges></m:UpdateItem>`;
      },
      "UpdateItemResponseMessage",
      "Could not update read state.",
    );
  }

  /** Marks items as flagged (pinned) or unflagged on Exchange. */
  async setFlagged(itemIds: string[], flagged: boolean): Promise<void> {
    const status = flagged ? "Flagged" : "NotFlagged";
    await this.#runBatched(
      itemIds,
      (batch) => {
        const changes = batch.map((id) =>
          `<t:ItemChange><t:ItemId Id="${escapeXml(id)}"/>`
          + `<t:Updates><t:SetItemField><t:FieldURI FieldURI="item:Flag"/>`
          + `<t:Message><t:Flag><t:FlagStatus>${status}</t:FlagStatus></t:Flag></t:Message>`
          + `</t:SetItemField></t:Updates></t:ItemChange>`,
        ).join("");
        return `<m:UpdateItem ConflictResolution="AlwaysOverwrite" MessageDisposition="SaveOnly"><m:ItemChanges>${changes}</m:ItemChanges></m:UpdateItem>`;
      },
      "UpdateItemResponseMessage",
      "Could not update flag state.",
    );
  }

  /** Moves items to a target folder (by EWS FolderId or distinguished folder name). Returns mapping of old ItemId -> new ItemId. */
  async moveItems(itemIds: string[], targetFolderId: string, isDistinguished = false): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const toFolder = isDistinguished
      ? `<t:DistinguishedFolderId Id="${escapeXml(targetFolderId)}"/>`
      : `<t:FolderId Id="${escapeXml(targetFolderId)}"/>`;
    for (let i = 0; i < itemIds.length; i += WRITE_BATCH_SIZE) {
      const batch = itemIds.slice(i, i + WRITE_BATCH_SIZE);
      const idsXml = batch.map((id) => `<t:ItemId Id="${escapeXml(id)}"/>`).join("");
      const xml = await this.soap(
        `<m:MoveItem>`
        + `<m:ToFolderId>${toFolder}</m:ToFolderId>`
        + `<m:ItemIds>${idsXml}</m:ItemIds>`
        + `</m:MoveItem>`,
      );
      const msgs = findElements(xml, "MoveItemResponseMessage");
      let batchMoved = 0;
      msgs.forEach((m, idx) => {
        if (m.attrs["ResponseClass"] !== "Success") return;
        const newId = findElement(m.inner, "ItemId")?.attrs["Id"];
        const oldId = batch[idx];
        if (oldId && newId) { out.set(oldId, newId); batchMoved++; }
      });
      const failed = msgs.find((m) => m.attrs["ResponseClass"] !== "Success");
      if (failed && batchMoved === 0) {
        throw new EwsError("network", elementText(failed.inner, "MessageText") ?? "Could not move messages.", elementText(failed.inner, "ResponseCode") ?? undefined);
      }
    }
    return out;
  }

  /** Deletes items (MoveToDeletedItems by default, or HardDelete). Treats already-deleted items as success. */
  async deleteItems(itemIds: string[], hard = false): Promise<void> {
    await this.#runBatched(
      itemIds,
      (batch) => {
        const idsXml = batch.map((id) => `<t:ItemId Id="${escapeXml(id)}"/>`).join("");
        return `<m:DeleteItem DeleteType="${hard ? "HardDelete" : "MoveToDeletedItems"}"><m:ItemIds>${idsXml}</m:ItemIds></m:DeleteItem>`;
      },
      "DeleteItemResponseMessage",
      "Could not delete messages.",
      new Set(["ErrorItemNotFound"]),
    );
  }

  /** Creates a new mail folder under `msgfolderroot` (or the given parent FolderId). */
  async createFolder(name: string, parentFolderId?: string): Promise<EwsFolder> {
    const parent = parentFolderId
      ? `<t:FolderId Id="${escapeXml(parentFolderId)}"/>`
      : `<t:DistinguishedFolderId Id="msgfolderroot"/>`;
    const xml = await this.soap(
      `<m:CreateFolder>`
      + `<m:ParentFolderId>${parent}</m:ParentFolderId>`
      + `<m:Folders><t:Folder><t:FolderClass>IPF.Note</t:FolderClass><t:DisplayName>${escapeXml(name)}</t:DisplayName></t:Folder></m:Folders>`
      + `</m:CreateFolder>`,
    );
    const msg = findElement(xml, "CreateFolderResponseMessage");
    if (!msg || msg.attrs["ResponseClass"] !== "Success") {
      throw new EwsError("network", (msg && elementText(msg.inner, "MessageText")) || "Could not create folder.");
    }
    const id = findElement(msg.inner, "FolderId")?.attrs["Id"];
    if (!id) throw new EwsError("network", "Exchange did not return the new folder id.");
    return { id, name, role: null, folderClass: "IPF.Note", totalCount: 0, unreadCount: 0 };
  }

  /**
   * Sends a finished RFC822 MIME message through Exchange EWS.
   * Uses the two-step CreateItem(SaveOnly → drafts) + SendItem pattern because on-premises Exchange Server
   * reliably parses MimeContent recipients/headers into MAPI properties on SaveOnly, whereas direct
   * CreateItem(SendOnly/SendAndSaveCopy) with MimeContent alone can silently drop recipients on some servers.
   */
  async sendMime(mime: Buffer, saveToSent = true): Promise<void> {
    const createXml = await this.soap(
      `<m:CreateItem MessageDisposition="SaveOnly">`
      + `<m:SavedItemFolderId><t:DistinguishedFolderId Id="drafts"/></m:SavedItemFolderId>`
      + `<m:Items><t:Message><t:MimeContent CharacterSet="UTF-8">${mime.toString("base64")}</t:MimeContent></t:Message></m:Items>`
      + `</m:CreateItem>`,
    );
    const created = findElement(createXml, "CreateItemResponseMessage");
    if (!created || created.attrs["ResponseClass"] !== "Success") {
      const code = created ? elementText(created.inner, "ResponseCode") ?? undefined : undefined;
      const text = (created && elementText(created.inner, "MessageText")) || "Exchange refused to prepare the message.";
      throw new EwsError("network", text, code);
    }
    const itemEl = findElement(created.inner, "ItemId");
    const itemId = itemEl?.attrs["Id"];
    const changeKey = itemEl?.attrs["ChangeKey"];
    if (!itemId) throw new EwsError("network", "Exchange did not return an item id for the prepared message.");

    const itemIdXml = changeKey
      ? `<t:ItemId Id="${escapeXml(itemId)}" ChangeKey="${escapeXml(changeKey)}"/>`
      : `<t:ItemId Id="${escapeXml(itemId)}"/>`;
    const savedFolder = saveToSent
      ? `<m:SavedItemFolderId><t:DistinguishedFolderId Id="sentitems"/></m:SavedItemFolderId>`
      : "";
    try {
      const sendXml = await this.soap(
        `<m:SendItem SaveItemToFolder="${saveToSent ? "true" : "false"}">`
        + `<m:ItemIds>${itemIdXml}</m:ItemIds>`
        + savedFolder
        + `</m:SendItem>`,
      );
      const sent = findElement(sendXml, "SendItemResponseMessage");
      if (!sent || sent.attrs["ResponseClass"] !== "Success") {
        const code = sent ? elementText(sent.inner, "ResponseCode") ?? undefined : undefined;
        const text = (sent && elementText(sent.inner, "MessageText")) || "Exchange refused to send the message.";
        throw new EwsError("network", text, code);
      }
    } catch (error) {
      await this.deleteItems([itemId], true).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Saves a finished RFC822 MIME message into Sent Items or Drafts (SaveOnly). Returns the created ItemId.
   * For Sent Items, clears MSGFLAG_UNSENT via PR_MESSAGE_FLAGS (0x0E07 = 1, MSGFLAG_READ) so Exchange does not
   * mark the saved copy as a draft.
   */
  async saveMimeToFolder(mime: Buffer, distinguishedFolder: "sentitems" | "drafts"): Promise<string | null> {
    const sentFlags = distinguishedFolder === "sentitems"
      ? `<t:ExtendedProperty><t:ExtendedFieldURI PropertyTag="0x0E07" PropertyType="Integer"/><t:Value>1</t:Value></t:ExtendedProperty>`
      : "";
    const xml = await this.soap(
      `<m:CreateItem MessageDisposition="SaveOnly">`
      + `<m:SavedItemFolderId><t:DistinguishedFolderId Id="${distinguishedFolder}"/></m:SavedItemFolderId>`
      + `<m:Items><t:Message><t:MimeContent CharacterSet="UTF-8">${mime.toString("base64")}</t:MimeContent>${sentFlags}</t:Message></m:Items>`
      + `</m:CreateItem>`,
    );
    const msg = findElement(xml, "CreateItemResponseMessage");
    if (!msg || msg.attrs["ResponseClass"] !== "Success") {
      throw new EwsError("network", (msg && elementText(msg.inner, "MessageText")) || "Could not save message to Exchange.");
    }
    return findElement(msg.inner, "ItemId")?.attrs["Id"] ?? null;
  }
}
