import { openComposer } from "../features/compose/composerStore";
import { navStore } from "../state/nav";
import type { AppCommands } from "./useAppCommands";
import { editingText } from "./useGlobalShortcuts";

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const textToHtml = (text: string): string => text.split(/\r?\n\r?\n/).map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, "<br>")}</p>`).join("");

function openComposeArg(arg: string): void {
  if (arg.startsWith("{")) {
    try {
      const parsed = JSON.parse(arg) as { to?: string[]; subject?: string; body?: string };
      openComposer({
        mode: "new",
        ...(parsed.to?.length ? { to: parsed.to.map((address) => ({ name: "", address })) } : {}),
        ...(parsed.subject ? { subject: parsed.subject } : {}),
        ...(parsed.body ? { html: textToHtml(parsed.body) } : {}),
      });
      return;
    } catch {
      // Fall through to plain address handling.
    }
  }
  openComposer({ mode: "new", to: [{ name: "", address: arg }] });
}

/** Handles an action string from the native menu or a mailto link. Returns false for unknown actions. */
export function handleMenuAction(action: string, arg: string | undefined, cmds: AppCommands): boolean {
  const nav = navStore.getState();
  switch (action) {
    case "settings": nav.openSettings(); return true;
    case "compose":
      if (arg) openComposeArg(arg);
      else cmds.compose();
      return true;
    case "toggle-sidebar": cmds.toggleSidebar(); return true;
    case "layout:split": cmds.setLayout("split"); return true;
    case "layout:full": cmds.setLayout("full"); return true;
    case "reply": if (!editingText()) cmds.reply("reply"); return true;
    case "reply-all": if (!editingText()) cmds.reply("replyAll"); return true;
    case "forward": if (!editingText()) cmds.reply("forward"); return true;
    case "archive": if (!editingText()) cmds.archive(); return true;
    case "trash": if (!editingText()) cmds.trash(); return true;
    case "pin": if (!editingText()) cmds.togglePin(); return true;
    case "snooze": if (!editingText()) cmds.snooze(); return true;
    case "mark-unread": if (!editingText()) cmds.toggleRead(); return true;
    case "shortcuts": nav.showOverlay("shortcuts"); return true;
    case "go:inbox": nav.go({ view: "inbox" }); return true;
    case "go:contacts": nav.go({ view: "contacts" }); return true;
    case "go:sent": nav.go({ view: "sent" }); return true;
    case "go:drafts": nav.go({ view: "drafts" }); return true;
    case "go:pins": nav.go({ view: "pinned" }); return true;
    default: return false;
  }
}
