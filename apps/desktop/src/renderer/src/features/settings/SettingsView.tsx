import { useContext, useEffect, useRef, useState, type JSX } from "react";
import { X } from "lucide-react";
import clsx from "clsx";
import { useShortcut } from "../../lib/useShortcut";
import { IconButton, Skeleton } from "../../ui";
import { AppContext } from "../../state/AppContext";
import { SettingsProvider } from "./settingsStore";
import { GeneralTab } from "./GeneralTab";
import { AccountsTab } from "./AccountsTab";
import { SignaturesTab } from "./SignaturesTab";
import { TemplatesTab } from "./TemplatesTab";
import { RulesTab } from "./RulesTab";
import { AgentsTab } from "./AgentsTab";
import styles from "./settings.module.css";

type SettingsTab = "general" | "accounts" | "signatures" | "templates" | "rules" | "agents";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "general", label: "通用" },
  { id: "accounts", label: "账户" },
  { id: "signatures", label: "签名" },
  { id: "templates", label: "模板" },
  { id: "rules", label: "规则" },
  { id: "agents", label: "智能体" },
];

function resolveTab(section?: string): SettingsTab {
  if (!section) return "general";
  const head = section.split("/")[0]?.toLowerCase();
  if (head === "accounts") return "accounts";
  if (head === "signatures") return "signatures";
  if (head === "templates") return "templates";
  if (head === "rules") return "rules";
  if (head === "agents") return "agents";
  return "general";
}

export function SettingsView(props: { section?: string; onClose: () => void; onSectionRead?: () => void }): JSX.Element {
  const [tab, setTab] = useState<SettingsTab>(() => resolveTab(props.section));
  const lastSection = useRef(props.section);

  useEffect(() => {
    if (props.section !== undefined) {
      if (props.section !== lastSection.current) setTab(resolveTab(props.section));
      props.onSectionRead?.();
    }
    lastSection.current = props.section;
  }, [props.section]);

  useShortcut("Escape", () => {
    if (document.querySelector('[role="dialog"], [role="menu"]')) return false;
    props.onClose();
  });

  const initial = useContext(AppContext)?.settings;

  return (
    <div className={styles.root}>
      <header className={clsx(styles.header, "drag")}>
        <h1 className={styles.title}>设置</h1>
        <div className={clsx(styles.tabs, "no-drag")} role="tablist" aria-label="设置分类">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={clsx(styles.tab, tab === t.id && styles.tabActive)}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <IconButton
          label="关闭设置"
          shortcut="Escape"
          size={28}
          className={clsx(styles.closeBtn, "no-drag")}
          onClick={props.onClose}
        >
          <X size={16} strokeWidth={1.6} />
        </IconButton>
      </header>

      <main className={styles.body}>
        <SettingsProvider initial={initial} fallback={<Skeleton height={240} />}>
          {tab === "general" ? <GeneralTab /> : null}
          {tab === "accounts" ? <AccountsTab section={props.section} /> : null}
          {tab === "signatures" ? <SignaturesTab /> : null}
          {tab === "templates" ? <TemplatesTab /> : null}
          {tab === "rules" ? <RulesTab /> : null}
          {tab === "agents" ? <AgentsTab /> : null}
        </SettingsProvider>
      </main>
    </div>
  );
}
