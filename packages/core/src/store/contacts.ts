import { FlintError, type Address, type Contact } from "../types";
import { lowerAddr } from "./mappers";
import type { Sql } from "./sql";

const escapeLike = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

export class ContactsRepo {
  constructor(protected q: Sql) {}

  touchReceived(a: Address, date: number): void {
    const email = lowerAddr(a);
    if (!email) return;
    this.q.run(
      `INSERT INTO contacts (email, name, received_count, last_seen) VALUES (?,?,1,?)
       ON CONFLICT (email) DO UPDATE SET received_count = received_count + 1,
         name = CASE WHEN contacts.name = '' THEN excluded.name ELSE contacts.name END,
         last_seen = MAX(last_seen, excluded.last_seen)`,
      email, a.name ?? "", date,
    );
  }

  touchSent(a: Address, date: number): void {
    const email = lowerAddr(a);
    if (!email) return;
    this.q.run(
      `INSERT INTO contacts (email, name, sent_count, last_seen) VALUES (?,?,1,?)
       ON CONFLICT (email) DO UPDATE SET sent_count = sent_count + 1,
         name = CASE WHEN contacts.name = '' THEN excluded.name ELSE contacts.name END,
         last_seen = MAX(last_seen, excluded.last_seen)`,
      email, a.name ?? "", date,
    );
  }

  /** True when the user has written to this address (sent_count > 0). */
  hasSentTo(address: string): boolean {
    const r = this.q.get<{ sent_count: number }>("SELECT sent_count FROM contacts WHERE email = ?", address.trim().toLowerCase());
    return (r?.sent_count ?? 0) > 0;
  }

  /** Autocomplete: matches any substring of email or name (including Chinese characters and domains), ranking prefix/word-start matches and frequent contacts first. */
  suggestContacts(prefix: string, limit = 8): Contact[] {
    const p = escapeLike(prefix.trim().toLowerCase());
    if (!p) return [];
    const contains = `%${p}%`;
    return this.q
      .all<{ email: string; name: string; score: number }>(
        `SELECT email, name, sent_count * 3 + received_count AS score FROM contacts
         WHERE email LIKE ? ESCAPE '\\' OR lower(name) LIKE ? ESCAPE '\\'
         ORDER BY
           CASE WHEN email LIKE ? ESCAPE '\\' OR lower(name) LIKE ? ESCAPE '\\' OR lower(name) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
           score DESC, last_seen DESC, email
         LIMIT ?`,
        contains, contains, `${p}%`, `${p}%`, `% ${p}%`, Math.max(1, Math.min(limit, 50)),
      )
      .map((r) => ({ email: r.email, name: r.name, score: r.score }));
  }

  /** Full contact directory, optionally filtered by substring on name or email. */
  listContacts(query = "", limit = 500): Contact[] {
    const lim = Math.max(1, Math.min(limit, 2000));
    const q = escapeLike(query.trim().toLowerCase());
    if (!q) {
      return this.q
        .all<{ email: string; name: string; score: number }>(
          `SELECT email, name, sent_count * 3 + received_count AS score FROM contacts
           ORDER BY COALESCE(NULLIF(lower(name), ''), email) COLLATE NOCASE ASC, email ASC LIMIT ?`,
          lim,
        )
        .map((r) => ({ email: r.email, name: r.name, score: r.score }));
    }
    const pat = `%${q}%`;
    return this.q
      .all<{ email: string; name: string; score: number }>(
        `SELECT email, name, sent_count * 3 + received_count AS score FROM contacts
         WHERE email LIKE ? ESCAPE '\\' OR lower(name) LIKE ? ESCAPE '\\'
         ORDER BY score DESC, COALESCE(NULLIF(lower(name), ''), email) COLLATE NOCASE ASC LIMIT ?`,
        pat, pat, lim,
      )
      .map((r) => ({ email: r.email, name: r.name, score: r.score }));
  }

  /** Create or edit a contact. When `previousEmail` differs, migrates its counts to the new address atomically. */
  saveContact(input: { email: string; name?: string; previousEmail?: string }): Contact {
    const email = input.email.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new FlintError("invalid", "Enter a valid email address.");
    }
    const name = (input.name ?? "").trim();
    const prev = input.previousEmail?.trim().toLowerCase();
    const now = Date.now();
    this.q.exec("BEGIN");
    try {
      let carriedSent = 0;
      let carriedReceived = 0;
      let carriedLastSeen = now;
      if (prev && prev !== email) {
        const old = this.q.get<{ sent_count: number; received_count: number; last_seen: number }>(
          "SELECT sent_count, received_count, last_seen FROM contacts WHERE email = ?",
          prev,
        );
        if (old) {
          carriedSent = old.sent_count;
          carriedReceived = old.received_count;
          carriedLastSeen = Math.max(now, old.last_seen);
        }
        this.q.run("DELETE FROM contacts WHERE email = ?", prev);
      }
      this.q.run(
        `INSERT INTO contacts (email, name, sent_count, received_count, last_seen) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (email) DO UPDATE SET
           name = excluded.name,
           sent_count = contacts.sent_count + excluded.sent_count,
           received_count = contacts.received_count + excluded.received_count,
           last_seen = MAX(contacts.last_seen, excluded.last_seen)`,
        email, name, carriedSent, carriedReceived, carriedLastSeen,
      );
      this.q.exec("COMMIT");
    } catch (err) {
      this.q.exec("ROLLBACK");
      throw err;
    }
    const row = this.q.get<{ email: string; name: string; score: number }>(
      "SELECT email, name, sent_count * 3 + received_count AS score FROM contacts WHERE email = ?",
      email,
    )!;
    return { email: row.email, name: row.name, score: row.score };
  }

  deleteContact(email: string): void {
    const normalized = email.trim().toLowerCase();
    if (!normalized) return;
    this.q.run("DELETE FROM contacts WHERE email = ?", normalized);
  }
}
