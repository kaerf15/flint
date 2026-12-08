import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { flint } from "../../lib/api";
import { ToastProvider } from "../../ui/Toast";
import { Composer, restoreFocus } from "./Composer";
import { openComposer, resetComposerStore, useComposers } from "./composerStore";

function Host() {
  const list = useComposers();
  return <>{list.map((c) => <Composer key={c.id} entry={c} hidden={false} />)}</>;
}

afterEach(() => resetComposerStore());

describe("Composer Escape", () => {
  it("closes from the page, not only from inside the editor", async () => {
    render(<ToastProvider><Host /></ToastProvider>);
    act(() => openComposer({ mode: "new" }));
    await screen.findByLabelText("主题");
    expect(screen.getByRole("dialog", { name: "写邮件" })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("dialog", { name: "写邮件" })).toBeNull();
  });
  it("closes from inside the composer even when background Chinese thread list or contacts list is mounted", async () => {
    render(
      <ToastProvider>
        <div role="listbox" aria-label="会话列表" />
        <div role="listbox" aria-label="联系人" />
        <Host />
      </ToastProvider>,
    );
    act(() => openComposer({ mode: "new" }));
    const subject = await screen.findByLabelText("主题");
    act(() => subject.focus());
    fireEvent.keyDown(subject, { key: "Escape" });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("dialog", { name: "写邮件" })).toBeNull();
  });
});

describe("Composer focus", () => {
  it("returns focus to what had it before the composer opened", async () => {
    render(<ToastProvider><button type="button">写邮件</button><Host /></ToastProvider>);
    const opener = screen.getByRole("button", { name: "写邮件" });
    opener.focus();
    act(() => openComposer({ mode: "new" }));
    await screen.findByLabelText("主题");
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "收件人" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭并保存草稿" }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("dialog", { name: "写邮件" })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("falls back to the thread list when the opener is gone", () => {
    render(<div role="listbox" aria-label="Conversations" tabIndex={-1} />);
    const gone = document.createElement("button");
    restoreFocus(gone);
    expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Conversations" }));
  });
});

describe("Composer save to drafts", () => {
  it("keeps an otherwise untouched draft after explicitly clicking 保存至草稿箱", async () => {
    const deleteSpy = vi.spyOn(flint, "deleteDraft");
    try {
      render(<ToastProvider><Host /></ToastProvider>);
      act(() => openComposer({ mode: "new" }));
      await screen.findByLabelText("主题");

      fireEvent.click(screen.getByRole("button", { name: "更多" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "保存至草稿箱" }));
      await act(async () => { await Promise.resolve(); });

      fireEvent.click(screen.getByRole("button", { name: "关闭并保存草稿" }));
      await act(async () => { await Promise.resolve(); });

      expect(screen.queryByRole("dialog", { name: "写邮件" })).toBeNull();
      expect(deleteSpy).not.toHaveBeenCalled();
    } finally {
      deleteSpy.mockRestore();
    }
  });
});
