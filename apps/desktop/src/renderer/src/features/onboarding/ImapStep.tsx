import { useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { Account, ServerConfig } from "@flint/core";
import { flint } from "../../lib/api";
import { openExternal } from "../../lib/host";
import { Button, Input } from "../../ui";
import { EMPTY_EWS_SERVER, EMPTY_SERVER, connectionProblems, describeServer, toInput, validateForm, type FormErrors } from "./imapFlow";
import { PROTON_BRIDGE_HINT, type ProviderPreset } from "./providers";
import { ServerFields } from "./ServerFields";
import styles from "./onboarding.module.css";

type Detect = { kind: "idle" } | { kind: "checking" } | { kind: "found" } | { kind: "missing" };

type Props = {
  preset: ProviderPreset;
  onDone: (a: Account) => void;
  /** Re-entering a password for an existing account: address, name and servers are fixed. */
  reauth?: Account;
};

export function ImapStep({ preset, onDone, reauth }: Props) {
  const [email, setEmail] = useState(reauth?.email ?? "");
  const [name, setName] = useState(reauth?.name ?? "");
  const [password, setPassword] = useState("");
  // Presets with fixed servers (Exmail, QQ, 163, 126, Microsoft 365, Gmail) show them right away; the username follows the address.
  const [server, setServer] = useState<ServerConfig | null>(reauth ?? (preset.servers ? preset.servers("") : null));
  const [detect, setDetect] = useState<Detect>(preset.servers && !reauth ? { kind: "found" } : { kind: "idle" });
  const [editServers, setEditServers] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState<"testing" | "adding" | null>(null);
  const [synced, setSynced] = useState<string | null>(null);
  const [bridge, setBridge] = useState(false);
  const [detectedProvider, setDetectedProvider] = useState<Account["provider"]>(reauth?.provider ?? preset.provider);
  const touched = useRef(false);
  const seq = useRef(0);

  const onEmailChange = (nextEmail: string) => {
    setEmail(nextEmail);
    setErrors((x) => ({ ...x, email: undefined }));
    if (!reauth && preset.servers && !touched.current) {
      setServer(preset.servers(nextEmail.trim()));
      setDetect({ kind: "found" });
    }
  };

  const lookup = async (address: string) => {
    const trimmed = address.trim();
    if (reauth || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return;
    if (preset.servers) {
      if (!touched.current) setServer(preset.servers(trimmed));
      setDetect({ kind: "found" });
      return;
    }
    const emptyForPreset = () => (preset.provider === "ews" ? EMPTY_EWS_SERVER : EMPTY_SERVER);
    const id = ++seq.current;
    setDetect({ kind: "checking" });
    try {
      const found = await flint.autoconfig(trimmed);
      if (id !== seq.current) return;
      const usable = found && (preset.provider !== "ews" || found.provider === "ews");
      if (usable && !touched.current) {
        const provider = preset.provider === "ews" ? "ews" : (found.provider ?? preset.provider);
        setDetectedProvider(provider);
        setServer(found);
        setBridge(found.hint === "proton_bridge");
        setDetect({ kind: "found" });
      } else if (!usable) {
        setServer((s) => s ?? { ...emptyForPreset(), username: trimmed });
        setDetect({ kind: "missing" });
        setEditServers(true);
      }
    } catch {
      if (id !== seq.current) return;
      setServer((s) => s ?? { ...emptyForPreset(), username: trimmed });
      setDetect({ kind: "missing" });
      setEditServers(true);
    }
  };

  const changeServer = (s: ServerConfig) => {
    touched.current = true;
    setServer(s);
  };

  const connect = async () => {
    const activeProvider = reauth?.provider ?? detectedProvider;
    const form = { email, name, password, server };
    const found = validateForm(form, activeProvider);
    setErrors(found);
    setProblems([]);
    if (Object.keys(found).length > 0) {
      if (found.server) setEditServers(true);
      return;
    }
    const input = toInput(form, activeProvider);
    setBusy("testing");
    try {
      const result = await flint.testConnection(input);
      const bad = connectionProblems(result, input.server ?? null, activeProvider);
      if (bad.length > 0) {
        setProblems(bad);
        return;
      }
      setBusy("adding");
      const account = await flint.addAccount(input);
      setSynced(account.email);
      onDone(account);
    } catch (err) {
      setProblems([err instanceof Error && err.message ? err.message : "无法连接，请检查所填信息后重试。"]);
    } finally {
      setBusy(null);
    }
  };

  if (synced) {
    return <div className={styles.wait} role="status"><span className={styles.pulse} aria-hidden /><span>正在同步 {synced} 的邮件</span></div>;
  }

  const emailLocked = reauth !== undefined;
  const activeProvider = reauth?.provider ?? detectedProvider;
  return (
    <form className={styles.step} onSubmit={(e) => { e.preventDefault(); void connect(); }} noValidate>
      <p className={styles.hint}>{bridge ? PROTON_BRIDGE_HINT : preset.passwordHint}</p>
      {preset.helpUrl ? (
        <div><Button variant="ghost" size="sm" icon={<ExternalLink size={14} strokeWidth={1.5} />} onClick={() => openExternal(preset.helpUrl!)}>{preset.helpLabel ?? "打开"}</Button></div>
      ) : null}
      <label className={styles.field}>
        <span className={`t-label ${styles.label}`}>邮箱地址</span>
        <Input type="email" autoComplete="email" value={email} readOnly={emailLocked} invalid={!!errors.email} placeholder="you@example.com" onChange={(e) => onEmailChange(e.target.value)} onBlur={() => void lookup(email)} />
        {errors.email ? <span role="alert" className={styles.err}>{errors.email}</span> : null}
      </label>
      <label className={styles.field}>
        <span className={`t-label ${styles.label}`}>姓名</span>
        <Input autoComplete="name" value={name} invalid={!!errors.name} placeholder="显示给他人的发件人姓名" onChange={(e) => setName(e.target.value)} />
        {errors.name ? <span role="alert" className={styles.err}>{errors.name}</span> : null}
      </label>
      <label className={styles.field}>
        <span className={`t-label ${styles.label}`}>{preset.id === "gmail" ? "应用专用密码" : activeProvider === "ews" ? "邮箱密码" : "授权码 / 密码"}</span>
        <Input type="password" autoComplete="current-password" value={password} invalid={!!errors.password} onChange={(e) => setPassword(e.target.value)} />
        {errors.password ? <span role="alert" className={styles.err}>{errors.password}</span> : null}
      </label>

      <div aria-live="polite">
        {detect.kind === "checking" ? <span className={styles.muted}>正在查找你的邮件服务器…</span> : null}
        {server && (reauth || detect.kind === "found") ? (
          <div className={styles.detected}>
            <span className={styles.ok}>{reauth ? "使用已保存的服务器" : "已找到服务器"}</span>
            <span className={styles.mono}>{describeServer(server, activeProvider)}</span>
          </div>
        ) : null}
        {detect.kind === "missing" ? <span className={styles.err}>未能找到此邮箱地址对应的服务器，请在下方手动输入。</span> : null}
      </div>
      {errors.server ? <span role="alert" className={styles.err}>{errors.server}</span> : null}

      {!reauth ? (
        <>
          <Button variant="ghost" size="sm" className={styles.disclosure} aria-expanded={editServers} onClick={() => { setEditServers((v) => !v); setServer((s) => s ?? { ...(activeProvider === "ews" ? EMPTY_EWS_SERVER : EMPTY_SERVER), username: email.trim() }); }}>
            {editServers ? "隐藏服务器设置" : "编辑服务器设置"}
          </Button>
          {editServers && server ? <ServerFields server={server} provider={activeProvider} onChange={changeServer} /> : null}
        </>
      ) : null}

      {problems.length > 0 ? (
        <div role="alert" className={styles.problems}>{problems.map((p) => <span key={p} className={styles.err}>{p}</span>)}</div>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" variant="accent" disabled={busy !== null}>
          {busy === "testing" ? "正在检查服务器…" : busy === "adding" ? "正在添加…" : "连接"}
        </Button>
      </div>
    </form>
  );
}
