import type { ImapFlow, ListResponse, MailboxObject } from "imapflow";
import { describe, expect, it, vi } from "vitest";
import { makeStore, seedImap } from "../../store/testkit";
import { AccountSync } from "./accountSync";

function makeFakeImap(capabilities: string[]) {
  const lockedPaths: string[] = [];
  let logins = 0;
  let idleCalls = 0;

  const createClient = (): ImapFlow => {
    logins += 1;
    let currentMailbox: MailboxObject | false = false;
    const client = {
      usable: true,
      capabilities: new Set(capabilities),
      get mailbox() { return currentMailbox; },
      on: () => undefined,
      connect: async () => undefined,
      close: () => undefined,
      logout: async () => undefined,
      list: async (): Promise<ListResponse[]> => [
        { path: "INBOX", name: "INBOX", delimiter: "/", specialUse: "\\Inbox", flags: new Set() } as unknown as ListResponse,
        { path: "Sent", name: "Sent", delimiter: "/", specialUse: "\\Sent", flags: new Set() } as unknown as ListResponse,
      ],
      getMailboxLock: async (path: string) => {
        lockedPaths.push(path);
        currentMailbox = { path, exists: 0, uidValidity: 1n, uidNext: 1, noModseq: true } as unknown as MailboxObject;
        return { release: () => { currentMailbox = false; } };
      },
      mailboxOpen: async (path: string) => {
        currentMailbox = { path, exists: 0, uidValidity: 1n, uidNext: 1, noModseq: true } as unknown as MailboxObject;
        return currentMailbox;
      },
      search: async () => [],
      fetchAll: async () => [],
      idle: async () => {
        idleCalls += 1;
        await new Promise((r) => setTimeout(r, 500));
      },
    };
    return client as unknown as ImapFlow;
  };

  return { createClient, lockedPaths, getLogins: () => logins, getIdleCalls: () => idleCalls };
}

describe("inboxOnlyIdle fallback for servers without IMAP IDLE", () => {
  it("polls only INBOX at inboxPollMs without opening a second login when IDLE is unavailable", async () => {
    vi.useFakeTimers();
    try {
      const store = makeStore();
      const s = seedImap(store);
      const fake = makeFakeImap(["IMAP4REV1", "NAMESPACE"]);
      const accountSync = new AccountSync({
        store,
        accountId: s.account.id,
        getAuth: async () => ({ user: "u", pass: "p" }),
        emit: () => undefined,
        dataDir: "/tmp",
        createClient: fake.createClient,
        useIdle: false,
        inboxOnlyIdle: true,
        inboxPollMs: 1000,
        getPollMs: () => 60 * 60 * 1000,
      });

      accountSync.start();
      // Let initial full sync cycle + #startIdle finish
      await vi.advanceTimersByTimeAsync(10);
      expect(fake.getLogins()).toBe(1);
      expect(fake.getIdleCalls()).toBe(0);
      const afterInitial = fake.lockedPaths.length;

      // Advance past two inboxPollMs ticks; only INBOX should be synced, not Sent
      await vi.advanceTimersByTimeAsync(2100);
      const polledPaths = fake.lockedPaths.slice(afterInitial);
      expect(polledPaths.length).toBeGreaterThanOrEqual(2);
      expect(polledPaths.every((p) => p === "INBOX")).toBe(true);
      expect(fake.getLogins()).toBe(1);

      await accountSync.stop();
      const afterStop = fake.lockedPaths.length;
      await vi.advanceTimersByTimeAsync(3000);
      expect(fake.lockedPaths.length).toBe(afterStop);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not poll INBOX in manual-only mode (pollMs = 0)", async () => {
    vi.useFakeTimers();
    try {
      const store = makeStore();
      const s = seedImap(store);
      const fake = makeFakeImap(["IMAP4REV1"]);
      const accountSync = new AccountSync({
        store,
        accountId: s.account.id,
        getAuth: async () => ({ user: "u", pass: "p" }),
        emit: () => undefined,
        dataDir: "/tmp",
        createClient: fake.createClient,
        useIdle: false,
        inboxOnlyIdle: true,
        inboxPollMs: 1000,
        getPollMs: () => 0,
      });

      accountSync.start();
      await vi.advanceTimersByTimeAsync(10);
      const afterInitial = fake.lockedPaths.length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(fake.lockedPaths.length).toBe(afterInitial);
      await accountSync.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
