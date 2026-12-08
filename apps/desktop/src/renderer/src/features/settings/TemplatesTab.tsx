import { useCallback, useEffect, useState } from "react";
import { Minus, Plus } from "lucide-react";
import clsx from "clsx";
import type { Template } from "@flint/core";
import { flint } from "../../lib/api";
import { Button, Input, useToast } from "../../ui";
import { RichEditor } from "./editor/RichEditor";
import styles from "./settings.module.css";

export function TemplatesTab() {
  const toast = useToast();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selectedId, setSelectedId] = useState<number | "new" | null>(null);
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [html, setHtml] = useState("");
  const [editorKey, setEditorKey] = useState(0);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = await flint.listTemplates();
      setTemplates(list);
      return list;
    } catch {
      toast.show({ message: "无法加载模板列表。", level: "error" });
      return [] as Template[];
    }
  }, [toast]);

  useEffect(() => {
    void load().then((list) => {
      if (list.length > 0) setSelectedId((cur) => (cur === null ? list[0]!.id : cur));
    });
  }, [load]);

  const selected = typeof selectedId === "number" ? templates.find((t) => t.id === selectedId) ?? null : null;

  useEffect(() => {
    if (selectedId === "new") {
      setName("");
      setSubject("");
      setHtml("");
      setEditorKey((k) => k + 1);
      return;
    }
    if (selected) {
      setName(selected.name);
      setSubject(selected.subject);
      setHtml(selected.html);
      setEditorKey((k) => k + 1);
    }
  }, [selectedId, selected?.id]);

  const startNew = () => {
    setSelectedId("new");
  };

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.show({ message: "请输入模板名称。", level: "error" });
      return;
    }
    setSaving(true);
    try {
      const saved = await flint.saveTemplate({
        ...(selected ? { id: selected.id } : {}),
        name: trimmed,
        subject: subject.trim(),
        html,
      });
      await load();
      setSelectedId(saved.id);
      toast.show({ message: selected ? "模板已更新" : "模板已创建" });
    } catch {
      toast.show({ message: "保存模板失败，请重试。", level: "error" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!selected) return;
    try {
      await flint.deleteTemplate(selected.id);
      const next = await load();
      setSelectedId(next[0]?.id ?? null);
      toast.show({ message: "已删除模板" });
    } catch {
      toast.show({ message: "删除模板失败。", level: "error" });
    }
  };

  const editing = selectedId === "new" || selected !== null;

  return (
    <div className={styles.panel}>
      <div className={styles.accountSplit}>
        <div className={styles.accountListCol}>
          <div className={styles.accountList} role="listbox" aria-label="邮件模板列表">
            {templates.map((t) => (
              <button
                key={t.id}
                type="button"
                role="option"
                aria-selected={selectedId === t.id}
                className={clsx(styles.accountItem, selectedId === t.id && styles.accountItemOn)}
                onClick={() => setSelectedId(t.id)}
              >
                {t.name}
              </button>
            ))}
          </div>
          <div className={styles.listFoot}>
            <button type="button" className={styles.squareBtn} aria-label="新建模板" onClick={startNew}>
              <Plus size={15} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className={styles.squareBtn}
              aria-label="删除模板"
              disabled={!selected}
              onClick={() => void remove()}
            >
              <Minus size={15} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <div className={styles.accountDetail}>
          {editing ? (
            <>
              <div className={styles.detailGrid}>
                <label className={styles.detailLabel} htmlFor="template-name">模板名称：</label>
                <Input
                  id="template-name"
                  value={name}
                  placeholder="例如：周报模板"
                  onChange={(e) => setName(e.target.value)}
                />
                <label className={styles.detailLabel} htmlFor="template-subject">默认主题：</label>
                <Input
                  id="template-subject"
                  value={subject}
                  placeholder="可选：插入模板时自动填入主题"
                  onChange={(e) => setSubject(e.target.value)}
                />
              </div>
              <div className={styles.sigBox}>
                <RichEditor
                  key={`${String(selectedId)}:${editorKey}`}
                  initial={html}
                  onChange={setHtml}
                  label="模板正文"
                  placeholder="在此输入模板正文内容…"
                />
                <div className={styles.sigFoot}>
                  <span className={styles.mutedNote}>可在写邮件时通过模板菜单或命令面板快速插入</span>
                  <Button variant="accent" disabled={saving} onClick={() => void save()}>
                    {saving ? "保存中…" : "保存"}
                  </Button>
                </div>
              </div>
            </>
          ) : (
            <div className={styles.rulesEmpty}>暂无邮件模板，点击左下角 “+” 新建常用模板</div>
          )}
        </div>
      </div>
    </div>
  );
}
