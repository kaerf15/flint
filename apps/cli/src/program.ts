import { Command } from "commander";
import { collect, type CliClient, type Ctx } from "./ctx";
import { act, categorize, move, snooze, VERBS } from "./commands/actions";
import { attachment, block, blocked, cancel, contactDelete, contacts, contactSave, deleteDraft, drafts, exportMail, folderCreate, folders, queue, undo, unsubscribe } from "./commands/manage";
import { AGENT_GUIDE } from "./agent-guide";
import { draft, forward, reply, send } from "./commands/compose";
import { invites, rsvp } from "./commands/invites";
import { list, read, search } from "./commands/read";
import { accounts, activity, receipts, status, watch } from "./commands/misc";
import { accountAdd, accountAutoconfig, accountList, accountRemove, accountShow, accountSync, accountTest, accountUpdate } from "./commands/accounts";
import { makeStyle } from "./style";

export type Deps = {
  connect(agent: string): CliClient;
  stdout(text: string): void;
  stderr(text: string): void;
  isTTY: boolean;
  columns: number;
  now(): Date;
  env: Record<string, string | undefined>;
  readFile(path: string): Promise<string>;
  sleep(ms: number): Promise<void>;
};

const EXAMPLES: Record<string, string> = {
  status: "flint status\n  flint status --json",
  sync: "flint sync\n  flint sync me@example.com",
  accounts: "flint accounts",
  account: 'flint account list\n  flint account show me@gmail.com\n  flint account sync me@gmail.com\n  flint account add --email me@gmail.com --name "Alex" --provider gmail --password-env GMAIL_APP_PASSWORD\n  flint account add --email me@corp.com --name "Alex" --provider ews --password-env CORP_PW\n  flint account update me@gmail.com --name "Alex Rivera" --color "#5f8fb5"\n  flint account remove me@gmail.com --yes',
  list: 'flint list --unread --limit 10\n  flint list --view pinned\n  flint list --category newsletters --account me@example.com',
  read: "flint read 1234\n  flint read 1234 --raw\n  flint read 1234 --json",
  search: 'flint search "from:cindy has:attachment"\n  flint search "invoice" --account me@example.com --limit 5',
  draft: 'flint draft --to cindy@example.com --subject "Lunch" --body "Are you free Friday?"\n  flint draft --to a@b.co --cc c@d.co --body-file note.txt',
  reply: 'flint reply 1234 --body "Thanks, on it."\n  flint reply 1234 --all --body "Works for me."',
  forward: 'flint forward 1234 --to cindy@example.com --body "FYI"',
  send: 'flint send 12\n  flint send 12 --at "2026-10-26 09:00"\n  flint send 12 --at tomorrow\n  flint send --to a@b.co --subject Hi --body "Hello"',
  archive: "flint archive 1234 1235 1236",
  trash: "flint trash 1234",
  pin: "flint pin 1234",
  unpin: "flint unpin 1234",
  "mark-read": "flint mark-read 1234 1235",
  unread: "flint unread 1234",
  spam: "flint spam 1234",
  snooze: "flint snooze 1234 2h\n  flint snooze 1234 tomorrow\n  flint snooze 1234 monday\n  flint snooze 1234 \"2026-10-26 09:00\"",
  move: "flint move 1234 Receipts\n  flint move 1234 inbox",
  categorize: "flint categorize 1234 notifications\n  flint categorize 1234 people --sender",
  receipts: "flint receipts\n  flint receipts 7",
  activity: "flint activity --limit 50",
  attachment: "flint read 1234          # shows 'attachment 12'\n  flint attachment 12",
  cancel: "flint cancel 3",
  undo: "flint undo <token printed after an action>",
  unsubscribe: "flint unsubscribe 70   # message id from flint read",
  block: "flint block spammer@example.com\n  flint block '*@junk.example'",
  unblock: "flint unblock spammer@example.com",
  blocked: "flint blocked\n  flint blocked --json",
  folders: "flint folders\n  flint folders --account me@example.com",
  folder: "flint folder create Receipts\n  flint folder create Projects/2026 --account me@example.com",
  export: "flint export 70\n  flint export 70 --out ~/Desktop/mail.eml",
  drafts: "flint drafts",
  "draft-delete": "flint draft-delete 12",
  queue: "flint queue",
  contacts: "flint contacts\n  flint contacts cin\n  flint contacts cin --limit 5",
  contact: 'flint contact list\n  flint contact save cindy@example.com --name "Cindy"\n  flint contact delete cindy@example.com',
  invites: "flint invites\n  flint invites --account me@example.com --limit 10 --json",
  rsvp: 'flint rsvp 1234 yes\n  flint rsvp 1234 maybe --note "Might be 10 minutes late"\n  flint rsvp 1234 no',
  watch: "flint watch --type new_mail,receipt --reconnect",
};

const VERB_HELP: Record<string, string> = {
  archive: "Archive threads", trash: "Move threads to trash", pin: "Pin threads", unpin: "Unpin threads",
  "mark-read": "Mark threads read (flint read prints a thread)", unread: "Mark threads unread", spam: "Mark threads as spam",
  mute: "Mute threads (new replies skip the inbox)", unmute: "Unmute threads", unsnooze: "Bring snoozed threads back now",
};

export function buildProgram(deps: Deps, jsonMode = false): Command {
  const program = new Command("flint")
    .description("Read and act on your Flint mail from the terminal. Flint must be running.")
    .option("--json", "print JSON instead of text")
    .option("--as <agent>", "name shown in Agent Activity (default: $FLINT_AGENT or cli)")
    .exitOverride() // before subcommands are added so they inherit it
    .configureOutput({ writeOut: deps.stdout, writeErr: jsonMode ? () => {} : deps.stderr }) // with --json, run() prints the error as JSON
    .showHelpAfterError("Run flint --help for the command list.");

  const ctxFor = (cmd: Command): Ctx => {
    const o = cmd.optsWithGlobals<{ json?: boolean; as?: string }>();
    const agent = o.as ?? deps.env.FLINT_AGENT ?? "cli";
    return {
      client: deps.connect(agent),
      json: o.json === true,
      out: (line) => deps.stdout(`${line}\n`),
      warn: (line) => deps.stderr(`${line}\n`),
      sleep: deps.sleep,
      now: deps.now(),
      style: makeStyle(deps.isTTY && o.json !== true),
      width: Math.max(60, deps.columns),
      readFile: deps.readFile,
      env: deps.env,
    };
  };

  const command = (name: string, description: string, helpKey = name): Command => {
    const c = program.command(name).description(description).option("--json", "print JSON instead of text").option("--as <agent>", "name shown in Agent Activity");
    const ex = EXAMPLES[helpKey];
    if (ex) c.addHelpText("after", `\nExamples:\n  ${ex}`);
    return c;
  };

  const subcommand = (parent: Command, name: string, description: string): Command =>
    parent.command(name).description(description).option("--json", "print JSON instead of text").option("--as <agent>", "name shown in Agent Activity");

  command("status", "Show whether Flint is running, sync state and counts").action(async (_o, cmd: Command) => status(ctxFor(cmd)));
  command("sync", "Trigger an immediate sync for one or all accounts")
    .argument("[account]", "account id or email (omit for all accounts)")
    .action(async (target: string | undefined, _o, cmd: Command) => accountSync(ctxFor(cmd), target));
  command("accounts", "List accounts").action(async (_o, cmd: Command) => accounts(ctxFor(cmd)));

  const account = command("account", "Inspect, add, test, update or remove mail accounts");
  const sub = (name: string, description: string): Command => subcommand(account, name, description);
  const serverOpts = (c: Command): Command => c
    .option("--ews-url <url>", "Exchange EWS server hostname or URL (implies --provider ews on add/test)")
    .option("--imap-host <host>", "IMAP server hostname (or Exchange EWS host)")
    .option("--imap-port <port>", "IMAP / EWS port (1 to 65535)")
    .option("--imap-secure", "use implicit TLS/SSL (or HTTPS for EWS)")
    .option("--no-imap-secure", "use STARTTLS / plain (or HTTP for EWS)")
    .option("--smtp-host <host>", "SMTP server hostname")
    .option("--smtp-port <port>", "SMTP port (1 to 65535)")
    .option("--smtp-secure", "use implicit TLS/SSL for SMTP")
    .option("--no-smtp-secure", "use STARTTLS / plain for SMTP")
    .option("--username <username>", "login username (supports DOMAIN\\user for Exchange)");
  const passwordOpts = (c: Command): Command => c
    .option("--password <password>", "account or app-specific password")
    .option("--password-file <path>", "read password from a file")
    .option("--password-env <var>", "read password from an environment variable");

  const explicitBool = (cmd: Command, key: string): boolean | undefined =>
    cmd.getOptionValueSource(key) === "cli" ? Boolean(cmd.opts()[key]) : undefined;
  const withExplicitServerBools = <T extends Record<string, unknown>>(cmd: Command, o: T): T => ({
    ...o,
    imapSecure: explicitBool(cmd, "imapSecure"),
    smtpSecure: explicitBool(cmd, "smtpSecure"),
  });

  sub("list", "List accounts").action(async (_o, cmd: Command) => accountList(ctxFor(cmd)));
  sub("show", "Show full configuration for one account")
    .argument("<account>", "account id or email")
    .action(async (target: string, _o, cmd: Command) => accountShow(ctxFor(cmd), target));
  sub("autoconfig", "Detect IMAP/SMTP or Exchange EWS servers for an email address")
    .argument("<email>")
    .action(async (email: string, _o, cmd: Command) => accountAutoconfig(ctxFor(cmd), email));
  serverOpts(passwordOpts(sub("test", "Test IMAP/SMTP or Exchange EWS credentials without saving")))
    .requiredOption("--email <email>", "email address")
    .option("--name <name>", "sender display name")
    .option("--provider <provider>", "gmail, imap or ews")
    .action(async (o, cmd: Command) => accountTest(ctxFor(cmd), withExplicitServerBools(cmd, o)));
  serverOpts(passwordOpts(sub("add", "Add (or re-authenticate) a password / app-password / Exchange EWS mail account")))
    .requiredOption("--email <email>", "email address")
    .option("--name <name>", "sender display name", "")
    .option("--provider <provider>", "gmail, imap or ews")
    .action(async (o, cmd: Command) => accountAdd(ctxFor(cmd), withExplicitServerBools(cmd, o)));
  serverOpts(passwordOpts(sub("update", "Update an existing account's profile, visibility, servers or password")))
    .argument("<account>", "account id or email")
    .option("--name <name>", "sender display name")
    .option("--color <color>", 'accent hex color, or "none" to clear')
    .option("--enable", "enable syncing for this account")
    .option("--disable", "disable syncing for this account")
    .option("--unified", "include this account in the unified inbox")
    .option("--no-unified", "hide this account from the unified inbox")
    .option("--sort-order <n>", "display order integer")
    .option("--aliases <emails>", "sender aliases, repeat or comma-separate", collect, [])
    .option("--clear-aliases", "remove all aliases")
    .action(async (target: string, o, cmd: Command) => accountUpdate(ctxFor(cmd), target, {
      ...withExplicitServerBools(cmd, o),
      unified: explicitBool(cmd, "unified"),
    }));
  sub("remove", "Remove an account and its local mail")
    .argument("<account>", "account id or email")
    .option("-y, --yes", "confirm removing the account and all of its local mail")
    .action(async (target: string, o, cmd: Command) => accountRemove(ctxFor(cmd), target, o));
  sub("sync", "Trigger an immediate sync for one or all accounts")
    .argument("[account]", "account id or email (omit for all accounts)")
    .action(async (target: string | undefined, _o, cmd: Command) => accountSync(ctxFor(cmd), target));

  command("list", "List threads")
    .option("--view <view>", "inbox, pinned, sent, drafts, archive, trash, spam, snoozed or blocked", "inbox")
    .option("--account <email>", "only this account (without it, accounts hidden from the unified inbox are left out)")
    .option("--unread", "only unread threads")
    .option("--focused", "inbox only: people threads, others folded away")
    .option("--category <name>", "inbox only: people, notifications or newsletters")
    .option("--limit <n>", "how many threads (1 to 200)", "25")
    .action(async (o, cmd: Command) => list(ctxFor(cmd), o));

  command("read", "Print a thread as text")
    .argument("<threadId>")
    .option("--raw", "print bodies as stored, without converting HTML")
    .action(async (id: string, o, cmd: Command) => read(ctxFor(cmd), id, o));

  command("search", "Search mail (supports from:, to:, cc:, subject:, has:attachment, is:unread, before:, after:)")
    .argument("<query>")
    .option("--account <email>", "only this account")
    .option("--limit <n>", "how many threads (1 to 200)", "25")
    .option("--server", "also search the mail server and fetch older matches that are not on this computer yet")
    .action(async (q: string, o, cmd: Command) => search(ctxFor(cmd), q, o));

  const composeOpts = (c: Command): Command => c
    .option("--to <address>", "recipient, repeat or comma-separate", collect, [])
    .option("--cc <address>", "cc recipient", collect, [])
    .option("--bcc <address>", "bcc recipient", collect, [])
    .option("--subject <text>", "subject line")
    .option("--body <text>", "message text")
    .option("--body-file <path>", "read message text from a file");

  composeOpts(command("draft", "Create a draft (does not send)")).option("--account <email>", "send from this account")
    .action(async (o, cmd: Command) => draft(ctxFor(cmd), o));
  composeOpts(command("reply", "Create a reply draft for a thread")).argument("<threadId>").option("--all", "reply to everyone")
    .action(async (id: string, o, cmd: Command) => reply(ctxFor(cmd), id, o));
  composeOpts(command("forward", "Create a forward draft for a thread")).argument("<threadId>")
    .action(async (id: string, o, cmd: Command) => forward(ctxFor(cmd), id, o));
  composeOpts(command("send", "Send a draft, or draft and send in one step")).argument("[draftId]")
    .option("--account <email>", "send from this account")
    .option("--at <when>", 'send later: 2h, tomorrow, monday, "2026-10-26 09:00"')
    .action(async (id: string | undefined, o, cmd: Command) => send(ctxFor(cmd), id, o));

  for (const verb of Object.keys(VERBS)) {
    command(verb, VERB_HELP[verb] ?? verb)
      .argument("<threadId...>")
      .action(async (ids: string[], _o, cmd: Command) => act(ctxFor(cmd), verb, ids));
  }

  command("snooze", "Hide a thread until later")
    .argument("<threadId>").argument("<when>", "2h, 30m, tomorrow (8am), monday, 2026-10-26, \"2026-10-26 09:00\"")
    .action(async (id: string, when: string, _o, cmd: Command) => snooze(ctxFor(cmd), id, when));
  command("move", "Move a thread to a folder by name, path or role")
    .argument("<threadId>").argument("<folder>")
    .action(async (id: string, folder: string, _o, cmd: Command) => move(ctxFor(cmd), id, folder));
  command("categorize", "Move a thread to People, Notifications or Newsletters")
    .argument("<threadId>").argument("<category>", "people, notifications or newsletters")
    .option("--sender", "also file future mail from the same sender there")
    .action(async (id: string, category: string, o: { sender?: boolean }, cmd: Command) => categorize(ctxFor(cmd), id, category, o));
  command("attachment", "Save an attachment to the downloads folder and print its path")
    .argument("<attachmentId>").action(async (id: string, _o, cmd: Command) => attachment(ctxFor(cmd), id));
  command("export", "Export a raw message (.eml) to Downloads or a custom path")
    .argument("<messageId>")
    .option("--out <path>", "destination .eml file path")
    .action(async (id: string, o: { out?: string }, cmd: Command) => exportMail(ctxFor(cmd), id, o));
  command("cancel", "Cancel a queued send (it stays a draft)")
    .argument("<scheduledId>").action(async (id: string, _o, cmd: Command) => cancel(ctxFor(cmd), id));
  command("undo", "Undo an action using the token printed after it")
    .argument("<token>").action(async (t: string, _o, cmd: Command) => undo(ctxFor(cmd), t));
  command("unsubscribe", "Unsubscribe from the sender of a message (not allowed while sending needs approval)")
    .argument("<messageId>").action(async (id: string, _o, cmd: Command) => unsubscribe(ctxFor(cmd), id));
  command("block", "Block a sender address or pattern")
    .argument("<pattern>").action(async (p: string, _o, cmd: Command) => block(ctxFor(cmd), p, true));
  command("unblock", "Unblock a sender address or pattern")
    .argument("<pattern>").action(async (p: string, _o, cmd: Command) => block(ctxFor(cmd), p, false));
  command("blocked", "List blocked senders").action(async (_o, cmd: Command) => blocked(ctxFor(cmd)));
  command("folders", "List folders (use a name with flint move)")
    .option("--account <email>", "only this account").action(async (o, cmd: Command) => folders(ctxFor(cmd), o));
  const folderCmd = command("folder", "Manage folders");
  subcommand(folderCmd, "create", "Create a folder on the mail server")
    .argument("<name>", "folder name or path")
    .option("--account <email>", "account email (required when multiple accounts exist)")
    .action(async (name: string, o: { account?: string }, cmd: Command) => folderCreate(ctxFor(cmd), name, o));
  command("drafts", "List drafts").action(async (_o, cmd: Command) => drafts(ctxFor(cmd)));
  command("draft-delete", "Delete a draft").argument("<draftId>").action(async (id: string, _o, cmd: Command) => deleteDraft(ctxFor(cmd), id));
  command("queue", "List queued, scheduled and awaiting-approval sends").action(async (_o, cmd: Command) => queue(ctxFor(cmd)));
  command("contacts", "List or search contacts by name or address")
    .argument("[query]").option("--limit <n>", "how many (1 to 200)", "25")
    .action(async (q: string | undefined, o, cmd: Command) => contacts(ctxFor(cmd), q, o));
  const contactCmd = command("contact", "Manage contacts (list, save, delete)");
  const contactSub = (name: string, desc: string): Command => subcommand(contactCmd, name, desc);
  contactSub("list", "List or search contacts")
    .argument("[query]").option("--limit <n>", "how many (1 to 200)", "25")
    .action(async (q: string | undefined, o, cmd: Command) => contacts(ctxFor(cmd), q, o));
  contactSub("save", "Create or update a contact")
    .argument("<email>").option("--name <name>", "display name").option("--rename <oldEmail>", "replace an existing contact address")
    .action(async (email: string, o: { name?: string; rename?: string }, cmd: Command) => contactSave(ctxFor(cmd), email, o));
  contactSub("delete", "Delete a contact")
    .argument("<email>")
    .action(async (email: string, _o, cmd: Command) => contactDelete(ctxFor(cmd), email));
  command("receipts", "List tracked mail, or show one tracked message's recipients")
    .argument("[trackedId]").option("--limit <n>", "how many (1 to 200)", "25")
    .action(async (id: string | undefined, o, cmd: Command) => receipts(ctxFor(cmd), id, o));
  command("invites", "List upcoming calendar invitations with your answer")
    .option("--account <email>", "only this account").option("--limit <n>", "how many (1 to 200)", "25")
    .action(async (o, cmd: Command) => invites(ctxFor(cmd), o));
  command("rsvp", "Answer the calendar invitation in a thread (sends your answer to the organizer)")
    .argument("<threadId>").argument("<answer>", "yes, maybe or no").option("--note <text>", "a short note sent with your answer")
    .action(async (id: string, answer: string, o, cmd: Command) => rsvp(ctxFor(cmd), id, answer, o));
  command("watch", "Stream Flint events as JSON lines until interrupted (exit 2 if Flint goes away)")
    .option("--type <types>", "only these event types, comma-separated (new_mail, receipt, send, mail_changed, sync, ...)", collect, [])
    .option("--reconnect", "keep retrying with backoff when Flint goes away")
    .action(async (o, cmd: Command) => watch(ctxFor(cmd), o));
  command("activity", "Show recent agent activity")
    .option("--limit <n>", "how many (1 to 200)", "20")
    .action(async (o, cmd: Command) => activity(ctxFor(cmd), o));

  program.command("agents").description("Guide for scripts and AI agents: IDs, JSON, exit codes, approval flow")
    .addHelpText("after", `\n${AGENT_GUIDE}`)
    .action(() => deps.stdout(AGENT_GUIDE));

  return program;
}
