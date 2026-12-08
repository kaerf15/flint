import { describe, expect, it, vi } from "vitest";
import type { ToastInput } from "../../ui";
import { blockSender, unsubscribeExplanation, unsubscribedMessage } from "./blockSender";

const setup = (block: () => Promise<void> = async () => undefined, unblock: () => Promise<void> = async () => undefined) => {
  const shown: ToastInput[] = [];
  const toast = { show: (t: ToastInput) => shown.push(t) };
  const api = { blockSender: vi.fn(block), unblockSender: vi.fn(unblock) };
  return { shown, toast, api };
};

describe("blockSender", () => {
  it("blocks, says where their mail goes, and Undo unblocks", async () => {
    const { shown, toast, api } = setup();
    expect(await blockSender(api, toast, "spam@x.com")).toBe(true);
    expect(api.blockSender).toHaveBeenCalledWith("spam@x.com");
    expect(shown[0]?.message).toBe("已屏蔽 spam@x.com，其邮件将自动移至“已删除”");
    expect(shown[0]?.action?.label).toBe("撤销");
    shown[0]?.action?.onClick();
    await vi.waitFor(() => expect(shown[1]?.message).toBe("已取消屏蔽 spam@x.com，相关邮件已恢复至收件箱"));
    expect(api.unblockSender).toHaveBeenCalledWith("spam@x.com");
  });

  it("shows an error when the block fails", async () => {
    const { shown, toast, api } = setup(async () => Promise.reject(new Error("offline")));
    expect(await blockSender(api, toast, "a@x.com")).toBe(false);
    expect(shown).toEqual([{ message: "无法屏蔽 a@x.com，请重试。", level: "error" }]);
  });

  it("shows an error when Undo fails", async () => {
    const { shown, toast, api } = setup(undefined, async () => Promise.reject(new Error("offline")));
    await blockSender(api, toast, "a@x.com");
    shown[0]?.action?.onClick();
    await vi.waitFor(() => expect(shown[1]).toEqual({ message: "无法取消屏蔽 a@x.com，请重试。", level: "error" }));
  });
});

describe("unsubscribe copy", () => {
  it("explains the method core will try first", () => {
    expect(unsubscribeExplanation({ url: "https://x.test/u", oneClick: true })).toMatch(/向发件人服务器请求退订/);
    expect(unsubscribeExplanation({ mailto: "mailto:leave@list.test?subject=unsubscribe", oneClick: false })).toBe(
      "Flint 将通过你的账户向 leave@list.test 发送退订邮件。",
    );
    expect(unsubscribeExplanation({ url: "https://x.test/u", oneClick: false })).toMatch(/打开发件人的退订页面/);
  });

  it("names what happened", () => {
    expect(unsubscribedMessage("browser")).toBe("已打开退订页面");
    expect(unsubscribedMessage("mailto")).toBe("已发送退订邮件");
    expect(unsubscribedMessage("one_click")).toBe("已退订");
  });
});
