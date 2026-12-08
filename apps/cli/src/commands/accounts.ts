import { FlintError, formatEwsUrl, type Account, type AddAccountInput, type Provider, type ServerConfig } from "@flint/core/types";
import { emit, resolveAccountId, type Ctx } from "../ctx";
import { accounts as listAccountsCmd } from "./misc";

export type PasswordOpts = {
  password?: string;
  passwordFile?: string;
  passwordEnv?: string;
};

export type ServerOpts = {
  ewsUrl?: string;
  imapHost?: string;
  imapPort?: string;
  imapSecure?: boolean;
  smtpHost?: string;
  smtpPort?: string;
  smtpSecure?: boolean;
  username?: string;
};

export type AccountAddOpts = PasswordOpts & ServerOpts & {
  email: string;
  name?: string;
  provider?: string;
};

export type AccountUpdateOpts = PasswordOpts & ServerOpts & {
  name?: string;
  color?: string;
  enable?: boolean;
  disable?: boolean;
  unified?: boolean;
  sortOrder?: string;
  aliases?: string[];
  clearAliases?: boolean;
};

function parsePort(raw: string, flag: string): number {
  if (!/^\d+$/.test(raw)) throw new FlintError("invalid", `${flag} must be a port number from 1 to 65535.`);
  const n = Number(raw);
  if (n < 1 || n > 65535) throw new FlintError("invalid", `${flag} must be a port number from 1 to 65535.`);
  return n;
}

function parseIntOpt(raw: string, flag: string): number {
  if (!/^-?\d+$/.test(raw)) throw new FlintError("invalid", `${flag} must be an integer.`);
  return Number(raw);
}

function parseProvider(raw: string | undefined): Provider | undefined {
  if (raw === undefined) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === "gmail" || v === "imap" || v === "ews") return v;
  throw new FlintError("invalid", `Unknown provider "${raw}". Use gmail, imap or ews.`);
}

async function resolvePassword(ctx: Ctx, opts: PasswordOpts, required: boolean): Promise<string | undefined> {
  const sources = [opts.password !== undefined, opts.passwordFile !== undefined, opts.passwordEnv !== undefined].filter(Boolean).length;
  if (sources > 1) throw new FlintError("invalid", "Use only one of --password, --password-file or --password-env.");
  if (opts.password !== undefined) {
    if (!opts.password) throw new FlintError("invalid", "Password cannot be empty.");
    return opts.password;
  }
  if (opts.passwordFile !== undefined) {
    const raw = await ctx.readFile(opts.passwordFile);
    const value = raw.replace(/\r?\n$/, "");
    if (!value) throw new FlintError("invalid", `Password file "${opts.passwordFile}" is empty.`);
    return value;
  }
  if (opts.passwordEnv !== undefined) {
    const value = ctx.env[opts.passwordEnv];
    if (!value) throw new FlintError("invalid", `Environment variable ${opts.passwordEnv} is not set or empty.`);
    return value;
  }
  if (required) throw new FlintError("invalid", "Provide --password, --password-file or --password-env.");
  return undefined;
}

function hasAnyServerOpt(opts: ServerOpts): boolean {
  return opts.ewsUrl !== undefined
    || opts.imapHost !== undefined || opts.imapPort !== undefined || opts.imapSecure !== undefined
    || opts.smtpHost !== undefined || opts.smtpPort !== undefined || opts.smtpSecure !== undefined
    || opts.username !== undefined;
}

function buildServer(email: string, provider: Provider | undefined, opts: ServerOpts): ServerConfig | undefined {
  const any = hasAnyServerOpt(opts);
  const gmailDomain = /@(gmail|googlemail)\.com$/i.test(email.trim());
  if (!any) {
    if (provider === "gmail" && !gmailDomain) {
      return {
        imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true,
        smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecure: true,
        username: email.trim(),
      };
    }
    return undefined;
  }
  if (provider === "ews" || opts.ewsUrl !== undefined) {
    const ewsHost = opts.ewsUrl?.trim() || opts.imapHost?.trim() || opts.smtpHost?.trim();
    if (!ewsHost) {
      throw new FlintError("invalid", "Specify --ews-url (or --imap-host) with the Exchange server host or EWS URL, or omit server flags to auto-discover.");
    }
    const imapSecure = opts.imapSecure ?? !/^http:\/\//i.test(ewsHost);
    const imapPort = opts.imapPort !== undefined ? parsePort(opts.imapPort, "--imap-port") : (imapSecure ? 443 : 80);
    const smtpHost = opts.smtpHost?.trim() || ewsHost;
    const smtpPort = opts.smtpPort !== undefined ? parsePort(opts.smtpPort, "--smtp-port") : imapPort;
    const smtpSecure = opts.smtpSecure ?? imapSecure;
    const username = opts.username?.trim() || email.trim();
    return { imapHost: ewsHost, imapPort, imapSecure, smtpHost, smtpPort, smtpSecure, username };
  }
  const defaultImapHost = provider === "gmail" ? "imap.gmail.com" : undefined;
  const defaultSmtpHost = provider === "gmail" ? "smtp.gmail.com" : undefined;
  const imapHost = opts.imapHost?.trim() || defaultImapHost;
  const smtpHost = opts.smtpHost?.trim() || defaultSmtpHost;
  if (!imapHost || !smtpHost) {
    throw new FlintError("invalid", "Specify both --imap-host and --smtp-host when configuring custom servers.");
  }
  const imapSecure = opts.imapSecure ?? true;
  const imapPort = opts.imapPort !== undefined ? parsePort(opts.imapPort, "--imap-port") : (imapSecure ? 993 : 143);
  const smtpPort = opts.smtpPort !== undefined ? parsePort(opts.smtpPort, "--smtp-port") : (opts.smtpSecure === false ? 587 : 465);
  const smtpSecure = opts.smtpSecure ?? (smtpPort === 465);
  const username = opts.username?.trim() || email.trim();
  return { imapHost, imapPort, imapSecure, smtpHost, smtpPort, smtpSecure, username };
}

function formatAccount(a: Account): string {
  const serverLines = a.provider === "ews"
    ? [`EWS:      ${formatEwsUrl(a)}`]
    : [
      `IMAP:     ${a.imapHost}:${a.imapPort} ${a.imapSecure ? "SSL" : "STARTTLS"}`,
      `SMTP:     ${a.smtpHost}:${a.smtpPort} ${a.smtpSecure ? "SSL" : "STARTTLS"}`,
    ];
  const lines = [
    `ID:       ${a.id}`,
    `Email:    ${a.email}`,
    `Name:     ${a.name || "(none)"}`,
    `Provider: ${a.provider} (${a.authKind})`,
    `Enabled:  ${a.enabled ? "yes" : "no"}`,
    `Unified:  ${a.showInUnified ? "yes" : "no"}`,
    `Color:    ${a.color ?? "(none)"}`,
    `Order:    ${a.sortOrder}`,
    `Aliases:  ${a.aliases.length > 0 ? a.aliases.join(", ") : "(none)"}`,
    ...serverLines,
    `Username: ${a.username}`,
  ];
  return lines.join("\n");
}

export async function accountList(ctx: Ctx): Promise<void> {
  await listAccountsCmd(ctx);
}

export async function accountShow(ctx: Ctx, target: string): Promise<void> {
  const list = await ctx.client.listAccounts();
  const hit = list.find((a) => a.email.toLowerCase() === target.toLowerCase() || a.id === target);
  if (!hit) throw new FlintError("not_found", `No account for ${target}. Run "flint accounts" to see them.`);
  emit(ctx, hit, formatAccount);
}

export async function accountAutoconfig(ctx: Ctx, email: string): Promise<void> {
  const result = await ctx.client.autoconfig(email);
  emit(ctx, result, (r) => {
    if (!r) return `No mail server settings found for ${email}.`;
    const lines = r.provider === "ews"
      ? [
        `Provider: ews`,
        `EWS:      ${formatEwsUrl(r)}`,
        `Username: ${r.username}`,
      ]
      : [
        `IMAP:     ${r.imapHost}:${r.imapPort} ${r.imapSecure ? "SSL" : "STARTTLS"}`,
        `SMTP:     ${r.smtpHost}:${r.smtpPort} ${r.smtpSecure ? "SSL" : "STARTTLS"}`,
        `Username: ${r.username}`,
      ];
    if (r.hint) lines.push(`Hint:     ${r.hint}`);
    return lines.join("\n");
  });
}

async function buildAddInput(ctx: Ctx, opts: AccountAddOpts): Promise<AddAccountInput> {
  const email = opts.email.trim();
  if (!email) throw new FlintError("invalid", "Give an email address with --email.");
  const provider = parseProvider(opts.provider) ?? (opts.ewsUrl !== undefined ? "ews" : undefined);
  const password = await resolvePassword(ctx, opts, true);
  const server = buildServer(email, provider, opts);
  return {
    email,
    name: opts.name?.trim() ?? "",
    password: password!,
    ...(provider ? { provider } : {}),
    ...(server ? { server } : {}),
  };
}

export async function accountTest(ctx: Ctx, opts: AccountAddOpts): Promise<void> {
  const input = await buildAddInput(ctx, opts);
  const res = await ctx.client.testConnection(input);
  const ok = res.imap === "ok" && res.smtp === "ok";
  emit(ctx, { ok, ...res }, (r) =>
    (r.provider ?? input.provider) === "ews" ? `EWS: ${r.imap}` : `IMAP: ${r.imap}\nSMTP: ${r.smtp}`);
}

export async function accountAdd(ctx: Ctx, opts: AccountAddOpts): Promise<void> {
  const input = await buildAddInput(ctx, opts);
  const account = await ctx.client.addAccount(input);
  emit(ctx, account, (a) => `Added account ${a.email} (id ${a.id}).`);
}

export async function accountUpdate(ctx: Ctx, target: string, opts: AccountUpdateOpts): Promise<void> {
  if (opts.enable && opts.disable) throw new FlintError("invalid", "Use either --enable or --disable, not both.");
  if (opts.clearAliases && opts.aliases && opts.aliases.length > 0) {
    throw new FlintError("invalid", "Use either --aliases or --clear-aliases, not both.");
  }
  const id = await resolveAccountId(ctx, target);
  const patch: Parameters<Ctx["client"]["updateAccount"]>[1] = {};
  if (opts.name !== undefined) patch.name = opts.name;
  if (opts.color !== undefined) patch.color = opts.color === "" || opts.color.toLowerCase() === "none" ? null : opts.color;
  if (opts.enable) patch.enabled = true;
  if (opts.disable) patch.enabled = false;
  if (opts.unified !== undefined) patch.showInUnified = opts.unified;
  if (opts.sortOrder !== undefined) patch.sortOrder = parseIntOpt(opts.sortOrder, "--sort-order");
  if (opts.clearAliases) patch.aliases = [];
  else if (opts.aliases && opts.aliases.length > 0) patch.aliases = opts.aliases;
  if (opts.ewsUrl !== undefined) {
    const ews = opts.ewsUrl.trim();
    patch.imapHost = ews;
    patch.smtpHost = ews;
    if (opts.imapSecure === undefined && /^https?:\/\//i.test(ews)) {
      const secure = !/^http:\/\//i.test(ews);
      patch.imapSecure = secure;
      patch.smtpSecure = secure;
    }
  }
  if (opts.imapHost !== undefined) patch.imapHost = opts.imapHost;
  if (opts.imapPort !== undefined) patch.imapPort = parsePort(opts.imapPort, "--imap-port");
  if (opts.imapSecure !== undefined) patch.imapSecure = opts.imapSecure;
  if (opts.smtpHost !== undefined) patch.smtpHost = opts.smtpHost;
  if (opts.smtpPort !== undefined) patch.smtpPort = parsePort(opts.smtpPort, "--smtp-port");
  if (opts.smtpSecure !== undefined) patch.smtpSecure = opts.smtpSecure;
  if (opts.username !== undefined) patch.username = opts.username;
  const password = await resolvePassword(ctx, opts, false);
  if (password !== undefined) patch.password = password;

  if (Object.keys(patch).length === 0) {
    throw new FlintError("invalid", 'Give at least one option to update (run "flint account update --help").');
  }
  const updated = await ctx.client.updateAccount(id!, patch);
  emit(ctx, updated, (a) => `Updated account ${a.email} (id ${a.id}).`);
}

export async function accountRemove(ctx: Ctx, target: string, opts: { yes?: boolean }): Promise<void> {
  if (!opts.yes) {
    throw new FlintError("invalid", "Pass --yes to confirm removing this account and all of its local mail.");
  }
  const list = await ctx.client.listAccounts();
  const hit = list.find((a) => a.email.toLowerCase() === target.toLowerCase() || a.id === target);
  if (!hit) throw new FlintError("not_found", `No account for ${target}. Run "flint accounts" to see them.`);
  await ctx.client.removeAccount(hit.id);
  emit(ctx, { removed: true, id: hit.id, email: hit.email }, (r) => `Removed account ${r.email} (id ${r.id}).`);
}

export async function accountSync(ctx: Ctx, target: string | undefined): Promise<void> {
  const id = await resolveAccountId(ctx, target);
  await ctx.client.syncNow(id);
  emit(ctx, { started: true, accountId: id ?? null }, () => target ? `Started sync for ${target}.` : "Started sync for all accounts.");
}
