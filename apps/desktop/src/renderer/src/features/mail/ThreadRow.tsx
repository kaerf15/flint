import { memo, type DragEvent, type MouseEvent } from "react";
import { BellRing, Clock, Paperclip, Star, Trash2 } from "lucide-react";
import clsx from "clsx";
import type { ThreadListItem } from "@flint/core";
import { Avatar, Checkbox, IconButton } from "../../ui";
import { receiptMarker } from "../../state/receiptText";
import { ReceiptCheck } from "../receipts/ReceiptCheck";
import { CodeChip } from "../codes/CodeChip";
import { InviteChip } from "./invite/InviteChip";
import { rowAvatar, rowSender, rowTime } from "./rowText";
import styles from "./ThreadRow.module.css";

/** DOM id of a list row, from its row key ("t12", "b:newsletters"): the listbox names its active option with it. */
export const rowDomId = (key: string): string => `row-${key}`;

export type ThreadRowProps = {
  item: ThreadListItem;
  compact: boolean;
  previewLines: 0 | 1 | 2;
  avatars: boolean;
  /** Account colour dot, shown in the unified inbox when the setting is on. */
  accountColor: string | null;
  open: boolean;
  cursor: boolean;
  checked: boolean;
  /** Some row is checked: every avatar shows its checkbox. */
  selecting?: boolean;
  now: number;
  onSelect: (item: ThreadListItem, e: MouseEvent) => void;
  onCheck?: (item: ThreadListItem) => void;
  onDragStart?: (item: ThreadListItem, e: DragEvent) => void;
  onPin: (item: ThreadListItem) => void;
  onArchive: (item: ThreadListItem) => void;
  onTrash: (item: ThreadListItem) => void;
  onSnooze: (item: ThreadListItem) => void;
};

function ThreadRowImpl({ item, compact, previewLines, avatars, accountColor, open, cursor, checked, selecting = false, now, onSelect, onCheck, onDragStart, onPin, onTrash }: ThreadRowProps) {
  const unread = item.unreadCount > 0;
  const sender = rowSender(item);
  const lead = rowAvatar(item);
  const time = rowTime(item, now);
  const marker = item.receipt ? receiptMarker(item.receipt) : null;
  const showPreview = !compact && previewLines > 0;

  return (
    <div
      role="option"
      id={rowDomId(`t${item.id}`)}
      aria-selected={open || checked}
      data-thread-id={item.id}
      draggable={onDragStart ? true : undefined}
      onDragStart={onDragStart ? (e) => onDragStart(item, e) : undefined}
      className={clsx(styles.row, "t-body", compact && styles.compact, unread && styles.unread, (open || checked) && styles.selected, !open && !checked && cursor && styles.cursor, (selecting || checked) && styles.selecting)}
      onClick={(e) => onSelect(item, e)}
    >
      {unread ? <span className="sr-only">未读</span> : null}
      {avatars ? (
        <span className={clsx(styles.lead, compact ? styles.lead24 : styles.lead32)}>
          <Avatar className={styles.avatar} address={lead.address} name={lead.name} size={compact ? 24 : 32} />
          {onCheck ? (
            <span className={styles.check} onClick={(e) => e.stopPropagation()}>
              <Checkbox checked={checked} onChange={() => onCheck(item)} ariaLabel={`选择 ${!item.subject || item.subject === "(No subject)" ? "(无主题)" : item.subject}`} />
            </span>
          ) : null}
        </span>
      ) : null}
      <div className={styles.body}>
        <div className={styles.line}>
          {unread ? <span className={styles.dot} aria-hidden /> : null}
          <span className={styles.sender}>
            {sender.draft ? <span className={styles.draftTag}>草稿{sender.text ? "，" : ""}</span> : null}
            {sender.text}
          </span>
          {item.messageCount > 1 ? <span className={clsx("t-data", styles.count)}>{item.messageCount > 999 ? "999+" : item.messageCount}</span> : null}
          <span className={clsx(styles.meta, "t-data")}>
            {item.muted ? <BellRing size={12} strokeWidth={1.5} role="img" aria-label="已静音" /> : null}
            {item.pinned ? <Star size={12} strokeWidth={1.6} fill="currentColor" className={styles.star} role="img" aria-label="已星标" /> : null}
            {marker ? <ReceiptCheck marker={marker} className={styles.receipt} /> : null}
            <span className={styles.time}>
              {time.snoozed ? <Clock size={12} strokeWidth={1.5} className={styles.snoozed} aria-hidden /> : null}
              {time.text}
            </span>
          </span>
        </div>
        <div className={styles.line}>
          <span className={styles.subject}>{!item.subject || item.subject === "(No subject)" ? "(无主题)" : item.subject}</span>
          <span className={styles.tail}>
            <InviteChip invite={item.invite} now={now} />
            <CodeChip badge={item.verificationCode} />
            {item.hasAttachments ? <Paperclip size={12} strokeWidth={1.5} role="img" aria-label="包含附件" /> : null}
            {accountColor ? <span className={styles.acct} style={{ background: accountColor }} aria-hidden /> : null}
          </span>
        </div>
        {showPreview ? <div className={clsx(styles.preview, previewLines === 2 && styles.preview2)}>{item.snippet}</div> : null}
      </div>
      {/* Foxmail-style minimal hover actions: Star + Delete only. */}
      <div className={styles.actions} aria-hidden onClick={(e) => e.stopPropagation()}>
        {item.draft ? (
          <IconButton size={24} tabIndex={-1} label="删除草稿" shortcut="#" onClick={() => onTrash(item)}><Trash2 size={14} strokeWidth={1.5} /></IconButton>
        ) : (
          <>
            <IconButton size={24} tabIndex={-1} label={item.pinned ? "取消星标" : "星标"} shortcut="s" onClick={() => onPin(item)}>
              <Star size={14} strokeWidth={1.5} fill={item.pinned ? "currentColor" : "none"} className={item.pinned ? styles.star : undefined} />
            </IconButton>
            <IconButton size={24} tabIndex={-1} label="删除" shortcut="#" onClick={() => onTrash(item)}><Trash2 size={14} strokeWidth={1.5} /></IconButton>
          </>
        )}
      </div>
    </div>
  );
}

export const ThreadRow = memo(ThreadRowImpl);
