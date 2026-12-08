import { useMemo, useRef, useState } from "react";
import { Activity, Archive, CalendarClock, ChevronRight, Clock, Feather, FileText, Folder, Inbox, Send, ShieldAlert, Star, Trash2 } from "lucide-react";
import clsx from "clsx";
import { useShallow } from "zustand/react/shallow";
import type { AccountId, Folder as MailFolder } from "@flint/core";
import { flint } from "../lib/api";
import { isMac } from "../lib/host";
import { Button, ContextMenu, Dialog, Input, useToast } from "../ui";
import { useApp } from "../state/AppContext";
import type { ThreadAction } from "../state/actions";
import { listStore } from "../state/listStore";
import { navStore, useNav, type NavTarget } from "../state/nav";
import { useThreadActions } from "../state/useActions";
import { isActiveTarget, moreFolders, sidebarCounts } from "../state/sidebarModel";
import { compose } from "../features/mail/mailCommands";
import { NavItem } from "./NavItem";
import { SidebarFooterNav } from "./SidebarFooterNav";
import styles from "./Sidebar.module.css";

const ICON = { size: 15, strokeWidth: 1.6 } as const;
const SYNCABLE_VIEWS = new Set(["inbox", "folder", "sent", "archive", "pinned", "snoozed", "trash", "spam"]);

type Props = { rail: boolean; onNavigated?: () => void };

export function Sidebar({ rail, onNavigated }: Props) {
  const { sidebar, accounts, settings } = useApp();
  const nav = useNav(
    useShallow((s) => ({
      view: s.view,
      accountId: s.accountId,
      folderId: s.folderId,
      category: s.category,
      search: s.search,
      searchOpen: s.searchOpen,
      settingsOpen: s.settingsOpen,
      expanded: s.expanded,
    })),
  );
  const { run } = useThreadActions();
  const dropAs = (action: ThreadAction) => (ids: number[]) => void run(action, ids);
  const toast = useToast();

  // Right-click account -> 新建文件夹 modal state
  const [newFolderAccount, setNewFolderAccount] = useState<AccountId | null>(null);
  const [newFolderName, setNewFolderName] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);

  const openNewFolder = (accountId: AccountId) => {
    setNewFolderAccount(accountId);
    setNewFolderName("");
  };

  const createFolder = async () => {
    if (!newFolderAccount || !newFolderName.trim()) return;
    setCreatingFolder(true);
    try {
      const created = await flint.createFolder(newFolderAccount, newFolderName.trim());
      setNewFolderAccount(null);
      setNewFolderName("");
      toast.show({ message: `已创建文件夹“${created.name}”` });
    } catch (e) {
      toast.show({ message: (e as Error)?.message || "新建文件夹失败，请重试。", level: "error" });
    } finally {
      setCreatingFolder(false);
    }
  };

  const dropInFolder = (f: Pick<MailFolder, "id" | "name" | "accountId">) => (ids: number[]) => {
    const accountOf = new Map(listStore.getState().raw.map((i) => [i.id, i.accountId]));
    if (ids.some((id) => accountOf.get(id) !== f.accountId)) {
      toast.show({ message: `无法移动到“${f.name}”：会话只能移动到所属账户内的文件夹。`, level: "error" });
      return;
    }
    void run({ type: "move", folderId: f.id, folderName: f.name }, ids);
  };

  const counts = useMemo(() => sidebarCounts(sidebar), [sidebar]);
  const multi = accounts.length > 1;
  const sidebarAccounts = sidebar?.accounts ?? [];

  const lastSyncTrigger = useRef<number>(0);
  const go = (target: NavTarget, label?: string) => {
    navStore.getState().go(target, label);
    onNavigated?.();
    if (target.view === "contacts") return;
    void listStore.getState().refresh();
    // Only trigger a background sync when navigating to a synced mail folder and auto-sync isn't set to manual-only.
    if (!SYNCABLE_VIEWS.has(target.view)) return;
    if ((settings.sync.pollIntervalMinutes ?? 15) <= 0) return;
    const now = Date.now();
    const anySyncing = sidebar?.accounts.some((a) => (!target.accountId || a.account.id === target.accountId) && a.sync.state === "syncing");
    if (!anySyncing && now - lastSyncTrigger.current > 10_000) {
      lastSyncTrigger.current = now;
      void flint.syncNow(target.accountId).catch(() => {});
    }
  };

  const active = (t: { view: string; accountId?: string; folderId?: number }) =>
    !nav.settingsOpen && !(nav.searchOpen && nav.search.trim()) && isActiveTarget(nav, t) && !nav.category;

  const isAccountExpanded = (accountId: string) => nav.expanded[`acct:${accountId}`] !== false;
  const toggleAccount = (accountId: string) => {
    const key = `acct:${accountId}`;
    const current = isAccountExpanded(accountId);
    navStore.setState((s) => ({ expanded: { ...s.expanded, [key]: !current } }));
  };

  const isAccountMoreOpen = (accountId: string) => nav.expanded[`acct-more:${accountId}`] === true;
  const toggleAccountMore = (accountId: string) => {
    const key = `acct-more:${accountId}`;
    const current = isAccountMoreOpen(accountId);
    navStore.setState((s) => ({ expanded: { ...s.expanded, [key]: !current } }));
  };

  const renderSecondaryFolders = (accountId?: string, depth: 0 | 1 = 0) => (
    <>
      <NavItem
        depth={depth}
        icon={<Star {...ICON} />}
        label="星标邮件"
        active={active({ view: "pinned", accountId })}
        onClick={() => go({ view: "pinned", accountId })}
        rail={rail}
        shortcut={accountId ? undefined : "g p"}
      />
      <NavItem
        depth={depth}
        icon={<Trash2 {...ICON} />}
        label="已删除"
        active={active({ view: "trash", accountId })}
        onClick={() => go({ view: "trash", accountId })}
        rail={rail}
        onDropThreads={dropAs({ type: "trash" })}
      />
      <NavItem
        depth={depth}
        icon={<ShieldAlert {...ICON} />}
        label="垃圾箱"
        count={accountId ? undefined : counts.spam}
        active={active({ view: "spam", accountId })}
        onClick={() => go({ view: "spam", accountId })}
        rail={rail}
        onDropThreads={dropAs({ type: "spam", spam: true })}
      />
      <NavItem
        depth={depth}
        icon={<Archive {...ICON} />}
        label="归档"
        active={active({ view: "archive", accountId })}
        onClick={() => go({ view: "archive", accountId })}
        rail={rail}
        onDropThreads={dropAs({ type: "archive" })}
      />
    </>
  );

  const renderCoreFolders = (accountId?: string, depth: 0 | 1 = 0, customFolders: MailFolder[] = [], compactSecondary = false) => {
    const inboxCount = accountId ? (counts.byAccount[accountId] ?? 0) : counts.inbox;
    const moreOpen = accountId ? isAccountMoreOpen(accountId) : false;
    return (
      <>
        <NavItem
          depth={depth}
          icon={<Inbox {...ICON} />}
          label="收件箱"
          count={inboxCount}
          active={active({ view: "inbox", accountId })}
          onClick={() => go({ view: "inbox", accountId })}
          rail={rail}
          shortcut={accountId ? undefined : "g i"}
          onDropThreads={dropAs({ type: "inbox" })}
        />
        {!compactSecondary ? (
          <NavItem
            depth={depth}
            icon={<Star {...ICON} />}
            label="星标邮件"
            active={active({ view: "pinned", accountId })}
            onClick={() => go({ view: "pinned", accountId })}
            rail={rail}
            shortcut={accountId ? undefined : "g p"}
          />
        ) : null}
        <NavItem
          depth={depth}
          icon={<Send {...ICON} />}
          label="已发送"
          active={active({ view: "sent", accountId })}
          onClick={() => go({ view: "sent", accountId })}
          rail={rail}
          shortcut={accountId ? undefined : "g s"}
        />
        <NavItem
          depth={depth}
          icon={<FileText {...ICON} />}
          label="草稿"
          count={accountId ? undefined : counts.drafts}
          countNoun=""
          active={active({ view: "drafts", accountId })}
          onClick={() => go({ view: "drafts", accountId })}
          rail={rail}
          shortcut={accountId ? undefined : "g d"}
        />
        {!compactSecondary ? (
          <>
            <NavItem
              depth={depth}
              icon={<Trash2 {...ICON} />}
              label="已删除"
              active={active({ view: "trash", accountId })}
              onClick={() => go({ view: "trash", accountId })}
              rail={rail}
              onDropThreads={dropAs({ type: "trash" })}
            />
            <NavItem
              depth={depth}
              icon={<ShieldAlert {...ICON} />}
              label="垃圾箱"
              count={accountId ? undefined : counts.spam}
              active={active({ view: "spam", accountId })}
              onClick={() => go({ view: "spam", accountId })}
              rail={rail}
              onDropThreads={dropAs({ type: "spam", spam: true })}
            />
            <NavItem
              depth={depth}
              icon={<Archive {...ICON} />}
              label="归档"
              active={active({ view: "archive", accountId })}
              onClick={() => go({ view: "archive", accountId })}
              rail={rail}
              onDropThreads={dropAs({ type: "archive" })}
            />
          </>
        ) : null}
        {customFolders.map((f) => (
          <NavItem
            key={f.id}
            depth={depth}
            icon={<Folder {...ICON} />}
            label={f.name}
            count={f.unread}
            active={active({ view: "folder", accountId: f.accountId, folderId: f.id })}
            onClick={() => go({ view: "folder", accountId: f.accountId, folderId: f.id }, f.name)}
            onDropThreads={dropInFolder(f)}
          />
        ))}
        {compactSecondary && accountId ? (
          <>
            <button
              type="button"
              className={styles.moreToggle}
              aria-expanded={moreOpen}
              onClick={() => toggleAccountMore(accountId)}
            >
              <ChevronRight size={12} strokeWidth={1.8} className={clsx(styles.accountCaret, moreOpen && styles.accountCaretOpen)} aria-hidden />
              <span>{moreOpen ? "收起更多" : "更多文件夹"}</span>
            </button>
            {moreOpen ? renderSecondaryFolders(accountId, depth) : null}
          </>
        ) : null}
      </>
    );
  };

  return (
    <nav className={clsx(styles.sidebar, rail && styles.rail)} aria-label="邮箱">
      <div className={clsx(styles.topArea, isMac() && styles.topAreaMac, "drag")}>
        <button type="button" className={clsx(styles.composeBtn, "no-drag")} onClick={compose}>
          <Feather size={15} strokeWidth={1.8} aria-hidden />
          <span>写邮件</span>
        </button>
      </div>

      <div className={styles.scroll}>
        {multi ? (
          <div className={styles.group}>
            <NavItem
              icon={<Inbox {...ICON} />}
              label="全部收件箱"
              count={counts.inbox}
              active={active({ view: "inbox" })}
              onClick={() => go({ view: "inbox" })}
              rail={rail}
              shortcut="g i"
              onDropThreads={dropAs({ type: "inbox" })}
            />
            <NavItem
              icon={<Star {...ICON} />}
              label="星标邮件"
              active={active({ view: "pinned" })}
              onClick={() => go({ view: "pinned" })}
              rail={rail}
              shortcut="g p"
            />
            <NavItem
              icon={<FileText {...ICON} />}
              label="草稿"
              count={counts.drafts}
              countNoun=""
              active={active({ view: "drafts" })}
              onClick={() => go({ view: "drafts" })}
              rail={rail}
              shortcut="g d"
            />
            <NavItem
              icon={<Archive {...ICON} />}
              label="归档"
              active={active({ view: "archive" })}
              onClick={() => go({ view: "archive" })}
              rail={rail}
              onDropThreads={dropAs({ type: "archive" })}
            />
          </div>
        ) : null}

        {accounts.length === 0 ? (
          <div className={styles.group}>{renderCoreFolders(undefined, 0, [])}</div>
        ) : !multi ? (
          (() => {
            const only = accounts[0]!;
            const acctMeta = sidebarAccounts.find((a) => a.account.id === only.id);
            const acctFolders = moreFolders(acctMeta?.folders ?? []);
            const sync = acctMeta?.sync;
            const statusTitle = sync?.state === "auth_error"
              ? "需要重新登录"
              : sync?.state === "offline"
                ? "当前离线，请检查网络或代理设置"
                : sync?.state === "error"
                  ? (sync.error || "同步失败")
                  : null;
            const open = isAccountExpanded(only.id);
            return (
              <div className={styles.accountBlock}>
                <ContextMenu items={[{ id: "new-folder", label: "新建文件夹", onSelect: () => openNewFolder(only.id) }]}>
                  <button
                    type="button"
                    className={styles.accountHeader}
                    aria-expanded={open}
                    onClick={() => toggleAccount(only.id)}
                  >
                    <ChevronRight size={12} strokeWidth={1.8} className={clsx(styles.accountCaret, open && styles.accountCaretOpen)} aria-hidden />
                    <span className={styles.accountName} title={only.email}>{only.email}</span>
                    {statusTitle ? (
                      <span
                        className={clsx(styles.accountStatusDot, sync?.state === "auth_error" ? styles.accountStatusDanger : styles.accountStatusWarn)}
                        title={statusTitle}
                        aria-label={statusTitle}
                      />
                    ) : null}
                  </button>
                </ContextMenu>
                {open ? <div className={styles.group}>{renderCoreFolders(undefined, 1, acctFolders, false)}</div> : null}
              </div>
            );
          })()
        ) : (
          accounts.map((acct) => {
            const acctMeta = sidebarAccounts.find((a) => a.account.id === acct.id);
            const acctFolders = moreFolders(acctMeta?.folders ?? []);
            const sync = acctMeta?.sync;
            const statusTitle = sync?.state === "auth_error"
              ? "需要重新登录"
              : sync?.state === "offline"
                ? "当前离线，请检查网络或代理设置"
                : sync?.state === "error"
                  ? (sync.error || "同步失败")
                  : null;
            const open = isAccountExpanded(acct.id);
            return (
              <div key={acct.id} className={styles.accountBlock}>
                <ContextMenu items={[{ id: "new-folder", label: "新建文件夹", onSelect: () => openNewFolder(acct.id) }]}>
                  <button
                    type="button"
                    className={styles.accountHeader}
                    aria-expanded={open}
                    onClick={() => toggleAccount(acct.id)}
                  >
                    <ChevronRight size={12} strokeWidth={1.8} className={clsx(styles.accountCaret, open && styles.accountCaretOpen)} aria-hidden />
                    <span className={styles.accountName} title={acct.email}>{acct.email}</span>
                    {statusTitle ? (
                      <span
                        className={clsx(styles.accountStatusDot, sync?.state === "auth_error" ? styles.accountStatusDanger : styles.accountStatusWarn)}
                        title={statusTitle}
                        aria-label={statusTitle}
                      />
                    ) : null}
                  </button>
                </ContextMenu>
                {open ? <div className={styles.group}>{renderCoreFolders(acct.id, 1, acctFolders, true)}</div> : null}
              </div>
            );
          })
        )}

        {counts.awaitingApproval > 0 || counts.scheduled > 0 || counts.snoozed > 0 ? (
          <div className={styles.section}>
            {counts.awaitingApproval > 0 ? (
              <NavItem
                icon={<Activity {...ICON} />}
                label="待审批发送"
                count={counts.awaitingApproval}
                tone="warn"
                countNoun="项待审批"
                active={active({ view: "agent_activity" })}
                onClick={() => go({ view: "agent_activity" })}
                rail={rail}
              />
            ) : null}
            {counts.scheduled > 0 ? (
              <NavItem
                icon={<CalendarClock {...ICON} />}
                label="定时发送"
                count={counts.scheduled}
                countNoun=""
                active={active({ view: "scheduled" })}
                onClick={() => go({ view: "scheduled" })}
                rail={rail}
              />
            ) : null}
            {counts.snoozed > 0 ? (
              <NavItem
                icon={<Clock {...ICON} />}
                label="稍后处理"
                count={counts.snoozed}
                countNoun=""
                active={active({ view: "snoozed" })}
                onClick={() => go({ view: "snoozed" })}
                rail={rail}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {!rail ? <SidebarFooterNav /> : null}

      <Dialog
        open={newFolderAccount !== null}
        onClose={() => setNewFolderAccount(null)}
        title="新建文件夹"
        width={360}
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewFolderAccount(null)}>取消</Button>
            <Button variant="accent" disabled={creatingFolder || !newFolderName.trim()} onClick={() => void createFolder()}>
              {creatingFolder ? "创建中…" : "创建"}
            </Button>
          </>
        }
      >
        <Input
          autoFocus
          value={newFolderName}
          placeholder="输入文件夹名称"
          aria-label="文件夹名称"
          onChange={(e) => setNewFolderName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void createFolder(); }}
        />
      </Dialog>
    </nav>
  );
}
