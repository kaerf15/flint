import type { MenuItem } from "../../ui";
import type { Category, ThreadListItem } from "@flint/core";
import type { ThreadAction } from "../../state/actions";
import { CATEGORY_TITLES } from "../../state/viewMeta";

type Handlers = {
  run: (action: ThreadAction, ids: number[]) => void;
  snooze: (ids: number[]) => void;
  move: (ids: number[]) => void;
  deleteForever?: (ids: number[]) => void;
  reply: (item: ThreadListItem, mode: "reply" | "replyAll" | "forward") => void;
  block: (item: ThreadListItem) => void;
  /** Drafts view. */
  openDraft?: (item: ThreadListItem) => void;
  deleteDraft?: (item: ThreadListItem) => void;
};

const CATEGORY_ORDER: Category[] = ["people", "notifications", "newsletters"];

/**
 * "Move to People / Notifications / Newsletters" for threads currently filed under `current` (omitted from the list;
 * null for a selection spread over several). `run` is the thread-action runner; it shows the toast that offers
 * "Always for <sender>". The reader's ... menu mounts the same items with its open thread's category.
 */
export function categoryMenuItems(current: Category | null, run: (action: ThreadAction) => void): MenuItem[] {
  return CATEGORY_ORDER.filter((c) => c !== current).map((c) => ({
    id: `category-${c}`, label: `移至${CATEGORY_TITLES[c]}`, onSelect: () => run({ type: "category", category: c }),
  }));
}

/**
 * Right-click menu for a row. `ids` is the multi-selection when the row is part of it, else just this row. In Spam
 * the spam item undoes the verdict instead.
 */
export function rowMenuItems(
  item: ThreadListItem,
  ids: number[],
  h: Handlers,
  inInboxLike: boolean,
  view?: string,
  selectedItems?: ThreadListItem[],
): MenuItem[] {
  if (item.draft && h.openDraft && h.deleteDraft) {
    const { openDraft, deleteDraft } = h;
    return [
      { id: "open", label: "打开草稿", shortcut: "↵", onSelect: () => openDraft(item) },
      { id: "delete", label: "删除草稿", shortcut: "#", danger: true, onSelect: () => deleteDraft(item) },
    ];
  }
  const many = ids.length > 1;
  const scope = many && selectedItems && selectedItems.length > 0 ? selectedItems : [item];
  const allPinned = scope.every((i) => i.pinned);
  const anyUnread = scope.some((i) => i.unreadCount > 0);
  const allMuted = scope.every((i) => i.muted);
  const subject = many ? ` (${ids.length})` : "";
  const items: MenuItem[] = [];
  if (!many) {
    items.push(
      { id: "reply", label: "回复", shortcut: "r", onSelect: () => h.reply(item, "reply") },
      { id: "replyAll", label: "全部回复", shortcut: "a", onSelect: () => h.reply(item, "replyAll") },
      { id: "forward", label: "转发", shortcut: "f", onSelect: () => h.reply(item, "forward") },
      { type: "separator", id: "s1" },
    );
  }
  items.push(
    inInboxLike
      ? { id: "archive", label: `归档${subject}`, shortcut: "e", onSelect: () => h.run({ type: "archive" }, ids) }
      : { id: "inbox", label: `移至收件箱${subject}`, onSelect: () => h.run({ type: "inbox" }, ids) },
    view === "trash" && h.deleteForever
      ? { id: "delete-forever", label: `彻底删除${subject}`, danger: true, onSelect: () => h.deleteForever!(ids) }
      : { id: "trash", label: `移至已删除${subject}`, shortcut: "#", danger: true, onSelect: () => h.run({ type: "trash" }, ids) },
    { id: "pin", label: allPinned ? `取消星标${subject}` : `标记星标${subject}`, shortcut: "s", onSelect: () => h.run({ type: "pin", pinned: !allPinned }, ids) },
    { id: "read", label: anyUnread ? `标为已读${subject}` : `标为未读${subject}`, shortcut: "u", onSelect: () => h.run({ type: "read", read: anyUnread }, ids) },
    { id: "snooze", label: "稍后处理…", shortcut: "h", onSelect: () => h.snooze(ids) },
    { id: "move", label: "移动到…", shortcut: "v", onSelect: () => h.move(ids) },
    ...(inInboxLike ? categoryMenuItems(many ? null : item.category, (action) => h.run(action, ids)) : []),
    { type: "separator", id: "s2" },
    { id: "mute", label: allMuted ? `取消静音${subject}` : `静音${subject}`, shortcut: "m", onSelect: () => h.run({ type: "mute", muted: !allMuted }, ids) },
    view === "spam"
      ? { id: "spam", label: `非垃圾邮件${subject}`, shortcut: "!", onSelect: () => h.run({ type: "spam", spam: false }, ids) }
      : { id: "spam", label: "标为垃圾邮件", shortcut: "!", onSelect: () => h.run({ type: "spam", spam: true }, ids) },
  );
  if (!many) items.push({ id: "block", label: "屏蔽发件人", onSelect: () => h.block(item) });
  return items;
}
