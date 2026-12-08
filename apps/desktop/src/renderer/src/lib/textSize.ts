import { applyTextSize, readTextSize, TEXT_SIZES } from "./host";

/** Window event fired when View > Zoom changes the text size, so open views can follow it. */
export const TEXT_SIZE_EVENT = "flint:text-size";

/**
 * View > Zoom In (1), Zoom Out (-1) and Actual Size (0). Steps through the Text size choices and saves the result,
 * so the menu and the setting are one zoom and it survives a restart.
 */
export function stepTextSize(step: -1 | 0 | 1): void {
  const i = TEXT_SIZES.findIndex((t) => t.value === readTextSize());
  const next = step === 0 ? "default" : TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, i + step))]!.value;
  applyTextSize(next, true);
  window.dispatchEvent(new Event(TEXT_SIZE_EVENT));
}
