export type ParsedMailto = {
  to: string[];
  subject?: string;
  body?: string;
};

const splitAddresses = (raw: string): string[] =>
  raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length < 320 && s.includes("@"));

/** Full mailto: parser supporting multiple recipients, subject, and body query params. */
export function parseMailtoFull(url: string): ParsedMailto | null {
  if (!/^mailto:/i.test(url)) return null;
  const after = url.slice("mailto:".length);
  const qIdx = after.indexOf("?");
  const addrPart = qIdx === -1 ? after : after.slice(0, qIdx);
  const queryPart = qIdx === -1 ? "" : after.slice(qIdx + 1);
  let decodedAddr: string;
  try {
    decodedAddr = decodeURIComponent(addrPart);
  } catch {
    return null;
  }
  const to = splitAddresses(decodedAddr);
  const params = new URLSearchParams(queryPart);
  const extraTo = params.get("to");
  if (extraTo) {
    for (const addr of splitAddresses(extraTo)) {
      if (!to.includes(addr)) to.push(addr);
    }
  }
  const subject = params.get("subject") ?? undefined;
  const body = params.get("body") ?? undefined;
  if (to.length === 0 && !subject && !body) return null;
  return { to, ...(subject ? { subject } : {}), ...(body ? { body } : {}) };
}

/** Address from a mailto: URL, or null when it is not a usable mailto link. */
export function parseMailto(url: string): string | null {
  if (!/^mailto:/i.test(url)) return null;
  const rest = url.slice("mailto:".length).split("?")[0] ?? "";
  try {
    const address = decodeURIComponent(rest).split(",")[0]?.trim() ?? "";
    return address.length > 0 && address.length < 320 ? address : null;
  } catch {
    return null;
  }
}
