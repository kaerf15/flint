import { describe, expect, it, vi } from "vitest";
import type { ImapFlow } from "imapflow";
import type { Store } from "../store";
import type { MessageLocation } from "../store/types";
import { ACTION_BATCH_SIZE, chunkLocations, formatUidSet, ServerActions } from "./actions";
import type { ImapRunner } from "./runner";

function loc(uid: number, over: Partial<MessageLocation> = {}): MessageLocation {
  return {
    messageRowId: uid,
    threadId: uid,
    accountId: "a1",
    provider: "gmail",
    folderId: 1,
    folderPath: "[Gmail]/All Mail",
    folderRole: "all",
    uid,
    gmMsgid: null,
    messageId: null,
    seen: false,
    flagged: false,
    answered: false,
    memberFolderIds: [1],
    ...over,
  };
}

function fakeRunner(client: Partial<ImapFlow>): ImapRunner {
  const full = {
    getMailboxLock: vi.fn(async () => ({ release: vi.fn() })),
    ...client,
  } as unknown as ImapFlow;
  return {
    run: async <T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> => fn(full),
  };
}

describe("formatUidSet", () => {
  it("compresses sorted, unsorted, duplicate and contiguous UIDs into RFC 3501 ranges", () => {
    expect(formatUidSet([])).toBe("");
    expect(formatUidSet([42])).toBe("42");
    expect(formatUidSet([1, 2, 3, 7, 8, 10])).toBe("1:3,7:8,10");
    expect(formatUidSet([10, 3, 2, 1, 8, 7, 2])).toBe("1:3,7:8,10");
  });
});

describe("chunkLocations", () => {
  it("splits items into bounded chunks", () => {
    expect(chunkLocations([], 10)).toEqual([]);
    const chunks = chunkLocations(Array.from({ length: 250 }, (_, i) => i + 1), ACTION_BATCH_SIZE);
    expect(chunks.map((c) => c.length)).toEqual([100, 100, 50]);
  });
});

describe("ServerActions batching, compression and retry", () => {
  const store = {
    ensureFolderByRole: vi.fn(() => ({ id: 9, path: "[Gmail]/Trash", role: "trash" })),
    relocateMessage: vi.fn(),
    getFolder: vi.fn(),
  } as unknown as Store;

  it("chunks large batches and sends compressed UID ranges", async () => {
    const calls: string[] = [];
    const messageMove = vi.fn(async (uids: string) => {
      calls.push(uids);
      return { path: "[Gmail]/All Mail", destination: "[Gmail]/Trash", uidMap: new Map<number, number>() };
    });
    const actions = new ServerActions(store, "a1", fakeRunner({ messageMove }), { batchSize: 100, retryDelayMs: 0 });
    const locs = Array.from({ length: 250 }, (_, i) => loc(i + 1));

    const res = await actions.trash(locs);
    expect(res.ok).toBe(true);
    expect(calls).toEqual(["1:100", "101:200", "201:250"]);
  });

  it("retries a failed chunk once and succeeds on transient refusal", async () => {
    let attempts = 0;
    const messageFlagsRemove = vi.fn(async () => {
      attempts++;
      if (attempts === 1) return false;
      return true;
    });
    const sleep = vi.fn(async () => {});
    const actions = new ServerActions(store, "a1", fakeRunner({ messageFlagsRemove }), { batchSize: 50, retryDelayMs: 25, sleep });

    const res = await actions.archive([loc(1), loc(2), loc(3)]);
    expect(res.ok).toBe(true);
    expect(attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(25);
  });

  it("isolates failures per chunk so earlier chunks remain succeeded", async () => {
    const messageDelete = vi.fn(async (uids: string) => {
      if (uids === "3:4") throw new Error("server refused");
      return true;
    });
    const actions = new ServerActions(store, "a1", fakeRunner({ messageDelete }), { batchSize: 2, retryDelayMs: 0 });
    const locs = [1, 2, 3, 4, 5].map((uid) => loc(uid, { folderId: 9, folderPath: "[Gmail]/Trash", folderRole: "trash" }));

    const res = await actions.deleteForever(locs);
    expect(res.ok).toBe(false);
    expect(res.failedMessageIds).toEqual([3, 4]);
    expect(messageDelete).toHaveBeenCalledWith("1:2", { uid: true });
    expect(messageDelete).toHaveBeenCalledWith("5", { uid: true });
  });

  it("chunks Gmail non-Trash deleteForever and compresses moved UIDs", async () => {
    const movedSets: string[] = [];
    const deletedSets: string[] = [];
    const messageMove = vi.fn(async (uids: string) => {
      movedSets.push(uids);
      const map = new Map<number, number>();
      if (uids === "1:2") { map.set(1, 501); map.set(2, 502); }
      if (uids === "3") { map.set(3, 503); }
      return { path: "[Gmail]/All Mail", destination: "[Gmail]/Trash", uidMap: map };
    });
    const messageDelete = vi.fn(async (uids: string) => {
      deletedSets.push(uids);
      return true;
    });
    const actions = new ServerActions(store, "a1", fakeRunner({ messageMove, messageDelete }), { batchSize: 2, retryDelayMs: 0 });

    const res = await actions.deleteForever([loc(1), loc(2), loc(3)]);
    expect(res.ok).toBe(true);
    expect(movedSets).toEqual(["1:2", "3"]);
    expect(deletedSets).toEqual(["501:502", "503"]);
  });
});
