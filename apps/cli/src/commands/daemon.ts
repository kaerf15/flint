import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { AppNotRunningError, connectAgent } from "@flint/core/agent/client";
import { agentPaths, defaultDataDir, readSocketPointer } from "@flint/core/agent/paths";
import { FlintError } from "@flint/core/types";
import { emit, type Ctx } from "../ctx";

const DAEMON_PID_FILE = "daemon.pid";

export function daemonPidPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(defaultDataDir(env), DAEMON_PID_FILE);
}

export function readDaemonPid(env: NodeJS.ProcessEnv = process.env): number | null {
  try {
    const raw = readFileSync(daemonPidPath(env), "utf8").trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function resolveFlintAppBinary(explicit?: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    explicit,
    env.FLINT_APP_BIN,
    "/Applications/Flint.app/Contents/MacOS/Flint",
    join(homedir(), "Applications", "Flint.app", "Contents", "MacOS", "Flint"),
  ].filter((c): c is string => typeof c === "string" && c.trim().length > 0);
  for (const c of candidates) {
    const bin = c.endsWith(".app") ? join(c, "Contents", "MacOS", "Flint") : c;
    if (existsSync(bin)) return bin;
  }
  return null;
}

async function isAgentResponsive(env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const client = connectAgent({ agent: "cli", dataDir: defaultDataDir(env) });
    await client.getSyncStatus();
    return true;
  } catch {
    return false;
  }
}

export async function startHeadlessDaemon(opts: {
  appPath?: string;
  timeoutSec?: number;
  env?: NodeJS.ProcessEnv;
  sleep?: (ms: number) => Promise<void>;
} = {}): Promise<{ started: boolean; alreadyRunning: boolean; pid: number | null; socketPath: string }> {
  const env = opts.env ?? process.env;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const dataDir = defaultDataDir(env);
  const socket = readSocketPointer(dataDir) ?? agentPaths(dataDir).socketPath;

  if (await isAgentResponsive(env)) {
    const existingPid = readDaemonPid(env);
    return { started: false, alreadyRunning: true, pid: existingPid && isProcessAlive(existingPid) ? existingPid : null, socketPath: socket };
  }

  const bin = resolveFlintAppBinary(opts.appPath, env);
  if (!bin) {
    throw new FlintError(
      "not_found",
      "Could not find Flint.app. Install Flint in /Applications/Flint.app or pass --app <path> / set FLINT_APP_BIN.",
    );
  }

  const childEnv: NodeJS.ProcessEnv = { ...env, FLINT_HEADLESS: "1" };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const child = spawn(bin, ["--headless"], {
    detached: true,
    stdio: "ignore",
    env: childEnv,
  });
  child.unref();

  const deadline = Date.now() + Math.max(1, opts.timeoutSec ?? 15) * 1000;
  while (Date.now() < deadline) {
    await sleep(250);
    if (await isAgentResponsive(env)) {
      const pid = readDaemonPid(env) ?? child.pid ?? null;
      return { started: true, alreadyRunning: false, pid, socketPath: readSocketPointer(dataDir) ?? agentPaths(dataDir).socketPath };
    }
  }
  throw new FlintError("network", "Timed out waiting for headless Flint daemon to start.");
}

export async function daemonStatus(ctx: Ctx): Promise<void> {
  const dataDir = defaultDataDir(ctx.env);
  const socketPath = readSocketPointer(dataDir) ?? agentPaths(dataDir).socketPath;
  const pid = readDaemonPid(ctx.env);
  const pidAlive = pid !== null && isProcessAlive(pid);

  let running = false;
  try {
    await ctx.client.getSyncStatus();
    running = true;
  } catch (e) {
    if (!(e instanceof AppNotRunningError)) throw e;
  }

  const mode = !running ? "stopped" : pidAlive ? "headless" : "gui";
  emit(ctx, { running, mode, pid: pidAlive ? pid : null, socketPath }, (r) => {
    if (!r.running) return "Flint is stopped.";
    if (r.mode === "headless") return `Flint headless daemon is running (pid ${r.pid}).\nSocket: ${r.socketPath}`;
    return `Flint desktop app is running.\nSocket: ${r.socketPath}`;
  });
}

export async function daemonStart(ctx: Ctx, opts: { app?: string; timeout?: string }): Promise<void> {
  const timeoutSec = opts.timeout !== undefined ? Number(opts.timeout) : 15;
  if (!Number.isFinite(timeoutSec) || timeoutSec < 1 || timeoutSec > 120) {
    throw new FlintError("invalid", "--timeout must be a number of seconds between 1 and 120.");
  }
  const res = await startHeadlessDaemon({ appPath: opts.app, timeoutSec, env: ctx.env, sleep: ctx.sleep });
  emit(ctx, res, (r) =>
    r.alreadyRunning
      ? `Flint is already running${r.pid ? ` (headless pid ${r.pid})` : ""}.`
      : `Started Flint headless daemon${r.pid ? ` (pid ${r.pid})` : ""}.\nSocket: ${r.socketPath}`,
  );
}

export async function daemonStop(ctx: Ctx, opts: { force?: boolean }): Promise<void> {
  const pid = readDaemonPid(ctx.env);
  if (pid === null || !isProcessAlive(pid)) {
    if (pid !== null) rmSync(daemonPidPath(ctx.env), { force: true });
    const responsive = await isAgentResponsive(ctx.env);
    if (responsive && !opts.force) {
      throw new FlintError("conflict", "Flint is running as a desktop GUI app, not a headless daemon. Quit Flint normally from the app.");
    }
    emit(ctx, { stopped: false, reason: "not_running" }, () => "No headless Flint daemon is running.");
    return;
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && isProcessAlive(pid)) {
    await ctx.sleep(200);
  }
  if (isProcessAlive(pid)) {
    if (opts.force) {
      try { process.kill(pid, "SIGKILL"); } catch { /* ignore */ }
    } else {
      throw new FlintError("network", `Timed out waiting for daemon pid ${pid} to exit. Retry with --force.`);
    }
  }
  rmSync(daemonPidPath(ctx.env), { force: true });
  emit(ctx, { stopped: true, pid }, (r) => `Stopped Flint headless daemon (pid ${r.pid}).`);
}
