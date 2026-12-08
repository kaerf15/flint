import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";

const WATCH_SCRIPT = [
  "n.add State:/Network/Global/Proxies",
  "n.add State:/Network/Global/IPv4",
  "n.add State:/Network/Global/IPv6",
  "n.add State:/Network/Global/DNS",
  "n.watch",
  "",
].join("\n");

const RESPAWN_DELAY_MS = 2_000;

export type NetworkWatcher = {
  /** Schedules a coalesced reconnect (e.g. on powerMonitor resume so wake + OS route events never double-reset). */
  trigger(): void;
  /** Stops watching and terminates the helper process. */
  stop(): void;
};

export type NetworkWatcherDeps = {
  platform?: NodeJS.Platform;
  debounceMs?: number;
  respawnDelayMs?: number;
  spawn?: typeof nodeSpawn;
};

/**
 * Watches macOS SystemConfiguration dynamic store for any network route, DNS, or proxy change
 * (Wi-Fi switch, VPN connect/disconnect, proxy/PAC change, TUN mode toggle) with zero polling
 * and invokes `onChange` once changes settle. Self-heals if the helper exits unexpectedly.
 */
export function watchNetworkChanges(onChange: () => void, deps: NetworkWatcherDeps = {}): NetworkWatcher {
  const platform = deps.platform ?? process.platform;
  const debounceMs = deps.debounceMs ?? 800;
  const respawnDelayMs = deps.respawnDelayMs ?? RESPAWN_DELAY_MS;
  const spawn = deps.spawn ?? nodeSpawn;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let respawnTimer: ReturnType<typeof setTimeout> | null = null;
  let child: ChildProcess | null = null;

  const schedule = (): void => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!stopped) onChange();
    }, debounceMs);
    timer.unref?.();
  };

  const startChild = (): void => {
    if (stopped || platform !== "darwin") return;
    try {
      const proc = spawn("/usr/sbin/scutil", [], { stdio: ["pipe", "pipe", "ignore"] });
      child = proc;
      proc.unref?.();
      proc.stdout?.on("data", (chunk: Buffer) => {
        if (chunk.length > 0) schedule();
      });
      proc.stdin?.on("error", () => undefined);
      proc.on("error", () => undefined);
      proc.on("exit", () => {
        if (child === proc) child = null;
        if (stopped || respawnTimer) return;
        respawnTimer = setTimeout(() => {
          respawnTimer = null;
          startChild();
        }, respawnDelayMs);
        respawnTimer.unref?.();
      });
      proc.stdin?.write(WATCH_SCRIPT);
    } catch {
      child = null;
    }
  };

  startChild();

  return {
    trigger: schedule,
    stop: () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (respawnTimer) {
        clearTimeout(respawnTimer);
        respawnTimer = null;
      }
      if (child && !child.killed) {
        try {
          child.kill("SIGTERM");
        } catch {}
      }
      child = null;
    },
  };
}
