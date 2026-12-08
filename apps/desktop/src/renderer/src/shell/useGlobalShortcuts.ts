import { useEffect, useRef } from "react";
import { undoLatestSend } from "../features/compose/useSendFlow";
import { getCustomShortcuts, subscribeCustomShortcuts } from "../lib/customShortcuts";
import { getHost } from "../lib/host";
import { shortcuts } from "../lib/shortcuts";
import { isSingleKeyCombo, setSingleKeyShortcuts, singleKeyShortcutsOn } from "../lib/singleKeyShortcuts";
import { listStore } from "../state/listStore";
import { navStore } from "../state/nav";
import type { AppCommands } from "./useAppCommands";

export { isSingleKeyCombo, setSingleKeyShortcuts, singleKeyShortcutsOn };

/** Whether a key press should be left to a menu or modal dialog that is open. */
function surfaceOpen(): boolean {
  return (
    navStore.getState().overlay !== null ||
    document.querySelector('[role="menu"], [role="dialog"][aria-modal="true"]') !== null
  );
}

/** True when focus is in a field or editor, where Cmd+Z should undo typing rather than a mail action. */
export function editingText(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
}

/**
 * The one undo behind both Cmd+Z and Edit > Undo. In a text field it is always text undo. Otherwise, unless a menu
 * or overlay is open, a send still inside its undo window wins, then the last mail action.
 */
export function undoAction(cmds: Pick<AppCommands, "undo">): void {
  if (editingText()) document.execCommand("undo");
  else if (!surfaceOpen() && !undoLatestSend()) void cmds.undo();
}

/**
 * While a new view loads, the previous rows stay on screen dimmed. Keys that pick rows from the list (j/k, Enter, x,
 * or an action on selected or highlighted rows) wait for the fresh rows; an action on the open thread is still safe.
 */
export function rowsReady(): boolean {
  return !listStore.getState().stale;
}
export function actionTargetReady(): boolean {
  const n = navStore.getState();
  return rowsReady() || (n.openId !== null && n.selected.length === 0);
}

/** True when no button, link or field has focus, so Enter is free to open the highlighted row. */
function idleFocus(): boolean {
  const el = document.activeElement;
  if (!el || el === document.body) return true;
  return !el.closest('button, a, input, textarea, select, summary, [role="menuitem"], [role="separator"], [role="radio"], [role="tab"]');
}

/** What Escape closes, innermost first. Returns false when there is nothing to close. */
export function escapeStep(): boolean {
  const n = navStore.getState();
  if (n.overlay !== null) return false;
  if (n.selected.length) n.clearSelected();
  else if (n.openId !== null) n.openThread(null);
  else if (n.searchOpen) n.closeSearch();
  else if (n.category) n.closeCategory();
  else if (n.settingsOpen) n.closeSettings();
  else return false;
  return true;
}

const PANE_SELECTORS = [
  'nav[aria-label="邮箱"], nav[aria-label="Mailboxes"]',
  '[role="listbox"][aria-label="会话列表"], [role="listbox"][aria-label="会话"], [role="listbox"][aria-label="邮件列表"], [role="listbox"][aria-label="Conversations"]',
  'section[aria-label="会话"], section[aria-label="邮件内容"], section[aria-label="Conversation"]',
];

/** F6 order: sidebar, list, reader. Views without a list or reader (Settings, Receipts, Agent Activity) cycle between sidebar and main. */
function panes(): HTMLElement[] {
  const found = PANE_SELECTORS.map((sel) => document.querySelector<HTMLElement>(sel));
  const [sidebar, list, reader] = found;
  const main = list || reader ? [list, reader] : [document.querySelector<HTMLElement>("main")];
  return [sidebar, ...main].filter((el): el is HTMLElement => el !== null);
}

/** Index of the pane to focus next, given the pane that holds focus (-1 for none). */
export function nextPaneIndex(current: number, count: number, backwards: boolean): number {
  if (count === 0) return -1;
  if (current < 0) return backwards ? count - 1 : 0;
  return (current + (backwards ? count - 1 : 1)) % count;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/** Moves focus to the next pane: its current item (active nav row, the listbox) or its first control. */
export function cyclePanes(backwards: boolean): void {
  const list = panes();
  const active = document.activeElement;
  const current = list.findIndex((p) => active !== null && p.contains(active));
  const target = list[nextPaneIndex(current, list.length, backwards)];
  if (!target) return;
  const into = target.tabIndex >= 0 ? target : target.querySelector<HTMLElement>('[aria-current="page"]') ?? target.querySelector<HTMLElement>(FOCUSABLE);
  into?.focus();
}

/** Registers the global keyboard shortcuts (SPEC §9). Handlers read the latest commands through a ref. */
export function useGlobalShortcuts(cmds: AppCommands): void {
  const ref = useRef(cmds);
  ref.current = cmds;

  useEffect(() => {
    const c = () => ref.current;
    const mail = () => !surfaceOpen() && c().inMailView();
    const act = () => mail() && actionTargetReady();
    const rows = () => mail() && rowsReady();
    const any = () => !surfaceOpen();
    const nav = () => navStore.getState();
    // Each combo is registered on its own so the single-key toggle can turn off "e" but keep "ArrowDown".
    const reg = (combo: string | string[], handler: () => void | false, when: () => boolean, extra: { allowInInput?: boolean } = {}) => {
      const offs = (Array.isArray(combo) ? combo : [combo]).map((one) => {
        const gated = isSingleKeyCombo(one);
        return shortcuts.register(one, () => handler(), { when: () => (!gated || singleKeyShortcutsOn()) && when(), ...extra });
      });
      return () => offs.forEach((off) => off());
    };

    const offs = [
      reg("c", () => c().compose(), any),
      reg("r", () => c().reply("reply"), mail),
      reg("a", () => c().reply("replyAll"), mail),
      reg("f", () => c().reply("forward"), mail),
      reg("e", () => c().archive(), act),
      reg(["#", "Backspace", "Delete"], () => c().trash(), act),
      reg("s", () => c().togglePin(), act),
      reg("h", () => c().snooze(), act),
      reg("v", () => c().move(), act),
      reg("u", () => c().toggleRead(), act),
      reg("!", () => c().spam(), act),
      reg("m", () => c().toggleMute(), act),
      reg("x", () => c().toggleSelect(), rows),
      reg(["j", "ArrowDown"], () => c().step(1), rows),
      reg(["k", "ArrowUp"], () => c().step(-1), rows),
      reg(["Enter", "o"], () => c().openCursor(), () => rows() && idleFocus()),
      reg("Escape", () => (escapeStep() ? undefined : false), () => true),
      reg(
        ["/", "mod+f"],
        () => {
          if (nav().view === "contacts") {
            document.querySelector<HTMLInputElement>('input[aria-label="搜索联系人"]')?.focus();
          } else {
            nav().openSearch();
          }
        },
        () => !surfaceOpen() && !nav().settingsOpen,
        { allowInInput: false },
      ),
      reg("mod+k", () => nav().showOverlay("palette"), () => nav().overlay === null, { allowInInput: true }),
      reg(["mod+z", "mod+shift+z"], () => undoAction(c()), any),
      reg("g i", () => nav().go({ view: "inbox" }), any),
      reg("g s", () => nav().go({ view: "sent" }), any),
      reg("g d", () => nav().go({ view: "drafts" }), any),
      reg("g p", () => nav().go({ view: "pinned" }), any),
      reg("g c", () => nav().go({ view: "contacts" }), any),
      reg("mod+,", () => nav().openSettings(), () => true, { allowInInput: true }),
      reg("mod+\\", () => c().toggleSidebar(), () => true, { allowInInput: true }),
      reg("?", () => nav().showOverlay("shortcuts"), any),
      reg("F6", () => cyclePanes(false), any, { allowInInput: true }),
      reg("shift+F6", () => cyclePanes(true), any, { allowInInput: true }),
      ...Array.from({ length: 9 }, (_, i) => reg(`mod+${i + 1}`, () => c().goAccount(i), any, { allowInInput: true })),
    ];

    // Customizable Foxmail shortcuts (re-bound immediately when edited in Settings -> Shortcuts).
    let customOffs: (() => void)[] = [];
    const bindCustom = () => {
      customOffs.forEach((off) => off());
      customOffs = [];
      const cfg = getCustomShortcuts();
      if (cfg.fetchMail) {
        customOffs.push(reg(cfg.fetchMail, () => c().syncNow(), any, { allowInInput: true }));
      }
      // On macOS/Electron desktop, native menu owns Cmd+N when composeMail is default "mod+n".
      if (cfg.composeMail && !(getHost() && cfg.composeMail === "mod+n")) {
        customOffs.push(reg(cfg.composeMail, () => c().compose(), any, { allowInInput: true }));
      }
      if (cfg.prevAccount) {
        customOffs.push(reg(cfg.prevAccount, () => c().stepAccount(-1), any, { allowInInput: true }));
      }
      if (cfg.nextAccount) {
        customOffs.push(reg(cfg.nextAccount, () => c().stepAccount(1), any, { allowInInput: true }));
      }
    };
    bindCustom();
    const unsubCustom = subscribeCustomShortcuts(bindCustom);

    return () => {
      unsubCustom();
      customOffs.forEach((off) => off());
      offs.forEach((off) => off());
    };
  }, []);
}
