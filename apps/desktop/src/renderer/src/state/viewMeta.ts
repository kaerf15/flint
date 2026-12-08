import type { Account, Category, Folder } from "@flint/core";
import type { NavState } from "./nav";

type MetaInput = Pick<NavState, "view" | "accountId" | "folderId" | "category" | "search" | "searchOpen">;

export const CATEGORY_TITLES: Record<Category, string> = { people: "联系人", notifications: "通知", newsletters: "订阅邮件" };

const TITLES: Record<string, string> = {
  contacts: "联系人", inbox: "收件箱", pinned: "星标邮件", drafts: "草稿", sent: "已发送", trash: "已删除", spam: "垃圾箱", archive: "归档",
  snoozed: "稍后处理", scheduled: "定时发送", blocked: "已屏蔽", receipts: "已读回执", agent_activity: "智能体活动",
};

export function viewTitle(nav: MetaInput, folders: Folder[] = []): string {
  if (nav.searchOpen && nav.search.trim()) return "搜索";
  if (nav.view === "inbox" && nav.category) return CATEGORY_TITLES[nav.category];
  if (nav.view === "folder") return folders.find((f) => f.id === nav.folderId)?.name ?? "文件夹";
  return TITLES[nav.view] ?? "邮件";
}

export function viewSubtitle(nav: MetaInput, focused: boolean, accounts: Account[]): string {
  const scope = nav.accountId ? accounts.find((a) => a.id === nav.accountId)?.email ?? "" : accounts.length > 1 ? "所有账户" : "";
  if (nav.searchOpen && nav.search.trim()) return scope || "所有邮件";
  if (nav.view === "inbox" && !nav.category) return scope ? `${focused ? "智能分类" : "所有邮件"} · ${scope}` : focused ? "智能分类" : "所有邮件";
  return scope;
}

/** Plain empty-state copy per view (no emoji, no filler). */
export function emptyCopy(nav: MetaInput): { title: string; description?: string } {
  if (nav.searchOpen && nav.search.trim()) return { title: `未找到与“${nav.search.trim()}”相关的结果`, description: "请尝试减少关键词或移除搜索运算符。" };
  switch (nav.view) {
    case "inbox":
      return nav.category ? { title: `暂无${CATEGORY_TITLES[nav.category]}。` } : { title: "收件箱已清空。", description: "目前没有待处理的邮件。" };
    case "pinned": return { title: "暂无星标邮件。", description: "在会话上按 S 即可标记星标显示在这里。" };
    case "drafts": return { title: "暂无草稿。" };
    case "sent": return { title: "暂无已发送邮件。" };
    case "trash": return { title: "已删除为空。" };
    case "spam": return { title: "暂无垃圾邮件。" };
    case "archive": return { title: "暂无归档邮件。" };
    case "snoozed": return { title: "暂无稍后处理的邮件。", description: "在会话上按 H 可稍后再处理。" };
    case "blocked": return { title: "暂无已屏蔽邮件。" };
    case "folder": return { title: "此文件夹为空。" };
    default: return { title: "此处暂无内容。" };
  }
}

/** Views where the thread list and reader are shown. Others render one wide column. */
export function isMailView(view: NavState["view"]): boolean {
  return !["contacts", "receipts", "agent_activity", "scheduled"].includes(view);
}
