import { useCallback, useEffect, useState } from "react";
import type { Signature } from "@flint/core";
import { flint } from "../../lib/api";
import { useApp } from "../../state/AppContext";
import { Button, Checkbox, useToast } from "../../ui";
import { RichEditor } from "./editor/RichEditor";
import styles from "./settings.module.css";

export function SignaturesTab() {
  const { accounts, settings, updateSettings } = useApp();
  const toast = useToast();
  const [accountId, setAccountId] = useState<string>(() => accounts[0]?.id ?? "");
  const [signatures, setSignatures] = useState<Signature[]>([]);
  const [html, setHtml] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [currentSigId, setCurrentSigId] = useState<number | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (accounts.length === 0) {
      if (accountId) setAccountId("");
    } else if (!accounts.some((a) => a.id === accountId)) {
      setAccountId(accounts[0]!.id);
    }
  }, [accounts, accountId]);

  const load = useCallback(async () => {
    try {
      const list = await flint.listSignatures();
      setSignatures(list);
    } catch {
      toast.show({ message: "无法加载签名。", level: "error" });
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  // Sync editor state whenever selected account or loaded signatures change.
  useEffect(() => {
    if (!accountId) return;
    const pinnedNew = settings.compose.defaultSignatureByAccount[accountId];
    const pinnedReply = settings.compose.defaultReplySignatureByAccount?.[accountId];
    const pinnedId = typeof pinnedNew === "number" ? pinnedNew : typeof pinnedReply === "number" ? pinnedReply : null;
    const pinnedSig = pinnedId !== null ? signatures.find((s) => s.id === pinnedId) ?? null : null;
    const scoped = signatures.find((s) => s.accountIds.includes(accountId)) ?? null;
    const fallbackGlobal = scoped ? null : signatures.find((s) => s.accountIds.length === 0) ?? null;
    const match = pinnedSig ?? scoped ?? fallbackGlobal;
    // Never overwrite a shared global signature when multiple accounts exist; fork a per-account copy instead.
    const editableId =
      pinnedSig && pinnedSig.accountIds.includes(accountId)
        ? pinnedSig.id
        : scoped
          ? scoped.id
          : accounts.length <= 1
            ? (fallbackGlobal?.id ?? null)
            : null;
    setCurrentSigId(editableId);
    setHtml(match?.html ?? "");
    const explicitlyOff = pinnedNew === null && (pinnedReply === undefined || pinnedReply === null);
    setEnabled(!explicitlyOff && Boolean(pinnedSig || (match && (match.defaultNew || match.defaultReply))));
    setEditorKey((k) => k + 1);
  }, [accountId, signatures, accounts.length, settings.compose.defaultSignatureByAccount, settings.compose.defaultReplySignatureByAccount]);

  const save = async () => {
    if (!accountId) return;
    const account = accounts.find((a) => a.id === accountId);
    setSaving(true);
    try {
      const saved = await flint.saveSignature({
        ...(currentSigId ? { id: currentSigId } : {}),
        name: account ? `${account.email} 签名` : "默认签名",
        html,
        accountIds: [accountId],
        defaultNew: enabled,
        defaultReply: enabled,
      });
      await updateSettings({
        compose: {
          defaultSignatureByAccount: { [accountId]: enabled ? saved.id : null },
          defaultReplySignatureByAccount: { [accountId]: enabled ? saved.id : null },
        },
      });
      setCurrentSigId(saved.id);
      await load();
      toast.show({ message: "签名已保存" });
    } catch {
      toast.show({ message: "保存签名失败，请重试。", level: "error" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.panel}>
      <div className={styles.accountBar}>
        <span className={styles.accountBarLabel}>邮箱账户：</span>
        <select
          className={`${styles.select} ${styles.selectGrow}`}
          aria-label="选择邮箱账户"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.email}</option>
          ))}
        </select>
      </div>

      <div className={styles.sigBox}>
        <RichEditor
          key={`${accountId}:${editorKey}`}
          initial={html}
          onChange={setHtml}
          label="邮件签名正文"
          placeholder="在此输入邮件签名…"
        />
        <div className={styles.sigFoot}>
          <label className={styles.checkRow}>
            <Checkbox checked={enabled} onChange={setEnabled} ariaLabel="启用签名" />
            <span>启用签名</span>
          </label>
          <Button variant="accent" disabled={saving || !accountId} onClick={() => void save()}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </div>
      </div>
    </div>
  );
}
