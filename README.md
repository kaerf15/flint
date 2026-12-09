# Flint

A free, open-source, local-first mail client for macOS with a clean Foxmail-inspired three-pane layout, fast SQLite caching, accurate read receipts, and a first-class `flint` CLI & Agent Skill for local AI coding agents.

## What it does

- **Accounts.** App-password / auth-code sign-in for Tencent Exmail (腾讯企业邮), QQ Mail, NetEase 163 / 126 Mail (网易 163 / 126 邮箱), Exchange Server (EWS + NTLM/Basic), Microsoft 365 / Outlook, Gmail, or any standard IMAP/SMTP server with automatic server discovery.
- **Fast local-first sync.** Pulls the recent window first (default 30 days, configurable in Settings → General) with immediate INBOX IDLE push for IMAP, incremental `SyncFolderItems` deltas over keep-alive NTLMv2 for Exchange EWS (and 20s INBOX-only polling when push is unavailable; zero background polling in manual-only mode). Load older history on demand or search the server directly.
- **Foxmail-style reading & organization.** Unified inbox and per-account folders, optional same-sender + same-subject conversation aggregation (`groupBySubject`), smart notification/newsletter categorization, stars, snooze, send later, undo send, follow-up reminders, mute, rules, blocked senders, signatures, and templates.
- **Contacts & correspondence.** Dedicated Contacts view with contact CRUD, search, and full received/sent/attachment correspondence history (including on-demand server history search across `from:`, `to:`, and `cc:`).
- **Calendar invitations.** Native invitation cards for Google, Outlook, iCloud, and Zoom invites with local timezone display, meeting join links, and direct Yes / Maybe / No RSVP replies.
- **Verification codes.** Extracts sign-in codes from incoming mail into a quick banner, list chip, and notification with one-click or automatic clipboard copy. Codes stay in memory for 10 minutes and are never written to disk.
- **Read receipts.** Per-recipient private pixel tokens backed by `services/receipts` that filter out Apple Mail Privacy Protection prefetches, bots, security scanners, and your own opens. Your Sent copy stays clean.
- **Command palette.** `⌘K` searches commands, mail, contacts, folders, and settings with nested pages for snooze, move, theme, and layout.
- **Local CLI & Agent Skill.** The `flint` command (**Settings → Agents**) lets scripts and local agents (Claude Code, Cursor, Codex, Gemini CLI, etc.) run headless (`flint daemon start` / `--autostart`), read, search with cursor pagination, triage or permanently delete mail, manage contacts, rules, templates, signatures and settings, export `.eml`, draft with attachments/stdin, and send mail through a local Unix socket with per-capability permissions and in-app send approval.

```sh
flint daemon start                                  # optional headless background mode
flint status
flint list --unread --limit 25
flint search "from:carla has:attachment"
flint read 4821
flint draft --to carla@example.com --subject "Report" --body - --attach report.pdf
flint reply 4821 --body "Thanks, that works."
flint delete-forever 4821 --yes
```

## Privacy

Mail is cached locally in SQLite (`node:sqlite` + FTS5) on your Mac. Flint talks only to your configured mail servers and — only when you explicitly send a tracked message — to the read receipts service (`services/receipts`, self-hostable). There is no Flint cloud account, no built-in telemetry, and no background AI uploads. Local agents communicate strictly over a user-owned Unix domain socket authenticated by a local token.

## Build from source

Requires Node 22.5+ and pnpm 10.

```sh
pnpm install
pnpm dev            # run the app with hot reload
pnpm test           # unit and integration tests across core, cli, desktop
scripts/dist.sh     # build macOS .app / .dmg / .zip in apps/desktop/release
```

### Repository layout

- `packages/core` — `@flint/core`: IMAP/SMTP & Exchange EWS sync engine, SQLite store, threading & subject aggregation, categorizer, rules, HTML sanitizer, receipts client, scheduler, local agent Unix-socket server & Agent Skill manager.
- `apps/desktop` — Electron + React desktop app (Foxmail-style three-pane UI, Contacts view, 6-tab Settings, Command Palette).
- `apps/cli` — `@flint/cli`: the `flint` command-line client and agent guide (`docs/AGENTS.md`).
- `services/receipts` — Optional Cloudflare Worker + D1 read receipts service.
- `docs/SPEC.md` — Architecture and behavior specification.
- `DESIGN.md` — Visual design system.

## License

[MIT](LICENSE)
