/** How long a detected code stays in the in-memory registry after arrival. */
export const CODE_TTL_MS = 10 * 60_000;
/** Mail older than this when synced is ignored so an initial sync never floods notifications. */
export const CODE_MAX_AGE_MS = 15 * 60_000;
/** How long an auto-copied code stays on the clipboard before being cleared (if still unchanged). */
export const CODE_CLIPBOARD_CLEAR_MS = 90_000;
/** Hard cap on how many recent codes stay in memory at once. */
export const CODE_MAX_RECENT = 20;
