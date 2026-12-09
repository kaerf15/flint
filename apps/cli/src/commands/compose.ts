import { resolve } from "node:path";
import type { Draft, DraftPatch } from "@flint/core/types";
import { FlintError } from "@flint/core/types";
import { emit, parseAddresses, parseId, resolveAccountId, type Ctx } from "../ctx";
import { formatAddresses, htmlToReadable, textToHtml } from "../text";
import { formatFull, parseFuture } from "../time";

export type ComposeOpts = {
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  body?: string;
  bodyFile?: string;
  account?: string;
  attach?: string[];
  template?: string;
  signature?: string;
};

async function bodyHtml(ctx: Ctx, opts: Pick<ComposeOpts, "body" | "bodyFile">): Promise<string | undefined> {
  if (opts.body !== undefined && opts.bodyFile !== undefined) throw new FlintError("invalid", "Use --body or --body-file, not both.");
  const text = opts.bodyFile !== undefined
    ? await ctx.readFile(opts.bodyFile)
    : opts.body === "-"
      ? await ctx.readStdin()
      : opts.body;
  return text === undefined ? undefined : textToHtml(text);
}

async function resolveTemplateId(ctx: Ctx, ref: string | undefined): Promise<number | undefined> {
  if (!ref) return undefined;
  if (/^\d+$/.test(ref.trim())) return parseId(ref.trim(), "template id");
  const all = await ctx.client.listTemplates();
  const hit = all.find((t) => t.name.toLowerCase() === ref.trim().toLowerCase());
  if (!hit) throw new FlintError("not_found", `No template "${ref}". Run "flint templates" to see them.`);
  return hit.id;
}

async function resolveSignatureId(ctx: Ctx, ref: string | undefined): Promise<number | null | undefined> {
  if (ref === undefined) return undefined;
  const trimmed = ref.trim();
  if (!trimmed || trimmed.toLowerCase() === "none") return null;
  if (/^\d+$/.test(trimmed)) return parseId(trimmed, "signature id");
  const all = await ctx.client.listSignatures();
  const hit = all.find((s) => s.name.toLowerCase() === trimmed.toLowerCase());
  if (!hit) throw new FlintError("not_found", `No signature "${ref}". Run "flint signatures" to see them.`);
  return hit.id;
}

async function attachFiles(ctx: Ctx, draft: Draft, files: string[] | undefined): Promise<Draft> {
  let cur = draft;
  for (const file of files ?? []) {
    cur = await ctx.client.addAttachment(cur.id, resolve(file));
  }
  return cur;
}

function draftLine(d: Draft): string {
  const lines = [
    `Draft ${d.id} created.`,
    `To: ${formatAddresses(d.to) || "(none)"}`,
    `Subject: ${d.subject || "(none)"}`,
  ];
  if (d.attachments?.length) {
    lines.push(`Attachments: ${d.attachments.map((a) => `${a.filename} (${Math.max(1, Math.round(a.size / 1024))} KB)`).join(", ")}`);
  }
  lines.push(`Send it with: flint send ${d.id}`);
  return lines.join("\n");
}

async function applyOptionalEdits(ctx: Ctx, draft: Draft, opts: ComposeOpts, includeToSubject = false): Promise<Draft> {
  const patch: DraftPatch = {};
  const to = parseAddresses(opts.to);
  const cc = parseAddresses(opts.cc);
  const bcc = parseAddresses(opts.bcc);
  const signatureId = await resolveSignatureId(ctx, opts.signature);
  if (includeToSubject && to.length) patch.to = to;
  if (cc.length) patch.cc = cc;
  if (bcc.length) patch.bcc = bcc;
  if (includeToSubject && opts.subject !== undefined) patch.subject = opts.subject;
  if (signatureId !== undefined) patch.signatureId = signatureId;
  const updated = Object.keys(patch).length ? await ctx.client.updateDraft(draft.id, patch) : draft;
  return attachFiles(ctx, updated, opts.attach);
}

async function newDraft(ctx: Ctx, opts: ComposeOpts): Promise<Draft> {
  const to = parseAddresses(opts.to);
  if (to.length === 0) throw new FlintError("invalid", "Add a recipient with --to.");
  const templateId = await resolveTemplateId(ctx, opts.template);
  const created = await ctx.client.createDraft({
    mode: "new",
    accountId: await resolveAccountId(ctx, opts.account),
    to,
    subject: opts.subject,
    html: await bodyHtml(ctx, opts),
    ...(templateId !== undefined ? { templateId } : {}),
  });
  return applyOptionalEdits(ctx, created, opts, false);
}

export async function draft(ctx: Ctx, opts: ComposeOpts): Promise<void> {
  emit(ctx, await newDraft(ctx, opts), draftLine);
}

export async function draftShow(ctx: Ctx, idRaw: string): Promise<void> {
  const d = await ctx.client.getDraft(parseId(idRaw, "draft id"));
  emit(ctx, d, (x) => {
    const lines = [
      `Draft ${x.id} (${x.mode})`,
      `From: ${x.from || "(default)"}`,
      `To: ${formatAddresses(x.to) || "(none)"}`,
    ];
    if (x.cc.length) lines.push(`Cc: ${formatAddresses(x.cc)}`);
    if (x.bcc.length) lines.push(`Bcc: ${formatAddresses(x.bcc)}`);
    lines.push(`Subject: ${x.subject || "(none)"}`);
    if (x.attachments.length) {
      lines.push(`Attachments: ${x.attachments.map((a) => `${a.filename} (${Math.max(1, Math.round(a.size / 1024))} KB, id ${a.id})`).join(", ")}`);
    }
    lines.push("", htmlToReadable(x.html));
    return lines.join("\n");
  });
}

export async function draftUpdate(
  ctx: Ctx,
  idRaw: string,
  opts: ComposeOpts & { detach?: string[] },
): Promise<void> {
  const id = parseId(idRaw, "draft id");
  const patch: DraftPatch = {};
  if (opts.to?.length) patch.to = parseAddresses(opts.to);
  if (opts.cc?.length) patch.cc = parseAddresses(opts.cc);
  if (opts.bcc?.length) patch.bcc = parseAddresses(opts.bcc);
  if (opts.subject !== undefined) patch.subject = opts.subject;
  const html = await bodyHtml(ctx, opts);
  if (html !== undefined) patch.html = html;
  const sig = await resolveSignatureId(ctx, opts.signature);
  if (sig !== undefined) patch.signatureId = sig;

  let updated = Object.keys(patch).length
    ? await ctx.client.updateDraft(id, patch)
    : await ctx.client.getDraft(id);
  for (const attId of opts.detach ?? []) {
    updated = await ctx.client.removeAttachment(id, attId);
  }
  updated = await attachFiles(ctx, updated, opts.attach);
  emit(ctx, updated, (d) => `Updated draft ${d.id}.\nTo: ${formatAddresses(d.to) || "(none)"}\nSubject: ${d.subject || "(none)"}`);
}

async function replyOrForward(ctx: Ctx, idRaw: string, mode: "reply" | "replyAll" | "forward", opts: ComposeOpts): Promise<void> {
  if (mode === "forward" && parseAddresses(opts.to).length === 0) throw new FlintError("invalid", "Add a recipient with --to.");
  const html = await bodyHtml(ctx, opts);
  const thread = await ctx.client.getThread(parseId(idRaw));
  const target = [...thread.messages].reverse().find((m) => !m.isFromMe) ?? thread.messages.at(-1);
  if (!target) throw new FlintError("not_found", "That thread has no messages.");
  const created = await ctx.client.createDraft({ mode, messageId: target.id, html });
  const d = await applyOptionalEdits(ctx, created, opts, true);
  emit(ctx, d, draftLine);
}

export const reply = (ctx: Ctx, id: string, opts: ComposeOpts & { all?: boolean }): Promise<void> =>
  replyOrForward(ctx, id, opts.all ? "replyAll" : "reply", opts);

export const forward = (ctx: Ctx, id: string, opts: ComposeOpts): Promise<void> => replyOrForward(ctx, id, "forward", opts);

export async function send(ctx: Ctx, draftId: string | undefined, opts: ComposeOpts & { at?: string }): Promise<void> {
  const sendAt = opts.at === undefined ? undefined : parseFuture(opts.at, ctx.now);
  let id: number;
  if (draftId !== undefined) {
    if (opts.to?.length || opts.body !== undefined || opts.bodyFile !== undefined || opts.attach?.length) {
      throw new FlintError("invalid", "Give a draft id, or --to/--body/--attach, not both.");
    }
    id = parseId(draftId, "draft id");
  } else {
    if (!opts.to?.length) throw new FlintError("invalid", "Give a draft id, or --to, --subject and --body.");
    id = (await newDraft(ctx, opts)).id;
  }
  const result = await ctx.client.sendDraft(id, sendAt === undefined ? undefined : { sendAt });
  emit(ctx, result, (r) => {
    if (r.status === "awaiting_approval") {
      return `Draft ${id} is waiting for your approval (scheduled id ${r.scheduledId}). Approve in Flint → Agent Activity, or after human confirmation run: flint approve ${r.scheduledId}`;
    }
    if (r.status === "failed" || r.status === "cancelled") return `Draft ${id} was not sent (${r.status}).`;
    return `Queued draft ${id}. It sends at ${formatFull(r.sendAt)}.`;
  });
}

export async function approve(ctx: Ctx, idRaw: string, opts: { yes?: boolean }): Promise<void> {
  const id = parseId(idRaw, "scheduled id");
  const queued = await ctx.client.listScheduled().catch(() => []);
  const item = queued.find((s) => s.id === id);
  if (!opts.yes) {
    if (!ctx.isTTY || ctx.json) {
      throw new FlintError(
        "invalid",
        "Approving a queued send requires human confirmation. Run in an interactive terminal or pass --yes ONLY after the human has explicitly confirmed sending this email.",
      );
    }
    const details = item
      ? [
          `Scheduled send ${item.id} (draft ${item.draftId})`,
          `To: ${formatAddresses(item.to) || "(none)"}`,
          `Subject: ${item.subject || "(none)"}`,
          ...(item.requestedBy ? [`Requested by: ${item.requestedBy}`] : []),
        ].join("\n")
      : `Scheduled send ${id}`;
    ctx.warn(details);
    const ok = await ctx.confirm("Approve and send this email? [y/N] ");
    if (!ok) throw new FlintError("invalid", "Approval cancelled.");
  }
  const updated = await ctx.client.approveSend(id, true);
  emit(ctx, updated, (s) => `Approved queued send ${s.id}. It sends at ${formatFull(s.sendAt)}.`);
}

export async function deny(ctx: Ctx, idRaw: string): Promise<void> {
  const id = parseId(idRaw, "scheduled id");
  const updated = await ctx.client.approveSend(id, false);
  emit(ctx, updated, (s) => `Denied queued send ${s.id}; the email will not be sent.`);
}
