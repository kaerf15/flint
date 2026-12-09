import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../db/open";
import { Store } from "../store";
import { msg, seedImap, T0 } from "../store/testkit";
import { FlintError, type FlintEvent } from "../types";
import { actionsApi } from "./actions";
import type { ServiceContext } from "./context";
import { settingsApi } from "./settings";

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "flint-cli-cap-"));
  const store = new Store(openDb(join(dir, "flint.db")));
  const s = seedImap(store, "alice@example.com");
  const events: FlintEvent[] = [];
  const serverDeleteForever = vi.fn(async () => ({ failedMessageIds: [] as number[], errors: [] as Array<{ messageId: number; message: string }> }));

  const ctx = {
    platform: { dataDir: dir },
    store,
    emit: (event: FlintEvent) => events.push(event),
    now: () => T0,
    caller: () => "cli",
    getSettings: () => store.getSettings(),
    updateSettings: (patch: Parameters<Store["updateSettings"]>[0]) => store.updateSettings(patch),
    optimistic: { run: vi.fn() },
    scheduler: { poke: vi.fn() },
    syncs: {
      get: () => ({ actions: { deleteForever: serverDeleteForever } }),
      syncAccount: vi.fn(),
      refreshSchedules: vi.fn(),
      restartAuthErrors: vi.fn(async () => undefined),
    },
    rules: {
      apply: vi.fn(async () => ({ affected: 0 })),
    },
    receipts: {
      reconfigure: vi.fn(),
    },
  } as unknown as ServiceContext;

  return {
    store,
    s,
    events,
    serverDeleteForever,
    actions: actionsApi(ctx),
    settings: settingsApi(ctx),
    cleanup: () => {
      store.db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("CLI core capabilities: deleteForever, emptyTrash, cliSettings", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  it("deleteForever expunges on server, purges local DB rows, and emits mail_changed", async () => {
    const f = makeFixture();
    cleanups.push(f.cleanup);

    const ingested = f.store.ingestMessages(f.s.account.id, f.s.inbox.id, [
      msg({ uid: 101, messageId: "m1@x", subject: "Delete me", date: T0 }),
      msg({ uid: 102, messageId: "m2@x", references: ["m1@x"], subject: "Re: Delete me", date: T0 + 1000 }),
    ]);
    const threadId = ingested[0]!.threadId;
    expect(f.store.listThreads({ view: "inbox" }).items).toHaveLength(1);

    const res = await f.actions.deleteForever([threadId]);
    expect(res).toEqual({ deleted: 2 });
    expect(f.serverDeleteForever).toHaveBeenCalledTimes(1);
    expect(f.store.listThreads({ view: "inbox" }).items).toHaveLength(0);
    expect(f.events).toContainEqual({ type: "mail_changed", accountId: f.s.account.id, threadIds: [threadId] });
  });

  it("emptyTrash only deletes messages in Trash, preserves Inbox siblings in the same thread, and includes non-unified accounts", async () => {
    const f = makeFixture();
    cleanups.push(f.cleanup);

    // Mixed thread: message 1 in Inbox, message 2 (reply in same thread) in Trash
    const m1 = f.store.ingestMessages(f.s.account.id, f.s.inbox.id, [
      msg({ uid: 1, messageId: "keep@x", subject: "Shared thread", date: T0 }),
    ])[0]!;
    f.store.ingestMessages(f.s.account.id, f.s.trash.id, [
      msg({ uid: 2, messageId: "gone@x", references: ["keep@x"], subject: "Re: Shared thread", date: T0 + 1000 }),
    ]);

    // Second account hidden from unified inbox, with a message in Trash
    const s2 = seedImap(f.store, "hidden@example.com");
    f.store.updateAccount(s2.account.id, { showInUnified: false });
    f.store.ingestMessages(s2.account.id, s2.trash.id, [
      msg({ uid: 10, messageId: "hidden-trash@x", subject: "Hidden trash", date: T0 + 2000 }),
    ]);

    const res = await f.actions.emptyTrash();
    expect(res).toEqual({ deleted: 2 });
    // Trash is empty across both accounts, while Inbox sibling in the mixed thread survived!
    expect(f.store.getTrashMessageLocations()).toHaveLength(0);
    expect(f.store.listThreads({ view: "inbox", accountId: f.s.account.id }).items).toHaveLength(1);
    expect(f.store.getThreadRows(m1.threadId)?.messages.map((m) => m.uid)).toEqual([1]);
  });

  it("getCliSettings strips google secrets and updateCliSettings blocks agents/google patches", async () => {
    const f = makeFixture();
    cleanups.push(f.cleanup);

    await f.settings.updateSettings({ google: { clientId: "cid", clientSecret: "top-secret" } });
    const safe = await f.settings.getCliSettings();
    expect("google" in safe).toBe(false);

    const updated = await f.settings.updateCliSettings({ sync: { pollIntervalMinutes: 15 } });
    expect(updated.sync.pollIntervalMinutes).toBe(15);

    await expect(
      f.settings.updateCliSettings({ agents: { enabled: true, modify: "allow", send: "allow", accounts: "allow" } } as never),
    ).rejects.toThrow(FlintError);
    await expect(
      f.settings.updateCliSettings({ google: { clientId: "x", clientSecret: "y" } } as never),
    ).rejects.toThrow(FlintError);
  });
});
