import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { shortcuts } from "../../lib/shortcuts";
import { AppContext, type AppData } from "../../state/AppContext";
import { defaultSettings, makeAccounts } from "../../mock/fixtures";
import { ToastProvider } from "../../ui";
import { SettingsView } from "./SettingsView";

const accounts = makeAccounts(Date.now());
const app = {
  settings: defaultSettings(),
  accounts,
  selfAddresses: accounts.map((a) => a.email),
  sidebar: {
    accounts: accounts.map((account) => ({
      account,
      folders: [
        { id: 1, accountId: account.id, path: "INBOX", name: "INBOX", role: "inbox", unread: 2, total: 10 },
        { id: 2, accountId: account.id, path: "Trash", name: "Trash", role: "trash", unread: 0, total: 0 },
      ],
    })),
    unified: { inboxUnread: 2, inboxTotal: 10 },
  },
  refreshAccounts: vi.fn(async () => {}),
  refreshSidebar: vi.fn(async () => {}),
} as unknown as AppData;

const mount = (props: { section?: string; onClose?: () => void }) =>
  render(
    <ToastProvider>
      <AppContext.Provider value={app}>
        <SettingsView section={props.section} onClose={props.onClose ?? (() => {})} />
      </AppContext.Provider>
    </ToastProvider>,
  );

describe("SettingsView (6-tab layout)", () => {
  it("renders the 6 tabs and switches cleanly between them", async () => {
    mount({});
    expect(await screen.findByLabelText("邮件摘要行数")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "账户" }));
    expect(await screen.findByText("发信名称：")).toBeTruthy();
    expect(screen.getByLabelText("发件别名：")).toBeTruthy();
    expect(screen.getByRole("button", { name: "高级…" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "签名" }));
    expect(await screen.findByText("启用签名")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "模板" }));
    expect(await screen.findByRole("button", { name: "新建模板" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "规则" }));
    expect(await screen.findByRole("button", { name: "添加规则" })).toBeTruthy();
    expect(await screen.findByText("已屏蔽发件人")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "智能体" }));
    expect(await screen.findByText("允许本地智能体与 CLI 访问")).toBeTruthy();
  });

  it("opens directly to the requested tab (e.g. accounts, rules, or agents)", async () => {
    mount({ section: "agents" });
    expect(await screen.findByText("允许本地智能体与 CLI 访问")).toBeTruthy();
  });

  it("opens the auth-code provider picker from the Accounts tab (split 163 / 126, without Google OAuth)", async () => {
    mount({ section: "accounts" });
    fireEvent.click(await screen.findByRole("button", { name: "添加账户" }));
    expect(await screen.findByRole("dialog", { name: "添加账户" })).toBeTruthy();
    expect(screen.getByText("腾讯企业邮")).toBeTruthy();
    expect(screen.getByText("QQ 邮箱")).toBeTruthy();
    expect(screen.getByText("网易 163 邮箱")).toBeTruthy();
    expect(screen.getByText("网易 126 邮箱")).toBeTruthy();
    expect(screen.getByText("Microsoft 365 / Outlook")).toBeTruthy();
    expect(screen.getByText("Gmail")).toBeTruthy();
    expect(screen.getByText("其它邮箱")).toBeTruthy();
    fireEvent.click(screen.getByText("Gmail"));
    expect(screen.queryByText("使用 Google 浏览器授权登录")).toBeNull();
  });

  it("opens the dedicated re-auth modal when navigating to accounts/<id>/reauth", async () => {
    const target = accounts[0]!;
    mount({ section: `accounts/${target.id}/reauth` });
    expect(await screen.findByRole("dialog", { name: `重新登录 — ${target.email}` })).toBeTruthy();
    expect(screen.getByLabelText("授权码 / 密码")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByText("请输入新的授权码或密码。")).toBeTruthy();
  });

  it("opens the shortcuts modal and clears conflicting bindings on duplicate assignment", async () => {
    mount({});
    fireEvent.click(await screen.findByRole("button", { name: "设置…" }));
    expect(await screen.findByRole("dialog", { name: "快捷键设置" })).toBeTruthy();
    expect(screen.getByText("收取新邮件：")).toBeTruthy();
    expect(screen.getByText("发送邮件：")).toBeTruthy();
    expect(screen.getByText("新建邮件：")).toBeTruthy();
    expect(screen.getByText("使用 Gmail 快捷键")).toBeTruthy();
    expect(screen.getByRole("button", { name: "恢复默认设置" })).toBeTruthy();

    // Record mod+n (currently bound to 新建邮件) onto 收取新邮件 -> clears 新建邮件 and shows conflict hint.
    const fetchBtn = screen.getByRole("button", { name: "收取新邮件快捷键" });
    fireEvent.click(fetchBtn);
    fireEvent.keyDown(fetchBtn, { key: "n", ctrlKey: true, metaKey: true });
    expect(screen.getByText(/已与「新建邮件」解除原绑定/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "恢复默认设置" }));
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
  });

  it("closes from the button and from Escape (including on Accounts tab with its listbox)", async () => {
    const onClose = vi.fn();
    mount({ section: "accounts", onClose });
    expect(await screen.findByRole("listbox", { name: "已添加的邮箱账户" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    shortcuts.dispatch(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
