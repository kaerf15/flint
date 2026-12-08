import { useCallback, useMemo } from "react";
import { TriangleAlert } from "lucide-react";
import clsx from "clsx";
import type { AccountId } from "@flint/core";
import { useApp } from "../state/AppContext";
import { navStore } from "../state/nav";
import { syncSummary } from "../state/sidebarModel";
import styles from "./AppShell.module.css";

/** Settings deep link that opens an account's auth-code re-entry dialog. */
export function reauthSection(id: AccountId): string {
  return `accounts/${id}/reauth`;
}

/** Opens the account's auth-code / password update dialog in Settings. */
export function useSignInAgain(): (accountId: AccountId) => void {
  return useCallback((accountId) => {
    navStore.getState().openSettings(reauthSection(accountId));
  }, []);
}

/** One line per account that needs a new sign-in, above the main content so it stays visible with the sidebar hidden. */
export function AuthBanner() {
  const { sidebar } = useApp();
  const signInAgain = useSignInAgain();
  const expired = useMemo(() => syncSummary(sidebar).problems.filter((p) => p.needsSignIn), [sidebar]);
  if (expired.length === 0) return null;
  return (
    <div className={clsx(styles.authBanner, "drag")} role="status">
      {expired.map((p) => (
        <div key={p.accountId} className={clsx("t-body", styles.authRow)}>
          <TriangleAlert size={14} strokeWidth={1.5} className={styles.authIcon} aria-hidden />
          <span className={styles.authText}>{p.email} 需要重新登录</span>
          <span className={styles.authDot} aria-hidden>·</span>
          <button type="button" className={clsx(styles.authAction, "no-drag")} aria-label={`登录 ${p.email}`} onClick={() => signInAgain(p.accountId)}>登录</button>
        </div>
      ))}
    </div>
  );
}
