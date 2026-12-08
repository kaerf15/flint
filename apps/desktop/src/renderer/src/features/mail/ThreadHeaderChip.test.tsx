import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ThreadDetail } from "@flint/core";
import { ToastProvider } from "../../ui";
import { navStore } from "../../state/nav";
import { AppContext, type AppData } from "../../state/AppContext";
import { defaultSettings } from "../../mock/fixtures";
import { ThreadHeader } from "./Reader";
import { flint } from "../../lib/api";

const run = vi.fn();
vi.mock("../../state/useActions", () => ({ useThreadActions: () => ({ run }) }));
vi.mock("../../lib/api", () => ({ flint: { subscribe: vi.fn(() => () => {}), unsubscribe: vi.fn(), listThreads: vi.fn() } }));

const app = { settings: defaultSettings(), updateSettings: async () => defaultSettings(), accounts: [], refreshAccounts: () => undefined, sidebar: undefined, narrow: false, selfAddresses: [] } as unknown as AppData;
const thread = (category: ThreadDetail["category"]): ThreadDetail => ({ id: 9, accountId: "a1", subject: "Concierge request", category, pinned: false, muted: false, snoozedUntil: null, messages: [], draftIds: [] }) as unknown as ThreadDetail;
const show = (t: ThreadDetail) => render(<ToastProvider><AppContext.Provider value={app}><ThreadHeader thread={t} /></AppContext.Provider></ToastProvider>);

describe("star toggle in the thread header", () => {
  it("toggles star directly from the subject row", () => {
    navStore.setState({ view: "inbox" });
    run.mockClear();
    show(thread("people"));
    fireEvent.click(screen.getByRole("button", { name: /星标邮件/ }));
    expect(run).toHaveBeenCalledWith({ type: "pin", pinned: true }, [9]);
  });
});

describe("unsubscribe in the thread header", () => {
  const newsletter = {
    ...thread("newsletters"),
    messages: [{ id: 41, from: [{ name: "Weekly", address: "news@weekly.test" }], unsubscribe: { mailto: "mailto:leave@weekly.test", oneClick: false } }],
  } as unknown as ThreadDetail;

  it("says how it will unsubscribe before doing it", () => {
    navStore.setState({ view: "inbox" });
    show(newsletter);
    fireEvent.click(screen.getByRole("button", { name: "退订" }));
    expect(screen.getByRole("dialog", { name: "退订来自 Weekly 的邮件？" })).toBeTruthy();
    expect(screen.getByText("Flint 将通过你的账户向 leave@weekly.test 发送退订邮件。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(flint.unsubscribe).not.toHaveBeenCalled();
  });

  it("then offers to archive what they already sent", async () => {
    navStore.setState({ view: "inbox" });
    run.mockClear();
    vi.mocked(flint.unsubscribe).mockResolvedValue({ method: "mailto" });
    vi.mocked(flint.listThreads).mockResolvedValue({ items: [{ id: 9 }, { id: 12 }], bundles: [], nextCursor: null } as never);
    show(newsletter);
    fireEvent.click(screen.getByRole("button", { name: "退订" }));
    fireEvent.click(screen.getAllByRole("button", { name: "退订" }).at(-1)!);
    expect(flint.unsubscribe).toHaveBeenCalledWith(41);
    fireEvent.click(await screen.findByRole("button", { name: "同时归档这些邮件" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith({ type: "archive" }, [9, 12]));
    expect(flint.listThreads).toHaveBeenCalledWith({ view: "search", search: "from:news@weekly.test in:inbox", limit: 200 });
  });
});
