import { htmlToText } from "../sanitize/htmlToText";

/**
 * Finds a verification code in one message. Pure: no I/O, no clock. Precision over recall: when unsure, no code.
 *
 * Works on HTML-only mail (the html is converted to text). A code is only accepted next to a cue ("verification code",
 * "one time password", "OTP", ...): inline ("Your verification code is 262495"), reversed in a subject
 * ("530331 is your KAYAK verification code"), or alone on the line after a cue line. Years, phone numbers, prices, order
 * numbers and dates never qualify because the token must stand alone and follow a cue. A bare "Passcode" in a meeting or
 * webinar invite is for joining the call, so it is not a cue there.
 */
export type DetectInput = {
  subject: string;
  text: string | null;
  html: string | null;
  fromName: string | null;
  fromAddress: string;
};

export type DetectedCode = {
  /** Normalized per VerificationCode.code: digit codes lose spaces and dashes, alphanumeric codes keep their dash. */
  code: string;
  service: string;
};

/** Bodies longer than this are newsletters or receipts, not code mails (the subject can still match). */
const MAX_BODY_CHARS = 6000;
const MAX_LINE_CHARS = 240;

const QUALIFIER = "verification|confirmation|security|authentication|authorization|login|log-in|log in|sign-in|sign in|signin|access|activation|registration|verify|auth|2fa|two-factor|two factor|two-step|2-step|one-time|one time|single-use|single use|device|email|sms|account|identity|otp";
const STRONG_CUE = `(?:(?:${QUALIFIER})[ -]?(?:code|passcode|pass code|pin)|one[- ]?time[ -]?(?:password|passcode|pass code|code|pin)|otp|passcode|pass code)`;
/** Cues that may precede an alphanumeric code. A "confirmation code" can be a booking reference, so it only admits digits. */
const ALNUM_OK_CUE = /verif|authenticat|authoriz|security|log-?in|log in|sign[- ]?in|access|otp|one[- ]?time|single|2fa|two|2-step|pass ?code|auth|activation|device/i;

const TOKEN = String.raw`\d{4}[ -]\d{4}|\d{3}[ -]\d{3}|\d{4,8}|\d(?: \d){3,7}|\d{2}(?: \d{2}){2,3}|[a-z0-9]{3,4}-[a-z0-9]{3,4}|[a-z0-9]{6,8}`;
const BEFORE = String.raw`(?<![\w@.+\-/$#€£])`;
const AFTER = String.raw`(?![\w@\-/%]|[ -]\d|[.,]\d)`;
const TOKEN_RE = `${BEFORE}(${TOKEN})${AFTER}`;

const SEP = String.raw`[^\S\n]*(?:\([^)\n]{0,24}\))?[^\S\n]*(?:(?:is|was|are|:|：|=|-|–|—)[^\S\n]*){0,2}["'“”*\x60\[(]?`;
const INLINE = new RegExp(`\\b(${STRONG_CUE})\\b${SEP}${TOKEN_RE}`, "gi");
const BARE_INLINE = new RegExp(`\\b(?:your|the|this|my)[^\\S\\n]+code[^\\S\\n]+(?:is|was)[^\\S\\n]*:?[^\\S\\n]*["'“”*\x60\\[(]?${TOKEN_RE}`, "gi");
const REVERSED = new RegExp(`^\\W*${TOKEN_RE}[^\\S\\n]+(?:is|as)[^\\S\\n]+(?:your|the|my)[^\\S\\n]+([^\\n]{0,40}?)[^\\S\\n]*\\b(${STRONG_CUE}|code)\\b`, "i");
const BARE_REVERSED = new RegExp(`\\b(?:use|enter)[^\\S\\n]+${TOKEN_RE}[^\\S\\n]+(?:as|for)[^\\S\\n]+(?:your|the|my)[^\\S\\n]+([^\\n]{0,40}?)[^\\S\\n]*\\b(${STRONG_CUE})\\b`, "i");
const CUE_ANYWHERE = new RegExp(`\\b${STRONG_CUE}\\b`, "i");
const WEAK_CUE_LINE = /\b(?:enter|use|type|input|copy|paste|submit)\b[^.\n]{0,60}\b(?:code|passcode|otp|pin)\b[^.\n]{0,60}:\s*$/i;
const SOLE_TOKEN = new RegExp(`^${TOKEN_RE}$`, "i");
/** Lines that talk about the code or an incident rather than hand one over ("code settings", "may be compromised"). */
const NOT_A_HANDOVER = /\b(?:settings?(?! up)|enabled|disabled|updated|changed|compromised|may be|might be|has been|have been|was used|were used|did not|didn't|unauthori[sz]ed|suspicious|reset|expired)\b/i;
/** A cue in a booking or order context is a reference number, not a one-time code. */
const NOT_A_CODE_CONTEXT = /\b(?:order|booking|reservation|itinerary|receipt|invoice|tracking|flight|ticket|promo|coupon|discount|gift)\b/i;

/** A meeting or webinar invite: its bare "Passcode" is for joining the call, not a one-time code. */
const MEETING_INVITE = /\b(?:meeting|webinar)[ -]?(?:id|number)\b|\bjoin\s+(?:(?:the|this|our|zoom|teams)\s+)*(?:meeting|webinar)\b/i;
const BARE_PASSCODE_CUE = /^pass ?code$/i;

const YEAR_OK_CUE = /verification|otp|one[- ]?time/i;

/** A paragraph that introduces a code ("Here's your code!", "Enter this code to verify your email"). */
const PARAGRAPH_CUE = /\b(?:code|passcode|otp|pin)\b/i;
/** A paragraph that points somewhere else for help: the number after it is a phone number, not the code. */
const NOT_AN_INTRO = /\b(?:call|phone|contact|support|help|questions?|text us)\b/i;
const LABEL_LINE = new RegExp(`^(?:code|otp|pin|passcode)[^\\S\\n]*[:：][^\\S\\n]*${TOKEN_RE}$`, "i");

type Hit = { token: string; cue: string };

function normalize(raw: string, cue: string): string | null {
  const t = raw.trim();
  const digitsOnly = t.replace(/[ -]/g, "");
  if (/^\d+$/.test(digitsOnly)) {
    if (digitsOnly.length < 4 || digitsOnly.length > 8) return null;
    // A year is only a code behind an explicit verification cue.
    if (digitsOnly.length === 4 && !/[ -]/.test(t) && /^(?:19|20)\d\d$/.test(digitsOnly) && !YEAR_OK_CUE.test(cue)) return null;
    if (/[ -]/.test(t)) {
      const groups = t.split(/[ -]/);
      const size = groups[0]!.length;
      const even = groups.every((g) => g.length === size);
      const halves = groups.length === 2 && even && (digitsOnly.length === 6 || digitsOnly.length === 8); // 3+3 or 4+4
      const singles = size === 1 && even; // 4 8 2 9 1 0
      const pairs = size === 2 && even && groups.length >= 3; // 12 34 56
      if (!halves && !singles && !pairs) return null;
    }
    return digitsOnly;
  }
  // Alphanumeric: uppercase with at least one digit and one letter. Without a dash it also needs a cue that names a login code.
  // Behind such a cue, a case-sensitive code also counts: letters and digits (921f57), or mixed case inside the word (nxjWcp),
  // which no ordinary word ("Expired", "settings") has. Its case is kept.
  if (t !== t.toUpperCase()) return ALNUM_OK_CUE.test(cue) && /^[A-Za-z0-9]{6,8}$/.test(t) && (/\d/.test(t) || /[a-z][A-Z]/.test(t)) ? t : null;
  if (!/\d/.test(t) || !/[A-Z]/.test(t) || /\s/.test(t)) return null;
  if (t.includes("-")) return /^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(t) ? t : null;
  return ALNUM_OK_CUE.test(cue) && /^[A-Z0-9]{6,8}$/.test(t) ? t : null;
}

function firstValid(matches: IterableIterator<RegExpMatchArray>, cueOf: (m: RegExpMatchArray) => string, tokenIndex: number, meeting = false): Hit | null {
  for (const m of matches) {
    const cue = cueOf(m);
    if (meeting && BARE_PASSCODE_CUE.test(cue)) continue;
    const token = normalize(m[tokenIndex] ?? "", cue);
    if (token) return { token, cue };
  }
  return null;
}

function findInline(line: string, meeting = false): Hit | null {
  if (line.length > MAX_LINE_CHARS * 2) return null;
  if (NOT_A_CODE_CONTEXT.test(line) || NOT_A_HANDOVER.test(line)) return null;
  return (
    firstValid(line.matchAll(INLINE), (m) => m[1] ?? "", 2, meeting) ??
    firstValid(line.matchAll(BARE_INLINE), () => "code", 1)
  );
}

function findReversed(line: string): { hit: Hit; service: string } | null {
  if (NOT_A_CODE_CONTEXT.test(line)) return null;
  const m = REVERSED.exec(line) ?? BARE_REVERSED.exec(line);
  if (!m) return null;
  const cue = m[3] ?? m[2] ?? "code";
  const token = normalize(m[1] ?? "", cue);
  // A reversed subject starts with the token, so a letters-only one is usually a brand ("GitHub is your ... code provider").
  if (token && !/\d/.test(token)) return null;
  return token ? { hit: { token, cue }, service: m[2] ?? "" } : null;
}

function isCueLine(line: string): boolean {
  if (!line || line.length > MAX_LINE_CHARS || NOT_A_CODE_CONTEXT.test(line) || NOT_A_HANDOVER.test(line)) return false;
  if (WEAK_CUE_LINE.test(line)) return true;
  if (!CUE_ANYWHERE.test(line)) return false;
  // The cue line introduces the code: it ends with a colon or "is", is a short label, or hands the code over ("you can copy it").
  const bare = line.replace(/[\s*_"'“”]+$/g, "");
  return /[:：]$/.test(bare) || /\b(?:is|are)$/i.test(bare) || bare.length <= 40 || /\b(?:copy|paste|use|enter|type)\b/i.test(bare);
}

/** The cue line, then (after at most two blank lines) a line holding nothing but the code. */
function findAfterCueLine(lines: string[], meeting = false): Hit | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!isCueLine(line)) continue;
    if (meeting && BARE_PASSCODE_CUE.test(CUE_ANYWHERE.exec(line)?.[0] ?? "")) continue;
    let j = i + 1;
    // A wrapped cue sentence continues on up to two more non-blank lines.
    for (let k = 0; k < 2 && j < lines.length && lines[j] !== "" && !SOLE_TOKEN.test(lines[j]!) && lines[j]!.length <= MAX_LINE_CHARS; k++) j++;
    while (j < lines.length && j <= i + 3 && lines[j]!.trim() === "") j++;
    const next = lines[j] === undefined ? "" : stripDecoration(lines[j]!);
    if (!next) continue;
    const m = SOLE_TOKEN.exec(next);
    const cue = CUE_ANYWHERE.exec(line)?.[0] ?? line;
    const token = m ? normalize(m[1] ?? "", cue) : null;
    if (token) return { token, cue };
  }
  return null;
}

/**
 * In a mail whose subject says it carries a code: a line holding nothing but the code (or "Code: 042666") right after a
 * paragraph that mentions the code. Covers "Your code is" / "Here's your code!" / a wrapped instruction sentence above the code.
 */
function findLoneCode(lines: string[], subject: string): Hit | null {
  for (let i = 0; i < lines.length; i++) {
    const line = stripDecoration(lines[i]!);
    const label = LABEL_LINE.exec(line);
    const sole = label ? null : SOLE_TOKEN.exec(line);
    if (!label && !sole) continue;
    let j = i - 1;
    while (j >= 0 && j >= i - 3 && lines[j] === "") j--;
    const paragraph: string[] = [];
    for (; j >= 0 && lines[j] !== "" && paragraph.length < 3; j--) paragraph.unshift(lines[j]!);
    const text = paragraph.join(" ");
    if (!label && (!PARAGRAPH_CUE.test(text) || text.length > MAX_LINE_CHARS * 2)) continue;
    if (NOT_A_CODE_CONTEXT.test(text) || NOT_A_HANDOVER.test(text) || NOT_AN_INTRO.test(text)) continue;
    const cue = `${text} ${subject}`;
    const token = normalize((label ?? sole)![1] ?? "", cue);
    if (token) return { token, cue };
  }
  return null;
}

function stripDecoration(line: string): string {
  return line.trim().replace(/^[*_"'“”<>[\](){}]+|[*_"'“”<>[\](){}]+$/g, "").trim();
}

function bodyLines(text: string): string[] {
  return text.replace(/\r/g, "").split("\n").map((l) => l.replace(/[ \t ]+/g, " ").trim());
}

// ---------- Service name ----------

const GENERIC_WORDS = new Set([
  "your", "the", "new", "my", "a", "an", "here", "here's", "here’s", "heres", "is", "use", "please", "welcome", "to", "for", "request",
  "account", "email", "security", "login", "log-in", "sign-in", "signin", "verification", "confirmation", "authentication", "one-time", "temporary", "access", "device", "sms", "secure", "two-factor", "2fa",
]);

/** `fromSender`: a sender name may hold digits (G2G); a subject fragment may not, since digits there are usually the code. */
function cleanService(raw: string, fromSender = false): string | null {
  const words = raw
    .replace(/^[^,]{1,30},\s*(?=(?:here|your|use|this)\b)/i, "") // a greeting ("Neel, here's your code") is not the service
    .replace(/[:\-–—,.!?"“”'’\])]+$/g, "").replace(/^["“'‘[(]+/, "").trim().split(/\s+/).filter(Boolean);
  while (words.length && GENERIC_WORDS.has(words[0]!.toLowerCase())) words.shift();
  while (words.length && GENERIC_WORDS.has(words[words.length - 1]!.toLowerCase())) words.pop();
  const name = words.join(" ");
  if (!name || words.length > 4 || name.length > 40 || (fromSender ? /@|\d{4}/ : /[@\d]/).test(name)) return null;
  return name;
}

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);

/** Registrable domain without a public suffix list: the last two labels, or three under a short second level (example.co.uk). */
export function registrableDomain(host: string): string {
  const labels = host.trim().toLowerCase().replace(/\.$/, "").split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const tld = labels[labels.length - 1]!;
  const second = labels[labels.length - 2]!;
  const take = tld.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-take).join(".");
}

export function senderDomainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at < 0 ? "" : registrableDomain(address.slice(at + 1));
}

const SENDER_NOISE = /\b(?:no[- ]?reply|do[- ]not[- ]reply|notifications?|team|support|security|accounts?|verification|verify|alerts?|mailer|info|service|help|login|auth|official|via .*)\b/gi;

function serviceFromSender(fromName: string | null, fromAddress: string): string {
  const named = cleanService((fromName ?? "").replace(SENDER_NOISE, " ").replace(/\s+/g, " "), true);
  if (named) return named;
  const label = senderDomainOf(fromAddress).split(".")[0] ?? "";
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "Unknown";
}

function serviceFromSubject(subject: string): string | null {
  const reversed = findReversed(subject);
  if (reversed) return cleanService(reversed.service);
  const m = new RegExp(`^(.{1,60}?)[^\\S\\n]*\\b${STRONG_CUE}\\b`, "i").exec(subject);
  const before = m ? cleanService(m[1] ?? "") : null;
  if (before) return before;
  // "Your login code for Darkbloom": the service comes after the cue (the sender may be a login provider).
  // It must start like a name (capital or digit), not a purpose ("for signing in").
  const after = new RegExp(`\\b(?:${STRONG_CUE}|code)[^\\S\\n]+for[^\\S\\n]+([A-Z0-9][^\\n:]{0,39})$`, "i").exec(subject);
  if (after && !/^[A-Z0-9]/.test(after[1] ?? "")) return null;
  return after ? cleanService(after[1] ?? "") : null;
}

// ---------- Entry point ----------

export function detectCode(input: DetectInput): DetectedCode | null {
  const subject = input.subject.replace(/\s+/g, " ").trim();
  const resolve = (token: string): DetectedCode => ({
    code: token,
    service: serviceFromSubject(subject) ?? serviceFromSender(input.fromName, input.fromAddress),
  });

  const fromSubject = findReversed(subject)?.hit ?? findInline(subject);
  if (fromSubject) return resolve(fromSubject.token);

  // Only mail whose subject names a code may hand one over without a strong cue next to it; never a meeting invite.
  const codeSubject = CUE_ANYWHERE.test(subject) && !NOT_A_CODE_CONTEXT.test(subject) && !NOT_A_HANDOVER.test(subject);
  const bodies: string[] = [];
  if (input.text?.trim()) bodies.push(input.text);
  if (input.html?.trim()) bodies.push(htmlToText(input.html.slice(0, 200_000)));
  for (const body of bodies) {
    if (body.length > MAX_BODY_CHARS) continue;
    const meeting = MEETING_INVITE.test(body) || MEETING_INVITE.test(subject);
    const lines = bodyLines(body);
    for (const line of lines) {
      const hit = findInline(line, meeting);
      if (hit) return resolve(hit.token);
    }
    const hit = findAfterCueLine(lines, meeting) ?? (codeSubject && !meeting ? findLoneCode(lines, subject) : null);
    if (hit) return resolve(hit.token);
  }
  return null;
}
