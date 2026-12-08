import { tx } from "../db/open";
import {
  cleanMessageId, groupSubjectKey, hasParentLink, isAutomatedHeaders, isGenericSubject, joinSubject, linkedIds, participantSet, sharesParticipant, SUBJECT_JOIN_WINDOW_MS, threadKeyFor,
} from "../threading";
import type { AccountId, Address, ThreadId } from "../types";
import { addresses } from "./mappers";
import { recomputeThreads } from "./rollup";
import { chunks, parseJson, Sql } from "./sql";
import type { IngestMessage } from "./types";

export type ResolvedThread = { threadId: ThreadId; mergedThreadIds: ThreadId[] };

/** Per-batch in-memory index mapping `sender\0normalizedSubject` -> live non-junk thread IDs, avoiding O(N^2) table scans during batch ingest. */
export type SenderSubjectIndex = {
  byKey: Map<string, Set<ThreadId>>;
  byThread: Map<ThreadId, Set<string>>;
};

export function createSenderSubjectIndex(q: Sql, accountId: AccountId): SenderSubjectIndex {
  const byKey = new Map<string, Set<ThreadId>>();
  const byThread = new Map<ThreadId, Set<string>>();
  const rows = q.all<{ thread_id: number; subject: string; from_json: string }>(
    `SELECT m.thread_id, m.subject, m.from_json FROM messages m
     WHERE m.account_id = ? AND m.draft = 0
       AND EXISTS (
         SELECT 1 FROM message_folders mf JOIN folders f ON f.id = mf.folder_id
         WHERE mf.message_id = m.id AND (f.role IS NULL OR f.role NOT IN ('spam', 'trash'))
       )`,
    accountId,
  );
  for (const r of rows) {
    const sender = primarySender(addresses(r.from_json));
    const core = groupSubjectKey(r.subject);
    if (!sender || !core) continue;
    indexAdd({ byKey, byThread }, `${sender}\0${core}`, r.thread_id);
  }
  return { byKey, byThread };
}

function indexAdd(index: SenderSubjectIndex, key: string, threadId: ThreadId): void {
  let threads = index.byKey.get(key);
  if (!threads) {
    threads = new Set();
    index.byKey.set(key, threads);
  }
  threads.add(threadId);
  let keys = index.byThread.get(threadId);
  if (!keys) {
    keys = new Set();
    index.byThread.set(threadId, keys);
  }
  keys.add(key);
}

function indexMerge(index: SenderSubjectIndex, primary: ThreadId, others: readonly ThreadId[]): void {
  for (const oldId of others) {
    const keys = index.byThread.get(oldId);
    if (!keys) continue;
    for (const k of keys) {
      const threads = index.byKey.get(k);
      if (threads) {
        threads.delete(oldId);
        threads.add(primary);
      }
      indexAdd(index, k, primary);
    }
    index.byThread.delete(oldId);
  }
}

const escapeLike = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
const primarySender = (list: readonly Address[]): string => (list[0]?.address ?? "").trim().toLowerCase();

function getOrCreate(q: Sql, accountId: AccountId, key: string, subject: string, date: number): ThreadId {
  const found = q.get<{ id: number }>("SELECT id FROM threads WHERE account_id = ? AND thread_key = ?", accountId, key);
  if (found) return found.id;
  return q.run("INSERT INTO threads (account_id, thread_key, subject, last_date) VALUES (?,?,?,?)", accountId, key, subject, date).lastInsertRowid;
}

function findLinkedThreads(q: Sql, accountId: AccountId, key: string | null, ownId: string | null, linked: string[], gmThrid: string | null): Set<ThreadId> {
  const found = new Set<ThreadId>();
  const keys = [...(key ? [key] : []), ...[...linked, ...(ownId ? [ownId] : [])].map((id) => `mid:${id}`)];
  for (const part of chunks([...new Set(keys)], 200)) {
    for (const r of q.all<{ id: number }>(`SELECT id FROM threads WHERE account_id = ? AND thread_key IN (${Sql.marks(part.length)})`, accountId, ...part)) found.add(r.id);
  }
  if (gmThrid) {
    for (const r of q.all<{ thread_id: number }>("SELECT DISTINCT thread_id FROM messages WHERE account_id = ? AND gm_thrid = ?", accountId, gmThrid)) found.add(r.thread_id);
  }
  for (const part of chunks(linked, 200)) {
    for (const r of q.all<{ thread_id: number }>(`SELECT DISTINCT thread_id FROM messages WHERE account_id = ? AND message_id IN (${Sql.marks(part.length)})`, accountId, ...part)) found.add(r.thread_id);
  }
  if (ownId) {
    for (const r of q.all<{ thread_id: number }>("SELECT DISTINCT thread_id FROM messages WHERE account_id = ? AND in_reply_to = ?", accountId, ownId)) found.add(r.thread_id);
  }
  return found;
}

function isNonJunkMessage(q: Sql, messageId: number): boolean {
  return q.get<{ ok: number }>(
    `SELECT 1 AS ok FROM message_folders mf
     JOIN folders f ON f.id = mf.folder_id
     WHERE mf.message_id = ? AND (f.role IS NULL OR f.role NOT IN ('spam', 'trash'))
     LIMIT 1`,
    messageId,
  ) !== undefined;
}

function findBySubject(q: Sql, accountId: AccountId, folderId: number, msg: IngestMessage, own: ReadonlySet<string>): ThreadId | null {
  if (isGenericSubject(msg.subject) || isAutomatedHeaders(msg.headers) || isExcludedFromSubjectGroup(q, folderId, msg.gmLabels)) return null;
  const core = joinSubject(msg.subject);
  if (!core) return null;
  const others = (...lists: Address[][]) => new Set([...participantSet(...lists)].filter((a) => !own.has(a)));
  const mine = others(msg.from, msg.to, msg.cc);
  const rows = q.all<{ id: number; thread_id: number; subject: string; from_json: string; to_json: string; cc_json: string; headers_json: string | null }>(
    `SELECT id, thread_id, subject, from_json, to_json, cc_json, headers_json FROM messages
     WHERE account_id = ? AND draft = 0 AND date BETWEEN ? AND ? AND subject LIKE ? ESCAPE '\\' ORDER BY date DESC LIMIT 200`,
    accountId, msg.date - SUBJECT_JOIN_WINDOW_MS, msg.date + SUBJECT_JOIN_WINDOW_MS, `%${escapeLike(core)}%`,
  );
  for (const r of rows) {
    if (joinSubject(r.subject) !== core) continue;
    if (isAutomatedHeaders(parseJson<Record<string, string>>(r.headers_json, {}))) continue;
    if (!sharesParticipant(mine, others(addresses(r.from_json), addresses(r.to_json), addresses(r.cc_json)))) continue;
    if (isNonJunkMessage(q, r.id)) return r.thread_id;
  }
  return null;
}

function isExcludedFromSubjectGroup(q: Sql, folderId: number, gmLabels?: readonly string[]): boolean {
  const folder = q.get<{ role: string | null }>("SELECT role FROM folders WHERE id = ?", folderId);
  if (folder?.role === "spam" || folder?.role === "trash") return true;
  if (gmLabels?.some((l) => /^\\?(spam|junk|trash)$/i.test(l.trim()))) return true;
  return false;
}

/** Foxmail-style subject aggregation: same primary sender + same normalized non-empty subject in the same account (excluding Spam/Trash). */
function findBySenderSubject(q: Sql, accountId: AccountId, folderId: number, msg: IngestMessage, index?: SenderSubjectIndex): ThreadId[] {
  if (msg.flags.draft || isExcludedFromSubjectGroup(q, folderId, msg.gmLabels)) return [];
  const sender = primarySender(msg.from);
  const core = groupSubjectKey(msg.subject);
  if (!sender || !core) return [];
  if (index) {
    const hit = index.byKey.get(`${sender}\0${core}`);
    return hit ? [...hit] : [];
  }
  const rows = q.all<{ id: number; thread_id: number; subject: string; from_json: string }>(
    `SELECT id, thread_id, subject, from_json FROM messages
     WHERE account_id = ? AND draft = 0 AND subject LIKE ? ESCAPE '\\' AND from_json LIKE ? ESCAPE '\\'`,
    accountId, `%${escapeLike(core)}%`, `%${escapeLike(sender)}%`,
  );
  const matches = new Set<ThreadId>();
  for (const r of rows) {
    if (matches.has(r.thread_id)) continue;
    if (primarySender(addresses(r.from_json)) !== sender) continue;
    if (groupSubjectKey(r.subject) !== core) continue;
    if (isNonJunkMessage(q, r.id)) matches.add(r.thread_id);
  }
  return [...matches];
}

/** Moves everything from `others` into `primary`, carrying mute and snooze state, then deletes the empty threads. */
export function mergeThreads(q: Sql, primary: ThreadId, others: ThreadId[]): void {
  if (others.length === 0) return;
  const marks = Sql.marks(others.length);
  const state = q.all<{ muted: number; snoozed_until: number | null; resurfaced_at: number | null }>(
    `SELECT muted, snoozed_until, resurfaced_at FROM threads WHERE id IN (${marks})`, ...others,
  );
  for (const table of ["messages", "drafts", "reminders", "tracked_messages"]) {
    q.run(`UPDATE ${table} SET thread_id = ? WHERE thread_id IN (${marks})`, primary, ...others);
  }
  const max = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
  const cur = q.get<{ muted: number; snoozed_until: number | null; resurfaced_at: number | null }>("SELECT muted, snoozed_until, resurfaced_at FROM threads WHERE id = ?", primary)!;
  const muted = cur.muted === 1 || state.some((s) => s.muted === 1);
  const snoozed = state.reduce<number | null>((acc, s) => max(acc, s.snoozed_until), cur.snoozed_until);
  const resurfaced = state.reduce<number | null>((acc, s) => max(acc, s.resurfaced_at), cur.resurfaced_at);
  q.run("UPDATE threads SET muted = ?, snoozed_until = ?, resurfaced_at = ? WHERE id = ?", muted, snoozed, resurfaced, primary);
  q.run(`DELETE FROM threads WHERE id IN (${marks})`, ...others);
}

/** Resolves a message's thread via Gmail thread id, RFC References/In-Reply-To, and optional sender+subject grouping. */
export function resolveThread(
  q: Sql,
  accountId: AccountId,
  folderId: number,
  msg: IngestMessage,
  own: ReadonlySet<string>,
  groupBySubject = false,
  subjectIndex?: SenderSubjectIndex,
): ResolvedThread {
  const input = {
    gmThrid: msg.gmThrid ?? null,
    messageId: cleanMessageId(msg.messageId),
    inReplyTo: cleanMessageId(msg.inReplyTo),
    references: msg.references,
  };
  const key = threadKeyFor(input);
  const recordInIndex = (threadId: ThreadId, merged: readonly ThreadId[] = []): void => {
    if (!subjectIndex) return;
    if (merged.length > 0) indexMerge(subjectIndex, threadId, merged);
    if (msg.flags.draft || isExcludedFromSubjectGroup(q, folderId, msg.gmLabels)) return;
    const sender = primarySender(msg.from);
    const core = groupSubjectKey(msg.subject);
    if (sender && core) indexAdd(subjectIndex, `${sender}\0${core}`, threadId);
  };
  if (!groupBySubject && input.gmThrid && key) {
    return { threadId: getOrCreate(q, accountId, key, msg.subject, msg.date), mergedThreadIds: [] };
  }

  let found: Set<ThreadId>;
  if (input.gmThrid && key) {
    // Gmail already groups replies by X-GM-THRID; avoid merging unrelated threads on duplicate Message-IDs (e.g. Spam).
    found = new Set<ThreadId>();
    const keyedRow = q.get<{ id: number }>("SELECT id FROM threads WHERE account_id = ? AND thread_key = ?", accountId, key);
    if (keyedRow) found.add(keyedRow.id);
    for (const r of q.all<{ thread_id: number }>("SELECT DISTINCT thread_id FROM messages WHERE account_id = ? AND gm_thrid = ?", accountId, input.gmThrid)) {
      found.add(r.thread_id);
    }
  } else {
    found = findLinkedThreads(q, accountId, key, input.messageId, linkedIds(input), null);
  }
  if (groupBySubject) {
    for (const id of findBySenderSubject(q, accountId, folderId, msg, subjectIndex)) found.add(id);
  }
  if (found.size === 0 && !hasParentLink(input) && !input.gmThrid) {
    const bySubject = findBySubject(q, accountId, folderId, msg, own);
    if (bySubject !== null) found.add(bySubject);
  }
  if (found.size === 0) {
    const threadId = getOrCreate(q, accountId, key ?? `local:${folderId}:${msg.uid}`, msg.subject, msg.date);
    recordInIndex(threadId);
    return { threadId, mergedThreadIds: [] };
  }
  const ids = [...found].sort((a, b) => a - b);
  const keyed = key ? q.get<{ id: number }>("SELECT id FROM threads WHERE account_id = ? AND thread_key = ?", accountId, key) : undefined;
  const primary = keyed && found.has(keyed.id) ? keyed.id : ids[0]!;
  const others = ids.filter((id) => id !== primary);
  mergeThreads(q, primary, others);
  recordInIndex(primary, others);
  return { threadId: primary, mergedThreadIds: others };
}

type RethreadMsg = {
  id: number; thread_id: number; folder_id: number; uid: number; gm_thrid: string | null;
  message_id: string | null; in_reply_to: string | null; refs: string; subject: string;
  from_json: string; to_json: string; cc_json: string; date: number; draft: number; headers_json: string;
};

type ThreadMeta = { id: number; muted: number; snoozed_until: number | null; resurfaced_at: number | null };

/**
 * Rebuilds thread grouping across all accounts to match `groupBySubject` (merging when turned on, splitting back
 * to RFC/Gmail reply threads when turned off). Preserves thread state and auxiliary links. Returns accounts touched.
 */
export function rethreadAll(q: Sql, own: ReadonlySet<string>, groupBySubject: boolean): Map<AccountId, ThreadId[]> {
  return tx(q.db, () => {
    const result = new Map<AccountId, ThreadId[]>();
    const accounts = q.all<{ id: string; provider: string }>("SELECT id, provider FROM accounts");
    const maxOpt = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
    const othersOf = (...lists: Address[][]) => new Set([...participantSet(...lists)].filter((a) => !own.has(a)));

    for (const account of accounts) {
      const msgs = q.all<RethreadMsg & { non_junk: number }>(
        `SELECT m.id, m.thread_id, m.folder_id, m.uid, m.gm_thrid, m.message_id, m.in_reply_to, m.refs, m.subject,
                m.from_json, m.to_json, m.cc_json, m.date, m.draft, m.headers_json,
                EXISTS (
                  SELECT 1 FROM message_folders mf JOIN folders f ON f.id = mf.folder_id
                  WHERE mf.message_id = m.id AND (f.role IS NULL OR f.role NOT IN ('spam', 'trash'))
                ) AS non_junk
         FROM messages m WHERE m.account_id = ? ORDER BY m.date ASC, m.id ASC`,
        account.id,
      );
      if (msgs.length === 0) continue;

      const parent = Int32Array.from({ length: msgs.length }, (_, i) => i);
      const find = (x: number): number => {
        let r = x;
        while (parent[r]! !== r) r = parent[r]!;
        while (parent[x]! !== r) {
          const p = parent[x]!;
          parent[x] = r;
          x = p;
        }
        return r;
      };
      const union = (a: number, b: number): void => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
      };

      const byGm = new Map<string, number>();
      const byMid = new Map<string, number>();
      const byMissingMid = new Map<string, number>();
      const bySenderSubj = new Map<string, number>();
      const subjectBuckets = new Map<string, { idx: number; date: number; people: Set<string> }[]>();

      const parsedRefs: string[][] = [];
      const cleanedMids: (string | null)[] = [];
      const cleanedReplies: (string | null)[] = [];

      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i]!;
        const mid = cleanMessageId(m.message_id);
        const reply = cleanMessageId(m.in_reply_to);
        const refs = parseJson<string[]>(m.refs, []).map(cleanMessageId).filter((v): v is string => v !== null);
        cleanedMids.push(mid);
        cleanedReplies.push(reply);
        parsedRefs.push(refs);
        if (!m.gm_thrid && mid && !byMid.has(mid)) byMid.set(mid, i);
        if (m.gm_thrid) {
          const prev = byGm.get(m.gm_thrid);
          if (prev !== undefined) union(prev, i);
          else byGm.set(m.gm_thrid, i);
        }
      }

      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i]!;
        const input = { gmThrid: m.gm_thrid, messageId: cleanedMids[i]!, inReplyTo: cleanedReplies[i]!, references: parsedRefs[i]! };
        if (!m.gm_thrid) {
          for (const id of linkedIds(input)) {
            const target = byMid.get(id);
            if (target !== undefined) union(target, i);
            else {
              const prev = byMissingMid.get(id);
              if (prev !== undefined) union(prev, i);
              else byMissingMid.set(id, i);
            }
          }
        }
        const from = addresses(m.from_json);
        if (groupBySubject && m.draft === 0 && m.non_junk === 1) {
          const sender = primarySender(from);
          const core = groupSubjectKey(m.subject);
          if (sender && core) {
            const k = `${sender}\0${core}`;
            const prev = bySenderSubj.get(k);
            if (prev !== undefined) union(prev, i);
            else bySenderSubj.set(k, i);
          }
        }
        if (!m.gm_thrid && m.draft === 0 && m.non_junk === 1 && !hasParentLink(input) && !isGenericSubject(m.subject)) {
          const headers = parseJson<Record<string, string>>(m.headers_json, {});
          if (!isAutomatedHeaders(headers)) {
            const core = joinSubject(m.subject);
            if (core) {
              const people = othersOf(from, addresses(m.to_json), addresses(m.cc_json));
              const bucket = subjectBuckets.get(core) ?? [];
              for (let j = bucket.length - 1; j >= 0; j--) {
                const prev = bucket[j]!;
                if (m.date - prev.date > SUBJECT_JOIN_WINDOW_MS) break;
                if (sharesParticipant(people, prev.people)) {
                  union(prev.idx, i);
                  break;
                }
              }
              bucket.push({ idx: i, date: m.date, people });
              subjectBuckets.set(core, bucket);
            }
          }
        }
      }

      const clusterMap = new Map<number, RethreadMsg[]>();
      for (let i = 0; i < msgs.length; i++) {
        const r = find(i);
        const list = clusterMap.get(r);
        if (list) list.push(msgs[i]!);
        else clusterMap.set(r, [msgs[i]!]);
      }
      const clusters = [...clusterMap.values()];

      // Short-circuit when grouping already matches stored threads 1:1.
      const seenExisting = new Set<number>();
      let changed = false;
      for (const c of clusters) {
        const firstTid = c[0]!.thread_id;
        if (seenExisting.has(firstTid) || c.some((m) => m.thread_id !== firstTid)) {
          changed = true;
          break;
        }
        seenExisting.add(firstTid);
      }
      if (!changed) continue;

      const oldMeta = new Map(
        q.all<ThreadMeta>("SELECT id, muted, snoozed_until, resurfaced_at FROM threads WHERE account_id = ?", account.id).map((t) => [t.id, t]),
      );
      const drafts = q.all<{ id: number; thread_id: number }>("SELECT id, thread_id FROM drafts WHERE account_id = ? AND thread_id IS NOT NULL", account.id);
      const reminders = q.all<{ id: number; thread_id: number; message_id: string }>("SELECT id, thread_id, message_id FROM reminders WHERE account_id = ?", account.id);
      const tracked = q.all<{ id: number; thread_id: number; message_id: string }>("SELECT id, thread_id, message_id FROM tracked_messages WHERE account_id = ? AND thread_id IS NOT NULL", account.id);

      const claimed = new Set<ThreadId>();
      const oldToNew = new Map<ThreadId, ThreadId>();
      const midToNew = new Map<string, ThreadId>();
      const surviving: { id: ThreadId; msgs: RethreadMsg[] }[] = [];
      const touched = new Set<ThreadId>();

      for (const c of clusters) {
        const oldTids = [...new Set(c.map((m) => m.thread_id))].sort((a, b) => a - b);
        let targetId = oldTids.find((id) => !claimed.has(id));
        if (targetId !== undefined) {
          claimed.add(targetId);
        } else {
          const first = c[0]!;
          targetId = q.run(
            "INSERT INTO threads (account_id, thread_key, subject, last_date) VALUES (?,?,?,?)",
            account.id, `tmp:new:${first.id}`, first.subject, first.date,
          ).lastInsertRowid;
        }
        const metas = oldTids.map((id) => oldMeta.get(id)).filter((v): v is ThreadMeta => v !== undefined);
        const muted = metas.some((s) => s.muted === 1) ? 1 : 0;
        const snoozed = metas.reduce<number | null>((acc, s) => maxOpt(acc, s.snoozed_until), null);
        const resurfaced = metas.reduce<number | null>((acc, s) => maxOpt(acc, s.resurfaced_at), null);
        q.run("UPDATE threads SET muted = ?, snoozed_until = ?, resurfaced_at = ? WHERE id = ?", muted, snoozed, resurfaced, targetId);

        for (const oldTid of oldTids) if (!oldToNew.has(oldTid)) oldToNew.set(oldTid, targetId);
        for (const m of c) {
          const mid = cleanMessageId(m.message_id);
          if (mid && !midToNew.has(mid)) midToNew.set(mid, targetId);
          if (m.thread_id !== targetId) q.run("UPDATE messages SET thread_id = ? WHERE id = ?", targetId, m.id);
        }
        surviving.push({ id: targetId, msgs: c });
        touched.add(targetId);
      }

      for (const d of drafts) {
        const next = oldToNew.get(d.thread_id);
        if (next && next !== d.thread_id) q.run("UPDATE drafts SET thread_id = ? WHERE id = ?", next, d.id);
      }
      for (const r of reminders) {
        const next = midToNew.get(cleanMessageId(r.message_id) ?? "") ?? oldToNew.get(r.thread_id);
        if (next && next !== r.thread_id) q.run("UPDATE reminders SET thread_id = ? WHERE id = ?", next, r.id);
      }
      for (const t of tracked) {
        const next = midToNew.get(cleanMessageId(t.message_id) ?? "") ?? oldToNew.get(t.thread_id);
        if (next && next !== t.thread_id) q.run("UPDATE tracked_messages SET thread_id = ? WHERE id = ?", next, t.id);
      }

      q.run("DELETE FROM threads WHERE account_id = ? AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads.id)", account.id);

      // Two-pass key normalization avoids UNIQUE(account_id, thread_key) collisions when threads split or merge.
      q.run("UPDATE threads SET thread_key = 'tmp:' || id WHERE account_id = ?", account.id);
      const usedKeys = new Set<string>();
      for (const s of surviving) {
        const first = s.msgs[0]!;
        const base = threadKeyFor({
          gmThrid: first.gm_thrid,
          messageId: cleanMessageId(first.message_id),
          inReplyTo: cleanMessageId(first.in_reply_to),
          references: parseJson<string[]>(first.refs, []).map(cleanMessageId).filter((v): v is string => v !== null),
        }) ?? `local:${first.folder_id}:${first.uid}`;
        const finalKey = usedKeys.has(base) ? `${base}#${s.id}` : base;
        usedKeys.add(finalKey);
        q.run("UPDATE threads SET thread_key = ? WHERE id = ?", finalKey, s.id);
      }

      recomputeThreads(q, touched);
      result.set(account.id, [...touched]);
    }
    return result;
  });
}
