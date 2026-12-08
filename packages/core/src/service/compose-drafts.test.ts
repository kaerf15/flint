import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../db/open";
import { Store } from "../store";
import { seedImap } from "../store/testkit";
import type { FlintEvent } from "../types";
import { draftsApi } from "./compose-drafts";
import type { ServerDrafts } from "./compose-server-drafts";
import type { ServiceContext } from "./context";

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "flint-drafts-test-"));
  const store = new Store(openDb(join(dir, "flint.db")));
  const acctA = seedImap(store, "alice@example.com").account;
  const acctB = seedImap(store, "bob@example.com").account;
  const events: FlintEvent[] = [];
  const serverDrafts: ServerDrafts = {
    touch: vi.fn(),
    remove: vi.fn(async () => undefined),
    flush: vi.fn(async () => undefined),
    flushAll: vi.fn(async () => undefined),
  };
  let now = 1_700_000_000_000;
  const ctx = {
    platform: { dataDir: dir },
    store,
    emit: (event: FlintEvent) => events.push(event),
    now: () => ++now,
    caller: () => undefined,
    getSettings: () => store.getSettings(),
    syncs: { get: () => ({ actions: {} }) },
    receipts: { isConfigured: () => false },
    ensureBodies: async () => undefined,
  } as unknown as ServiceContext;
  const api = draftsApi(ctx, serverDrafts);
  return {
    dir,
    store,
    acctA,
    acctB,
    events,
    serverDrafts,
    api,
    cleanup: () => {
      store.db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("compose-drafts", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  it("emits mail_changed when updating a draft or changing attachments", async () => {
    const f = makeFixture();
    cleanups.push(f.cleanup);

    const draft = await f.api.createDraft({ mode: "new", accountId: f.acctA.id });
    f.events.length = 0;

    await f.api.updateDraft(draft.id, { subject: "Weekly report", html: "<p>Hello</p>" });
    expect(f.events).toEqual([{ type: "mail_changed", accountId: f.acctA.id, threadIds: [] }]);

    const file = join(f.dir, "note.txt");
    writeFileSync(file, "content");
    f.events.length = 0;
    const withAtt = await f.api.addAttachment(draft.id, file);
    expect(f.events).toEqual([{ type: "mail_changed", accountId: f.acctA.id, threadIds: [] }]);

    f.events.length = 0;
    await f.api.removeAttachment(draft.id, withAtt.attachments[0]!.id);
    expect(f.events).toEqual([{ type: "mail_changed", accountId: f.acctA.id, threadIds: [] }]);
  });

  it("clears old server draft metadata and notifies both accounts when switching draft account", async () => {
    const f = makeFixture();
    cleanups.push(f.cleanup);

    const draft = await f.api.createDraft({ mode: "new", accountId: f.acctA.id, subject: "Cross account" });
    f.store.setDraftMeta(draft.id, { serverUid: 42, serverMessageId: "<old@example.com>" });
    f.events.length = 0;

    const updated = await f.api.updateDraft(draft.id, { accountId: f.acctB.id });
    expect(updated.accountId).toBe(f.acctB.id);
    expect(f.serverDrafts.remove).toHaveBeenCalledWith(draft.id);
    expect(f.store.getDraftMeta(draft.id)).toMatchObject({ serverUid: null, serverMessageId: null });
    expect(f.serverDrafts.touch).toHaveBeenCalledWith(draft.id);
    expect(f.events).toEqual([
      { type: "mail_changed", accountId: f.acctA.id, threadIds: [] },
      { type: "mail_changed", accountId: f.acctB.id, threadIds: [] },
    ]);
  });
});
