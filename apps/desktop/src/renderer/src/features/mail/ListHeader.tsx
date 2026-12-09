import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ListFilter, MoreHorizontal } from "lucide-react";
import clsx from "clsx";
import { useShallow } from "zustand/react/shallow";
import type { Category, ThreadId } from "@flint/core";
import { flint } from "../../lib/api";
import { Button, Dialog, IconButton, Menu, useToast } from "../../ui";
import type { MenuItem } from "../../ui";
import { PaneHeader } from "../../shell/PaneHeader";
import { SyncButton } from "../../shell/SyncButton";
import { useApp } from "../../state/AppContext";
import { listStore, useList } from "../../state/listStore";
import { attachmentsFilterable, filterable, navStore, useNav, type ListFilter as Filter } from "../../state/nav";
import { syncSummary } from "../../state/sidebarModel";
import { useThreadActions } from "../../state/useActions";
import { CATEGORY_TITLES, viewTitle } from "../../state/viewMeta";
import { BUNDLE_CONFIRM_OVER, bundleThreadIds } from "./mailCommands";
import styles from "./ListHeader.module.css";

const SCOPED_VIEWS = new Set(["inbox", "pinned", "drafts", "sent", "trash", "archive", "snoozed", "spam", "blocked"]);
const ICON = { size: 16, strokeWidth: 1.5 } as const;

type BundleCategory = "notifications" | "newsletters";
const isBundleCategory = (c: Category | undefined): c is BundleCategory => c === "notifications" || c === "newsletters";
export type BundleTriage = "read" | "archive";
type Pending = { category: BundleCategory; kind: BundleTriage; ids: ThreadId[] };

export function useBundleTriage(): { triage: (category: BundleCategory, kind: BundleTriage) => Promise<void>; dialog: ReactNode } {
  const { run } = useThreadActions();
  const toast = useToast();
  const [pending, setPending] = useState<Pending | null>(null);

  const apply = useCallback((p: Pending) => void (p.kind === "read" ? run({ type: "read", read: true }, p.ids) : run({ type: "archive" }, p.ids)), [run]);
  const triage = useCallback(async (category: BundleCategory, kind: BundleTriage) => {
    let ids: ThreadId[];
    try {
      ids = await bundleThreadIds(category, navStore.getState().accountId, kind === "read");
    } catch {
      toast.show({ message: `无法读取${CATEGORY_TITLES[category]}，请重试。`, level: "error" });
      return;
    }
    if (ids.length === 0) return;
    if (ids.length > BUNDLE_CONFIRM_OVER) setPending({ category, kind, ids });
    else apply({ category, kind, ids });
  }, [apply, toast]);

  const verb = pending?.kind === "read" ? "标为已读" : "归档";
  const dialog = (
    <Dialog
      open={pending !== null}
      onClose={() => setPending(null)}
      title={pending ? `将“${CATEGORY_TITLES[pending.category]}”中的邮件${pending.kind === "read" ? "全部标为已读" : "全部归档"}？` : ""}
      footer={
        <>
          <Button variant="ghost" onClick={() => setPending(null)}>取消</Button>
          <Button variant="accent" onClick={() => { if (pending) apply(pending); setPending(null); }}>{verb} {pending?.ids.length}</Button>
        </>
      }
    >
      <p className="t-body">
        {pending?.kind === "read"
          ? `将把 ${pending.ids.length} 个未读会话标为已读。`
          : `将把 ${pending?.ids.length ?? 0} 个会话移出收件箱。`}操作后可立即撤销。
      </p>
    </Dialog>
  );
  return { triage, dialog };
}

const FILTER_LABELS: Record<Filter, string> = { all: "全部邮件", unread: "仅看未读", attachments: "包含附件" };

export function ListHeader() {
  const { accounts, sidebar } = useApp();
  const nav = useNav(useShallow((s) => ({
    view: s.view, accountId: s.accountId, folderId: s.folderId, category: s.category, search: s.search, searchOpen: s.searchOpen, listFilter: s.listFilter,
  })));
  const hasTrashItems = useList((s) => s.raw.length > 0);
  const toast = useToast();
  const [emptyOpen, setEmptyOpen] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const { triage, dialog } = useBundleTriage();
  const folders = sidebar?.accounts.flatMap((a) => a.folders) ?? [];
  const title = viewTitle(nav, folders);
  const scoped = accounts.length > 1 && SCOPED_VIEWS.has(nav.view) && !(nav.searchOpen && nav.search.trim());
  const bundle = isBundleCategory(nav.category) ? nav.category : null;
  const sync = useMemo(() => syncSummary(sidebar), [sidebar]);
  const inTrash = nav.view === "trash" && !(nav.searchOpen && nav.search.trim());
  const scopedAccount = nav.accountId ? accounts.find((a) => a.id === nav.accountId) : undefined;

  const confirmEmptyTrash = async () => {
    if (emptying) return;
    setEmptying(true);
    try {
      const res = await flint.emptyTrash(nav.accountId);
      setEmptyOpen(false);
      navStore.getState().openThread(null);
      navStore.getState().clearSelected();
      navStore.getState().setLastUndo(null);
      await listStore.getState().refresh();
      toast.show({ message: res.deleted > 0 ? `已清空已删除（彻底删除 ${res.deleted} 封邮件）` : "已删除本就为空" });
    } catch (err) {
      toast.show({ message: err instanceof Error ? err.message : "清空已删除失败，请重试。", level: "error" });
    } finally {
      setEmptying(false);
    }
  };

  const scopeItems: MenuItem[] = [
    { id: "all", label: "所有账户", checked: nav.accountId === undefined, onSelect: () => navStore.getState().go({ view: nav.view }) },
    ...accounts.map((a) => ({
      id: a.id,
      label: a.email,
      checked: nav.accountId === a.id,
      onSelect: () => navStore.getState().go({ view: nav.view, accountId: a.id }),
    })),
  ];

  const filters: Filter[] = attachmentsFilterable(nav) ? ["all", "unread", "attachments"] : ["all", "unread"];
  const filterItems: MenuItem[] = filters.map((f) => ({
    id: `filter-${f}`, label: FILTER_LABELS[f], checked: nav.listFilter === f, shortcut: f === "unread" ? "shift+u" : undefined,
    onSelect: () => navStore.getState().setListFilter(f),
  }));
  const bundleItems: MenuItem[] = bundle
    ? [
        { id: "read-all", label: "全部标为已读", onSelect: () => void triage(bundle, "read") },
        { id: "archive-all", label: "全部归档", onSelect: () => void triage(bundle, "archive") },
      ]
    : [];

  const heading = scoped ? (
    <Menu
      items={scopeItems}
      trigger={
        <button type="button" className={clsx(styles.titleBtn, "no-drag")} aria-label={`${title}，选择账户`}>
          <span className="t-title">{title}</span>
          <ChevronDown size={14} strokeWidth={1.5} color="var(--fg-3)" />
        </button>
      }
    />
  ) : null;

  return (
    <PaneHeader
      title={scoped ? undefined : title}
      leading={
        <>
          {nav.category ? (
            <IconButton label="返回收件箱" shortcut="Escape" className="no-drag" onClick={() => navStore.getState().closeCategory()}>
              <ChevronLeft {...ICON} />
            </IconButton>
          ) : (
            <SyncButton sync={sync} accountId={nav.accountId} />
          )}
          {scoped ? <div className={styles.scoped}>{heading}</div> : null}
        </>
      }
    >
      {inTrash && (hasTrashItems || nav.listFilter !== "all") ? (
        <Button size="sm" variant="ghost" onClick={() => setEmptyOpen(true)}>清空已删除</Button>
      ) : null}
      {bundle ? <Menu items={bundleItems} placement="bottom-end" trigger={<IconButton label={`更多${CATEGORY_TITLES[bundle]}操作`}><MoreHorizontal {...ICON} /></IconButton>} /> : null}
      {filterable(nav) ? (
        <Menu
          items={filterItems}
          placement="bottom-end"
          trigger={
            <IconButton label={nav.listFilter === "all" ? "筛选" : `筛选：${FILTER_LABELS[nav.listFilter]}`} pressed={nav.listFilter !== "all"}>
              <ListFilter {...ICON} />
            </IconButton>
          }
        />
      ) : null}
      {dialog}
      <Dialog
        open={emptyOpen}
        onClose={() => { if (!emptying) setEmptyOpen(false); }}
        title={scopedAccount ? `清空 ${scopedAccount.email} 的已删除邮件？` : "清空所有已删除邮件？"}
        footer={
          <>
            <Button variant="ghost" disabled={emptying} onClick={() => setEmptyOpen(false)}>取消</Button>
            <Button variant="danger" disabled={emptying} onClick={() => void confirmEmptyTrash()}>
              {emptying ? "正在清空…" : "清空已删除"}
            </Button>
          </>
        }
      >
        <p className="t-body">
          {scopedAccount
            ? `将从服务器和本地永久删除 ${scopedAccount.email} 已删除文件夹中的所有邮件，此操作无法撤销。`
            : "将从服务器和本地永久删除所有账户已删除文件夹中的邮件，此操作无法撤销。"}
        </p>
      </Dialog>
    </PaneHeader>
  );
}
