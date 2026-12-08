import { useEffect, useMemo, useState, type JSX } from "react";
import { Check, Plus, Search } from "lucide-react";
import clsx from "clsx";
import type { Address, Contact } from "@flint/core";
import { flint } from "../../lib/api";
import { Avatar } from "../../ui/Avatar";
import { Button } from "../../ui/Button";
import { Popover } from "../../ui/Popover";
import { mergeAddresses, removeAddress } from "./recipients";
import styles from "./RecipientField.module.css";

type Props = {
  label: string;
  value: Address[];
  onChange: (next: Address[]) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** Foxmail-style contact directory popover for picking one or more recipients into To / Cc / Bcc. */
export function ContactPickerPopover({ label, value, onChange, open, onOpenChange }: Props): JSX.Element {
  const [query, setQuery] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    let alive = true;
    setLoading(true);
    const t = setTimeout(() => {
      flint.listContacts(query.trim(), 2000).then(
        (list) => {
          if (!alive) return;
          const sorted = query.trim()
            ? list
            : [...list].sort((a, b) => b.score - a.score || (a.name || a.email).localeCompare(b.name || b.email));
          setContacts(sorted);
          setLoading(false);
        },
        () => {
          if (!alive) return;
          setContacts([]);
          setLoading(false);
        },
      );
    }, query ? 80 : 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [open, query]);

  const selectedSet = useMemo(() => new Set(value.map((a) => a.address.toLowerCase())), [value]);

  const toggle = (c: Contact) => {
    const email = c.email.toLowerCase();
    if (selectedSet.has(email)) {
      onChange(removeAddress(value, c.email));
    } else {
      onChange(mergeAddresses(value, [{ name: c.name, address: c.email }]));
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      placement="bottom-end"
      label={`从联系人选择${label}`}
      className={styles.pickerPopover}
      trigger={
        <button
          type="button"
          className={clsx(styles.pickerBtn, open && styles.pickerBtnOn)}
          aria-label={`从联系人选择${label}`}
          title="从联系人选择"
          onMouseDown={(e) => e.preventDefault()}
        >
          <Plus size={14} strokeWidth={1.8} />
        </button>
      }
    >
      {(close) => (
        <div className={styles.picker} onClick={(e) => e.stopPropagation()}>
          <div className={styles.pickerSearch}>
            <Search size={13} strokeWidth={1.7} className={styles.pickerSearchIcon} aria-hidden />
            <input
              type="text"
              className={styles.pickerInput}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索姓名或邮箱…"
              aria-label="搜索联系人"
              autoFocus
            />
          </div>
          <div className={styles.pickerList} role="listbox" aria-multiselectable="true" aria-label="联系人列表">
            {loading && contacts.length === 0 ? (
              <div className={styles.pickerEmpty}>正在加载联系人…</div>
            ) : contacts.length === 0 ? (
              <div className={styles.pickerEmpty}>{query.trim() ? "没有匹配的联系人" : "暂无联系人"}</div>
            ) : (
              contacts.map((c) => {
                const checked = selectedSet.has(c.email.toLowerCase());
                return (
                  <button
                    key={c.email}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    className={clsx(styles.pickerRow, checked && styles.pickerRowOn)}
                    onClick={() => toggle(c)}
                  >
                    <span className={clsx(styles.pickerCheck, checked && styles.pickerCheckOn)} aria-hidden>
                      {checked ? <Check size={11} strokeWidth={2.5} /> : null}
                    </span>
                    <Avatar address={c.email} name={c.name} size={24} />
                    <div className={styles.pickerText}>
                      <span className={styles.pickerName}>{c.name || c.email}</span>
                      {c.name ? <span className={clsx("t-data", styles.pickerEmail)}>{c.email}</span> : null}
                    </div>
                  </button>
                );
              })
            )}
          </div>
          <div className={styles.pickerFoot}>
            <span className={clsx("t-data", styles.pickerCount)}>已选 {value.length} 人</span>
            <Button variant="ghost" size="sm" onClick={close}>完成</Button>
          </div>
        </div>
      )}
    </Popover>
  );
}
