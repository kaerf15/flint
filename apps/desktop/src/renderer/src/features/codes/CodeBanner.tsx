import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import clsx from "clsx";
import type { CodeBadge } from "@flint/core/types";
import { Button } from "../../ui";
import { copyCode } from "./copyCode";
import { minutesLeft, useLiveCode } from "./useLiveCode";
import styles from "./Codes.module.css";

/** The verification code found in a message, shown above its body with a Copy button. Hidden once it expires. */
export function CodeBanner({ badge }: { badge: CodeBadge | undefined }) {
  const live = useLiveCode(badge);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!live) return null;
  const { badge: b, now } = live;
  const copy = async () => {
    if (!(await copyCode(b.code))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  const left = minutesLeft(b.expiresAt, now);
  return (
    <section className={styles.banner} aria-label="验证码">
      <div className={styles.bannerText}>
        <span className={clsx("t-label", styles.label)}>验证码 · {b.service}</span>
        <span className={styles.big} data-testid="code-value">{b.code}</span>
      </div>
      <div className={styles.bannerSide}>
        <span className={clsx("t-data", styles.expiry)}>{b.used ? "已使用 · " : ""}{left} 分钟后过期</span>
        <Button variant="accent" size="sm" icon={copied ? <Check size={14} strokeWidth={1.5} /> : <Copy size={14} strokeWidth={1.5} />} onClick={() => void copy()}>
          {copied ? "已复制" : "复制"}
        </Button>
      </div>
    </section>
  );
}
