import type { FlintApi } from "../api";
import { FlintError, type Settings } from "../types";
import type { ServiceContext } from "./context";
import { SECRET_MASK } from "./googleSecret";

export type SettingsApi = Pick<FlintApi, "getSettings" | "updateSettings" | "getCliSettings" | "updateCliSettings">;

function stripSecrets(s: Settings): Omit<Settings, "google"> {
  const { google: _omit, ...safe } = s;
  return safe;
}

export function settingsApi(ctx: ServiceContext): SettingsApi {
  async function applyUpdate(patch: Parameters<FlintApi["updateSettings"]>[0]): Promise<Settings> {
    const before = ctx.getSettings();
    const settings = ctx.updateSettings(patch);
    // A corrected Google client lets accounts that stopped on a sign-in error try again.
    const secretPatch = patch.google?.clientSecret;
    if (before.google.clientId !== settings.google.clientId || (secretPatch !== undefined && secretPatch !== SECRET_MASK)) {
      await ctx.syncs.restartAuthErrors();
    }
    if (before.receipts.enabled !== settings.receipts.enabled || before.receipts.endpoint !== settings.receipts.endpoint) {
      ctx.scheduler.poke();
    }
    if (before.sync.pollIntervalMinutes !== settings.sync.pollIntervalMinutes) {
      ctx.syncs.refreshSchedules();
    }
    if (before.inbox.groupBySubject !== settings.inbox.groupBySubject) {
      const touched = ctx.store.rethreadAll(settings.inbox.groupBySubject);
      ctx.store.kvSet("threadingMode", settings.inbox.groupBySubject ? "subject" : "rfc", undefined, ctx.now());
      for (const accountId of touched.keys()) ctx.emit({ type: "mail_changed", accountId, threadIds: [] });
    }
    return settings;
  }

  return {
    async getSettings() {
      return ctx.getSettings();
    },

    updateSettings: applyUpdate,

    async getCliSettings() {
      return stripSecrets(ctx.getSettings());
    },

    async updateCliSettings(patch) {
      const raw = patch as Record<string, unknown> | null | undefined;
      if (raw && typeof raw === "object") {
        if ("google" in raw && raw.google !== undefined) {
          throw new FlintError("permission", "Google OAuth settings can only be changed in the Flint app.");
        }
        if ("agents" in raw && raw.agents !== undefined) {
          throw new FlintError("permission", "Agent permission settings can only be changed in the Flint app.");
        }
      }
      return stripSecrets(await applyUpdate(patch));
    },
  };
}
