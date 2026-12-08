import type { MenuItemConstructorOptions } from "electron";

export type MenuSend = (action: string, arg?: string) => void;

/**
 * Native menu. Items send an action string to the renderer through `send`.
 * Single-key shortcuts are shown but not registered (registerAccelerator: false)
 * so the renderer keeps them and typing in fields still works.
 */
export function buildMenuTemplate(opts: { isMac: boolean; isDev: boolean; send: MenuSend; checkForUpdates?: () => void }): MenuItemConstructorOptions[] {
  const { isMac, isDev, send, checkForUpdates } = opts;
  const item = (label: string, action: string, accelerator?: string, display = false): MenuItemConstructorOptions => ({
    label,
    ...(accelerator ? { accelerator } : {}),
    ...(display ? { registerAccelerator: false } : {}),
    // macOS ignores registerAccelerator and still fires single-key items (E, R, #) on a plain keypress the page
    // didn't consume, such as typing in the reply editor. The renderer's own shortcuts handle these keys and skip
    // text fields, so a display-only item acts only on a real menu click.
    click: (_item, _window, event) => {
      if (display && event?.triggeredByAccelerator) return;
      send(action);
    },
  });

  const appMenu: MenuItemConstructorOptions = {
    label: "Flint",
    submenu: [
      { role: "about", label: "关于 Flint" },
      ...(checkForUpdates ? [{ label: "检查更新…", click: checkForUpdates }] : []),
      { type: "separator" },
      item("设置…", "settings", "CmdOrCtrl+,"),
      { type: "separator" },
      { role: "services", label: "服务" },
      { type: "separator" },
      { role: "hide", label: "隐藏 Flint" },
      { role: "hideOthers", label: "隐藏其他" },
      { role: "unhide", label: "全部显示" },
      { type: "separator" },
      { role: "quit", label: "退出 Flint" },
    ],
  };

  const file: MenuItemConstructorOptions = {
    label: "文件",
    submenu: [
      item("写邮件", "compose", "CmdOrCtrl+N"),
      { type: "separator" },
      item("打印…", "print", "CmdOrCtrl+P"),
      { type: "separator" },
      { role: "close", label: "关闭窗口" },
    ],
  };

  const edit: MenuItemConstructorOptions = {
    label: "编辑",
    submenu: [
      // The renderer decides: text undo inside a field, otherwise undo of the last mail action.
      item("撤销", "undo", "CmdOrCtrl+Z"),
      { role: "redo", label: "重做" }, { type: "separator" },
      { role: "cut", label: "剪切" }, { role: "copy", label: "拷贝" }, { role: "paste", label: "粘贴" }, { role: "pasteAndMatchStyle", label: "粘贴并匹配样式" },
      { role: "delete", label: "删除" }, { role: "selectAll", label: "全选" },
    ],
  };

  const view: MenuItemConstructorOptions = {
    label: "视图",
    submenu: [
      item("切换侧边栏", "toggle-sidebar", "CmdOrCtrl+\\"),
      { type: "separator" },
      item("分栏布局", "layout:split"),
      item("全屏布局", "layout:full"),
      { type: "separator" },
      // Zoom steps through the saved text size scale in the renderer.
      item("实际大小", "text-size:reset", "CmdOrCtrl+0"),
      item("放大", "text-size:bigger", "CmdOrCtrl+Plus"),
      // Hidden twin so Cmd+= zooms in without Shift.
      { ...item("放大", "text-size:bigger", "CmdOrCtrl+="), visible: false },
      item("缩小", "text-size:smaller", "CmdOrCtrl+-"),
      { type: "separator" },
      { role: "togglefullscreen", label: "进入全屏幕" },
      ...(isDev
        ? ([
            { type: "separator" },
            { role: "reload", label: "重新加载", accelerator: "Shift+Alt+CmdOrCtrl+R" },
            { role: "toggleDevTools", label: "切换开发者工具" },
          ] as MenuItemConstructorOptions[])
        : []),
    ],
  };

  const message: MenuItemConstructorOptions = {
    label: "邮件",
    submenu: [
      item("回复", "reply", "CmdOrCtrl+R"),
      item("全部回复", "reply-all", "Shift+CmdOrCtrl+R"),
      item("转发", "forward", "Shift+CmdOrCtrl+F"),
      { type: "separator" },
      item("归档", "archive", "E", true),
      item("删除", "trash", "Backspace", true),
      item("标记星标", "pin", "S", true),
      item("稍后处理", "snooze", "H", true),
      item("标为未读", "mark-unread", "U", true),
    ],
  };

  const go: MenuItemConstructorOptions = {
    label: "前往",
    submenu: [
      item("收件箱", "go:inbox"),
      item("联系人", "go:contacts"),
      item("已发送", "go:sent"),
      item("草稿", "go:drafts"),
      item("星标邮件", "go:pins"),
    ],
  };

  const windowMenu: MenuItemConstructorOptions = {
    label: "窗口",
    submenu: isMac
      ? [{ role: "minimize", label: "最小化" }, { role: "zoom", label: "缩放" }, { type: "separator" }, { role: "front", label: "前置全部窗口" }]
      : [{ role: "minimize", label: "最小化" }, { role: "zoom", label: "缩放" }, { role: "close", label: "关闭" }],
  };

  const help: MenuItemConstructorOptions = {
    role: "help",
    label: "帮助",
    submenu: [item("键盘快捷键", "shortcuts")],
  };

  return [...(isMac ? [appMenu] : []), file, edit, view, message, go, windowMenu, help];
}
