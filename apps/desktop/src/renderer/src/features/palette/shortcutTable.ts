export type ShortcutEntry = { combo: string; label: string };
export type ShortcutGroup = { title: string; entries: ShortcutEntry[] };

/**
 * The one shortcut list, shown in the shortcut sheet (?) and in Settings, Shortcuts.
 * Mirrors SPEC §9, shell/useGlobalShortcuts and the list and composer key handlers.
 */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "常用快捷键",
    entries: [
      { combo: "mod+alt+r", label: "收取邮件" },
      { combo: "mod+n", label: "写邮件" },
      { combo: "mod+Enter", label: "发送邮件" },
      { combo: "mod+shift+Enter", label: "定时发送" },
      { combo: "mod+shift+ArrowUp", label: "上一封邮件" },
      { combo: "mod+shift+ArrowDown", label: "下一封邮件" },
    ],
  },
  {
    title: "撰写与回复",
    entries: [
      { combo: "mod+r", label: "回复" },
      { combo: "mod+shift+r", label: "全部回复" },
      { combo: "mod+shift+f", label: "转发" },
      { combo: "c", label: "写邮件（单键）" },
      { combo: "r", label: "回复（单键）" },
      { combo: "a", label: "全部回复（单键）" },
      { combo: "f", label: "转发（单键）" },
    ],
  },
  {
    title: "处理邮件",
    entries: [
      { combo: "e", label: "归档" },
      { combo: "#", label: "移至已删除" },
      { combo: "s", label: "标记或取消星标" },
      { combo: "h", label: "稍后处理" },
      { combo: "v", label: "移动到文件夹" },
      { combo: "u", label: "标为已读或未读" },
      { combo: "!", label: "标为垃圾邮件或非垃圾邮件" },
      { combo: "m", label: "静音" },
      { combo: "mod+z", label: "撤销" },
    ],
  },
  {
    title: "导航与操作",
    entries: [
      { combo: "j", label: "下一个对话" },
      { combo: "k", label: "上一个对话" },
      { combo: "Enter", label: "打开" },
      { combo: "x", label: "选中" },
      { combo: "mod+a", label: "全选" },
      { combo: "shift+u", label: "仅看未读" },
      { combo: "shift+F10", label: "对话菜单" },
      { combo: "Escape", label: "返回或关闭" },
      { combo: "/", label: "搜索" },
      { combo: "mod+k", label: "命令面板" },
      { combo: "F6", label: "切换面板" },
    ],
  },
  {
    title: "前往",
    entries: [
      { combo: "g i", label: "收件箱" },
      { combo: "g s", label: "已发送" },
      { combo: "g d", label: "草稿" },
      { combo: "g p", label: "星标邮件" },
      { combo: "g c", label: "联系人" },
      { combo: "mod+1", label: "账户收件箱 1 至 9" },
    ],
  },
  {
    title: "应用",
    entries: [
      { combo: "mod+p", label: "打印" },
      { combo: "mod+=", label: "放大" },
      { combo: "mod+-", label: "缩小" },
      { combo: "mod+0", label: "实际大小" },
      { combo: "mod+,", label: "设置" },
      { combo: "mod+\\", label: "显示或隐藏侧边栏" },
      { combo: "?", label: "显示快捷键" },
    ],
  },
];
