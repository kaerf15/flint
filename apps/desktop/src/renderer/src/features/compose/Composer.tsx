import { useCallback, useContext, useEffect, useRef, useState, type DragEvent, type JSX, type KeyboardEvent } from "react";
import type { Editor } from "@tiptap/react";
import { Bell, BellRing, ChevronDown, Minus, MoreHorizontal, Send, X } from "lucide-react";
import type { Signature, Template } from "@flint/core";
import { AppContext } from "../../state/AppContext";
import { formatShortcutLabel, getCustomShortcuts, matchesCustomShortcut, subscribeCustomShortcuts } from "../../lib/customShortcuts";
import { formatPresetTime } from "../../lib/time";
import { readStored, writeStored } from "../../lib/storage";
import { Button } from "../../ui/Button";
import { DateTimePanel } from "../../ui/DateTimePicker";
import { Dialog } from "../../ui/Dialog";
import { IconButton } from "../../ui/IconButton";
import { Menu, type MenuItem } from "../../ui/Menu";
import { useToast } from "../../ui/Toast";
import { AttachmentChips } from "./AttachmentChips";
import { RECEIPTS_OFF, RECEIPTS_ON, SAVE_LABEL } from "./ComposerBar";
import { COMPOSER_COMMAND_EVENT, type ComposerCommand } from "../palette/composerBridge";
import { closeComposer, minimizeComposer, type ComposerEntry } from "./composerStore";
import { BodyEditor, type BodyEditorHandle } from "./editor/BodyEditor";
import { ComposeFormatBar } from "./editor/ComposeFormatBar";
import { sanitizeSignatureHtml } from "./editor/sanitize";
import { receiptBlocker } from "./receiptNote";
import { QuotedPill } from "./QuotedPill";
import { RecipientField } from "./RecipientField";
import { ReminderPicker } from "./ReminderPicker";
import { signaturesForAccount } from "./signature";
import { messageOf, useComposerSession } from "./useComposerSession";
import { NO_ATTACHMENT, NO_RECIPIENTS, useSendFlow } from "./useSendFlow";
import styles from "./Composer.module.css";

type Props = { entry: ComposerEntry; hidden: boolean };

const THREAD_LIST = '[role="listbox"][aria-label="会话列表"], [role="listbox"][aria-label="Conversations"]';
const TOOLBAR_PREF_KEY = "flint.compose.showFormatBar";

/** Puts focus back where it was before the composer opened, or on the thread list when that element is gone. */
export function restoreFocus(previous: Element | null): void {
  if (previous instanceof HTMLElement && previous.isConnected && previous !== document.body) {
    previous.focus({ preventScroll: true });
    return;
  }
  const list = document.querySelector<HTMLElement>(THREAD_LIST);
  list?.focus({ preventScroll: true });
  // A list that can't take focus: leave it on the page, where the list shortcuts work, not on the closing composer.
  if (document.activeElement !== list && document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

/** Foxmail-inspired full composer. Stays mounted while minimized so the editor keeps its state. */
export function Composer({ entry, hidden }: Props): JSX.Element {
  const session = useComposerSession({ id: entry.id, init: entry.init }, { trackMeta: true, discardEmptyOnUnmount: true });
  const { fields, draft, patch } = session;
  const toast = useToast();
  const body = useRef<BodyEditorHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [showToolbar, setShowToolbar] = useState(() => readStored(TOOLBAR_PREF_KEY) !== "0");
  const [dragging, setDragging] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [sendLaterOpen, setSendLaterOpen] = useState(false);
  const [sendShortcutLabel, setSendShortcutLabel] = useState(() => formatShortcutLabel(getCustomShortcuts().sendMail));
  useEffect(() => subscribeCustomShortcuts(() => setSendShortcutLabel(formatShortcutLabel(getCustomShortcuts().sendMail))), []);
  // Read during the first render, before the composer's own fields take focus.
  const [opener] = useState(() => document.activeElement);
  const finish = () => {
    closeComposer(entry.id);
    restoreFocus(opener);
  };
  const flow = useSendFlow(session, finish);
  const selfAddresses = useContext(AppContext)?.selfAddresses ?? [];
  const closeRef = useRef<() => void>(() => undefined);
  const commandRef = useRef<(c: ComposerCommand) => void>(() => undefined);
  const onEditorReady = useCallback((ed: Editor | null) => setEditor(ed), []);

  // The command palette applies a template or switches From in this composer.
  useEffect(() => {
    const onCommand = (e: Event) => {
      const c = (e as CustomEvent<ComposerCommand>).detail;
      if (c.composerId === entry.id) commandRef.current(c);
    };
    window.addEventListener(COMPOSER_COMMAND_EVENT, onCommand);
    return () => window.removeEventListener(COMPOSER_COMMAND_EVENT, onCommand);
  }, [entry.id]);

  // Escape closes the composer (draft saved) even when focus is on the page rather than inside it.
  useEffect(() => {
    if (hidden) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as Element | null;
      if (t && t !== document.body && t.closest("[role=dialog],[role=menu],[role=listbox],[role=tooltip],input,textarea,[contenteditable=true]")) return;
      if (document.querySelector("[role=menu],[role=dialog][aria-modal=true]")) return;
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [hidden]);

  if (!fields || !draft) {
    return <div className={`t-body ${styles.loading}`}>{session.error ?? "正在打开草稿"}</div>;
  }

  // The live check wins. Core's reason on the draft is a snapshot from when it opened, so it only stands in until settings load.
  const blocker =
    receiptBlocker({ settings: session.settings, recipients: [...fields.to, ...fields.cc, ...fields.bcc], selfAddresses }) ??
    (session.settings ? null : draft.trackingBlockedReason ?? null);
  const sendProblem = flow.problem;
  const recipientProblem = sendProblem === NO_RECIPIENTS;
  const attachStop = flow.confirm?.stop === "no_attachment";

  const close = async () => {
    await session.close();
    finish();
  };
  closeRef.current = () => void close();
  const discard = async () => {
    await session.discard();
    finish();
  };
  const saveToDrafts = async () => {
    session.keep();
    try {
      await session.flush();
      toast.show({ message: "已保存至草稿箱" });
    } catch (err) {
      toast.show({ message: `保存草稿失败：${messageOf(err)}` });
    }
  };
  const toggleToolbar = () => {
    setShowToolbar((prev) => {
      const next = !prev;
      writeStored(TOOLBAR_PREF_KEY, next ? "1" : "0");
      return next;
    });
  };
  const applyTemplate = (t: Template) => {
    if (t.subject && fields.subject.trim() === "") patch({ subject: t.subject });
    body.current?.insertHtml(sanitizeSignatureHtml(t.html));
  };
  const applySignature = (sig: Signature | null) => {
    patch({ signatureId: sig?.id ?? null });
    body.current?.setSignature(sig);
  };
  commandRef.current = (c) => {
    if ("template" in c) {
      applyTemplate(c.template);
      return;
    }
    const option = session.fromOptions.find((o) => o.address === c.from);
    if (option) body.current?.setSignature(session.chooseFrom(option));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.shiftKey) {
      e.preventDefault();
      setSendLaterOpen(true);
    } else if (matchesCustomShortcut(e.nativeEvent, "sendMail")) {
      e.preventDefault();
      void flow.attempt();
    } else if (
      e.key === "Escape" &&
      !e.defaultPrevented &&
      !hidden &&
      e.currentTarget.contains(e.target as Node) &&
      !document.querySelector("[role=menu]") &&
      !document.querySelector('[role="dialog"]:not([aria-label="写邮件"])') &&
      !document.querySelector('[role=listbox]:not([aria-label="Conversations"]):not([aria-label="会话列表"]):not([aria-label="联系人"])')
    ) {
      e.preventDefault();
      void close();
    }
  };
  const onDrop = (e: DragEvent) => {
    setDragging(false);
    if (e.defaultPrevented || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    void session.attach(Array.from(e.dataTransfer.files));
  };
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

  const accountSigs = signaturesForAccount(session.signatures, fields.accountId);
  const moreMenu: MenuItem[] = [
    { id: "save-draft", label: "保存至草稿箱", onSelect: () => void saveToDrafts() },
    { type: "separator" },
    { id: "send-later", label: "定时发送…", onSelect: () => setSendLaterOpen(true) },
    ...(!showToolbar ? [{ id: "attach", label: "添加附件…", onSelect: () => fileInput.current?.click() }] : []),
    ...(session.templates.length > 0
      ? [
          { type: "separator" as const },
          { type: "label" as const, label: "插入模板" },
          ...session.templates.map((t) => ({ id: `tpl-${t.id}`, label: t.name, onSelect: () => applyTemplate(t) })),
        ]
      : []),
    ...(accountSigs.length > 0
      ? [
          { type: "separator" as const },
          { type: "label" as const, label: "签名" },
          { id: "sig-none", label: "无签名", checked: fields.signatureId === null, onSelect: () => applySignature(null) },
          ...accountSigs.map((s) => ({ id: `sig-${s.id}`, label: s.name, checked: fields.signatureId === s.id, onSelect: () => applySignature(s) })),
        ]
      : []),
    { type: "separator" },
    { id: "toggle-toolbar", label: "显示文字工具栏", checked: showToolbar, onSelect: toggleToolbar },
    { type: "separator" },
    { id: "discard", label: "丢弃草稿", danger: true, onSelect: () => setConfirmDiscard(true) },
  ];

  const currentFrom = session.fromOptions.find((o) => o.address === fields.from && o.accountId === fields.accountId);
  const fromDisplay = currentFrom?.name ? `${currentFrom.name}<${fields.from}>` : fields.from;
  const fromMenuItems: MenuItem[] = session.fromOptions.map((o) => ({
    id: `${o.accountId}:${o.address}`,
    label: o.name ? `${o.name}<${o.address}>` : o.address,
    checked: o.address === fields.from && o.accountId === fields.accountId,
    onSelect: () => body.current?.setSignature(session.chooseFrom(o)),
  }));

  return (
    <div
      className={styles.panel}
      hidden={hidden}
      role="dialog"
      aria-label="写邮件"
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        if (hasFiles(e)) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {/* Minimal Foxmail-style top strip */}
      <div className={`${styles.topBar} drag`}>
        <div className={`${styles.group} no-drag`}>
          <IconButton label="关闭并保存草稿" onClick={() => void close()}>
            <X size={16} strokeWidth={1.6} />
          </IconButton>
          <IconButton label="最小化" onClick={() => minimizeComposer(entry.id)}>
            <Minus size={16} strokeWidth={1.6} />
          </IconButton>
          <span className={`t-data ${styles.saved}`} role="status" aria-live="polite">
            {SAVE_LABEL[session.saveState]}
          </span>
        </div>
        <div className={`${styles.group} no-drag`}>
          <Menu
            items={moreMenu}
            placement="bottom-end"
            trigger={
              <button type="button" className={styles.moreBtn} aria-label="更多" title="更多操作">
                <MoreHorizontal size={18} strokeWidth={1.8} />
              </button>
            }
          />
        </div>
      </div>

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void session.attach(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <input
        ref={imageInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) body.current?.insertImages(files);
          e.target.value = "";
        }}
      />

      {/* Recipient, CC/BCC, Subject header rows */}
      <div className={styles.headers}>
        <RecipientField
          label="收件人"
          value={fields.to}
          autoFocus={(draft.mode === "new" || draft.mode === "forward") && fields.to.length === 0}
          placeholder=""
          invalid={recipientProblem}
          onChange={(to) => {
            patch({ to });
            if (to.length) flow.clearProblem();
          }}
          trailing={
            <>
              {showCc || fields.cc.length ? null : (
                <button type="button" className={styles.reveal} onClick={() => setShowCc(true)}>
                  抄送
                </button>
              )}
              {showBcc || fields.bcc.length ? null : (
                <button type="button" className={styles.reveal} onClick={() => setShowBcc(true)}>
                  密送
                </button>
              )}
            </>
          }
        />
        {showCc || fields.cc.length ? (
          <RecipientField label="抄送" value={fields.cc} autoFocus={showCc && fields.cc.length === 0} onChange={(cc) => patch({ cc })} />
        ) : null}
        {showBcc || fields.bcc.length ? (
          <RecipientField label="密送" value={fields.bcc} autoFocus={showBcc && fields.bcc.length === 0} onChange={(bcc) => patch({ bcc })} />
        ) : null}
        <div className={styles.subjectRow}>
          <span className={styles.subjectLabel}>主题：</span>
          <input
            className={styles.subjectInput}
            value={fields.subject}
            placeholder=""
            aria-label="主题"
            spellCheck
            onChange={(e) => patch({ subject: e.target.value })}
          />
        </div>
      </div>

      {/* Static Foxmail formatting & attachment bar */}
      {showToolbar ? (
        <ComposeFormatBar
          editor={editor}
          plainTextOnly={session.settings?.compose.plainTextOnly}
          onAttach={() => fileInput.current?.click()}
          onInsertImage={() => imageInput.current?.click()}
        />
      ) : null}

      {/* Alerts & attachments */}
      {sendProblem ? (
        <div className={`t-data ${styles.error}`} role="alert">
          {sendProblem}
        </div>
      ) : null}
      {session.error ? (
        <div className={`t-data ${styles.error}`} role="alert">
          {session.error}
        </div>
      ) : null}

      {/* Main writing canvas */}
      <div className={styles.scroll}>
        <div className={styles.canvas}>
          <AttachmentChips attachments={fields.attachments} pathless={session.pathless} onRemove={(a) => void session.removeAttachment(a)} />
          <div className={styles.body}>
            <BodyEditor
              handleRef={body}
              onEditorReady={onEditorReady}
              hideFloatingBar={showToolbar}
              initialHtml={draft.html}
              placeholder=""
              autoFocus={(draft.mode !== "new" && draft.mode !== "forward") || fields.to.length > 0}
              plainTextOnly={session.settings?.compose.plainTextOnly}
              onChange={(html) => patch({ html })}
              onFiles={(files) => void session.attach(files)}
            />
          </div>
          <QuotedPill html={draft.quotedHtml} />
        </div>
      </div>

      {/* Foxmail-style bottom footer bar */}
      <div className={styles.footer}>
        <div className={styles.footerLeft}>
          <span className={styles.fromPrefix}>发送</span>
          {session.fromOptions.length > 1 ? (
            <Menu
              items={fromMenuItems}
              placement="top-start"
              trigger={
                <button type="button" className={styles.fromTrigger} aria-label="选择发件账户">
                  <span className={styles.fromText}>{fromDisplay}</span>
                  <ChevronDown size={13} strokeWidth={1.8} />
                </button>
              }
            />
          ) : (
            <span className={styles.fromStatic}>{fromDisplay}</span>
          )}

          <span className={styles.footerSep} aria-hidden />

          <label
            className={blocker ? `${styles.receiptToggle} ${styles.receiptDisabled}` : styles.receiptToggle}
            title={blocker ?? (fields.track ? RECEIPTS_ON : RECEIPTS_OFF)}
          >
            <input
              type="checkbox"
              className={styles.receiptCheckbox}
              checked={!blocker && fields.track}
              disabled={!!blocker}
              onChange={() => {
                if (!blocker) patch({ track: !fields.track });
              }}
            />
            <span>已读回执</span>
          </label>

          <span className={styles.footerSep} aria-hidden />

          <ReminderPicker
            value={fields.remindAt}
            onPick={(remindAt) => patch({ remindAt })}
            trigger={
              <IconButton
                size={28}
                label={fields.remindAt ? `跟进提醒：${formatPresetTime(fields.remindAt, Date.now())}` : "未回复时提醒我"}
                pressed={fields.remindAt !== null}
              >
                {fields.remindAt ? <BellRing size={15} strokeWidth={1.7} /> : <Bell size={15} strokeWidth={1.7} />}
              </IconButton>
            }
          />
        </div>

        <div className={styles.sendGroup}>
          <button
            type="button"
            className={styles.sendBtn}
            disabled={flow.sending}
            aria-label="发送"
            title={sendShortcutLabel ? `发送 (${sendShortcutLabel})` : "发送"}
            onClick={() => void flow.attempt()}
          >
            <Send size={14} strokeWidth={1.9} />
            <span>{flow.sending ? "发送中…" : "发送"}</span>
          </button>
          <button
            type="button"
            className={styles.sendSplitBtn}
            disabled={flow.sending}
            aria-label="定时发送"
            title="定时发送 (⇧⌘↩)"
            onClick={() => setSendLaterOpen(true)}
          >
            <ChevronDown size={14} strokeWidth={2} />
          </button>
        </div>
      </div>

      {dragging ? <div className={`t-body ${styles.drop}`}>拖放文件以添加附件</div> : null}

      <Dialog open={sendLaterOpen} onClose={() => setSendLaterOpen(false)} title="定时发送" width={340}>
        <DateTimePanel
          title="选择发送时间"
          onPick={(at) => {
            setSendLaterOpen(false);
            void flow.attempt({ sendAt: at });
          }}
        />
      </Dialog>

      <Dialog
        open={flow.confirm !== null}
        onClose={flow.dismissConfirm}
        title={attachStop ? NO_ATTACHMENT.title : "确定无主题发送吗？"}
        footer={
          <>
            {attachStop ? (
              <Button
                variant="ghost"
                onClick={() => {
                  flow.dismissConfirm();
                  fileInput.current?.click();
                }}
              >
                添加附件
              </Button>
            ) : (
              <Button variant="ghost" onClick={flow.dismissConfirm}>
                添加主题
              </Button>
            )}
            <Button variant="accent" onClick={flow.confirmSend}>
              仍然发送
            </Button>
          </>
        }
      >
        <p className="t-body" style={{ color: "var(--fg-2)" }}>
          {attachStop ? NO_ATTACHMENT.body : "这封邮件还没有填写主题。"}
        </p>
      </Dialog>

      <Dialog
        open={confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        title="确定丢弃此草稿吗？"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDiscard(false)}>
              保留草稿
            </Button>
            <Button variant="danger" onClick={() => void discard()}>
              丢弃草稿
            </Button>
          </>
        }
      >
        <p className="t-body" style={{ color: "var(--fg-2)" }}>
          此草稿将被永久删除。
        </p>
      </Dialog>
    </div>
  );
}
