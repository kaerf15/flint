/** Text for `flint agents` (and `flint help agents`). apps/cli/AGENTS.md and docs/AGENTS.md hold the same text; a test keeps them equal. */
export const AGENT_GUIDE = `Flint for scripts and AI agents

Flint must be running (GUI app or headless daemon via "flint daemon start", or pass --autostart / FLINT_AUTOSTART=1).
Every command accepts --json (machine output on stdout) and
--as <name> (the name shown in Agent Activity; default $FLINT_AGENT or "cli").

IDs (all positive integers)
  thread id       "flint list", "flint search", "flint invites"; used by read, archive, trash, delete-forever, pin, snooze, move, categorize, reply, forward, rsvp
  message id      printed as "Message N" in "flint read"; used by unsubscribe, export
  attachment id   printed in "flint read" as "attachment N"; used by "flint attachment"
  draft id        printed by draft, reply, forward; used by send, draft-show, draft-update, draft-delete
  scheduled id    "flint queue", and the scheduledId from "flint send --json"; used by cancel, approve, deny
  tracked id      "flint receipts"; used by "flint receipts <id>"
  rule/template/signature id  from "flint rules", "flint templates", "flint signatures"
  undo token      printed after every reversible thread action as "Undo: flint undo <token>"

Exit codes
  0   success
  1   runtime error (not found, invalid input, permission denied, conflict)
  2   Flint is not running, or the watch stream ended
  64  usage error (unknown command or option)
With --json, errors are one JSON line on stderr: {"ok":false,"error":{"code":"...","message":"..."}}.
Codes: not_found, invalid, auth, network, permission, conflict, internal, usage.

JSON on success (stdout)
  status          {running,sync,counts:{inbox,pinned,drafts,snoozed,scheduled,awaitingApproval}}
  sync            {synced:true,account?:string}
  daemon          status: {running,mode,pid,socketPath}; start: {started,alreadyRunning?,pid,socketPath}; stop: {stopped,pid}
  list, search    {"items":[{id,subject,participants,unreadCount,lastDate,sizeBytes,...}],"bundles":[],"nextCursor":string|null}
  quota           [{accountId,email,provider,server:{usedBytes,limitBytes,percent,root?}|null,serverNote?,local:{messages,bytes,folders}}]
  load-older      {loaded,hasMore}
  read            {id,accountId,subject,messages:[{id,from,to,cc,date,text,html,attachments:[{id,filename,size}]}]}
  archive, pin, unpin, mark-read, unread, spam, mute, unmute, unsnooze, move, snooze, categorize
                  {undoToken,threadIds}
  trash           {undoToken,threadIds,permanent:false,freesQuota:false}   # recoverable; does NOT free quota
  delete-forever  {deleted,threadIds,permanent:true}                       # permanent; requires --yes
  empty-trash     {deleted,accountId,permanent:true}                       # permanent; requires --yes
  block, unblock  {blocked|unblocked:pattern}
  blocked         [{pattern,createdAt}]
  draft, draft-show, draft-update, reply, forward   the draft {id,to,cc,subject,attachments,...}
  draft-delete    {deleted:draftId}
  send            {scheduledId,sendAt,undoUntil,status}   status: pending, awaiting_approval, failed, cancelled
  approve, deny   the updated scheduled send {id,draftId,status,sendAt,...}
  cancel          the draft that was kept
  queue           [{id,draftId,subject,to,sendAt,status,requestedBy}]
  drafts          [{id,to,subject,...}]
  templates       [{id,name,subject,html}]
  template        list/save/delete
  signatures      [{id,name,html,accountIds,defaultNew,defaultReply}]
  signature       list/save/delete
  rules           [{id,name,enabled,accountId,match,conditions,actions}]
  rule            list/add/enable/disable/delete/apply
  settings        get: settings object (or {key,value}); set: {key,value}
  folders         [{id,account,name,role,unread,total}]
  folder          create: {id,accountId,path,name,role,unread,total}
  attachment      {path}
  export          {path}
  contacts        [{email,name,score}]
  contact         list: [{email,name,score}]; save: {email,name,score}; delete: {deleted}
  receipts        list: [{trackedId,subject,summary}]; with an id: {recipients:[{email,status,openCount}]}
  invites         [{threadId,accountId,subject,invite:{title,start,end,allDay,state,yourResponse,organizerName}}]
  rsvp            the invitation {title,start,end,yourResponse,yourNote,...}
  activity        [{id,at,agent,method,summary,status,detail}]
  account         list: [{id,email,name,provider,enabled,...}]; show/add/update: the account (provider: gmail|imap|ews); sync: {synced:true,account?}; remove: {removed,id,email}; test: {ok,imap,smtp,provider?}; autoconfig: {provider,imapHost,...}|null
  watch           one event per line: {"type":"new_mail"|"receipt"|"send"|"mail_changed"|"sync"|...}

Approval flow
  Settings, Agents sets what agents may do. With sending on "ask", "flint send" returns status
  awaiting_approval and nothing is sent until the user approves it in Agent Activity, or approves it
  from the CLI with "flint approve <scheduledId>" (interactive confirmation, or "--yes" ONLY after
  explicit human confirmation), or denies/cancels it with "flint deny <scheduledId>" / "flint cancel <scheduledId>".
  With "deny", send fails with code permission.
  "flint unsubscribe" and "flint rsvp" are refused while sending is "ask" or "deny", because they send mail
  (or change the user's calendar) without an approval step.
  With modify on "deny", only read commands work.
  Account, settings writes, and CLI send approvals ("flint account add|update|remove|test|autoconfig",
  "flint settings set", "flint approve|deny") follow Settings, Agents -> Manage accounts.

Delete semantics (Trash vs permanent deletion)
  flint trash <ids...>              moves threads to Trash (recoverable; undoable; does NOT free mailbox quota)
  flint delete-forever <ids...> --yes  permanently expunges threads from server & local DB (irreversible; frees quota)
  flint empty-trash [--account] --yes  permanently expunges all mail currently in Trash (irreversible; frees quota)

Search operators ("flint search <query>")
  from: to: cc: subject: in: account:   in: takes inbox, sent, drafts, trash, spam, archive or a folder name
  has:attachment   is:unread  is:read  is:pinned  is:snoozed   before:YYYY-MM-DD  after:YYYY-MM-DD
  larger:SIZE  smaller:SIZE   (e.g. larger:5MB, smaller:100KB, larger:1.5G)
  A leading - negates ("-from:news"), "quoted phrases" match exactly.
  Anything else (filename:, label:) is treated as plain text and a warning goes to stderr.
  Pass --account <email> to limit to one account. Pass --sort newest|oldest|size to control ordering.
  Add --server to also search the mail server for older matches.
  Pass --limit <1..500> and --cursor <nextCursor> on "flint list" or "flint search" to page through results;
  use "flint load-older" to pull older mail from the server.

Recipes
  Headless background daemon (no GUI window)
    flint daemon start                    # start Flint headless in the background
    flint daemon status                   # check whether GUI or headless daemon is running
    flint daemon stop                     # stop the headless daemon
    flint --autostart list --unread       # auto-start headless daemon if Flint is closed
  Storage cleanup & quota
    flint quota                           # server IMAP quota + local per-folder storage totals
    flint search "larger:5MB" --sort size --limit 50   # find largest threads
    flint list --view trash --sort size --limit 50     # inspect Trash by size
    flint delete-forever <threadId...> --yes           # permanently erase (frees quota)
    flint empty-trash --yes                            # permanently empty Trash (frees quota)
  Triage unread people mail
    flint list --unread --category people --limit 25 --json
    flint read <threadId>                 # text; HTML mail is converted, links shown as [text](url)
    flint archive <threadId>              # or: pin, snooze <id> tomorrow, move <id> Receipts, spam, mute
    flint delete-forever <threadId> --yes # permanently delete from server and local store (irreversible)
    flint empty-trash --yes               # permanently empty Trash (--account <email> for one account)
    flint undo <token>                    # if a reversible action was a mistake
  Draft, attach, edit, send, or cancel
    echo "Body from stdin" | flint draft --to a@b.co --subject "Report" --body - --attach report.pdf
    flint draft-show 12                   # inspect draft body and attachments
    flint draft-update 12 --subject "Final" --attach appendix.pdf
    flint reply <threadId> --body "Thanks, on it."   # prints: Draft 12 created.
    flint send 12                                    # or one-step: flint send --to a@b.co --subject "Hi" --body "Hello" --attach a.pdf
    flint approve <scheduledId> [--yes]              # approve awaiting send (use --yes ONLY after explicit human confirmation)
    flint deny <scheduledId>                         # deny an awaiting send
    flint cancel <scheduledId>                       # within the undo window or while awaiting approval
  Templates, signatures, rules and settings
    flint template save --name "Intro" --subject "Hello" --body "Nice to meet you."
    flint signature save --name "Work" --body "Best,\\nAlex" --default-new
    flint rule add --name "Newsletters" --where "from:contains:substack.com" --do category:newsletters --do mark_read
    flint rule apply
    flint settings get sync.pollIntervalMinutes
    flint settings set sync.pollIntervalMinutes 5
  Sync immediately or watch live events
    flint sync [account]                             # trigger immediate sync (alias of flint account sync)
    flint watch --type new_mail,receipt --reconnect  # stream events as JSON lines
  Answer a calendar invitation
    flint invites                         # upcoming invitations, YOU = your current answer
    flint rsvp <threadId> yes             # or maybe, no; --note "text" is sent to the organizer
  Find an attachment or export raw .eml
    flint search "has:attachment from:cindy invoice" --account me@example.com --json
    flint read <threadId>                 # lists "Message N" and "attachment N"
    flint attachment <N>                  # saves the file and prints its path
    flint export <messageId>              # exports raw .eml to Downloads (or --out <path>)
  Manage contacts
    flint contacts "cindy"                # search contacts (omit query to list all)
    flint contact save cindy@x.co --name "Cindy"
    flint contact delete cindy@x.co
`;
