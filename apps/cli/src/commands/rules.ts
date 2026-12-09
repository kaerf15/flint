import type { Category, Rule, RuleAction, RuleCondition } from "@flint/core/types";
import { FlintError } from "@flint/core/types";
import { emit, parseId, plural, resolveAccountId, type Ctx } from "../ctx";
import { renderTable } from "../table";

const COND_FIELDS = new Set<RuleCondition["field"]>(["from", "to", "cc", "any_recipient", "subject", "body", "list_id", "has_attachment"]);
const COND_OPS = new Set<RuleCondition["op"]>(["contains", "equals", "ends_with", "matches", "is_true"]);
const CATEGORIES = new Set<Category>(["people", "notifications", "newsletters"]);

export function parseCondition(spec: string): RuleCondition {
  const first = spec.indexOf(":");
  if (first <= 0) {
    throw new FlintError("invalid", `Invalid --where "${spec}". Use field:op:value (e.g. from:contains:github.com, has_attachment:is_true).`);
  }
  const second = spec.indexOf(":", first + 1);
  const field = spec.slice(0, first).trim() as RuleCondition["field"];
  const op = (second >= 0 ? spec.slice(first + 1, second) : spec.slice(first + 1)).trim() as RuleCondition["op"];
  const value = second >= 0 ? spec.slice(second + 1) : "";
  if (!COND_FIELDS.has(field)) {
    throw new FlintError("invalid", `Unknown condition field "${field}". Use: ${[...COND_FIELDS].join(", ")}.`);
  }
  if (!COND_OPS.has(op)) {
    throw new FlintError("invalid", `Unknown condition op "${op}". Use: ${[...COND_OPS].join(", ")}.`);
  }
  if (op === "is_true") return { field, op, value: value.trim() || "true" };
  if (second <= first + 1 || !value.trim()) throw new FlintError("invalid", `Condition "${spec}" needs a non-empty value.`);
  return { field, op, value };
}

export function parseAction(spec: string): RuleAction {
  const idx = spec.indexOf(":");
  const type = (idx >= 0 ? spec.slice(0, idx) : spec).trim();
  const arg = idx >= 0 ? spec.slice(idx + 1).trim() : "";
  switch (type) {
    case "archive":
    case "trash":
    case "mark_read":
    case "pin":
    case "mute":
      return { type };
    case "notify": {
      if (!arg || arg === "true" || arg === "on") return { type: "notify", enabled: true };
      if (arg === "false" || arg === "off") return { type: "notify", enabled: false };
      throw new FlintError("invalid", `Invalid notify option "${arg}". Use notify, notify:on or notify:off.`);
    }
    case "category": {
      if (!CATEGORIES.has(arg as Category)) {
        throw new FlintError("invalid", `Invalid category "${arg}". Use: category:people, category:notifications or category:newsletters.`);
      }
      return { type: "category", category: arg as Category };
    }
    case "move": {
      if (!arg) throw new FlintError("invalid", `Use move:<folderPath> (e.g. move:Receipts).`);
      return { type: "move", folderPath: arg };
    }
    default:
      throw new FlintError("invalid", `Unknown action "${spec}". Use: archive, trash, mark_read, pin, mute, notify[:on|off], category:<name>, move:<folderPath>.`);
  }
}

function formatAction(a: RuleAction): string {
  if (a.type === "category") return `category:${a.category}`;
  if (a.type === "move") return `move:${a.folderPath}`;
  if (a.type === "notify") return a.enabled ? "notify" : "notify:off";
  return a.type;
}

export async function rulesList(ctx: Ctx): Promise<void> {
  const rows = await ctx.client.listRules();
  emit(ctx, rows, (list) => list.length === 0 ? "No rules." : renderTable(
    ["ID", "ON", "NAME", "MATCH", "CONDITIONS", "ACTIONS"],
    list.map((r) => [
      String(r.id),
      r.enabled ? "yes" : "no",
      r.name,
      r.match,
      r.conditions.map((c) => `${c.field}:${c.op}:${c.value}`).join(", "),
      r.actions.map(formatAction).join(", "),
    ]),
    { width: ctx.width, style: ctx.style },
  ));
}

export async function ruleAdd(
  ctx: Ctx,
  opts: { name: string; where: string[]; do: string[]; match?: string; account?: string; disabled?: boolean },
): Promise<void> {
  const match = (opts.match ?? "all").toLowerCase();
  if (match !== "all" && match !== "any") throw new FlintError("invalid", '--match must be "all" or "any".');
  if (!opts.where.length) throw new FlintError("invalid", "Add at least one condition with --where field:op:value.");
  if (!opts.do.length) throw new FlintError("invalid", "Add at least one action with --do <action>.");
  const conditions = opts.where.map(parseCondition);
  const actions = opts.do.map(parseAction);
  const accountId = (await resolveAccountId(ctx, opts.account)) ?? null;
  const existing = await ctx.client.listRules();
  const sortOrder = existing.reduce((max, r) => Math.max(max, r.sortOrder), -1) + 1;
  const saved: Rule = await ctx.client.saveRule({
    name: opts.name.trim(),
    enabled: opts.disabled !== true,
    accountId,
    match,
    conditions,
    actions,
    sortOrder,
  });
  emit(ctx, saved, (r) => `Saved rule ${r.id} (${r.name}).`);
}

export async function ruleToggle(ctx: Ctx, idRaw: string, enabled: boolean): Promise<void> {
  const id = parseId(idRaw, "rule id");
  const rule = (await ctx.client.listRules()).find((r) => r.id === id);
  if (!rule) throw new FlintError("not_found", `Rule ${id} not found.`);
  const saved = await ctx.client.saveRule({ ...rule, enabled });
  emit(ctx, saved, (r) => `${enabled ? "Enabled" : "Disabled"} rule ${r.id} (${r.name}).`);
}

export async function ruleDelete(ctx: Ctx, idRaw: string): Promise<void> {
  const id = parseId(idRaw, "rule id");
  await ctx.client.deleteRule(id);
  emit(ctx, { deleted: id }, () => `Deleted rule ${id}.`);
}

export async function ruleApply(ctx: Ctx, idRaw: string | undefined): Promise<void> {
  const id = idRaw !== undefined ? parseId(idRaw, "rule id") : undefined;
  const res = await ctx.client.applyRules(id);
  emit(ctx, res, (r) => `Applied ${id !== undefined ? `rule ${id}` : "enabled rules"}: ${plural(r.changed, "thread")} updated.`);
}
