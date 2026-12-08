import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { format } from "date-fns";
import clsx from "clsx";
import type { AgentActivity } from "@flint/core";
import { flint } from "../../lib/api";
import { useFlintQuery } from "../../lib/hooks";
import { dateGroupLabel } from "../../lib/format";
import { Badge, Button, EmptyState, SectionLabel, SkeletonRows, useToast, type BadgeTone } from "../../ui";
import { PaneHeader } from "../../shell/PaneHeader";
import { navStore } from "../../state/nav";
import { ApprovalCard } from "./ApprovalCard";
import { describeReads, foldReads, groupActivity, scheduledIdOf, statusLabel, withPending, type ActivityEntry } from "./activityModel";
import styles from "./AgentActivityView.module.css";

const TONE: Record<AgentActivity["status"], BadgeTone | null> = { ok: null, error: "danger", awaiting_approval: "warn", approved: "ok", denied: "neutral" };

type Decide = (item: AgentActivity, approve: boolean) => void;

function CallRow({ item }: { item: AgentActivity }) {
  const tone = TONE[item.status];
  return (
    <li className={styles.row} title={item.method}>
      <time className={clsx("t-data", styles.time)}>{format(item.at, "HH:mm")}</time>
      <span className={styles.summary}>{item.summary}</span>
      {tone ? <Badge tone={tone}>{statusLabel(item.status)}</Badge> : null}
      <span className={clsx("t-data", styles.agent)}>{item.agent}</span>
    </li>
  );
}

/** A burst of reads as one quiet line; opens to show each call. */
function ReadsRow({ agent, items }: { agent: string; items: AgentActivity[] }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={styles.reads}>
      <button type="button" className={styles.row} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <time className={clsx("t-data", styles.time)}>{format(items[0]!.at, "HH:mm")}</time>
        <span className={clsx(styles.summary, styles.quiet)}>{describeReads(items)}</span>
        <span className={clsx("t-data", styles.count)}>
          {items.length} 次读取
          <ChevronRight size={14} strokeWidth={1.5} className={clsx(styles.chevron, open && styles.turned)} />
        </span>
        <span className={clsx("t-data", styles.agent)}>{agent}</span>
      </button>
      {open ? (
        <ul className={styles.calls}>
          {items.map((i) => (
            <li key={i.id} className={styles.call} title={i.method}>
              <time className={clsx("t-data", styles.time)}>{format(i.at, "HH:mm:ss")}</time>
              <span className={styles.summary}>{i.summary}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function Entry({ entry, draftOf, onDecide }: { entry: ActivityEntry; draftOf: (item: AgentActivity) => number | null | undefined; onDecide: Decide }) {
  if (entry.kind === "reads") return <ReadsRow agent={entry.agent} items={entry.items} />;
  const { item } = entry;
  if (item.status === "awaiting_approval") {
    return <li><ApprovalCard item={item} draftId={draftOf(item)} onDecide={(ok) => onDecide(item, ok)} /></li>;
  }
  return <CallRow item={item} />;
}

const PAGE_SIZE = 100;

/** Timeline of every call agents made through the CLI and agent API, with Approve and Deny for queued sends. */
export function AgentActivityView() {
  const toast = useToast();
  const { data, error, loading, refetch } = useFlintQuery((api) => api.listAgentActivity({ limit: PAGE_SIZE }), [], { refetchOn: ["agent_activity", "send"], mail: false });
  const [older, setOlder] = useState<AgentActivity[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  // Pending approvals load on their own so a long run of reads can't push them off the recent page.
  const pending = useFlintQuery((api) => api.listAgentActivity({ status: "awaiting_approval", limit: 500 }), [], { refetchOn: ["agent_activity", "send"], mail: false });
  const scheduled = useFlintQuery((api) => api.listScheduled(), [], { refetchOn: ["send"], mail: false });
  const draftOf = (item: AgentActivity): number | null | undefined => {
    if (!scheduled.data) return scheduled.error ? null : undefined;
    const id = scheduledIdOf(item);
    return scheduled.data?.find((s) => s.id === id)?.draftId ?? null;
  };
  const merged = useMemo(() => {
    const base = data ?? [];
    if (older.length === 0) return base;
    const seen = new Set(base.map((i) => i.id));
    return [...base, ...older.filter((i) => !seen.has(i.id))];
  }, [data, older]);
  const canLoadMore = !exhausted && (older.length > 0 || (data?.length ?? 0) >= PAGE_SIZE);
  const loadMore = async () => {
    const oldest = merged.at(-1)?.id;
    if (!oldest || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await flint.listAgentActivity({ limit: PAGE_SIZE, before: oldest });
      if (next.length < PAGE_SIZE) setExhausted(true);
      if (next.length > 0) setOlder((prev) => [...prev, ...next]);
    } catch {
      toast.show({ message: "无法加载更多活动记录。", level: "error" });
    } finally {
      setLoadingMore(false);
    }
  };
  const groups = useMemo(() => groupActivity(withPending(merged, pending.data ?? []), Date.now(), dateGroupLabel), [merged, pending.data]);

  const decide = async (item: AgentActivity, approve: boolean) => {
    const id = scheduledIdOf(item);
    try {
      if (id === null) throw new Error("missing send id");
      await flint.approveSend(id, approve);
      toast.show({ message: approve ? "已批准，邮件即将发送。" : "已拒绝，邮件未发送，草稿仍保留在“草稿”中。" });
    } catch {
      toast.show({ message: "无法更新此发送请求，请检查「定时发送」后重试。", level: "error" });
    }
    refetch();
    pending.refetch();
  };

  return (
    <div className={styles.view}>
      <PaneHeader className={styles.header} title="智能体活动" subtitle="智能体在你的邮件中执行的所有操作">
        <Button size="sm" variant="ghost" onClick={() => navStore.getState().openSettings("agents")}>智能体设置</Button>
      </PaneHeader>
      <div className={styles.scroll}>
        {!data && loading ? (
          <SkeletonRows count={6} density="compact" />
        ) : !data && error ? (
          <EmptyState
            title="无法加载智能体活动。"
            description={error.message}
            action={<Button size="sm" variant="secondary" onClick={refetch}>重试</Button>}
            markSize={48}
          />
        ) : groups.length === 0 ? (
          <EmptyState title="暂无智能体活动。" description="通过 flint 命令和其他智能体发起的调用会显示在这里。" markSize={48} />
        ) : (
          <div className={styles.column}>
            {groups.map((g) => (
              <section key={g.label} className={styles.group}>
                <SectionLabel rule className={clsx(styles.groupLabel, g.attention && styles.attention)}>{g.label}</SectionLabel>
                <ul>{foldReads(g.items).map((e) => <Entry key={e.kind === "call" ? e.item.id : `r${e.items[0]!.id}`} entry={e} draftOf={draftOf} onDecide={(it, ok) => void decide(it, ok)} />)}</ul>
              </section>
            ))}
            {canLoadMore ? (
              <div style={{ display: "flex", justifyContent: "center", padding: "12px 0 24px" }}>
                <Button size="sm" variant="ghost" disabled={loadingMore} onClick={() => void loadMore()}>
                  {loadingMore ? "正在加载…" : "加载更多历史记录"}
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
