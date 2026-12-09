import { FlintError } from "@flint/core";
import { emit, parseId, parseLimit, resolveAccountId, type Ctx } from "../ctx";
import { renderTable } from "../table";
import { formatAddresses } from "../text";
import { formatFull, formatShort } from "../time";

export async function attachment(ctx: Ctx, idRaw: string): Promise<void> {
  const path = await ctx.client.saveAttachment(parseId(idRaw, "attachment id"));
  emit(ctx, { path }, (r) => `Saved to ${r.path}`);
}

export async function exportMail(ctx: Ctx, idRaw: string, opts: { out?: string }): Promise<void> {
  const path = await ctx.client.exportMessage(parseId(idRaw, "message id"), opts.out);
  emit(ctx, { path }, (r) => `Exported to ${r.path}`);
}

export async function cancel(ctx: Ctx, idRaw: string): Promise<void> {
  const id = parseId(idRaw, "scheduled id");
  const d = await ctx.client.cancelSend(id);
  emit(ctx, d, (x) => `Cancelled send ${id}. Draft ${x.id} is kept; send it again with: flint send ${x.id}`);
}

export async function undo(ctx: Ctx, token: string): Promise<void> {
  await ctx.client.undo(token);
  emit(ctx, { ok: true }, () => "Undone.");
}

export async function unsubscribe(ctx: Ctx, idRaw: string): Promise<void> {
  const r = await ctx.client.unsubscribe(parseId(idRaw, "message id"));
  const how = { one_click: "Unsubscribed (one-click request sent).", mailto: "Unsubscribe email sent.", browser: "Opened the unsubscribe page in your browser; finish it there." };
  emit(ctx, r, (x) => how[x.method]);
}

export async function block(ctx: Ctx, pattern: string, on: boolean): Promise<void> {
  if (on) await ctx.client.blockSender(pattern);
  else await ctx.client.unblockSender(pattern);
  emit(ctx, { pattern, blocked: on }, () => `${on ? "Blocked" : "Unblocked"} ${pattern}.`);
}

export async function blocked(ctx: Ctx): Promise<void> {
  const rows = await ctx.client.listBlocked();
  emit(ctx, rows, (l) => l.length === 0 ? "No blocked senders." : renderTable(
    ["PATTERN", "BLOCKED"], l.map((b) => [b.pattern, formatShort(b.createdAt, ctx.now)]), { width: ctx.width, style: ctx.style },
  ));
}

export async function folders(ctx: Ctx, opts: { account?: string }): Promise<void> {
  const only = await resolveAccountId(ctx, opts.account);
  const accounts = (await ctx.client.listAccounts()).filter((a) => only === undefined || a.id === only);
  const rows = (await Promise.all(accounts.map(async (a) => (await ctx.client.listFolders(a.id)).map((f) => ({ ...f, account: a.email }))))).flat();
  emit(ctx, rows, (l) => l.length === 0 ? "No folders." : renderTable(
    ["ID", "ACCOUNT", "NAME", "ROLE", "UNREAD", "TOTAL"],
    l.map((f) => [String(f.id), f.account, f.name, f.role ?? "", String(f.unread), String(f.total ?? 0)]),
    { width: ctx.width, style: ctx.style },
  ));
}

export async function folderCreate(ctx: Ctx, name: string, opts: { account?: string }): Promise<void> {
  let accountId = await resolveAccountId(ctx, opts.account);
  if (!accountId) {
    const accounts = await ctx.client.listAccounts();
    if (accounts.length === 0) throw new FlintError("invalid", "No mail account configured.");
    if (accounts.length > 1) throw new FlintError("invalid", "Multiple accounts configured; pass --account <email>.");
    accountId = accounts[0]!.id;
  }
  const folder = await ctx.client.createFolder(accountId, name);
  emit(ctx, folder, (f) => `Created folder ${f.name} (id ${f.id}).`);
}

export async function drafts(ctx: Ctx): Promise<void> {
  const rows = await ctx.client.listDrafts();
  emit(ctx, rows, (l) => l.length === 0 ? "No drafts." : renderTable(
    ["ID", "TO", "SUBJECT"], l.map((d) => [String(d.id), formatAddresses(d.to), d.subject || "(none)"]), { width: ctx.width, style: ctx.style },
  ));
}

export async function deleteDraft(ctx: Ctx, idRaw: string): Promise<void> {
  const id = parseId(idRaw, "draft id");
  await ctx.client.deleteDraft(id);
  emit(ctx, { deleted: id }, () => `Deleted draft ${id}.`);
}

export async function queue(ctx: Ctx): Promise<void> {
  const rows = await ctx.client.listScheduled();
  emit(ctx, rows, (l) => l.length === 0 ? "Nothing queued." : renderTable(
    ["ID", "DRAFT", "SENDS", "STATUS", "TO", "SUBJECT"],
    l.map((s) => [String(s.id), String(s.draftId), formatFull(s.sendAt), s.status, formatAddresses(s.to), s.subject]),
    { width: ctx.width, style: ctx.style },
  ));
}

export async function contacts(ctx: Ctx, query: string | undefined, opts: { limit?: string }): Promise<void> {
  const rows = await ctx.client.listContacts(query ?? "", parseLimit(opts.limit, 25));
  emit(ctx, rows, (l) => l.length === 0 ? "No contacts." : renderTable(
    ["EMAIL", "NAME"], l.map((c) => [c.email, c.name]), { width: ctx.width, style: ctx.style },
  ));
}

export async function contactSave(ctx: Ctx, email: string, opts: { name?: string; rename?: string }): Promise<void> {
  const contact = await ctx.client.saveContact({
    email,
    ...(opts.name !== undefined ? { name: opts.name } : {}),
    ...(opts.rename !== undefined ? { previousEmail: opts.rename } : {}),
  });
  emit(ctx, contact, (c) => `Saved contact ${c.name ? `${c.name} <${c.email}>` : c.email}.`);
}

export async function contactDelete(ctx: Ctx, email: string): Promise<void> {
  await ctx.client.deleteContact(email);
  emit(ctx, { deleted: email }, () => `Deleted contact ${email}.`);
}
