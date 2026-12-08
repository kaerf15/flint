import { execFile, execFileSync } from "node:child_process";

export type ScutilProxyConfig = {
  socks?: string;
  https?: string;
  http?: string;
  exceptions: string[];
};

const CACHE_TTL_MS = 10_000;
let cached: { at: number; config: ScutilProxyConfig } | null = null;
let inFlight: Promise<ScutilProxyConfig | null> | null = null;
let hostResolver: ((url: string) => Promise<string>) | null = null;

/**
 * Registers an OS-native async proxy resolver (e.g. Electron's `session.defaultSession.resolveProxy`)
 * that returns standard PAC-style directives (`DIRECT`, `PROXY host:port`, `SOCKS5 host:port`, ...).
 * When installed, IMAP/SMTP automatically honor direct, HTTP, HTTPS, SOCKS5, PAC, and VPN switches
 * identically to the OS and browser without platform-specific special cases.
 */
export function setSystemProxyResolver(resolver: ((url: string) => Promise<string>) | null): void {
  hostResolver = resolver;
}

/** Parses a Chromium/PAC proxy resolution string (e.g. `"PROXY 127.0.0.1:11888; DIRECT"`) into an outbound proxy URL. */
export function parseProxyResolution(raw: string): string | undefined {
  for (const entry of raw.split(";")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const [schemeRaw, targetRaw] = trimmed.split(/\s+/, 2);
    const scheme = schemeRaw?.toUpperCase();
    if (scheme === "DIRECT") return undefined;
    const target = targetRaw?.trim();
    if (!target) continue;
    if (scheme === "PROXY" || scheme === "HTTP") return `http://${target}`;
    if (scheme === "HTTPS") return `https://${target}`;
    if (scheme === "SOCKS4") return `socks4://${target}`;
    if (scheme === "SOCKS5" || scheme === "SOCKS") return `socks5://${target}`;
  }
  return undefined;
}

/** Parses the text output of `scutil --proxy` on macOS. */
export function parseScutilProxy(output: string): ScutilProxyConfig {
  const map = new Map<string, string>();
  const exceptions: string[] = [];
  let inExceptions = false;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("ExceptionsList :")) {
      inExceptions = true;
      continue;
    }
    if (inExceptions) {
      if (line === "}") {
        inExceptions = false;
        continue;
      }
      const m = /^\d+\s*:\s*(.+)$/.exec(line);
      if (m?.[1]) exceptions.push(m[1].trim());
      continue;
    }
    const kv = /^([A-Za-z0-9_]+)\s*:\s*(.+)$/.exec(line);
    if (kv?.[1] && kv[2]) map.set(kv[1], kv[2].trim());
  }

  const socks = map.get("SOCKSEnable") === "1" && map.get("SOCKSProxy") && map.get("SOCKSPort")
    ? `socks5://${map.get("SOCKSProxy")}:${map.get("SOCKSPort")}`
    : undefined;
  const https = map.get("HTTPSEnable") === "1" && map.get("HTTPSProxy") && map.get("HTTPSPort")
    ? `http://${map.get("HTTPSProxy")}:${map.get("HTTPSPort")}`
    : undefined;
  const http = map.get("HTTPEnable") === "1" && map.get("HTTPProxy") && map.get("HTTPPort")
    ? `http://${map.get("HTTPProxy")}:${map.get("HTTPPort")}`
    : undefined;

  return { socks, https, http, exceptions };
}

/** True when `host` matches a proxy bypass entry (e.g. `localhost`, `*.local`, `.example.com`, `10.0.0.0/8`). */
export function matchesProxyException(host: string, patterns: string[]): boolean {
  const h = host.trim().toLowerCase();
  if (!h) return true;
  for (const raw of patterns) {
    const p = raw.trim().toLowerCase();
    if (!p) continue;
    if (p === "*") return true;
    if (p === h) return true;
    if (p.startsWith("*.")) {
      const suffix = p.slice(1); // ".foo.com"
      if (h.endsWith(suffix) || h === p.slice(2)) return true;
    } else if (p.startsWith(".")) {
      if (h.endsWith(p) || h === p.slice(1)) return true;
    } else if (p.includes("/")) {
      // Simple IPv4 prefix bypass like 127.0.0.0/8 or 10.0.0.0/8 or 192.168.0.0/16.
      const [net, bitsStr] = p.split("/");
      const bits = Number(bitsStr);
      if (net && Number.isFinite(bits) && isIpv4(h) && isIpv4(net)) {
        const mask = bits <= 0 ? 0 : bits >= 32 ? 0xffffffff : (~0 << (32 - bits)) >>> 0;
        if (((ipv4ToInt(h) & mask) >>> 0) === ((ipv4ToInt(net) & mask) >>> 0)) return true;
      }
    }
  }
  return false;
}

function isIpv4(s: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(s);
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => ((acc << 8) | (Number(part) & 255)) >>> 0, 0);
}

/**
 * Refreshes the cached macOS system proxy configuration asynchronously without blocking the event loop.
 * Safe to call repeatedly; concurrent calls share one `scutil --proxy` invocation.
 */
export function warmSystemProxy(
  env: NodeJS.ProcessEnv = process.env,
  options: { force?: boolean } = {},
): Promise<ScutilProxyConfig | null> {
  if (hostResolver) return Promise.resolve(null);
  if (process.platform !== "darwin") return Promise.resolve(null);
  if (env["VITEST"] || env["NODE_ENV"] === "test") return Promise.resolve(null);
  const now = Date.now();
  if (!options.force && cached && now - cached.at < CACHE_TTL_MS) return Promise.resolve(cached.config);
  if (inFlight && !options.force) return inFlight;

  const next = new Promise<ScutilProxyConfig | null>((resolve) => {
    execFile("/usr/sbin/scutil", ["--proxy"], { encoding: "utf8", timeout: 1500 }, (err, stdout) => {
      if (inFlight === next) inFlight = null;
      if (err || !stdout) {
        resolve(cached?.config ?? null);
        return;
      }
      const config = parseScutilProxy(stdout);
      cached = { at: Date.now(), config };
      resolve(config);
    });
  });
  inFlight = next;
  return next;
}

/** Forces an immediate refresh of the cached macOS system proxy (e.g. after wake or a network error). */
export function refreshSystemProxy(env: NodeJS.ProcessEnv = process.env): Promise<ScutilProxyConfig | null> {
  return warmSystemProxy(env, { force: true });
}

/** One-time synchronous bootstrap so sync CLI callers never miss the macOS system proxy on cold start. */
function bootstrapSystemProxySync(): ScutilProxyConfig | null {
  if (process.platform !== "darwin") return null;
  try {
    const stdout = execFileSync("/usr/sbin/scutil", ["--proxy"], { encoding: "utf8", timeout: 1500 });
    if (!stdout) return null;
    const config = parseScutilProxy(stdout);
    cached = { at: Date.now(), config };
    return config;
  } catch {
    return null;
  }
}

/** Resolves loopback / `NO_PROXY` / standard `*_PROXY` environment variables. Returns `"direct"` when bypassed, a URL when configured, or `undefined` to fall through. */
function resolveEnvProxy(host: string, env: NodeJS.ProcessEnv): "direct" | string | undefined {
  const h = host.trim().toLowerCase();
  if (!h || h === "localhost" || h === "127.0.0.1" || h === "::1") return "direct";

  const noProxy = (env["NO_PROXY"] || env["no_proxy"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (noProxy.length > 0 && matchesProxyException(h, noProxy)) return "direct";

  const envProxy = env["ALL_PROXY"] || env["all_proxy"] || env["HTTPS_PROXY"] || env["https_proxy"] || env["HTTP_PROXY"] || env["http_proxy"];
  return envProxy?.trim() || undefined;
}

/**
 * Resolves the outbound proxy URL (`http://...` or `socks5://...`) for IMAP/SMTP connections to `host`.
 * Respects standard proxy env vars first, then the cached macOS system proxy settings (bootstrapping synchronously
 * on cold start if the async initial read has not completed yet).
 */
export function resolveSystemProxy(host: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env["VITEST"] || env["NODE_ENV"] === "test") return undefined;
  const fromEnv = resolveEnvProxy(host, env);
  if (fromEnv === "direct") return undefined;
  if (fromEnv) return fromEnv;

  if (process.platform !== "darwin") return undefined;
  const h = host.trim().toLowerCase();
  const now = Date.now();
  let mac = cached?.config ?? null;
  if (!mac) {
    mac = bootstrapSystemProxySync();
  } else if (now - cached!.at >= CACHE_TTL_MS) {
    void warmSystemProxy(env);
  }
  if (!mac) return undefined;
  if (matchesProxyException(h, mac.exceptions)) return undefined;
  return mac.socks ?? mac.https ?? mac.http;
}

/**
 * Resolves the outbound proxy URL asynchronously using the OS-native host resolver when available
 * (supporting direct, HTTP/HTTPS, SOCKS4/SOCKS5, PAC scripts, and live VPN switches with zero stale cache),
 * falling back to standard proxy env vars and macOS `scutil --proxy` outside Electron.
 */
export async function resolveSystemProxyAsync(
  host: string,
  port?: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const fromEnv = resolveEnvProxy(host, env);
  if (fromEnv === "direct") return undefined;
  if (fromEnv) return fromEnv;

  if (hostResolver) {
    const h = host.trim().toLowerCase();
    const bracketed = h.includes(":") && !h.startsWith("[") ? `[${h}]` : h;
    const url = `https://${bracketed}${port ? `:${port}` : ""}`;
    try {
      const resolved = await hostResolver(url);
      return parseProxyResolution(resolved);
    } catch {
      // Fall through to OS fallback below.
    }
  }

  if (env["VITEST"] || env["NODE_ENV"] === "test") return undefined;
  await warmSystemProxy(env);
  return resolveSystemProxy(host, env);
}
