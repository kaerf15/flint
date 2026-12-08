import type { Provider, ServerConfig } from "@flint/core";
import { Checkbox, Input } from "../../ui";
import styles from "./onboarding.module.css";

type Props = { server: ServerConfig; onChange: (s: ServerConfig) => void; provider?: Provider };

const num = (v: string): number => (v.trim() === "" ? 0 : Number(v));

/** Server connection fields: IMAP + SMTP for standard mail, or a single Exchange EWS endpoint for EWS. */
export function ServerFields({ server: s, onChange, provider = "imap" }: Props) {
  const set = (p: Partial<ServerConfig>) => onChange({ ...s, ...p });
  if (provider === "ews") {
    return (
      <div className={styles.step} role="group" aria-label="Exchange EWS 服务器设置">
        <div className={styles.grid3}>
          <label className={styles.field}>
            <span className={`t-label ${styles.label}`}>Exchange 服务器 / EWS 地址</span>
            <Input
              value={s.imapHost}
              spellCheck={false}
              placeholder="webmail.company.com"
              onChange={(e) => set({ imapHost: e.target.value, smtpHost: e.target.value })}
            />
          </label>
          <label className={styles.field}>
            <span className={`t-label ${styles.label}`}>端口</span>
            <Input
              inputMode="numeric"
              aria-label="EWS 端口"
              value={s.imapPort || ""}
              onChange={(e) => {
                const port = num(e.target.value);
                set({ imapPort: port, smtpPort: port });
              }}
            />
          </label>
          <Checkbox label="HTTPS" checked={s.imapSecure} onChange={(v) => set({ imapSecure: v, smtpSecure: v })} />
        </div>
        <label className={styles.field}>
          <span className={`t-label ${styles.label}`}>用户名</span>
          <Input value={s.username} spellCheck={false} placeholder="通常为邮箱地址，也支持 DOMAIN\user" onChange={(e) => set({ username: e.target.value })} />
        </label>
      </div>
    );
  }
  return (
    <div className={styles.step} role="group" aria-label="服务器设置">
      <div className={styles.grid3}>
        <label className={styles.field}><span className={`t-label ${styles.label}`}>IMAP 服务器</span><Input value={s.imapHost} spellCheck={false} onChange={(e) => set({ imapHost: e.target.value })} /></label>
        <label className={styles.field}><span className={`t-label ${styles.label}`}>端口</span><Input inputMode="numeric" aria-label="IMAP 端口" value={s.imapPort || ""} onChange={(e) => set({ imapPort: num(e.target.value) })} /></label>
        <Checkbox label={<>SSL<span className="sr-only">（IMAP）</span></>} checked={s.imapSecure} onChange={(v) => set({ imapSecure: v })} />
      </div>
      <div className={styles.grid3}>
        <label className={styles.field}><span className={`t-label ${styles.label}`}>SMTP 服务器</span><Input value={s.smtpHost} spellCheck={false} onChange={(e) => set({ smtpHost: e.target.value })} /></label>
        <label className={styles.field}><span className={`t-label ${styles.label}`}>端口</span><Input inputMode="numeric" aria-label="SMTP 端口" value={s.smtpPort || ""} onChange={(e) => set({ smtpPort: num(e.target.value) })} /></label>
        <Checkbox label={<>SSL<span className="sr-only">（SMTP）</span></>} checked={s.smtpSecure} onChange={(v) => set({ smtpSecure: v })} />
      </div>
      <label className={styles.field}><span className={`t-label ${styles.label}`}>用户名</span><Input value={s.username} spellCheck={false} placeholder="通常为你的邮箱地址" onChange={(e) => set({ username: e.target.value })} /></label>
    </div>
  );
}
