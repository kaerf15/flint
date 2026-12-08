import { useEffect, useState } from "react";
import { Minus, Plus } from "lucide-react";
import type { AccountId, Folder, Rule, RuleAction, RuleCondition } from "@flint/core";
import { flint } from "../../lib/api";
import { Button, Dialog, Input, useToast } from "../../ui";
import styles from "./settings.module.css";

type SimpleField = "from" | "to" | "subject";
type SimpleActionKind = "move" | "pin" | "mark_read" | "trash";

type CondDraft = {
  field: SimpleField;
  value: string;
  /** Preserves original advanced field/operator from rules created outside this simple editor unless the user changes field. */
  origField?: RuleCondition["field"];
  origOp?: RuleCondition["op"];
};

type Props = {
  open: boolean;
  onClose: () => void;
  accountId: AccountId | null;
  folders: Folder[];
  /** Existing rule to edit, or undefined to create a new rule. */
  rule?: Rule;
  /** Optional prefilled sender or subject when invoked from a message's "创建规则..." action. */
  prefill?: { field: SimpleField; value: string };
  onSaved?: (rule: Rule) => void;
};

function initialConditions(rule?: Rule, prefill?: { field: SimpleField; value: string }): CondDraft[] {
  if (rule && rule.conditions.length > 0) {
    return rule.conditions.map((c) => ({
      field: c.field === "to" || c.field === "subject" ? c.field : "from",
      value: c.value,
      origField: c.field,
      origOp: c.op,
    }));
  }
  if (prefill) return [{ field: prefill.field, value: prefill.value }];
  return [{ field: "from", value: "" }];
}

function initialAction(rule: Rule | undefined, folders: Folder[]): { kind: SimpleActionKind; folderPath: string } {
  const defaultPath = folders.find((f) => f.role === "inbox")?.path ?? folders[0]?.path ?? "INBOX";
  const first = rule?.actions[0];
  if (first?.type === "pin") return { kind: "pin", folderPath: defaultPath };
  if (first?.type === "mark_read") return { kind: "mark_read", folderPath: defaultPath };
  if (first?.type === "trash") return { kind: "trash", folderPath: defaultPath };
  if (first?.type === "move") return { kind: "move", folderPath: first.folderPath };
  return { kind: "move", folderPath: defaultPath };
}

export function RuleModal({ open, onClose, accountId, folders, rule, prefill, onSaved }: Props) {
  const toast = useToast();
  const [conditions, setConditions] = useState<CondDraft[]>(() => initialConditions(rule, prefill));
  const [actionKind, setActionKind] = useState<SimpleActionKind>(() => initialAction(rule, folders).kind);
  const [folderPath, setFolderPath] = useState<string>(() => initialAction(rule, folders).folderPath);
  const [scope, setScope] = useState<"account" | "all">(() => (rule ? (rule.accountId === null ? "all" : "account") : "account"));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setConditions(initialConditions(rule, prefill));
    const init = initialAction(rule, folders);
    setActionKind(init.kind);
    setFolderPath(init.folderPath);
    setScope(rule ? (rule.accountId === null ? "all" : "account") : "account");
    setError(null);
  }, [open, rule, prefill, folders]);

  const updateCond = (idx: number, patch: Partial<CondDraft>) => {
    setConditions((list) =>
      list.map((c, i) => {
        if (i !== idx) return c;
        const next = { ...c, ...patch };
        if (patch.field && patch.field !== c.field) {
          delete next.origField;
        }
        return next;
      }),
    );
  };

  const addCond = () => setConditions((list) => [...list, { field: "subject", value: "" }]);
  const removeCond = (idx: number) => setConditions((list) => (list.length > 1 ? list.filter((_, i) => i !== idx) : list));

  const save = async () => {
    const valid = conditions.filter((c) => c.value.trim() !== "");
    if (valid.length === 0) {
      setError("请至少填写一条匹配条件。");
      return;
    }
    if (actionKind === "move" && !folderPath) {
      setError("请选择要移动到的目标文件夹。");
      return;
    }

    const mappedConditions: RuleCondition[] = valid.map((c) => ({
      field: c.origField ?? c.field,
      op: c.origOp ?? "contains",
      value: c.value.trim(),
    }));

    const action: RuleAction =
      actionKind === "pin"
        ? { type: "pin" }
        : actionKind === "mark_read"
          ? { type: "mark_read" }
          : actionKind === "trash"
            ? { type: "trash" }
            : { type: "move", folderPath };
    const extraActions = rule ? rule.actions.slice(1) : [];

    const labelField = { from: "发件人", to: "收件人", subject: "主题" }[valid[0]!.field];
    const generatedName = `${labelField} 包含 ${valid[0]!.value.trim()}`.slice(0, 60);
    const wasAutoNamed = !rule?.name || /^(发件人|收件人|主题) 包含 /.test(rule.name);
    const autoName = wasAutoNamed ? generatedName : rule.name;

    setSaving(true);
    setError(null);
    try {
      const saved = await flint.saveRule({
        ...(rule ? { id: rule.id } : {}),
        name: autoName,
        enabled: rule ? rule.enabled : true,
        accountId: scope === "all" ? null : (rule?.accountId ?? accountId),
        match: rule?.match ?? "all",
        conditions: mappedConditions,
        actions: [action, ...extraActions],
        sortOrder: rule?.sortOrder ?? 0,
      });
      toast.show({ message: rule ? "规则已更新" : "已创建规则" });
      onSaved?.(saved);
      onClose();
    } catch (e) {
      setError((e as Error)?.message || "保存规则失败，请重试。");
    } finally {
      setSaving(false);
    }
  };

  const moveFolders = folders.filter((f) => f.role !== "drafts" && f.role !== "sent");

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="收到新邮件时，规则如下："
      width={540}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="accent" disabled={saving} onClick={() => void save()}>{saving ? "保存中…" : "好"}</Button>
        </>
      }
    >
      <div className={styles.ruleSection}>
        <p className={styles.ruleSectionTitle}>适用范围：</p>
        <div className={styles.condRow}>
          <select
            className={styles.select}
            aria-label="规则适用范围"
            value={scope}
            onChange={(e) => setScope(e.target.value as "account" | "all")}
          >
            <option value="account">仅当前邮箱账户</option>
            <option value="all">所有邮箱账户（全局）</option>
          </select>
        </div>
      </div>

      <div className={styles.ruleSection}>
        <p className={styles.ruleSectionTitle}>当符合下列所有条件：</p>
        {conditions.map((cond, idx) => (
          <div key={idx} className={styles.condRow}>
            <select
              className={styles.select}
              aria-label="条件字段"
              value={cond.field}
              onChange={(e) => updateCond(idx, { field: e.target.value as SimpleField })}
            >
              <option value="from">发件人</option>
              <option value="to">收件人</option>
              <option value="subject">主题</option>
            </select>
            <span className={styles.condWord}>包含</span>
            <Input
              value={cond.value}
              placeholder="输入关键词或邮箱地址"
              onChange={(e) => updateCond(idx, { value: e.target.value })}
              onKeyDown={(e) => { if (e.key === "Enter") void save(); }}
            />
            {conditions.length > 1 ? (
              <button type="button" className={styles.squareBtn} aria-label="移除条件" onClick={() => removeCond(idx)}>
                <Minus size={14} strokeWidth={1.8} />
              </button>
            ) : null}
            {idx === conditions.length - 1 ? (
              <button type="button" className={styles.squareBtn} aria-label="添加条件" onClick={addCond}>
                <Plus size={14} strokeWidth={1.8} />
              </button>
            ) : null}
          </div>
        ))}
      </div>

      <div className={styles.ruleSection}>
        <p className={styles.ruleSectionTitle}>执行下列操作：</p>
        <div className={styles.condRow}>
          <select
            className={styles.select}
            aria-label="执行操作"
            value={actionKind}
            onChange={(e) => setActionKind(e.target.value as SimpleActionKind)}
          >
            <option value="move">移动邮件</option>
            <option value="pin">标记星标</option>
            <option value="mark_read">标记为已读</option>
            <option value="trash">删除邮件</option>
          </select>
          {actionKind === "move" ? (
            <>
              <span className={styles.condWord}>到</span>
              <select
                className={`${styles.select} ${styles.selectGrow}`}
                aria-label="目标文件夹"
                value={folderPath}
                onChange={(e) => setFolderPath(e.target.value)}
              >
                {moveFolders.map((f) => (
                  <option key={f.id} value={f.path}>
                    {f.role === "inbox" ? "收件箱" : f.role === "archive" ? "归档" : f.role === "trash" ? "已删除" : f.role === "spam" ? "垃圾箱" : f.name}
                  </option>
                ))}
              </select>
            </>
          ) : null}
        </div>
        {error ? <p className={styles.formError} role="alert">{error}</p> : null}
      </div>
    </Dialog>
  );
}
