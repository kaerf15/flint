import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ThreadPage } from "@flint/core";
import { flint } from "../../lib/api";
import { createMockApi } from "../../mock";
import { AppContext, type AppData } from "../../state/AppContext";
import { navStore } from "../../state/nav";
import { CATEGORY_TITLES } from "../../state/viewMeta";
import { ToastProvider } from "../../ui";
import { item } from "../../state/testFixtures";
import { ListHeader } from "./ListHeader";

async function mount() {
  const api = createMockApi({ now: Date.now() });
  const [accounts, sidebar, settings] = await Promise.all([api.listAccounts(), api.getSidebar(), api.getSettings()]);
  const data: AppData = { settings, updateSettings: async () => settings, accounts, refreshAccounts: () => undefined, sidebar, narrow: false, selfAddresses: [] };
  render(
    <ToastProvider>
      <AppContext.Provider value={data}><ListHeader /></AppContext.Provider>
    </ToastProvider>,
  );
  await act(async () => { await Promise.resolve(); });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  navStore.getState().go({ view: "inbox" });
});

describe("ListHeader filter and selection", () => {
  it("filters the inbox to unread or attachments, and only offers unread inside a bundle", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "筛选" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /包含附件/ }));
    expect(navStore.getState().listFilter).toBe("attachments");
    expect(screen.getByRole("button", { name: "筛选：包含附件" }).getAttribute("aria-pressed")).toBe("true");
    cleanup();
    navStore.getState().openCategory("newsletters");
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "筛选" }));
    expect(await screen.findByRole("menuitem", { name: /仅看未读/ })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /包含附件/ })).toBeNull();
  });

  it("offers no filter outside inbox and folder views", async () => {
    navStore.getState().go({ view: "sent" });
    await mount();
    expect(screen.queryByRole("button", { name: "筛选" })).toBeNull();
    expect(screen.getByRole("button", { name: "收取邮件" })).toBeTruthy();
  });
});

describe("ListHeader bundle triage", () => {
  const page = (n: number): ThreadPage => ({ items: Array.from({ length: n }, (_, i) => item(i + 1)), bundles: [], nextCursor: null });

  it("archives a small bundle at once", async () => {
    const list = vi.spyOn(flint, "listThreads").mockResolvedValue(page(3));
    const archive = vi.spyOn(flint, "archive").mockResolvedValue({ undoToken: "u1" });
    navStore.getState().openCategory("notifications");
    await mount();
    fireEvent.click(screen.getByRole("button", { name: `更多${CATEGORY_TITLES.notifications}操作` }));
    await act(async () => { fireEvent.click(await screen.findByRole("menuitem", { name: "全部归档" })); });
    expect(list).toHaveBeenCalledWith({ view: "inbox", category: "notifications", accountId: undefined, limit: 200 });
    expect(archive).toHaveBeenCalledWith([1, 2, 3]);
  });

  it("asks before marking more than 50 as read", async () => {
    vi.spyOn(flint, "listThreads").mockResolvedValue(page(60));
    const markRead = vi.spyOn(flint, "markRead").mockResolvedValue({ undoToken: "u2" });
    navStore.getState().openCategory("newsletters");
    await mount();
    fireEvent.click(screen.getByRole("button", { name: `更多${CATEGORY_TITLES.newsletters}操作` }));
    await act(async () => { fireEvent.click(await screen.findByRole("menuitem", { name: "全部标为已读" })); });
    expect(markRead).not.toHaveBeenCalled();
    expect(screen.getByText(/将把 60 个未读会话标为已读/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "标为已读 60" })); });
    expect(markRead).toHaveBeenCalledWith(expect.arrayContaining([1, 60]), true);
  });
});
