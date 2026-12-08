import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Account } from "@flint/core";
import { flint } from "../../lib/api";
import { AddAccount } from "./AddAccount";

afterEach(() => vi.restoreAllMocks());

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function openOther() {
  fireEvent.click(screen.getByText("其它邮箱"));
  fill("邮箱地址", "sam@fastcomet.io");
  fill("姓名", "Sam Lee");
  fill("授权码 / 密码", "secret");
}

describe("AddAccount", () => {
  it("shows the welcome copy and only auth-code providers (with split 163 / 126 and no Google OAuth)", () => {
    render(<AddAccount welcome onDone={() => {}} />);
    expect(screen.getByText("添加你的第一个账户")).toBeTruthy();
    expect(screen.getByText("腾讯企业邮")).toBeTruthy();
    expect(screen.getByText("QQ 邮箱")).toBeTruthy();
    expect(screen.getByText("网易 163 邮箱")).toBeTruthy();
    expect(screen.getByText("网易 126 邮箱")).toBeTruthy();
    expect(screen.getByText("Microsoft 365 / Outlook")).toBeTruthy();
    expect(screen.getByText("Gmail")).toBeTruthy();
    expect(screen.getByText("其它邮箱")).toBeTruthy();
    expect(screen.queryByText("使用 Google 登录")).toBeNull();
  });

  it("prefills verified servers for NetEase 163 and 126 (including VIP domains)", () => {
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("网易 163 邮箱"));
    expect(screen.getByText(/IMAP imap\.163\.com:993 SSL · SMTP smtp\.163\.com:465 SSL/)).toBeTruthy();
    fill("邮箱地址", "alice@vip.163.com");
    expect(screen.getByText(/IMAP imap\.vip\.163\.com:993 SSL · SMTP smtp\.vip\.163\.com:465 SSL/)).toBeTruthy();
    fill("邮箱地址", "alice@163.com");
    expect(screen.getByText(/IMAP imap\.163\.com:993 SSL · SMTP smtp\.163\.com:465 SSL/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "所有服务商" }));
    fireEvent.click(screen.getByText("网易 126 邮箱"));
    expect(screen.getByText(/IMAP imap\.126\.com:993 SSL · SMTP smtp\.126\.com:465 SSL/)).toBeTruthy();
    fill("邮箱地址", "alice@vip.126.com");
    expect(screen.getByText(/IMAP imap\.vip\.126\.com:993 SSL · SMTP smtp\.vip\.126\.com:465 SSL/)).toBeTruthy();
  });

  it("prefills verified servers for Exmail, QQ, Microsoft 365 and Gmail", () => {
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("腾讯企业邮"));
    expect(screen.getByText(/IMAP imap\.exmail\.qq\.com:993 SSL · SMTP smtp\.exmail\.qq\.com:465 SSL/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "所有服务商" }));

    fireEvent.click(screen.getByText("QQ 邮箱"));
    expect(screen.getByText(/IMAP imap\.qq\.com:993 SSL · SMTP smtp\.qq\.com:465 SSL/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "所有服务商" }));

    fireEvent.click(screen.getByText("Microsoft 365 / Outlook"));
    expect(screen.getByText(/IMAP outlook\.office365\.com:993 SSL · SMTP smtp\.office365\.com:587 STARTTLS/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "所有服务商" }));

    fireEvent.click(screen.getByText("Gmail"));
    expect(screen.getByText(/IMAP imap\.gmail\.com:993 SSL · SMTP smtp\.gmail\.com:465 SSL/)).toBeTruthy();
  });

  it("detects servers on email blur and lets the user edit them", async () => {
    const spy = vi.spyOn(flint, "autoconfig");
    render(<AddAccount onDone={() => {}} />);
    await openOther();
    fireEvent.blur(screen.getByLabelText("邮箱地址"));
    expect(await screen.findByText("已找到服务器")).toBeTruthy();
    expect(spy).toHaveBeenCalledWith("sam@fastcomet.io");
    expect(screen.getByText(/imap\.fastcomet\.io:993 SSL/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "编辑服务器设置" }));
    expect((screen.getByLabelText("IMAP 端口") as HTMLInputElement).value).toBe("993");
  });

  it("opens the server fields when nothing is detected", async () => {
    vi.spyOn(flint, "autoconfig").mockResolvedValue(null);
    render(<AddAccount onDone={() => {}} />);
    await openOther();
    fireEvent.blur(screen.getByLabelText("邮箱地址"));
    expect(await screen.findByText(/未能找到此邮箱地址对应的服务器/)).toBeTruthy();
    expect(screen.getByLabelText("IMAP 端口")).toBeTruthy();
  });

  it("explains which server failed and does not add the account", async () => {
    vi.spyOn(flint, "testConnection").mockResolvedValue({ imap: "ok", smtp: "Authentication failed" });
    const add = vi.spyOn(flint, "addAccount");
    render(<AddAccount onDone={() => {}} />);
    await openOther();
    fireEvent.blur(screen.getByLabelText("邮箱地址"));
    await screen.findByText("已找到服务器");
    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    expect(await screen.findByText(/发件服务器（SMTP smtp\.fastcomet\.io）：Authentication failed\./)).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
  });

  it("validates before connecting", async () => {
    const test = vi.spyOn(flint, "testConnection");
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("其它邮箱"));
    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    expect(await screen.findByText("请输入完整的邮箱地址。")).toBeTruthy();
    expect(test).not.toHaveBeenCalled();
  });

  it("adds the account and reports it", async () => {
    const onDone = vi.fn<(a: Account) => void>();
    render(<AddAccount onDone={onDone} />);
    await openOther();
    fireEvent.blur(screen.getByLabelText("邮箱地址"));
    await screen.findByText("已找到服务器");
    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone.mock.calls[0]![0].email).toBe("sam@fastcomet.io");
    expect(screen.getByText(/正在同步 sam@fastcomet\.io 的邮件/)).toBeTruthy();
  });

  it("doesn't call empty placeholder servers found", () => {
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("其它邮箱"));
    fireEvent.click(screen.getByRole("button", { name: "编辑服务器设置" }));
    expect(screen.queryByText("已找到服务器")).toBeNull();
  });

  it("switches to the Bridge note when autoconfig reports the hint", async () => {
    vi.spyOn(flint, "autoconfig").mockResolvedValue({ imapHost: "127.0.0.1", imapPort: 1143, imapSecure: false, smtpHost: "127.0.0.1", smtpPort: 1025, smtpSecure: true, username: "neel@xanom.co", hint: "proton_bridge" } as never);
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("其它邮箱"));
    expect(screen.queryByText(/Proton Mail Bridge/)).toBeNull();
    fill("邮箱地址", "neel@xanom.co");
    fireEvent.blur(screen.getByLabelText("邮箱地址"));
    expect(await screen.findByText(/使用 Proton Mail Bridge 中的密码/)).toBeTruthy();
    expect(screen.getByText(/127\.0\.0\.1:1143 STARTTLS/)).toBeTruthy();
  });
});
