import { useCallback, useEffect, useMemo, useState } from "react";
import { Minus, Plus } from "lucide-react";
import clsx from "clsx";
import type { Folder, Rule } from "@flint/core";
import { flint } from "../../lib/api";
import { useApp } from "../../state/AppContext";
import { Button, Checkbox, useToast } from "../../ui";
import { RuleModal } from "./RuleModal";
import styles from "./settings.module.css";

type BlockedSender = Awaited<ReturnType<typeof flint.listBlocked>>[number];

const FIELD_LABEL: Record<string, string> = {
  from: "发件人",
  to: "收件人",
  cc: "抄送",
  any_recipient: "任意收件人",
  list_id: "邮件列表",
  subject: "主题",
  body: "正文",
  has_attachment: "包含附件",
};

const OP_LABEL: Record<string, string> = {
  contains: "包含",
  equals: "等于",
  ends_with: "结尾为",
  matches: "匹配",
};

const CATEGORY_LABEL: Record<string, string> = {
  people: "联系人",
  notifications: "通知",
  newsletters: "订阅邮件",
};

function describeConditions(rule: Rule): string {
  if (rule.conditions.length === 0) return rule.name;
  const joiner = rule.match === "any" ? " 或 " : " 且 ";
  return rule.conditions
    .map((c) => {
      const field = FIELD_LABEL[c.field] ?? c.field;
      if (c.field === "has_attachment" || c.op === "is_true") return field;
      return `${field} ${OP_LABEL[c.op] ?? "包含"} “${c.value}”`;
    })
    .join(joiner);
}

function describeActions(rule: Rule, foldersByPath: Map<string, Folder>): string {
  return rule.actions
    .map((a) => {
      switch (a.type) {
        case "move": {
          const f = foldersByPath.get(a.folderPath);
          const name = f?.role === "inbox" ? "收件箱" : f?.role === "archive" ? "归档" : f?.role === "trash" ? "已删除" : f?.role === "spam" ? "垃圾箱" : f?.name ?? a.folderPath;
          return `移动邮件到 ${name}`;
        }
        case "pin": return "标记星标";
        case "mark_read": return "标记为已读";
        case "trash": return "删除邮件";
        case "archive": return "归档";
        case "category": return `归类为${CATEGORY_LABEL[a.category] ?? a.category}`;
        case "mute": return "静音会话";
        case "notify": return a.enabled ? "发送新邮件提醒" : "关闭新邮件提醒";
        default: return "";
      }
    })
    .filter(Boolean)
    .join("，");
}

export function RulesTab() {
  const { accounts, sidebar } = useApp();
  const toast = useToast();
  const [accountId, setAccountId] = useState<string>(() => accounts[0]?.id ?? "");
  const [rules, setRules] = useState<Rule[]>([]);
  const [blocked, setBlocked] = useState<BlockedSender[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<Rule | undefined>(undefined);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (accounts.length === 0) {
      if (accountId) setAccountId("");
    } else if (!accounts.some((a) => a.id === accountId)) {
      setAccountId(accounts[0]!.id);
    }
  }, [accounts, accountId]);

  const loadRules = useCallback(async () => {
    try {
      const [list, blockedList] = await Promise.all([
        flint.listRules(),
        flint.listBlocked().catch(() => [] as BlockedSender[]),
      ]);
      setRules(list);
      setBlocked(blockedList);
    } catch {
      toast.show({ message: "无法加载规则列表。", level: "error" });
    }
  }, [toast]);

  const unblock = async (pattern: string) => {
    try {
      await flint.unblockSender(pattern);
      setBlocked((prev) => prev.filter((b) => b.pattern !== pattern));
      toast.show({ message: `已取消屏蔽 ${pattern}` });
    } catch {
      toast.show({ message: "取消屏蔽失败。", level: "error" });
    }
  };

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const accountFolders = useMemo(() => {
    const acct = sidebar?.accounts.find((a) => a.account.id === accountId);
    return acct?.folders ?? sidebar?.accounts[0]?.folders ?? [];
  }, [sidebar, accountId]);

  const foldersByPath = useMemo(() => {
    const map = new Map<string, Folder>();
    for (const a of sidebar?.accounts ?? []) {
      for (const f of a.folders) map.set(f.path, f);
    }
    return map;
  }, [sidebar]);

  const visibleRules = useMemo(
    () => rules.filter((r) => !accountId || r.accountId === null || r.accountId === accountId),
    [rules, accountId],
  );

  const selected = visibleRules.find((r) => r.id === selectedId) ?? null;

  const toggleEnabled = async (rule: Rule, enabled: boolean) => {
    try {
      await flint.saveRule({ ...rule, enabled });
      await loadRules();
    } catch {
      toast.show({ message: "更新规则状态失败。", level: "error" });
    }
  };

  const removeSelected = async () => {
    if (!selected) return;
    try {
      await flint.deleteRule(selected.id);
      setSelectedId(null);
      toast.show({ message: "已删除规则" });
      await loadRules();
    } catch {
      toast.show({ message: "删除规则失败。", level: "error" });
    }
  };

  const applyNow = async () => {
    setApplying(true);
    try {
      const res = await flint.applyRules(selected?.id);
      toast.show({
        message: res.changed > 0 ? `已应用规则，共处理 ${res.changed} 个会话` : "当前收件箱中没有匹配的邮件",
      });
    } catch {
      toast.show({ message: "应用规则失败，请重试。", level: "error" });
    } finally {
      setApplying(false);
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

      <div className={styles.rulesTableWrap}>
        <div className={styles.rulesHead}>
          <span>启用</span>
          <span>条件</span>
          <span>操作</span>
        </div>
        <div className={styles.rulesBody}>
          {visibleRules.length === 0 ? (
            <div className={styles.rulesEmpty}>暂无规则，点击左下角 “+” 新建收信规则</div>
          ) : (
            visibleRules.map((rule) => (
              <div
                key={rule.id}
                className={clsx(styles.ruleRow, selected?.id === rule.id && styles.ruleRowOn)}
                onClick={() => setSelectedId(rule.id)}
                onDoubleClick={() => {
                  setEditingRule(rule);
                  setModalOpen(true);
                }}
              >
                <div onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={rule.enabled}
                    onChange={(on) => void toggleEnabled(rule, on)}
                    ariaLabel={`启用规则 ${rule.name}`}
                  />
                </div>
                <span>{describeConditions(rule)}</span>
                <span>{describeActions(rule, foldersByPath)}</span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className={styles.rulesFoot}>
        <div className={styles.rulesFootLeft}>
          <button
            type="button"
            className={styles.squareBtn}
            aria-label="添加规则"
            onClick={() => {
              setEditingRule(undefined);
              setModalOpen(true);
            }}
          >
            <Plus size={15} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className={styles.squareBtn}
            aria-label="删除规则"
            disabled={!selected}
            onClick={() => void removeSelected()}
          >
            <Minus size={15} strokeWidth={1.8} />
          </button>
        </div>
        <div className={styles.inlineRow}>
          <Button
            variant="ghost"
            disabled={applying || visibleRules.length === 0}
            onClick={() => void applyNow()}
          >
            {applying ? "正在应用…" : selected ? "应用此规则到收件箱" : "全部应用到收件箱"}
          </Button>
          <Button
            variant="ghost"
            disabled={!selected}
            onClick={() => {
              if (!selected) return;
              setEditingRule(selected);
              setModalOpen(true);
            }}
          >
            编辑…
          </Button>
        </div>
      </div>

      <div className={styles.blockedSection}>
        <div className={styles.blockedHeader}>
          <span className={styles.blockedTitle}>已屏蔽发件人</span>
          <span className={styles.mutedNote}>屏蔽后来自这些地址或域名的邮件将自动移至已删除，取消屏蔽会恢复近 30 天的邮件</span>
        </div>
        {blocked.length === 0 ? (
          <div className={styles.blockedEmpty}>暂无已屏蔽的发件人</div>
        ) : (
          <div className={styles.blockedList}>
            {blocked.map((b) => (
              <div key={b.pattern} className={styles.blockedItem}>
                <span className={styles.blockedPattern}>{b.pattern}</span>
                <Button variant="ghost" onClick={() => void unblock(b.pattern)}>取消屏蔽</Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <RuleModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        accountId={accountId || null}
        folders={accountFolders}
        rule={editingRule}
        onSaved={() => void loadRules()}
      />
    </div>
  );
}
