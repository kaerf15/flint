import type { ImapFlow } from "imapflow";
import { describe, expect, it } from "vitest";
import { makeStore, msg, seedImap } from "../../store/testkit";
import { AccountSync } from "./accountSync";

describe("fetchBody", () => {
  it("shares one download between callers asking for the same body at once", async () => {
    const store = makeStore();
    const s = seedImap(store);
    const [out] = store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 7 })]);
    let fetches = 0;
    const client = {
      on: () => undefined,
      connect: async () => undefined,
      close: () => undefined,
      usable: true,
      capabilities: new Set<string>(),
      getMailboxLock: async () => ({ release: () => undefined }),
      fetchOne: async () => {
        fetches += 1;
        await new Promise((r) => setTimeout(r, 5));
        return false;
      },
    } as unknown as ImapFlow;
    const sync = new AccountSync({ store, accountId: s.account.id, getAuth: async () => ({ user: "u", pass: "p" }), emit: () => undefined, dataDir: "/tmp", createClient: () => client });

    const results = await Promise.allSettled([sync.fetchBody(out!.messageRowId), sync.fetchBody(out!.messageRowId), sync.fetchBody(out!.messageRowId)]);
    expect(fetches).toBe(1);
    expect(results.every((r) => r.status === "rejected")).toBe(true);

    // Once settled, a later request downloads again.
    await sync.fetchBody(out!.messageRowId).catch(() => undefined);
    expect(fetches).toBe(2);
  });

  it("transparently reconnects and retries once when an IMAP socket drops mid-operation", async () => {
    const store = makeStore();
    const s = seedImap(store);
    let created = 0;
    let closedFirst = false;
    const sync = new AccountSync({
      store,
      accountId: s.account.id,
      getAuth: async () => ({ user: "u", pass: "p" }),
      emit: () => undefined,
      dataDir: "/tmp",
      createClient: () => {
        created += 1;
        const idx = created;
        return {
          on: () => undefined,
          connect: async () => undefined,
          close: () => { if (idx === 1) closedFirst = true; },
          usable: true,
          capabilities: new Set<string>(),
        } as unknown as ImapFlow;
      },
    });
    let attempts = 0;
    const res = await sync.run(async () => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error("socket disconnected"), { code: "ECONNRESET" });
      return "recovered";
    });
    expect(res).toBe("recovered");
    expect(created).toBe(2);
    expect(closedFirst).toBe(true);
  });

  it("probes an idle socket with NOOP after 45s and reconnects when stale", async () => {
    const store = makeStore();
    const s = seedImap(store);
    let now = 1_000_000;
    let created = 0;
    let noopCalls = 0;
    const sync = new AccountSync({
      store,
      accountId: s.account.id,
      getAuth: async () => ({ user: "u", pass: "p" }),
      emit: () => undefined,
      dataDir: "/tmp",
      now: () => now,
      createClient: () => {
        created += 1;
        const idx = created;
        return {
          on: () => undefined,
          connect: async () => undefined,
          close: () => undefined,
          noop: async () => {
            noopCalls += 1;
            if (idx === 1) throw new Error("stale proxy tunnel");
          },
          usable: true,
          capabilities: new Set<string>(),
        } as unknown as ImapFlow;
      },
    });
    await sync.run(async () => "first");
    expect(created).toBe(1);
    now += 60_000;
    await sync.run(async () => "second");
    expect(noopCalls).toBe(1);
    expect(created).toBe(2);
  });

  it("coalesces concurrent syncNow() calls into one in-flight sync cycle", async () => {
    const store = makeStore();
    const s = seedImap(store);
    let listCalls = 0;
    const client = {
      on: () => undefined,
      connect: async () => undefined,
      close: () => undefined,
      usable: true,
      capabilities: new Set<string>(),
      list: async () => {
        listCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return [];
      },
    } as unknown as ImapFlow;
    const sync = new AccountSync({
      store,
      accountId: s.account.id,
      getAuth: async () => ({ user: "u", pass: "p" }),
      emit: () => undefined,
      dataDir: "/tmp",
      createClient: () => client,
    });
    await Promise.all([sync.syncNow(), sync.syncNow(), sync.syncNow()]);
    expect(listCalls).toBe(1);
  });

  it("tears down existing connections on resume() so VPN/network switches reconnect on the new route", async () => {
    const store = makeStore();
    const s = seedImap(store);
    let created = 0;
    let closed = 0;
    const sync = new AccountSync({
      store,
      accountId: s.account.id,
      getAuth: async () => ({ user: "u", pass: "p" }),
      emit: () => undefined,
      dataDir: "/tmp",
      pollMs: 0,
      createClient: () => {
        created += 1;
        const id = created;
        return {
          id,
          on: () => undefined,
          connect: async () => undefined,
          close: () => { closed += 1; },
          logout: async () => undefined,
          usable: true,
          capabilities: new Set<string>(),
          list: async () => [],
        } as unknown as ImapFlow;
      },
    });
    sync.start();
    const firstId = await sync.run(async (c) => (c as unknown as { id: number }).id);
    sync.resume();
    const secondId = await sync.run(async (c) => (c as unknown as { id: number }).id);
    expect(secondId).toBeGreaterThan(firstId);
    expect(closed).toBeGreaterThanOrEqual(1);
    await sync.stop();
  });

  it("retries immediately without going offline when resume() interrupts an in-flight sync", async () => {
    const store = makeStore();
    const s = seedImap(store);
    const states: string[] = [];
    let attempt = 0;
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((r) => { releaseFirst = r; });
    let secondDone!: () => void;
    const secondFinished = new Promise<void>((r) => { secondDone = r; });
    const sync = new AccountSync({
      store,
      accountId: s.account.id,
      getAuth: async () => ({ user: "u", pass: "p" }),
      emit: (e) => { if (e.type === "sync") states.push(e.status.state); },
      dataDir: "/tmp",
      pollMs: 60_000,
      useIdle: false,
      createClient: () => {
        attempt += 1;
        const current = attempt;
        let rejectList!: (e: Error) => void;
        return {
          on: () => undefined,
          connect: async () => undefined,
          close: () => { rejectList?.(Object.assign(new Error("Connection closed"), { code: "ECONNRESET" })); },
          logout: async () => undefined,
          usable: true,
          capabilities: new Set<string>(),
          list: async () => {
            if (current === 1) {
              releaseFirst();
              return await new Promise((_res, rej) => { rejectList = rej; });
            }
            secondDone();
            return [];
          },
        } as unknown as ImapFlow;
      },
    });
    sync.start();
    await firstStarted;
    sync.resume();
    await secondFinished;
    expect(attempt).toBeGreaterThanOrEqual(2);
    expect(states).not.toContain("offline");
    await sync.stop();
  });

  it("does not trigger background sync on resume() when configured for manual-only refresh (pollMs = 0)", async () => {
    const store = makeStore();
    const s = seedImap(store);
    let listCalls = 0;
    let firstDone!: () => void;
    const initialFinished = new Promise<void>((r) => { firstDone = r; });
    const sync = new AccountSync({
      store,
      accountId: s.account.id,
      getAuth: async () => ({ user: "u", pass: "p" }),
      emit: () => undefined,
      dataDir: "/tmp",
      useIdle: false,
      pollMs: 0,
      createClient: () => ({
        on: () => undefined,
        connect: async () => undefined,
        close: () => undefined,
        logout: async () => undefined,
        usable: true,
        capabilities: new Set<string>(),
        list: async () => {
          listCalls += 1;
          firstDone();
          return [];
        },
      } as unknown as ImapFlow),
    });
    sync.start();
    await initialFinished;
    await new Promise((r) => setTimeout(r, 20));
    expect(listCalls).toBe(1);
    sync.resume();
    await new Promise((r) => setTimeout(r, 30));
    expect(listCalls).toBe(1);
    await sync.stop();
  });
});
