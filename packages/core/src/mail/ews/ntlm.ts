import { createHmac, randomBytes } from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";
import { SocksClient } from "socks";
import { resolveSystemProxyAsync } from "../proxy";

/**
 * Pure-JS MD4 (RFC 1320) for NTLMv2 NT hash computation.
 * Node.js 20+ with OpenSSL 3 disables MD4 by default unless --openssl-legacy-provider is passed,
 * so implementing MD4 directly avoids runtime OpenSSL errors across Node & Electron builds.
 */
export function md4(input: Buffer): Buffer {
  const bitLen = BigInt(input.length) * 8n;
  const padLen = ((56 - ((input.length + 1) % 64)) + 64) % 64;
  const buf = Buffer.alloc(input.length + 1 + padLen + 8);
  input.copy(buf, 0);
  buf[input.length] = 0x80;
  buf.writeBigUInt64LE(bitLen, buf.length - 8);

  let a = 0x67452301;
  let b = 0xefcdab89;
  let c = 0x98badcfe;
  let d = 0x10325476;

  const rotl = (x: number, n: number) => ((x << n) | (x >>> (32 - n))) >>> 0;
  const F = (x: number, y: number, z: number) => ((x & y) | (~x & z)) >>> 0;
  const G = (x: number, y: number, z: number) => ((x & y) | (x & z) | (y & z)) >>> 0;
  const H = (x: number, y: number, z: number) => (x ^ y ^ z) >>> 0;

  const x = new Uint32Array(16);
  for (let offset = 0; offset < buf.length; offset += 64) {
    for (let i = 0; i < 16; i++) x[i] = buf.readUInt32LE(offset + i * 4);
    let aa = a;
    let bb = b;
    let cc = c;
    let dd = d;

    // Round 1
    for (const [k, s] of [[0, 3], [1, 7], [2, 11], [3, 19], [4, 3], [5, 7], [6, 11], [7, 19], [8, 3], [9, 7], [10, 11], [11, 19], [12, 3], [13, 7], [14, 11], [15, 19]] as const) {
      const t = rotl((aa + F(bb, cc, dd) + x[k]!) >>> 0, s);
      aa = dd; dd = cc; cc = bb; bb = t;
    }
    // Round 2
    for (const [k, s] of [[0, 3], [4, 5], [8, 9], [12, 13], [1, 3], [5, 5], [9, 9], [13, 13], [2, 3], [6, 5], [10, 9], [14, 13], [3, 3], [7, 5], [11, 9], [15, 13]] as const) {
      const t = rotl((aa + G(bb, cc, dd) + x[k]! + 0x5a827999) >>> 0, s);
      aa = dd; dd = cc; cc = bb; bb = t;
    }
    // Round 3
    for (const [k, s] of [[0, 3], [8, 9], [4, 11], [12, 15], [2, 3], [10, 9], [6, 11], [14, 15], [1, 3], [9, 9], [5, 11], [13, 15], [3, 3], [11, 9], [7, 11], [15, 15]] as const) {
      const t = rotl((aa + H(bb, cc, dd) + x[k]! + 0x6ed9eba1) >>> 0, s);
      aa = dd; dd = cc; cc = bb; bb = t;
    }

    a = (a + aa) >>> 0;
    b = (b + bb) >>> 0;
    c = (c + cc) >>> 0;
    d = (d + dd) >>> 0;
  }

  const out = Buffer.alloc(16);
  out.writeUInt32LE(a, 0);
  out.writeUInt32LE(b, 4);
  out.writeUInt32LE(c, 8);
  out.writeUInt32LE(d, 12);
  return out;
}

const NTLMSSP_SIG = Buffer.from("NTLMSSP\0", "ascii");
const FLAG_UNICODE = 0x00000001;
const FLAG_NTLM = 0x00000200;
const FLAG_EXTENDED_SESSION = 0x00080000;
const FLAG_TARGET_INFO = 0x00800000;
const FLAG_REQUEST_TARGET = 0x00000004;

export function parseNtlmCredentials(username: string): { domain: string; user: string } {
  const trimmed = username.trim();
  const slash = trimmed.indexOf("\\");
  if (slash > 0) return { domain: trimmed.slice(0, slash), user: trimmed.slice(slash + 1) };
  return { domain: "", user: trimmed };
}

/** Builds an NTLM Type 1 (Negotiate) message, base64-encoded. */
export function buildType1Message(): string {
  const flags = FLAG_UNICODE | FLAG_REQUEST_TARGET | FLAG_NTLM | FLAG_EXTENDED_SESSION;
  const buf = Buffer.alloc(32);
  NTLMSSP_SIG.copy(buf, 0);
  buf.writeUInt32LE(1, 8);
  buf.writeUInt32LE(flags >>> 0, 12);
  // Empty domain & workstation security buffers at offsets 16..31.
  return buf.toString("base64");
}

export type Type2Challenge = {
  challenge: Buffer;
  flags: number;
  targetName: string;
  targetInfo: Buffer;
};

/** Parses an NTLM Type 2 (Challenge) message from base64. */
export function parseType2Message(base64: string): Type2Challenge {
  const buf = Buffer.from(base64.trim(), "base64");
  if (buf.length < 32 || !buf.subarray(0, 8).equals(NTLMSSP_SIG) || buf.readUInt32LE(8) !== 2) {
    throw new Error("Invalid NTLM Type 2 challenge from server.");
  }
  const targetNameLen = buf.readUInt16LE(12);
  const targetNameOffset = buf.readUInt32LE(16);
  const flags = buf.readUInt32LE(20);
  const challenge = Buffer.from(buf.subarray(24, 32));

  let targetName = "";
  if (targetNameLen > 0 && targetNameOffset + targetNameLen <= buf.length) {
    const raw = buf.subarray(targetNameOffset, targetNameOffset + targetNameLen);
    targetName = (flags & FLAG_UNICODE) ? raw.toString("utf16le") : raw.toString("ascii");
  }

  let targetInfo = Buffer.alloc(0);
  if ((flags & FLAG_TARGET_INFO) && buf.length >= 48) {
    const infoLen = buf.readUInt16LE(40);
    const infoOffset = buf.readUInt32LE(44);
    if (infoLen > 0 && infoOffset + infoLen <= buf.length) {
      targetInfo = Buffer.from(buf.subarray(infoOffset, infoOffset + infoLen));
    }
  }

  return { challenge, flags, targetName, targetInfo };
}

/** Builds an NTLMv2 Type 3 (Authenticate) message, base64-encoded. */
export function buildType3Message(
  type2: Type2Challenge,
  username: string,
  password: string,
  workstation = "FLINT",
  nowMs = Date.now(),
  clientNonce: Buffer = randomBytes(8),
): string {
  const { domain, user } = parseNtlmCredentials(username);
  const ntHash = md4(Buffer.from(password, "utf16le"));
  const identity = Buffer.from(user.toUpperCase() + domain, "utf16le");
  const ntlmv2Hash = createHmac("md5", ntHash).update(identity).digest();

  // Windows FILETIME: 100-ns intervals since 1601-01-01.
  const filetime = (BigInt(nowMs) + 11644473600000n) * 10000n;
  const blob = Buffer.alloc(28 + type2.targetInfo.length + 4);
  blob.writeUInt32LE(0x00000101, 0); // RespType = 1, HiRespType = 1
  blob.writeUInt32LE(0, 4); // Reserved1
  blob.writeBigUInt64LE(filetime, 8);
  clientNonce.copy(blob, 16, 0, 8);
  blob.writeUInt32LE(0, 24); // Reserved2
  type2.targetInfo.copy(blob, 28);
  blob.writeUInt32LE(0, 28 + type2.targetInfo.length); // Reserved3

  const ntProofStr = createHmac("md5", ntlmv2Hash).update(Buffer.concat([type2.challenge, blob])).digest();
  const ntResponse = Buffer.concat([ntProofStr, blob]);
  const lmResponse = Buffer.concat([
    createHmac("md5", ntlmv2Hash).update(Buffer.concat([type2.challenge, clientNonce])).digest(),
    clientNonce,
  ]);

  const unicode = (type2.flags & FLAG_UNICODE) !== 0;
  const enc = (s: string) => Buffer.from(s, unicode ? "utf16le" : "ascii");
  const domainBuf = enc(domain);
  const userBuf = enc(user);
  const wsBuf = enc(workstation);
  const sessionKeyBuf = Buffer.alloc(0);

  const headerLen = 72;
  let pos = headerLen;
  const place = (b: Buffer) => { const off = pos; pos += b.length; return { len: b.length, off, buf: b }; };
  const lm = place(lmResponse);
  const nt = place(ntResponse);
  const dom = place(domainBuf);
  const usr = place(userBuf);
  const ws = place(wsBuf);
  const sk = place(sessionKeyBuf);

  const out = Buffer.alloc(pos);
  NTLMSSP_SIG.copy(out, 0);
  out.writeUInt32LE(3, 8);
  const writeSecBuf = (at: number, item: { len: number; off: number }) => {
    out.writeUInt16LE(item.len, at);
    out.writeUInt16LE(item.len, at + 2);
    out.writeUInt32LE(item.off, at + 4);
  };
  writeSecBuf(12, lm);
  writeSecBuf(20, nt);
  writeSecBuf(28, dom);
  writeSecBuf(36, usr);
  writeSecBuf(44, ws);
  writeSecBuf(52, sk);
  const flags = (unicode ? FLAG_UNICODE : 0) | FLAG_NTLM | FLAG_EXTENDED_SESSION | (type2.targetInfo.length ? FLAG_TARGET_INFO : 0);
  out.writeUInt32LE(flags >>> 0, 60);
  // Version (8 bytes at 64..71) left as 0.
  for (const item of [lm, nt, dom, usr, ws, sk]) item.buf.copy(out, item.off);
  return out.toString("base64");
}

export type HttpResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
};

/** Opens a tunneled TCP/TLS socket through an HTTP CONNECT or SOCKS4/5 proxy. */
async function openProxiedSocket(proxyUrl: string, targetHost: string, targetPort: number, useTls: boolean, timeoutMs: number): Promise<net.Socket> {
  const u = new URL(proxyUrl);
  const proxyHost = u.hostname;
  const proxyPort = Number(u.port) || (u.protocol.startsWith("socks") ? 1080 : 8080);

  let rawSocket: net.Socket;
  if (/^socks/i.test(u.protocol)) {
    const type = u.protocol.startsWith("socks4") ? 4 : 5;
    const info = await SocksClient.createConnection({
      proxy: { host: proxyHost, port: proxyPort, type },
      command: "connect",
      destination: { host: targetHost, port: targetPort },
      timeout: timeoutMs,
    });
    rawSocket = info.socket;
  } else {
    rawSocket = await new Promise<net.Socket>((resolve, reject) => {
      const sock = net.connect({ host: proxyHost, port: proxyPort });
      const timer = setTimeout(() => { sock.destroy(); reject(new Error("Proxy connection timed out.")); }, timeoutMs);
      sock.once("error", (err) => { clearTimeout(timer); reject(err); });
      sock.once("connect", () => {
        const authHeader = u.username ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")}\r\n` : "";
        sock.write(`CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${authHeader}\r\n`);
      });
      let head = "";
      const onData = (chunk: Buffer) => {
        head += chunk.toString("latin1");
        if (!head.includes("\r\n\r\n")) return;
        sock.off("data", onData);
        clearTimeout(timer);
        if (!/^HTTP\/1\.[01]\s+200\b/i.test(head)) {
          sock.destroy();
          reject(new Error(`Proxy CONNECT rejected: ${head.split("\r\n")[0]}`));
          return;
        }
        resolve(sock);
      };
      sock.on("data", onData);
    });
  }

  if (!useTls) return rawSocket;
  return new Promise<tls.TLSSocket>((resolve, reject) => {
    const tlsSock = tls.connect({ socket: rawSocket, servername: targetHost });
    const timer = setTimeout(() => { tlsSock.destroy(); reject(new Error("TLS handshake through proxy timed out.")); }, timeoutMs);
    tlsSock.once("secureConnect", () => { clearTimeout(timer); resolve(tlsSock); });
    tlsSock.once("error", (err) => { clearTimeout(timer); reject(err); });
  });
}

function createKeepAliveAgent(target: URL, proxyUrl: string | undefined, timeoutMs: number): http.Agent {
  const isHttps = target.protocol === "https:";
  const port = Number(target.port) || (isHttps ? 443 : 80);
  if (!proxyUrl) {
    return isHttps
      ? new https.Agent({ keepAlive: true, maxSockets: 1 })
      : new http.Agent({ keepAlive: true, maxSockets: 1 });
  }
  const Base = isHttps ? https.Agent : http.Agent;
  const agent = new Base({ keepAlive: true, maxSockets: 1 });
  // Override createConnection so all keep-alive requests share the proxied socket.
  (agent as unknown as { createConnection: (_opts: unknown, cb: (err: Error | null, sock?: net.Socket) => void) => void }).createConnection = (_opts, cb) => {
    openProxiedSocket(proxyUrl, target.hostname, port, isHttps, timeoutMs).then((s) => cb(null, s), (e) => cb(e as Error));
  };
  return agent;
}

function sendOnce(
  target: URL,
  agent: http.Agent,
  method: "POST" | "GET",
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<HttpResponse> {
  const mod = target.protocol === "https:" ? https : http;
  const payload = Buffer.from(body, "utf8");
  return new Promise<HttpResponse>((resolve, reject) => {
    const req = mod.request(
      target,
      {
        method,
        agent,
        timeout: timeoutMs,
        headers: {
          ...headers,
          "Content-Length": String(payload.length),
          Connection: "keep-alive",
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(Object.assign(new Error("Request timed out"), { code: "ETIMEDOUT" })));
    req.on("error", reject);
    if (payload.length > 0) req.write(payload);
    req.end();
  });
}

function headerList(headers: http.IncomingHttpHeaders, name: string): string[] {
  const val = headers[name.toLowerCase()];
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

const SESSION_IDLE_MS = 45_000;

export type NtlmPostOptions = {
  url: string;
  username: string;
  password: string;
  body: string;
  contentType?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

/**
 * Persistent keep-alive HTTP(S) session for Exchange EWS with automatic NTLMv2 or Basic authentication.
 * NTLM authenticates the underlying TCP/TLS connection, so reusing one keep-alive socket turns a sync
 * burst of dozens of SOAP calls into a single TLS + NTLM handshake followed by 1-roundtrip POSTs.
 */
export class NtlmSession {
  readonly #target: URL;
  readonly #username: string;
  readonly #password: string;
  readonly #idleMs: number;
  #agent: http.Agent | null = null;
  #authMode: "none" | "ntlm" | "basic" = "none";
  #idleTimer: ReturnType<typeof setTimeout> | null = null;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(url: string, username: string, password: string, opts: { idleMs?: number } = {}) {
    this.#target = new URL(url);
    this.#username = username;
    this.#password = password;
    this.#idleMs = opts.idleMs ?? SESSION_IDLE_MS;
  }

  post(opts: Pick<NtlmPostOptions, "body" | "contentType" | "headers" | "timeoutMs">): Promise<HttpResponse> {
    const task = this.#queue.catch(() => undefined).then(() => this.#runPost(opts));
    this.#queue = task;
    return task;
  }

  close(): void {
    this.#clearIdle();
    if (this.#agent) {
      this.#agent.destroy();
      this.#agent = null;
    }
    this.#authMode = "none";
  }

  #clearIdle(): void {
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = null;
    }
  }

  #armIdle(): void {
    this.#clearIdle();
    if (this.#idleMs <= 0) return;
    this.#idleTimer = setTimeout(() => this.close(), this.#idleMs);
    this.#idleTimer.unref?.();
  }

  #basicHeader(): string {
    return `Basic ${Buffer.from(`${this.#username}:${this.#password}`, "utf8").toString("base64")}`;
  }

  async #openAgent(timeoutMs: number): Promise<http.Agent> {
    this.close();
    const port = Number(this.#target.port) || (this.#target.protocol === "https:" ? 443 : 80);
    const proxyUrl = await resolveSystemProxyAsync(this.#target.hostname, port);
    const agent = createKeepAliveAgent(this.#target, proxyUrl, timeoutMs);
    this.#agent = agent;
    return agent;
  }

  async #runPost(opts: Pick<NtlmPostOptions, "body" | "contentType" | "headers" | "timeoutMs">): Promise<HttpResponse> {
    this.#clearIdle();
    const timeoutMs = opts.timeoutMs ?? 30_000;
    const baseHeaders: Record<string, string> = {
      "Content-Type": opts.contentType ?? "text/xml; charset=utf-8",
      Accept: "text/xml",
      "User-Agent": "Flint/1.0",
      ...(opts.headers ?? {}),
    };

    // Fast path: reuse an already-authenticated keep-alive socket (1 roundtrip, 0 auth overhead).
    if (this.#agent && this.#authMode !== "none") {
      try {
        const headers = this.#authMode === "basic"
          ? { ...baseHeaders, Authorization: this.#basicHeader() }
          : baseHeaders;
        const res = await sendOnce(this.#target, this.#agent, "POST", headers, opts.body, timeoutMs);
        if (res.status !== 401) {
          this.#armIdle();
          return res;
        }
      } catch {
        // Stale keep-alive socket closed by server/NAT — fall through to fresh handshake.
      }
    }

    // Fresh handshake on a clean keep-alive socket.
    const agent = await this.#openAgent(timeoutMs);
    try {
      // Step 1: Type 1 NTLM Negotiate with empty body (avoids uploading large SOAP payloads twice).
      const step1 = await sendOnce(this.#target, agent, "POST", { ...baseHeaders, Authorization: `NTLM ${buildType1Message()}` }, "", timeoutMs);
      const challenges = headerList(step1.headers, "www-authenticate");
      const ntlmChallenge = challenges
        .flatMap((h) => h.split(/,\s*(?=[A-Za-z0-9_-]+(?:\s|$))/))
        .map((s) => s.trim())
        .find((s) => /^NTLM\s+[A-Za-z0-9+/=]+$/i.test(s));

      if (step1.status === 401 && ntlmChallenge) {
        const type2 = parseType2Message(ntlmChallenge.replace(/^NTLM\s+/i, ""));
        const type3 = buildType3Message(type2, this.#username, this.#password);
        const res = await sendOnce(this.#target, agent, "POST", { ...baseHeaders, Authorization: `NTLM ${type3}` }, opts.body, timeoutMs);
        if (res.status !== 401) {
          this.#authMode = "ntlm";
          this.#armIdle();
        } else {
          this.close();
        }
        return res;
      }

      // Non-auth HTTP errors (403, 404, 5xx) should be returned directly instead of retrying Basic.
      if (step1.status !== 401 && step1.status !== 400) {
        this.close();
        return step1;
      }

      // Server prefers Basic auth (or rejected empty NTLM Type 1).
      const res = await sendOnce(this.#target, agent, "POST", { ...baseHeaders, Authorization: this.#basicHeader() }, opts.body, timeoutMs);
      if (res.status !== 401) {
        this.#authMode = "basic";
        this.#armIdle();
      } else {
        this.close();
      }
      return res;
    } catch (err) {
      this.close();
      throw err;
    }
  }
}

/** One-shot HTTP(S) POST with automatic NTLMv2 or Basic authentication. */
export async function postWithAuth(opts: NtlmPostOptions): Promise<HttpResponse> {
  const session = new NtlmSession(opts.url, opts.username, opts.password, { idleMs: 0 });
  try {
    return await session.post(opts);
  } finally {
    session.close();
  }
}
