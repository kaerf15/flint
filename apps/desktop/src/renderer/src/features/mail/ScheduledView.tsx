import clsx from "clsx";
import type { ScheduledSend } from "@flint/core";
import { errorText, flint } from "../../lib/api";
import { useFlintQuery } from "../../lib/hooks";
import { formatParticipants } from "../../lib/format";
import { formatPresetTime } from "../../lib/time";
import { Badge, Button, EmptyState, SkeletonRows, useToast } from "../../ui";
import { PaneHeader } from "../../shell/PaneHeader";
import { openComposer } from "../compose/composerStore";
import styles from "./ScheduledView.module.css";

function statusText(s: ScheduledSend): string {
  switch (s.status) {
    case "awaiting_approval": return "等待你的批准";
    case "failed": return "发送失败";
    case "sending": return "正在发送";
    default: return `将于 ${formatPresetTime(s.sendAt)} 发送`;
  }
}

/** Mail queued to send later, or waiting for approval. Cancel returns a send to Drafts; a failed send can be edited or retried. */
export function ScheduledView() {
  const toast = useToast();
  const { data, error, loading, refetch } = useFlintQuery((api) => api.listScheduled(), [], { refetchOn: ["send"], mail: false });

  // cancelSend clears the failed row and hands back its draft, which then reopens or goes out again.
  const editAndResend = (s: ScheduledSend) =>
    void flint.cancelSend(s.id).then(
      () => openComposer({ draftId: s.draftId }),
      (err: unknown) => toast.show({ message: `无法打开该草稿。${errorText(err, "请重试。")}`, level: "error" }),
    ).finally(refetch);
  const retry = (s: ScheduledSend) =>
    void flint.cancelSend(s.id)
      .then(() => flint.sendDraft(s.draftId, { sendAt: Date.now() }))
      .then(
        () => toast.show({ message: "正在重新发送。" }),
        (err: unknown) => toast.show({ message: `无法重新发送。${errorText(err, "请重试。")}`, level: "error" }),
      ).finally(refetch);

  const cancel = (s: ScheduledSend) =>
    void flint.cancelSend(s.id).then(
      () => toast.show({ message: "已取消发送，草稿已退回“草稿”。" }),
      () => toast.show({ message: "无法取消发送，邮件可能已在发送中。", level: "error" }),
    ).finally(refetch);
  const decide = (s: ScheduledSend, approve: boolean) =>
    void flint.approveSend(s.id, approve).then(
      () => toast.show({ message: approve ? "已批准，邮件即将发送。" : "已拒绝，未发送邮件。" }),
      () => toast.show({ message: "无法更新该发送任务，请重试。", level: "error" }),
    ).finally(refetch);

  return (
    <div className={styles.view}>
      <PaneHeader title="定时发送" subtitle="待发送的邮件" />
      <div className={styles.scroll}>
        {!data && loading ? (
          <SkeletonRows count={4} density="compact" />
        ) : !data && error ? (
          <EmptyState
            title="无法加载定时发送的邮件。"
            description={error.message}
            action={<Button size="sm" variant="secondary" onClick={refetch}>重试</Button>}
            markSize={48}
          />
        ) : data && data.length === 0 ? (
          <EmptyState title="暂无定时发送的邮件。" description="在写邮件时使用“定时发送”即可将邮件加入队列。" markSize={48} />
        ) : (
          <ul className={styles.list}>
            {[...(data ?? [])].sort((a, b) => a.sendAt - b.sendAt).map((s) => (
              <li key={s.id} className={styles.row}>
                <div className={styles.main}>
                  <span className={styles.subject}>{s.subject || "(无主题)"}</span>
                  <span className={clsx("t-data", styles.meta)}>收件人：{formatParticipants(s.to)} · {statusText(s)}{s.requestedBy && s.requestedBy !== "user" ? ` · 由 ${s.requestedBy} 请求` : ""}</span>
                  {s.status === "failed" && s.error ? <span className={clsx("t-data", styles.error)}>{s.error}</span> : null}
                </div>
                <div className={styles.side}>
                  {s.status === "awaiting_approval" ? (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => decide(s, true)}>批准</Button>
                      <Button size="sm" variant="ghost" onClick={() => decide(s, false)}>拒绝</Button>
                    </>
                  ) : s.status === "failed" ? (
                    <>
                      <Badge tone="danger">失败</Badge>
                      <Button size="sm" variant="ghost" onClick={() => editAndResend(s)}>编辑并重发</Button>
                      <Button size="sm" variant="secondary" onClick={() => retry(s)}>重试</Button>
                    </>
                  ) : s.status === "sending" ? (
                    <Badge>发送中</Badge>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => cancel(s)}>取消</Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
