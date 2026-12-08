import { useEffect, useRef } from "react";
import type { ThreadDetail, ThreadId } from "@flint/core";
import { flint } from "../../lib/api";
import { useFlintQuery } from "../../lib/hooks";

const MAX_CACHED = 40;
const MAX_AGE_MS = 60_000;
const cache = new Map<ThreadId, { thread: ThreadDetail; at: number }>();
const inflight = new Map<ThreadId, Promise<ThreadDetail>>();
/** Bumped whenever mail changes for a thread, so a request started before the change cannot cache its older result. */
const generation = new Map<ThreadId, number>();
let allGeneration = 0;
let watching = false;

const generationOf = (id: ThreadId): number => allGeneration + (generation.get(id) ?? 0);

/** Drops cached copies when mail changes, so a prefetched thread never shows an outdated state for long. */
function watch(): void {
  if (watching) return;
  watching = true;
  flint.subscribe((e) => {
    if (e.type !== "mail_changed") return;
    if (e.threadIds.length === 0) {
      cache.clear();
      inflight.clear();
      allGeneration += 1;
    } else {
      for (const id of e.threadIds) {
        cache.delete(id);
        inflight.delete(id);
        generation.set(id, (generation.get(id) ?? 0) + 1);
      }
    }
  });
}

function remember(thread: ThreadDetail): void {
  cache.delete(thread.id);
  cache.set(thread.id, { thread, at: Date.now() });
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as ThreadId);
}

/** The thread as last loaded, if recent. Lets the reader paint a thread the instant it is selected. */
export function peekThread(id: ThreadId): ThreadDetail | undefined {
  const hit = cache.get(id);
  return hit && Date.now() - hit.at < MAX_AGE_MS ? hit.thread : undefined;
}

/** Loads a thread; concurrent callers (a hover prefetch, then the click) share one request. */
export function loadThread(id: ThreadId): Promise<ThreadDetail> {
  watch();
  const pending = inflight.get(id);
  if (pending) return pending;
  const started = generationOf(id);
  const p: Promise<ThreadDetail> = flint.getThread(id).then(
    (t) => {
      // Only the request that is still current clears the entry and may cache; an invalidated one is left alone.
      if (inflight.get(id) === p) inflight.delete(id);
      if (generationOf(id) === started) remember(t);
      return t;
    },
    (err: unknown) => {
      if (inflight.get(id) === p) inflight.delete(id);
      throw err;
    },
  );
  inflight.set(id, p);
  return p;
}

/** Warms the cache for a thread the reader is likely to open next. Errors are ignored. */
export function prefetchThread(id: ThreadId): void {
  if (peekThread(id) || inflight.has(id)) return;
  void loadThread(id).catch(() => undefined);
}

const equalPairs = new WeakMap<ThreadDetail, WeakSet<ThreadDetail>>();

function sameAddresses(a: ThreadDetail["messages"][number]["from"], b: ThreadDetail["messages"][number]["from"]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.address !== b[i]!.address || a[i]!.name !== b[i]!.name) return false;
  }
  return true;
}

function sameMessage(a: ThreadDetail["messages"][number], b: ThreadDetail["messages"][number]): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.date !== b.date ||
    a.seen !== b.seen ||
    a.pinned !== b.pinned ||
    a.isFromMe !== b.isFromMe ||
    a.subject !== b.subject ||
    a.snippet !== b.snippet ||
    a.bodyLoaded !== b.bodyLoaded ||
    a.remoteImages !== b.remoteImages ||
    a.safeImages !== b.safeImages ||
    a.hasTrackers !== b.hasTrackers ||
    a.html !== b.html ||
    a.text !== b.text ||
    a.attachments.length !== b.attachments.length ||
    !sameAddresses(a.from, b.from) ||
    !sameAddresses(a.to, b.to) ||
    !sameAddresses(a.cc, b.cc) ||
    !sameAddresses(a.bcc, b.bcc) ||
    !sameAddresses(a.replyTo, b.replyTo)
  ) return false;
  for (let i = 0; i < a.attachments.length; i += 1) {
    const x = a.attachments[i]!, y = b.attachments[i]!;
    if (x.id !== y.id || x.filename !== y.filename || x.size !== y.size || x.contentType !== y.contentType || x.inline !== y.inline) return false;
  }
  if (
    a.unsubscribe?.url !== b.unsubscribe?.url ||
    a.unsubscribe?.mailto !== b.unsubscribe?.mailto ||
    a.unsubscribe?.oneClick !== b.unsubscribe?.oneClick ||
    a.verificationCode?.code !== b.verificationCode?.code ||
    a.verificationCode?.expiresAt !== b.verificationCode?.expiresAt ||
    a.invite?.state !== b.invite?.state ||
    a.invite?.yourResponse !== b.invite?.yourResponse ||
    a.invite?.yourNote !== b.invite?.yourNote ||
    a.invite?.start !== b.invite?.start ||
    a.invite?.end !== b.invite?.end ||
    a.receipt?.trackedId !== b.receipt?.trackedId ||
    a.receipt?.events.length !== b.receipt?.events.length ||
    a.receipt?.recipients.length !== b.receipt?.recipients.length
  ) return false;
  if (a.receipt && b.receipt) {
    for (let i = 0; i < a.receipt.recipients.length; i += 1) {
      const x = a.receipt.recipients[i]!, y = b.receipt.recipients[i]!;
      if (x.email !== y.email || x.status !== y.status || x.openCount !== y.openCount) return false;
    }
  }
  return true;
}

/** Fast structural equality, remembered per pair so re-renders never JSON.stringify multi-MB HTML bodies. */
function sameThread(a: ThreadDetail, b: ThreadDetail): boolean {
  if (a === b) return true;
  if (equalPairs.get(a)?.has(b)) return true;
  if (
    a.id !== b.id ||
    a.accountId !== b.accountId ||
    a.subject !== b.subject ||
    a.category !== b.category ||
    a.pinned !== b.pinned ||
    a.muted !== b.muted ||
    a.snoozedUntil !== b.snoozedUntil ||
    a.draftIds.length !== b.draftIds.length ||
    a.messages.length !== b.messages.length
  ) return false;
  for (let i = 0; i < a.draftIds.length; i += 1) {
    if (a.draftIds[i] !== b.draftIds[i]) return false;
  }
  const ao = a.outgoing ?? [], bo = b.outgoing ?? [];
  if (ao.length !== bo.length) return false;
  for (let i = 0; i < ao.length; i += 1) {
    if (ao[i]!.scheduledId !== bo[i]!.scheduledId || ao[i]!.status !== bo[i]!.status || ao[i]!.sendAt !== bo[i]!.sendAt) return false;
  }
  for (let i = 0; i < a.messages.length; i += 1) {
    if (!sameMessage(a.messages[i]!, b.messages[i]!)) return false;
  }
  const set = equalPairs.get(a) ?? new WeakSet<ThreadDetail>();
  set.add(b);
  equalPairs.set(a, set);
  return true;
}

/**
 * The open thread. `thread` is undefined until the requested id has loaded (or a prefetched copy exists), so a
 * previous thread never shows under a new header. A prefetched copy paints at once and the fresh load replaces it
 * only when it differs, keeping the same object so nothing re-renders.
 */
export function useThread(id: ThreadId | null): { thread: ThreadDetail | undefined; error: Error | undefined; refetch: () => void } {
  const q = useFlintQuery((api) => (api === flint ? loadThread(id as ThreadId) : api.getThread(id as ThreadId)), [id], { enabled: id !== null, threadId: id ?? undefined });
  const fresh = q.data && q.data.id === id ? q.data : undefined;
  const held = useRef<ThreadDetail | undefined>(undefined);
  const next = fresh ?? (id !== null ? peekThread(id) : undefined);
  if (next === undefined || held.current?.id !== next.id || (held.current !== next && !sameThread(held.current, next))) held.current = next;
  useEffect(() => {
    if (fresh) remember(fresh);
  }, [fresh]);
  return { thread: held.current && held.current.id === id ? held.current : undefined, error: id === null ? undefined : q.error, refetch: q.refetch };
}
