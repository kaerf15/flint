import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { flint } from "../../lib/api";
import { defaultSettings } from "../../mock/fixtures";
import { AppContext, type AppData } from "../../state/AppContext";
import { ToastProvider } from "../../ui";
import { ContactsView } from "./ContactsView";

const app = {
  settings: defaultSettings(),
  accounts: [{ id: "a1", email: "me@gmail.com" }],
  selfAddresses: ["me@gmail.com"],
  sidebar: null,
  narrow: false,
} as unknown as AppData;

afterEach(() => vi.restoreAllMocks());

describe("ContactsView flat filter sidebar", () => {
  it("switches between all contacts and frequent contacts with accurate counts and ordering", async () => {
    vi.spyOn(flint, "listContacts").mockResolvedValue([
      { email: "alpha@example.com", name: "Alpha", score: 1 },
      { email: "beta@example.com", name: "Beta", score: 4 },
      { email: "gamma@example.com", name: "Gamma", score: 15 },
    ]);
    vi.spyOn(flint, "listThreads").mockResolvedValue({ items: [], nextCursor: null, bundles: [] });

    render(
      <ToastProvider>
        <AppContext.Provider value={app}>
          <ContactsView />
        </AppContext.Provider>
      </ToastProvider>,
    );

    expect(await screen.findByText("共 3 个联系人")).toBeTruthy();
    const allBtn = screen.getByRole("button", { name: /全部联系人/ });
    const freqBtn = screen.getByRole("button", { name: /常用联系人/ });
    expect(allBtn.textContent).toContain("3");
    expect(freqBtn.textContent).toContain("2");
    expect(screen.queryByText("me@gmail.com")).toBeNull();

    fireEvent.click(freqBtn);
    expect(await screen.findByText("共 2 个常用联系人")).toBeTruthy();

    const opts = screen.getAllByRole("option");
    expect(opts).toHaveLength(2);
    expect(opts[0]?.textContent).toContain("Gamma");
    expect(opts[1]?.textContent).toContain("Beta");
  });
});
