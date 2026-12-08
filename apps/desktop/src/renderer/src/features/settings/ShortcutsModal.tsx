import { useEffect, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import clsx from "clsx";
import {
  DEFAULT_CUSTOM_SHORTCUTS,
  formatShortcutLabel,
  getCustomShortcuts,
  setCustomShortcuts,
  type CustomShortcutMap,
  type ShortcutActionId,
} from "../../lib/customShortcuts";
import { describeEvent, detectMac } from "../../lib/shortcuts";
import { setSingleKeyShortcuts, singleKeyShortcutsOn } from "../../shell/useGlobalShortcuts";
import { Button, Checkbox, Dialog } from "../../ui";
import styles from "./settings.module.css";

const ROWS: { id: ShortcutActionId; label: string }[] = [
  { id: "fetchMail", label: "收取新邮件：" },
  { id: "sendMail", label: "发送邮件：" },
  { id: "composeMail", label: "新建邮件：" },
  { id: "prevAccount", label: "上一个账户：" },
  { id: "nextAccount", label: "下一个账户：" },
];

const MODIFIER_ONLY = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "OS"]);

type Props = {
  open: boolean;
  onClose: () => void;
};

export function ShortcutsModal({ open, onClose }: Props) {
  const [draft, setDraft] = useState<CustomShortcutMap>(() => getCustomShortcuts());
  const [recording, setRecording] = useState<ShortcutActionId | null>(null);
  const [gmailKeys, setGmailKeys] = useState<boolean>(() => singleKeyShortcutsOn());
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(getCustomShortcuts());
    setGmailKeys(singleKeyShortcutsOn());
    setRecording(null);
    setHint(null);
  }, [open]);

  const handleRecordKeyDown = (id: ShortcutActionId, e: KeyboardEvent<HTMLButtonElement>) => {
    if (recording !== id) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setRecording(id);
        setHint(null);
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();

    if (e.key === "Escape") {
      setRecording(null);
      setHint(null);
      return;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      setDraft((prev) => ({ ...prev, [id]: "" }));
      setRecording(null);
      setHint(null);
      return;
    }
    if (MODIFIER_ONLY.has(e.key)) return;

    const isMac = detectMac();
    const hasModifier = (isMac ? e.metaKey : e.ctrlKey) || e.altKey || e.ctrlKey;
    if (!hasModifier) {
      setHint("请配合 ⌘ / ⌥ / ⌃ 修饰键使用。");
      return;
    }
    const combo = describeEvent(e.nativeEvent, isMac);
    const conflict = ROWS.find((r) => r.id !== id && draft[r.id] === combo);
    setDraft((prev) => {
      const next: CustomShortcutMap = { ...prev, [id]: combo };
      if (conflict) next[conflict.id] = "";
      return next;
    });
    setRecording(null);
    setHint(conflict ? `已与「${conflict.label.replace("：", "")}」解除原绑定。` : null);
  };

  const restoreDefaults = () => {
    setDraft({ ...DEFAULT_CUSTOM_SHORTCUTS });
    setGmailKeys(false);
    setRecording(null);
    setHint(null);
  };

  const confirm = () => {
    setCustomShortcuts(draft);
    setSingleKeyShortcuts(gmailKeys);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="快捷键设置"
      width={480}
      footer={
        <div className={styles.shortcutFooter}>
          <Button variant="ghost" onClick={restoreDefaults}>恢复默认设置</Button>
          <Button variant="accent" onClick={confirm}>确定</Button>
        </div>
      }
    >
      <div className={styles.shortcutList}>
        {ROWS.map((row) => {
          const isRec = recording === row.id;
          const combo = draft[row.id];
          const display = formatShortcutLabel(combo);
          return (
            <div key={row.id} className={styles.shortcutRow}>
              <span className={styles.shortcutLabel}>{row.label}</span>
              <div className={clsx(styles.shortcutPillWrap, isRec && styles.shortcutPillActive)}>
                <button
                  type="button"
                  className={styles.shortcutPillBtn}
                  aria-label={`${row.label.replace("：", "")}快捷键`}
                  onClick={() => {
                    setRecording(isRec ? null : row.id);
                    setHint(null);
                  }}
                  onBlur={() => {
                    if (isRec) setRecording(null);
                  }}
                  onKeyDown={(e) => handleRecordKeyDown(row.id, e)}
                >
                  {isRec ? (
                    <span className={styles.shortcutPlaceholder}>请按下快捷键…</span>
                  ) : display ? (
                    <span className={styles.shortcutText}>{display}</span>
                  ) : (
                    <span className={styles.shortcutPlaceholder}>点击设置快捷键</span>
                  )}
                </button>
                {combo ? (
                  <button
                    type="button"
                    className={styles.shortcutClear}
                    aria-label={`清除${row.label.replace("：", "")}快捷键`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDraft((prev) => ({ ...prev, [row.id]: "" }));
                      setRecording(null);
                    }}
                  >
                    <X size={11} strokeWidth={2.4} />
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}

        <div className={styles.shortcutRow}>
          <span className={styles.shortcutLabel}>键盘：</span>
          <label className={styles.checkRow}>
            <Checkbox
              checked={gmailKeys}
              onChange={(on) => setGmailKeys(on)}
              ariaLabel="使用 Gmail 快捷键"
            />
            <span>使用 Gmail 快捷键</span>
          </label>
        </div>

        {hint ? <p className={styles.shortcutHint}>{hint}</p> : null}
      </div>
    </Dialog>
  );
}
