import { useState } from "react";
import { ChevronRight, Eye, RefreshCw } from "lucide-react";
import clsx from "clsx";
import type { ReceiptDetail, TrackedMessage } from "@flint/core";
import { flint } from "../../lib/api";
import { useFlintQuery } from "../../lib/hooks";
import { formatListTime } from "../../lib/format";
import { Button, EmptyState, IconButton, SegmentedControl, SkeletonRows, useToast } from "../../ui";
import { PaneHeader } from "../../shell/PaneHeader";
import { navStore } from "../../state/nav";
import { eventLine, receiptMarker, receiptTime } from "../../state/receiptText";
import { RecipientRows } from "./RecipientRows";
import styles from "./ReceiptsView.module.css";

type Filter = "all" | "opened" | "unopened";
const FILTERS = [
  { value: "all" as const, label: "全部" },
  { value: "opened" as const, label: "已读" },
  { value: "unopened" as const, label: "未读" },
];

function Timeline({ data }: { data: ReceiptDetail | undefined }) {
  if (!data) return <p className={clsx("t-data", styles.muted)}>正在加载事件…</p>;
  if (data.events.length === 0) return <p className={clsx("t-data", styles.muted)}>暂无事件。</p>;
  return (
    <ol className={styles.timeline}>
      {[...data.events].sort((a, b) => b.at - a.at).map((ev, i) => (
        <li key={`${ev.at}-${i}`} className={clsx("t-data", styles.event, !ev.counted && styles.muted)}>
          <span className={styles.eventTime}>{receiptTime(ev.at)}</span>
          <span>{ev.email} · {eventLine(ev)}</span>
        </li>
      ))}
    </ol>
  );
}

function TrackedRow({ item, now }: { item: TrackedMessage; now: number }) {
  const [open, setOpen] = useState(false);
  const marker = receiptMarker(item.summary);
  const detail = useFlintQuery((api) => api.getReceipt(item.trackedId), [item.trackedId], { refetchOn: ["receipt"], enabled: open, mail: false }).data ?? null;
  return (
    <li className={styles.item}>
      <div className={styles.itemHead}>
        <button type="button" className={styles.chevron} aria-expanded={open} aria-label={open ? "隐藏时间线" : "显示时间线"} onClick={() => setOpen((o) => !o)}>
          <ChevronRight size={14} strokeWidth={1.5} className={clsx(open && styles.turned)} />
        </button>
        <button
          type="button"
          className={styles.subject}
          disabled={item.threadId === null}
          onClick={() => item.threadId !== null && navStore.getState().openThread(item.threadId, { fromOutside: true })}
        >
          {item.subject || "（无主题）"}
        </button>
        <span className={clsx("t-data", styles.marker, marker.tone === "ok" && styles.ok)}><Eye size={12} strokeWidth={1.5} />{marker.text}</span>
        <span className={clsx("t-data", styles.time)}>{formatListTime(item.sentAt, now)}</span>
      </div>
      <div className={styles.recipients}>
        <RecipientRows recipients={item.recipients} detail={detail} />
      </div>
      {open ? <div className={styles.timelineWrap}><Timeline data={detail ?? undefined} /></div> : null}
    </li>
  );
}

/** Read receipts: tracked sent mail with per-recipient status. */
export function ReceiptsView() {
  const [filter, setFilter] = useState<Filter>("all");
  const [refreshing, setRefreshing] = useState(false);
  const toast = useToast();
  const { data, error, loading, refetch } = useFlintQuery((api) => api.listTracked({ limit: 100, status: filter === "all" ? undefined : filter }), [filter], { refetchOn: ["receipt"], mail: false });
  const now = Date.now();

  const refresh = async () => {
    setRefreshing(true);
    try {
      await flint.refreshReceipts();
      refetch();
    } catch {
      toast.show({ message: "无法连接已读回执服务，请重试。", level: "error" });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className={styles.view}>
      <PaneHeader title="已读回执" subtitle="你发送的已追踪邮件">
        <SegmentedControl label="筛选" options={FILTERS} value={filter} onChange={setFilter} />
        <IconButton label="刷新" onClick={() => void refresh()}><RefreshCw size={16} strokeWidth={1.5} className={clsx(refreshing && styles.spin)} /></IconButton>
      </PaneHeader>
      <div className={styles.scroll}>
        {!data && loading ? (
          <SkeletonRows count={6} />
        ) : !data && error ? (
          <EmptyState
            title="无法加载已读状态。"
            description={error.message}
            action={<Button size="sm" variant="secondary" onClick={refetch}>重试</Button>}
            markSize={48}
          />
        ) : data && data.length === 0 ? (
          <EmptyState
            title={filter === "all" ? "暂无已追踪的邮件。" : filter === "opened" ? "暂无已读邮件。" : "所有邮件均已读。"}
            description={filter === "all" ? "在写信界面开启眼睛图标，即可查看谁阅读了你的邮件。" : undefined}
            markSize={48}
          />
        ) : (
          <ul className={styles.list}>{data?.map((t) => <TrackedRow key={t.trackedId} item={t} now={now} />)}</ul>
        )}
      </div>
    </div>
  );
}
