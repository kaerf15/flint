import { useCallback, useState } from "react";
import { flint } from "../../lib/api";
import { useToast } from "../../ui/Toast";
import { openComposer } from "./composerStore";
import { describeSend, sendingIn, undoSendLabel } from "./sendToast";
import { checkSend, type SoftStop } from "./validate";
import type { useComposerSession } from "./useComposerSession";

type Session = ReturnType<typeof useComposerSession>;
type SendOpts = { sendAt?: number };

/** A soft stop waiting for the user: which one, the send it interrupted, and the stops already confirmed. */
export type PendingConfirm = { stop: SoftStop; opts?: SendOpts; skip: SoftStop[] };

export const NO_RECIPIENTS = "请至少添加一位收件人。";
export const NO_ATTACHMENT = { title: "确定不带附件发送吗？", body: "你在正文中提到了附件，但尚未添加任何附件。" };

type ToastApi = ReturnType<typeof useToast>;

type ArmedUndo = { scheduledId: number; toast: ToastApi; toastId: number; undo: () => void; timer: ReturnType<typeof setTimeout> };

/** Sends still inside their undo window, oldest first. Undo (keyboard or menu) cancels the newest. */
const armed: ArmedUndo[] = [];

function disarm(entry: ArmedUndo): void {
  clearTimeout(entry.timer);
  const i = armed.indexOf(entry);
  if (i >= 0) armed.splice(i, 1);
}

/**
 * Cancels the newest send still inside its undo window and dismisses its toast. Returns false when none is armed.
 * The app-wide undo (useGlobalShortcuts' undoAction) calls this first, so it outlives the composer, which closes as
 * soon as it sends, and never takes ⌘Z from a text field.
 */
export function undoLatestSend(): boolean {
  const last = armed.at(-1);
  if (!last) return false;
  disarm(last);
  last.toast.dismiss(last.toastId);
  last.undo();
  return true;
}

/** Called after a send was undone somewhere else (its card in the thread): its toast and ⌘Z go too. */
export function forgetSend(scheduledId: number): void {
  for (const entry of armed.filter((a) => a.scheduledId === scheduledId)) {
    disarm(entry);
    entry.toast.dismiss(entry.toastId);
  }
}

/** Arms undoLatestSend for this send until its window closes. Returns a function that disarms it early. */
export function armUndoKey(scheduledId: number, toast: ToastApi, toastId: number, windowMs: number, undo: () => void): () => void {
  const entry: ArmedUndo = { scheduledId, toast, toastId, undo, timer: setTimeout(() => disarm(entry), windowMs) };
  armed.push(entry);
  return () => disarm(entry);
}

/** Send, validation and the undo toast, shared by the full composer and the inline reply. */
export function useSendFlow(session: Session, onSent: () => void) {
  const toast = useToast();
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

  const deliver = useCallback(
    async (opts?: SendOpts) => {
      setSending(true);
      const outcome = await session.send(opts);
      setSending(false);
      if (!outcome.ok) {
        setProblem(outcome.message);
        return;
      }
      onSent();
      const now = Date.now();
      const info = describeSend(outcome.result, now, outcome.scheduledFor);
      const undo = () => {
        flint.cancelSend(outcome.result.scheduledId).then(
          (draft) => openComposer({ draftId: draft.id }),
          () => toast.show({ message: "已来不及撤销，邮件正在发送中。", level: "error" }),
        );
      };
      let disarm: () => void = () => undefined;
      const id = toast.show({
        message: info.message,
        timeout: info.timeoutMs,
        countdown: info.until !== undefined ? { until: info.until, format: sendingIn } : undefined,
        action: info.undoable ? { label: undoSendLabel(), onClick: () => { disarm(); undo(); } } : undefined,
      });
      const undoWindowMs = Math.min(Math.max(info.timeoutMs, outcome.result.undoUntil - now), 2_147_483_647);
      if (info.undoable) disarm = armUndoKey(outcome.result.scheduledId, toast, id, undoWindowMs, undo);
    },
    [onSent, session, toast],
  );

  /** Waits a tick so a half-typed recipient commits first, then validates and sends. `skip` lists soft stops already confirmed. */
  const attempt = useCallback(
    async (opts?: SendOpts, skip: SoftStop[] = []) => {
      await new Promise((r) => setTimeout(r, 0));
      const f = session.getFields();
      if (!f || sending) return;
      const check = checkSend(f, skip);
      if (check === "no_recipients") return setProblem(NO_RECIPIENTS);
      if (check !== "ok") return setConfirm({ stop: check, opts, skip });
      setProblem(null);
      await deliver(opts);
    },
    [deliver, sending, session],
  );

  /** "Send anyway" from the confirm dialog: retries the interrupted send with this stop confirmed. */
  const confirmSend = useCallback(() => {
    if (!confirm) return;
    setConfirm(null);
    void attempt(confirm.opts, [...confirm.skip, confirm.stop]);
  }, [attempt, confirm]);

  return { attempt, sending, problem, clearProblem: () => setProblem(null), confirm, confirmSend, dismissConfirm: () => setConfirm(null) };
}
