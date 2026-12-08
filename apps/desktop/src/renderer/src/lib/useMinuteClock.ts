import { useSyncExternalStore } from "react";

const MINUTE_MS = 60_000;

let current = Date.now();
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function scheduleNext(): void {
  if (timer !== null || listeners.size === 0) return;
  const delay = MINUTE_MS - (Date.now() % MINUTE_MS) + 25;
  timer = setTimeout(() => {
    timer = null;
    current = Date.now();
    for (const listener of listeners) listener();
    scheduleNext();
  }, delay);
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) current = Date.now();
  listeners.add(listener);
  scheduleNext();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

function snapshot(): number {
  return current;
}

/** Shared minute-aligned epoch clock so list and reader timestamps update together on a single timer. */
export function useMinuteClock(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
