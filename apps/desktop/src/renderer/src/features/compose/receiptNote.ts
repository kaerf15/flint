import type { Address, Settings } from "@flint/core";

type Input = {
  settings: Pick<Settings, "receipts" | "compose"> | undefined;
  recipients: Address[];
  selfAddresses: string[];
};

/**
 * Why this message cannot carry a read receipt, or null when it can. Shown inline in the
 * composer so the eye toggle never promises tracking that will not happen.
 */
export function receiptBlocker({ settings, recipients, selfAddresses }: Input): string | null {
  if (!settings) return null;
  if (!settings.receipts.enabled) return "设置中已关闭已读回执，因此此邮件不会被追踪。";
  if (settings.receipts.endpoint.trim() === "") return "已读回执需要在设置中配置回执地址，此邮件不会被追踪。";
  if (settings.compose.plainTextOnly) return "纯文本模式不支持已读回执，因此此邮件不会被追踪。";
  if (recipients.length > 0) {
    const self = new Set(selfAddresses.map((a) => a.toLowerCase()));
    if (recipients.every((r) => self.has(r.address.toLowerCase()))) return "所有收件人都是你自己，无需追踪。";
  }
  return null;
}
