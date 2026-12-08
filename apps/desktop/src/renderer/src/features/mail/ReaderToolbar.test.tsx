import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ThreadDetail } from "@flint/core";
import { ToastProvider } from "../../ui";
import { navStore } from "../../state/nav";
import { AppContext, type AppData } from "../../state/AppContext";
import { defaultSettings } from "../../mock/fixtures";
import { ReaderToolbar } from "./ReaderToolbar";
import { PRINT_EVENT } from "./printThread";

const run = vi.fn();
const exportMessage = vi.fn(async (_id: number) => "/tmp/win-a-prize.eml");
vi.mock("../../state/useActions", () => ({ useThreadActions: () => ({ run }) }));
vi.mock("../../lib/api", () => ({
  flint: {
    subscribe: vi.fn(() => () => {}),
    exportMessage: (id: number) => exportMessage(id),
    saveRule: vi.fn(async () => ({ id: 1 })),
  },
}));

const app = {
  settings: defaultSettings(),
  accounts: [],
  selfAddresses: [],
  sidebar: { accounts: [] },
} as unknown as AppData;
const thread = {
  id: 9, accountId: "a1", subject: "Win a prize", category: "people", pinned: false, muted: false, snoozedUntil: null, draftIds: [],
  messages: [{ id: 1, threadId: 9, isFromMe: false, from: [{ name: "Prize", address: "prize@x.test" }], to: [], cc: [], bcc: [] }],
} as unknown as ThreadDetail;
const show = () => render(<ToastProvider><AppContext.Provider value={app}><ReaderToolbar thread={thread} /></AppContext.Provider></ToastProvider>);

beforeEach(() => {
  run.mockClear();
  exportMessage.mockClear();
});

describe("ReaderToolbar", () => {
  it("shows Not spam in place of Archive in the Spam view, and in the More menu", () => {
    navStore.setState({ view: "spam" });
    show();
    expect(screen.queryByRole("button", { name: /归档/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^非垃圾邮件/ }));
    expect(run).toHaveBeenCalledWith({ type: "spam", spam: false }, [9]);
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    expect(screen.queryByRole("menuitem", { name: /标为垃圾邮件/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: /非垃圾邮件/ }));
    expect(run).toHaveBeenLastCalledWith({ type: "spam", spam: false }, [9]);
  });

  it("keeps secondary actions in the More menu without duplicating primary toolbar actions", () => {
    navStore.setState({ view: "inbox" });
    show();
    expect(screen.getByRole("button", { name: /^回复/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^全部回复/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^转发/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^删除/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    expect(screen.queryByRole("menuitem", { name: /^回复$/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /^转发$/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /^删除$/ })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "创建规则…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "导出邮件…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /归档/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /标为垃圾邮件/ }));
    expect(run).toHaveBeenCalledWith({ type: "spam", spam: true }, [9]);
  });

  it("Print asks the reader to print the open thread", () => {
    navStore.setState({ view: "inbox" });
    const onPrint = vi.fn();
    window.addEventListener(PRINT_EVENT, onPrint);
    show();
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /打印/ }));
    expect(onPrint).toHaveBeenCalledTimes(1);
    window.removeEventListener(PRINT_EVENT, onPrint);
  });

  it("Export saves the message as .eml and shows a toast", async () => {
    navStore.setState({ view: "inbox" });
    show();
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "导出邮件…" }));
    expect(exportMessage).toHaveBeenCalledWith(1);
    expect(await screen.findByText(/已导出邮件到/)).toBeTruthy();
  });

  it("Create rule opens the Foxmail rule dialog prefilled with the sender", async () => {
    navStore.setState({ view: "inbox" });
    show();
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "创建规则…" }));
    expect(await screen.findByRole("dialog", { name: "收到新邮件时，规则如下：" })).toBeTruthy();
    expect((screen.getByPlaceholderText("输入关键词或邮箱地址") as HTMLInputElement).value).toBe("prize@x.test");
  });
});
