import { existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFlintService } from "@flint/core";
import { refreshSkill } from "@flint/core/agent/skill";
import { initLog, logger } from "@flint/core/log";
import { setSystemProxyResolver } from "@flint/core/mail/proxy";
import type { FlintService } from "@flint/core/service/index";
import type { Settings } from "@flint/core/types";
import type { BrowserWindow, IpcMainEvent } from "electron";
import { app, dialog, ipcMain, nativeTheme, net, Notification, powerMonitor, session } from "electron";
import electronUpdater from "electron-updater";
import { CHANNELS } from "../preload/channels";
import { APP_ORIGIN, APP_URL, registerAppScheme, serveRenderer } from "./app-protocol";
import { serveAttachments } from "./attachment-protocol";
import { badgeCount, createBadgeUpdater } from "./badge";
import { forwardEvents, registerIpc } from "./ipc";
import { installMenu } from "./menu";
import { parseMailtoFull } from "./mailto";
import { watchNetworkChanges, type NetworkWatcher } from "./network-watcher";
import { createPlatform, resolveDataDir } from "./platform";
import { createRequestFilter, receiptsHostFromEndpoint } from "./request-filter";
import { secureSession } from "./security";
import { bootstrapService } from "./service";
import { createUpdateController, type UpdateController, type UpdateMode } from "./updater";
import { createMainWindow, focusWindow, isMac } from "./window";

app.setName("Flint");
app.setPath("userData", process.env.FLINT_DATA_DIR?.trim() || join(app.getPath("appData"), "Flint"));
registerAppScheme();

const isDev = !app.isPackaged;
let headless = process.argv.includes("--headless") || process.env.FLINT_HEADLESS === "1";
if (headless && isMac) app.dock?.hide();
// Packaged builds never honor environment overrides for the renderer URL or the mock service.
const devUrl = isDev ? process.env.ELECTRON_RENDERER_URL : undefined;
const appUrl = devUrl ?? APP_URL;
const appOrigin = devUrl ? new URL(devUrl).origin : APP_ORIGIN;

let mainWindow: BrowserWindow | null = null;
let updatesController: UpdateController | null = null;
let updatesStarted = false;

declare const __FLINT_GOOGLE_CLIENT__: { clientId: string; clientSecret: string };
/** Set at build time (electron.vite.config.ts); empty in builds made without it. */
const BUILT_IN_GOOGLE = __FLINT_GOOGLE_CLIENT__;

/** The flint CLI script: shipped in Resources/cli when packaged, apps/cli/dist in development. */
function bundledCliPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "cli", "flint.js")
    : fileURLToPath(new URL("../../../cli/dist/flint.js", import.meta.url));
}

let service: FlintService | null = null;
let networkWatcher: NetworkWatcher | null = null;
let activeDataDir: string | null = null;
let windowLoaded = false;
let rendererReady = false;
let quitting = false;
let quitReady = false;
const pendingMenu: { action: string; arg?: string }[] = [];
const pendingThreads: number[] = [];

function sendToRenderer(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

function flushPendingEvents(): void {
  for (const id of pendingThreads.splice(0)) sendToRenderer(CHANNELS.openThread, id);
  for (const m of pendingMenu.splice(0)) sendToRenderer(CHANNELS.menu, m.action, m.arg);
}

/** How long quitting waits for the window to save its drafts. */
const QUIT_FLUSH_MS = 3000;

/**
 * Asks the window to save unsaved drafts and waits for its answer (or QUIT_FLUSH_MS). Runs before the service stops,
 * because the page's own unload saves would reach a closed database.
 */
function flushDrafts(): Promise<void> {
  const win = mainWindow && !mainWindow.isDestroyed() && windowLoaded ? mainWindow : null;
  if (!win) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      ipcMain.removeListener(CHANNELS.draftsFlushed, onAnswer);
      resolve();
    };
    const onAnswer = (e: IpcMainEvent): void => {
      if (e.sender === win.webContents) done();
    };
    const timer = setTimeout(done, QUIT_FLUSH_MS);
    ipcMain.on(CHANNELS.draftsFlushed, onAnswer);
    win.webContents.send(CHANNELS.flushDrafts);
  });
}

function promoteToGui(): void {
  if (headless) {
    headless = false;
    if (activeDataDir) rmSync(join(activeDataDir, "daemon.pid"), { force: true });
    if (isMac) void app.dock?.show();
    if (updatesController && !updatesStarted) {
      updatesStarted = true;
      updatesController.start();
    }
  }
  ensureWindow();
}

function ensureWindow(): void {
  if (!mainWindow && activeDataDir) openWindow(activeDataDir);
  else focusWindow(mainWindow);
}

function sendMenu(action: string, arg?: string): void {
  if (!rendererReady) {
    pendingMenu.push({ action, arg });
    return;
  }
  sendToRenderer(CHANNELS.menu, action, arg);
}

function sendOpenThread(threadId: number): void {
  if (!rendererReady) {
    pendingThreads.push(threadId);
    return;
  }
  sendToRenderer(CHANNELS.openThread, threadId);
}

function composeTo(url: string): void {
  const parsed = parseMailtoFull(url);
  if (parsed) {
    ensureWindow();
    sendMenu("compose", JSON.stringify(parsed));
  }
}

function openWindow(dataDir: string): void {
  windowLoaded = false;
  rendererReady = false;
  mainWindow = createMainWindow({ appUrl, appOrigin, stateFile: join(dataDir, "window.json") });
  mainWindow.webContents.on("did-finish-load", () => {
    windowLoaded = true;
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    windowLoaded = false;
    rendererReady = false;
  });
}

async function main(): Promise<void> {
  const dataDir = resolveDataDir();
  activeDataDir = dataDir;
  initLog(dataDir);
  const log = logger("main");

  ipcMain.on(CHANNELS.rendererReady, (e) => {
    if (mainWindow && !mainWindow.isDestroyed() && e.sender === mainWindow.webContents) {
      rendererReady = true;
      flushPendingEvents();
    }
  });

  const platform = createPlatform(dataDir, {
    onNotificationClick: (threadId) => {
      ensureWindow();
      if (threadId !== undefined) sendOpenThread(threadId);
    },
    onNotificationAction: (action, threadId) => {
      const run = action === "archive" ? service?.archive([threadId]) : action === "trash" ? service?.trash([threadId]) : service?.markRead([threadId], true);
      run?.catch((err: unknown) => log.warn("notification action failed", { action, message: String(err) }));
    },
  });

  const filter = createRequestFilter();
  secureSession(session.defaultSession, { appOrigin, dev: isDev, filter });
  // Route IMAP/SMTP proxy resolution through Chromium's OS-native resolver so direct, HTTP, SOCKS5, PAC,
  // and live VPN toggles behave identically without platform-specific special cases.
  setSystemProxyResolver((url) => session.defaultSession.resolveProxy(url));
  if (!devUrl) serveRenderer(fileURLToPath(new URL("../renderer", import.meta.url)));

  serveAttachments(() => service, dataDir);
  registerIpc({ getWindow: () => mainWindow, getService: () => service, appOrigin });
  // Packaged release builds update themselves from GitHub Releases when app-update.yml is bundled.
  // Local --dir builds omit app-update.yml, so skip autoUpdater instead of logging ENOENT on startup.
  let updateMode: UpdateMode = "ask";
  const hasUpdateConfig = app.isPackaged && existsSync(join(process.resourcesPath, "app-update.yml"));
  const updates: UpdateController | null = hasUpdateConfig
    ? createUpdateController({
        updater: electronUpdater.autoUpdater,
        currentVersion: app.getVersion(),
        getMode: () => updateMode,
        announce: (version) => {
          if (!Notification.isSupported()) return;
          new Notification({ title: `Flint ${version} 已准备就绪`, body: "将在下次退出 Flint 时自动安装。", silent: true }).show();
        },
        restarting: (version) => {
          if (!Notification.isSupported()) return;
          new Notification({ title: `正在更新至 Flint ${version}`, body: "Flint 正在重启以安装更新，你的草稿已保存。", silent: true }).show();
        },
        // Stop the service first so the before-quit handler doesn't hold up the installer's quit and relaunch.
        beforeInstall: async () => {
          quitting = true;
          networkWatcher?.stop();
          networkWatcher = null;
          await flushDrafts();
          await service?.stop().catch((err: unknown) => logger("main").error("service stop failed", { message: String(err) }));
          quitReady = true;
        },
        ask: async (box) => {
          const opts = { type: "info" as const, ...box, defaultId: 0, cancelId: box.buttons.length - 1 };
          const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
          return (await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts))).response;
        },
      })
    : null;
  updatesController = updates;
  installMenu({ isMac, isDev, send: sendMenu, ...(updates ? { checkForUpdates: () => updates.check(true) } : {}) });

  const result = await bootstrapService({
    platform,
    forceMock: isDev && process.env.FLINT_MOCK === "1",
    create: createFlintService,
    options: {
      cliPath: bundledCliPath(),
      // Use Electron's Chromium network stack so all HTTP/OAuth/API calls automatically honor macOS system proxies and PAC rules.
      fetch: (input, init) => net.fetch(input as Parameters<typeof net.fetch>[0], init as Parameters<typeof net.fetch>[1]),
      ...(BUILT_IN_GOOGLE.clientId ? { googleClient: BUILT_IN_GOOGLE } : {}),
    },
  });
  if (!result.ok) {
    if (headless) process.stderr.write(`Flint failed to start: ${result.message}\n`);
    else dialog.showErrorBox("Flint 无法启动", `邮件引擎加载失败。\n\n${result.message}`);
    quitting = true;
    app.exit(1);
    return;
  }
  service = result.service;
  if (result.mock) log.warn("running with the mock service");
  else {
    // Keep an installed flint skill in step with this version's command.
    try {
      const changed = refreshSkill(homedir(), app.getVersion());
      if (changed) log.info("refreshed the flint agent skill", { changed });
    } catch (err) {
      log.warn("could not refresh the flint agent skill", { message: String(err) });
    }
  }

  let badgeMode: Settings["notifications"]["badge"] = (await service.getSettings()).notifications.badge;
  const badge = createBadgeUpdater({
    getUnread: async () => badgeCount(badgeMode, service!),
    setBadge: (n) => app.setBadgeCount(n),
  });
  const applySettings = (s: { receipts: { endpoint: string }; inbox: { blockTrackers: boolean }; appearance: { theme: "system" | "dark" | "light" }; updates: { mode: UpdateMode } }): void => {
    const modeChanged = updateMode !== s.updates.mode;
    updateMode = s.updates.mode;
    if (modeChanged && !headless) updates?.modeChanged();
    filter.update({ receiptsHost: receiptsHostFromEndpoint(s.receipts.endpoint), blockTrackers: s.inbox.blockTrackers });
    nativeTheme.themeSource = s.appearance.theme;
  };
  applySettings(await service.getSettings());

  service.subscribe((e) => {
    if (e.type === "settings") {
      applySettings(e.settings);
      if (e.settings.notifications.badge !== badgeMode) {
        badgeMode = e.settings.notifications.badge;
        badge.request();
      }
    }
    if (e.type === "mail_changed" || e.type === "sync") badge.request();
  });
  forwardEvents(service, () => mainWindow);
  badge.request();

  const daemonPidFile = join(dataDir, "daemon.pid");
  if (headless) {
    try { writeFileSync(daemonPidFile, `${process.pid}\n`, { mode: 0o600 }); } catch { /* ignore */ }
    log.info("started in headless daemon mode", { pid: process.pid });
  } else {
    rmSync(daemonPidFile, { force: true });
    openWindow(dataDir);
    const initialMailto = process.argv.find((a) => a.toLowerCase().startsWith("mailto:"));
    if (initialMailto) composeTo(initialMailto);
    if (updates) {
      updatesStarted = true;
      updates.start();
    }
  }
  // Connections die while the Mac sleeps or when the user toggles/switches VPN or network interfaces;
  // coalesce wake and OS route/proxy change events into a single clean reconnect on the current route.
  networkWatcher = watchNetworkChanges(() => {
    log.info("network or proxy configuration changed; reconnecting");
    service?.resume();
  });
  powerMonitor.on("resume", () => {
    networkWatcher?.trigger();
    // A Mac that slept through the hourly check looks again on wake.
    if (!headless) updates?.check(false);
  });
  app.on("activate", () => {
    promoteToGui();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const cleanDaemonPid = (): void => {
    if (headless && activeDataDir) rmSync(join(activeDataDir, "daemon.pid"), { force: true });
  };
  if (headless) {
    const shutdown = (): void => { app.quit(); };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  }
  app.on("second-instance", (_e, argv) => {
    if (argv.includes("--headless")) return;
    promoteToGui();
    const mailto = argv.find((a) => a.toLowerCase().startsWith("mailto:"));
    if (mailto) composeTo(mailto);
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    promoteToGui();
    composeTo(url);
  });
  app.on("window-all-closed", () => {
    if (!isMac && !headless) app.quit();
  });
  app.on("before-quit", (event) => {
    if (quitReady || !service) {
      cleanDaemonPid();
      return;
    }
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    networkWatcher?.stop();
    networkWatcher = null;
    const running = service;
    flushDrafts()
      .then(() => running.stop())
      .catch((err: unknown) => logger("main").error("service stop failed", { message: String(err) }))
      .finally(() => {
        cleanDaemonPid();
        quitReady = true;
        app.quit();
      });
  });
  void app.whenReady().then(main).catch((err: unknown) => {
    cleanDaemonPid();
    if (!headless) dialog.showErrorBox("Flint 无法启动", err instanceof Error ? err.message : String(err));
    else process.stderr.write(`Flint failed to start: ${err instanceof Error ? err.message : String(err)}\n`);
    app.exit(1);
  });
}
