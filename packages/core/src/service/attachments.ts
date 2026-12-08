import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { safeFilename } from "../mail/sync/attachments";
import { FlintError } from "../types";
import { quarantine, riskyExtension } from "./attachmentSafety";
import type { ServiceContext } from "./context";

async function writeUnique(dir: string, filename: string, data: Buffer): Promise<string> {
  await mkdir(dir, { recursive: true });
  const ext = extname(filename);
  const stem = basename(filename, ext);
  for (let n = 0; n < 1000; n++) {
    const path = join(dir, n === 0 ? filename : `${stem} (${n})${ext}`);
    try {
      await writeFile(path, data, { flag: "wx" });
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new FlintError("conflict", "Too many files with that name in the downloads folder.");
}

function ownerOf(ctx: ServiceContext, attachmentId: number): { accountId: string; filename: string } {
  const att = ctx.store.getAttachment(attachmentId);
  const msg = att ? ctx.store.getMessage(att.messageRowId) : null;
  if (!att || !msg) throw new FlintError("not_found", "That attachment no longer exists.");
  return { accountId: msg.accountId, filename: att.filename };
}

/** Saves to the downloads folder under a unique name, or to `path` (a file the user picked). Agents may not choose a path. */
export async function saveAttachment(ctx: ServiceContext, attachmentId: number, path?: string): Promise<string> {
  const { accountId, filename } = ownerOf(ctx, attachmentId);
  if (path !== undefined && ctx.caller()) throw new FlintError("permission", "Agents can only save attachments to the downloads folder.");
  if (path !== undefined && !isAbsolute(path)) throw new FlintError("invalid", "Choose a full file path.");
  const data = await ctx.syncs.get(accountId).fetchAttachment(attachmentId);
  if (path === undefined) {
    const saved = await writeUnique(ctx.platform.downloadsDir, safeFilename(filename), data);
    await quarantine(saved);
    return saved;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
  await quarantine(path);
  return path;
}

/** Fetches (or reuses the cached copy) and opens it with the system's default app. */
export async function openAttachment(ctx: ServiceContext, attachmentId: number): Promise<void> {
  const { accountId, filename } = ownerOf(ctx, attachmentId);
  const risky = riskyExtension(filename);
  if (risky) {
    throw new FlintError("permission", `Flint won't open ${risky} files because they can run code. Save it and check where it came from before opening it.`);
  }
  await ctx.syncs.get(accountId).fetchAttachment(attachmentId);
  const cached = ctx.store.getAttachment(attachmentId)?.cachedPath;
  if (!cached) throw new FlintError("internal", "The attachment could not be opened.");
  await quarantine(cached);
  await ctx.platform.openPath(cached);
}

function stripCrlf(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim();
}

/** RFC 2047 UTF-8 Base64 encoding for non-ASCII mail headers (Subject, display names). */
function encodeHeaderWord(raw: string): string {
  const clean = stripCrlf(raw);
  if (!clean || /^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function formatRfcAddress(a: { name: string; address: string }): string {
  const addr = stripCrlf(a.address);
  const name = stripCrlf(a.name);
  if (!name) return addr;
  if (/^[\x20-\x7e]*$/.test(name)) {
    const escaped = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `"${escaped}" <${addr}>`;
  }
  return `${encodeHeaderWord(name)} <${addr}>`;
}

/** Downloads the raw RFC822 message (.eml) and saves it to Downloads (or `path`). */
export async function exportMessage(ctx: ServiceContext, messageId: number, path?: string): Promise<string> {
  if (path !== undefined && ctx.caller()) throw new FlintError("permission", "Agents can only export messages to the downloads folder.");
  if (path !== undefined && !isAbsolute(path)) throw new FlintError("invalid", "Choose a full file path.");
  const msg = ctx.store.getMessage(messageId);
  if (!msg) throw new FlintError("not_found", "That message no longer exists.");
  let data: Buffer;
  try {
    data = await ctx.syncs.get(msg.accountId).fetchRawMessage(messageId);
  } catch {
    // Offline fallback: synthesize a clean RFC822 file from the cached message fields.
    const fmt = (list: { name: string; address: string }[]) => list.map(formatRfcAddress).join(", ");
    const headers = [
      `From: ${fmt(msg.from)}`,
      `To: ${fmt(msg.to)}`,
      ...(msg.cc.length ? [`Cc: ${fmt(msg.cc)}`] : []),
      `Date: ${new Date(msg.date).toUTCString()}`,
      `Subject: ${encodeHeaderWord(msg.subject || "(no subject)")}`,
      `MIME-Version: 1.0`,
      msg.rawHtml ? `Content-Type: text/html; charset="utf-8"` : `Content-Type: text/plain; charset="utf-8"`,
      "",
      msg.rawHtml || msg.text || "",
    ].join("\r\n");
    data = Buffer.from(headers, "utf8");
  }
  const stem = (msg.subject || `message-${messageId}`).replace(/[\\/:*?"<>|\r\n]+/g, "_").trim().slice(0, 80) || `message-${messageId}`;
  const filename = safeFilename(`${stem}.eml`);
  if (path === undefined) {
    const saved = await writeUnique(ctx.platform.downloadsDir, filename, data);
    await quarantine(saved);
    return saved;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
  await quarantine(path);
  return path;
}
