import type { Provider, ServerConfig } from "@flint/core";

export type ProviderId = "exmail" | "qq" | "netease-163" | "netease-126" | "exchange" | "microsoft" | "gmail" | "other";

export type ProviderPreset = {
  id: ProviderId;
  label: string;
  badge: string;
  color: string;
  hint: string;
  description: string;
  provider: Provider;
  /** Known servers for this preset. Null means detect them from the address (other IMAP). */
  servers: ((email: string) => ServerConfig) | null;
  /** Guidance shown beside the auth-code / password input. */
  passwordHint: string;
  helpUrl?: string;
  helpLabel?: string;
};

const cfg = (email: string, imapHost: string, smtpHost: string, smtpPort = 465, smtpSecure = true): ServerConfig => ({
  imapHost, imapPort: 993, imapSecure: true, smtpHost, smtpPort, smtpSecure, username: email,
});

function netease163Server(email: string): ServerConfig {
  const domain = email.trim().split("@")[1]?.toLowerCase() ?? "";
  if (domain === "vip.163.com") return cfg(email, "imap.vip.163.com", "smtp.vip.163.com");
  return cfg(email, "imap.163.com", "smtp.163.com");
}

function netease126Server(email: string): ServerConfig {
  const domain = email.trim().split("@")[1]?.toLowerCase() ?? "";
  if (domain === "vip.126.com") return cfg(email, "imap.vip.126.com", "smtp.vip.126.com");
  return cfg(email, "imap.126.com", "smtp.126.com");
}

/** Shown wherever Flint points at Proton Mail Bridge via autoconfig. */
export const PROTON_BRIDGE_HINT = "使用 Proton Mail Bridge 中的密码，而不是你的 Proton 账户密码。Bridge 必须在此电脑上保持运行。";

export const PROVIDERS: ProviderPreset[] = [
  {
    id: "exmail",
    label: "腾讯企业邮",
    badge: "企",
    color: "#1677ff",
    hint: "imap.exmail.qq.com",
    description: "imap.exmail.qq.com · 使用客户端专用密码登录。",
    provider: "imap",
    servers: (e) => cfg(e, "imap.exmail.qq.com", "smtp.exmail.qq.com"),
    passwordHint: "请填写客户端专用密码（如已开启微信安全登录，请在腾讯企业邮「设置 → 客户端设置」中生成）。",
  },
  {
    id: "qq",
    label: "QQ 邮箱",
    badge: "QQ",
    color: "#22a6f2",
    hint: "imap.qq.com",
    description: "imap.qq.com · 使用 16 位授权码登录（支持 qq.com / foxmail.com）。",
    provider: "imap",
    servers: (e) => cfg(e, "imap.qq.com", "smtp.qq.com"),
    passwordHint: "请在 QQ 邮箱「设置 → 账户 → POP3/IMAP/SMTP」中获取 16 位授权码填入（支持 qq.com / foxmail.com）。",
  },
  {
    id: "netease-163",
    label: "网易 163 邮箱",
    badge: "163",
    color: "#d93025",
    hint: "imap.163.com",
    description: "imap.163.com · 使用授权密码登录（兼容 vip.163.com）。",
    provider: "imap",
    servers: netease163Server,
    passwordHint: "请在网易 163 邮箱「设置 → POP3/SMTP/IMAP」中开启 IMAP/SMTP 服务并填写授权密码。",
  },
  {
    id: "netease-126",
    label: "网易 126 邮箱",
    badge: "126",
    color: "#1e9e68",
    hint: "imap.126.com",
    description: "imap.126.com · 使用授权密码登录（兼容 vip.126.com）。",
    provider: "imap",
    servers: netease126Server,
    passwordHint: "请在网易 126 邮箱「设置 → POP3/SMTP/IMAP」中开启 IMAP/SMTP 服务并填写授权密码。",
  },
  {
    id: "exchange",
    label: "Exchange 企业邮 (EWS)",
    badge: "EX",
    color: "#0f6cbd",
    hint: "EWS 自动发现",
    description: "直连公司自建 Microsoft Exchange Server（EWS + NTLM/Basic），无需开通 IMAP。",
    provider: "ews",
    servers: null,
    passwordHint: "请填写公司 Exchange 邮箱密码，Flint 会自动发现企业 EWS 服务器（如 webmail.xxx.com）。",
  },
  {
    id: "microsoft",
    label: "Microsoft 365 / Outlook",
    badge: "M",
    color: "#0078d4",
    hint: "outlook.office365.com",
    description: "outlook.office365.com · 使用应用密码登录。",
    provider: "imap",
    servers: (e) => cfg(e, "outlook.office365.com", "smtp.office365.com", 587, false),
    passwordHint: "请填写应用密码（需确保账户已开启 IMAP/SMTP 授权；部分个人 Outlook 或企业策略可能已停用基础密码登录）。",
  },
  {
    id: "gmail",
    label: "Gmail",
    badge: "G",
    color: "#ea4335",
    hint: "imap.gmail.com",
    description: "imap.gmail.com · 使用 16 位应用专用密码登录。",
    provider: "gmail",
    servers: (e) => cfg(e, "imap.gmail.com", "smtp.gmail.com"),
    passwordHint: "请在 Google 账户开启两步验证后，创建 16 位应用专用密码填入。",
    helpUrl: "https://myaccount.google.com/apppasswords",
    helpLabel: "创建应用专用密码",
  },
  {
    id: "other",
    label: "其它邮箱",
    badge: "@",
    color: "#64748b",
    hint: "IMAP / SMTP / EWS 自动检测",
    description: "支持 yeah.net、阿里企业邮、iCloud 等 IMAP / SMTP 或 Exchange EWS 邮箱，自动检测服务器。",
    provider: "imap",
    servers: null,
    passwordHint: "请输入此邮箱的授权码或密码，Flint 会根据邮箱地址自动检测邮件服务器。",
  },
];

export function presetById(id: ProviderId): ProviderPreset {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[PROVIDERS.length - 1]!;
}
