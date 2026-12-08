import { logger } from "../log";
import type { Store } from "../store";
import type { AccountId, MessageRowId } from "../types";
import type { SyncManager } from "./syncManager";

const log = logger("service.bodies");
/** How long one body fetch may hold up the others waiting behind it; the fetch itself carries on and lands in the store. */
export const BODY_FETCH_TIMEOUT_MS = 15_000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms); timer.unref(); });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Downloads the bodies of messages that only have headers locally. Runs sequentially per account (each account
 * shares one IMAP connection, so concurrent fetches would contend on the mailbox lock and time out behind each other)
 * and in parallel across accounts. Failures are logged and skipped so callers still show what they have.
 */
export async function ensureBodies(store: Store, syncs: SyncManager, messageIds: MessageRowId[], timeoutMs = BODY_FETCH_TIMEOUT_MS): Promise<void> {
  const byAccount = new Map<AccountId, MessageRowId[]>();
  for (const id of messageIds) {
    const m = store.getMessage(id);
    if (!m || m.bodyLoaded) continue;
    const list = byAccount.get(m.accountId);
    if (list) list.push(m.id);
    else byAccount.set(m.accountId, [m.id]);
  }
  await Promise.all(
    [...byAccount.entries()].map(async ([accountId, ids]) => {
      const sync = syncs.get(accountId);
      for (const id of ids) {
        try {
          const fetching = sync.fetchBody(id);
          fetching.catch(() => undefined);
          await withTimeout(fetching, timeoutMs);
        } catch (error) {
          const reason = (error as Error).message;
          log.warn("could not load a message body", { messageId: id, reason });
          // A timeout usually means a stalled half-open socket is holding the mailbox lock;
          // tear it down so subsequent messages in the batch reconnect cleanly instead of timing out too.
          if (/timed out after/i.test(reason)) sync.resetConnection?.();
        }
      }
    }),
  );
}
