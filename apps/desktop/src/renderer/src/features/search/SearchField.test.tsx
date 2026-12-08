import { describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { navStore } from "../../state/nav";
import { SEARCH_DEBOUNCE_MS, SearchField } from "./SearchField";

describe("SearchField operator hints", () => {
  it("is a combobox that points at the active hint while hints show", () => {
    render(<SearchField />);
    const input = screen.getByRole("combobox", { name: "搜索邮件" });
    const list = screen.getByRole("listbox", { name: "搜索运算符" });
    const options = screen.getAllByRole("option");
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]!.id);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1]!.id);
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");
  });

  it("wraps through the visible hints only", () => {
    render(<SearchField />);
    const input = screen.getByRole("combobox", { name: "搜索邮件" });
    const options = screen.getAllByRole("option");
    for (let i = 0; i < options.length; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]!.id);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.getAttribute("aria-activedescendant")).toBe(options.at(-1)!.id);
  });

  it("drops the combobox role when no hint applies", () => {
    render(<SearchField />);
    const input = screen.getByRole("combobox", { name: "搜索邮件" });
    fireEvent.change(input, { target: { value: "quarterly report" } });
    const field = screen.getByRole("textbox", { name: "搜索邮件" });
    expect(field.getAttribute("aria-activedescendant")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("SearchField and the stored search", () => {
  it("takes a search set elsewhere and does not write the old text back", async () => {
    navStore.getState().setSearch("receipts");
    render(<SearchField />);
    act(() => navStore.getState().setSearch("receipts in:trash"));
    expect((screen.getByRole("textbox", { name: "搜索邮件" }) as HTMLInputElement).value).toBe("receipts in:trash");
    await act(() => new Promise((r) => setTimeout(r, SEARCH_DEBOUNCE_MS * 2)));
    expect(navStore.getState().search).toBe("receipts in:trash");
  });
});
