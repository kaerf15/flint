import { describeEvent, detectMac, formatCombo, parseStep } from "./shortcuts";
import { readStored, writeStored } from "./storage";

export type ShortcutActionId = "fetchMail" | "sendMail" | "composeMail" | "prevAccount" | "nextAccount";

export type CustomShortcutMap = Record<ShortcutActionId, string>;

export const DEFAULT_CUSTOM_SHORTCUTS: CustomShortcutMap = {
  fetchMail: "mod+alt+r",
  sendMail: "mod+Enter",
  composeMail: "mod+n",
  prevAccount: "mod+shift+ArrowUp",
  nextAccount: "mod+shift+ArrowDown",
};

const STORAGE_KEY = "flint.customShortcuts";
const listeners = new Set<() => void>();

let cache: CustomShortcutMap | null = null;

function load(): CustomShortcutMap {
  const raw = readStored(STORAGE_KEY);
  if (!raw) return { ...DEFAULT_CUSTOM_SHORTCUTS };
  try {
    const parsed = JSON.parse(raw) as Partial<Record<ShortcutActionId, unknown>>;
    const out = { ...DEFAULT_CUSTOM_SHORTCUTS };
    for (const key of Object.keys(DEFAULT_CUSTOM_SHORTCUTS) as ShortcutActionId[]) {
      if (typeof parsed[key] === "string") {
        out[key] = parsed[key] ? parseStep(parsed[key]) : "";
      }
    }
    return out;
  } catch {
    return { ...DEFAULT_CUSTOM_SHORTCUTS };
  }
}

export function getCustomShortcuts(): CustomShortcutMap {
  if (!cache) cache = load();
  return cache;
}

export function setCustomShortcuts(next: CustomShortcutMap): void {
  const normalized = { ...DEFAULT_CUSTOM_SHORTCUTS };
  for (const key of Object.keys(DEFAULT_CUSTOM_SHORTCUTS) as ShortcutActionId[]) {
    normalized[key] = next[key] ? parseStep(next[key]) : "";
  }
  cache = normalized;
  writeStored(STORAGE_KEY, JSON.stringify(normalized));
  for (const fn of listeners) fn();
}

export function resetCustomShortcuts(): CustomShortcutMap {
  const fresh = { ...DEFAULT_CUSTOM_SHORTCUTS };
  setCustomShortcuts(fresh);
  return fresh;
}

export function subscribeCustomShortcuts(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** True when a KeyboardEvent matches the user's configured combo for `action`. */
export function matchesCustomShortcut(e: KeyboardEvent, action: ShortcutActionId, isMac: boolean = detectMac()): boolean {
  const combo = getCustomShortcuts()[action];
  if (!combo) return false;
  const target = parseStep(combo);
  if (describeEvent(e, isMac) === target) return true;
  // In jsdom or cross-platform tests where navigator.platform is empty, allow Meta as mod too.
  if (!isMac && e.metaKey && !e.ctrlKey && describeEvent(e, true) === target) return true;
  return false;
}

/** Formats a combo in Foxmail macOS style (e.g. `⌥⌘R`, `⌘↩`, `⇧⌘↑`). */
export function formatShortcutLabel(combo: string, isMac: boolean = detectMac()): string {
  if (!combo) return "";
  return formatCombo(combo, isMac).replace(/↵/g, "↩");
}
