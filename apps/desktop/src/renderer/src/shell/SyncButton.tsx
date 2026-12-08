import { RefreshCw, TriangleAlert } from "lucide-react";
import clsx from "clsx";
import type { AccountId } from "@flint/core";
import { flint } from "../lib/api";
import { listStore } from "../state/listStore";
import { Button, IconButton, Popover } from "../ui";
import { type SyncSummary } from "../state/sidebarModel";
import { useSignInAgain } from "./AuthBanner";
import styles from "./Sidebar.module.css";

/** Foxmail-style refresh button. Always refreshes on click (unless sign-in is required), spinning while syncing. */
export function SyncButton({ sync, accountId }: { sync: SyncSummary; accountId?: AccountId }) {
  const signInAgain = useSignInAgain();
  const authProblems = sync.problems.filter((p) => p.needsSignIn);
  const triggerSync = () => {
    void flint.syncNow(accountId).catch(() => {});
    void listStore.getState().refresh();
  };

  if (authProblems.length > 0) {
    const button = (
      <IconButton label="账户需要重新登录" className="no-drag">
        <TriangleAlert size={16} strokeWidth={1.5} color="var(--warn)" />
      </IconButton>
    );
    return (
      <Popover trigger={button} placement="bottom-start" label="同步问题">
        {(close) => (
          <div className={styles.problems}>
            {authProblems.map((p) => (
              <div key={p.accountId} className={styles.problem}>
                <div className={styles.problemText}>
                  <span className="t-strong">{p.email}</span>
                  <span className={styles.problemMsg}>{p.message}</span>
                </div>
                <Button size="sm" variant="ghost" onClick={() => { signInAgain(p.accountId); close(); }}>重新登录</Button>
              </div>
            ))}
          </div>
        )}
      </Popover>
    );
  }

  const problemNote = sync.problems.length > 0 ? `（${sync.problems[0]?.message ?? "上次同步失败"}，点击重试）` : "";
  return (
    <IconButton
      label={sync.syncing ? "正在收取邮件…" : `收取邮件${problemNote}`}
      className="no-drag"
      onClick={triggerSync}
    >
      <RefreshCw
        size={16}
        strokeWidth={1.5}
        className={clsx(sync.syncing && styles.spin)}
        color={sync.problems.length > 0 && !sync.syncing ? "var(--warn)" : undefined}
      />
    </IconButton>
  );
}
