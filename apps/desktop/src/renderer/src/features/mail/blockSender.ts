import type { FlintApi, MessageView } from "@flint/core";
import { listStore } from "../../state/listStore";
import type { ToastInput } from "../../ui";

type Notify = { show: (t: ToastInput) => unknown };

/**
 * Blocks a sender and says where their mail goes, with an Undo that unblocks them and restores recent mail.
 * Shared by the reader toolbar, the message ... menu and the person card. Resolves true when the block went through.
 */
export async function blockSender(api: Pick<FlintApi, "blockSender" | "unblockSender">, toast: Notify, address: string): Promise<boolean> {
  try {
    await api.blockSender(address);
    void listStore.getState().refresh();
  } catch {
    toast.show({ message: `无法屏蔽 ${address}，请重试。`, level: "error" });
    return false;
  }
  toast.show({
    message: `已屏蔽 ${address}，其邮件将自动移至“已删除”`,
    action: {
      label: "撤销",
      onClick: () =>
        void api.unblockSender(address).then(
          () => {
            void listStore.getState().refresh();
            toast.show({ message: `已取消屏蔽 ${address}，相关邮件已恢复至收件箱` });
          },
          () => toast.show({ message: `无法取消屏蔽 ${address}，请重试。`, level: "error" }),
        ),
    },
  });
  return true;
}

/** What Unsubscribe will do for this message, in the order core tries the methods (one-click, email, web page). */
export function unsubscribeExplanation(info: NonNullable<MessageView["unsubscribe"]>): string {
  if (info.oneClick && info.url) return "Flint 将向发件人服务器请求退订，无需打开网页，也不会发送邮件。";
  const to = info.mailto ? info.mailto.replace(/^mailto:/i, "").split("?")[0] : "";
  if (to) return `Flint 将通过你的账户向 ${to} 发送退订邮件。`;
  return "Flint 将在浏览器中打开发件人的退订页面，你可能需要在页面中确认。";
}

/** The toast after an unsubscribe went through. */
export function unsubscribedMessage(method: "one_click" | "mailto" | "browser"): string {
  return method === "browser" ? "已打开退订页面" : method === "mailto" ? "已发送退订邮件" : "已退订";
}
