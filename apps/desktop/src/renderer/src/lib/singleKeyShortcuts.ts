import { parseCombo } from "./shortcuts";
import { readStored, writeStored } from "./storage";

const SINGLE_KEY_KEY = "flint.singleKeyShortcuts";

/** Gmail-style single-key shortcuts. Off by default unless explicitly enabled on this device. */
export function singleKeyShortcutsOn(): boolean {
  return readStored(SINGLE_KEY_KEY) === "1";
}

export function setSingleKeyShortcuts(on: boolean): void {
  writeStored(SINGLE_KEY_KEY, on ? "1" : "0");
}

/** Keys that are not characters, so they stay on when single-key shortcuts are off. */
const NON_CHARACTER_KEYS = new Set(["Escape", "Enter", "ArrowUp", "ArrowDown", "F6"]);

/** Whether a combo starts with a key pressed on its own (e, #, Backspace, the g of "g i"), which the toggle turns off. */
export function isSingleKeyCombo(combo: string): boolean {
  const first = parseCombo(combo)[0] ?? "";
  if (/^(mod|ctrl|alt)\+/.test(first)) return false;
  const key = first.replace(/^shift\+/, "");
  return !NON_CHARACTER_KEYS.has(key);
}

/** Returns the shortcut combo to display in tooltips/menus, hiding disabled Gmail single-key combos. */
export function visibleShortcut(combo: string | undefined): string | undefined {
  if (!combo) return undefined;
  if (isSingleKeyCombo(combo) && !singleKeyShortcutsOn()) return undefined;
  return combo;
}
