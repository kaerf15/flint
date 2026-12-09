import type { Category, ThreadListItem, ThreadQuery } from "@flint/core/types";
import { FlintError } from "@flint/core/types";
import { emit, formatBytes, parseId, parseLimit, plural, resolveAccountId, type Ctx } from "../ctx";
import { renderTable } from "../table";
import { parseSearch } from "@flint/core/search/parse";
import { formatAddresses, messageBody } from "../text";
import { formatFull, formatShort } from "../time";

const VIEWS = ["inbox", "pinned", "sent", "drafts", "archive", "trash", "spam", "snoozed", "blocked"] as const;
const CATEGORIES: Category[] = ["people", "notifications", "newsletters"];
const SORTS = ["newest", "oldest", "size"] as const;

export type ListOpts = { view?: string; account?: string; unread?: boolean; focused?: boolean; category?: string; sort?: string; limit?: string; cursor?: string };

function parseSort(raw: string | undefined): ThreadQuery["sort"] {
  if (raw === undefined) return undefined;
  const lower = raw.toLowerCase();
  if (!(SORTS as readonly string[]).includes(lower)) throw new FlintError("invalid", `Unknown sort "${raw}". Use ${SORTS.join(", ")}.`);
  return lower as ThreadQuery["sort"];
}

function who(t: ThreadListItem): string {
  const names = [...new Set(t.participants.map((p) => p.name || p.address))];
  return names.slice(-2).join(", ");
}

export function threadTable(ctx: Ctx, items: ThreadListItem[], nextCursor?: string | null): string {
  if (items.length === 0) return "No threads.";
  const showSize = items.some((t) => typeof t.sizeBytes === "number");
  const headers = showSize ? ["ID", "", "DATE", "SIZE", "FROM", "SUBJECT"] : ["ID", "", "DATE", "FROM", "SUBJECT"];
  const rows = items.map((t) => {
    const base = [
      String(t.id),
      `${t.unreadCount > 0 ? "*" : " "}${t.pinned ? "p" : " "}${t.hasAttachments ? "+" : " "}`,
      formatShort(t.lastDate, ctx.now),
    ];
    if (showSize) base.push(typeof t.sizeBytes === "number" ? formatBytes(t.sizeBytes) : "");
    base.push(who(t), t.messageCount > 1 ? `${t.subject} (${t.messageCount})` : t.subject);
    return base;
  });
  const table = renderTable(headers, rows, {
    width: ctx.width, style: ctx.style, bold: (i) => (items[i]?.unreadCount ?? 0) > 0,
  });
  return nextCursor ? `${table}\n${ctx.style.dim(`More results: --cursor ${nextCursor}`)}` : table;
}

export async function list(ctx: Ctx, opts: ListOpts): Promise<void> {
  const view = opts.view ?? "inbox";
  if (!(VIEWS as readonly string[]).includes(view)) throw new FlintError("invalid", `Unknown view "${view}". Use ${VIEWS.join(", ")}.`);
  if (opts.category && !CATEGORIES.includes(opts.category as Category)) throw new FlintError("invalid", `Unknown category "${opts.category}". Use ${CATEGORIES.join(", ")}.`);
  const query: ThreadQuery = {
    view: view as ThreadQuery["view"],
    accountId: await resolveAccountId(ctx, opts.account),
    unreadOnly: opts.unread || undefined,
    focused: opts.focused || undefined,
    category: opts.category as Category | undefined,
    sort: parseSort(opts.sort),
    limit: parseLimit(opts.limit, 25),
    cursor: opts.cursor || undefined,
  };
  const page = await ctx.client.listThreads(query);
  emit(ctx, page, (p) => threadTable(ctx, p.items, p.nextCursor));
}

export async function loadOlder(ctx: Ctx, opts: { view?: string; account?: string; category?: string }): Promise<void> {
  const view = opts.view ?? "inbox";
  if (!(VIEWS as readonly string[]).includes(view)) throw new FlintError("invalid", `Unknown view "${view}". Use ${VIEWS.join(", ")}.`);
  if (opts.category && !CATEGORIES.includes(opts.category as Category)) throw new FlintError("invalid", `Unknown category "${opts.category}". Use ${CATEGORIES.join(", ")}.`);
  const query: ThreadQuery = {
    view: view as ThreadQuery["view"],
    accountId: await resolveAccountId(ctx, opts.account),
    category: opts.category as Category | undefined,
  };
  const res = await ctx.client.loadOlder(query);
  emit(ctx, res, (r) => {
    const tail = r.hasMore ? " Older mail is still available on the server." : " Reached the beginning of server history.";
    return `Loaded ${plural(r.loaded, "older message")}.${tail}`;
  });
}

const OPERATORS = "from:, to:, cc:, subject:, in:, account:, has:attachment, is:unread|read|pinned|snoozed, before:YYYY-MM-DD, after:YYYY-MM-DD, larger:SIZE, smaller:SIZE";

/** Bare words that look like operators the search does not understand, so an agent can tell "no match" from "ignored". */
export function unrecognizedOperators(query: string): string[] {
  return parseSearch(query).terms
    .filter((t) => !t.phrase && /^[a-z][a-z-]*:[^/\s]/i.test(t.text))
    .map((t) => `${t.negated ? "-" : ""}${t.text}`);
}

export async function search(ctx: Ctx, query: string, opts: { account?: string; sort?: string; limit?: string; server?: boolean; cursor?: string }): Promise<void> {
  if (!query.trim()) throw new FlintError("invalid", `Give a search query. Supported: ${OPERATORS}.`);
  const sort = parseSort(opts.sort);
  const unknown = unrecognizedOperators(query);
  if (unknown.length) ctx.warn(`Warning: not a search operator, treated as plain text: ${unknown.join(", ")}. Supported: ${OPERATORS}.`);
  const accountId = await resolveAccountId(ctx, opts.account);
  if (opts.server) {
    const found = await ctx.client.searchServer(query, accountId);
    if (found.added > 0) ctx.warn(`Fetched ${plural(found.added, "older message")} from the mail server.`);
  }
  const page = await ctx.client.listThreads({
    view: "search",
    search: query,
    accountId,
    ...(sort ? { sort } : {}),
    limit: parseLimit(opts.limit, 25),
    cursor: opts.cursor || undefined,
  });
  emit(ctx, page, (p) => threadTable(ctx, p.items, p.nextCursor));
}

export async function read(ctx: Ctx, idRaw: string, opts: { raw?: boolean }): Promise<void> {
  const thread = await ctx.client.getThread(parseId(idRaw));
  emit(ctx, thread, (t) => {
    const parts = [ctx.style.bold(t.subject || "(no subject)"), ctx.style.dim(`thread ${t.id}, ${plural(t.messages.length, "message")}`)];
    for (const m of t.messages) {
      const head = [`Message ${m.id}`, `From: ${formatAddresses(m.from)}`, `To: ${formatAddresses(m.to)}`];
      if (m.cc.length) head.push(`Cc: ${formatAddresses(m.cc)}`);
      head.push(`Date: ${formatFull(m.date)}`);
      if (m.attachments.length) head.push(`Attachments: ${m.attachments.map((a) => `${a.filename} (${Math.max(1, Math.round(a.size / 1024))} KB, attachment ${a.id})`).join(", ")}`);
      parts.push("", ctx.style.dim("-".repeat(Math.min(ctx.width, 60))), head.join("\n"), "", messageBody(m, opts.raw === true));
    }
    return parts.join("\n");
  });
}
