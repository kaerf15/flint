import type { FlintApi } from "@flint/core/api";
import type { Address, FlintEvent } from "@flint/core/types";
import { FlintError } from "@flint/core/types";
import type { Style } from "./style";

export type CliClient = Omit<FlintApi, "subscribe"> & { events(): AsyncIterable<FlintEvent> };

export type Ctx = {
  client: CliClient;
  json: boolean;
  isTTY: boolean;
  out(line: string): void;
  /** Notes for the person or agent that must not pollute stdout (JSON stays parseable). */
  warn(line: string): void;
  confirm(prompt: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  now: Date;
  style: Style;
  width: number;
  readFile(path: string): Promise<string>;
  readStdin(): Promise<string>;
  env: Record<string, string | undefined>;
};

/** Prints JSON in --json mode, otherwise runs the human renderer. */
export function emit<T>(ctx: Ctx, data: T, human: (d: T) => string): void {
  ctx.out(ctx.json ? JSON.stringify(data, null, 2) : human(data));
}

export function parseId(raw: string, what = "thread id"): number {
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) throw new FlintError("invalid", `"${raw}" isn't a ${what}. Use a number from "flint list".`);
  return Number(raw);
}

export function parseIds(raw: string[], what?: string): number[] {
  return raw.map((r) => parseId(r, what));
}

export function parseLimit(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 500) {
    throw new FlintError("invalid", "--limit must be a number from 1 to 500 (use --cursor to paginate more).");
  }
  return Number(raw);
}

/** Human-readable binary byte size (e.g. "0 B", "14 KB", "3.2 MB", "1.45 GB"). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, "")} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, "")} MB`;
  const gb = mb / 1024;
  return `${gb >= 100 ? Math.round(gb) : gb.toFixed(2).replace(/\.00$/, "")} GB`;
}

/** Collects repeated or comma-separated option values. */
export function collect(value: string, previous: string[] = []): string[] {
  return [...previous, ...value.split(",").map((s) => s.trim()).filter(Boolean)];
}

/** Collects repeated option values verbatim (without splitting on commas, safe for file paths or regexes). */
export function collectRaw(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

const ADDRESS = /^(?:(.*?)\s*<([^<>\s]+@[^<>\s]+)>|([^<>\s]+@[^<>\s]+))$/;

export function parseAddresses(values: string[] | undefined): Address[] {
  return (values ?? []).map((v) => {
    const m = ADDRESS.exec(v.trim());
    if (!m) throw new FlintError("invalid", `"${v}" isn't an email address.`);
    return { name: (m[1] ?? "").replace(/^"|"$/g, ""), address: m[2] ?? m[3] ?? "" };
  });
}

export async function resolveAccountId(ctx: Ctx, email: string | undefined): Promise<string | undefined> {
  if (!email) return undefined;
  const accounts = await ctx.client.listAccounts();
  const hit = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase() || a.id === email);
  if (!hit) throw new FlintError("not_found", `No account for ${email}. Run "flint accounts" to see them.`);
  return hit.id;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
