import { formatEwsUrl, type AddAccountInput, type Provider, type ServerConfig } from "@flint/core/types";

export type ImapFormState = { email: string; name: string; password: string; server: ServerConfig | null };

export type FormErrors = Partial<Record<"email" | "name" | "password" | "server", string>>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const EMPTY_SERVER: ServerConfig = { imapHost: "", imapPort: 993, imapSecure: true, smtpHost: "", smtpPort: 587, smtpSecure: false, username: "" };
export const EMPTY_EWS_SERVER: ServerConfig = { imapHost: "", imapPort: 443, imapSecure: true, smtpHost: "", smtpPort: 443, smtpSecure: true, username: "" };

export function validateForm(f: ImapFormState, provider: Provider = "imap"): FormErrors {
  const errors: FormErrors = {};
  if (!EMAIL.test(f.email.trim())) errors.email = "请输入完整的邮箱地址。";
  if (f.name.trim() === "") errors.name = "请输入显示在邮件中的发件人姓名。";
  if (f.password === "") errors.password = provider === "ews" ? "请输入邮箱密码。" : "请输入授权码或密码。";
  const s = f.server;
  if (provider === "ews") {
    if (!s || s.imapHost.trim() === "") errors.server = "请输入 Exchange EWS 服务器地址。";
    else if (!Number.isInteger(s.imapPort) || s.imapPort <= 0 || s.imapPort >= 65536) errors.server = "端口号必须为 1 到 65535 之间的整数。";
    return errors;
  }
  if (!s || s.imapHost.trim() === "" || s.smtpHost.trim() === "") errors.server = "请输入 IMAP 和 SMTP 服务器地址。";
  else if (![s.imapPort, s.smtpPort].every((p) => Number.isInteger(p) && p > 0 && p < 65536)) errors.server = "端口号必须为 1 到 65535 之间的整数。";
  return errors;
}

export function toInput(f: ImapFormState, provider: Provider): AddAccountInput {
  const server = f.server
    ? provider === "ews"
      ? {
        ...f.server,
        smtpHost: f.server.smtpHost.trim() || f.server.imapHost.trim(),
        smtpPort: f.server.smtpPort || f.server.imapPort || 443,
        smtpSecure: f.server.imapSecure,
        username: f.server.username.trim() || f.email.trim(),
      }
      : { ...f.server, username: f.server.username.trim() || f.email.trim() }
    : undefined;
  return { email: f.email.trim(), name: f.name.trim(), password: f.password, provider, ...(server ? { server } : {}) };
}

export function describeServer(s: ServerConfig, provider: Provider = "imap"): string {
  if (provider === "ews") return `Exchange EWS ${formatEwsUrl(s)}`;
  const mode = (secure: boolean) => (secure ? "SSL" : "STARTTLS");
  return `IMAP ${s.imapHost}:${s.imapPort} ${mode(s.imapSecure)} · SMTP ${s.smtpHost}:${s.smtpPort} ${mode(s.smtpSecure)}`;
}

/** Turns a testConnection result into one message per failing server, or null when both work. */
export function connectionProblems(result: { imap: string; smtp: string }, s: ServerConfig | null, provider: Provider = "imap"): string[] {
  if (provider === "ews") {
    return result.imap !== "ok" ? [`Exchange EWS（${s ? s.imapHost : ""}）：${tidy(result.imap)}`] : [];
  }
  const out: string[] = [];
  if (result.imap !== "ok") out.push(`收件服务器（IMAP${s ? ` ${s.imapHost}` : ""}）：${tidy(result.imap)}`);
  if (result.smtp !== "ok") out.push(`发件服务器（SMTP${s ? ` ${s.smtpHost}` : ""}）：${tidy(result.smtp)}`);
  return out;
}

function tidy(msg: string): string {
  const m = msg.trim();
  return m.endsWith(".") || m.endsWith("。") ? m : `${m}.`;
}
