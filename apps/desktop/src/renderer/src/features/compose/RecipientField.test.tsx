import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Address } from "@flint/core";
import { flint } from "../../lib/api";
import { RecipientField } from "./RecipientField";

function Harness({ label = "抄送", initial = [] }: { label?: string; initial?: Address[] }) {
  const [value, setValue] = useState<Address[]>(initial);
  return <RecipientField label={label} value={value} onChange={setValue} />;
}

afterEach(() => vi.restoreAllMocks());

describe("RecipientField contact references", () => {
  it("shows frequent contacts on empty focus without accidentally selecting on Tab", async () => {
    vi.spyOn(flint, "listContacts").mockResolvedValue([
      { email: "low@corp.cn", name: "Low", score: 1 },
      { email: "top@corp.cn", name: "李明", score: 25 },
    ]);

    render(<Harness label="收件人" />);
    const input = screen.getByRole("combobox", { name: "收件人" });
    fireEvent.focus(input);

    expect(await screen.findByText("常用联系人")).toBeTruthy();
    const opts = screen.getAllByRole("option");
    expect(opts[0]?.textContent).toContain("李明");

    // Tab on empty text should NOT insert the first contact
    fireEvent.keyDown(input, { key: "Tab" });
    expect(screen.queryByRole("button", { name: "移除 李明" })).toBeNull();

    // Clicking the suggestion inserts it as a chip
    fireEvent.mouseDown(opts[0]!);
    expect(await screen.findByRole("button", { name: "移除 李明" })).toBeTruthy();
  });

  it("supports substring matching via suggestContacts when typing", async () => {
    vi.spyOn(flint, "listContacts").mockResolvedValue([]);
    const spy = vi.spyOn(flint, "suggestContacts").mockResolvedValue([
      { email: "liming@corp.cn", name: "李明", score: 12 },
    ]);

    render(<Harness label="收件人" />);
    const input = screen.getByRole("combobox", { name: "收件人" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "明" } });

    await waitFor(() => expect(spy).toHaveBeenCalledWith("明", 24), { timeout: 3000 });
    const opt = await screen.findByRole("option", { name: /李明/ });
    fireEvent.mouseDown(opt);
    expect(await screen.findByRole("button", { name: "移除 李明" })).toBeTruthy();
  });

  it("opens the + contact picker popover and toggles multiple contacts into To/Cc/Bcc", async () => {
    vi.spyOn(flint, "listContacts").mockResolvedValue([
      { email: "a@corp.cn", name: "张三", score: 10 },
      { email: "b@corp.cn", name: "王五", score: 5 },
    ]);

    render(<Harness label="抄送" />);
    fireEvent.click(screen.getByRole("button", { name: "从联系人选择抄送" }));

    const rowA = await screen.findByRole("option", { name: /张三/ });
    const rowB = screen.getByRole("option", { name: /王五/ });
    fireEvent.click(rowA);
    fireEvent.click(rowB);

    expect(rowA.getAttribute("aria-selected")).toBe("true");
    expect(rowB.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("已选 2 人")).toBeTruthy();

    // Clicking again removes the contact
    fireEvent.click(rowA);
    expect(rowA.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByText("已选 1 人")).toBeTruthy();

    // Closing the popover reveals the committed recipient chips
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(screen.queryByRole("button", { name: "移除 张三" })).toBeNull();
    expect(screen.getByRole("button", { name: "移除 王五" })).toBeTruthy();
  });
});
