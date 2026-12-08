import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import clsx from "clsx";
import type { Account, ServerConfig } from "@flint/core";
import { errorText, flint } from "../../lib/api";
import { useApp } from "../../state/AppContext";
import { Avatar, Button, Checkbox, Dialog, Input, useToast } from "../../ui";
import { EMPTY_EWS_SERVER } from "../onboarding/imapFlow";
import { PROVIDERS, type ProviderPreset } from "../onboarding/providers";
import { cropToSquare } from "./cropImage";
import styles from "./settings.module.css";

const EMPTY_SERVER: ServerConfig = {
  imapHost: "", imapPort: 993, imapSecure: true,
  smtpHost: "", smtpPort: 465, smtpSecure: true, username: "",
};

const parsePortInput = (v: string): number => (v.trim() === "" ? 0 : Number(v) || 0);

function AccountServerFields({
  provider,
  server,
  emailFallback,
  onChange,
}: {
  provider: Account["provider"];
  server: ServerConfig;
  emailFallback?: string;
  onChange: (patch: Partial<ServerConfig>) => void;
}) {
  if (provider === "ews") {
    return (
      <div className={styles.formStack}>
        <div className={styles.formRow2}>
          <label className={styles.formRow}>
            <span className={styles.formLabel}>Exchange 服务器 / EWS 地址</span>
            <Input
              value={server.imapHost}
              placeholder="webmail.company.com"
              onChange={(e) => onChange({ imapHost: e.target.value, smtpHost: e.target.value })}
            />
          </label>
          <label className={styles.formRow}>
            <span className={styles.formLabel}>端口</span>
            <Input
              type="number"
              value={server.imapPort || ""}
              placeholder="443"
              onChange={(e) => {
                const port = parsePortInput(e.target.value);
                onChange({ imapPort: port, smtpPort: port });
              }}
            />
          </label>
        </div>
        <label className={styles.formRow}>
          <span className={styles.formLabel}>登录用户名（默认同邮箱，支持 DOMAIN\user）</span>
          <Input
            value={server.username}
            placeholder={emailFallback || "name@company.com"}
            onChange={(e) => onChange({ username: e.target.value })}
          />
        </label>
        <label className={styles.checkRow}>
          <Checkbox checked={server.imapSecure} onChange={(on) => onChange({ imapSecure: on, smtpSecure: on })} ariaLabel="使用 HTTPS" />
          <span>使用 HTTPS</span>
        </label>
      </div>
    );
  }
  return (
    <div className={styles.formStack}>
      <div className={styles.formRow2}>
        <label className={styles.formRow}>
          <span className={styles.formLabel}>IMAP 服务器</span>
          <Input value={server.imapHost} onChange={(e) => onChange({ imapHost: e.target.value })} />
        </label>
        <label className={styles.formRow}>
          <span className={styles.formLabel}>端口</span>
          <Input type="number" value={server.imapPort || ""} placeholder="993" onChange={(e) => onChange({ imapPort: parsePortInput(e.target.value) })} />
        </label>
      </div>
      <label className={styles.checkRow}>
        <Checkbox checked={server.imapSecure} onChange={(on) => onChange({ imapSecure: on })} ariaLabel="IMAP 使用 SSL/TLS" />
        <span>IMAP 使用 SSL/TLS</span>
      </label>
      <div className={styles.formRow2}>
        <label className={styles.formRow}>
          <span className={styles.formLabel}>SMTP 服务器</span>
          <Input value={server.smtpHost} onChange={(e) => onChange({ smtpHost: e.target.value })} />
        </label>
        <label className={styles.formRow}>
          <span className={styles.formLabel}>端口</span>
          <Input type="number" value={server.smtpPort || ""} placeholder="465" onChange={(e) => onChange({ smtpPort: parsePortInput(e.target.value) })} />
        </label>
      </div>
      <label className={styles.checkRow}>
        <Checkbox checked={server.smtpSecure} onChange={(on) => onChange({ smtpSecure: on })} ariaLabel="SMTP 使用 SSL/TLS" />
        <span>SMTP 使用 SSL/TLS</span>
      </label>
    </div>
  );
}

function parseReauthAccountId(section?: string): string | null {
  if (!section) return null;
  const parts = section.split("/");
  return parts[0] === "accounts" && parts[1] && parts[2] === "reauth" ? parts[1] : null;
}

export function AccountsTab({ section }: { section?: string }) {
  const { accounts, refreshAccounts } = useApp();
  const toast = useToast();
  const [selectedId, setSelectedId] = useState<string>(() => parseReauthAccountId(section) ?? accounts[0]?.id ?? "");
  const [senderName, setSenderName] = useState("");
  const [aliasesText, setAliasesText] = useState("");
  const [savingName, setSavingName] = useState(false);

  // Add Account modal state
  const [addOpen, setAddOpen] = useState(false);
  const [pickedPreset, setPickedPreset] = useState<ProviderPreset | null>(null);
  const [addEmail, setAddEmail] = useState("");
  const [addPassword, setAddPassword] = useState("");
  const [addName, setAddName] = useState("");
  const [addServer, setAddServer] = useState<ServerConfig>(EMPTY_SERVER);
  const [addProvider, setAddProvider] = useState<Account["provider"]>("imap");
  const [showAddServer, setShowAddServer] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addOk, setAddOk] = useState<string | null>(null);
  const addServerTouched = useRef(false);

  // Advanced / Re-auth server dialog for selected account
  const [advOpen, setAdvOpen] = useState(false);
  const [advMode, setAdvMode] = useState<"advanced" | "reauth">("advanced");
  const [showAdvServer, setShowAdvServer] = useState(true);
  const [advServer, setAdvServer] = useState<ServerConfig | null>(null);
  const [advPassword, setAdvPassword] = useState("");
  const [advBusy, setAdvBusy] = useState(false);
  const [advError, setAdvError] = useState<string | null>(null);
  const lastReauthSection = useRef<string | undefined>(undefined);

  // Delete confirm dialog
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const selected: Account | null = accounts.find((a) => a.id === selectedId) ?? accounts[0] ?? null;

  useEffect(() => {
    if (selected) {
      setSelectedId(selected.id);
      setSenderName(selected.name);
      setAliasesText(selected.aliases.join(", "));
    }
  }, [selected?.id, selected?.name, selected?.aliases]);

  // Honor accounts/<id>/reauth deep link from AuthBanner by selecting the account and opening the credential modal.
  useEffect(() => {
    const reauthId = parseReauthAccountId(section);
    if (!reauthId || section === lastReauthSection.current) return;
    const target = accounts.find((a) => a.id === reauthId);
    if (!target) return;
    lastReauthSection.current = section;
    setSelectedId(target.id);
    setAdvMode("reauth");
    setShowAdvServer(false);
    setAdvServer({
      imapHost: target.imapHost,
      imapPort: target.imapPort,
      imapSecure: target.imapSecure,
      smtpHost: target.smtpHost,
      smtpPort: target.smtpPort,
      smtpSecure: target.smtpSecure,
      username: target.username,
    });
    setAdvPassword("");
    setAdvError(null);
    setAdvOpen(true);
  }, [section, accounts]);

  const saveSenderName = async () => {
    if (!selected || senderName.trim() === selected.name) return;
    setSavingName(true);
    try {
      await flint.updateAccount(selected.id, { name: senderName.trim() });
      await refreshAccounts();
      toast.show({ message: "发信名称已更新" });
    } catch {
      toast.show({ message: "更新发信名称失败。", level: "error" });
    } finally {
      setSavingName(false);
    }
  };

  const saveAliases = async () => {
    if (!selected) return;
    const next = aliasesText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.includes("@"));
    if (next.join(",") === selected.aliases.join(",")) return;
    try {
      await flint.updateAccount(selected.id, { aliases: next });
      await refreshAccounts();
      toast.show({ message: "发件别名已更新" });
    } catch {
      toast.show({ message: "更新发件别名失败，请检查邮箱格式。", level: "error" });
    }
  };

  const toggleAccountFlag = async (patch: { enabled?: boolean; showInUnified?: boolean }, label: string) => {
    if (!selected) return;
    try {
      await flint.updateAccount(selected.id, patch);
      await refreshAccounts();
      toast.show({ message: label });
    } catch {
      toast.show({ message: "更新账户设置失败。", level: "error" });
    }
  };

  const onAvatarPick = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = "";
    if (!file || !selected) return;
    try {
      const dataUrl = await cropToSquare(file);
      await flint.setAccountAvatar(selected.id, dataUrl);
      await refreshAccounts();
      toast.show({ message: "头像已更新" });
    } catch {
      toast.show({ message: "无法更新头像。", level: "error" });
    }
  };

  const openAdd = () => {
    setPickedPreset(null);
    setAddProvider("imap");
    setAddEmail("");
    setAddPassword("");
    setAddName("");
    setAddServer(EMPTY_SERVER);
    addServerTouched.current = false;
    setShowAddServer(false);
    setAddError(null);
    setAddOk(null);
    setAddOpen(true);
  };

  const choosePreset = (preset: ProviderPreset) => {
    setPickedPreset(preset);
    setAddProvider(preset.provider);
    addServerTouched.current = false;
    setAddServer(
      preset.servers
        ? preset.servers(addEmail.trim())
        : preset.provider === "ews"
          ? EMPTY_EWS_SERVER
          : EMPTY_SERVER,
    );
    setShowAddServer(preset.id === "other");
    setAddError(null);
    setAddOk(null);
  };

  const updateAddServer = (patch: Partial<ServerConfig>) => {
    addServerTouched.current = true;
    setAddServer((s) => ({ ...s, ...patch }));
  };

  const onAddEmailChange = (nextEmail: string) => {
    setAddEmail(nextEmail);
    if (pickedPreset?.servers && !addServerTouched.current) {
      setAddServer(pickedPreset.servers(nextEmail.trim()));
    }
  };

  const autoDetect = async (email: string) => {
    const trimmed = email.trim();
    if (!trimmed.includes("@") || addServerTouched.current) return;
    if (pickedPreset?.servers) {
      setAddServer(pickedPreset.servers(trimmed));
      return;
    }
    try {
      const cfg = await flint.autoconfig(trimmed);
      if (cfg && !addServerTouched.current) {
        if (pickedPreset?.provider === "ews" && cfg.provider !== "ews") {
          setShowAddServer(true);
          return;
        }
        const nextProvider = pickedPreset?.provider === "ews" ? "ews" : (cfg.provider ?? pickedPreset?.provider ?? "imap");
        setAddProvider(nextProvider);
        setAddServer({
          imapHost: cfg.imapHost,
          imapPort: cfg.imapPort,
          imapSecure: cfg.imapSecure,
          smtpHost: nextProvider === "ews" ? cfg.imapHost : cfg.smtpHost,
          smtpPort: nextProvider === "ews" ? cfg.imapPort : cfg.smtpPort,
          smtpSecure: nextProvider === "ews" ? cfg.imapSecure : cfg.smtpSecure,
          username: cfg.username || trimmed,
        });
      }
    } catch {
      // Keep manual or preset settings.
    }
  };

  const resolveServerForAdd = async (email: string): Promise<{ server: ServerConfig; provider: Account["provider"] }> => {
    if (pickedPreset?.servers && !addServerTouched.current) {
      const resolved = pickedPreset.servers(email);
      setAddServer(resolved);
      return { server: resolved, provider: pickedPreset.provider };
    }
    let provider = addProvider;
    const defaultPort = provider === "ews" ? (addServer.imapSecure ? 443 : 80) : 993;
    const imapPort = addServer.imapPort > 0 ? addServer.imapPort : defaultPort;
    const smtpPort = provider === "ews" ? imapPort : (addServer.smtpPort > 0 ? addServer.smtpPort : (addServer.smtpSecure ? 465 : 587));
    const base: ServerConfig = {
      ...addServer,
      imapPort,
      smtpPort,
      ...(provider === "ews" ? { smtpHost: addServer.smtpHost.trim() || addServer.imapHost.trim(), smtpSecure: addServer.imapSecure } : {}),
      username: addServer.username.trim() || email,
    };
    if (!base.imapHost || (provider !== "ews" && !base.smtpHost)) {
      try {
        const cfg = await flint.autoconfig(email);
        if (cfg && (pickedPreset?.provider !== "ews" || cfg.provider === "ews")) {
          provider = pickedPreset?.provider === "ews" ? "ews" : (cfg.provider ?? provider);
          setAddProvider(provider);
          const resolved: ServerConfig = {
            ...cfg,
            ...(provider === "ews" ? { smtpHost: cfg.imapHost, smtpPort: cfg.imapPort, smtpSecure: cfg.imapSecure } : {}),
            username: cfg.username || email,
          };
          setAddServer(resolved);
          return { server: resolved, provider };
        }
      } catch {
        // Keep current server fields.
      }
    }
    return { server: base, provider };
  };

  const testNewAccount = async () => {
    const email = addEmail.trim();
    if (!email || !addPassword) {
      setAddError(addProvider === "ews" ? "请填写邮箱地址和密码。" : "请填写邮箱地址和授权码。");
      return;
    }
    setAddBusy(true);
    setAddError(null);
    setAddOk(null);
    try {
      const { server, provider } = await resolveServerForAdd(email);
      const res = await flint.testConnection({
        email,
        name: addName.trim() || email.split("@")[0] || email,
        password: addPassword,
        provider,
        ...(server.imapHost ? { server } : {}),
      });
      if (res.imap === "ok" && res.smtp === "ok") {
        setAddOk(provider === "ews" ? "Exchange EWS 连接测试通过！" : "IMAP 和 SMTP 连接测试通过！");
      } else {
        setAddError(provider === "ews" ? `连接失败：${res.imap}` : `连接失败：IMAP(${res.imap}) / SMTP(${res.smtp})`);
      }
    } catch (e) {
      setAddError(errorText(e, "测试连接失败。"));
    } finally {
      setAddBusy(false);
    }
  };

  const submitAdd = async () => {
    const email = addEmail.trim();
    if (!email || !addPassword) {
      setAddError(addProvider === "ews" ? "请填写邮箱地址和密码。" : "请填写邮箱地址和授权码。");
      return;
    }
    setAddBusy(true);
    setAddError(null);
    try {
      const { server, provider } = await resolveServerForAdd(email);
      const created = await flint.addAccount({
        email,
        name: addName.trim() || email.split("@")[0] || email,
        provider,
        ...(server.imapHost ? { server } : {}),
        password: addPassword,
      });
      await refreshAccounts();
      setSelectedId(created.id);
      setAddOpen(false);
      toast.show({ message: `已添加账户 ${created.email}` });
    } catch (e) {
      setAddError(errorText(e, addProvider === "ews" ? "添加账户失败，请检查账号、密码及 Exchange 服务器设置。" : "添加账户失败，请检查账号、授权码及服务器设置。"));
    } finally {
      setAddBusy(false);
    }
  };

  const openAdvanced = () => {
    if (!selected) return;
    setAdvMode("advanced");
    setShowAdvServer(true);
    setAdvServer({
      imapHost: selected.imapHost,
      imapPort: selected.imapPort,
      imapSecure: selected.imapSecure,
      smtpHost: selected.smtpHost,
      smtpPort: selected.smtpPort,
      smtpSecure: selected.smtpSecure,
      username: selected.username,
    });
    setAdvPassword("");
    setAdvError(null);
    setAdvOpen(true);
  };

  const saveAdvanced = async () => {
    if (!selected || !advServer) return;
    if (advMode === "reauth" && !advPassword.trim()) {
      setAdvError(selected.provider === "ews" ? "请输入新的 Exchange 邮箱密码。" : "请输入新的授权码或密码。");
      return;
    }
    setAdvBusy(true);
    setAdvError(null);
    try {
      const ews = selected.provider === "ews";
      const imapPort = advServer.imapPort > 0 ? advServer.imapPort : (ews ? (advServer.imapSecure ? 443 : 80) : 993);
      const smtpPort = ews ? imapPort : (advServer.smtpPort > 0 ? advServer.smtpPort : (advServer.smtpSecure ? 465 : 587));
      await flint.updateAccount(selected.id, {
        ...advServer,
        imapPort,
        smtpPort,
        ...(advPassword.trim() ? { password: advPassword.trim() } : {}),
      });
      await refreshAccounts();
      setAdvOpen(false);
      toast.show({ message: advMode === "reauth" ? "已重新登录账户" : "服务器设置已保存" });
    } catch (e) {
      setAdvError(errorText(e, selected.provider === "ews" ? "保存失败，请检查邮箱密码及 Exchange 服务器设置。" : "保存失败，请检查授权码及服务器设置。"));
    } finally {
      setAdvBusy(false);
    }
  };

  const removeSelected = async () => {
    if (!selected) return;
    try {
      await flint.removeAccount(selected.id);
      setConfirmDelete(false);
      await refreshAccounts();
      toast.show({ message: `已移除账户 ${selected.email}` });
    } catch {
      toast.show({ message: "移除账户失败。", level: "error" });
    }
  };

  return (
    <div className={styles.panel}>
      <div className={styles.accountSplit}>
        <div className={styles.accountListCol}>
          <div className={styles.accountList} role="listbox" aria-label="已添加的邮箱账户">
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={selected?.id === a.id}
                className={clsx(styles.accountItem, selected?.id === a.id && styles.accountItemOn)}
                onClick={() => setSelectedId(a.id)}
              >
                {a.email}
              </button>
            ))}
          </div>
          <div className={styles.listFoot}>
            <button type="button" className={styles.squareBtn} aria-label="添加账户" onClick={openAdd}>
              <Plus size={15} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className={styles.squareBtn}
              aria-label="删除账户"
              disabled={!selected}
              onClick={() => setConfirmDelete(true)}
            >
              <Minus size={15} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <div className={styles.accountDetail}>
          {selected ? (
            <>
              <div className={styles.detailGrid}>
                <span className={styles.detailLabel}>头像：</span>
                <div className={styles.avatarBox}>
                  <Avatar address={selected.email} name={selected.name} accountId={selected.id} size={32} className={styles.accountBigAvatar} />
                  <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void onAvatarPick(e.target.files?.[0])} />
                  <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()}>更换头像</Button>
                </div>

                <label className={styles.detailLabel} htmlFor="account-sender-name">发信名称：</label>
                <Input
                  id="account-sender-name"
                  value={senderName}
                  onChange={(e) => setSenderName(e.target.value)}
                  onBlur={() => void saveSenderName()}
                  onKeyDown={(e) => { if (e.key === "Enter") void saveSenderName(); }}
                  disabled={savingName}
                />

                <span className={styles.detailLabel}>邮箱账户：</span>
                <span className="selectable">{selected.email}</span>

                <label className={styles.detailLabel} htmlFor="account-aliases">发件别名：</label>
                <Input
                  id="account-aliases"
                  value={aliasesText}
                  placeholder="多个别名用逗号分隔，例如 alias@example.com"
                  onChange={(e) => setAliasesText(e.target.value)}
                  onBlur={() => void saveAliases()}
                  onKeyDown={(e) => { if (e.key === "Enter") void saveAliases(); }}
                />

                <span className={styles.detailLabel}>账户选项：</span>
                <div className={styles.prefControls}>
                  <label className={styles.checkRow}>
                    <Checkbox
                      checked={selected.enabled}
                      onChange={(on) => void toggleAccountFlag({ enabled: on }, on ? "已启用账户同步" : "已暂停此账户同步")}
                      ariaLabel="启用此账户"
                    />
                    <span>启用此账户（同步与收发邮件）</span>
                  </label>
                  <label className={styles.checkRow}>
                    <Checkbox
                      checked={selected.showInUnified}
                      onChange={(on) => void toggleAccountFlag({ showInUnified: on }, on ? "已在全部收件箱中显示" : "已从全部收件箱隐藏")}
                      ariaLabel="在全部收件箱中显示"
                    />
                    <span>在「全部收件箱」中显示</span>
                  </label>
                </div>
              </div>

              <div className={styles.detailFoot}>
                <Button variant="ghost" onClick={openAdvanced}>高级…</Button>
              </div>
            </>
          ) : (
            <div className={styles.rulesEmpty}>暂无邮箱账户，点击左下角 “+” 添加</div>
          )}
        </div>
      </div>

      {/* Add Account Provider Picker & Form */}
      <Dialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title={pickedPreset ? `添加 ${pickedPreset.label}` : "添加账户"}
        width={420}
        footer={
          pickedPreset ? (
            <>
              <Button variant="ghost" onClick={() => setPickedPreset(null)}>返回</Button>
              <Button variant="ghost" disabled={addBusy} onClick={() => void testNewAccount()}>测试连接</Button>
              <Button variant="accent" disabled={addBusy} onClick={() => void submitAdd()}>{addBusy ? "连接中…" : "添加"}</Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setAddOpen(false)}>取消</Button>
          )
        }
      >
        {!pickedPreset ? (
          <div className={styles.providerList}>
            {PROVIDERS.map((p) => (
              <button key={p.id} type="button" className={styles.providerBtn} onClick={() => choosePreset(p)}>
                <span className={styles.providerBadge} style={{ background: p.color }}>{p.badge}</span>
                <span>{p.label}</span>
                <span className={styles.providerHint}>{p.hint}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className={styles.formStack}>
            <label className={styles.formRow}>
              <span className={styles.formLabel}>邮箱地址</span>
              <Input
                type="email"
                value={addEmail}
                placeholder="name@example.com"
                onChange={(e) => onAddEmailChange(e.target.value)}
                onBlur={() => { if (!pickedPreset.servers) void autoDetect(addEmail); }}
              />
            </label>
            <label className={styles.formRow}>
              <span className={styles.formLabel}>{addProvider === "ews" ? "邮箱密码" : "授权码 / 密码"}</span>
              <Input
                type="password"
                value={addPassword}
                placeholder={addProvider === "ews" ? "输入 Exchange 邮箱密码" : "输入客户端授权码或应用专用密码"}
                onChange={(e) => setAddPassword(e.target.value)}
              />
              {pickedPreset.passwordHint ? <p className={styles.formHint}>{pickedPreset.passwordHint}</p> : null}
            </label>
            <label className={styles.formRow}>
              <span className={styles.formLabel}>发信名称（可选）</span>
              <Input value={addName} placeholder="显示给收件人的名字" onChange={(e) => setAddName(e.target.value)} />
            </label>

            <div>
              <Button size="sm" variant="ghost" onClick={() => setShowAddServer((v) => !v)}>
                {showAddServer ? "隐藏服务器设置" : addProvider === "ews" ? "展开 Exchange EWS 服务器设置" : "展开 IMAP / SMTP 服务器设置"}
              </Button>
            </div>

            {showAddServer ? (
              <AccountServerFields
                provider={addProvider}
                server={addServer}
                emailFallback={addEmail.trim()}
                onChange={updateAddServer}
              />
            ) : null}

            {addOk ? <p className={styles.formOk}>{addOk}</p> : null}
            {addError ? <p className={styles.formError} role="alert">{addError}</p> : null}
          </div>
        )}
      </Dialog>

      {/* Advanced Server Settings & Re-auth Modal */}
      <Dialog
        open={advOpen && advServer !== null}
        onClose={() => setAdvOpen(false)}
        title={`${advMode === "reauth" ? "重新登录" : "高级服务器设置"} — ${selected?.email ?? ""}`}
        width={440}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAdvOpen(false)}>取消</Button>
            <Button variant="accent" disabled={advBusy} onClick={() => void saveAdvanced()}>
              {advBusy ? (advMode === "reauth" ? "连接中…" : "保存中…") : (advMode === "reauth" ? "登录" : "保存")}
            </Button>
          </>
        }
      >
        {advServer ? (
          <div className={styles.formStack}>
            {advMode === "reauth" ? (
              <label className={styles.formRow}>
                <span className={styles.formLabel}>{selected?.provider === "ews" ? "邮箱密码" : "授权码 / 密码"}</span>
                <Input
                  type="password"
                  autoFocus
                  value={advPassword}
                  placeholder={selected?.provider === "ews" ? "输入新的 Exchange 邮箱密码" : "输入新的客户端授权码或应用专用密码"}
                  onChange={(e) => setAdvPassword(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") void saveAdvanced(); }}
                />
              </label>
            ) : null}

            {advMode === "reauth" ? (
              <div>
                <Button size="sm" variant="ghost" onClick={() => setShowAdvServer((v) => !v)}>
                  {showAdvServer ? "隐藏服务器设置" : selected?.provider === "ews" ? "展开 Exchange EWS 服务器设置" : "展开 IMAP / SMTP 服务器设置"}
                </Button>
              </div>
            ) : null}

            {showAdvServer ? (
              <AccountServerFields
                provider={selected?.provider ?? "imap"}
                server={advServer}
                emailFallback={selected?.email}
                onChange={(patch) => setAdvServer((s) => (s ? { ...s, ...patch } : s))}
              />
            ) : null}

            {advMode !== "reauth" ? (
              <label className={styles.formRow}>
                <span className={styles.formLabel}>{selected?.provider === "ews" ? "更新邮箱密码（留空则保持不变）" : "更新授权码 / 密码（留空则保持不变）"}</span>
                <Input type="password" value={advPassword} placeholder={selected?.provider === "ews" ? "输入新的 Exchange 邮箱密码" : "输入新的客户端授权码"} onChange={(e) => setAdvPassword(e.target.value)} />
              </label>
            ) : null}

            {advError ? <p className={styles.formError} role="alert">{advError}</p> : null}
          </div>
        ) : null}
      </Dialog>

      {/* Delete Account Confirmation */}
      <Dialog
        open={confirmDelete && selected !== null}
        onClose={() => setConfirmDelete(false)}
        title={`移除账户 ${selected?.email ?? ""}？`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>取消</Button>
            <Button variant="danger" onClick={() => void removeSelected()}>移除</Button>
          </>
        }
      >
        <p className="t-body">移除后将停止同步此邮箱并清理本地缓存，服务器上的邮件不会被删除。</p>
      </Dialog>
    </div>
  );
}
