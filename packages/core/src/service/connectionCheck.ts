import { MX_HOST_NAMES, mxHostOf } from "../mail/autoconfig";
import { openSmtp } from "../mail/bridgeSmtp";
import { createImapClient, describeConnectError, type MailAuth } from "../mail/connect";
import { EwsClient, resolveEwsUrl } from "../mail/ews";
import { resolveSystemProxyAsync } from "../mail/proxy";
import type { Provider, ServerConfig } from "../types";


export type ConnectionResult = { imap: "ok" | string; smtp: "ok" | string; provider?: Provider; /** The SMTP encryption mode that worked, when it differs from the one asked for (Bridge STARTTLS). */ smtpSecure?: boolean };

/** Checks IMAP and SMTP separately (or Exchange EWS when provider is 'ews') so the form can point at the server that failed. */
export async function checkConnection(server: ServerConfig, auth: MailAuth, provider: Provider = "imap"): Promise<ConnectionResult> {
  if (provider === "ews") {
    if (!("pass" in auth)) return { imap: "Exchange EWS requires a password.", smtp: "Exchange EWS requires a password.", provider: "ews" };
    const client = new EwsClient(resolveEwsUrl(server), { username: auth.user, password: auth.pass });
    try {
      await client.testConnection();
      return { imap: "ok", smtp: "ok", provider: "ews" };
    } catch (error) {
      const msg = (error as Error).message || "Exchange EWS connection failed.";
      return { imap: msg, smtp: msg, provider: "ews" };
    } finally {
      client.close();
    }
  }
  const imapProxy = await resolveSystemProxyAsync(server.imapHost, server.imapPort);
  let imap: ConnectionResult["imap"] = "ok";
  const client = createImapClient(server, auth, imapProxy ?? null);
  client.on("error", () => undefined);
  try {
    await client.connect();
    await client.logout();
  } catch (error) {
    client.close();
    imap = describeConnectError(error, "IMAP", server.imapHost).message;
  }
  let smtp: ConnectionResult["smtp"] = "ok";
  let smtpSecure: boolean | undefined;
  try {
    const opened = await openSmtp(server, auth);
    try {
      await opened.transport.verify();
    } finally {
      opened.transport.close();
    }
    if (opened.smtpSecure !== server.smtpSecure) smtpSecure = opened.smtpSecure;
  } catch (error) {
    smtp = describeConnectError(error, "SMTP", server.smtpHost).message;
  }
  return { imap, smtp, ...(smtpSecure === undefined ? {} : { smtpSecure }) };
}


/** Who hosts this address's mail, judged by MX records. Never names Google itself. */
export async function mailHostName(email: string, resolveMx?: (domain: string) => Promise<{ exchange: string; priority: number }[]>): Promise<string> {
  const host = await mxHostOf(email.slice(email.lastIndexOf("@") + 1).toLowerCase(), resolveMx ? { resolveMx } : {});
  return host && host !== "google" ? MX_HOST_NAMES[host] : "another provider";
}
