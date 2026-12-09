import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_GUIDE } from "./agent-guide";
import { FlintError } from "@flint/core/types";
import { AppNotRunningError } from "@flint/core/agent/client";
import { exec, fakeClient, NOW } from "./test-util";

const addr = (name: string, address: string) => ({ name, address });
const item = (over: Record<string, unknown> = {}) => ({
  id: 7, accountId: "a1", subject: "Invoice", snippet: "", participants: [addr("Cindy", "c@x.co")], lastDate: NOW.getTime() - 3600_000,
  messageCount: 2, unreadCount: 1, hasAttachments: true, pinned: false, muted: false, snoozedUntil: null, category: "people", hasDraft: false, receipt: null, ...over,
});
const page = (items: unknown[]) => ({ items, bundles: [], nextCursor: null });
const message = (over: Record<string, unknown> = {}) => ({
  id: 70, from: [addr("Cindy", "c@x.co")], to: [addr("", "me@x.co")], cc: [], date: NOW.getTime(), text: "Hello there", html: null, snippet: "", bodyLoaded: true,
  attachments: [{ id: 12, filename: "a.pdf", size: 4096 }], isFromMe: false, ...over,
});
const thread = { id: 7, accountId: "a1", subject: "Invoice", messages: [message({ id: 69, isFromMe: true }), message()] };

describe("list and search", () => {
  it("builds the query and prints a table", async () => {
    const f = fakeClient({ listThreads: page([item()]), listAccounts: [{ id: "a1", email: "me@x.co" }] });
    const r = await exec(["list", "--unread", "--view", "pinned", "--account", "me@x.co", "--category", "people", "--limit", "5"], f);
    expect(r.code).toBe(0);
    expect(f.calls.at(-1)?.params[0]).toMatchObject({ view: "pinned", accountId: "a1", unreadOnly: true, category: "people", limit: 5 });
    expect(r.out).toContain("ID");
    expect(r.out).toMatch(/7\s+\*\s*\+\s+09:00\s+Cindy\s+Invoice \(2\)/);
  });
  it("sends no account without --account, so core leaves out accounts hidden from the unified inbox", async () => {
    const f = fakeClient({ listThreads: page([item()]), listAccounts: [{ id: "a1", email: "me@x.co" }] });
    await exec(["list"], f);
    expect((f.calls.at(-1)?.params[0] as { accountId?: string }).accountId).toBeUndefined();
    await exec(["list", "--account", "me@x.co"], f);
    expect((f.calls.at(-1)?.params[0] as { accountId?: string }).accountId).toBe("a1");
  });
  it("prints JSON and defaults the agent to cli", async () => {
    const f = fakeClient({ listThreads: page([item()]) });
    const r = await exec(["list", "--json"], f);
    expect(JSON.parse(r.out).items[0].id).toBe(7);
    expect(r.agents).toEqual(["cli"]);
  });
  it("accepts global --json and --as, and FLINT_AGENT", async () => {
    const f = fakeClient({ listThreads: page([]) });
    const a = await exec(["--json", "--as", "claude", "list"], f);
    expect(a.agents).toEqual(["claude"]);
    expect(JSON.parse(a.out).items).toEqual([]);
    expect((await exec(["list"], f, { env: { FLINT_AGENT: "codex" } })).agents).toEqual(["codex"]);
    expect((await exec(["list"], f)).out).toBe("No threads.\n");
  });
  it("validates view, category, limit", async () => {
    const f = fakeClient();
    expect((await exec(["list", "--view", "nope"], f)).err).toMatch(/Unknown view/);
    expect((await exec(["list", "--category", "x"], f)).err).toMatch(/Unknown category/);
    expect((await exec(["list", "--limit", "0"], f)).code).toBe(1);
  });
  it("rejects an empty query and warns about unsupported operators", async () => {
    const f = fakeClient({ listThreads: page([]) });
    const empty = await exec(["search", "  "], f);
    expect(empty.code).toBe(1);
    expect(empty.err).toMatch(/Give a search query/);
    expect(f.calls).toHaveLength(0);
    const r = await exec(["search", "filename:menu.pdf label:foo from:cindy after:nope", "--json"], f);
    expect(r.code).toBe(0);
    expect(r.err).toContain("filename:menu.pdf, label:foo");
    expect(r.err).not.toContain("from:cindy,");
    expect(r.err).toContain("after:nope");
    expect(JSON.parse(r.out).items).toEqual([]);
    expect((await exec(["search", "from:cindy has:attachment http://x.co"], f)).err).toBe("");
  });
  it("search --server asks the mail server first, then lists", async () => {
    const f = fakeClient({ searchServer: { found: 2, added: 2 }, listThreads: { items: [], bundles: [], nextCursor: null } });
    const r = await exec(["search", "from:old@x.com", "--server"], f);
    expect(f.calls.map((c) => c.method)).toEqual(["searchServer", "listThreads"]);
    expect(f.calls[0]?.params[0]).toBe("from:old@x.com");
    expect(r.err).toMatch(/Fetched 2 older messages/);
  });

  it("searches", async () => {
    const f = fakeClient({ listThreads: page([item()]) });
    await exec(["search", "from:cindy", "--limit", "3"], f);
    expect(f.calls[0]?.params[0]).toEqual({ view: "search", search: "from:cindy", limit: 3 });
  });
});

describe("read", () => {
  it("prints messages as text", async () => {
    const f = fakeClient({ getThread: thread });
    const r = await exec(["read", "7"], f);
    expect(r.out).toContain("Invoice");
    expect(r.out).toContain("From: Cindy <c@x.co>");
    expect(r.out).toContain("Attachments: a.pdf (4 KB, attachment 12)");
    expect(r.out).toContain("Message 70");
    expect(r.out).toContain("Hello there");
  });
  it("converts html and honors --raw", async () => {
    const f = fakeClient({ getThread: { ...thread, messages: [message({ text: null, html: "<p>Hi <b>you</b></p>" })] } });
    expect((await exec(["read", "7"], f)).out).toContain("Hi you");
    expect((await exec(["read", "7", "--raw"], f)).out).toContain("<p>Hi <b>you</b></p>");
  });
  it("keeps heading case and separates table cells in HTML mail", async () => {
    const html = "<h1>Hi There</h1><table><tr><td>a</td><td>b</td></tr><tr><td>Total</td><td>$5</td></tr></table>";
    const f = fakeClient({ getThread: { ...thread, messages: [message({ text: null, html })] } });
    const out = (await exec(["read", "7"], f)).out;
    expect(out).toContain("Hi There");
    expect(out).not.toContain("HI THERE");
    expect(out).toMatch(/a\s{2,}b/);
    expect(out).toMatch(/Total\s{2,}\$5/);
  });
  it("rejects a bad id", async () => {
    expect((await exec(["read", "abc"], fakeClient())).err).toMatch(/isn't a thread id/);
  });
});

describe("compose", () => {
  const draft = { id: 12, to: [addr("", "a@b.co")], subject: "Hi" };
  it("creates a draft with cc and body file", async () => {
    const f = fakeClient({ createDraft: draft, updateDraft: draft, listAccounts: [{ id: "a1", email: "me@x.co" }] });
    const r = await exec(["draft", "--to", "a@b.co,Cindy <c@x.co>", "--cc", "d@e.co", "--subject", "Hi", "--body-file", "n.txt", "--account", "me@x.co"], f);
    expect(f.calls.find((c) => c.method === "createDraft")?.params[0]).toMatchObject({
      mode: "new", accountId: "a1", subject: "Hi", html: "<p>file body</p>", to: [addr("", "a@b.co"), addr("Cindy", "c@x.co")],
    });
    expect(f.calls.find((c) => c.method === "updateDraft")?.params).toEqual([12, { cc: [addr("", "d@e.co")] }]);
    expect(r.out).toContain("Draft 12 created.");
    expect(r.out).toContain("flint send 12");
  });
  it("validates recipients and body options", async () => {
    const f = fakeClient({ createDraft: draft });
    expect((await exec(["draft", "--body", "x"], f)).err).toMatch(/Add a recipient/);
    expect((await exec(["draft", "--to", "nope"], f)).err).toMatch(/isn't an email/);
    expect((await exec(["draft", "--to", "a@b.co", "--body", "x", "--body-file", "f"], f)).err).toMatch(/not both/);
  });
  it("replies to the latest message from someone else", async () => {
    const f = fakeClient({ getThread: thread, createDraft: draft });
    await exec(["reply", "7", "--all", "--body", "Thanks"], f);
    expect(f.calls.find((c) => c.method === "createDraft")?.params[0]).toEqual({ mode: "replyAll", messageId: 70, html: "<p>Thanks</p>" });
  });
  it("forwards with a recipient", async () => {
    const f = fakeClient({ getThread: thread, createDraft: draft, updateDraft: draft });
    await exec(["forward", "7", "--to", "z@z.co"], f);
    expect(f.calls.find((c) => c.method === "updateDraft")?.params).toEqual([12, { to: [addr("", "z@z.co")] }]);
    expect((await exec(["forward", "7"], f)).err).toMatch(/Add a recipient/);
    expect(f.calls.filter((c) => c.method === "createDraft")).toHaveLength(1);
  });
});

describe("send", () => {
  const sent = (status: string) => ({ scheduledId: 3, sendAt: new Date(2026, 9, 26, 9, 0).getTime(), undoUntil: 0, status });
  it("sends a draft later", async () => {
    const f = fakeClient({ sendDraft: sent("pending") });
    const r = await exec(["send", "12", "--at", "2026-10-26 09:00"], f);
    expect(f.calls[0]).toEqual({ method: "sendDraft", params: [12, { sendAt: new Date(2026, 9, 26, 9, 0).getTime() }] });
    expect(r.out).toBe("Queued draft 12. It sends at 2026-10-26 09:00.\n");
  });
  it("reports approval and rejects past times", async () => {
    const f = fakeClient({ sendDraft: sent("awaiting_approval") });
    expect((await exec(["send", "12"], f)).out).toMatch(/waiting for your approval/);
    expect((await exec(["send", "12", "--at", "2026-10-01"], f)).err).toMatch(/in the past/);
  });
  it("drafts and sends in one step", async () => {
    const f = fakeClient({ createDraft: { id: 20 }, sendDraft: sent("pending") });
    await exec(["send", "--to", "a@b.co", "--subject", "Hi", "--body", "Yo"], f);
    expect(f.calls.map((c) => c.method)).toEqual(["createDraft", "sendDraft"]);
    expect(f.calls[1]?.params).toEqual([20, undefined]);
  });
  it("needs a draft id or recipient, not both", async () => {
    const f = fakeClient();
    expect((await exec(["send"], f)).err).toMatch(/Give a draft id/);
    expect((await exec(["send", "1", "--to", "a@b.co"], f)).err).toMatch(/not both/);
  });
});

describe("actions", () => {
  it.each([
    ["archive", "archive", [[1, 2]]],
    ["trash", "trash", [[1, 2]]],
    ["pin", "setPinned", [[1, 2], true]],
    ["unpin", "setPinned", [[1, 2], false]],
    ["mark-read", "markRead", [[1, 2], true]],
    ["unread", "markRead", [[1, 2], false]],
    ["spam", "markSpam", [[1, 2], true]],
  ])("%s", async (cmd, method, params) => {
    const f = fakeClient({ [method]: { undoToken: "u" } });
    const r = await exec([cmd, "1", "2"], f);
    expect(f.calls[0]).toEqual({ method, params });
    expect(r.out).toContain("2 threads");
    expect(r.out).toContain("Undo: flint undo u");
  });
  it.each([
    ["mute", "setMuted", [[1, 2], true]],
    ["unmute", "setMuted", [[1, 2], false]],
    ["unsnooze", "unsnooze", [[1, 2]]],
  ])("%s", async (cmd, method, params) => {
    const f = fakeClient({ [method]: { undoToken: "u" } });
    await exec([cmd, "1", "2"], f);
    expect(f.calls[0]).toEqual({ method, params });
  });
  it("snoozes", async () => {
    const f = fakeClient({ snooze: { undoToken: "u" } });
    const r = await exec(["snooze", "5", "tomorrow"], f);
    expect(f.calls[0]).toEqual({ method: "snooze", params: [[5], new Date(2026, 9, 26, 8).getTime()] });
    expect(r.out).toBe("Snoozed thread 5 until 2026-10-26 08:00. Undo: flint undo u\n");
    expect((await exec(["snooze", "5", "yesterday"], f)).code).toBe(1);
  });
  it("categorizes a thread, optionally for the sender", async () => {
    const f = fakeClient({ setCategory: { undoToken: "u" } });
    expect((await exec(["categorize", "7", "Notifications"], f)).out).toBe("Moved thread 7 to notifications. Undo: flint undo u\n");
    expect(f.calls.at(-1)).toEqual({ method: "setCategory", params: [[7], "notifications", undefined] });
    await exec(["categorize", "7", "people", "--sender"], f);
    expect(f.calls.at(-1)).toEqual({ method: "setCategory", params: [[7], "people", { sender: true }] });
    expect((await exec(["categorize", "7", "spam"], f)).err).toMatch(/Category must be one of/);
  });

  it("moves to a folder, by name or inbox", async () => {
    const f = fakeClient({ getThread: thread, listFolders: [{ id: 4, name: "Receipts", path: "Receipts", role: null }, { id: 5, name: "Archive", path: "A", role: "archive" }], moveToFolder: { undoToken: "u" }, moveToInbox: { undoToken: "u" } });
    expect((await exec(["move", "7", "receipts"], f)).out).toBe("Moved thread 7 to Receipts. Undo: flint undo u\n");
    expect(f.calls.at(-1)).toEqual({ method: "moveToFolder", params: [[7], 4] });
    await exec(["move", "7", "archive"], f);
    expect(f.calls.at(-1)?.params).toEqual([[7], 5]);
    await exec(["move", "7", "inbox"], f);
    expect(f.calls.at(-1)?.method).toBe("moveToInbox");
    expect((await exec(["move", "7", "nope"], f)).err).toMatch(/No folder "nope"/);
  });
});

describe("misc commands", () => {
  it("status and accounts", async () => {
    const f = fakeClient({
      getSyncStatus: [{ accountId: "a1", state: "idle", lastSyncAt: NOW.getTime() }],
      getSidebar: { accounts: [{ account: { id: "a1", email: "me@x.co" } }], counts: { inbox: 3, pinned: 1, drafts: 0, snoozed: 2, scheduled: 0, awaitingApproval: 1, spam: 0 } },
      listAccounts: [{ id: "a1", email: "me@x.co", name: "Me", provider: "gmail", enabled: true }],
    });
    const s = await exec(["status"], f);
    expect(s.out).toContain("Flint is running.");
    expect(s.out).toContain("me@x.co  idle, last sync 10:00");
    expect(s.out).toContain("awaiting approval 1");
    expect((await exec(["accounts"], f)).out).toMatch(/a1\s+me@x.co\s+Me\s+gmail\s+yes/);
    expect(JSON.parse((await exec(["status", "--json"], f)).out).running).toBe(true);
  });
  it("receipts list and detail", async () => {
    const f = fakeClient({
      listTracked: [{ trackedId: 3, sentAt: NOW.getTime(), subject: "Proposal", summary: { status: "opened", opened: 1, total: 2 } }],
      getReceipt: { trackedId: 3, sentAt: NOW.getTime(), recipients: [{ email: "a@b.co", status: "opened", openCount: 2, firstOpenAt: NOW.getTime(), possiblyForwarded: true, note: null }], events: [] },
    });
    expect((await exec(["receipts"], f)).out).toMatch(/3\s+10:00\s+opened\s+1\/2\s+Proposal/);
    expect((await exec(["receipts", "3"], f)).out).toMatch(/a@b.co\s+opened\s+2.*may have been forwarded/);
  });
  it("activity", async () => {
    const f = fakeClient({
      listAgentActivity: [{ id: 1, at: NOW.getTime(), agent: "cli", status: "ok", summary: "Archived 3 threads" }],
    });
    expect((await exec(["activity"], f)).out).toMatch(/1\s+10:00\s+cli\s+ok\s+Archived 3 threads/);
  });
  it("watch prints JSON lines and exits 2 when the stream ends", async () => {
    const ev = { type: "toast", level: "info", message: "x" } as const;
    const r = await exec(["watch"], fakeClient({}, [ev, ev]));
    expect(r.out.trim().split("\n").map((l) => JSON.parse(l))).toEqual([ev, ev]);
    expect(r.code).toBe(2);
  });
  it("watch filters by type", async () => {
    const toast = { type: "toast", level: "info", message: "x" } as const;
    const mail = { type: "new_mail", accountId: "a", threadId: 1, from: { name: "", address: "a@b.co" }, subject: "s", category: "people" } as const;
    const r = await exec(["watch", "--type", "new_mail"], fakeClient({}, [toast, mail]));
    expect(r.out.trim().split("\n").map((l) => JSON.parse(l).type)).toEqual(["new_mail"]);
    expect((await exec(["watch", "--type", "nope"], fakeClient())).err).toMatch(/Unknown event type nope/);
  });
  it("watch --reconnect retries with backoff until a real error", async () => {
    const toast = { type: "toast", level: "info", message: "x" } as const;
    let n = 0;
    const f = fakeClient();
    (f.client as unknown as { events: () => AsyncIterable<unknown> }).events = async function* () {
      n++;
      if (n === 1) yield toast;
      else if (n === 2) throw new AppNotRunningError();
      else if (n === 3) yield toast;
      else throw new FlintError("auth", "bad token");
    };
    const sleeps: number[] = [];
    const r = await exec(["watch", "--reconnect"], f, { sleep: async (ms) => { sleeps.push(ms); } });
    expect(r.out.trim().split("\n")).toHaveLength(2);
    expect(sleeps).toEqual([500, 1000, 500]);
    expect(r.code).toBe(1);
  });
});

describe("errors and exit codes", () => {
  it("maps app-not-running to exit 2", async () => {
    const f = fakeClient({ listAccounts: () => { throw new AppNotRunningError(); } });
    const r = await exec(["accounts"], f);
    expect(r.code).toBe(2);
    expect(r.err).toBe("Flint isn't running. Open Flint, then try again.\n");
  });
  it("maps other errors to exit 1, as JSON with --json", async () => {
    const f = fakeClient({ getThread: () => { throw new FlintError("permission", "Agents can't do this."); } });
    const r = await exec(["read", "1", "--json"], f);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.err)).toEqual({ ok: false, error: { code: "permission", message: "Agents can't do this." } });
    const g = fakeClient({ getThread: () => { throw new Error("boom"); } });
    expect((await exec(["read", "1"], g)).err).toBe("Something went wrong. Try again.\n");
  });
  it("usage errors exit 64 and honor --json", async () => {
    const plain = await exec(["bogus"], fakeClient());
    expect(plain.code).toBe(64);
    expect(plain.err).toMatch(/unknown command/);
    const json = await exec(["list", "--nope", "--json"], fakeClient());
    expect(json.code).toBe(64);
    expect(JSON.parse(json.err)).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(json.err.trim().split("\n")).toHaveLength(1);
  });
  it("prints help with examples and exits 0", async () => {
    const h = await exec(["help", "send"], fakeClient());
    expect(h.code).toBe(0);
    expect(h.out).toContain("Examples:");
    expect((await exec(["--help"], fakeClient())).out).toContain("Usage: flint");
  });
  it("prints the agent guide", async () => {
    const r = await exec(["help", "agents"], fakeClient());
    expect(r.code).toBe(0);
    expect(r.out).toContain("Exit codes");
    expect((await exec(["agents"], fakeClient())).out).toBe(AGENT_GUIDE);
    expect(readFileSync(join(import.meta.dirname, "../AGENTS.md"), "utf8")).toBe(AGENT_GUIDE);
    expect(readFileSync(join(import.meta.dirname, "../../../docs/AGENTS.md"), "utf8")).toBe(AGENT_GUIDE);
  });
});

describe("management commands", () => {
  it("saves an attachment and prints the path", async () => {
    const f = fakeClient({ saveAttachment: "/Users/me/Downloads/a.pdf" });
    expect((await exec(["attachment", "12"], f)).out).toBe("Saved to /Users/me/Downloads/a.pdf\n");
    expect(f.calls[0]).toEqual({ method: "saveAttachment", params: [12] });
  });
  it("cancels, undoes and unsubscribes", async () => {
    const f = fakeClient({ cancelSend: { id: 9 }, undo: undefined, unsubscribe: { method: "one_click" } });
    expect((await exec(["cancel", "3"], f)).out).toContain("Cancelled send 3. Draft 9 is kept");
    expect((await exec(["undo", "tok"], f)).out).toBe("Undone.\n");
    expect((await exec(["unsubscribe", "70"], f)).out).toContain("one-click");
    expect(f.calls.map((c) => c.method)).toEqual(["cancelSend", "undo", "unsubscribe"]);
    expect(f.calls[2]?.params).toEqual([70]);
  });
  it("blocks, unblocks and lists blocked senders", async () => {
    const f = fakeClient({ listBlocked: [{ pattern: "a@b.co", createdAt: NOW.getTime() }] });
    expect((await exec(["block", "a@b.co"], f)).out).toBe("Blocked a@b.co.\n");
    expect((await exec(["unblock", "a@b.co"], f)).out).toBe("Unblocked a@b.co.\n");
    expect((await exec(["blocked"], f)).out).toMatch(/a@b.co\s+10:00/);
  });
  it("lists folders, drafts, the queue, contacts and exports messages", async () => {
    const f = fakeClient({
      listAccounts: [{ id: "a1", email: "me@x.co" }],
      listFolders: [{ id: 4, name: "Receipts", role: null, unread: 2 }],
      createFolder: { id: 8, accountId: "a1", path: "Projects", name: "Projects", role: null, unread: 0, total: 0 },
      listDrafts: [{ id: 12, to: [addr("", "a@b.co")], subject: "Hi" }],
      listScheduled: [{ id: 3, draftId: 12, subject: "Hi", to: [addr("", "a@b.co")], sendAt: NOW.getTime(), status: "pending" }],
      listContacts: [{ email: "c@x.co", name: "Cindy", sentCount: 2, receivedCount: 3, lastSeen: NOW.getTime() }],
      saveContact: { email: "c@x.co", name: "Cindy Lin", sentCount: 2, receivedCount: 3, lastSeen: NOW.getTime() },
      deleteContact: undefined,
      exportMessage: "/Users/me/Downloads/msg.eml",
      deleteDraft: undefined,
    });
    expect((await exec(["folders"], f)).out).toMatch(/4\s+me@x.co\s+Receipts\s+2/);
    expect((await exec(["folder", "create", "Projects"], f)).out).toBe("Created folder Projects (id 8).\n");
    expect(f.calls.at(-1)).toEqual({ method: "createFolder", params: ["a1", "Projects"] });
    expect((await exec(["drafts"], f)).out).toMatch(/12\s+a@b.co\s+Hi/);
    expect((await exec(["queue"], f)).out).toMatch(/3\s+12\s+2026-10-25 10:00\s+pending/);
    expect((await exec(["contacts", "cin", "--limit", "5"], f)).out).toMatch(/c@x.co\s+Cindy/);
    expect(f.calls.at(-1)?.params).toEqual(["cin", 5]);
    expect((await exec(["contacts"], f)).out).toMatch(/c@x.co\s+Cindy/);
    expect(f.calls.at(-1)?.params).toEqual(["", 25]);
    expect((await exec(["contact", "save", "c@x.co", "--name", "Cindy Lin"], f)).out).toBe("Saved contact Cindy Lin <c@x.co>.\n");
    expect(f.calls.at(-1)).toEqual({ method: "saveContact", params: [{ email: "c@x.co", name: "Cindy Lin" }] });
    expect((await exec(["contact", "delete", "c@x.co"], f)).out).toBe("Deleted contact c@x.co.\n");
    expect(f.calls.at(-1)).toEqual({ method: "deleteContact", params: ["c@x.co"] });
    expect((await exec(["export", "70", "--out", "/tmp/x.eml"], f)).out).toBe("Exported to /Users/me/Downloads/msg.eml\n");
    expect(f.calls.at(-1)).toEqual({ method: "exportMessage", params: [70, "/tmp/x.eml"] });
    expect((await exec(["draft-delete", "12"], f)).out).toBe("Deleted draft 12.\n");
  });
});

describe("invites and rsvp", () => {
  const chip = (over: Record<string, unknown> = {}) => ({
    uid: "u1", method: "REQUEST", title: "Design sync", start: new Date(2026, 9, 27, 15, 0).getTime(), end: new Date(2026, 9, 27, 16, 0).getTime(),
    allDay: false, startDate: null, state: "new", yourResponse: "needs-action", organizerName: "Dana", messageId: 70, ...over,
  });
  const invite = (over: Record<string, unknown> = {}) => ({ ...chip(), rsvpVia: "imip", invitedAs: { address: "me@x.co", role: "required", rsvp: true }, yourNote: null, ...over });

  it("lists upcoming invitations with your answer", async () => {
    const f = fakeClient({
      listInvites: [{ threadId: 7, accountId: "a1", subject: "Invitation: Design sync", invite: chip({ yourResponse: "accepted" }) }],
      listAccounts: [{ id: "a1", email: "me@x.co" }],
    });
    const r = await exec(["invites", "--account", "me@x.co", "--limit", "5"], f);
    expect(r.code).toBe(0);
    expect(f.calls.find((c) => c.method === "listInvites")?.params[0]).toEqual({ accountId: "a1", limit: 5 });
    expect(r.out).toMatch(/7\s+2026-10-27 15:00 \(60 min\)\s+yes\s+Design sync\s+Dana/);
    expect(JSON.parse((await exec(["invites", "--json"], f)).out)[0].threadId).toBe(7);
    expect((await exec(["invites"], fakeClient({ listInvites: [] }))).out).toBe("No upcoming invitations.\n");
  });

  it("answers the newest actionable invitation in a thread, with a note", async () => {
    const f = fakeClient({
      getThread: { id: 7, accountId: "a1", subject: "x", messages: [
        { id: 60, date: 1, invite: invite({ rsvpVia: "none", state: "superseded" }) },
        { id: 70, date: 2, invite: invite() },
        { id: 71, date: 3 },
      ] },
      rsvp: invite({ yourResponse: "tentative" }),
    });
    const r = await exec(["rsvp", "7", "Maybe", "--note", "Might be late"], f);
    expect(r.code).toBe(0);
    expect(f.calls.find((c) => c.method === "rsvp")?.params).toEqual([70, "tentative", "Might be late"]);
    expect(r.out).toBe('You answered maybe to "Design sync" (2026-10-27 15:00 (60 min)).\n');
  });

  it("maps yes and no, and rejects other answers before reading anything", async () => {
    const f = fakeClient({ getThread: { id: 7, messages: [{ id: 70, date: 1, invite: invite() }] }, rsvp: invite() });
    await exec(["rsvp", "7", "yes"], f);
    await exec(["rsvp", "7", "no"], f);
    expect(f.calls.filter((c) => c.method === "rsvp").map((c) => c.params[1])).toEqual(["accepted", "declined"]);
    const bad = fakeClient();
    const r = await exec(["rsvp", "7", "sure"], bad);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Answer yes, maybe or no/);
    expect(bad.calls).toHaveLength(0);
  });

  it("explains why a thread can't be answered", async () => {
    const none = await exec(["rsvp", "7", "yes"], fakeClient({ getThread: { id: 7, messages: [{ id: 1, date: 1 }] } }));
    expect(none.code).toBe(1);
    expect(none.err).toMatch(/no calendar invitation/);
    const f = fakeClient({ getThread: { id: 7, messages: [{ id: 1, date: 1, invite: invite({ rsvpVia: "none", state: "cancelled" }) }] } });
    const r = await exec(["rsvp", "7", "yes"], f);
    expect(r.err).toMatch(/the event was cancelled/);
    expect(f.calls.some((c) => c.method === "rsvp")).toBe(false);
  });
});

describe("account management", () => {
  const sampleAccount = (over: Record<string, unknown> = {}) => ({
    id: "acc1", email: "me@gmail.com", name: "Alex", provider: "gmail", authKind: "password",
    color: "#5f8fb5", sortOrder: 0, enabled: true, aliases: ["alias@gmail.com"], showInUnified: true,
    imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true,
    smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecure: true,
    username: "me@gmail.com", createdAt: 1, avatarSource: null, avatarUpdatedAt: null, calendarScope: false,
    ...over,
  });

  it("lists and shows account details", async () => {
    const f = fakeClient({ listAccounts: [sampleAccount()] });
    expect((await exec(["account", "list"], f)).out).toContain("me@gmail.com");
    const show = await exec(["account", "show", "me@gmail.com"], f);
    expect(show.code).toBe(0);
    expect(show.out).toContain("IMAP:     imap.gmail.com:993 SSL");
    expect(show.out).toContain("Aliases:  alias@gmail.com");
    expect((await exec(["account", "show", "missing@x.co"], f)).code).toBe(1);
  });

  it("runs autoconfig and testConnection", async () => {
    const f = fakeClient({
      autoconfig: { imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecure: true, username: "me@gmail.com", hint: null },
      testConnection: { imap: "ok", smtp: "ok" },
    });
    const auto = await exec(["account", "autoconfig", "me@gmail.com"], f);
    expect(auto.code).toBe(0);
    expect(auto.out).toContain("imap.gmail.com:993 SSL");

    const tested = await exec(["account", "test", "--email", "me@gmail.com", "--password-env", "PW"], f, { env: { PW: "app-pass" } });
    expect(tested.code).toBe(0);
    expect(tested.out).toBe("IMAP: ok\nSMTP: ok\n");
    expect(f.calls.find((c) => c.method === "testConnection")?.params[0]).toEqual({
      email: "me@gmail.com", name: "", password: "app-pass",
    });

    const ewsTested = await exec(["account", "test", "--email", "me@corp.com", "--ews-url", "webmail.corp.com", "--password-env", "PW"], f, { env: { PW: "corp-pw" } });
    expect(ewsTested.code).toBe(0);
    expect(ewsTested.out).toBe("EWS: ok\n");
    expect(f.calls.at(-1)?.params[0]).toEqual({
      email: "me@corp.com",
      name: "",
      password: "corp-pw",
      provider: "ews",
      server: {
        imapHost: "webmail.corp.com", imapPort: 443, imapSecure: true,
        smtpHost: "webmail.corp.com", smtpPort: 443, smtpSecure: true,
        username: "me@corp.com",
      },
    });
  });

  it("adds password and custom IMAP accounts with password sources", async () => {
    const f = fakeClient({ addAccount: sampleAccount({ id: "acc2", email: "work@example.com", provider: "imap" }) });
    const r = await exec([
      "account", "add",
      "--email", "work@example.com",
      "--name", "Work",
      "--password-file", "/tmp/pw",
      "--imap-host", "imap.example.com", "--imap-port", "993", "--imap-secure",
      "--smtp-host", "smtp.example.com", "--smtp-port", "587", "--no-smtp-secure",
      "--username", "work",
    ], f, { readFile: async () => "secret-pw\n" });
    expect(r.code).toBe(0);
    expect(r.out).toBe("Added account work@example.com (id acc2).\n");
    expect(f.calls[0]?.params[0]).toEqual({
      email: "work@example.com",
      name: "Work",
      password: "secret-pw",
      server: {
        imapHost: "imap.example.com", imapPort: 993, imapSecure: true,
        smtpHost: "smtp.example.com", smtpPort: 587, smtpSecure: false,
        username: "work",
      },
    });
  });

  it("updates account fields without sending unset boolean flags", async () => {
    const f = fakeClient({
      listAccounts: [sampleAccount()],
      updateAccount: sampleAccount({ name: "Alex Rivera", color: null, enabled: false, showInUnified: false, aliases: ["a@x.co", "b@x.co"] }),
    });
    const r = await exec([
      "account", "update", "me@gmail.com",
      "--name", "Alex Rivera",
      "--color", "none",
      "--disable",
      "--no-unified",
      "--sort-order", "2",
      "--aliases", "a@x.co,b@x.co",
      "--password-env", "NEW_PW",
    ], f, { env: { NEW_PW: "new-pass" } });
    expect(r.code).toBe(0);
    expect(f.calls.find((c) => c.method === "updateAccount")?.params).toEqual(["acc1", {
      name: "Alex Rivera",
      color: null,
      enabled: false,
      showInUnified: false,
      sortOrder: 2,
      aliases: ["a@x.co", "b@x.co"],
      password: "new-pass",
    }]);

    // Unset flags must not be sent; empty update is rejected
    const empty = await exec(["account", "update", "me@gmail.com"], f);
    expect(empty.code).toBe(1);
    expect(empty.err).toMatch(/Give at least one option/);
  });

  it("requires --yes to remove an account and supports sync", async () => {
    const f = fakeClient({ listAccounts: [sampleAccount()], removeAccount: undefined, syncNow: undefined });
    const refused = await exec(["account", "remove", "me@gmail.com"], f);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/Pass --yes/);
    expect(f.calls.some((c) => c.method === "removeAccount")).toBe(false);

    const removed = await exec(["account", "remove", "me@gmail.com", "--yes"], f);
    expect(removed.code).toBe(0);
    expect(removed.out).toBe("Removed account me@gmail.com (id acc1).\n");
    expect(f.calls.find((c) => c.method === "removeAccount")?.params).toEqual(["acc1"]);

    const synced = await exec(["account", "sync", "me@gmail.com"], f);
    expect(synced.code).toBe(0);
    expect(f.calls.find((c) => c.method === "syncNow")?.params).toEqual(["acc1"]);

    const topSynced = await exec(["sync", "me@gmail.com"], f);
    expect(topSynced.code).toBe(0);
    expect(f.calls.filter((c) => c.method === "syncNow")).toHaveLength(2);
  });

  it("supports --account on search and --view blocked on list", async () => {
    const f = fakeClient({
      listAccounts: [sampleAccount()],
      searchServer: { found: 1, added: 0 },
      listThreads: { items: [], bundles: [], nextCursor: null },
    });
    expect((await exec(["search", "invoice", "--account", "me@gmail.com", "--server"], f)).code).toBe(0);
    expect(f.calls.find((c) => c.method === "searchServer")?.params).toEqual(["invoice", "acc1"]);
    expect(f.calls.find((c) => c.method === "listThreads")?.params[0]).toMatchObject({ view: "search", search: "invoice", accountId: "acc1" });

    expect((await exec(["list", "--view", "blocked"], f)).code).toBe(0);
    expect(f.calls.filter((c) => c.method === "listThreads").at(-1)?.params[0]).toMatchObject({ view: "blocked" });
  });
});

describe("permanent delete, pagination, compose attachments, library, rules, settings, daemon", () => {
  it("requires --yes for delete-forever and empty-trash", async () => {
    const f = fakeClient({
      deleteForever: { deleted: 3 },
      emptyTrash: { deleted: 5 },
      listAccounts: [{ id: "a1", email: "me@x.co" }],
    });
    const noYes = await exec(["delete-forever", "7", "8"], f);
    expect(noYes.code).toBe(1);
    expect(noYes.err).toMatch(/--yes/);
    expect(f.calls).toHaveLength(0);

    const okDel = await exec(["delete-forever", "7", "8", "--yes"], f);
    expect(okDel.code).toBe(0);
    expect(okDel.out).toContain("Permanently deleted 3 messages from 2 threads.");
    expect(f.calls.find((c) => c.method === "deleteForever")?.params).toEqual([[7, 8]]);

    const noTrashYes = await exec(["empty-trash"], f);
    expect(noTrashYes.code).toBe(1);
    expect(noTrashYes.err).toMatch(/--yes/);

    const okTrash = await exec(["empty-trash", "--account", "me@x.co", "--yes"], f);
    expect(okTrash.code).toBe(0);
    expect(okTrash.out).toContain("Emptied Trash: permanently deleted 5 messages.");
    expect(f.calls.find((c) => c.method === "emptyTrash")?.params).toEqual(["a1"]);
  });

  it("supports --cursor pagination and load-older", async () => {
    const f = fakeClient({
      listThreads: { items: [item()], bundles: [], nextCursor: "tok123" },
      loadOlder: { loaded: 15, hasMore: true },
    });
    const r = await exec(["list", "--cursor", "prev0"], f);
    expect(r.code).toBe(0);
    expect(f.calls[0]?.params[0]).toMatchObject({ cursor: "prev0" });
    expect(r.out).toContain("More results: --cursor tok123");

    const older = await exec(["load-older", "--view", "inbox"], f);
    expect(older.code).toBe(0);
    expect(older.out).toContain("Loaded 15 older messages.");
    expect(f.calls.find((c) => c.method === "loadOlder")?.params[0]).toMatchObject({ view: "inbox" });
  });

  it("supports stdin --body -, --attach, --template, --signature, draft-show and draft-update", async () => {
    const d = {
      id: 21, accountId: "a1", mode: "new", from: "me@x.co",
      to: [addr("", "a@b.co")], cc: [], bcc: [], subject: "Report", html: "<p>from stdin</p>",
      attachments: [{ id: "att1", filename: "doc.pdf", mime: "application/pdf", size: 2048, contentId: null, inline: false }],
    };
    const f = fakeClient({
      createDraft: d,
      updateDraft: d,
      getDraft: d,
      addAttachment: d,
      removeAttachment: { ...d, attachments: [] },
      listTemplates: [{ id: 4, name: "Weekly", subject: "Weekly", html: "<p>tpl</p>" }],
      listSignatures: [{ id: 9, name: "Work", html: "<p>Best</p>", accountIds: [], defaultNew: false, defaultReply: false }],
    });
    const r = await exec(
      ["draft", "--to", "a@b.co", "--subject", "Report", "--body", "-", "--attach", "/tmp/doc.pdf", "--template", "Weekly", "--signature", "Work"],
      f,
      { readStdin: async () => "from stdin" },
    );
    expect(r.code).toBe(0);
    expect(f.calls.find((c) => c.method === "createDraft")?.params[0]).toMatchObject({
      html: "<p>from stdin</p>",
      templateId: 4,
    });
    expect(f.calls.find((c) => c.method === "updateDraft")?.params).toEqual([21, { signatureId: 9 }]);
    expect(f.calls.find((c) => c.method === "addAttachment")?.params).toEqual([21, "/tmp/doc.pdf"]);

    const shown = await exec(["draft-show", "21"], f);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("Draft 21 (new)");
    expect(shown.out).toContain("doc.pdf");

    const updated = await exec(["draft-update", "21", "--subject", "Final", "--detach", "att1"], f);
    expect(updated.code).toBe(0);
    expect(f.calls.find((c) => c.method === "removeAttachment")?.params).toEqual([21, "att1"]);
  });

  it("manages templates, signatures, rules and settings", async () => {
    const f = fakeClient({
      listTemplates: [{ id: 1, name: "Intro", subject: "Hi", html: "<p>Hello</p>" }],
      saveTemplate: { id: 2, name: "Thanks", subject: "TY", html: "<p>Thanks</p>" },
      deleteTemplate: undefined,
      listSignatures: [{ id: 1, name: "Work", html: "<p>Alex</p>", accountIds: [], defaultNew: true, defaultReply: false }],
      saveSignature: { id: 2, name: "Short", html: "<p>A</p>", accountIds: [], defaultNew: false, defaultReply: true },
      deleteSignature: undefined,
      listRules: [{
        id: 3, name: "News", enabled: true, accountId: null, match: "all",
        conditions: [{ field: "from", op: "contains", value: "substack.com" }],
        actions: [{ type: "category", category: "newsletters" }],
      }],
      saveRule: {
        id: 4, name: "News", enabled: true, accountId: null, match: "all",
        conditions: [{ field: "from", op: "contains", value: "substack.com" }],
        actions: [{ type: "category", category: "newsletters" }, { type: "mark_read" }],
      },
      deleteRule: undefined,
      applyRules: { changed: 4 },
      getCliSettings: {
        sync: { pollIntervalMinutes: 5, syncWindowDays: 30, idleEnabled: true },
        notifications: { enabled: true, categories: ["people"], sound: true },
      },
      updateCliSettings: {
        sync: { pollIntervalMinutes: 10, syncWindowDays: 30, idleEnabled: true },
        notifications: { enabled: true, categories: ["people"], sound: false },
      },
    });

    expect((await exec(["templates"], f)).out).toContain("Intro");
    expect((await exec(["template", "save", "--name", "Thanks", "--subject", "TY", "--body", "Thanks"], f)).code).toBe(0);
    expect((await exec(["template", "delete", "2"], f)).out).toContain("Deleted template 2.");

    expect((await exec(["signatures"], f)).out).toContain("Work");
    expect((await exec(["signature", "save", "--name", "Short", "--body", "A", "--default-reply"], f)).code).toBe(0);
    expect((await exec(["signature", "delete", "2"], f)).out).toContain("Deleted signature 2.");

    expect((await exec(["rules"], f)).out).toContain("News");
    const addedRule = await exec([
      "rule", "add", "--name", "News",
      "--where", "from:contains:substack.com",
      "--do", "category:newsletters",
      "--do", "mark_read",
    ], f);
    expect(addedRule.code).toBe(0);
    expect(f.calls.find((c) => c.method === "saveRule")?.params[0]).toMatchObject({
      name: "News",
      match: "all",
      conditions: [{ field: "from", op: "contains", value: "substack.com" }],
      actions: [{ type: "category", category: "newsletters" }, { type: "mark_read" }],
    });
    expect((await exec(["rule", "disable", "3"], f)).code).toBe(0);
    expect((await exec(["rule", "apply"], f)).out).toContain("4 threads updated");
    expect((await exec(["rule", "delete", "3"], f)).out).toContain("Deleted rule 3.");

    expect((await exec(["settings", "get", "sync.pollIntervalMinutes"], f)).out.trim()).toBe("sync.pollIntervalMinutes = 5");
    const setRes = await exec(["settings", "set", "sync.pollIntervalMinutes", "10"], f);
    expect(setRes.code).toBe(0);
    expect(f.calls.find((c) => c.method === "updateCliSettings")?.params).toEqual([{ sync: { pollIntervalMinutes: 10 } }]);
  });

  it("retries once via startDaemon when --autostart is passed and Flint is not running", async () => {
    let booted = false;
    const f = fakeClient({
      listAccounts: () => {
        if (!booted) throw new AppNotRunningError();
        return [{ id: "a1", email: "me@x.co", name: "Me", provider: "imap", enabled: true }];
      },
    });
    let starts = 0;
    const r = await exec(["--autostart", "accounts"], f, {
      startDaemon: async () => { starts++; booted = true; },
    });
    expect(r.code).toBe(0);
    expect(starts).toBe(1);
    expect(r.out).toContain("me@x.co");

    // Searching for the word "daemon" must still trigger autostart, unlike `flint daemon ...`
    booted = false;
    const f2 = fakeClient({
      listThreads: () => {
        if (!booted) throw new AppNotRunningError();
        return { items: [], bundles: [], nextCursor: null };
      },
    });
    const searchRes = await exec(["--autostart", "search", "daemon"], f2, {
      startDaemon: async () => { starts++; booted = true; },
    });
    expect(searchRes.code).toBe(0);
    expect(starts).toBe(2);
  });

  it("validates settings keys before writing and supports any_recipient & is_true in rules", async () => {
    const f = fakeClient({
      getCliSettings: { sync: { pollIntervalMinutes: 5 } },
      updateCliSettings: { sync: { pollIntervalMinutes: 5 } },
      listRules: [],
      saveRule: {
        id: 9, name: "Att", enabled: true, accountId: null, match: "all",
        conditions: [
          { field: "any_recipient", op: "contains", value: "ops@" },
          { field: "has_attachment", op: "is_true", value: "true" },
        ],
        actions: [{ type: "notify", enabled: false }],
        sortOrder: 0,
      },
    });

    // Unknown key or prototype key must fail BEFORE calling updateCliSettings
    const badTypo = await exec(["settings", "set", "sync.nonExistent", "10"], f);
    expect(badTypo.code).toBe(1);
    expect(badTypo.err).toContain("Unknown setting");
    const badProto = await exec(["settings", "set", "__proto__.polluted", "true"], f);
    expect(badProto.code).toBe(1);
    const badAgents = await exec(["settings", "set", "agents.send", "allow"], f);
    expect(badAgents.code).toBe(1);
    expect(f.calls.some((c) => c.method === "updateCliSettings")).toBe(false);

    // Rules: any_recipient + has_attachment:is_true without trailing value + notify:off
    const ruleRes = await exec([
      "rule", "add", "--name", "Att",
      "--where", "any_recipient:contains:ops@",
      "--where", "has_attachment:is_true",
      "--do", "notify:off",
    ], f);
    expect(ruleRes.code).toBe(0);
    expect(f.calls.find((c) => c.method === "saveRule")?.params[0]).toMatchObject({
      conditions: [
        { field: "any_recipient", op: "contains", value: "ops@" },
        { field: "has_attachment", op: "is_true", value: "true" },
      ],
      actions: [{ type: "notify", enabled: false }],
    });
  });

  it("supports quota, --sort size, limit up to 500, folder TOTAL, trash semantics, and approve/deny", async () => {
    const f = fakeClient({
      listAccounts: [{ id: "a1", email: "me@x.co" }],
      listFolders: [{ id: 4, name: "Receipts", role: null, unread: 2, total: 19 }],
      listThreads: {
        items: [{
          id: 9, accountId: "a1", subject: "Heavy", snippet: "", participants: [addr("Alice", "a@x.co")],
          lastDate: NOW.getTime(), messageCount: 1, unreadCount: 0, sizeBytes: 5 * 1024 * 1024,
          hasAttachments: true, pinned: false, muted: false, snoozedUntil: null, category: "people", hasDraft: false, receipt: null,
        }],
        bundles: [], nextCursor: null,
      },
      getQuota: [{
        accountId: "a1", email: "me@x.co", provider: "gmail",
        server: { usedBytes: 10 * 1024 ** 3, limitBytes: 15 * 1024 ** 3, percent: 66.7 },
        local: { messages: 42, bytes: 120 * 1024 ** 2, folders: [{ folderId: 1, name: "INBOX", path: "INBOX", role: "inbox", messages: 42, bytes: 120 * 1024 ** 2 }] },
      }],
      trash: { undoToken: "u-trash" },
      deleteForever: { deleted: 2 },
      emptyTrash: { deleted: 5 },
      listScheduled: [{ id: 7, draftId: 12, subject: "Hello", to: [addr("Bob", "b@x.co")], sendAt: NOW.getTime(), status: "awaiting_approval", requestedBy: "claude" }],
      approveSend: (_id: number, ok: boolean) => ({ id: 7, draftId: 12, subject: "Hello", to: [addr("Bob", "b@x.co")], sendAt: NOW.getTime(), status: ok ? "pending" : "cancelled" }),
    });

    // folders shows TOTAL column
    const fld = await exec(["folders"], f);
    expect(fld.code).toBe(0);
    expect(fld.out).toMatch(/TOTAL/);
    expect(fld.out).toMatch(/4\s+me@x.co\s+Receipts\s+2\s+19/);

    // limit up to 500 allowed; 501 rejected with --cursor guidance
    expect((await exec(["list", "--limit", "500", "--sort", "size"], f)).code).toBe(0);
    expect(f.calls.at(-1)).toEqual({ method: "listThreads", params: [{ view: "inbox", accountId: undefined, unreadOnly: undefined, focused: undefined, category: undefined, sort: "size", limit: 500, cursor: undefined }] });
    const tooHigh = await exec(["list", "--limit", "501"], f);
    expect(tooHigh.code).toBe(1);
    expect(tooHigh.err).toContain("1 to 500");
    expect(tooHigh.err).toContain("--cursor");

    // threadTable shows SIZE column and larger: is not flagged as unknown operator
    const srch = await exec(["search", "larger:5MB", "--sort", "size"], f);
    expect(srch.code).toBe(0);
    expect(srch.err).toBe("");
    expect(srch.out).toContain("SIZE");
    expect(srch.out).toContain("5 MB");

    // quota command
    const q = await exec(["quota"], f);
    expect(q.code).toBe(0);
    expect(q.out).toContain("10 GB / 15 GB (66.7%)");
    expect(q.out).toContain("42 messages");

    // trash vs delete-forever vs empty-trash semantics
    const tr = await exec(["trash", "9"], f);
    expect(tr.out).toContain("does NOT free mailbox quota");
    const trJson = await exec(["trash", "9", "--json"], f);
    expect(JSON.parse(trJson.out)).toMatchObject({ permanent: false, freesQuota: false, threadIds: [9] });
    const dfJson = await exec(["delete-forever", "9", "--yes", "--json"], f);
    expect(JSON.parse(dfJson.out)).toMatchObject({ permanent: true, deleted: 2 });
    const etJson = await exec(["empty-trash", "--yes", "--json"], f);
    expect(JSON.parse(etJson.out)).toMatchObject({ permanent: true, deleted: 5 });

    // approve: non-TTY without --yes fails; TTY confirm true succeeds; TTY confirm false cancels; --yes succeeds; deny succeeds
    const noTty = await exec(["approve", "7"], f, { isTTY: false });
    expect(noTty.code).toBe(1);
    expect(noTty.err).toContain("human confirmation");

    const ttyNo = await exec(["approve", "7"], f, { isTTY: true, confirm: async () => false });
    expect(ttyNo.code).toBe(1);
    expect(ttyNo.err).toContain("Approval cancelled");

    const ttyYes = await exec(["approve", "7"], f, { isTTY: true, confirm: async () => true });
    expect(ttyYes.code).toBe(0);
    expect(ttyYes.out).toContain("Approved queued send 7");
    expect(f.calls.at(-1)).toEqual({ method: "approveSend", params: [7, true] });

    const withYes = await exec(["approve", "7", "--yes"], f, { isTTY: false });
    expect(withYes.code).toBe(0);

    const denied = await exec(["deny", "7"], f);
    expect(denied.code).toBe(0);
    expect(denied.out).toContain("Denied queued send 7");
    expect(f.calls.at(-1)).toEqual({ method: "approveSend", params: [7, false] });
  });
});
