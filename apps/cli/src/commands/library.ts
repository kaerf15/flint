import type { Signature, Template } from "@flint/core/types";
import { FlintError } from "@flint/core/types";
import { emit, parseId, resolveAccountId, type Ctx } from "../ctx";
import { renderTable } from "../table";
import { htmlToReadable, textToHtml } from "../text";

export async function templatesList(ctx: Ctx): Promise<void> {
  const rows = await ctx.client.listTemplates();
  emit(ctx, rows, (list) => list.length === 0 ? "No templates." : renderTable(
    ["ID", "NAME", "SUBJECT"],
    list.map((t) => [String(t.id), t.name, t.subject || "(none)"]),
    { width: ctx.width, style: ctx.style },
  ));
}

export async function templateSave(
  ctx: Ctx,
  opts: { id?: string; name: string; subject?: string; body?: string; bodyFile?: string },
): Promise<void> {
  if (opts.body !== undefined && opts.bodyFile !== undefined) throw new FlintError("invalid", "Use --body or --body-file, not both.");
  const raw = opts.bodyFile !== undefined ? await ctx.readFile(opts.bodyFile) : opts.body === "-" ? await ctx.readStdin() : (opts.body ?? "");
  const saved: Template = await ctx.client.saveTemplate({
    ...(opts.id ? { id: parseId(opts.id, "template id") } : {}),
    name: opts.name.trim(),
    subject: opts.subject ?? "",
    html: textToHtml(raw),
  });
  emit(ctx, saved, (t) => `Saved template ${t.id} (${t.name}).`);
}

export async function templateDelete(ctx: Ctx, idRaw: string): Promise<void> {
  const id = parseId(idRaw, "template id");
  await ctx.client.deleteTemplate(id);
  emit(ctx, { deleted: id }, () => `Deleted template ${id}.`);
}

export async function signaturesList(ctx: Ctx): Promise<void> {
  const rows = await ctx.client.listSignatures();
  emit(ctx, rows, (list) => list.length === 0 ? "No signatures." : renderTable(
    ["ID", "NAME", "DEFAULT", "PREVIEW"],
    list.map((s) => {
      const defs = [s.defaultNew ? "new" : "", s.defaultReply ? "reply" : ""].filter(Boolean).join(",");
      return [String(s.id), s.name, defs || "-", htmlToReadable(s.html).replace(/\s+/g, " ").slice(0, 50)];
    }),
    { width: ctx.width, style: ctx.style },
  ));
}

export async function signatureSave(
  ctx: Ctx,
  opts: { id?: string; name: string; body?: string; bodyFile?: string; accounts?: string[]; defaultNew?: boolean; defaultReply?: boolean },
): Promise<void> {
  if (opts.body !== undefined && opts.bodyFile !== undefined) throw new FlintError("invalid", "Use --body or --body-file, not both.");
  const raw = opts.bodyFile !== undefined ? await ctx.readFile(opts.bodyFile) : opts.body === "-" ? await ctx.readStdin() : (opts.body ?? "");
  const accountIds: string[] = [];
  for (const a of opts.accounts ?? []) {
    const id = await resolveAccountId(ctx, a);
    if (id) accountIds.push(id);
  }
  const saved: Signature = await ctx.client.saveSignature({
    ...(opts.id ? { id: parseId(opts.id, "signature id") } : {}),
    name: opts.name.trim(),
    html: textToHtml(raw),
    accountIds,
    defaultNew: opts.defaultNew === true,
    defaultReply: opts.defaultReply === true,
  });
  emit(ctx, saved, (s) => `Saved signature ${s.id} (${s.name}).`);
}

export async function signatureDelete(ctx: Ctx, idRaw: string): Promise<void> {
  const id = parseId(idRaw, "signature id");
  await ctx.client.deleteSignature(id);
  emit(ctx, { deleted: id }, () => `Deleted signature ${id}.`);
}
