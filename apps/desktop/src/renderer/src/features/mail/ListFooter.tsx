import clsx from "clsx";
import { listStore, useList, type HiddenIn } from "../../state/listStore";
import { navStore, useNav } from "../../state/nav";
import styles from "./ListFooter.module.css";

/** What a list's local rows leave unsaid: older mail still on the server, or a search the server has not answered. */
export function ListFooter({ empty = false }: { empty?: boolean }) {
  const searching = useList((s) => s.query?.view === "search");
  const hasMore = useList((s) => s.nextCursor !== null);
  const olderOnServer = useList((s) => s.olderOnServer);
  const loadingOlder = useList((s) => s.loadingOlder);
  const olderError = useList((s) => s.olderError);
  const serverSearch = useList((s) => s.serverSearch);
  const loadingMore = useList((s) => s.loadingMore);
  const pageError = useList((s) => s.pageError);
  const hiddenIn = useList((s) => s.hiddenIn);
  // The "Has attachments" filter runs as a search too, but it is not one the user typed.
  const filterSearch = useNav((s) => s.listFilter !== "all" && !(s.searchOpen && s.search.trim()));
  if (pageError && !loadingMore) {
    return (
      <div className={styles.foot} role="status">
        <span className={styles.text}>无法加载更多邮件。</span>
        <button type="button" className={styles.link} onClick={() => void (hasMore ? listStore.getState().loadMore() : listStore.getState().refresh())}>重试</button>
      </div>
    );
  }
  if (hasMore || loadingMore) return null;

  if (loadingOlder) return <div className={clsx(styles.foot, styles.footCenter)} role="status"><span className={clsx(styles.text, styles.pulse)}>正在载入历史邮件…</span></div>;
  if (serverSearch === "searching") return <div className={styles.foot} role="status"><span className={clsx(styles.text, styles.pulse)}>正在搜索服务器…</span></div>;
  if (olderError) {
    return (
      <div className={clsx(styles.foot, styles.footCenter)} role="status">
        <span className={styles.text}>无法载入历史邮件。</span>
        <button type="button" className={styles.link} onClick={() => void listStore.getState().loadOlder()}>重试</button>
      </div>
    );
  }
  if (serverSearch === "error") {
    return (
      <div className={styles.foot} role="status">
        <span className={styles.text}>无法搜索服务器，请检查网络连接。</span>
        <button type="button" className={styles.link} onClick={() => void listStore.getState().searchServer({ explicit: true })}>重试</button>
      </div>
    );
  }
  if (olderOnServer) {
    return (
      <div className={clsx(styles.foot, styles.footCenter)}>
        <button type="button" className={styles.loadMoreBtn} onClick={() => void listStore.getState().loadOlder()}>载入更多历史邮件…</button>
      </div>
    );
  }
  const hint = searching && !filterSearch && hiddenIn.length > 0 ? <HiddenMatches hiddenIn={hiddenIn} /> : null;
  if (searching && !filterSearch && (serverSearch === "idle" || serverSearch === "done") && !empty) {
    return (
      <>
        {hint}
        <div className={styles.foot}>
          <span className={styles.text}>没找到要找的邮件？</span>
          <button type="button" className={styles.link} onClick={() => void listStore.getState().searchServer({ explicit: true })}>搜索服务器</button>
        </div>
      </>
    );
  }
  return hint;
}

const FOLDER_NAME = { trash: "已删除", spam: "垃圾箱" } as const;

/** Search leaves Trash and Spam out unless asked; this says when they hold matches and narrows the search to one of them. */
function HiddenMatches({ hiddenIn }: { hiddenIn: HiddenIn }) {
  const show = (role: HiddenIn[number]) => {
    const nav = navStore.getState();
    const cleaned = nav.search.replace(/(?:^|\s)-?in:\S+/gi, " ").replace(/\s+/g, " ").trim();
    nav.setSearch(cleaned ? `${cleaned} in:${role}` : `in:${role}`);
  };
  return (
    <div className={styles.foot}>
      <span className={styles.text}>{hiddenIn.map((r) => FOLDER_NAME[r]).join("和")}中有部分匹配结果</span>
      {hiddenIn.map((role) => (
        <span key={role} className={styles.group}>
          <span className={styles.dot} aria-hidden>·</span>
          <button type="button" className={styles.link} onClick={() => show(role)}>{hiddenIn.length === 1 ? "查看结果" : `查看${FOLDER_NAME[role]}`}</button>
        </span>
      ))}
    </div>
  );
}
