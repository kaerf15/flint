import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate, openDb } from "./open";
import { MIGRATIONS } from "./schema";

describe("openDb", () => {
  it("applies every migration and supports FTS5", () => {
    const db = openDb(":memory:");
    const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    expect(user_version).toBe(MIGRATIONS.length);
    db.prepare("INSERT INTO messages_fts (rowid, subject, from_text, to_text, body_text) VALUES (1, 'Quarterly plan', 'a@b.c', '', 'budget')").run();
    const hit = db.prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'budget'").get() as { rowid: number };
    expect(hit.rowid).toBe(1);
  });

  it("migration 8 backfills signatures.account_ids from account_id", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    for (let v = 0; v < 7; v++) db.exec(MIGRATIONS[v]!);
    db.exec("PRAGMA user_version = 7");
    db.exec(`INSERT INTO accounts (id, email, provider, auth_kind, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, created_at)
             VALUES ('acc1', 'a@x.co', 'imap', 'password', 'h', 993, 1, 'h', 465, 1, 'a', 0)`);
    db.exec(`INSERT INTO signatures (name, html, account_id, default_new, default_reply, updated_at) VALUES ('Mine', '<p>a</p>', 'acc1', 1, 0, 0), ('Shared', '<p>s</p>', NULL, 0, 1, 0)`);
    migrate(db);
    const rows = db.prepare("SELECT name, account_ids, account_id FROM signatures ORDER BY id").all() as { name: string; account_ids: string; account_id: string | null }[];
    expect(rows.map((r) => [r.name, JSON.parse(r.account_ids), r.account_id])).toEqual([["Mine", ["acc1"], "acc1"], ["Shared", [], null]]);
  });

  it("migration 9 adds the calendar tables and flags without touching existing rows", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    for (let v = 0; v < 8; v++) db.exec(MIGRATIONS[v]!);
    db.exec("PRAGMA user_version = 8");
    db.exec(`INSERT INTO accounts (id, email, provider, auth_kind, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, created_at)
             VALUES ('acc1', 'a@x.co', 'gmail', 'oauth_google', 'h', 993, 1, 'h', 465, 1, 'a', 0)`);
    migrate(db);
    expect(db.prepare("SELECT calendar_scope FROM accounts WHERE id = 'acc1'").get()).toEqual({ calendar_scope: 0 });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('invites', 'invite_responses') ORDER BY name").all();
    expect(tables).toEqual([{ name: "invite_responses" }, { name: "invites" }]);
    db.exec("INSERT INTO invite_responses (account_id, uid, response, via, responded_at) VALUES ('acc1', 'u1', 'accepted', 'imip', 1)");
    expect(() => db.exec("INSERT INTO invite_responses (account_id, uid, response, via, responded_at) VALUES ('acc1', 'u1', 'declined', 'imip', 2)")).toThrow();
    db.exec("DELETE FROM accounts WHERE id = 'acc1'");
    expect(db.prepare("SELECT COUNT(*) AS n FROM invite_responses").get()).toEqual({ n: 0 });
  });

  it("migration 14 drops legacy connector/porchlight tables, ai cache rows, and legacy settings keys", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    for (let v = 0; v < 10; v++) db.exec(MIGRATIONS[v]!);
    db.exec(`
      CREATE TABLE connector_connections (id TEXT PRIMARY KEY);
      CREATE TABLE connector_deliveries (id TEXT PRIMARY KEY);
      CREATE TABLE porchlight_connection (id INTEGER PRIMARY KEY);
      CREATE TABLE porchlight_imports (message_id TEXT PRIMARY KEY);
      INSERT INTO kv_cache (key, value, created_at) VALUES ('ai:summary:1', 'x', 1), ('other:k', 'y', 1);
      INSERT INTO settings (key, value) VALUES ('app', '{"appearance":{"theme":"dark"},"ai":{"enabled":true},"codes":{"enabled":true,"autofill":true,"shortcut":"Control+Option+V"}}');
    `);
    db.exec("PRAGMA user_version = 13");
    migrate(db);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'connector_%' OR name LIKE 'porchlight_%')").all();
    expect(tables).toEqual([]);
    expect(db.prepare("SELECT key FROM kv_cache").all()).toEqual([{ key: "other:k" }]);
    const saved = JSON.parse((db.prepare("SELECT value FROM settings WHERE key = 'app'").get() as { value: string }).value);
    expect(saved).toEqual({ appearance: { theme: "dark" }, codes: { enabled: true } });
  });

  it("migration 16 creates v_message_folders reflecting logical membership via message_folders", () => {
    const db = openDb(":memory:");
    db.exec(`INSERT INTO accounts (id, email, provider, auth_kind, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, created_at)
             VALUES ('acc1', 'a@x.co', 'gmail', 'password', 'h', 993, 1, 'h', 465, 1, 'a', 0)`);
    db.exec(`INSERT INTO folders (id, account_id, path, name, role) VALUES (1, 'acc1', 'INBOX', 'Inbox', 'inbox'), (2, 'acc1', '[Gmail]/Trash', 'Trash', 'trash')`);
    db.exec(`INSERT INTO threads (id, account_id, thread_key, subject, last_date) VALUES (1, 'acc1', 'k1', 'Hi', 100)`);
    // Physical anchor messages.folder_id = 1 (Inbox), logical membership message_folders.folder_id = 2 (Trash)
    db.exec(`INSERT INTO messages (id, account_id, folder_id, thread_id, uid, date, size) VALUES (10, 'acc1', 1, 1, 5, 100, 4096)`);
    db.exec(`INSERT INTO message_folders (message_id, folder_id) VALUES (10, 2)`);
    const rows = db.prepare("SELECT message_id, folder_id, folder_role, size FROM v_message_folders").all();
    expect(rows).toEqual([{ message_id: 10, folder_id: 2, folder_role: "trash", size: 4096 }]);
  });
});
