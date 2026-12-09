import { rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { FlintApi } from "../api";
import { logger } from "../log";
import { autoconfig as detectServers, domainOf } from "../mail/autoconfig";
import { resolveAuth, secretKey } from "../mail/connect";
import { discoverEwsHostBySrv } from "../mail/ews";
import { safeFilename } from "../mail/sync/attachments";
import { FlintError, type Account, type AutoconfigResult, type Provider, type ServerConfig } from "../types";
import { checkConnection } from "./connectionCheck";
import type { ServiceContext } from "./context";
import { avatarStoreFor } from "./avatars";

const log = logger("service.accounts");

export type AccountsApi = Pick<FlintApi,
  "listAccounts" | "autoconfig" | "testConnection" | "addAccount" | "updateAccount" | "removeAccount" | "getQuota">;

const serverSchema = z.object({
  imapHost: z.string().trim().min(1), imapPort: z.number().int().min(1).max(65535), imapSecure: z.boolean(),
  smtpHost: z.string().trim().min(1), smtpPort: z.number().int().min(1).max(65535), smtpSecure: z.boolean(),
  username: z.string().trim().min(1),
});
const emailSchema = z.string().trim().toLowerCase().email("Enter a full email address.");
const addInput = z.object({
  email: emailSchema,
  name: z.string().trim().max(200),
  password: z.string().min(1, "Enter the password."),
  provider: z.enum(["gmail", "imap", "ews"]).optional(),
  server: serverSchema.optional(),
});
const patchSchema = z.object({
  name: z.string().trim().max(200),
  color: z.string().max(40).nullable(),
  sortOrder: z.number().int(),
  enabled: z.boolean(),
  showInUnified: z.boolean(),
  aliases: z.array(emailSchema).max(50),
  password: z.string().min(1, "Enter the password."),
  ...serverSchema.shape,
}).partial().strict();

const SERVER_FIELDS = ["imapHost", "imapPort", "imapSecure", "smtpHost", "smtpPort", "smtpSecure", "username"] as const;

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new FlintError("invalid", result.error.issues[0]?.message ?? "That input is not valid.");
  return result.data;
}

const serverOf = (s: ServerConfig): ServerConfig => ({
  imapHost: s.imapHost, imapPort: s.imapPort, imapSecure: s.imapSecure,
  smtpHost: s.smtpHost, smtpPort: s.smtpPort, smtpSecure: s.smtpSecure, username: s.username,
});

type Resolved = { server: ServerConfig; provider: Provider };

async function resolveServer(input: z.infer<typeof addInput>, fetchImpl?: ServiceContext["fetch"]): Promise<Resolved> {
  if (input.server) return { server: input.server, provider: input.provider ?? "imap" };
  if (input.provider === "ews") {
    const domain = domainOf(input.email);
    const srv = await discoverEwsHostBySrv(domain);
    const host = srv?.host ?? `mail.${domain}`;
    const port = srv?.port ?? 443;
    return {
      server: { imapHost: host, imapPort: port, imapSecure: true, smtpHost: host, smtpPort: port, smtpSecure: true, username: input.email },
      provider: "ews",
    };
  }
  const found = await detectServers(input.email, fetchImpl ? { fetch: (url, init) => fetchImpl(url, init) } : {});
  return { server: serverOf(found), provider: input.provider ?? found.provider };
}

export function accountsApi(ctx: ServiceContext): AccountsApi {
  const { store, platform } = ctx;
  const changed = (accountId: string) => ctx.emit({ type: "mail_changed", accountId, threadIds: [] });

  async function saveCredentials(accountId: string, secret: object): Promise<void> {
    await platform.secrets.set(secretKey(accountId), JSON.stringify(secret));
  }

  /** Logs in to the new servers with the saved credentials; throws unless both answer. Returns the patch to save. */
  async function checkNewServer(before: Account, patch: z.infer<typeof patchSchema>): Promise<z.infer<typeof patchSchema>> {
    const server = serverOf({ ...before, ...patch });
    const auth = await resolveAuth({ ...before, username: server.username }, {
      secrets: platform.secrets,
      google: () => ctx.googleClient() ?? { clientId: "", clientSecret: "" },
      fetch: (url, init) => ctx.fetch(url, init),
      now: ctx.now,
    });
    const result = await checkConnection(server, auth, before.provider);
    if (result.imap !== "ok") throw new FlintError("auth", result.imap);
    if (result.smtp !== "ok") throw new FlintError("auth", result.smtp);
    return result.smtpSecure === undefined ? patch : { ...patch, smtpSecure: result.smtpSecure };
  }

  return {
    async listAccounts() {
      return store.listAccounts();
    },

    async autoconfig(email) {
      try {
        const found = await detectServers(parse(emailSchema, email), { fetch: (url, init) => ctx.fetch(url, init) });
        const result: AutoconfigResult = { ...serverOf(found), hint: found.hint ?? null, provider: found.provider };
        return result;
      } catch (error) {
        log.info("autoconfig found nothing", { reason: (error as Error).message });
        return null;
      }
    },

    async testConnection(raw) {
      const input = parse(addInput, raw);
      const { server, provider } = await resolveServer(input, ctx.fetch);
      const password = provider === "gmail" ? input.password.replace(/\s+/g, "") : input.password;
      return checkConnection(server, { user: server.username, pass: password }, provider);
    },

    async addAccount(raw) {
      const input = parse(addInput, raw);
      const { server, provider } = await resolveServer(input, ctx.fetch);
      const password = provider === "gmail" ? input.password.replace(/\s+/g, "") : input.password;
      const result = await checkConnection(server, { user: server.username, pass: password }, provider);
      if (result.imap !== "ok") throw new FlintError("auth", result.imap);
      if (result.smtp !== "ok") throw new FlintError("auth", result.smtp);

      // Bridge: the SMTP mode that worked (STARTTLS instead of implicit SSL) is what gets saved.
      const working = result.smtpSecure === undefined ? server : { ...server, smtpSecure: result.smtpSecure };
      const existing = store.getAccountByEmail(input.email);
      let account: Account;
      if (existing) {
        // Persist credentials before updating DB so a keychain failure never leaves partial state.
        await saveCredentials(existing.id, { password });
        account = store.updateAccount(existing.id, {
          ...working,
          ...(input.name ? { name: input.name } : {}),
          provider,
          authKind: "password",
          enabled: true,
        });
      } else {
        account = store.createAccount({ email: input.email, name: input.name, provider, authKind: "password", ...working });
        try {
          await saveCredentials(account.id, { password });
        } catch (err) {
          store.deleteAccount(account.id);
          throw err;
        }
      }
      await ctx.syncs.restart(account.id);
      changed(account.id);
      return account;
    },

    async updateAccount(id, rawPatch) {
      const { password: rawPassword, ...patch } = parse(patchSchema, rawPatch);
      const before = store.requireAccount(id);
      const serverChanged = SERVER_FIELDS.some((key) => patch[key] !== undefined && patch[key] !== before[key]);
      let checked: Parameters<typeof store.updateAccount>[1] = patch;
      let normalizedPassword: string | undefined;
      if (rawPassword !== undefined) {
        normalizedPassword = before.provider === "gmail" ? rawPassword.replace(/\s+/g, "") : rawPassword;
        const server = serverOf({ ...before, ...patch });
        const result = await checkConnection(server, { user: server.username, pass: normalizedPassword }, before.provider);
        if (result.imap !== "ok") throw new FlintError("auth", result.imap);
        if (result.smtp !== "ok") throw new FlintError("auth", result.smtp);
        checked = {
          ...patch,
          authKind: "password",
          ...(result.smtpSecure === undefined ? {} : { smtpSecure: result.smtpSecure }),
        };
      } else if (serverChanged) {
        checked = await checkNewServer(before, patch);
      }
      if (normalizedPassword !== undefined) await saveCredentials(id, { password: normalizedPassword });
      const account = store.updateAccount(id, checked);
      if (normalizedPassword !== undefined || serverChanged || (patch.enabled !== undefined && patch.enabled !== before.enabled)) {
        await ctx.syncs.restart(id);
      }
      changed(id);
      return account;
    },

    async removeAccount(id) {
      store.requireAccount(id);
      await ctx.syncs.forget(id);
      await platform.secrets.delete(secretKey(id));
      store.deleteAccount(id);
      await avatarStoreFor(ctx).removeAccount(id).catch(() => undefined);
      await rm(join(platform.dataDir, "attachments", safeFilename(id, "account")), { recursive: true, force: true });
      ctx.scheduler.poke();
      changed(id);
    },

    async getQuota(accountId) {
      const accounts = accountId ? [store.requireAccount(accountId)] : store.listAccounts();
      return Promise.all(accounts.map(async (account) => {
        const local = store.folderStorage(account.id);
        if (!account.enabled) {
          return { accountId: account.id, email: account.email, provider: account.provider, server: null, serverNote: "Account is disabled.", local };
        }
        if (!ctx.syncs.isRunning(account.id)) {
          return { accountId: account.id, email: account.email, provider: account.provider, server: null, serverNote: "Account sync is not running.", local };
        }
        const remote = await ctx.syncs.get(account.id).getQuota();
        return {
          accountId: account.id,
          email: account.email,
          provider: account.provider,
          server: remote.server,
          ...(remote.serverNote ? { serverNote: remote.serverNote } : {}),
          local,
        };
      }));
    },
  };
}
