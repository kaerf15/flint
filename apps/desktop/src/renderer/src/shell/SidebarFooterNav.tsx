import { Mail, Settings, UserRound } from "lucide-react";
import clsx from "clsx";
import { useApp } from "../state/AppContext";
import { navStore, useNav } from "../state/nav";
import { sidebarCounts } from "../state/sidebarModel";
import { Tooltip } from "../ui";
import styles from "./Sidebar.module.css";

/** Compact bottom switcher for Mail, Contacts and Settings inside the 3-column sidebar. */
export function SidebarFooterNav() {
  const { sidebar } = useApp();
  const view = useNav((s) => s.view);
  const settingsOpen = useNav((s) => s.settingsOpen);
  const counts = sidebarCounts(sidebar);

  const inContacts = !settingsOpen && view === "contacts";
  const inMail = !settingsOpen && view !== "contacts";

  const openMail = () => {
    if (settingsOpen) navStore.getState().closeSettings();
    if (view === "contacts") navStore.getState().go({ view: "inbox" });
  };

  const openContacts = () => {
    if (settingsOpen) navStore.getState().closeSettings();
    navStore.getState().go({ view: "contacts" });
  };

  const openSettings = () => {
    if (settingsOpen) navStore.getState().closeSettings();
    else navStore.getState().openSettings();
  };

  return (
    <div className={styles.footerNav} role="toolbar" aria-label="应用切换">
      <div className={styles.footerTabs}>
        <button
          type="button"
          className={clsx(styles.footerTab, inMail && styles.footerTabActive)}
          aria-label="邮件"
          aria-current={inMail ? "page" : undefined}
          onClick={openMail}
        >
          <Mail size={15} strokeWidth={1.7} aria-hidden />
          <span>邮件</span>
        </button>
        <button
          type="button"
          className={clsx(styles.footerTab, inContacts && styles.footerTabActive)}
          aria-label="联系人"
          aria-current={inContacts ? "page" : undefined}
          onClick={openContacts}
        >
          <UserRound size={15} strokeWidth={1.7} aria-hidden />
          <span>联系人</span>
        </button>
      </div>
      <Tooltip label="设置" shortcut="mod+," placement="top">
        <button
          type="button"
          className={clsx(styles.footerIconBtn, settingsOpen && styles.footerTabActive)}
          aria-label="设置"
          aria-current={settingsOpen ? "page" : undefined}
          onClick={openSettings}
        >
          <Settings size={15} strokeWidth={1.7} aria-hidden />
          {counts.awaitingApproval > 0 ? <span className={styles.footerDot} aria-hidden /> : null}
        </button>
      </Tooltip>
    </div>
  );
}
