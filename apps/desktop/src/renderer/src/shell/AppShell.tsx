import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Mail, PanelLeftOpen, Settings, UserRound } from "lucide-react";
import clsx from "clsx";
import { useShallow } from "zustand/react/shallow";
import { AgentActivityView } from "../features/agents/AgentActivityView";
import { ContactsView } from "../features/contacts/ContactsView";
import { MailView } from "../features/mail/MailView";
import { ScheduledView } from "../features/mail/ScheduledView";
import { ReceiptsView } from "../features/receipts/ReceiptsView";
import { applyTextSize, isMac, readTextSize } from "../lib/host";
import { flint } from "../lib/api";
import { ResizeHandle, Tooltip, usePersistedSize } from "../ui";
import { useApp } from "../state/AppContext";
import { listStore } from "../state/listStore";
import { navStore, useNav } from "../state/nav";
import { sidebarCounts } from "../state/sidebarModel";
import { viewTitle } from "../state/viewMeta";
import { AuthBanner } from "./AuthBanner";
import { Overlays } from "./Overlays";
import { Sidebar } from "./Sidebar";
import { useAppCommands } from "./useAppCommands";
import { useGlobalShortcuts } from "./useGlobalShortcuts";
import { useHostBridge } from "./useHostBridge";
import styles from "./AppShell.module.css";

// TipTap and the settings screens are large and not needed for the first inbox paint.
const loadComposerHost = () => import("../features/compose/ComposerHost");
const loadSettings = () => import("../features/settings/SettingsView");
const ComposerHost = lazy(() => loadComposerHost().then((m) => ({ default: m.ComposerHost })));
const SettingsView = lazy(() => loadSettings().then((m) => ({ default: m.SettingsView })));

/** Warms the lazy chunks once the first paint is done, so opening them later is instant. */
function warmChunks(): void {
  const run = () => void Promise.all([loadComposerHost(), loadSettings(), import("../features/compose/InlineReplyDock")]);
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 3000 });
  else setTimeout(run, 1500);
}

export const SIDEBAR_MIN = 186;
export const SIDEBAR_MAX = 300;
export const SIDEBAR_DEFAULT = 216;
export const RAIL_WIDTH = 50;
const TRAFFIC_LIGHTS_CLEAR = 76;

function MainView() {
  const view = useNav((s) => s.view);
  switch (view) {
    case "contacts": return <ContactsView />;
    case "receipts": return <ReceiptsView />;
    case "agent_activity": return <AgentActivityView />;
    case "scheduled": return <ScheduledView />;
    default: return <MailView />;
  }
}

function useViewAnnouncement(): string {
  const { sidebar } = useApp();
  const nav = useNav(useShallow((s) => ({ view: s.view, accountId: s.accountId, folderId: s.folderId, category: s.category, settingsOpen: s.settingsOpen })));
  const folders = useMemo(() => (sidebar?.accounts ?? []).flatMap((a) => a.folders), [sidebar]);
  const name = nav.settingsOpen ? "设置" : viewTitle({ ...nav, search: "", searchOpen: false }, folders);
  const [said, setSaid] = useState("");
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setSaid(name);
  }, [name]);
  return said;
}

export function AppShell() {
  const { narrow, sidebar } = useApp();
  const view = useNav((s) => s.view);
  const collapsed = useNav((s) => s.sidebarCollapsed);
  const narrowExpanded = useNav((s) => s.narrowExpanded);
  const settingsOpen = useNav((s) => s.settingsOpen);
  const section = useNav((s) => s.settingsSection);
  const [width, setWidth] = usePersistedSize("flint.sidebarWidth", SIDEBAR_DEFAULT, SIDEBAR_MIN, SIDEBAR_MAX);
  const cmds = useAppCommands();
  useGlobalShortcuts(cmds);
  useHostBridge(cmds);
  const announcement = useViewAnnouncement();
  const counts = useMemo(() => sidebarCounts(sidebar), [sidebar]);

  const inContacts = !settingsOpen && view === "contacts";
  const inMail = !settingsOpen && view !== "contacts";
  const showFolderPane = !narrow && !collapsed && inMail;
  const showSlimRail = !settingsOpen && !showFolderPane && (!inContacts || narrow);
  const sidebarPx = showFolderPane ? width : showSlimRail ? RAIL_WIDTH : inContacts ? SIDEBAR_DEFAULT : 0;
  const lightsInset = isMac() ? (showSlimRail ? TRAFFIC_LIGHTS_CLEAR - RAIL_WIDTH + 6 : settingsOpen ? TRAFFIC_LIGHTS_CLEAR : 0) : 0;

  useEffect(() => warmChunks(), []);
  useEffect(() => applyTextSize(readTextSize()), []);

  useEffect(() => {
    document.documentElement.style.setProperty("--flint-sidebar-width", `${sidebarPx}px`);
  }, [sidebarPx]);

  useEffect(() => {
    if (!narrow && narrowExpanded) navStore.getState().toggleSidebar(true);
  }, [narrow, narrowExpanded]);

  // Returning to Flint refreshes the inbox quietly (15s cooldown so rapid alt-tabbing doesn't spam IMAP).
  const lastFocusSync = useRef<number>(Date.now());
  const sidebarRef = useRef(sidebar);
  sidebarRef.current = sidebar;
  useEffect(() => {
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusSync.current < 15_000) return;
      const anySyncing = sidebarRef.current?.accounts.some((a) => a.sync.state === "syncing");
      if (anySyncing) return;
      lastFocusSync.current = now;
      void flint.syncNow().catch(() => {});
      void listStore.getState().refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  const openMail = () => {
    if (settingsOpen) navStore.getState().closeSettings();
    if (view === "contacts") navStore.getState().go({ view: "inbox" });
    else if (narrow) navStore.getState().toggleSidebar(true);
  };

  const openContacts = () => {
    if (settingsOpen) navStore.getState().closeSettings();
    navStore.getState().go({ view: "contacts" });
  };

  const toggleSettings = () => {
    if (settingsOpen) navStore.getState().closeSettings();
    else navStore.getState().openSettings();
  };

  return (
    <div className={styles.shell} style={{ "--lights-inset": `${lightsInset}px` } as CSSProperties}>
      {showSlimRail ? (
        <nav className={clsx(styles.appRail, isMac() && styles.appRailMac)} style={{ width: RAIL_WIDTH }} aria-label="邮箱">
          <div className={clsx(styles.railDrag, "drag")} />
          <div className={styles.railTop}>
            {!narrow && collapsed && inMail ? (
              <Tooltip label="展开侧边栏" shortcut="mod+\\" placement="right">
                <button
                  type="button"
                  className={clsx(styles.appRailBtn, "no-drag")}
                  aria-label="展开侧边栏"
                  onClick={() => navStore.getState().toggleSidebar(false)}
                >
                  <PanelLeftOpen size={18} strokeWidth={1.7} />
                </button>
              </Tooltip>
            ) : null}
            <Tooltip label="邮件" placement="right">
              <button
                type="button"
                className={clsx(styles.appRailBtn, inMail && styles.appRailActive, "no-drag")}
                aria-label="邮件"
                aria-current={inMail ? "page" : undefined}
                onClick={openMail}
              >
                <Mail size={19} strokeWidth={1.7} />
              </button>
            </Tooltip>
            <Tooltip label="联系人" placement="right">
              <button
                type="button"
                className={clsx(styles.appRailBtn, inContacts && styles.appRailActive, "no-drag")}
                aria-label="联系人"
                aria-current={inContacts ? "page" : undefined}
                onClick={openContacts}
              >
                <UserRound size={19} strokeWidth={1.7} />
              </button>
            </Tooltip>
          </div>
          <div className={styles.railBottom}>
            <Tooltip label="设置" shortcut="mod+," placement="right">
              <button
                type="button"
                className={clsx(styles.appRailBtn, settingsOpen && styles.appRailActive, "no-drag")}
                aria-label="设置"
                aria-current={settingsOpen ? "page" : undefined}
                onClick={toggleSettings}
              >
                <Settings size={18} strokeWidth={1.6} />
                {counts.awaitingApproval > 0 ? <span className={styles.appRailDot} aria-hidden /> : null}
              </button>
            </Tooltip>
          </div>
        </nav>
      ) : null}

      {showFolderPane ? (
        <>
          <aside className={styles.sidebar} style={{ width }}>
            <Sidebar rail={false} />
          </aside>
          <ResizeHandle value={width} min={SIDEBAR_MIN} max={SIDEBAR_MAX} onResize={setWidth} onReset={() => setWidth(SIDEBAR_DEFAULT)} label="调整侧边栏宽度" />
        </>
      ) : null}

      {narrow && narrowExpanded && inMail ? (
        <>
          <div className={styles.backdrop} onClick={() => navStore.getState().toggleSidebar(true)} />
          <aside className={styles.overlay} style={{ width: SIDEBAR_DEFAULT, left: RAIL_WIDTH }}>
            <Sidebar rail={false} onNavigated={() => navStore.getState().toggleSidebar(true)} />
          </aside>
        </>
      ) : null}

      <div className={styles.column}>
        <AuthBanner />
        <main className={styles.main}>
          {settingsOpen ? (
            <div className={styles.settings}>
              <div className={clsx(styles.dragStrip, "drag")} />
              <Suspense fallback={null}><SettingsView section={section} onClose={() => navStore.getState().closeSettings()} onSectionRead={() => navStore.setState({ settingsSection: undefined })} /></Suspense>
            </div>
          ) : (
            <MainView />
          )}
        </main>
      </div>
      <div className="sr-only" aria-live="polite">{announcement}</div>
      <Suspense fallback={null}><ComposerHost /></Suspense>
      <Overlays cmds={cmds} />
    </div>
  );
}
