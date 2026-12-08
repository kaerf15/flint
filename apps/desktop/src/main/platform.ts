import { join } from "node:path";
import { CODE_CLIPBOARD_CLEAR_MS } from "@flint/core/codes/contract";
import { logger } from "@flint/core/log";
import type { Platform } from "@flint/core/platform";
import { app, clipboard, dialog, Notification, safeStorage, shell } from "electron";
import { createClipboardCopier } from "./clipboard-copy";
import { isSafeExternalUrl } from "./ipc-core";
import { createNotifier, type NotifierHooks } from "./notify-actions";
import { createSecretStore } from "./secret-store";

const log = logger("platform");

export type PlatformHooks = {
  /** Called when the user clicks a notification. */
  onNotificationClick: (threadId: number | undefined) => void;
  /** Called when the user presses Archive, Move to Trash or Mark as read on a notification (macOS). */
  onNotificationAction: NotifierHooks["onAction"];
};

export function resolveDataDir(): string {
  return process.env.FLINT_DATA_DIR?.trim() || app.getPath("userData");
}

function warnKeychainUnavailable(): void {
  void dialog.showMessageBox({
    type: "error",
    title: "Flint",
    message: "Flint 无法保存你的密码",
    detail: "系统钥匙串不可用，因此 Flint 仅在本次会话中将账户密码保存在内存中，下次启动时需要重新登录。请解锁或设置钥匙串后重启 Flint。",
    buttons: ["好"],
  });
}

export function createPlatform(dataDir: string, hooks: PlatformHooks): Platform {
  const copyText = createClipboardCopier({ clipboard });
  const notify = createNotifier({
    isSupported: () => Notification.isSupported(),
    create: (options) => {
      const n = new Notification(options);
      n.on("failed", (_event, error) => log.warn("OS notification failed", { reason: error }));
      return n;
    },
    isMac: process.platform === "darwin",
    hooks: { onClick: hooks.onNotificationClick, onAction: hooks.onNotificationAction, onCopy: (text) => copyText(text, CODE_CLIPBOARD_CLEAR_MS) },
    warn: (message) => log.warn(message),
  });
  return {
    dataDir,
    downloadsDir: app.getPath("downloads"),
    secrets: createSecretStore(join(dataDir, "secrets.bin"), safeStorage, {
      allowPlain: !app.isPackaged,
      memoryOnly: app.isPackaged,
      onMemoryOnly: warnKeychainUnavailable,
    }),
    appVersion: app.getVersion(),
    async openExternal(url) {
      if (!isSafeExternalUrl(url)) throw new Error("仅支持打开 http、https 和 mailto 链接。");
      await shell.openExternal(url);
    },
    async openPath(path) {
      const error = await shell.openPath(path);
      if (error) throw new Error(error);
    },
    notify,
    copyText,
  };
}
