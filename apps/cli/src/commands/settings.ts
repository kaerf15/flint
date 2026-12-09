import type { DeepPartial, Settings } from "@flint/core/types";
import { FlintError } from "@flint/core/types";
import { emit, type Ctx } from "../ctx";

function getByPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object" || !(part in (cur as Record<string, unknown>))) {
      throw new FlintError("not_found", `Unknown setting "${path}".`);
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function parseSettingValue(raw: string): unknown {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  if ((raw.startsWith("[") && raw.endsWith("]")) || (raw.startsWith("{") && raw.endsWith("}"))) {
    try { return JSON.parse(raw); } catch { /* fall through to string */ }
  }
  return raw;
}

function buildPatch(path: string, value: unknown): DeepPartial<Omit<Settings, "google" | "agents">> {
  const parts = path.split(".").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) {
    throw new FlintError("invalid", `Use a dotted setting key like sync.pollIntervalMinutes or appearance.theme (got "${path}").`);
  }
  const root: Record<string, unknown> = {};
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const next: Record<string, unknown> = {};
    cur[parts[i]!] = next;
    cur = next;
  }
  cur[parts[parts.length - 1]!] = value;
  return root as DeepPartial<Omit<Settings, "google" | "agents">>;
}

function flatten(obj: Record<string, unknown>, prefix = ""): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      out.push(...flatten(v as Record<string, unknown>, key));
    } else {
      out.push([key, v]);
    }
  }
  return out;
}

export async function settingsGet(ctx: Ctx, key?: string): Promise<void> {
  const all = await ctx.client.getCliSettings();
  if (!key) {
    emit(ctx, all, (s) => flatten(s as unknown as Record<string, unknown>).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join("\n"));
    return;
  }
  const val = getByPath(all, key);
  emit(ctx, { key, value: val }, (r) => `${r.key} = ${JSON.stringify(r.value)}`);
}

export async function settingsSet(ctx: Ctx, key: string, rawValue: string): Promise<void> {
  const parsed = parseSettingValue(rawValue);
  const patch = buildPatch(key, parsed);
  const updated = await ctx.client.updateCliSettings(patch);
  const nextVal = getByPath(updated, key);
  emit(ctx, { key, value: nextVal }, (r) => `Updated ${r.key} = ${JSON.stringify(r.value)}`);
}
