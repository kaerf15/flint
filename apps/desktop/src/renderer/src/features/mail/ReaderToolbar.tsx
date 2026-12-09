import { useMemo, useState } from "react";
import { ArrowLeft, Forward, MoreHorizontal, Reply, ReplyAll, ShieldCheck, Trash2 } from "lucide-react";
import type { ThreadDetail } from "@flint/core";
import { flint } from "../../lib/api";
import { IconButton, Menu, useToast } from "../../ui";
import type { MenuItem } from "../../ui";
import { useApp } from "../../state/AppContext";
import { navStore, useNav } from "../../state/nav";
import { useThreadActions } from "../../state/useActions";
import { replyTarget } from "../../state/compose";
import { useInlineReply } from "../../state/inlineReply";
import type { InlineReplyMode } from "../compose/inlineReplyTypes";
import { RuleModal } from "../settings/RuleModal";
import { openDeleteForever, openMovePicker } from "./mailCommands";
import { PRINT_EVENT } from "./printThread";
import styles from "./Reader.module.css";

const ICON = { size: 17, strokeWidth: 1.6 } as const;
export const OUT_OF_INBOX = new Set(["archive", "trash", "spam", "blocked", "folder"]);

export function ReaderToolbar({ thread }: { thread: ThreadDetail | undefined }) {
  const { settings, sidebar } = useApp();
  const view = useNav((s) => s.view);
  const { run } = useThreadActions();
  const toast = useToast();
  const [ruleOpen, setRuleOpen] = useState(false);

  const full = settings.appearance.layout === "full";
  const id = thread?.id;
  const ids = id === undefined ? [] : [id];
  const target = thread ? replyTarget(thread.messages) : undefined;
  const reply = (mode: InlineReplyMode) => target && useInlineReply.getState().open({ threadId: target.threadId, messageId: target.id, mode });
  const leaveInbox = OUT_OF_INBOX.has(view);
  const inSpam = view === "spam";
  const sender = thread?.messages.findLast((m) => !m.isFromMe)?.from[0];

  const accountFolders = useMemo(() => {
    if (!thread) return [];
    return sidebar?.accounts.find((a) => a.account.id === thread.accountId)?.folders ?? [];
  }, [sidebar, thread]);

  const exportEml = async () => {
    const msg = target ?? thread?.messages.at(-1);
    if (!msg) return;
    try {
      const saved = await flint.exportMessage(msg.id);
      toast.show({ message: `已导出邮件到 ${saved}` });
    } catch {
      toast.show({ message: "导出邮件失败，请重试。", level: "error" });
    }
  };

  const moreItems: MenuItem[] = thread
    ? [
        { id: "star", label: thread.pinned ? "取消星标" : "标记星标", shortcut: "s", onSelect: () => void run({ type: "pin", pinned: !thread.pinned }, ids) },
        { id: "unread", label: "标记为未读", shortcut: "u", onSelect: () => void run({ type: "read", read: false }, ids) },
        leaveInbox
          ? { id: "inbox", label: "移至收件箱", onSelect: () => void run({ type: "inbox" }, ids) }
          : { id: "archive", label: "归档", shortcut: "e", onSelect: () => void run({ type: "archive" }, ids) },
        { type: "separator", id: "sep-org" },
        { id: "create-rule", label: "创建规则\u2026", onSelect: () => setRuleOpen(true) },
        { id: "move", label: "移动到\u2026", shortcut: "v", onSelect: () => openMovePicker(ids) },
        { type: "separator", id: "sep-file" },
        { id: "export", label: "导出邮件\u2026", onSelect: () => void exportEml() },
        { id: "print", label: "打印\u2026", shortcut: "mod+p", onSelect: () => window.dispatchEvent(new Event(PRINT_EVENT)) },
        { type: "separator", id: "sep-danger" },
        inSpam
          ? { id: "spam", label: "非垃圾邮件", shortcut: "!", onSelect: () => void run({ type: "spam", spam: false }, ids) }
          : { id: "spam", label: "标为垃圾邮件", shortcut: "!", onSelect: () => void run({ type: "spam", spam: true }, ids) },
      ]
    : [];

  return (
    <>
      <div className={`${styles.toolbar} drag`}>
        <div className={`${styles.cluster} no-drag`}>
          {full ? <IconButton label="返回列表" shortcut="Escape" onClick={() => navStore.getState().openThread(null)}><ArrowLeft {...ICON} /></IconButton> : null}
          <IconButton label="回复" shortcut="r" disabled={!target} onClick={() => reply("reply")}><Reply {...ICON} /></IconButton>
          <IconButton label="全部回复" shortcut="a" disabled={!target} onClick={() => reply("replyAll")}><ReplyAll {...ICON} /></IconButton>
          <IconButton label="转发" shortcut="f" disabled={!target} onClick={() => reply("forward")}><Forward {...ICON} /></IconButton>
          {view === "trash" ? (
            <IconButton label="彻底删除" disabled={!thread} onClick={() => openDeleteForever(ids)}><Trash2 {...ICON} /></IconButton>
          ) : (
            <IconButton label="删除" shortcut="#" disabled={!thread} onClick={() => void run({ type: "trash" }, ids)}><Trash2 {...ICON} /></IconButton>
          )}
          {inSpam ? (
            <IconButton label="非垃圾邮件" shortcut="!" disabled={!thread} onClick={() => void run({ type: "spam", spam: false }, ids)}><ShieldCheck {...ICON} /></IconButton>
          ) : null}
        </div>
        <span className={styles.grow} />
        <div className={`${styles.cluster} no-drag`}>
          <Menu items={moreItems} placement="bottom-end" trigger={<IconButton label="更多" disabled={!thread} data-snooze-anchor><MoreHorizontal {...ICON} /></IconButton>} />
        </div>
      </div>

      {thread ? (
        <RuleModal
          open={ruleOpen}
          onClose={() => setRuleOpen(false)}
          accountId={thread.accountId}
          folders={accountFolders}
          prefill={sender?.address ? { field: "from", value: sender.address } : { field: "subject", value: thread.subject || "" }}
        />
      ) : null}
    </>
  );
}
