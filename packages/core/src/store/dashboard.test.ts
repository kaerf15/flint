import { describe, expect, it } from "vitest";
import { DAY, makeStore, msg, person, seedGmail, seedImap } from "./testkit";

describe("sidebar data", () => {
  it("counts unread inbox threads per account, with folders and badges", () => {
    const store = makeStore();
    const a = seedImap(store, "a@example.com");
    const b = seedGmail(store, "b@gmail.com");
    store.ingestMessages(a.account.id, a.inbox.id, [
      msg({ uid: 1, subject: "one", from: [person("A")] }), msg({ uid: 2, subject: "two", from: [person("B")] }),
      msg({ uid: 3, subject: "read", from: [person("C")], flags: { seen: true, flagged: true, answered: false, draft: false } }),
    ]);
    store.ingestMessages(a.account.id, a.spam.id, [msg({ uid: 1, subject: "junk" })]);
    store.ingestMessages(b.account.id, b.all.id, [msg({ uid: 1, gmMsgid: "1", gmThrid: "T", subject: "gmail one", gmLabels: ["INBOX"] })]);
    const [snoozed] = store.ingestMessages(a.account.id, a.inbox.id, [msg({ uid: 9, subject: "later", from: [person("D")] })]);
    store.snooze([snoozed!.threadId], Date.now() + DAY);
    store.createDraft({ accountId: a.account.id, from: "a@example.com" });
    const d = store.createDraft({ accountId: a.account.id, from: "a@example.com", subject: "x" });
    store.createScheduledSend({ draftId: d.id, sendAt: 1 });
    store.createScheduledSend({ draftId: d.id, sendAt: 2, status: "awaiting_approval" });

    const side = store.getSidebarData();
    expect(side.accounts.map((x) => [x.account.email, x.inboxUnread])).toEqual([["a@example.com", 2], ["b@gmail.com", 1]]);
    expect(side.accounts[0]!.folders.map((f) => f.path)).toContain("INBOX");
    expect(side.counts).toEqual({ inbox: 3, pinned: 1, drafts: 1, snoozed: 1, scheduled: 1, awaitingApproval: 1, spam: 1 });
  });

  it("ignores disabled accounts in badge counts", () => {
    const store = makeStore();
    const a = seedImap(store);
    store.ingestMessages(a.account.id, a.inbox.id, [msg({ uid: 1 })]);
    store.updateAccount(a.account.id, { enabled: false });
    expect(store.getSidebarData().counts.inbox).toBe(0);
  });
});
