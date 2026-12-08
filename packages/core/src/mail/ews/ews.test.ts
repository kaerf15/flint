import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../../db/open";
import { parseSearch } from "../../search";
import { Store } from "../../store";
import { autoconfig } from "../autoconfig";
import {
  buildEwsQueryString,
  buildType1Message,
  buildType3Message,
  discoverEwsHostBySrv,
  EwsAccountSync,
  EwsClient,
  escapeXml,
  findElements,
  md4,
  parseNtlmCredentials,
  parseType2Message,
  resolveEwsUrl,
  unescapeXml,
  type EwsPost,
} from "./index";

describe("NTLM & MD4", () => {
  it("matches RFC 1320 MD4 test vectors", () => {
    const hex = (s: string) => md4(Buffer.from(s, "utf8")).toString("hex");
    expect(hex("")).toBe("31d6cfe0d16ae931b73c59d7e0c089c0");
    expect(hex("a")).toBe("bde52cb31de33e46245e05fbdbd6fb24");
    expect(hex("abc")).toBe("a448017aaf21d8525fc10ae87aa6729d");
    expect(hex("message digest")).toBe("d9130a8164549fe818874806e1c7014b");
    expect(hex("abcdefghijklmnopqrstuvwxyz")).toBe("d79e1c308aa5bbcdeea8ed63df412da9");
  });

  it("parses DOMAIN\\user and UPN credentials", () => {
    expect(parseNtlmCredentials("CORP\\alice")).toEqual({ domain: "CORP", user: "alice" });
    expect(parseNtlmCredentials("alice@corp.example")).toEqual({ domain: "", user: "alice@corp.example" });
  });

  it("builds valid Type 1 and Type 3 messages from a Type 2 challenge", () => {
    const t1 = Buffer.from(buildType1Message(), "base64");
    expect(t1.subarray(0, 8).toString("ascii")).toBe("NTLMSSP\0");
    expect(t1.readUInt32LE(8)).toBe(1);

    // Construct a minimal valid Type 2 challenge with 8-byte server challenge and empty target info.
    const t2 = Buffer.alloc(48);
    Buffer.from("NTLMSSP\0", "ascii").copy(t2, 0);
    t2.writeUInt32LE(2, 8);
    t2.writeUInt32LE(0x00080201, 20); // Unicode + NTLM + ExtendedSession
    Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]).copy(t2, 24);
    const parsed = parseType2Message(t2.toString("base64"));
    expect(parsed.challenge.toString("hex")).toBe("0102030405060708");

    const t3 = Buffer.from(buildType3Message(parsed, "user@corp.com", "secret", "FLINT", 1_700_000_000_000, Buffer.alloc(8, 7)), "base64");
    expect(t3.subarray(0, 8).toString("ascii")).toBe("NTLMSSP\0");
    expect(t3.readUInt32LE(8)).toBe(3);
  });
});

describe("EWS XML & URL helpers", () => {
  it("escapes and unescapes XML entities including numeric references", () => {
    expect(escapeXml(`<a & "b" 'c'>`)).toBe("&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;");
    expect(unescapeXml("&lt;Hi &amp; &#x4F60;&#22909;&gt;")).toBe("<Hi & 你好>");
    expect(unescapeXml("safe&#99999999;&#x110000;ok")).toBe("safeok");
  });

  it("extracts nested elements with matching local names cleanly", () => {
    const xml = `<m:Root><t:Folder><t:FolderId Id="f1"/><t:Folder><t:FolderId Id="nested"/></t:Folder></t:Folder><t:Folder><t:FolderId Id="f2"/></t:Folder></m:Root>`;
    const folders = findElements(xml, "Folder");
    expect(folders).toHaveLength(2);
    expect(folders[0]!.inner).toContain('Id="nested"');
    expect(folders[1]!.inner).toContain('Id="f2"');
  });

  it("resolves EWS URLs from hostnames, host+path, or full URLs", () => {
    expect(resolveEwsUrl({ imapHost: "webmail.corp.example", imapPort: 443, imapSecure: true })).toBe("https://webmail.corp.example/ews/exchange.asmx");
    expect(resolveEwsUrl({ imapHost: "webmail.corp.example", imapPort: 8443, imapSecure: true })).toBe("https://webmail.corp.example:8443/ews/exchange.asmx");
    expect(resolveEwsUrl({ imapHost: "webmail.corp.example/ews/exchange.asmx", imapPort: 443, imapSecure: true })).toBe("https://webmail.corp.example/ews/exchange.asmx");
    expect(resolveEwsUrl({ imapHost: "https://mail.corp.local/ews/exchange.asmx", imapPort: 443, imapSecure: true })).toBe("https://mail.corp.local/ews/exchange.asmx");
    expect(resolveEwsUrl({ imapHost: "https://mail.corp.local", imapPort: 443, imapSecure: true })).toBe("https://mail.corp.local/ews/exchange.asmx");
  });

  it("discovers on-prem Exchange EWS via _autodiscover._tcp SRV", async () => {
    const found = await discoverEwsHostBySrv("corp.example", async () => [{ name: "webmail.corp.example.", port: 443, priority: 0, weight: 0 }]);
    expect(found).toEqual({ host: "webmail.corp.example", port: 443 });

    const auto = await autoconfig("alice@corp.example", {
      fetch: async () => ({ ok: false, text: async () => "" }),
      resolveMx: async () => [{ exchange: "mx.corp.example", priority: 10 }],
      resolveSrv: async () => [{ name: "webmail.corp.example.", port: 443, priority: 0, weight: 0 }],
    });
    expect(auto).toMatchObject({ provider: "ews", source: "srv", imapHost: "webmail.corp.example", imapPort: 443, imapSecure: true });
  });

  it("translates Flint search queries to Exchange AQS", () => {
    expect(buildEwsQueryString(parseSearch('from:alice subject:"Q4 report" has:attachment is:unread budget'))).toBe(
      'budget from:alice subject:"Q4 report" hasattachment:true isread:false',
    );
  });
});

describe("EwsClient & EwsAccountSync", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function makeMockClient(): { client: EwsClient; calls: string[] } {
    const calls: string[] = [];
    const post: EwsPost = async ({ body }) => {
      calls.push(body);
      if (body.includes("<m:GetFolder>") && body.includes('Id="sentitems"')) {
        return {
          status: 200,
          headers: {},
          body: `<s:Envelope><s:Body><m:GetFolderResponse><m:ResponseMessages>
            <m:GetFolderResponseMessage ResponseClass="Success"><m:Folders><t:Folder><t:FolderId Id="F_INBOX"/><t:DisplayName>收件箱</t:DisplayName><t:FolderClass>IPF.Note</t:FolderClass><t:TotalCount>2</t:TotalCount><t:UnreadCount>1</t:UnreadCount></t:Folder></m:Folders></m:GetFolderResponseMessage>
            <m:GetFolderResponseMessage ResponseClass="Success"><m:Folders><t:Folder><t:FolderId Id="F_SENT"/><t:DisplayName>已发送邮件</t:DisplayName><t:FolderClass>IPF.Note</t:FolderClass><t:TotalCount>0</t:TotalCount><t:UnreadCount>0</t:UnreadCount></t:Folder></m:Folders></m:GetFolderResponseMessage>
            <m:GetFolderResponseMessage ResponseClass="Success"><m:Folders><t:Folder><t:FolderId Id="F_DRAFTS"/><t:DisplayName>草稿</t:DisplayName><t:FolderClass>IPF.Note</t:FolderClass><t:TotalCount>0</t:TotalCount><t:UnreadCount>0</t:UnreadCount></t:Folder></m:Folders></m:GetFolderResponseMessage>
            <m:GetFolderResponseMessage ResponseClass="Success"><m:Folders><t:Folder><t:FolderId Id="F_TRASH"/><t:DisplayName>已删除邮件</t:DisplayName><t:FolderClass>IPF.Note</t:FolderClass><t:TotalCount>0</t:TotalCount><t:UnreadCount>0</t:UnreadCount></t:Folder></m:Folders></m:GetFolderResponseMessage>
            <m:GetFolderResponseMessage ResponseClass="Success"><m:Folders><t:Folder><t:FolderId Id="F_JUNK"/><t:DisplayName>垃圾邮件</t:DisplayName><t:FolderClass>IPF.Note</t:FolderClass><t:TotalCount>0</t:TotalCount><t:UnreadCount>0</t:UnreadCount></t:Folder></m:Folders></m:GetFolderResponseMessage>
            <m:GetFolderResponseMessage ResponseClass="Error"><m:ResponseCode>ErrorFolderNotFound</m:ResponseCode></m:GetFolderResponseMessage>
          </m:ResponseMessages></m:GetFolderResponse></s:Body></s:Envelope>`,
        };
      }
      if (body.includes("<m:FindFolder")) {
        return {
          status: 200,
          headers: {},
          body: `<s:Envelope><s:Body><m:FindFolderResponse><m:ResponseMessages><m:FindFolderResponseMessage ResponseClass="Success"><m:RootFolder><t:Folders>
            <t:Folder><t:FolderId Id="F_CAL"/><t:DisplayName>日历</t:DisplayName><t:FolderClass>IPF.Appointment</t:FolderClass></t:Folder>
            <t:Folder><t:FolderId Id="F_PROJ"/><t:DisplayName>项目</t:DisplayName><t:FolderClass>IPF.Note</t:FolderClass><t:TotalCount>0</t:TotalCount><t:UnreadCount>0</t:UnreadCount></t:Folder>
          </t:Folders></m:RootFolder></m:FindFolderResponseMessage></m:ResponseMessages></m:FindFolderResponse></s:Body></s:Envelope>`,
        };
      }
      if (body.includes("<m:FindItem")) {
        const isInbox = body.includes('Id="F_INBOX"');
        return {
          status: 200,
          headers: {},
          body: `<s:Envelope><s:Body><m:FindItemResponse><m:ResponseMessages><m:FindItemResponseMessage ResponseClass="Success">
            <m:RootFolder IndexedPagingOffset="${isInbox ? 1 : 0}" TotalItemsInView="${isInbox ? 1 : 0}" IncludesLastItemInRange="true"><t:Items>
              ${isInbox ? `<t:Message><t:ItemId Id="ITEM_1" ChangeKey="CK1"/></t:Message>` : ""}
            </t:Items></m:RootFolder>
          </m:FindItemResponseMessage></m:ResponseMessages></m:FindItemResponse></s:Body></s:Envelope>`,
        };
      }
      if (body.includes("<m:SyncFolderItems")) {
        const hasToken = body.includes("<m:SyncState>STATE_1</m:SyncState>");
        return {
          status: 200,
          headers: {},
          body: `<s:Envelope><s:Body><m:SyncFolderItemsResponse><m:ResponseMessages><m:SyncFolderItemsResponseMessage ResponseClass="Success">
            <m:SyncState>${hasToken ? "STATE_2" : "STATE_1"}</m:SyncState>
            <m:IncludesLastItemInRange>true</m:IncludesLastItemInRange>
            <m:Changes>${hasToken ? `<t:ReadFlagChange><t:ItemId Id="ITEM_1"/><t:IsRead>true</t:IsRead></t:ReadFlagChange>` : ""}</m:Changes>
          </m:SyncFolderItemsResponseMessage></m:ResponseMessages></m:SyncFolderItemsResponse></s:Body></s:Envelope>`,
        };
      }
      if (body.includes("<m:GetItem>") && body.includes("item:Body")) {
        return {
          status: 200,
          headers: {},
          body: `<s:Envelope><s:Body><m:GetItemResponse><m:ResponseMessages><m:GetItemResponseMessage ResponseClass="Success"><m:Items><t:Message>
            <t:Body BodyType="HTML">&lt;p&gt;Hello Exchange&lt;/p&gt;</t:Body>
            <t:TextBody>Hello Exchange</t:TextBody>
            <t:Attachments><t:FileAttachment><t:AttachmentId Id="ATT_1"/><t:Name>spec.txt</t:Name><t:ContentType>text/plain</t:ContentType><t:Size>5</t:Size><t:IsInline>false</t:IsInline></t:FileAttachment></t:Attachments>
          </t:Message></m:Items></m:GetItemResponseMessage></m:ResponseMessages></m:GetItemResponse></s:Body></s:Envelope>`,
        };
      }
      if (body.includes("<m:GetItem>") && body.includes("item:Subject")) {
        return {
          status: 200,
          headers: {},
          body: `<s:Envelope><s:Body><m:GetItemResponse><m:ResponseMessages><m:GetItemResponseMessage ResponseClass="Success"><m:Items><t:Message>
            <t:ItemId Id="ITEM_1" ChangeKey="CK1"/>
            <t:Subject>Weekly Sync</t:Subject>
            <t:DateTimeReceived>2026-12-08T03:00:00Z</t:DateTimeReceived>
            <t:Size>1024</t:Size>
            <t:HasAttachments>true</t:HasAttachments>
            <t:IsDraft>false</t:IsDraft>
            <t:IsRead>false</t:IsRead>
            <t:InternetMessageId>&lt;m1@corp.example&gt;</t:InternetMessageId>
            <t:From><t:Mailbox><t:Name>Alice</t:Name><t:EmailAddress>alice@corp.example</t:EmailAddress></t:Mailbox></t:From>
            <t:ToRecipients><t:Mailbox><t:Name>Me</t:Name><t:EmailAddress>bob@corp.example</t:EmailAddress></t:Mailbox></t:ToRecipients>
          </t:Message></m:Items></m:GetItemResponseMessage></m:ResponseMessages></m:GetItemResponse></s:Body></s:Envelope>`,
        };
      }
      if (body.includes("<m:GetAttachment>")) {
        return {
          status: 200,
          headers: {},
          body: `<s:Envelope><s:Body><m:GetAttachmentResponse><m:ResponseMessages><m:GetAttachmentResponseMessage ResponseClass="Success">
            <m:Attachments><t:FileAttachment><t:Content>${Buffer.from("hello").toString("base64")}</t:Content></t:FileAttachment></m:Attachments>
          </m:GetAttachmentResponseMessage></m:ResponseMessages></m:GetAttachmentResponse></s:Body></s:Envelope>`,
        };
      }
      if (body.includes("<m:UpdateItem")) {
        return {
          status: 200,
          headers: {},
          body: `<s:Envelope><s:Body><m:UpdateItemResponse><m:ResponseMessages><m:UpdateItemResponseMessage ResponseClass="Success"/></m:ResponseMessages></m:UpdateItemResponse></s:Body></s:Envelope>`,
        };
      }
      if (body.includes("<m:MoveItem")) {
        return {
          status: 200,
          headers: {},
          body: `<s:Envelope><s:Body><m:MoveItemResponse><m:ResponseMessages><m:MoveItemResponseMessage ResponseClass="Success"><m:Items><t:Message><t:ItemId Id="ITEM_1_MOVED"/></t:Message></m:Items></m:MoveItemResponseMessage></m:ResponseMessages></m:MoveItemResponse></s:Body></s:Envelope>`,
        };
      }
      return { status: 200, headers: {}, body: "<s:Envelope><s:Body/></s:Envelope>" };
    };
    return { client: new EwsClient("https://webmail.corp.example/ews/exchange.asmx", { username: "bob@corp.example", password: "pw" }, { post }), calls };
  }

  it("syncs folders, ingests messages, prefetches bodies, downloads attachments, and applies incremental read changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flint-ews-"));
    dirs.push(dir);
    const db = openDb(":memory:");
    const store = new Store(db);
    const account = store.createAccount({
      email: "bob@corp.example",
      name: "Bob",
      provider: "ews",
      authKind: "password",
      imapHost: "webmail.corp.example",
      imapPort: 443,
      imapSecure: true,
      smtpHost: "webmail.corp.example",
      smtpPort: 443,
      smtpSecure: true,
      username: "bob@corp.example",
    });

    const { client } = makeMockClient();
    const events: unknown[] = [];
    const sync = new EwsAccountSync({
      store,
      accountId: account.id,
      dataDir: dir,
      getAuth: async () => ({ user: account.username, pass: "pw" }),
      emit: (e) => events.push(e),
      createClient: () => client,
      now: () => Date.parse("2026-12-08T04:00:00Z"),
    });

    await sync.syncNow();

    // Calendar folder (IPF.Appointment) is filtered out; user mail folder + distinguished folders exist.
    const folders = store.listFolders(account.id);
    expect(folders.map((f) => f.name)).toContain("收件箱");
    expect(folders.map((f) => f.name)).toContain("项目");
    expect(folders.map((f) => f.name)).not.toContain("日历");

    // Inbox has TotalCount=2 on server while initial FindItem returned 1 item, so syncedMinUid must stay > 1 (`olderOnServer`).
    const inboxFolder = folders.find((f) => f.role === "inbox")!;
    expect(store.getFolderSyncState(inboxFolder.id).syncedMinUid).toBeGreaterThan(1);

    // Message ingested & body prefetched with attachment.
    const page = store.listThreads({ view: "inbox", accountId: account.id });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.subject).toBe("Weekly Sync");
    expect(page.items[0]!.unreadCount).toBe(1);

    const thread = store.getThreadRows(page.items[0]!.id)!;
    expect(thread.messages[0]!.bodyLoaded).toBe(true);
    expect(thread.messages[0]!.rawHtml).toContain("Hello Exchange");
    expect(thread.messages[0]!.attachments).toHaveLength(1);

    // Attachment download works and caches locally.
    const attBytes = await sync.fetchAttachment(thread.messages[0]!.attachments[0]!.id);
    expect(attBytes.toString("utf8")).toBe("hello");

    // Incremental sync applies ReadFlagChange from STATE_1 -> STATE_2.
    await sync.syncNow();
    expect(store.listThreads({ view: "inbox", accountId: account.id }).items[0]!.unreadCount).toBe(0);

    // Move action updates gm_msgid to the new ItemId returned by Exchange.
    const locs = store.getThreadLocations([thread.id]);
    const moveRes = await sync.actions.trash(locs);
    expect(moveRes.ok).toBe(true);
    expect(store.getMessage(thread.messages[0]!.id)!.gmMsgid).toBe("ITEM_1_MOVED");

    expect(events.length).toBeGreaterThan(0);
    vi.restoreAllMocks();
  });

  it("batches large setRead mutations into chunks of 50 items", async () => {
    const calls: string[] = [];
    const post: EwsPost = async ({ body }) => {
      calls.push(body);
      return {
        status: 200,
        headers: {},
        body: `<s:Envelope><s:Body><m:UpdateItemResponse><m:ResponseMessages><m:UpdateItemResponseMessage ResponseClass="Success"/></m:ResponseMessages></m:UpdateItemResponse></s:Body></s:Envelope>`,
      };
    };
    const client = new EwsClient("https://webmail.corp.example/ews/exchange.asmx", { username: "u", password: "p" }, { post });
    const ids = Array.from({ length: 75 }, (_, i) => `ITEM_${i}`);
    await client.setRead(ids, true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("ITEM_0");
    expect(calls[0]).toContain("ITEM_49");
    expect(calls[0]).not.toContain("ITEM_50");
    expect(calls[1]).toContain("ITEM_50");
    expect(calls[1]).toContain("ITEM_74");
  });

  it("treats ErrorItemNotFound as success in deleteItems and reports partial move failures accurately", async () => {
    const db = openDb(":memory:");
    const store = new Store(db);
    const account = store.createAccount({
      email: "u@corp.com", name: "U", provider: "ews", authKind: "password",
      imapHost: "webmail.corp.com", imapPort: 443, imapSecure: true,
      smtpHost: "webmail.corp.com", smtpPort: 443, smtpSecure: true, username: "u@corp.com",
    });
    const inbox = store.upsertFolder(account.id, { path: "F_INBOX", name: "Inbox", role: "inbox" });
    const trash = store.upsertFolder(account.id, { path: "F_TRASH", name: "Trash", role: "trash" });
    const outcomes = store.ingestMessages(account.id, inbox.id, [
      { uid: 1, gmMsgid: "ID_OK", gmThrid: null, messageId: "m1@corp.com", inReplyTo: null, references: [], subject: "A", from: [{ name: "A", address: "a@corp.com" }], to: [], cc: [], bcc: [], replyTo: [], date: Date.now(), flags: { seen: false, flagged: false, answered: false, draft: false }, size: 10, hasAttachments: false, headers: {} },
      { uid: 2, gmMsgid: "ID_FAIL", gmThrid: null, messageId: "m2@corp.com", inReplyTo: null, references: [], subject: "B", from: [{ name: "B", address: "b@corp.com" }], to: [], cc: [], bcc: [], replyTo: [], date: Date.now(), flags: { seen: false, flagged: false, answered: false, draft: false }, size: 10, hasAttachments: false, headers: {} },
    ], { evaluate: false });

    const post: EwsPost = async ({ body }) => {
      if (body.includes("<m:DeleteItem")) {
        return {
          status: 200, headers: {},
          body: `<s:Envelope><s:Body><m:DeleteItemResponse><m:ResponseMessages><m:DeleteItemResponseMessage ResponseClass="Error"><m:ResponseCode>ErrorItemNotFound</m:ResponseCode></m:DeleteItemResponseMessage></m:ResponseMessages></m:DeleteItemResponse></s:Body></s:Envelope>`,
        };
      }
      return {
        status: 200, headers: {},
        body: `<s:Envelope><s:Body><m:MoveItemResponse><m:ResponseMessages>
          <m:MoveItemResponseMessage ResponseClass="Success"><m:Items><t:Message><t:ItemId Id="ID_OK_TRASH"/></t:Message></m:Items></m:MoveItemResponseMessage>
          <m:MoveItemResponseMessage ResponseClass="Error"><m:ResponseCode>ErrorItemNotFound</m:ResponseCode></m:MoveItemResponseMessage>
        </m:ResponseMessages></m:MoveItemResponse></s:Body></s:Envelope>`,
      };
    };
    const client = new EwsClient("https://webmail.corp.com/ews/exchange.asmx", { username: "u@corp.com", password: "p" }, { post });
    await expect(client.deleteItems(["GONE_ID"], true)).resolves.toBeUndefined();

    const sync = new EwsAccountSync({
      store, accountId: account.id, dataDir: tmpdir(),
      getAuth: async () => ({ user: account.username, pass: "p" }),
      emit: () => undefined, createClient: () => client,
    });
    const locs = store.getMessageLocations(outcomes.map((o) => o.messageRowId));
    const rep = await sync.actions.trash(locs);
    expect(rep.ok).toBe(false);
    expect(rep.failedMessageIds).toEqual([outcomes[1]!.messageRowId]);
    expect(store.getMessage(outcomes[0]!.messageRowId)).toMatchObject({ folderId: trash.id, gmMsgid: "ID_OK_TRASH" });
    expect(store.getMessage(outcomes[1]!.messageRowId)).toMatchObject({ folderId: inbox.id, gmMsgid: "ID_FAIL" });
  });

  it("captures native Exchange MeetingRequest invites from MimeContent", async () => {
    const db = openDb(":memory:");
    const store = new Store(db);
    const account = store.createAccount({
      email: "me@corp.com", name: "Me", provider: "ews", authKind: "password",
      imapHost: "webmail.corp.com", imapPort: 443, imapSecure: true,
      smtpHost: "webmail.corp.com", smtpPort: 443, smtpSecure: true, username: "me@corp.com",
    });
    const inbox = store.upsertFolder(account.id, { path: "F_INBOX", name: "Inbox", role: "inbox" });
    const [outcome] = store.ingestMessages(account.id, inbox.id, [
      { uid: 1, gmMsgid: "MTG_1", gmThrid: null, messageId: "mtg1@corp.com", inReplyTo: null, references: [], subject: "Design Review", from: [{ name: "Alice", address: "alice@corp.com" }], to: [{ name: "Me", address: "me@corp.com" }], cc: [], bcc: [], replyTo: [], date: Date.now(), flags: { seen: false, flagged: false, answered: false, draft: false }, size: 500, hasAttachments: false, headers: {} },
    ], { evaluate: false });

    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:ews-mtg-1@corp.com",
      "SUMMARY:Design Review",
      "DTSTART:20261215T090000Z",
      "DTEND:20261215T100000Z",
      "ORGANIZER;CN=Alice:mailto:alice@corp.com",
      "ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:me@corp.com",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const rawMime = [
      "From: Alice <alice@corp.com>",
      "To: Me <me@corp.com>",
      "Subject: Design Review",
      'Content-Type: multipart/alternative; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Join us for Design Review.",
      "--b1",
      "Content-Type: text/calendar; charset=utf-8; method=REQUEST",
      "",
      ics,
      "--b1--",
      "",
    ].join("\r\n");

    const post: EwsPost = async ({ body }) => {
      if (body.includes("IncludeMimeContent")) {
        return {
          status: 200, headers: {},
          body: `<s:Envelope><s:Body><m:GetItemResponse><m:ResponseMessages><m:GetItemResponseMessage ResponseClass="Success"><m:Items><t:MeetingRequest><t:MimeContent>${Buffer.from(rawMime, "utf8").toString("base64")}</t:MimeContent></t:MeetingRequest></m:Items></m:GetItemResponseMessage></m:ResponseMessages></m:GetItemResponse></s:Body></s:Envelope>`,
        };
      }
      return {
        status: 200, headers: {},
        body: `<s:Envelope><s:Body><m:GetItemResponse><m:ResponseMessages><m:GetItemResponseMessage ResponseClass="Success"><m:Items><t:MeetingRequest><t:Body BodyType="Text">Join us for Design Review.</t:Body></t:MeetingRequest></m:Items></m:GetItemResponseMessage></m:ResponseMessages></m:GetItemResponse></s:Body></s:Envelope>`,
      };
    };
    const client = new EwsClient("https://webmail.corp.com/ews/exchange.asmx", { username: "me@corp.com", password: "p" }, { post });
    const sync = new EwsAccountSync({
      store, accountId: account.id, dataDir: tmpdir(),
      getAuth: async () => ({ user: account.username, pass: "p" }),
      emit: () => undefined, createClient: () => client,
    });
    await sync.fetchBody(outcome!.messageRowId);
    const invite = store.getStoredInvite(outcome!.messageRowId);
    expect(invite).not.toBeNull();
    expect(invite!.invite.title).toBe("Design Review");
    expect(invite!.invite.uid).toBe("ews-mtg-1@corp.com");
  });

  it("sends MIME via two-step SaveOnly + SendItem and marks saved Sent copies non-draft", async () => {
    const calls: string[] = [];
    const post: EwsPost = async ({ body }) => {
      calls.push(body);
      if (body.includes("<m:CreateItem")) {
        return {
          status: 200, headers: {},
          body: `<s:Envelope><s:Body><m:CreateItemResponse><m:ResponseMessages><m:CreateItemResponseMessage ResponseClass="Success"><m:Items><t:Message><t:ItemId Id="TMP_1" ChangeKey="CK_1"/></t:Message></m:Items></m:CreateItemResponseMessage></m:ResponseMessages></m:CreateItemResponse></s:Body></s:Envelope>`,
        };
      }
      if (body.includes("<m:SendItem")) {
        return {
          status: 200, headers: {},
          body: `<s:Envelope><s:Body><m:SendItemResponse><m:ResponseMessages><m:SendItemResponseMessage ResponseClass="Success"/></m:ResponseMessages></m:SendItemResponse></s:Body></s:Envelope>`,
        };
      }
      return { status: 200, headers: {}, body: `<s:Envelope><s:Body/></s:Envelope>` };
    };
    const client = new EwsClient("https://webmail.corp.example/ews/exchange.asmx", { username: "u", password: "p" }, { post });
    await client.sendMime(Buffer.from("From: a@corp.example\r\nTo: b@corp.example\r\nSubject: Hi\r\n\r\nBody", "utf8"), true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('MessageDisposition="SaveOnly"');
    expect(calls[0]).toContain('Id="drafts"');
    expect(calls[1]).toContain('<m:SendItem SaveItemToFolder="true">');
    expect(calls[1]).toContain('Id="TMP_1" ChangeKey="CK_1"');
    expect(calls[1]).toContain('Id="sentitems"');

    calls.length = 0;
    await client.saveMimeToFolder(Buffer.from("From: a@corp.example\r\n\r\nClean", "utf8"), "sentitems");
    expect(calls[0]).toContain('PropertyTag="0x0E07"');
    expect(calls[0]).toContain("<t:Value>1</t:Value>");

    calls.length = 0;
    await client.saveMimeToFolder(Buffer.from("From: a@corp.example\r\n\r\nDraft", "utf8"), "drafts");
    expect(calls[0]).not.toContain('PropertyTag="0x0E07"');
  });
});
