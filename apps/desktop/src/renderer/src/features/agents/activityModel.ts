import type { AgentActivity } from "@flint/core";
import { METHOD_TIERS } from "@flint/core/api";

export const NEEDS_APPROVAL_LABEL = "需要你批准";

const STATUS_LABELS: Record<AgentActivity["status"], string> = {
  ok: "已完成",
  error: "失败",
  awaiting_approval: "等待批准",
  approved: "已批准",
  denied: "已拒绝",
};

export function statusLabel(status: AgentActivity["status"]): string {
  return STATUS_LABELS[status];
}

/** The queued send behind an approval request. The service stores its id in detail.scheduledId. */
export function scheduledIdOf(item: AgentActivity): number | null {
  const id = item.detail.scheduledId;
  return typeof id === "number" && Number.isFinite(id) ? id : null;
}

/** Recent calls plus pending approvals that fell outside the recent page, without duplicates. */
export function withPending(recent: AgentActivity[], pending: AgentActivity[]): AgentActivity[] {
  const seen = new Set(recent.map((i) => i.id));
  return [...recent, ...pending.filter((i) => !seen.has(i.id))];
}

export type ActivityGroup ={ label: string; attention: boolean; items: AgentActivity[] };

/** Pending approvals first, then newest-first by day. */
export function groupActivity(items: AgentActivity[], now: number, dayLabel: (at: number, now: number) => string): ActivityGroup[] {
  const sorted = [...items].sort((a, b) => b.at - a.at);
  const pending = sorted.filter((i) => i.status === "awaiting_approval");
  const rest = sorted.filter((i) => i.status !== "awaiting_approval");
  const groups: ActivityGroup[] = pending.length ? [{ label: NEEDS_APPROVAL_LABEL, attention: true, items: pending }] : [];
  for (const item of rest) {
    const label = dayLabel(item.at, now);
    const last = groups[groups.length - 1];
    if (last && !last.attention && last.label === label) last.items.push(item);
    else groups.push({ label, attention: false, items: [item] });
  }
  return groups;
}

/** A call shown on its own, or a burst of successful reads by one agent shown as one line. */
export type ActivityEntry =
  | { kind: "call"; item: AgentActivity }
  | { kind: "reads"; agent: string; items: AgentActivity[] };

/** Reads further apart than this start a new burst. */
const READ_BURST_GAP_MS = 10 * 60_000;
const MAX_READ_PARTS = 3;

function isQuietRead(item: AgentActivity): boolean {
  return item.status === "ok" && (METHOD_TIERS as Record<string, string>)[item.method] === "read";
}

/** Folds consecutive reads by the same agent (newest first, a few minutes apart) into one entry. */
export function foldReads(items: AgentActivity[]): ActivityEntry[] {
  const runs = items.reduce<AgentActivity[][]>((acc, item) => {
    const run = acc[acc.length - 1];
    const prev = run?.[run.length - 1];
    const joins = prev && isQuietRead(prev) && isQuietRead(item) && prev.agent === item.agent && Math.abs(prev.at - item.at) <= READ_BURST_GAP_MS;
    return joins ? [...acc.slice(0, -1), [...run, item]] : [...acc, [item]];
  }, []);
  return runs.map((run) => (run.length > 1 ? { kind: "reads", agent: run[0]!.agent, items: run } : { kind: "call", item: run[0]! }));
}

const LISTED_TARGET_LABELS: Record<string, string> = {
  inbox: "收件箱",
  contacts: "联系人",
  drafts: "草稿",
  spam: "垃圾邮件",
  trash: "已删除",
  sent: "已发送",
  pinned: "星标邮件",
  starred: "星标邮件",
  archive: "归档",
  snoozed: "稍后处理",
  accounts: "账户",
  folders: "文件夹",
  "queued mail": "待发送邮件",
  "blocked senders": "已屏蔽发件人",
  rules: "规则",
  signatures: "签名",
  templates: "模板",
  "read receipts": "已读回执",
  "agent activity": "智能体活动",
  "calendar invitations": "日历邀请",
};

function translateListedTarget(raw: string): string {
  return LISTED_TARGET_LABELS[raw.toLowerCase()] ?? raw;
}

function joinAnd(words: string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join("、")}和${words[words.length - 1]}`;
}

/** One line for a burst of reads: "查看了草稿、垃圾邮件和收件箱，Read thread "Lunch"，另有 2 项". */
export function describeReads(items: AgentActivity[]): string {
  const distinct = [...new Set(items.map((i) => i.summary))];
  const listed = distinct.filter((s) => s.startsWith("Listed ")).map((s) => translateListedTarget(s.slice("Listed ".length)));
  const listedAt = distinct.findIndex((s) => s.startsWith("Listed "));
  const others = distinct.filter((s) => !s.startsWith("Listed "));
  const joined = joinAnd(listed);
  const listedText = /^[\x00-\x7f]/.test(joined) ? `查看了 ${joined}` : `查看了${joined}`;
  const parts = listedAt < 0 ? others : [...others.slice(0, listedAt), listedText, ...others.slice(listedAt)];
  const shown = parts.slice(0, MAX_READ_PARTS);
  const more = parts.length - shown.length;
  return more > 0 ? `${shown.join("，")}，另有 ${more} 项` : shown.join("，");
}
