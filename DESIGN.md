# Flint Design System

Flint is a calm, fast, local-first macOS desktop mail client with a Foxmail-inspired three-pane layout, hairline separation over heavy chrome, crisp cobalt accent (`#2563EB` light / `#4C8DFF` dark), and native macOS typography.

## 1. Principles

1. **Hairlines over heavy chrome.** Depth comes from subtle plane luminance steps (`--plane-0` through `--plane-3`) and `1px` `--line` hairlines.
2. **One cobalt accent.** Blue marks active selection, unread dots, focus rings, links, and the single primary action in view (Send / Write). `ok` / `danger` / `warn` are status colors only, never large surfaces.
3. **Calm density & instant response.** Every mail action updates optimistically on the first frame. Lists are virtualized for smooth 60fps scrolling.
4. **Honest states.** Read receipts, sync indicators, and agent approvals show only what is actually known.
5. **Brand mark.** Cobalt continuous-corner squircle carrying a sculpted white origami envelope paired with a faceted warm-amber Flint spark (`apps/desktop/build/icon.svg`, `FlintMark.tsx`).

## 2. Color Tokens (`apps/desktop/src/renderer/src/styles/tokens.css`)

Components never use raw hex; `tokens.test.ts` enforces contrast floors in both themes and under `prefers-contrast: more`.

| Token | Dark | Light | Use |
|---|---|---|---|
| `--rail-bg` | `#121419` | `#E7EAEF` | Collapsed slim navigation rail |
| `--plane-0` | `#16181D` | `#F3F5F8` | Left sidebar, title bar strip |
| `--plane-1` | `#1B1E24` | `#FFFFFF` | Thread list / contacts list canvas |
| `--plane-2` | `#13151A` | `#F4F6F9` | Reader, composer canvas, settings background |
| `--plane-3` | `#20242C` | `#FFFFFF` | Message cards, floating popovers, menus, dialogs, toasts |
| `--deep` | `#0B0D11` | `#14171D` | Code wells (raw source, verification codes) |
| `--fg` | `#EEF1F6` | `#1F2329` | Primary text |
| `--fg-2` | ink .86 | ink .85 | Secondary body text, nav items |
| `--fg-3` | ink .60 | ink .64 | Metadata, snippets, timestamps, labels |
| `--fg-4` | ink .30 | ink .30 | Disabled controls only |
| `--hover` / `--active` | ink .05 / .09 | ink .045 / .08 | Row hover, pressed, skeleton blocks |
| `--line` / `--line-strong` | ink .08 / .18 | ink .08 / .18 | Pane dividers, hairlines, control borders |
| `--accent` / `--accent-hover` | `#4C8DFF` / `#6FA3FF` | `#2563EB` / `#1D4ED8` | Selection, links, primary actions |
| `--accent-fg` | `#FFFFFF` | `#FFFFFF` | Text on accent fills |
| `--accent-soft` | blue .15 | blue .10 | Selected rows, active nav items |
| `--danger` / `--ok` / `--warn` | `#F06055` / `#4FBF85` / `#E5A93C` | `#D93025` / `#1A7F4B` / `#B4690E` | State indicators only |

## 3. Typography

- **UI & Mail Headers:** Clean macOS sans-serif (`-apple-system`, `SF Pro Text`, `PingFang SC`, bundled Geist fallback) for crisp Chinese & Latin legibility.
- **Data (`.t-data`):** Tabular numerals (`font-variant-numeric: tabular-nums`) for timestamps, unread badges, counts, sizes, and keyboard shortcuts.
- **Message Body (`.t-message`):** `14.5px / 22px` for plain-text mail and the TipTap compose editor so composed text matches HTML mail cleanly.

## 4. Layout

macOS window with `titleBarStyle: hiddenInset`. Traffic lights sit over the top-left of the sidebar; draggable title strips span the top of every pane.

```
┌────────────┬──────────────────┬─────────────────────────────────┐
│ sidebar    │ list             │ reader / detail                 │
│ plane-0    │ plane-1          │ plane-2                         │
│ 216px      │ 340px            │ flex                            │
└────────────┴──────────────────┴─────────────────────────────────┘
```

- **Mail view:** Left sidebar (search, `写邮件`, unified & per-account folders, footer switcher `邮件 / 联系人 / 设置`), middle virtualized thread list (date groups, unread dot, hover Star + Delete), right reading pane (toolbar, newest message expanded on top, older messages collapsed below, sandboxed HTML mail iframes, inline reply dock).
- **Contacts view:** Left sidebar (search, `新建联系人`, flat `全部联系人` / `常用联系人` filter rows with live counts, footer switcher), middle contacts list, right contact detail card + received/sent/attachment correspondence history + on-demand server history search.
- **Composer & Inline Reply:** Recipient chips (`To` / `Cc` / `Bcc`) with empty-focus frequent contacts, arbitrary substring autocomplete, and Foxmail-style `+` multi-select contact directory popover; formatting bar, attachments, signatures, templates, read-receipt toggle, and send-later picker.
- **Settings:** 6-tab top bar (`通用` / `账户` / `签名` / `模板` / `规则` / `智能体`), covering appearance, notifications, sync cadence, account management, signatures, templates, mail rules + blocked senders, and local CLI / Agent Skill & per-capability agent permissions.
- **Command Palette (`⌘K`):** Fast unified search across commands, mail, contacts, folders, and settings.

## 5. Icons & Motion

- `lucide-react` icons (`1.5–1.8` stroke), `--fg-2`/`--fg-3` by default, `--accent` only for active nav items and primary actions.
- Fast `150ms cubic-bezier(.2,0,0,1)` transitions for hover/press/focus; instant under `prefers-reduced-motion`.
- Toasts rest at bottom-right (`--s-4`), displaying concise action feedback and optional `撤销` buttons.
