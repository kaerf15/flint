import type { ReactNode } from "react";
import {
  Activity, Archive, Bell, BellOff, Ban, CalendarClock, Clock, Eye, FileText, Folder, FolderInput, Forward, Inbox, Keyboard, LayoutPanelLeft, Mail, Monitor, Moon,
  Newspaper, PanelLeft, PenSquare, Pin, RefreshCw, Reply, ReplyAll, Search, Send, Settings as SettingsIcon, ShieldAlert, Sun, Trash2, Undo2, UserRound, Users,
} from "lucide-react";
import type { Account, Category, DeepPartial, Folder as FolderRow, Settings, SidebarData, Template } from "@flint/core";
import { flint } from "../../lib/api";
import { formatPresetTime, resolvePresets } from "../../lib/time";
import type { AppCommands } from "../../shell/useAppCommands";
import type { ThreadAction } from "../../state/actions";
import { navStore, type NavTarget } from "../../state/nav";
import { moreFolders } from "../../state/sidebarModel";
import { CATEGORY_TITLES } from "../../state/viewMeta";
import { sendComposerCommand } from "./composerBridge";
import type { Range } from "./fuzzy";

export type Kind = "action" | "go" | "folder" | "settings" | "toggle" | "option" | "mail" | "contact" | "search";
export type PageId = "snooze" | "move" | "category" | "template" | "from" | "theme" | "layout";

export type Entry = {
  id: string;
  label: string;
  group: string;
  kind: Kind;
  keywords?: string;
  icon?: ReactNode;
  shortcut?: string;
  /** Right-aligned text in Geist Mono: a resolved time, a current value. */
  hint?: string;
  /** Quieter text after the label: a sender, an address. */
  detail?: string;
  /** Only found by typing; left out of the empty-query list. */
  quiet?: boolean;
  checked?: boolean;
  bold?: boolean;
  /** Opens a nested page instead of running. */
  page?: PageId;
  run?: () => void;
};
export type Row = Entry & { ranges: Range[] };

export type PaletteEnv = {
  cmds: AppCommands;
  accounts: Account[];
  sidebar: SidebarData | undefined;
  settings: Settings;
  update: (patch: DeepPartial<Settings>, message: string) => void;
  /** How many conversations thread actions apply to (0 when there is no target). */
  count: number;
  inTrash?: boolean;
  category: Category | null;
  moveFolders: FolderRow[];
  run: (action: ThreadAction) => void;
  composer: { id: string } | null;
  templates: Template[];
  fromOptions: { address: string; alias: boolean }[];
  now: number;
};

const I = { size: 15, strokeWidth: 1.5 } as const;
const CATEGORIES: Category[] = ["people", "notifications", "newsletters"];
const CATEGORY_ICON: Record<Category, ReactNode> = { people: <Users {...I} />, notifications: <Bell {...I} />, newsletters: <Newspaper {...I} /> };

export const PAGE_TITLES: Record<PageId, string> = {
  snooze: "稍后处理至", move: "移动到文件夹", category: "移动到分类", template: "插入模板", from: "发件人", theme: "外观主题", layout: "布局",
};

const VIEWS: { id: string; label: string; target: NavTarget; icon: ReactNode; shortcut?: string; keywords?: string }[] = [
  { id: "Inbox", label: "收件箱", target: { view: "inbox" }, icon: <Inbox {...I} />, shortcut: "g i", keywords: "inbox all mail unified 所有邮件 统一收件箱" },
  { id: "Contacts", label: "联系人", target: { view: "contacts" }, icon: <Users {...I} />, shortcut: "g c", keywords: "contacts people address book 通讯录 联系人" },
  { id: "Agent activity", label: "智能体活动", target: { view: "agent_activity" }, icon: <Activity {...I} />, keywords: "agent activity ai log 智能体活动 待审批 日志" },
  { id: "Pins", label: "星标邮件", target: { view: "pinned" }, icon: <Pin {...I} />, shortcut: "g p", keywords: "pins pinned starred 置顶 星标" },
  { id: "Drafts", label: "草稿", target: { view: "drafts" }, icon: <FileText {...I} />, shortcut: "g d", keywords: "drafts 草稿箱" },
  { id: "Sent", label: "已发送", target: { view: "sent" }, icon: <Send {...I} />, shortcut: "g s", keywords: "sent" },
  { id: "Scheduled", label: "定时发送", target: { view: "scheduled" }, icon: <CalendarClock {...I} />, keywords: "scheduled send later 稍后发送" },
  { id: "Snoozed", label: "稍后处理", target: { view: "snoozed" }, icon: <Clock {...I} />, keywords: "snoozed 延后" },
  { id: "Trash", label: "已删除", target: { view: "trash" }, icon: <Trash2 {...I} />, keywords: "trash deleted bin 废纸篓 回收站 已删除" },
  { id: "Spam", label: "垃圾箱", target: { view: "spam" }, icon: <ShieldAlert {...I} />, keywords: "spam junk 垃圾箱 垃圾邮件" },
  { id: "Archive", label: "归档", target: { view: "archive" }, icon: <Archive {...I} />, keywords: "archive done 完成" },
  { id: "Blocked", label: "已屏蔽", target: { view: "blocked" }, icon: <Ban {...I} />, keywords: "blocked 黑名单" },
  { id: "Read receipts", label: "已读回执", target: { view: "receipts" }, icon: <Eye {...I} />, keywords: "read receipts opened tracking 追踪" },
];

const SETTINGS_SECTIONS: { id: string; label: string; keywords?: string }[] = [
  { id: "general", label: "通用", keywords: "general appearance theme notifications shortcuts sync 通用 外观 主题 通知 快捷键 自动收信" },
  { id: "accounts", label: "账户", keywords: "accounts email add imap smtp 账户 账号 邮箱 添加" },
  { id: "signatures", label: "签名", keywords: "signatures 签名" },
  { id: "templates", label: "模板", keywords: "templates snippets canned reply 模板 片段 快捷回复" },
  { id: "rules", label: "规则", keywords: "rules filters blocked 规则 过滤器 已屏蔽" },
  { id: "agents", label: "智能体", keywords: "agents cli skill claude codex 智能体 命令行" },
];
export const SETTINGS_SECTION_IDS = SETTINGS_SECTIONS.map((s) => s.id);

function actionEntries(env: PaletteEnv): Entry[] {
  const { cmds, count, inTrash } = env;
  const a = (id: string, label: string, icon: ReactNode, run: () => void, shortcut?: string, keywords?: string, extra: Partial<Entry> = {}): Entry => ({ id, label, icon, run, shortcut, keywords, group: "操作", kind: "action", ...extra });
  const single = count === 1;
  const out: Entry[] = [
    a("archive", "归档", <Archive {...I} />, cmds.archive, "e", "archive done 完成"),
    inTrash
      ? a("deleteForever", "彻底删除", <Trash2 {...I} />, cmds.trash, "#", "delete forever permanent erase 彻底删除 永久删除")
      : a("trash", "移至已删除", <Trash2 {...I} />, cmds.trash, "#", "trash delete remove 删除 废纸篓 已删除"),
    a("pin", "星标或取消星标", <Pin {...I} />, cmds.togglePin, "s", "pin unpin star 置顶 星标"),
    a("snooze", "稍后处理", <Clock {...I} />, () => undefined, "h", "snooze later remind defer 延后 提醒", { page: "snooze" }),
    a("move", "移动到文件夹", <FolderInput {...I} />, () => undefined, "v", "move folder label file 标签 移动", { page: "move" }),
    a("category", "移动到分类", <Mail {...I} />, () => undefined, undefined, "category people notifications newsletters recategorize file 联系人 通知 订阅邮件 分类", { page: "category" }),
    a("read", "标为已读或未读", <Mail {...I} />, cmds.toggleRead, "u", "read unread mark 已读 未读"),
  ];
  if (single) {
    out.push(
      a("reply", "回复", <Reply {...I} />, () => cmds.reply("reply"), "r", "reply"),
      a("replyAll", "全部回复", <ReplyAll {...I} />, () => cmds.reply("replyAll"), "a", "reply all"),
      a("forward", "转发", <Forward {...I} />, () => cmds.reply("forward"), "f", "forward"),
    );
  }
  out.push(
    a("mute", "静音对话", <BellOff {...I} />, cmds.toggleMute, "m", "mute silence 免打扰"),
    a("spam", "标为垃圾邮件", <ShieldAlert {...I} />, cmds.spam, "!", "spam junk 垃圾"),
  );
  for (const p of resolvePresets(env.now)) {
    out.push(a(`snooze:${p.id}`, `稍后处理至 ${p.label}`, <Clock {...I} />, () => env.run({ type: "snooze", until: p.at }), undefined, "snooze later remind 延后 提醒", { quiet: true, hint: formatPresetTime(p.at, env.now) }));
  }
  for (const c of CATEGORIES.filter((x) => x !== env.category)) {
    out.push(a(`category:${c}`, `移动到${CATEGORY_TITLES[c]}`, CATEGORY_ICON[c], () => env.run({ type: "category", category: c }), undefined, `category recategorize file ${c} 分类 移动`, { quiet: true }));
  }
  return out;
}

function appEntries(env: PaletteEnv): Entry[] {
  const { cmds } = env;
  const n = () => navStore.getState();
  const app = (id: string, label: string, icon: ReactNode, run: () => void, shortcut?: string, keywords?: string): Entry => ({ id, label, icon, run, shortcut, keywords, group: "应用", kind: "action" });
  const out = [
    app("compose", "写邮件", <PenSquare {...I} />, cmds.compose, "c", "compose new message write email 新建邮件"),
    app("search", "搜索邮件", <Search {...I} />, () => n().openSearch(), "/", "search mail find 查找"),
    app("sync", "立即同步", <RefreshCw {...I} />, () => void flint.syncNow(), undefined, "sync now refresh fetch 刷新 获取"),
    app("undo", "撤销上一步操作", <Undo2 {...I} />, cmds.undo, "mod+z", "undo 撤销"),
    app("sidebar", "显示或隐藏侧边栏", <PanelLeft {...I} />, cmds.toggleSidebar, "mod+\\", "sidebar 边栏"),
    app("settings", "设置", <SettingsIcon {...I} />, () => n().openSettings(), "mod+,", "settings preferences options 偏好 选项"),
    app("shortcuts", "快捷键", <Keyboard {...I} />, () => n().showOverlay("shortcuts"), "?", "shortcuts keyboard keys help 帮助"),
  ];
  return out;
}

function composeEntries(env: PaletteEnv): Entry[] {
  const c = env.composer;
  if (!c) return [];
  const out: Entry[] = [{ id: "template", label: "插入模板", group: "撰写", kind: "action", icon: <FileText {...I} />, page: "template", keywords: "insert template snippet canned reply 片段 快捷回复" }];
  if (env.fromOptions.length > 1) out.push({ id: "from", label: "切换发件人", group: "撰写", kind: "action", icon: <UserRound {...I} />, page: "from", keywords: "send from account alias sender address 账号 别名 发件人" });
  return out;
}

const THEME_LABEL = { system: "跟随系统", light: "浅色", dark: "深色" } as const;
const LAYOUT_LABEL = { split: "分栏视图", full: "全屏视图" } as const;

function preferenceEntries(env: PaletteEnv): Entry[] {
  const { settings: s, update } = env;
  const toggle = (id: string, onLabel: string, offLabel: string, on: boolean, patch: DeepPartial<Settings>, message: string, keywords: string, icon: ReactNode): Entry => ({
    id, label: on ? offLabel : onLabel, group: "偏好设置", kind: "toggle", icon, keywords, run: () => update(patch, message),
  });
  const showAvatars = s.appearance.avatars !== "off";
  const groupBySubject = s.inbox.groupBySubject ?? true;
  return [
    { id: "theme", label: "外观主题", group: "偏好设置", kind: "action", icon: <Moon {...I} />, page: "theme", hint: THEME_LABEL[s.appearance.theme], keywords: "theme dark light system appearance mode 主题 深色 浅色 外观" },
    { id: "layout", label: "布局", group: "偏好设置", kind: "action", icon: <LayoutPanelLeft {...I} />, page: "layout", hint: LAYOUT_LABEL[s.appearance.layout], keywords: "layout split full screen panes single 分栏 全屏" },
    toggle("toggle:focused", "开启自动分类通知邮件", "关闭自动分类通知邮件", s.inbox.focused, { inbox: { focused: !s.inbox.focused } }, `已${s.inbox.focused ? "关闭" : "开启"}自动分类通知邮件`, "focused inbox smart people bundles 重点邮件 智能 分类", <Inbox {...I} />),
    toggle("toggle:groupBySubject", "开启邮件按主题聚合", "关闭邮件按主题聚合", groupBySubject, { inbox: { groupBySubject: !groupBySubject } }, `已${groupBySubject ? "关闭" : "开启"}邮件按主题聚合`, "group subject thread conversation 聚合 主题 会话", <Mail {...I} />),
    toggle("toggle:photos", "显示发件人头像", "隐藏发件人头像", showAvatars, { appearance: { avatars: showAvatars ? "off" : "everywhere" } }, `已${showAvatars ? "隐藏" : "显示"}发件人头像`, "sender photos avatars gravatar pictures 头像", <UserRound {...I} />),
    toggle("toggle:appearance", "邮件适配当前主题", "以原始配色显示邮件", s.appearance.emailAppearance === "match", { appearance: { emailAppearance: s.appearance.emailAppearance === "match" ? "light" : "match" } },
      s.appearance.emailAppearance === "match" ? "邮件已切换为原始配色" : "邮件已适配当前主题", "email appearance dark mode html white 深色模式 原色", <Sun {...I} />),
    toggle("toggle:notifications", "开启通知", "关闭通知", s.notifications.enabled, { notifications: { enabled: !s.notifications.enabled } }, `已${s.notifications.enabled ? "关闭" : "开启"}通知`, "notifications alerts mute 提醒 静音", <Bell {...I} />),
  ];
}

function navigationEntries(env: PaletteEnv): Entry[] {
  const n = () => navStore.getState();
  const out: Entry[] = VIEWS.map((v) => ({ id: `go:${v.id}`, label: v.label, group: "前往", kind: "go", icon: v.icon, shortcut: v.shortcut, keywords: v.keywords, run: () => n().go(v.target) }));
  if (env.accounts.length > 1) {
    env.accounts.forEach((a, i) =>
      out.push({ id: `acct:${a.id}`, label: `收件箱：${a.email}`, group: "前往", kind: "go", icon: <Inbox {...I} />, shortcut: i < 9 ? `mod+${i + 1}` : undefined, keywords: `inbox ${a.name} account 账号`, run: () => n().go({ view: "inbox", accountId: a.id }, a.email) }),
    );
  }
  for (const c of CATEGORIES) {
    out.push({ id: `cat:${c}`, label: `收件箱：${CATEGORY_TITLES[c]}`, group: "分类", kind: "folder", icon: CATEGORY_ICON[c], quiet: true, keywords: `inbox category bundle ${c} 分类`, run: () => n().openCategory(c) });
  }
  for (const a of env.sidebar?.accounts ?? []) {
    for (const f of moreFolders(a.folders)) {
      out.push({
        id: `folder:${f.id}`, label: f.name, detail: env.accounts.length > 1 ? a.account.email : undefined, group: "文件夹", kind: "folder", icon: <Folder {...I} />, quiet: true, keywords: "folder label 标签",
        run: () => n().go({ view: "folder", accountId: f.accountId, folderId: f.id }, f.name),
      });
    }
  }
  for (const s of SETTINGS_SECTIONS) {
    out.push({ id: `settings:${s.id}`, label: `设置：${s.label}`, group: "设置", kind: "settings", icon: <SettingsIcon {...I} />, quiet: true, keywords: `settings ${s.keywords ?? ""}`.trim(), run: () => n().openSettings(s.id) });
  }
  return out;
}

/** Everything the palette can run from its first page. */
export function rootEntries(env: PaletteEnv): Entry[] {
  return [...(env.count > 0 ? actionEntries(env) : []), ...composeEntries(env), ...appEntries(env), ...navigationEntries(env), ...preferenceEntries(env)];
}

export function pageEntries(page: PageId, env: PaletteEnv): Entry[] {
  const opt = (id: string, label: string, run: () => void, extra: Partial<Entry> = {}): Entry => ({ id: `${page}:${id}`, label, group: PAGE_TITLES[page], kind: "option", run, ...extra });
  switch (page) {
    case "snooze":
      return [
        ...resolvePresets(env.now).map((p) => opt(p.id, p.label, () => env.run({ type: "snooze", until: p.at }), { icon: <Clock {...I} />, hint: formatPresetTime(p.at, env.now) })),
        opt("pick", "选择日期和时间", () => env.cmds.snooze(), { icon: <CalendarClock {...I} />, keywords: "custom date time 自定义" }),
      ];
    case "move":
      return env.moveFolders.map((f) =>
        opt(String(f.id), f.name, () => env.run(f.role === "inbox" ? { type: "inbox" } : { type: "move", folderId: f.id, folderName: f.name }), {
          icon: f.role === "inbox" ? <Inbox {...I} /> : f.role === "archive" ? <Archive {...I} /> : f.role === "trash" ? <Trash2 {...I} /> : <Folder {...I} />,
        }),
      );
    case "category":
      return CATEGORIES.map((c) => opt(c, CATEGORY_TITLES[c], () => env.run({ type: "category", category: c }), { icon: CATEGORY_ICON[c], checked: env.category === c, keywords: c }));
    case "template":
      return env.templates.map((t) => opt(String(t.id), t.name, () => env.composer && sendComposerCommand({ composerId: env.composer.id, template: t }), { icon: <FileText {...I} />, detail: t.subject || undefined }));
    case "from":
      return env.fromOptions.map((o) => opt(o.address, o.address, () => env.composer && sendComposerCommand({ composerId: env.composer.id, from: o.address }), { icon: <UserRound {...I} />, hint: o.alias ? "别名" : undefined }));
    case "theme":
      return (["system", "light", "dark"] as const).map((t) =>
        opt(t, THEME_LABEL[t], () => env.update({ appearance: { theme: t } }, `外观主题已设为${THEME_LABEL[t]}`), { icon: t === "dark" ? <Moon {...I} /> : t === "light" ? <Sun {...I} /> : <Monitor {...I} />, checked: env.settings.appearance.theme === t, keywords: t }),
      );
    case "layout":
      return (["split", "full"] as const).map((l) =>
        opt(l, LAYOUT_LABEL[l], () => env.update({ appearance: { layout: l } }, `已切换为${LAYOUT_LABEL[l]}`), { icon: <LayoutPanelLeft {...I} />, checked: env.settings.appearance.layout === l, keywords: l }),
      );
  }
}
