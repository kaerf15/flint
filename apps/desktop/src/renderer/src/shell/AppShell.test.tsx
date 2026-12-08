import { afterEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "../App";
import { ToastProvider } from "../ui";
import { navStore } from "../state/nav";
import { listStore } from "../state/listStore";
import { shortcuts } from "../lib/shortcuts";
import { setSingleKeyShortcuts } from "./useGlobalShortcuts";

afterEach(() => {
  window.localStorage.clear();
  navStore.getState().go({ view: "inbox" });
});

describe("App shell with the mock API", () => {
  it("loads the sidebar and list, opens a thread and handles shortcuts", async () => {
    setSingleKeyShortcuts(true);
    render(<ToastProvider><App /></ToastProvider>);
    await screen.findByRole("navigation", { name: "邮箱" });
    // jsdom has no layout, so the virtual list paints no rows; the store still holds them.
    await waitFor(() => expect(listStore.getState().entries.length).toBeGreaterThan(0), { timeout: 5000 });

    const detach = shortcuts.attach(document);
    await act(async () => { fireEvent.keyDown(document.body, { key: "j" }); });
    await waitFor(() => expect(navStore.getState().openId).not.toBeNull());
    await waitFor(() => expect(document.querySelector("[data-reader-scroll] h1")).not.toBeNull(), { timeout: 5000 });

    await act(async () => { fireEvent.keyDown(document.body, { key: "k", ctrlKey: true }); });
    await screen.findByRole("combobox");
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); });
    await waitFor(() => expect(navStore.getState().overlay).toBeNull());

    await act(async () => { fireEvent.keyDown(document.body, { key: "?" }); });
    await screen.findByRole("dialog");
    navStore.getState().closeOverlay();

    await act(async () => { fireEvent.keyDown(document.body, { key: "g" }); });
    await act(async () => { fireEvent.keyDown(document.body, { key: "s" }); });
    expect(navStore.getState().view).toBe("sent");
    detach();
  }, 20000);

  it("announces view changes but not typing in search", async () => {
    render(<ToastProvider><App /></ToastProvider>);
    await screen.findByRole("navigation", { name: "邮箱" });
    // The shell's own live region; the reader's and the AI ones carry role or aria-atomic.
    const region = () => document.querySelector('.sr-only[aria-live="polite"]:not([role]):not([aria-atomic])')?.textContent ?? "";
    act(() => navStore.getState().go({ view: "sent" }));
    await waitFor(() => expect(region()).toBe("已发送"));
    act(() => {
      navStore.getState().openSearch();
      navStore.getState().setSearch("invoice");
    });
    await act(async () => {});
    expect(region()).toBe("已发送");
    act(() => navStore.getState().closeSearch());
    act(() => navStore.getState().go({ view: "inbox" }));
    await waitFor(() => expect(region()).toBe("收件箱"));
  }, 20000);
});
