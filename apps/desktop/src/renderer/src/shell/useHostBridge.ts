import { useEffect, useRef } from "react";
import { stepTextSize } from "../lib/textSize";
import { getHost } from "../lib/host";
import { navStore } from "../state/nav";
import { handleMenuAction } from "./menuActions";
import type { AppCommands } from "./useAppCommands";
import { undoAction } from "./useGlobalShortcuts";

/** Window event the reader listens for to print the open conversation (File, Print). */
export const PRINT_EVENT = "flint:print";

/** Menu actions that act on the page itself rather than on app state. Returns false for anything else. */
export function handleHostAction(action: string, cmds: Pick<AppCommands, "undo">): boolean {
  switch (action) {
    case "undo":
      undoAction(cmds);
      return true;
    case "text-size:bigger":
    case "text-size:smaller":
    case "text-size:reset":
      stepTextSize(action === "text-size:bigger" ? 1 : action === "text-size:smaller" ? -1 : 0);
      return true;
    case "print":
      window.dispatchEvent(new Event(PRINT_EVENT));
      return true;
    default:
      return false;
  }
}

/** Notification clicks open their thread; native menu clicks and mailto links run app commands. */
export function useHostBridge(cmds: AppCommands): void {
  const ref = useRef(cmds);
  ref.current = cmds;
  useEffect(() => {
    const host = getHost();
    const offHost = host
      ? [
          host.onOpenThread((id) => navStore.getState().openThread(id, { fromOutside: true })),
          host.onMenu((action, arg) => {
            if (!handleHostAction(action, ref.current)) handleMenuAction(action, arg, ref.current);
          }),
        ]
      : [];
    host?.notifyReady?.();
    return () => {
      for (const off of offHost) off();
    };
  }, []);
}
