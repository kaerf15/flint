import { describe, expect, it, vi } from "vitest";
import { buildMenuTemplate } from "./menu-template";

type Item = { label?: string; role?: string; accelerator?: string; visible?: boolean; click?: (...a: unknown[]) => void };

describe("menu template: undo, print and zoom", () => {
  const sub = (i: number, send = vi.fn()) => buildMenuTemplate({ isMac: true, isDev: false, send })[i]?.submenu as Item[];

  it("sends Undo to the renderer instead of the native undo role, even from the keystroke", () => {
    const send = vi.fn();
    const edit = sub(2, send);
    expect(edit.some((i) => i.role === "undo")).toBe(false);
    const undo = edit.find((i) => i.label === "撤销")!;
    expect(undo.accelerator).toBe("CmdOrCtrl+Z");
    undo.click?.({}, undefined, { triggeredByAccelerator: true });
    expect(send).toHaveBeenCalledWith("undo");
  });

  it("puts Print in the File menu", () => {
    const send = vi.fn();
    const print = sub(1, send).find((i) => i.label === "打印…")!;
    expect(print.accelerator).toBe("CmdOrCtrl+P");
    print.click?.({}, undefined, {});
    expect(send).toHaveBeenCalledWith("print");
  });

  it("sends zoom to the renderer's Text size instead of the native zoom roles, with a hidden Cmd+= twin", () => {
    const send = vi.fn();
    const view = sub(3, send);
    expect(view.some((i) => i.role === "zoomIn" || i.role === "zoomOut" || i.role === "resetZoom")).toBe(false);
    const byAccel = (a: string) => view.find((i) => i.accelerator === a)!;
    expect(byAccel("CmdOrCtrl+=").visible).toBe(false);
    for (const [accel, action] of [["CmdOrCtrl+0", "text-size:reset"], ["CmdOrCtrl+Plus", "text-size:bigger"], ["CmdOrCtrl+=", "text-size:bigger"], ["CmdOrCtrl+-", "text-size:smaller"]]) {
      byAccel(accel!).click?.({}, undefined, { triggeredByAccelerator: true });
      expect(send).toHaveBeenLastCalledWith(action);
    }
  });
});
