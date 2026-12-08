import type { Signature } from "@flint/core";
import type { MenuItem } from "../../ui/Menu";
import type { SaveState } from "./autosave";
import { signaturesForAccount } from "./signature";
import type { Fields } from "./useComposerSession";

export const SAVE_LABEL: Record<SaveState, string> = { idle: "", saving: "正在保存", saved: "已保存", error: "保存失败" };

/** Opens the Send later picker from the composer and the docked reply. */
export const SEND_LATER_COMBO = "mod+shift+Enter";

export const RECEIPTS_ON = "已读回执已开启：收件人打开邮件时 Flint 将通知你";
export const RECEIPTS_OFF = "已读回执已关闭：Flint 不会追踪此邮件的打开状态";

/** The signature and discard items of the More menu. */
export function moreMenuItems(p: { fields: Fields; signatures: Signature[]; onSignature: (s: Signature | null) => void; onDiscard: () => void }): MenuItem[] {
  const sigs = signaturesForAccount(p.signatures, p.fields.accountId);
  return [
    { type: "label", label: "签名" },
    { id: "sig-none", label: "无", checked: p.fields.signatureId === null, onSelect: () => p.onSignature(null) },
    ...sigs.map((s) => ({ id: `sig${s.id}`, label: s.name, checked: p.fields.signatureId === s.id, onSelect: () => p.onSignature(s) })),
    { type: "separator" },
    { id: "discard", label: "丢弃草稿", danger: true, onSelect: p.onDiscard },
  ];
}
