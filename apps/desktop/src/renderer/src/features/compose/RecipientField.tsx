import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type JSX, type KeyboardEvent, type ReactNode } from "react";
import { FloatingPortal, autoUpdate, flip, offset, shift, size, useFloating } from "@floating-ui/react";
import { X } from "lucide-react";
import clsx from "clsx";
import type { Address, Contact } from "@flint/core";
import { flint } from "../../lib/api";
import { Avatar } from "../../ui/Avatar";
import { ContactPickerPopover } from "./ContactPickerPopover";
import { mergeAddresses, parseAddressList, removeAddress } from "./recipients";
import styles from "./RecipientField.module.css";

type Props = {
  label: string;
  value: Address[];
  onChange: (next: Address[]) => void;
  placeholder?: string;
  autoFocus?: boolean;
  /** Controls at the right edge, such as the Cc and Bcc reveal buttons. */
  trailing?: ReactNode;
  invalid?: boolean;
  compact?: boolean;
};

const SUGGEST_DELAY_MS = 100;
const EDGE = 8;

/**
 * Suggestions float in a portal, so the reply dock's scroll box can't clip them. They open below the field and flip
 * above it near the bottom of the window, never taller than the room left.
 */
function useSuggestionLayer(open: boolean) {
  return useFloating({
    open,
    placement: "bottom-start",
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(4),
      flip({ padding: EDGE }),
      shift({ padding: EDGE }),
      size({
        padding: EDGE,
        apply: ({ availableHeight, elements }) => {
          elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
        },
      }),
    ],
  });
}

export function RecipientField({ label, value, onChange, placeholder, autoFocus, trailing, invalid, compact }: Props): JSX.Element {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [rawSuggestions, setRawSuggestions] = useState<Contact[]>([]);
  const [active, setActive] = useState(0);
  const [navigated, setNavigated] = useState(false);
  const [bad, setBad] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const valueRef = useRef(value);
  valueRef.current = value;
  const isEmptyQuery = text.trim() === "";
  const suggestions = useMemo(() => {
    const have = new Set(value.map((a) => a.address.toLowerCase()));
    return rawSuggestions.filter((c) => !have.has(c.email.toLowerCase())).slice(0, 8);
  }, [rawSuggestions, value]);
  const safeActive = suggestions.length > 0 ? Math.min(active, suggestions.length - 1) : 0;
  const listOpen = focused && !dismissed && !pickerOpen && suggestions.length > 0;
  const layer = useSuggestionLayer(listOpen);

  useEffect(() => {
    if (!focused || dismissed || pickerOpen) {
      setRawSuggestions([]);
      return;
    }
    const prefix = text.trim();
    if (/[<>]/.test(prefix)) {
      setRawSuggestions([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      const req = prefix.length === 0
        ? flint.listContacts("", 2000).then((list) =>
            [...list].sort((a, b) => b.score - a.score || (a.name || a.email).localeCompare(b.name || b.email)),
          )
        : flint.suggestContacts(prefix, 24);
      req.then(
        (list) => {
          if (!alive) return;
          setRawSuggestions(list);
          setActive(0);
          setNavigated(false);
        },
        () => alive && setRawSuggestions([]),
      );
    }, prefix.length === 0 ? 0 : SUGGEST_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [text, focused, dismissed, pickerOpen]);

  const add = (addresses: Address[]) => {
    if (addresses.length) onChange(mergeAddresses(valueRef.current, addresses));
  };

  /** Turns whatever is typed into chips. Returns true when the text was fully consumed. */
  const commit = (raw = text): boolean => {
    if (raw.trim() === "") return true;
    const { addresses, invalid: rest } = parseAddressList(raw);
    add(addresses);
    setText(rest.join(", "));
    setBad(rest.length > 0);
    setRawSuggestions([]);
    return rest.length === 0;
  };

  const pickSuggestion = (c: Contact) => {
    add([{ name: c.name, address: c.email }]);
    setText("");
    setNavigated(false);
    setBad(false);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const open = listOpen;
    if (e.key === "ArrowDown" && open) {
      e.preventDefault();
      setActive((i) => (navigated ? (i + 1) % suggestions.length : 0));
      setNavigated(true);
    } else if (e.key === "ArrowUp" && open) {
      e.preventDefault();
      setActive((i) => (navigated ? (i - 1 + suggestions.length) % suggestions.length : suggestions.length - 1));
      setNavigated(true);
    } else if (
      (e.key === "Enter" || e.key === "Tab") &&
      open &&
      ((text.trim() !== "" && !/@.+\./.test(text)) || (e.key === "Enter" && navigated))
    ) {
      e.preventDefault();
      pickSuggestion(suggestions[safeActive]!);
    } else if (e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === "Tab" && text.trim() !== "")) {
      if (text.trim() === "" && e.key !== "," && e.key !== ";") return;
      e.preventDefault();
      commit();
    } else if (e.key === "Backspace" && text === "" && value.length > 0) {
      e.preventDefault();
      onChange(value.slice(0, -1));
    } else if (e.key === "Escape" && open) {
      e.stopPropagation();
      setDismissed(true);
      setRawSuggestions([]);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text");
    if (!/[,;\n<]/.test(pasted)) return;
    const { addresses, invalid: rest } = parseAddressList(pasted);
    if (addresses.length === 0) return;
    e.preventDefault();
    add(addresses);
    setText(rest.join(", "));
    setBad(rest.length > 0);
  };

  return (
    <div className={clsx(styles.row, compact && styles.compact, (invalid || bad) && styles.invalid)} onClick={() => inputRef.current?.focus()}>
      <span className={clsx(styles.label, "t-body")}>{compact ? label : `${label}：`}</span>
      <div ref={layer.refs.setReference} className={styles.chips}>
        {value.map((a) => (
          <span key={a.address} className={styles.chip} title={a.address}>
            <Avatar address={a.address} name={a.name} size={16} />
            <span className={styles.chipText}>{a.name || a.address}</span>
            <button type="button" className={styles.remove} aria-label={`移除 ${a.name || a.address}`} onClick={(e) => { e.stopPropagation(); onChange(removeAddress(value, a.address)); }}>
              <X size={12} strokeWidth={1.5} />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          className={styles.input}
          value={text}
          autoFocus={autoFocus}
          placeholder={value.length === 0 ? placeholder : undefined}
          aria-label={label}
          aria-invalid={bad || invalid || undefined}
          role="combobox"
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={listOpen ? `${listId}-${safeActive}` : undefined}
          autoComplete="off"
          spellCheck={false}
          onFocus={() => { setFocused(true); setDismissed(false); }}
          onChange={(e) => { setText(e.target.value); setDismissed(false); setBad(false); }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => {
            if (text.trim() !== "") commit();
            setFocused(false);
            setRawSuggestions([]);
          }}
        />
        {listOpen ? (
          <FloatingPortal>
            <ul ref={layer.refs.setFloating} style={layer.floatingStyles} id={listId} role="listbox" aria-label={`${label}建议`} className={styles.list}>
              {isEmptyQuery ? <li className={styles.listHeader} role="presentation">常用联系人</li> : null}
              {suggestions.map((c, i) => (
                <li
                  key={c.email}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === safeActive && (navigated || !isEmptyQuery)}
                  className={clsx(styles.option, i === safeActive && (navigated || !isEmptyQuery) && styles.optionActive)}
                  onMouseDown={(e) => { e.preventDefault(); pickSuggestion(c); }}
                  onMouseMove={() => { setActive(i); setNavigated(true); }}
                >
                  <Avatar address={c.email} name={c.name} size={24} />
                  <span className={styles.optionName}>{c.name || c.email}</span>
                  {c.name ? <span className={clsx(styles.optionEmail, "t-data")}>{c.email}</span> : null}
                </li>
              ))}
            </ul>
          </FloatingPortal>
        ) : null}
      </div>
      <div className={styles.trailing} onClick={(e) => e.stopPropagation()}>
        <ContactPickerPopover label={label} value={value} onChange={onChange} open={pickerOpen} onOpenChange={setPickerOpen} />
        {trailing}
      </div>
    </div>
  );
}
