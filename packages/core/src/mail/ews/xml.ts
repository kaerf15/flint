/** Escapes text for safe inclusion inside XML text nodes or double-quoted attributes. */
export function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Unescapes standard XML entities and decimal/hex character references. */
export function unescapeXml(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
    if (ent === "amp") return "&";
    if (ent === "lt") return "<";
    if (ent === "gt") return ">";
    if (ent === "quot") return '"';
    if (ent === "apos") return "'";
    if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const cp = parseInt(ent.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    const cp = parseInt(ent.slice(1), 10);
    return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  });
}

export type XmlElement = {
  /** Local tag name (namespace prefix stripped). */
  name: string;
  attrs: Record<string, string>;
  /** Raw inner XML between opening and closing tags (empty for self-closing elements). */
  inner: string;
};

/** Parses attributes from an opening tag's attribute string. */
export function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const key = m[1]!;
    const local = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
    attrs[local] = unescapeXml(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

/**
 * Finds all top-level (non-overlapping) XML elements matching `localName` (ignoring namespace prefixes).
 * Correctly handles nested elements with the same local tag name and self-closing tags.
 */
export function findElements(xml: string, localName: string): XmlElement[] {
  const out: XmlElement[] = [];
  const openRe = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${localName}(?=[\\s/>])([^>]*?)(\\/?)>`, "g");
  let pos = 0;
  while (pos < xml.length) {
    openRe.lastIndex = pos;
    const open = openRe.exec(xml);
    if (!open) break;
    const attrs = parseAttrs(open[1] ?? "");
    const selfClosing = open[2] === "/";
    if (selfClosing) {
      out.push({ name: localName, attrs, inner: "" });
      pos = openRe.lastIndex;
      continue;
    }
    const startInner = openRe.lastIndex;
    const tagRe = new RegExp(`<(\\/?)(?:[A-Za-z_][\\w.-]*:)?${localName}(?=[\\s/>])[^>]*?(\\/?)>`, "g");
    tagRe.lastIndex = startInner;
    let depth = 1;
    let endInner = -1;
    let nextPos = startInner;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(xml)) !== null) {
      const isClose = m[1] === "/";
      const isSelf = m[2] === "/";
      if (isClose) {
        depth--;
        if (depth === 0) {
          endInner = m.index;
          nextPos = tagRe.lastIndex;
          break;
        }
      } else if (!isSelf) {
        depth++;
      }
    }
    if (endInner === -1) break;
    out.push({ name: localName, attrs, inner: xml.slice(startInner, endInner) });
    pos = nextPos;
  }
  return out;
}

/** First element matching `localName`, or null. */
export function findElement(xml: string, localName: string): XmlElement | null {
  return findElements(xml, localName)[0] ?? null;
}

/** Decodes an element's inner XML text (handling CDATA sections and standard/numeric XML entities). */
export function decodeElementText(raw: string): string {
  const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(raw.trim());
  if (cdata) return cdata[1] ?? "";
  return unescapeXml(raw);
}

/** Text content of the first element matching `localName`, or null if absent. */
export function elementText(xml: string, localName: string): string | null {
  const el = findElement(xml, localName);
  return el ? decodeElementText(el.inner) : null;
}

/** Wraps a SOAP body inside an Exchange 2013_SP1 EWS SOAP envelope. */
export function soapEnvelope(bodyXml: string, version = "Exchange2013_SP1"): string {
  return `<?xml version="1.0" encoding="utf-8"?>`
    + `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages">`
    + `<soap:Header><t:RequestServerVersion Version="${escapeXml(version)}"/></soap:Header>`
    + `<soap:Body>${bodyXml}</soap:Body>`
    + `</soap:Envelope>`;
}
