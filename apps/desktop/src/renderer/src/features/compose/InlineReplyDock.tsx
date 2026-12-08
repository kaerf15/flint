import { useContext, useEffect, useRef, useState, type JSX, type KeyboardEvent } from "react";
import { EyeOff } from "lucide-react";
import clsx from "clsx";
import type { Signature, Template } from "@flint/core";
import { matchesCustomShortcut } from "../../lib/customShortcuts";
import { useInlineReply } from "../../state/inlineReply";
import { AppContext } from "../../state/AppContext";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { AttachmentChips } from "./AttachmentChips";
import { openComposer, releaseDraft } from "./composerStore";
import { BodyEditor, type BodyEditorHandle } from "./editor/BodyEditor";
import { sanitizeSignatureHtml } from "./editor/sanitize";
import { FOCUS_REPLY_EVENT, type InlineReplyCloseResult, type InlineReplyDockProps } from "./inlineReplyTypes";
import { QuotedPill } from "./QuotedPill";
import { receiptBlocker } from "./receiptNote";
import { RecipientField } from "./RecipientField";
import { ReplyHeader } from "./ReplyHeader";
import { ReplyToolbar } from "./ReplyToolbar";
import { useComposerSession } from "./useComposerSession";
import { NO_ATTACHMENT, NO_RECIPIENTS, useSendFlow } from "./useSendFlow";
import styles from "./InlineReplyDock.module.css";

/**
 * The docked reply composer the reader mounts at the bottom of the thread. A new request nonce starts a fresh
 * session; the dock calls onClose exactly once, when it is sent, closed, discarded or expanded.
 */
export function InlineReplyDock({ request, onClose }: InlineReplyDockProps): JSX.Element {
  return <Dock key={request.nonce} request={request} onClose={onClose} />;
}

function Dock({ request, onClose }: InlineReplyDockProps): JSX.Element {
  const keyRef = useRef({
    id: `dock-${request.nonce}-${Math.random().toString(36).slice(2)}`,
    init: request.draftId !== undefined ? ({ draftId: request.draftId } as const) : ({ mode: request.mode, messageId: request.messageId } as const),
  });
  const session = useComposerSession(keyRef.current, { discardEmptyOnUnmount: true });
  const { fields, draft, patch } = session;
  const root = useRef<HTMLElement>(null);
  const body = useRef<BodyEditorHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [sendLaterOpen, setSendLaterOpen] = useState(false);
  const finished = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const finish = (result: InlineReplyCloseResult) => {
    if (finished.current) return;
    finished.current = true;
    releaseDraft(keyRef.current.id);
    useInlineReply.getState().setLiveDraft(null);
    onCloseRef.current(result);
  };
  const flow = useSendFlow(session, () => finish({ draftId: null, reason: "sent" }));
  const selfAddresses = useContext(AppContext)?.selfAddresses ?? [];
  const seeded = useRef(false);

  useEffect(() => {
    useInlineReply.getState().setLiveDraft(draft?.id ?? null);
  }, [draft?.id]);
  // The editor is what the reply is for: make sure it has focus once it exists, so single-key shortcuts
  // (archive, reply) can never fire while the reader types. A forward still waiting for recipients focuses To instead.
  const wantsBodyFocus = !!draft && (draft.mode !== "forward" || (fields?.to.length ?? 0) > 0);
  useEffect(() => {
    if (!draft || !wantsBodyFocus) return;
    const t = setTimeout(() => {
      const a = document.activeElement;
      const inField = a instanceof HTMLElement && root.current?.contains(a) && a.matches("input,textarea,[contenteditable='true']");
      if (!inField) body.current?.focus();
    }, 30);
    return () => clearTimeout(t);
    // Once per draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.id]);
  useEffect(() => {
    const focus = () => body.current?.focus();
    window.addEventListener(FOCUS_REPLY_EVENT, focus);
    return () => window.removeEventListener(FOCUS_REPLY_EVENT, focus);
  }, []);
  useEffect(() => {
    if (draft && request.seedText && request.draftId === undefined && !seeded.current) {
      seeded.current = true;
      const t = setTimeout(() => body.current?.insert(request.seedText!), 0);
      return () => clearTimeout(t);
    }
  }, [draft, request.seedText, request.draftId]);

  if (!fields || !draft) {
    return (
      <section className={clsx(styles.dock, styles.loading)} aria-busy="true" aria-label="回复">
        <span className="t-body" style={{ color: "var(--fg-3)" }}>{session.error ?? "正在打开回复"}</span>
      </section>
    );
  }

  const blocker = receiptBlocker({ settings: session.settings, recipients: [...fields.to, ...fields.cc, ...fields.bcc], selfAddresses }) ?? (session.settings ? null : draft.trackingBlockedReason ?? null);
  const recipientProblem = flow.problem === NO_RECIPIENTS;
  const attachStop = flow.confirm?.stop === "no_attachment";
  const forward = draft.mode === "forward";

  const close = async () => {
    const kept = await session.close();
    finish({ draftId: kept ? draft.id : null, reason: "closed" });
  };
  const expand = async () => {
    session.keep();
    await session.flush();
    openComposer({ draftId: draft.id });
    releaseDraft(keyRef.current.id);
    finish({ draftId: draft.id, reason: "expanded" });
  };
  const discard = async () => {
    await session.discard();
    finish({ draftId: null, reason: "discarded" });
  };
  const applyTemplate = (t: Template) => {
    if (t.subject && fields.subject.trim() === "") patch({ subject: t.subject });
    body.current?.insertHtml(sanitizeSignatureHtml(t.html));
  };
  const applySignature = (sig: Signature | null) => {
    patch({ signatureId: sig?.id ?? null });
    body.current?.setSignature(sig);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.shiftKey) {
      e.preventDefault();
      setSendLaterOpen(true);
    } else if (matchesCustomShortcut(e.nativeEvent, "sendMail")) {
      e.preventDefault();
      void flow.attempt();
    } else if (e.key === "Escape" && !document.querySelector('[role=menu],[role=listbox]:not([aria-label="Conversations"]):not([aria-label="会话列表"]):not([aria-label="联系人"]),[role=dialog]')) {
      e.preventDefault();
      e.stopPropagation();
      void close();
    }
  };

  return (
    <>
      <section ref={root} className={styles.dock} onKeyDown={onKeyDown} aria-label="回复">
        <ReplyHeader title={fields.subject.trim() || "(无主题)"} onExpand={() => void expand()} onClose={() => void close()} />
        <div className={styles.fields}>
          <RecipientField
            label="收件人"
            value={fields.to}
            compact
            autoFocus={forward && fields.to.length === 0}
            invalid={recipientProblem}
            onChange={(to) => { patch({ to }); if (to.length) flow.clearProblem(); }}
            trailing={
              <>
                {showCc || fields.cc.length ? null : <button type="button" className={styles.reveal} onClick={() => setShowCc(true)}>抄送</button>}
                {showBcc || fields.bcc.length ? null : <button type="button" className={styles.reveal} onClick={() => setShowBcc(true)}>密送</button>}
              </>
            }
          />
          {showCc || fields.cc.length ? <RecipientField label="抄送" value={fields.cc} compact autoFocus={showCc && fields.cc.length === 0} onChange={(cc) => patch({ cc })} /> : null}
          {showBcc || fields.bcc.length ? <RecipientField label="密送" value={fields.bcc} compact autoFocus={showBcc && fields.bcc.length === 0} onChange={(bcc) => patch({ bcc })} /> : null}
        </div>
        {blocker ? <div className={`t-data ${styles.note}`} role="status"><EyeOff size={12} strokeWidth={1.5} aria-hidden />{blocker}</div> : null}
        {flow.problem ? <div className={`t-data ${styles.err}`} role="alert">{flow.problem}</div> : null}
        {session.error ? <div className={`t-data ${styles.err}`} role="alert">{session.error}</div> : null}
        <div className={styles.body}>
          <BodyEditor
            handleRef={body}
            initialHtml={draft.html}
            compact
            autoFocus={!forward || fields.to.length > 0}
            label="回复"
            placeholder={forward ? "添加附言" : "撰写回复"}
            plainTextOnly={session.settings?.compose.plainTextOnly}
            onChange={(html) => patch({ html })}
            onFiles={(files) => void session.attach(files)}
          />
        </div>
        <AttachmentChips attachments={fields.attachments} pathless={session.pathless} onRemove={(a) => void session.removeAttachment(a)} />
        <QuotedPill html={draft.quotedHtml} />
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { void session.attach(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
        <ReplyToolbar
          fields={fields}
          saveState={session.saveState}
          fromOptions={session.fromOptions}
          templates={session.templates}
          signatures={session.signatures}
          receiptsBlockedReason={blocker}
          sending={flow.sending}
          onAttach={() => fileInput.current?.click()}
          onTemplate={applyTemplate}
          onRemind={(at) => patch({ remindAt: at })}
          onSendLater={(at) => void flow.attempt({ sendAt: at })}
          sendLaterOpen={sendLaterOpen}
          onSendLaterOpenChange={setSendLaterOpen}
          onToggleTrack={() => patch({ track: !fields.track })}
          onFrom={(o) => body.current?.setSignature(session.chooseFrom(o))}
          onSignature={applySignature}
          onDiscard={() => setConfirmDiscard(true)}
          onSend={() => void flow.attempt()}
        />
        <Dialog
          open={flow.confirm !== null}
          onClose={flow.dismissConfirm}
          title={attachStop ? NO_ATTACHMENT.title : "确定无主题发送吗？"}
          footer={
            <>
              {attachStop ? (
                <Button variant="ghost" onClick={() => { flow.dismissConfirm(); fileInput.current?.click(); }}>添加附件</Button>
              ) : (
                <Button variant="ghost" onClick={flow.dismissConfirm}>取消</Button>
              )}
              <Button variant="accent" onClick={flow.confirmSend}>仍然发送</Button>
            </>
          }
        >
          <p className="t-body" style={{ color: "var(--fg-2)" }}>{attachStop ? NO_ATTACHMENT.body : "这封回复还没有填写主题。"}</p>
        </Dialog>
        <Dialog
          open={confirmDiscard}
          onClose={() => setConfirmDiscard(false)}
          title="确定丢弃此回复吗？"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmDiscard(false)}>继续编辑</Button>
              <Button variant="danger" onClick={() => { setConfirmDiscard(false); void discard(); }}>丢弃草稿</Button>
            </>
          }
        >
          <p className="t-body" style={{ color: "var(--fg-2)" }}>此回复将被永久删除。</p>
        </Dialog>
      </section>
    </>
  );
}
