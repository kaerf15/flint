import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BellOff, Forward, Reply, ReplyAll, Star } from "lucide-react";
import clsx from "clsx";
import type { FlintApi, MessageView, ThreadDetail, ThreadId } from "@flint/core";
import { flint } from "../../lib/api";
import { formatPresetTime } from "../../lib/time";
import { Badge, Button, Dialog, IconButton, Skeleton, useToast } from "../../ui";
import { displayName } from "../../lib/format";
import { useApp } from "../../state/AppContext";
import { replyTarget } from "../../state/compose";
import { listStore } from "../../state/listStore";
import { useNav } from "../../state/nav";
import { useThreadActions } from "../../state/useActions";
import { useInlineReply } from "../../state/inlineReply";
import type { InlineReplyCloseResult } from "../compose/inlineReplyTypes";
import { scheduleMarkRead } from "../../state/readOnOpen";
const loadReplyDock = () => import("../compose/InlineReplyDock");
const InlineReplyDock = lazy(() => loadReplyDock().then((m) => ({ default: m.InlineReplyDock })));
import { DraftCard } from "./DraftCard";
import { OutgoingCard } from "./OutgoingCard";
import { useOutgoing } from "./useOutgoing";
import { FrameGateContext, type FrameGate } from "./frameGate";
import { MessageItem } from "./MessageItem";
import { ReaderToolbar } from "./ReaderToolbar";
import { initialExpanded } from "./quotedText";
import { prefetchThread, useThread } from "./useThread";
import { unsubscribeExplanation, unsubscribedMessage } from "./blockSender";
import { PRINT_EVENT, printThread } from "./printThread";
import styles from "./Reader.module.css";

export function ThreadHeader({ thread }: { thread: ThreadDetail }) {
  const { accounts } = useApp();
  const { run } = useThreadActions();
  const [confirmUnsub, setConfirmUnsub] = useState(false);
  const account = accounts.find((a) => a.id === thread.accountId);
  const unsub = thread.messages.findLast((m) => m.unsubscribe);

  const chips = [
    thread.muted ? <Badge key="mute"><BellOff size={10} strokeWidth={1.5} />已静音</Badge> : null,
    thread.snoozedUntil && thread.snoozedUntil > Date.now() ? <Badge key="snz" tone="accent">稍后处理至 {formatPresetTime(thread.snoozedUntil)}</Badge> : null,
    account && accounts.length > 1 ? (
      <Badge key="acct" className={styles.acctBadge}>
        <span className={styles.acctDot} style={{ background: account.color ?? "var(--fg-3)" }} aria-hidden />
        <span className={styles.acctText} title={account.email}>{account.email}</span>
      </Badge>
    ) : null,
  ].filter(Boolean);

  return (
    <div className={styles.threadHead}>
      <div className={styles.subjectRow}>
        <h1 className={clsx("t-subject selectable", styles.subject)} tabIndex={-1} data-thread-subject>{thread.subject || "(无主题)"}</h1>
        <div className={styles.subjectActions}>
          {unsub ? <button type="button" className={styles.unsubBtn} onClick={() => setConfirmUnsub(true)}>退订</button> : null}
          <IconButton
            label={thread.pinned ? "取消星标" : "星标邮件"}
            shortcut="s"
            onClick={() => void run({ type: "pin", pinned: !thread.pinned }, [thread.id])}
          >
            <Star size={17} strokeWidth={1.6} fill={thread.pinned ? "currentColor" : "none"} className={thread.pinned ? styles.starOn : undefined} />
          </IconButton>
        </div>
      </div>
      {chips.length ? <div className={styles.chips}>{chips}</div> : null}
      {unsub ? <UnsubscribeDialog message={unsub} open={confirmUnsub} onClose={() => setConfirmUnsub(false)} /> : null}
    </div>
  );
}

/** Every Inbox conversation from `address`, read 200 at a time. */
export async function inboxThreadIdsFrom(address: string, api: Pick<FlintApi, "listThreads"> = flint): Promise<ThreadId[]> {
  let ids: ThreadId[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.listThreads({ view: "search", search: `from:${address} in:inbox`, limit: 200, ...(cursor ? { cursor } : {}) });
    ids = [...ids, ...page.items.map((t) => t.id)];
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return ids;
}

/** Says how Flint will unsubscribe before it does, then offers to archive what that sender already sent. */
function UnsubscribeDialog({ message, open, onClose }: { message: MessageView; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const { run } = useThreadActions();
  const sender = message.from[0];
  const name = sender ? displayName(sender) : "此发件人";

  const archiveTheirs = async (address: string) => {
    try {
      const ids = await inboxThreadIdsFrom(address);
      if (ids.length) await run({ type: "archive" }, ids);
      else toast.show({ message: `收件箱中已没有来自 ${name} 的邮件` });
    } catch {
      toast.show({ message: `无法归档来自 ${name} 的邮件，请重试。`, level: "error" });
    }
  };

  const confirm = async () => {
    onClose();
    try {
      const { method } = await flint.unsubscribe(message.id);
      toast.show({
        message: unsubscribedMessage(method),
        action: sender?.address ? { label: "同时归档这些邮件", onClick: () => void archiveTheirs(sender.address) } : undefined,
      });
    } catch {
      toast.show({ message: "退订失败，请重试。", level: "error" });
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`退订来自 ${name} 的邮件？`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="accent" onClick={() => void confirm()}>退订</Button>
        </>
      }
    >
      <p className="t-body">{message.unsubscribe ? unsubscribeExplanation(message.unsubscribe) : null}</p>
    </Dialog>
  );
}

/** The current time, refreshed once a minute: enough for "3:49 PM" and "Tue" labels, and stable between renders. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

const REVEAL_TIMEOUT_MS = 700;
const NOOP = () => undefined;

type BodyProps = {
  thread: ThreadDetail;
  refetch: () => void;
  staged: boolean;
  stale?: boolean;
  onReady: (id: number) => void;
};

function ThreadBody({ thread, refetch, staged, stale, onReady }: BodyProps) {
  const { selfAddresses } = useApp();
  const [expanded, setExpanded] = useState(() => initialExpanded(thread.messages));
  const stageRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const [draftRev, setDraftRev] = useState(0);
  const now = useMinuteClock();
  const target = replyTarget(thread.messages);
  const request = useInlineReply((s) => s.request);
  const dockOpen = request !== null && request.threadId === thread.id;
  // Show newest message expanded at the top and older messages collapsed below (Foxmail order).
  const displayMessages = useMemo(() => [...thread.messages].reverse(), [thread.messages]);

  const pending = useRef(0);
  const announced = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const announce = useCallback(() => {
    if (announced.current) return;
    announced.current = true;
    onReadyRef.current(thread.id);
  }, [thread.id]);
  const gate = useMemo<FrameGate>(
    () => ({
      begin: () => {
        if (announced.current) return NOOP;
        pending.current += 1;
        let done = false;
        return () => {
          if (done) return;
          done = true;
          pending.current -= 1;
          if (pending.current <= 0) announce();
        };
      },
    }),
    [announce],
  );
  useLayoutEffect(() => {
    if (pending.current <= 0) announce();
    const timer = setTimeout(announce, REVEAL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [announce]);

  const scrollTop = useCallback(() => {
    const scroller = stageRef.current?.closest("[data-reader-scroll]");
    if (scroller instanceof HTMLElement) scroller.scrollTop = 0;
  }, []);

  useLayoutEffect(() => {
    if (!staged) scrollTop();
  }, [staged, scrollTop]);

  useLayoutEffect(() => {
    if (!dockOpen || staged) return;
    const mount = dockRef.current;
    const scroller = mount?.closest("[data-reader-scroll]");
    if (!mount || !(scroller instanceof HTMLElement)) return;
    mount.focus({ preventScroll: true });
    const bottomAlign = () => {
      scroller.scrollTop += mount.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
    };
    const keepVisible = () => {
      const over = mount.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
      if (over > 0) scroller.scrollTop += over;
    };
    bottomAlign();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(keepVisible);
    ro?.observe(mount);
    return () => ro?.disconnect();
  }, [dockOpen, request?.nonce, staged]);

  const toggle = useCallback((id: number) => {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const closeDock = useCallback(
    (result: InlineReplyCloseResult) => {
      useInlineReply.getState().close();
      setDraftRev((n) => n + 1);
      refetch();
      if (result.reason === "sent" || result.reason === "closed") requestAnimationFrame(() => scrollTop());
    },
    [refetch, scrollTop],
  );

  const openingDraft = dockOpen ? request.draftId : undefined;
  const liveDraftId = useInlineReply((s) => s.liveDraftId);
  const drafts = thread.draftIds.filter((id) => id !== openingDraft && id !== liveDraftId);
  const outgoing = useOutgoing(thread);

  return (
    <FrameGateContext.Provider value={gate}>
      <div ref={stageRef} className={clsx(styles.stage, staged && styles.staged, stale && styles.stale)} aria-hidden={staged || undefined} inert={staged || stale || undefined}>
        <ThreadHeader thread={thread} />
        <div className={styles.messages} ref={messagesRef}>
          {displayMessages.map((m) => (
            <MessageItem
              key={m.id}
              message={m}
              expanded={expanded.has(m.id)}
              multiMessage={thread.messages.length > 1}
              selfAddresses={selfAddresses}
              onToggle={toggle}
              onUpdated={refetch}
              now={now}
            />
          ))}
        </div>
        {outgoing.length ? (
          <div className={styles.drafts}>
            {outgoing.map(({ send, departed }) => (
              <OutgoingCard key={`o${send.scheduledId}`} send={send} departed={departed} threadId={thread.id} messageId={target?.id ?? null} onChanged={() => { setDraftRev((n) => n + 1); refetch(); }} />
            ))}
          </div>
        ) : null}
        {drafts.length ? (
          <div className={styles.drafts}>
            {drafts.map((id) => (
              <DraftCard key={id} draftId={id} threadId={thread.id} messageId={target?.id ?? null} reloadKey={draftRev} onChanged={() => { setDraftRev((n) => n + 1); refetch(); }} />
            ))}
          </div>
        ) : null}
        {dockOpen ? (
          <div className={styles.dock} ref={dockRef} tabIndex={-1} data-inline-reply-mount>
            <Suspense fallback={<div className={styles.dockLoading} aria-hidden />}><InlineReplyDock key={request.nonce} request={request} onClose={closeDock} /></Suspense>
          </div>
        ) : target ? (
          <div className={styles.quickReplyWrap}>
            <div className={styles.quickReplyBar}>
              <button
                type="button"
                className={styles.quickReplyPrompt}
                onClick={() => useInlineReply.getState().open({ threadId: target.threadId, messageId: target.id, mode: "reply" })}
              >
                <Reply size={15} strokeWidth={1.6} aria-hidden />
                <span>点击此处快速回复…</span>
              </button>
              <div className={styles.quickReplyBtns}>
                <button
                  type="button"
                  className={styles.quickReplyBtn}
                  onClick={() => useInlineReply.getState().open({ threadId: target.threadId, messageId: target.id, mode: "replyAll" })}
                >
                  <ReplyAll size={14} strokeWidth={1.6} aria-hidden />
                  <span>全部回复</span>
                </button>
                <button
                  type="button"
                  className={styles.quickReplyBtn}
                  onClick={() => useInlineReply.getState().open({ threadId: target.threadId, messageId: target.id, mode: "forward" })}
                >
                  <Forward size={14} strokeWidth={1.6} aria-hidden />
                  <span>转发</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className={styles.bottomSpace} aria-hidden />
        )}
      </div>
    </FrameGateContext.Provider>
  );
}

function ReaderSkeleton() {
  return (
    <div role="status" aria-label="正在加载会话">
      <div className={styles.threadHead}>
        <Skeleton width="60%" height={24} />
      </div>
      <div className={styles.messages}>
        <div className={styles.skelCard}>
          <div className={styles.skelHead}>
            <Skeleton width={32} height={32} />
            <Skeleton width="30%" />
          </div>
          <div className={styles.skelLines}>
            <Skeleton width="90%" /><Skeleton width="80%" /><Skeleton width="45%" />
          </div>
        </div>
      </div>
    </div>
  );
}

function usePrefetchNeighbors(openId: number | null, loaded: boolean) {
  useEffect(() => {
    if (openId === null || !loaded) return;
    const items = listStore.getState().items;
    const at = items.findIndex((i) => i.id === openId);
    if (at < 0) return;
    const order = [items[at + 1], items[at - 1], items[at + 2], items[at - 2]];
    const timers = order.flatMap((item, n) => (item ? [setTimeout(() => prefetchThread(item.id), 80 + n * 120)] : []));
    return () => timers.forEach(clearTimeout);
  }, [openId, loaded]);
}

function useHoverPrefetch() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = (e: PointerEvent) => {
      clearTimeout(timer);
      const row = e.target instanceof Element ? e.target.closest("[data-thread-id]") : null;
      const id = Number(row?.getAttribute("data-thread-id"));
      if (row && Number.isFinite(id)) timer = setTimeout(() => prefetchThread(id), 60);
    };
    document.addEventListener("pointerover", over);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over);
    };
  }, []);
}

let lastInput: "keyboard" | "pointer" = "pointer";
const MODIFIERS = new Set(["Shift", "Meta", "Control", "Alt", "CapsLock"]);
function useInputModality() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!MODIFIERS.has(e.key)) lastInput = "keyboard";
    };
    const pointer = () => {
      lastInput = "pointer";
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", pointer, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", pointer, true);
    };
  }, []);
}

export function focusIsBusy(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && (el.isContentEditable || el.closest("input, textarea, select, [role='dialog'], [role='listbox'], [data-composer], [data-inline-reply-mount]") !== null);
}

function usePrintListener(thread: ThreadDetail | undefined) {
  const toast = useToast();
  const current = useRef(thread);
  current.current = thread;
  useEffect(() => {
    const onPrint = () => {
      const t = current.current;
      if (!t) return;
      void printThread(t, (id) => flint.getMessage(id)).catch(() => toast.show({ message: "无法打印此会话，请重试。", level: "error" }));
    };
    window.addEventListener(PRINT_EVENT, onPrint);
    return () => window.removeEventListener(PRINT_EVENT, onPrint);
  }, [toast]);
}

export function Reader() {
  const openId = useNav((s) => s.openId);
  const { settings } = useApp();
  const { thread, error, refetch } = useThread(openId);
  const full = settings.appearance.layout === "full";
  const mode = settings.inbox.markReadOnOpen;
  const [shownId, setShownId] = useState<number | null>(null);
  const shown = useRef<ThreadDetail | undefined>(undefined);
  if (thread && thread.id === shownId) shown.current = thread;
  const front = shownId !== null && shown.current?.id === shownId && openId !== null ? shown.current : undefined;
  const staged = thread && thread.id !== front?.id ? thread : undefined;
  const revealed = useCallback((id: number) => setShownId(id), []);
  const bodies = [
    front ? <ThreadBody key={front.id} thread={front.id === thread?.id ? thread : front} refetch={refetch} staged={false} stale={front.id !== openId} onReady={revealed} /> : <ReaderSkeleton key="loading" />,
    staged ? <ThreadBody key={staged.id} thread={staged} refetch={refetch} staged onReady={revealed} /> : null,
  ];
  usePrefetchNeighbors(openId, thread !== undefined);
  useEffect(() => {
    if (thread === undefined) return;
    const t = setTimeout(() => void loadReplyDock().catch(() => undefined), 400);
    return () => clearTimeout(t);
  }, [thread === undefined]);
  useHoverPrefetch();
  useInputModality();
  usePrintListener(front?.id === openId ? front : undefined);

  useEffect(() => {
    if (openId === null) setShownId(null);
  }, [openId]);

  const sectionRef = useRef<HTMLElement>(null);
  const [announcement, setAnnouncement] = useState("");
  const frontId = front?.id;
  const frontSubject = front?.subject;
  useEffect(() => {
    if (frontId === undefined || frontId !== openId) return;
    const heading = Array.from(sectionRef.current?.querySelectorAll<HTMLElement>("[data-thread-subject]") ?? []).find((h) => !h.closest("[aria-hidden='true']"));
    if (lastInput === "keyboard" && heading && !focusIsBusy()) {
      heading.focus({ preventScroll: true });
      setAnnouncement("");
    } else {
      setAnnouncement(`已打开 ${frontSubject || "(无主题)"}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frontId]);

  useEffect(() => {
    const reply = useInlineReply.getState();
    if (reply.request !== null && reply.request.threadId !== openId) {
      reply.close();
      reply.setLiveDraft(null);
    }
  }, [openId]);

  useEffect(() => {
    if (openId === null || !thread) return;
    return scheduleMarkRead({ api: flint, list: listStore }, mode, openId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, thread?.id, mode]);

  return (
    <section ref={sectionRef} className={clsx(styles.reader, full && styles.full)} aria-label="会话">
      <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>
      <ReaderToolbar thread={thread} />
      <div className={styles.scroll} data-reader-scroll>
        {openId === null ? (
          <div className={styles.empty}><h2 className={clsx("t-headline-sm", styles.emptyTitle)}>未选择邮件</h2></div>
        ) : error && !thread ? (
          <div className={styles.empty}>
            <h2 className={clsx("t-headline-sm", styles.emptyTitle)}>无法打开此邮件</h2>
            <p className={clsx("t-body", styles.emptyDesc)}>该邮件可能已被移动或删除。</p>
            <Button variant="ghost" onClick={refetch}>重试</Button>
          </div>
        ) : (
          bodies
        )}
      </div>
    </section>
  );
}
