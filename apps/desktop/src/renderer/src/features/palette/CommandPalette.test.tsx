import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Account, Settings, SidebarData } from "@flint/core";
import { flint } from "../../lib/api";
import { resolvePresets } from "../../lib/time";
import type { AppCommands } from "../../shell/useAppCommands";
import { AppContext, type AppData } from "../../state/AppContext";
import { navStore } from "../../state/nav";
import { item } from "../../state/testFixtures";
import { CATEGORY_TITLES } from "../../state/viewMeta";
import { ToastProvider } from "../../ui";
import { closeComposer, openComposer, resetComposerStore, useComposers } from "../compose/composerStore";
import { COMPOSER_COMMAND_EVENT } from "./composerBridge";
import { CommandPalette } from "./CommandPalette";

let settings: Settings;
let accounts: Account[];
let sidebar: SidebarData;
const updateSettings = vi.fn(async () => settings);
const cmds = {
  inMailView: () => true, hasTarget: () => true, targetCategory: () => null, compose: vi.fn(), archive: vi.fn(), trash: vi.fn(), togglePin: vi.fn(), snooze: vi.fn(), move: vi.fn(),
  toggleRead: vi.fn(), toggleMute: vi.fn(), spam: vi.fn(), reply: vi.fn(), setCategory: vi.fn(), undo: vi.fn(), toggleSidebar: vi.fn(),
} as unknown as AppCommands;

function Probe() {
  return <output data-testid="composers">{useComposers().length}</output>;
}

function mount() {
  const value = { settings, updateSettings, accounts, refreshAccounts: () => undefined, sidebar, narrow: false, selfAddresses: [] } as AppData;
  return render(
    <ToastProvider>
      <AppContext.Provider value={value}>
        <CommandPalette cmds={cmds} />
        <Probe />
      </AppContext.Provider>
    </ToastProvider>,
  );
}

const input = () => screen.getByRole("combobox", { name: "命令面板" }) as HTMLInputElement;
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(input(), { key, ...init });
const options = () => screen.getAllByRole("option").map((o) => o.textContent ?? "");
const opt = (name: RegExp) => screen.getAllByRole("option").find((o) => name.test(o.textContent ?? ""))!;
const page = (items: ReturnType<typeof item>[]) => ({ items, bundles: [], nextCursor: null });

beforeEach(async () => {
  localStorage.clear();
  settings = await flint.getSettings();
  accounts = await flint.listAccounts();
  sidebar = await flint.getSidebar();
  navStore.setState({ overlay: "palette", openId: 1, selected: [], cursorKey: null, searchOpen: false, search: "", category: undefined, view: "inbox" });
  vi.spyOn(flint, "listThreads").mockResolvedValue(page([]));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  resetComposerStore();
  navStore.setState({ overlay: null, overlayIds: [], openId: null, selected: [] });
});

describe("CommandPalette", () => {
  it("is a combobox over a listbox and keeps focus in the input", async () => {
    mount();
    await screen.findByRole("listbox");
    expect(document.activeElement).toBe(input());
    expect(input().getAttribute("aria-controls")).toBe(screen.getByRole("listbox").id);
    const first = screen.getAllByRole("option")[0]!;
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(input().getAttribute("aria-activedescendant")).toBe(first.id);

    press("ArrowDown");
    const second = screen.getAllByRole("option")[1]!;
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(input().getAttribute("aria-activedescendant")).toBe(second.id);
    fireEvent.mouseDown(screen.getAllByRole("option")[3]!);
    expect(document.activeElement).toBe(input());
  });

  it("moves with the arrows, wraps, and runs the active row with Enter", async () => {
    mount();
    await screen.findByRole("listbox");
    press("ArrowUp");
    const last = screen.getAllByRole("option").at(-1)!;
    expect(last.getAttribute("aria-selected")).toBe("true");
    press("ArrowDown");
    expect(screen.getAllByRole("option")[0]!.getAttribute("aria-selected")).toBe("true");
    press("ArrowDown", { ctrlKey: true, key: "n" });
    press("Enter");
    expect(navStore.getState().overlay).toBeNull();
    expect(cmds.archive).not.toHaveBeenCalled();
    expect(cmds.trash).toHaveBeenCalledTimes(1);
  });

  it("runs a command found by typing, with the match highlighted", async () => {
    mount();
    type("归档");
    await waitFor(() => expect(opt(/^归档/)).toBeTruthy());
    const row = opt(/^归档/);
    expect(row.querySelector("mark")?.textContent).toBe("归档");
    press("Enter");
    expect(cmds.archive).toHaveBeenCalledTimes(1);
  });

  it("shows how many threads the actions apply to and hides single-thread actions", async () => {
    navStore.setState({ selected: [1, 2, 3] });
    mount();
    const actions = await screen.findByRole("group", { name: /操作/ });
    expect(within(actions).getByText("3 个对话")).toBeTruthy();
    expect(options().some((o) => o.startsWith("回复"))).toBe(false);
    expect(opt(/^归档/)).toBeTruthy();
  });

  it("lists Recent for the commands you ran before", async () => {
    localStorage.setItem("flint.palette.usage", JSON.stringify({ sync: { n: 3, last: Date.now() }, "go:Sent": { n: 1, last: Date.now() - 1000 } }));
    mount();
    const recent = await screen.findByRole("group", { name: "最近使用" });
    expect(within(recent).getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("立即同步"), expect.stringContaining("已发送")]);
  });

  it("remembers what ran, so it appears under Recent next time", async () => {
    const first = mount();
    type("立即同步");
    press("Enter");
    first.unmount();
    navStore.setState({ overlay: "palette" });
    mount();
    expect(within(await screen.findByRole("group", { name: "最近使用" })).getByText("立即同步")).toBeTruthy();
  });

  describe("prefix modes", () => {
    it("> shows commands only", async () => {
      mount();
      type(">");
      await waitFor(() => expect(opt(/^归档/)).toBeTruthy());
      expect(options().some((o) => o.startsWith(`收件箱：${CATEGORY_TITLES.people}`))).toBe(false);
      expect(options().some((o) => o.startsWith("主页"))).toBe(false);
      expect(input().placeholder).toBe("运行命令");
    });

    it("# lists folders and categories, and opens one", async () => {
      mount();
      type("#people");
      press("Enter");
      expect(navStore.getState().category).toBe("people");
    });

    it("/ searches mail live and Enter on a result opens that thread", async () => {
      vi.mocked(flint.listThreads).mockResolvedValue(page([item(42, { subject: "Budget review" })]));
      mount();
      type("/budget");
      const row = await screen.findByRole("option", { name: /Budget review/ });
      expect(flint.listThreads).toHaveBeenCalledWith({ view: "search", search: "budget", limit: 8 });
      expect(row.getAttribute("aria-selected")).toBe("true");
      press("Enter");
      expect(navStore.getState().openId).toBe(42);
    });

    it("/ falls back to full search with the typed text", async () => {
      mount();
      type("/from:carla");
      const row = await screen.findByRole("option", { name: /在所有邮件中搜索/ });
      expect(row.getAttribute("aria-selected")).toBe("true");
      press("Enter");
      expect(navStore.getState()).toMatchObject({ searchOpen: true, search: "from:carla", overlay: null });
    });

    it("@ finds contacts without searching mail, and Enter starts a message", async () => {
      vi.spyOn(flint, "suggestContacts").mockResolvedValue([{ email: "carla@x.test", name: "Carla Mendes", score: 9 }]);
      mount();
      type("@car");
      const row = await screen.findByRole("option", { name: /写邮件给 Carla Mendes/ });
      expect(flint.suggestContacts).toHaveBeenCalledWith("car", 5);
      expect(flint.listThreads).not.toHaveBeenCalled();
      expect(row).toBeTruthy();
      press("Enter");
      expect(screen.getByTestId("composers").textContent).toBe("1");
    });

    it("shows a helpful empty state for an empty mode", async () => {
      mount();
      type("/");
      expect((await screen.findAllByText("搜索所有邮件")).length).toBeGreaterThan(0);
      expect(screen.getByText(/from:、to:、has:attachment/)).toBeTruthy();
    });

    it("the footer prefixes switch modes", async () => {
      mount();
      fireEvent.click(await screen.findByRole("button", { name: /邮件/ }));
      expect(input().value).toBe("/");
      expect(document.activeElement).toBe(input());
    });
  });

  describe("live mail search in the main list", () => {
    it("adds the top threads under Mail once text is typed", async () => {
      vi.mocked(flint.listThreads).mockResolvedValue(page([item(5, { subject: "Invoice 2291" }), item(6, { subject: "Invoice reminder" })]));
      mount();
      type("invoice");
      const mail = await screen.findByRole("group", { name: "邮件" });
      expect(within(mail).getAllByRole("option")).toHaveLength(2);
      expect(screen.getByRole("option", { name: /在所有邮件中搜索/ })).toBeTruthy();
    });

    it("debounces typing into one request", async () => {
      mount();
      type("in");
      type("inv");
      type("invo");
      await waitFor(() => expect(flint.listThreads).toHaveBeenCalledTimes(1));
      expect(flint.listThreads).toHaveBeenCalledWith(expect.objectContaining({ search: "invo" }));
    });

    it("keeps the earlier rows in place while a slow search runs, with one loading row below them", async () => {
      let release: (p: ReturnType<typeof page>) => void = () => undefined;
      vi.mocked(flint.listThreads).mockReturnValue(new Promise((r) => { release = r; }));
      mount();
      type("invoice");
      const search = await screen.findByRole("option", { name: /在所有邮件中搜索/ });
      const status = await within(screen.getByRole("listbox")).findByText("正在搜索邮件");
      expect(screen.getAllByRole("option").at(-1)).toBe(search);
      expect(search.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await act(async () => release(page([item(9, { subject: "Invoice 9" })])));
      await screen.findByRole("option", { name: /Invoice 9/ });
      expect(within(screen.getByRole("listbox")).queryByText("正在搜索邮件")).toBeNull();
    });

    it("says so when search fails", async () => {
      vi.mocked(flint.listThreads).mockRejectedValue(new Error("offline"));
      mount();
      type("invoice");
      expect(await screen.findByText(/无法搜索邮件/)).toBeTruthy();
    });

    it("drops answers for text that was replaced", async () => {
      const resolvers: Record<string, (p: ReturnType<typeof page>) => void> = {};
      vi.mocked(flint.listThreads).mockImplementation((q) => new Promise((r) => { resolvers[q.search ?? ""] = r; }));
      mount();
      type("alpha");
      await waitFor(() => expect(resolvers.alpha).toBeDefined());
      type("beta");
      await waitFor(() => expect(resolvers.beta).toBeDefined());
      await act(async () => resolvers.beta!(page([item(2, { subject: "About beta" })])));
      await act(async () => resolvers.alpha!(page([item(1, { subject: "About alpha" })])));
      await screen.findByRole("option", { name: /About beta/ });
      expect(screen.queryByRole("option", { name: /About alpha/ })).toBeNull();
    });
  });

  describe("nested pages", () => {
    it("opens Snooze with Enter, filters, and snoozes the thread", async () => {
      const snooze = vi.spyOn(flint, "snooze");
      const tomorrow = resolvePresets(Date.now()).find((p) => p.id === "tomorrow")!;
      mount();
      type("稍后处理");
      await waitFor(() => expect(opt(/^稍后处理/)).toBeTruthy());
      press("Enter");
      expect(input().placeholder).toBe("筛选稍后处理至");
      expect(input().value).toBe("");
      expect(screen.getByText("稍后处理至", { selector: "span" })).toBeTruthy();
      expect(screen.getByRole("option", { name: new RegExp(tomorrow.label) })).toBeTruthy();
      type(tomorrow.label);
      expect(options()).toHaveLength(1);
      press("Enter");
      await waitFor(() => expect(snooze).toHaveBeenCalledWith([1], expect.any(Number)));
      expect(navStore.getState().overlay).toBeNull();
    });

    it("opens a page with the right arrow only when the caret is at the end, and with Tab", async () => {
      mount();
      type("外观主题");
      input().setSelectionRange(2, 2);
      press("ArrowRight");
      expect(input().placeholder).not.toMatch(/^筛选/);
      input().setSelectionRange(4, 4);
      press("ArrowRight");
      expect(input().placeholder).toBe("筛选外观主题");
      press("Escape");
      press("Tab");
      expect(input().placeholder).toBe("筛选外观主题");
      expect(document.activeElement).toBe(input());
    });

    it("Esc steps back out of a page, keeping the old query, before it closes", async () => {
      mount();
      type("稍后处理");
      press("Enter");
      expect(input().placeholder).toBe("筛选稍后处理至");
      press("Escape");
      expect(input().value).toBe("稍后处理");
      expect(navStore.getState().overlay).toBe("palette");
      expect(opt(/^稍后处理/).getAttribute("aria-selected")).toBe("true");
      press("Escape");
      await waitFor(() => expect(navStore.getState().overlay).toBeNull());
    });

    it("Backspace on an empty filter goes back too", async () => {
      mount();
      type("布局");
      press("Enter");
      press("Backspace");
      expect(input().value).toBe("布局");
    });

    it("switches the theme and confirms it", async () => {
      mount();
      type("外观主题");
      press("Enter");
      expect(within(screen.getByRole("option", { name: /跟随系统/ })).getByLabelText("当前选项")).toBeTruthy();
      fireEvent.click(screen.getByRole("option", { name: /深色/ }));
      expect(updateSettings).toHaveBeenCalledWith({ appearance: { theme: "dark" } });
      expect(await screen.findByText("外观主题已设为深色")).toBeTruthy();
    });

    it("moves to a folder of the thread's account", async () => {
      const move = vi.spyOn(flint, "moveToFolder");
      mount();
      type("移动到文件夹");
      press("Enter");
      const folder = screen.getAllByRole("option").find((o) => !/Inbox|Archive|Trash|Spam|收件箱|归档|废纸篓|垃圾邮件/.test(o.textContent ?? ""));
      expect(folder).toBeTruthy();
      fireEvent.click(folder!);
      await waitFor(() => expect(move).toHaveBeenCalled());
    });

    it("moves to a category, marking the current one", async () => {
      mount();
      type("移动到分类");
      press("Enter");
      fireEvent.click(screen.getByRole("option", { name: new RegExp(CATEGORY_TITLES.newsletters) }));
      await waitFor(() => expect(navStore.getState().overlay).toBeNull());
    });

    it("applies a template and switches From in the open composer", async () => {
      vi.spyOn(flint, "listTemplates").mockResolvedValue([{ id: 3, name: "Intro", subject: "Hello", html: "<p>Hi</p>" }]);
      openComposer({ mode: "new" });
      const seen: unknown[] = [];
      const listener = (e: Event) => seen.push((e as CustomEvent).detail);
      window.addEventListener(COMPOSER_COMMAND_EVENT, listener);
      mount();
      type("插入模板");
      press("Enter");
      fireEvent.click(await screen.findByRole("option", { name: /Intro/ }));
      expect(seen).toEqual([{ composerId: expect.any(String), template: expect.objectContaining({ id: 3 }) }]);

      navStore.setState({ overlay: "palette" });
      cleanup();
      mount();
      type("切换发件人");
      press("Enter");
      const alias = screen.getAllByRole("option")[1]!;
      fireEvent.click(alias);
      expect(seen[1]).toEqual({ composerId: expect.any(String), from: expect.stringContaining("@") });
      window.removeEventListener(COMPOSER_COMMAND_EVENT, listener);
      closeComposer((seen[0] as { composerId: string }).composerId);
    });

    it("only offers composer commands while a composer is open", async () => {
      mount();
      type("插入模板");
      await screen.findByRole("option", { name: /在所有邮件中搜索/ });
      expect(options().some((o) => o.startsWith("插入模板"))).toBe(false);
    });
  });

  describe("quick toggles", () => {
    it("flips Focused inbox and says what happened", async () => {
      mount();
      type("重点邮件");
      press("Enter");
      expect(updateSettings).toHaveBeenCalledWith({ inbox: { focused: !settings.inbox.focused } });
      expect(await screen.findByText(/已(开启|关闭)自动分类通知邮件/)).toBeTruthy();
    });
  });

  describe("navigation", () => {
    it("jumps to a settings section", async () => {
      mount();
      type("signatures");
      const row = await screen.findByRole("option", { name: /设置：签名/ });
      fireEvent.click(row);
      expect(navStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: "signatures" });
    });

    it("goes to each account's inbox", async () => {
      expect(accounts.length).toBeGreaterThan(1);
      mount();
      type(`收件箱：${accounts[1]!.email}`);
      press("Enter");
      expect(navStore.getState()).toMatchObject({ view: "inbox", accountId: accounts[1]!.id });
    });
  });

  it("shows a helpful empty state in a page with no match", async () => {
    mount();
    type("外观主题");
    press("Enter");
    type("zzzz");
    expect((await screen.findAllByText(/没有匹配/)).length).toBeGreaterThan(0);
  });

  it("closes on an outside click", async () => {
    mount();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(navStore.getState().overlay).toBeNull());
  });
});
