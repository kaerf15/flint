import { useMemo } from "react";
import { Search, TriangleAlert, X } from "lucide-react";
import clsx from "clsx";
import { flint } from "../../lib/api";
import { ResizeHandle, usePersistedSize } from "../../ui";
import { useApp } from "../../state/AppContext";
import { listStore } from "../../state/listStore";
import { filterable, navStore, useNav } from "../../state/nav";
import { syncSummary } from "../../state/sidebarModel";
import { SearchField } from "../search/SearchField";
import { BatchBar } from "./BatchBar";
import { ListHeader } from "./ListHeader";
import { Reader } from "./Reader";
import { ThreadList } from "./ThreadList";
import { useMailList } from "./useMailList";
import styles from "./MailView.module.css";

export const LIST_MIN = 260;
export const LIST_MAX = 480;
export const LIST_DEFAULT = 310;

const ACTIVE_FILTER_LABEL = { unread: "仅看未读", attachments: "包含附件" } as const;

/** List and reader. Split layout shows both; full layout shows one at a time. */
export function MailView() {
  const { settings, sidebar } = useApp();
  const openId = useNav((s) => s.openId);
  const selectedCount = useNav((s) => s.selected.length);
  const searchOpen = useNav((s) => s.searchOpen);
  const listFilter = useNav((s) => s.listFilter);
  const search = useNav((s) => s.search);
  const view = useNav((s) => s.view);
  const accountId = useNav((s) => s.accountId);
  const [width, setWidth] = usePersistedSize("flint.listWidth", LIST_DEFAULT, LIST_MIN, LIST_MAX);
  const split = settings.appearance.layout === "split";
  useMailList(true);

  const sync = useMemo(() => syncSummary(sidebar), [sidebar]);
  // syncSummary only lists accounts whose own state is error/offline/auth_error, so another account syncing must not hide a broken account's banner.
  const nonAuthProblems = sync.problems.filter((p) => !p.needsSignIn);
  const nonAuthProblem = (accountId ? nonAuthProblems.find((p) => p.accountId === accountId) : undefined) ?? nonAuthProblems[0];
  const activeFilter = listFilter !== "all" && filterable({ view, search, searchOpen }) ? ACTIVE_FILTER_LABEL[listFilter] : null;

  return (
    <div className={styles.mail}>
      {split || openId === null ? (
        <div className={clsx(styles.list, !split && styles.listFull)} style={split ? { width } : undefined}>
          {selectedCount >= 1 ? <BatchBar /> : <ListHeader />}
          {searchOpen ? (
            <SearchField />
          ) : (
            <div className={styles.searchStrip}>
              <button
                type="button"
                className={styles.searchTrigger}
                aria-label="搜索邮件"
                onClick={() => navStore.getState().openSearch()}
              >
                <Search size={13} strokeWidth={1.6} className={styles.searchIcon} aria-hidden />
                <span>搜索邮件</span>
              </button>
              {activeFilter ? (
                <button
                  type="button"
                  className={styles.filterChip}
                  aria-label={`清除筛选：${activeFilter}`}
                  onClick={() => navStore.getState().setListFilter("all")}
                >
                  <span>{activeFilter}</span>
                  <X size={11} strokeWidth={2} aria-hidden />
                </button>
              ) : null}
            </div>
          )}
          {nonAuthProblem ? (
            <div className={styles.syncNotice} role="status">
              <TriangleAlert size={13} strokeWidth={1.6} className={styles.syncNoticeIcon} aria-hidden />
              <span className={styles.syncNoticeText} title={`${nonAuthProblem.email}：${nonAuthProblem.message}`}>
                {nonAuthProblem.email}：{nonAuthProblem.message}
              </span>
              <button
                type="button"
                className={styles.syncRetry}
                onClick={() => {
                  void flint.syncNow(nonAuthProblem.accountId).catch(() => {});
                  void listStore.getState().refresh();
                }}
              >
                重试
              </button>
            </div>
          ) : null}
          <ThreadList />
        </div>
      ) : null}
      {split ? <ResizeHandle value={width} min={LIST_MIN} max={LIST_MAX} onResize={setWidth} onReset={() => setWidth(LIST_DEFAULT)} label="调整列表宽度" /> : null}
      {split || openId !== null ? <Reader /> : null}
    </div>
  );
}
