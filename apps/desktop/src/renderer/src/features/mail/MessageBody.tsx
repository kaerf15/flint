import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { MoreHorizontal } from "lucide-react";
import type { MessageView } from "@flint/core";
import { flint } from "../../lib/api";
import { MailFrame, Skeleton, useToast } from "../../ui";
import { useResolvedTheme } from "../../lib/theme";
import { useFrameGate } from "./frameGate";
import { useMailAppearance, type MailAppearance } from "./mailAppearance";
import { splitQuoted, splitQuotedHtml } from "./quotedText";
import styles from "./Message.module.css";

function PlainBody({ text }: { text: string }) {
  const [showQuoted, setShowQuoted] = useState(false);
  const { body, quoted } = useMemo(() => splitQuoted(text), [text]);
  return (
    <div className={clsx("selectable", styles.messageText, styles.prose)}>
      <div className={styles.pre}>{body}</div>
      {quoted ? (
        <>
          <QuotePill open={showQuoted} onClick={() => setShowQuoted((s) => !s)} />
          {showQuoted ? <div className={clsx(styles.pre, styles.quoted)}>{quoted}</div> : null}
        </>
      ) : null}
    </div>
  );
}

function QuotePill({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button type="button" className={styles.quotePill} aria-expanded={open} aria-label={open ? "隐藏引用内容" : "显示引用内容"} onClick={onClick}>
      <MoreHorizontal size={14} strokeWidth={1.5} aria-hidden />
    </button>
  );
}

/** HTML mail: the newest text in one frame, quoted history in a second frame behind the pill. */
function HtmlBody({ html, subject, allowed, title, sheet }: { html: string; subject: string; allowed: boolean; title: string; sheet: "theme" | "light-sheet" }) {
  const [showQuoted, setShowQuoted] = useState(false);
  const { body, quoted } = useMemo(() => splitQuotedHtml(html, subject), [html, subject]);
  const ready = useFrameGate();
  const cls = styles.sheet;
  // Themed mail sits flush with the avatar and header. The light sheet keeps its inset only on a dark card; on the
  // light theme the card is already white, so an inset would just indent the text.
  const theme = useResolvedTheme();
  const flush = sheet === "theme" || theme === "light" ? 0 : undefined;
  return (
    <>
      <div className={cls}><MailFrame html={body} allowRemoteImages={allowed} sheet={sheet} padding={flush} title={title} onReady={ready} /></div>
      {quoted !== null ? (
        <>
          <QuotePill open={showQuoted} onClick={() => setShowQuoted((s) => !s)} />
          {showQuoted ? <div className={clsx(cls, styles.quotedFrame)}><MailFrame html={quoted} allowRemoteImages={allowed} sheet={sheet} padding={flush} title={`${title}，较早的邮件`} /></div> : null}
        </>
      ) : null}
    </>
  );
}

function blockedText(message: MessageView): string {
  if (message.safeImages) return message.hasTrackers ? "已拦截部分可能识别您身份的图片，并移除了追踪像素。" : "已拦截部分可能识别您身份的图片。";
  return message.hasTrackers ? "已拦截远程图片并移除了追踪像素。" : "已拦截远程图片。";
}

export function MessageBody({ message, appearance: providedAppearance, onUpdated }: { message: MessageView; appearance?: MailAppearance; onUpdated: () => void }) {
  const toast = useToast();
  const [fetched, setFetched] = useState<MessageView | null>(null);
  const [fetchError, setFetchError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const active = message.bodyLoaded || message.html !== null || message.text !== null ? message : (fetched?.id === message.id ? fetched : message);
  const missingBody = !active.bodyLoaded && active.html === null && active.text === null;

  useEffect(() => {
    if (!missingBody || typeof flint.getMessage !== "function") return;
    let alive = true;
    setFetchError(false);
    flint.getMessage(message.id).then(
      (full) => {
        if (!alive) return;
        if (full.bodyLoaded || full.html !== null || full.text !== null) {
          setFetched(full);
        } else {
          setFetchError(true);
        }
      },
      () => {
        if (alive) setFetchError(true);
      },
    );
    return () => { alive = false; };
  }, [missingBody, message.id, attempt]);

  // Reuse the parent card's appearance when the message body was already present; compute locally only if fetched lazily or mounted standalone.
  const canReuse = providedAppearance !== undefined && active === message;
  const fallbackAppearance = useMailAppearance(active, !canReuse);
  const appearance = canReuse ? providedAppearance : fallbackAppearance;
  const [loaded, setLoaded] = useState(false);
  // Under "safe", core already replaced every image it held back, so the frame may load the ones left.
  const allowed = active.remoteImages === "allowed" || active.safeImages === true || loaded;
  // core strips blocked images from the html, so its remoteImages flag is the only reliable signal.
  const blockedNotice = active.remoteImages === "blocked" && !loaded;

  const load = (always: boolean) =>
    void flint.allowRemoteImages(active.id, always).then(
      () => {
        setLoaded(true);
        onUpdated();
      },
      () => toast.show({ message: "无法加载图片，请重试。", level: "error" }),
    );

  if (missingBody) {
    if (fetchError) {
      return (
        <div className={clsx("t-label", styles.notice)} role="status">
          <span>无法加载此邮件正文。</span>
          <button type="button" className={styles.noticeAction} onClick={() => setAttempt((n) => n + 1)}>重试</button>
        </div>
      );
    }
    return (
      <div className={styles.skeleton} role="status" aria-label="正在加载邮件">
        <Skeleton width="70%" /><Skeleton width="92%" /><Skeleton width="55%" />
      </div>
    );
  }

  return (
    <div className={styles.bodyWrap}>
      {blockedNotice ? (
        <div className={clsx("t-label", styles.notice)}>
          <span>{blockedText(active)}</span>
          <button type="button" className={styles.noticeAction} onClick={() => load(false)}>{active.safeImages ? "加载所有图片" : "加载图片"}</button>
          <button type="button" className={styles.noticeAction} onClick={() => load(true)}>始终加载此发件人的图片</button>
        </div>
      ) : null}
      {active.hasTrackers && !blockedNotice ? <p className={clsx("t-label", styles.trackers)}>Flint 已从此邮件中移除追踪像素。</p> : null}
      {active.html !== null && appearance.html !== null ? (
        <HtmlBody html={appearance.html} subject={active.subject} allowed={allowed} sheet={appearance.sheet} title={`来自 ${active.from[0]?.name || active.from[0]?.address || "发件人"} 的邮件`} />
      ) : (
        <PlainBody text={active.text ?? ""} />
      )}
    </div>
  );
}
