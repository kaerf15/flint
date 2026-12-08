import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { watchNetworkChanges } from "./network-watcher";

function fakeChild() {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stdin: EventEmitter & { written: string[]; write: (s: string) => void };
    killed: boolean;
    kill: ReturnType<typeof vi.fn>;
    unref: ReturnType<typeof vi.fn>;
  };
  proc.stdout = new EventEmitter();
  const stdin = new EventEmitter() as EventEmitter & { written: string[]; write: (s: string) => void };
  stdin.written = [];
  stdin.write = (s: string) => { stdin.written.push(s); };
  proc.stdin = stdin;
  proc.killed = false;
  proc.kill = vi.fn(() => { proc.killed = true; return true; });
  proc.unref = vi.fn();
  return proc;
}

describe("watchNetworkChanges", () => {
  it("coalesces bursts of OS route events and wake triggers into one reconnect", async () => {
    vi.useFakeTimers();
    try {
      const child = fakeChild();
      const onChange = vi.fn();
      const watcher = watchNetworkChanges(onChange, {
        platform: "darwin",
        debounceMs: 500,
        spawn: (() => child as unknown as ChildProcess) as unknown as typeof import("node:child_process").spawn,
      });

      expect(child.stdin.written.join("")).toContain("State:/Network/Global/Proxies");
      expect(child.stdin.written.join("")).toContain("State:/Network/Global/IPv4");
      expect(child.stdin.written.join("")).toContain("n.watch");

      // Simulate wake + burst of route/DNS/proxy notifications within 400ms.
      watcher.trigger();
      vi.advanceTimersByTime(200);
      child.stdout.emit("data", Buffer.from("notification callback\n"));
      vi.advanceTimersByTime(200);
      child.stdout.emit("data", Buffer.from("notification callback\n"));
      expect(onChange).not.toHaveBeenCalled();

      vi.advanceTimersByTime(500);
      expect(onChange).toHaveBeenCalledTimes(1);

      watcher.stop();
      expect(child.kill).toHaveBeenCalledWith("SIGTERM");

      // Events after stop() are ignored.
      child.stdout.emit("data", Buffer.from("late\n"));
      watcher.trigger();
      vi.advanceTimersByTime(1000);
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("respawns scutil after an unexpected exit while active, and stops cleanly after stop()", () => {
    vi.useFakeTimers();
    try {
      const first = fakeChild();
      const second = fakeChild();
      const children = [first, second];
      const spawn = vi.fn(() => children[spawn.mock.calls.length - 1] as unknown as ChildProcess);
      const onChange = vi.fn();
      const watcher = watchNetworkChanges(onChange, {
        platform: "darwin",
        debounceMs: 200,
        respawnDelayMs: 500,
        spawn: spawn as unknown as typeof import("node:child_process").spawn,
      });

      expect(spawn).toHaveBeenCalledTimes(1);
      // Unexpected exit triggers a delayed respawn.
      first.emit("exit", 1, null);
      vi.advanceTimersByTime(499);
      expect(spawn).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(spawn).toHaveBeenCalledTimes(2);

      // Events on the respawned child still trigger onChange.
      second.stdout.emit("data", Buffer.from("changed\n"));
      vi.advanceTimersByTime(200);
      expect(onChange).toHaveBeenCalledTimes(1);

      // Stopping prevents any further respawns when the child exits.
      watcher.stop();
      second.emit("exit", 0, "SIGTERM");
      vi.advanceTimersByTime(2000);
      expect(spawn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
