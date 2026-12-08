import type { JSX } from "react";
import { Bell, BellRing, ChevronDown, FileText, MoreHorizontal, Paperclip, Send } from "lucide-react";
import type { Signature, Template } from "@flint/core";
import { formatPresetTime } from "../../lib/time";
import { DateTimePanel } from "../../ui/DateTimePicker";
import { IconButton } from "../../ui/IconButton";
import { Menu, type MenuItem } from "../../ui/Menu";
import { Popover } from "../../ui/Popover";
import { moreMenuItems, RECEIPTS_OFF, RECEIPTS_ON, SAVE_LABEL } from "./ComposerBar";
import { FromSelector } from "./FromSelector";
import { ReminderPicker } from "./ReminderPicker";
import type { SaveState } from "./autosave";
import type { Fields, FromOption } from "./useComposerSession";
import styles from "./InlineReplyDock.module.css";

type Props = {
  fields: Fields;
  saveState: SaveState;
  fromOptions: FromOption[];
  templates: Template[];
  signatures: Signature[];
  receiptsBlockedReason: string | null;
  sending: boolean;
  onAttach: () => void;
  onTemplate: (t: Template) => void;
  onRemind: (at: number | null) => void;
  onSendLater: (at: number) => void;
  sendLaterOpen?: boolean;
  onSendLaterOpenChange?: (open: boolean) => void;
  onToggleTrack: () => void;
  onFrom: (o: FromOption) => void;
  onSignature: (s: Signature | null) => void;
  onDiscard: () => void;
  onSend: () => void;
};

/** Bottom toolbar of the docked reply: clean tools & receipt checkbox at left, From and split Send button at right. */
export function ReplyToolbar(p: Props): JSX.Element {
  const { fields } = p;
  const now = Date.now();
  const moreItems = moreMenuItems({ fields, signatures: p.signatures, onSignature: p.onSignature, onDiscard: p.onDiscard });
  const templateItems: MenuItem[] = p.templates.length
    ? [{ type: "label", label: "插入模板" }, ...p.templates.map((t) => ({ id: `t${t.id}`, label: t.name, onSelect: () => p.onTemplate(t) }))]
    : [{ id: "none", label: "暂无模板", disabled: true, onSelect: () => undefined }];
  const remindLabel = fields.remindAt ? `跟进提醒：${formatPresetTime(fields.remindAt, now)}` : "未回复时提醒我";
  const blocker = p.receiptsBlockedReason;

  return (
    <div className={styles.toolbar}>
      <div className={styles.tools}>
        <IconButton label="添加附件" onClick={p.onAttach}><Paperclip size={16} strokeWidth={1.6} /></IconButton>
        <Menu items={templateItems} placement="top-start" trigger={<IconButton label="模板"><FileText size={16} strokeWidth={1.6} /></IconButton>} />
        <ReminderPicker
          value={fields.remindAt}
          onPick={p.onRemind}
          trigger={
            <IconButton label={remindLabel} pressed={fields.remindAt !== null}>
              {fields.remindAt ? <BellRing size={16} strokeWidth={1.6} /> : <Bell size={16} strokeWidth={1.6} />}
            </IconButton>
          }
        />
        <Menu items={moreItems} placement="top-start" trigger={<IconButton label="更多"><MoreHorizontal size={16} strokeWidth={1.6} /></IconButton>} />
        <span className={styles.sep} aria-hidden />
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
              if (!blocker) p.onToggleTrack();
            }}
          />
          <span>已读回执</span>
        </label>
        {SAVE_LABEL[p.saveState] ? (
          <span className={`t-data ${styles.saved}`} role="status" aria-live="polite">{SAVE_LABEL[p.saveState]}</span>
        ) : null}
      </div>

      <div className={styles.send}>
        <FromSelector value={fields.from} options={p.fromOptions} accountId={fields.accountId} onChange={p.onFrom} />
        <div className={styles.sendGroup}>
          <button
            type="button"
            className={styles.sendBtn}
            disabled={p.sending}
            aria-label="发送"
            onClick={p.onSend}
          >
            <Send size={13} strokeWidth={1.9} />
            <span>{p.sending ? "发送中…" : "发送"}</span>
          </button>
          <Popover
            placement="top-end"
            label="定时发送"
            open={p.sendLaterOpen}
            onOpenChange={p.onSendLaterOpenChange}
            trigger={
              <button
                type="button"
                className={styles.sendSplitBtn}
                disabled={p.sending}
                aria-label="定时发送"
                title="定时发送 (⇧⌘↩)"
              >
                <ChevronDown size={13} strokeWidth={2} />
              </button>
            }
          >
            {(close) => (
              <DateTimePanel
                title="定时发送"
                onPick={(at) => {
                  p.onSendLater(at);
                  close();
                }}
              />
            )}
          </Popover>
        </div>
      </div>
    </div>
  );
}
