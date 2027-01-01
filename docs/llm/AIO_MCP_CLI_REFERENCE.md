# LLM Reference: aio-mcp CLI

Use this when you are an AI agent running inside a local Harness-spawned CLI
session and need to inspect or repair Harness state.

## First Checks

Run commands through `$AIO_MCP`:

```bash
$AIO_MCP --help
```

Required environment for settings repair, loop control, remote-node roster
checks, and remote-node release-readiness capture:

```text
AIO_MCP
AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET
AI_ORCHESTRATOR_INSTANCE_ID
AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY
```

For settings repair, if any are missing, do not attempt privileged writes.
Report that the local Harness repair CLI environment is unavailable.

Do not print the values of these environment variables. Socket paths and instance
ids and capabilities are local auth material. Never borrow another session's
environment or pass these values in command arguments. For saved-login access,
the browser credential request tools work independently of the shell bridge.

## Main Commands

```bash
$AIO_MCP settings list [--json] [--category <category>] [--all]
$AIO_MCP settings get <key> [--json]
$AIO_MCP settings set <key> <json-value> [--json]
$AIO_MCP settings reset <key> [--json]
$AIO_MCP loop list [--all] [--limit <n>] [--json]
$AIO_MCP loop resume <loop-run-id> [--json]
$AIO_MCP loop close <loop-run-id> [--json]
$AIO_MCP plan-queue list [--all] [--json]
$AIO_MCP plan-queue resume <run-id> [--json]
$AIO_MCP plan-queue resume-item <item-id> [--json]
$AIO_MCP plan-queue move <run-id> [--to <session-id>] [--json]
$AIO_MCP plan-queue jobs [--all] [--json]
$AIO_MCP plan-queue discard <item-id> [<item-id>...] [--json]
$AIO_MCP plan-queue health [--json]
$AIO_MCP plan-queue recheck-readiness <item-id> [--json]
$AIO_MCP plan-queue start-tickets <ticket> [<ticket>...] [--json]
$AIO_MCP session set-provider <session-id> <provider> [--model <model>] [--json]
$AIO_MCP session set-account <session-id> <account> [--json]
$AIO_MCP session list-opened [--json]
$AIO_MCP session send <session-id> <message> [--json]
$AIO_MCP session set-auto-approve <session-id> on|off [--json]
$AIO_MCP session close-check <session-id> [--json]
$AIO_MCP remote-nodes [--json]
$AIO_MCP remote-nodes pair [--label <name>] [--ttl-minutes <n>] [--json]
$AIO_MCP local-ai --help
$AIO_MCP release-readiness --help
```

`loop` is how you restart a loop that has parked. Only two statuses can resume:
`paused`, and `provider-limit` with no end time. `loop list` shows exactly those
and prints the resume command for each; `--all` adds terminal runs with the
reason they cannot resume. `loop resume` re-hydrates the loop from its stored
checkpoint when the app restarted since it parked, then starts the next
iteration. It exits non-zero with the reason when the loop is terminal, unknown,
already running, or has no checkpoint.

Resuming spends provider tokens and takes effect immediately, and nothing
prompts James to approve it. That instruction is on you, not on a dialog: before
you resume a loop James did not just ask you to resume, say which loop and why.
The one hard gate is `maxSpawnDepth` — a session at the ceiling is refused,
because resuming starts new agent work. `loop list` still works there.

`loop close <loop-run-id>` ends one stored run for good, without starting it. It
is for an old paused or parked run whose chat is gone, so the app's Close button
is out of reach. Same store call as that button: the run becomes `cancelled`,
gets an end time, and `resume` then refuses it. It refuses, and changes nothing
for, a run the app holds live or is restoring, a run that already ended, and an
unknown id; it never stops a running loop. One exact id per call, no "close
all". It cannot be undone, nothing prompts James, and it has no Plan Queue or
spawn-depth rule (it starts no work). Close only a run James named, and say
which.

`plan-queue resume <run-id>` continues a paused run. Use `plan-queue list` to find it.
`plan-queue resume-item <item-id>` puts a parked job back in the queue. Find the job with
`plan-queue jobs --all`. A finished run reopens. A paused run stays paused until resumed separately.

Any ordinary Harness session can do either across projects and providers, even after a restart or
when the original session is gone. The history records the session that resumed the work. Ownership,
questions and summaries stay with the original owner. No move, adoption or handover is needed.
Workers, checkers, triage sessions and live-test children cannot resume work. Spare-time runs
remain under Harness control. Resume keeps the existing safety checks and grants no permission
to answer questions, change routing, authorise new repairs or merge without checks.

`plan-queue recheck-readiness <item-id>` sends an untouched unanswered readiness question back for fresh investigation. Use it when a supposed human blocker may be covered by current tools or repaired capabilities. Only the run's owner may call it. It supplies no answer or permission, starts no worker directly, and keeps a paused run paused. Started work, cancelled runs and choices about earlier retained branches are refused. The same action is available as `plan_queue_control` with `action: "recheck-readiness"` and `item_id`. Find the item with `plan_queue_status`. New live-test runs also investigate cached unanswered questions again; recorded human answers and skips are preserved.

`plan-queue start-tickets <ticket> [<ticket>...]` starts a Plan Queue run of Linear tickets, named like `ORC-2`, as Start does on the Plan Queue page (James, 7 December 2026). The tickets must be waiting in the calling session's folder's list on that page, and the calling session owns the run. It loads that list (replacing one the page has open for the same folder), reads each named ticket, then starts through the page's own start step, so every page rule applies: team settings, the providers a team allows, client teams refused, and one run per ticket. A session working on a Linear ticket, and a session the queue started, are refused. Use it only for work James has asked for.

Use `start_project_session` with optional `provider` and `model` to open a regular local session.
For example, add `"provider":"codex"` to the usual folder, title, prompt and requestId.
This uses normal routing without reserving a Codex account or taking it away from Plan Queue.
Use `account_trial` only for work that needs an account reservation. Both tools open ordinary
sessions that can get second opinions. A restart ends trial leases, stops their sessions even
after a provider switch, and restores the saved policies unless someone changed them.

`session list-opened` shows only the caller's open project and trial sessions, their current provider,
status and Auto-approve setting. After a restart match the original project ID (`openedId`) and
use the current `sessionId`. A copied conversation does not inherit this permission.

`session set-provider` (with optional `--model`) and `session set-account` work on this session's
children and the ordinary sessions it opened with either tool. Both also accept an exact session ID
the user typed here. **Switch a named session only when the user asked for that switch. Never switch
it because they mentioned it for reading or diagnosis.** Harness can verify the mention only.
It logs the caller, target and basis for each request. These commands use the same controls as
the message box. A busy session moves when its turn ends. Plan Queue chooses its own providers
and accounts. Use `plan_queue_control` with `set-routing` for its future sessions. A session
working on a Linear ticket keeps its provider.

`session send` sends an agent follow-up only to a session this caller opened with
`start_project_session`. For a trial use `account_trial` with action `send` and its lease.
Acceptance confirms handoff. The reply can arrive later. If delivery is unconfirmed, check
the chat before sending again. An agent message grants no user permissions.
`session set-auto-approve` is only for project and trial sessions this caller opened.
Turning it on requires the caller's own Auto-approve to be on. Naming a session or being
its parent never authorises this. `session close-check` closes only an idle temporary
project check this caller opened, with no user takeover or helper agents. Never control the Harness window.

`session set-account` stays within the current provider. Give the name from Settings → Accounts
or the account ID. An account that is switched off, or whose automatic use is set to Never, is refused, and one set to manual use only is accepted only for a session James named. Plan Queue sessions are refused: use `plan_queue_control` `set-routing`. A session on a local model, an OpenCode session not on a MiMo model, one limited to other accounts, and one that is starting, already moving or has ended are refused too, with the reason. A waiting model change is kept. A busy session moves once it is free and a sleeping one after it next wakes, and the command says so (`waits: true` with `--json`). A sleeping session starts on its current account first: if it can't, for example because that account is signed out, the session fails and the move is dropped. Quitting Harness drops a waiting move too. Use it only when James has asked for the move.

`plan-queue health` shows Queue health in the Plan Queue page's words, including where full test runs happened and,
only while tests have moved to this Mac because a test machine can't be reached, the page's notice. Use it rather than
asking James to read the page.

`plan-queue move <run-id>` makes you (or the `--to` session) the owner of a Plan
Queue run with James's authority, as Move on the Plan Queue page does. Use it only
for work James has asked you to do, typically when the owner has not answered a
`request-handover`, and say which run you moved and why. It is refused for sessions
the queue started, for a finished run with no set-aside jobs left, and while any of the
run's documents is being worked on or checked: pause the run first. The previous
owner is told unless it is asleep. `plan-queue list` shows the runs that can be moved
(every running or paused run, and finished runs in your folder that still hold
set-aside jobs; `--all` adds other folders) with their owners and the command to
take each over.

`plan-queue jobs` lists the set-aside jobs in your folder with their ids (`--all` adds
other folders). `plan-queue discard <item-id> [<item-id>...]` removes those jobs and
deletes their branches, like Discard on the Plan Queue page. You do not need to own the
run. Sessions the queue started are refused, and only parked jobs can be discarded. A
parked job always leaves the list: any work a branch held is kept for 30 days, and
`restore-discarded` on `plan_queue_control` brings a job back. Anything git will not
release stays on disk and is listed in the output. A job that fails does not
stop the others, the command exits with an error if any failed, and it is safe to run
it again.

`loop` is not `aio-loop-control`. `aio-loop-control` is the control channel
inside a running loop iteration (`complete`, `block`, `wakeup`, `fail`) and
needs `AIO_LOOP_CONTROL_FILE` in its environment. It cannot restart a parked
loop; do not report a parked loop as unresumable because that binary has no
command for it.

`orchestrator-tools`, `codemem`, `browser-gateway`, `computer-use`, and
`native-host` are forwarder subcommands. Do not run them as interactive repair
commands unless a human specifically asks you to debug the forwarder.

When the user explicitly asks for local chats they can continue, use the
`start_project_session` MCP tool. If hidden, call
`orchestrator.tool_describe({"name":"start_project_session"})` and follow
its invocation instructions. Use one call per chat. Put plans that change
the same website in one prompt in order. Write a standalone prompt for the
target folder. Leave out credentials, permissions and the current conversation.
A chat in a temporary folder stays out of the project list while it works normally.

```json
{"workingDirectory":"/tmp/example/site","title":"Website offers","prompt":"Read docs/offers.md first, then docs/prices.md.\nReport shared files. Make no changes.","requestId":"site-review-1"}
```

Report each folder's outcome and use the returned `navigation` to point the
user to the session. Only `started` confirms the provider accepted the prompt.
For `pending` or a lost reply, check again with identical arguments, including
`requestId`. Retry only failed starts once the cause is fixed. Use a fresh ID
for different inputs. Starting allows the session commands above. Reading transcripts still follows the usual access rules.

The `orchestrator-tools` forwarder exposes `request_doc_review` (args:
`artifact_path`, `title`, `source_path?`) and `get_doc_review_result` (arg:
`review_id`) as MCP tools. Use them to have James review a plan/spec/report:
build the HTML artifact with the `doc-review-artifact` skill into the workspace's
`.aio-review/` dir, call `request_doc_review`, then apply the returned decisions
to the Markdown source. These are MCP tools, not `$AIO_MCP` CLI subcommands.

It also exposes the Plan Queue tools: `plan_queue_start` (args: `kind` =
`plans` or `livetests`, optional `glob`, `worker_slots`, `verification_slots`,
`max_rounds`, `relax_settings`, `keep_on_this_mac` (keep every job on this Mac), `verifier_gates`, `post_merge_gate`, and
`workers` / `verifiers` provider-and-account choices in preference order, and one
`step_up` choice a document is handed to once when its worker fails every round — pass
those only when James asks for specific providers or accounts; optional `window_ends_at`, a 24-hour `HH:MM` at which Harness ends a `livetests` run on its own, read in the calling scheduled job's time zone (in the app's own zone when the caller is not a scheduled job; refused for `plans`; the nightly live-check run uses it, and its jobs use test computers only); optional `workspace`, the full path
of a project's top folder to start the run in instead of this session's own folder, accepted only
for a folder on James's saved Plan Queue folder list or one he linked to a Linear project (when he asks, add one with
`$AIO_MCP settings set planQueueFolders`, keeping the folders already listed); his saved Plan
Queue lists always win for any role he set; the gate lists default to this app's checklist, so pass the
target repository's own commands or `[]` for any other repository), `plan_queue_status` (`run_id?`),
`plan_queue_answer` (`item_id`, `option_id`) and `plan_queue_control`
(`action`, `run_id?`, `item_id?`, `provider?`, `routing?`, `move_in_progress?`). Use them when James asks to work through the
plan or livetest documents; ask James any question the queue sends back and
record his choice with `plan_queue_answer`. Answers still require the owner. Any ordinary session
may use `resume` with `run_id` or `resume-item` with `item_id`, without a handover,
including when the owner is gone. Spare-time runs are excluded. Any session
the queue did not start may `discard-item` a parked item or `restore-discarded` it
(do it only when James asked or you have checked its work is on the base branch; the
item records who discarded it). Once the starting
session no longer exists, another ordinary session may also adopt the run or cancel it when James asks. To take over a run whose owner is still there but
will not hand it over, use `$AIO_MCP plan-queue move <run_id>` (see Main Commands). `plan_queue_report_triage`,
`plan_queue_report_verdict` and `plan_queue_report_ready` belong to the queue's own triage,
verifier and worker sessions and are refused from anyone else (a worker may report
only its own item). The CLI commands `plan-queue resume`, `resume-item` and `discard`
call the same controls as the MCP tools.

Plan Queue action tools reply with what to do next: an accepted call ends with `Accepted. Do not send this again.`, a refused one with `Refused: <reason>. Do not retry unless the reason has changed.`, and a call that timed out says the action may still have been applied, so check the status before retrying. `plan_queue_set_aside_clear` and `plan_queue_report_triage` are the two exceptions, because their reply can mean "call again". `plan_queue_set_aside_report` names the jobs that still need an outcome instead.

`plan_queue_control` with `action: "put-checker-back"` and `provider` (for example `antigravity`) puts a reviewer Harness left out back into use. A reviewer that could not start twice in a row is left out; Harness tries it once a day for 14 days and puts it back at its first start, and after 14 days with no start it is held out until this is called. Use it when James asks. A Plan Queue worker, checker or triage session is refused.

`plan_queue_status` shows an `accountRules` line with account labels when James has set
never-use or use-last account rules.

Without `run_id`, `plan_queue_status` lists every running or paused run and every
finished run with parked documents, including branchless triage failures, plus the
ten most recent runs. Results are deduplicated and newest first. The page's list
snapshot includes those same operational runs alongside its requested recent
window (fifty by default). The list IPC's `limit` bounds that recent window only;
active runs and runs with parked work can take the total above it. Ordinary
terminal history stays bounded.

To check how a run went, call `plan_queue_status` with `run_id` and `evidence: true`.
This works for finished runs. It adds the exact words the Plan Queue page shows
(`onPage`: the run's checks line, each job's "Checked together" label and live step),
the settings, each document's commits and check receipts (`head`, `testedTree`,
`checkGroup`), and a timeline of states, `checklist-run` events, checker sessions,
`slot-wait` waits and landing timings. A long run's timeline keeps the newest 500
events and sets `earlierEventsLeftOut`. Each item's `verdictRounds` lists, per round, the
checker's accepted `plan_queue_report_verdict` call (`receipt`: checker session id, time,
verdict, finding count) beside the verdict Harness stored (`stored`) and a `comparison`
(`matches`, `differs` with the fields, `awaiting-stored-verdict`, or `no-checker-receipt` for
a round Harness judged itself); receipts outlive the checker session. Use it rather than reading the database or
asking James to look at the page. Finished runs sit in the page's collapsed History
section, not under Runs. The words come from the same code as the page, and the
component tests cover the template, so this proves the data and wording rather than
the pixels on his screen.

Plan Queue Pause stops workers, triage and checkers immediately, saving work on
each document's branch. A merge already landing finishes; Resume starts fresh
sessions on those same branches. Paused documents remain waiting, never parked
just because the run paused.

The parent's `plan_queue_control` action `set-routing` takes `run_id` and
`routing: { workers: [{ provider, model?, account_ids?, copilot_account_id? }],
verifiers: [<same choice shape>], step_up?: <same choice shape> }`, each in preference order. `workers: []`
inherits the starting session; an empty checker list means automatic selection; no `step_up` means stop and wait. This replaces the run's choice
for future sessions, including resumed parked work, triage and checkers, without
changing the saved default. Invalid or unavailable providers/accounts are refused
before saving. Per-run agent checker lists still cannot replace a protected work
Copilot seat. Only the parent may change routing, even when the run is stranded;
adopt first if authorised to change its routing. Resuming work needs no adoption.

On a running run, optional `move_in_progress: true` stops and checkpoints current
sessions and starts fresh ones using the changed choice; default false lets their
current sessions finish. Pause → set-routing → resume is the simple path. The
parent receives a routing-change message, and the log records it. Pause all and
Resume all are page controls only, unavailable through MCP.

## What This CLI May Change

There are two settings surfaces with different write boundaries. Do not confuse
them.

| Surface | Boundary |
| --- | --- |
| `set_setting` / `reset_setting` MCP tools | `open`-tier keys only. |
| `$AIO_MCP settings set` / `reset` (this CLI) | Every key. Change one only when James asks you to. |

This CLI is the trusted local repair surface, so a `read-only` or `secret`
policy tier does **not** mean you cannot change the key here. Since 4 December 2026
James decides every setting through this command as well as the Settings page ("All
of them via the CLI"), so no key is refused for being operator-only and there is no
`CLI-Write` column or `cliWritable` field. The `Policy` column and the `writable`
field describe the safe MCP tool tier only. Every write is logged as `privileged_set`
/ `privileged_reset`, and the app's settings-change hooks run for it.

Secret-tier keys are readable only through `settings list` — `settings get`
refuses them. They are writable (including `browserVaultMasterPasswordFile`), and
`set` reports only redacted old and new values. See "Redaction And Secrets" below.

Some settings are changed on their own page one step at a time under rules the schema
cannot see. This CLI writes the whole value, so it applies the same rules to the whole
change, refuses with the reason and stores nothing:

- **Claude, Codex and MiMo accounts** (`providerAccountProfiles`, `providerAccountPools`): each provider that has an
  enabled account keeps one; no account is turned on beside or in place of another until James has confirmed on the
  Accounts page that he pays for every account in that pool (the command can neither confirm nor withdraw that); a
  one-year token's switch can be turned on only once Harness has minted the token (the token's record cannot be written
  or removed, only its switch); an account a running session is using cannot be removed. `providerAccountProfiles` is the
  whole account list, so `get` it, change only what is needed and write the whole list back.
- **GitHub Copilot accounts** (`copilotAccountProfiles`, `copilotAccountRoutingRules`): an account a running session
  uses cannot be removed ("That Copilot account is in use by a running session. End or switch that session first."), and
  a routing rule cannot name an account that is not in the list ("Routing rule X references unknown profile Y").
  Removing an account from `copilotAccountProfiles` also removes its routing rules, as the page's Remove does (logged
  as a separate `privileged_set` of `copilotAccountRoutingRules`). The list's own schema keeps one default account and
  no duplicate rule target. The page's click-through confirmation for moving a protected rule to another account is not
  applied (the page lets you delete a rule without one). Resetting `copilotAccountProfiles` clears accounts and rules
  and is refused while a session uses an account.
- **Microsoft 365 "Always allow"** (`graphAlwaysAllowedChanges`): each tool must be one of the six Microsoft 365 change
  tools ("Not a Microsoft 365 change: X"), each key must be a trimmed, lower-case account email, and a tool newly added
  for an account that is not connected is refused ("X is not a connected Microsoft 365 account"), as the card does.
  Approvals the map already holds stay writable if their account has since been removed.
- **Plan Queue Linear team rules, folder links and connection**: saved only after the checks the Plan Queue page makes (below).

Every other key is checked by its own schema only, as the Settings page does. `graphClientId`, `graphAuthority` and
`graphScopesJson` are read when the Microsoft connector first starts, so changing them needs a restart (and malformed
JSON there breaks the connector). `graphAgentWritableAccountsJson`, the mailboxes agents may change, takes effect on the
next Microsoft 365 call; a malformed value there lets no mailbox be changed. `browserLocalComputerEnabled` needs a
restart; `providerSignalFenceEnabled` applies to sessions started afterwards.

`settings propose` and its approval card are gone, together with the `agentSettingProposalsEnabled` setting: they existed
only for a key `settings set` refused, and none is left. The five switches for agent powers from 1 December 2026
(`agentDeviceSignInGithubAccount`, `agentAdminActionsEnabled`, `homeBasePairingEnabled`, `homeBaseOperatorEnabled`,
`agentSafeRestartEnabled`) stay closed to the safe tools and are written the same way; only turn one on when James has
asked you to.
`planQueueAccountRules` is the never-use and use-last account list for
Plan Queue sessions and fresh automation sessions: read live, set on the Plan Queue page or by a session James asks
with `settings set` (since 4 December 2026), and it does not affect sessions James opens himself, loops, or
automations that wake an existing session.
`planQueueFolderChecklists` is the saved per-folder checklist for Plan Queue
checks and post-merge commands: it overrides the `verifier_gates` and
`post_merge_gate` a session passes to `plan_queue_start` (callers may add gates only where no
list is saved). Since 4 December 2026 a session James asks can write it with `settings set`; the commands run in a shell,
so write one only when he asks, and `get` the list first because `set` replaces all of it.
`graphAlwaysAllowedChanges` lists the Microsoft 365 changes, per account email,
that James chose "Always allow" for on the approval card: those connector calls no longer ask.
It is written by that button and cleared with "Ask every time" on the connector in Settings → MCP Servers → Connectors,
or, only when James asks, by `settings set` under the rules above. Adding to it lets connector calls run without anyone
being asked, so write it only on his explicit word.
`planQueueLinearConnection`, `planQueueLinearFolderLinks` and `planQueueLinearTeams` are the Plan Queue's saved Linear
settings: the Harness connector Linear is reached through together with the Linear user it signs in as, which Linear
projects belong to which project folder, and each Linear team's status mapping and the providers allowed to see its
ticket text. A session James asks can write all three with `settings set` (the lists since 4 December 2026, the
connection since 6 December), and they stay closed to the safe `set_setting` tool. Each is saved only after the same
check the Plan Queue page makes, through the same service. `planQueueLinearTeams` (each status must be one of the Linear
team's statuses, with the kind that was saved) and `planQueueLinearFolderLinks` (each folder must be the top folder of a
Git project, and each project one Linear lists, named by Linear's own project and team ids, not a short name like
`P-ORC-25`; a refusal names the team's projects with their ids) are refused whole when a check fails, with a reason for each row, and nothing is stored. The checks read
Linear through the saved connection and write nothing to Linear. `planQueueLinearConnection` is saved the way "Yes, use
it" on the page saves it: Harness asks the connector who it signs in as, asks again, and stores that answer, never the
value sent. Pass `{}` when Harness has one Linear connector, `{"connectorId":"<id>"}` to name one (a refusal lists them
when there are several), or `null` to stop using Linear. Read back the stored user and workspace and tell James who
Linear work now signs in as. A session working on a Linear ticket from the Plan Queue cannot change or reset any of the
three: the team rules name the status that approves a ticket for Harness.
`planQueueFolders` is the saved Plan Queue folder list: the only folders a session may
name with the `workspace` argument of `plan_queue_start`, besides the folders James linked to Linear projects (`planQueueLinearFolderLinks`, read separately, never copied into this list); any other folder is refused with a plain
reason. A session James asks can add a folder with this CLI. Add a
folder only when James asks. `settings set` replaces the whole list, so run
`$AIO_MCP settings get planQueueFolders` first and keep what is there. The safe `set_setting` tool
still cannot change it.

When the user asks you to change one of your own Harness settings, do not report a key as unchangeable on the strength
of its policy tier: this CLI can change every key. Change it only when James has asked.

## Settings Repair Workflow

1. Inspect before writing:

   ```bash
   $AIO_MCP settings list --all --json
   $AIO_MCP settings get <key> --json
   ```

2. Choose the smallest repair:

   ```bash
   $AIO_MCP settings set <key> <json-value> --json
   $AIO_MCP settings reset <key> --json
   ```

3. Verify the setting afterward:

   ```bash
   $AIO_MCP settings get <key> --json
   ```

   For a secret-tier key `get` refuses, so verify from the redacted `oldValue`
   and `newValue` that `set` returned, or from `settings list`.

4. Tell the user exactly what key changed and whether `restartRequired` is true.

The CLI writes through the parent Harness app. Do not edit settings files by hand
unless the user explicitly asks and the app path is unavailable.

## Value Rules

`settings set` parses the value as JSON first.

Use:

```bash
$AIO_MCP settings set remoteNodesEnabled true
$AIO_MCP settings set maxTotalInstances 20
$AIO_MCP settings set defaultModelByProvider '{"codex":"gpt-5.1-codex"}'
$AIO_MCP settings set defaultModel '"gpt-5.3-codex"'
```

If the value is not valid JSON, it is treated as a plain string:

```bash
$AIO_MCP settings set defaultModel gpt-5.3-codex
```

Prefer valid JSON for booleans, numbers, arrays, objects, and strings where
quoting matters.

## Redaction And Secrets

Secret-tier settings are intentionally protected:

- `settings list` returns redacted secret values.
- `settings get` refuses secret keys.
- `settings set` and `settings reset` can change secret keys, but output redacted old and new values.

Never print, summarize, or infer secret values from settings output, local files,
logs, process environments, screenshots, or shell history.

## Setting up Spare time from the command

Both commands change a setting for James, so run them only when he asks. Each write is logged as `privileged_set`.

**Switch "Use what's left before the weekly reset" on for one account.** The switch is the `useSpareUsage` field of one
entry in `providerAccountProfiles`, which is the whole account list. `settings set` replaces the whole list, so read it,
change only that account and write it back. Take the account's `provider` and `id` from the `get` output (the Claude and
Codex accounts that use the default sign-in both have the id `legacy`). Off is the absence of the field, never `false`, so
to switch it off remove the field.

```bash
$AIO_MCP settings get providerAccountProfiles --json
LIST=$($AIO_MCP settings get providerAccountProfiles --json | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const list=JSON.parse(t).value.map(a=>a.provider==="claude"&&a.id==="work-ab12"?{...a,useSpareUsage:true}:a);process.stdout.write(JSON.stringify(list))})')
$AIO_MCP settings set providerAccountProfiles "$LIST" --json
```

Replace `claude` and `work-ab12` with the account's provider and id. A malformed list, or one that breaks an Accounts
page rule (at least one enabled account per provider stays enabled, no turning on another account before James confirms ownership, no made-up
one-year token, no removing an account a session is using), is refused and nothing is stored. Check the result with
`settings get providerAccountProfiles`.

**Add a Linear team as one of James's own.** `planQueueLinearTeams` is the whole list of team rules, so read it and keep
the teams already there. An entry needs the team's id and key, its name, `"ownership": "own"`, the four statuses as
`{ "id", "name", "kind" }` copied from Linear (`startedStatus` of kind `started`, `handBackStatus` of kind `unstarted`,
`landedStatus` of kind `started`, and `doneStatus` of kind `completed`, which is for his own teams only), and the
`providers` allowed to see its ticket text. Linear's own list of teams and statuses (the Linear connector's
`list_teams` and `list_issue_statuses`) gives the ids.

Two more fields are for his own teams only, and are left out when there is nothing to put in them (never `null` or `[]`).
`readyStatus` is the status a person moves a ticket to, to approve it for spare-time building: `{ "id", "name", "kind" }`
of kind `unstarted`, and not the same status as `handBackStatus` (the usual one is "Ready for Harness"). `namedMembers`
is a list of up to 10 people besides James who may approve tickets, each `{ "userId", "name" }` with the user id from
Linear's `list_users` for the team. A team's members must be James and the people on that list: any other member, or a
member list Linear does not give, makes the team not ready. A client team cannot have either field.

```bash
$AIO_MCP settings get planQueueLinearTeams --json
$AIO_MCP settings set planQueueLinearTeams '[{"teamId":"<team id>","teamKey":"ORC","teamName":"orchestrat0r","ownership":"own","startedStatus":{"id":"<id>","name":"In Progress","kind":"started"},"handBackStatus":{"id":"<id>","name":"Todo","kind":"unstarted"},"landedStatus":{"id":"<id>","name":"Ready for QA/Test","kind":"started"},"doneStatus":{"id":"<id>","name":"Done","kind":"completed"},"providers":["claude"]}]' --json
```

Add the new team to the list you read, as one more entry, instead of writing the new one alone. The write makes the same
checks as the Plan Queue page: each team must be in Linear and each status (the ready status too) must be one of its
statuses, with the kind that was saved. If a check fails, the command refuses the whole list, gives a reason for each row (`Row 2: ...`) and stores
nothing. `planQueueLinearFolderLinks` is checked the same way: each folder must be the top folder of a Git project, and each project one Linear lists by its own id.

## Categories

Common `settings list --category` values:

```text
general
display
orchestration
memory
advanced
review
network
mcp
rtk
remote-nodes
mobile
auxiliary-llm
```

Use `--all` on audit-style list calls to make intent explicit. The current
parent implementation returns the same classified key set with or without it.

## Remote Nodes

Use this to inspect worker availability:

```bash
$AIO_MCP remote-nodes --json
```

Prefer JSON if you need to parse fields such as `status`, `activeInstances`,
`maxConcurrentInstances`, `platform`, `address`, `supportedClis`,
`hasBrowserMcp`, `hasAndroidMcp`, `hasDocker`, or `gpuName`. The table output
derives Capacity and Capabilities from those fields. Do not treat a missing or
disconnected node as proof that the machine is off; only report what the roster
says.

To pair a new worker computer you are setting up:

```bash
$AIO_MCP remote-nodes pair --label <computer-name> --json
```

This issues one single-use pairing credential (60 minutes by default, 60 at
most) and returns `command`, `link`, `connectionConfig`, `label`, `createdAt`
and `expiresAt`. Run `command` on the new computer, for example over SSH, then
confirm the computer shows as connected in `$AIO_MCP remote-nodes --json`.
The command and config contain the credential: never paste them into chat,
logs, or any file except that computer's worker config. It fails while
Harness is not accepting worker connections ("Let your other computers
connect" on the Other computers page). Without a shell, use the deferred
`issue_remote_node_pairing` orchestrator tool. Never read or change
`remoteNodesEnrollmentToken` for pairing.

## Local AI Guard Targets

Local AI Guard target configuration is not an `AppSettings` surface. Never edit
the Local AI SQLite tables directly and do not try to encode target records as
settings keys.

Use:

```bash
$AIO_MCP local-ai discover --json
$AIO_MCP local-ai list --json
$AIO_MCP local-ai validate '<config-json>' --json
$AIO_MCP local-ai enrol '<config-json>' --json
$AIO_MCP local-ai set-lifecycle <target-id> <enrolled|paused|retired> --json
$AIO_MCP local-ai status --json
$AIO_MCP local-ai recheck <target-id> [--kind lightweight|functional] --json
$AIO_MCP local-ai rename <target-id> <label> --json
$AIO_MCP local-ai update <target-id> '<patch-json>' --json
$AIO_MCP local-ai summary [--window 24h|7d|30d] --json
$AIO_MCP local-ai acknowledge <incident-id> --json
```

Use these instead of asking James to click through the Local AI Health Centre or
reading `rlm.db`: `status` answers "is local AI healthy and taking work?",
`recheck` is "Run check", `summary` gives the local-versus-fallback figures, and
`rename`/`update`/`acknowledge`/`set-lifecycle` cover the card actions.

Recommended agent workflow:

1. Read the relevant auxiliary-model and fallback settings.
2. Run `local-ai discover --json` and select one exact discovered identity.
3. Build a strict `LocalAiTargetConfig` using only advertised models.
4. Run `local-ai validate ... --json` and inspect every required result.
5. Run `local-ai enrol ... --json`. The parent repeats validation and refuses
   persistence if the result is empty or a required probe fails.
6. Run `local-ai list --json` and verify the persisted target.

To stop managing an endpoint (for example after moving auxiliary models off
it), run `local-ai set-lifecycle <target-id> retired --json` with the id from
`local-ai list --json`. Use `paused` (optionally `--paused-until <epoch-ms>`)
for a temporary stop. Retired targets stop health checks and canaries
immediately and no longer appear in `local-ai list`.

The command uses the existing known-local-instance RPC authentication. Human
output omits raw evidence; JSON contains only the existing bounded public Local
AI schemas and never secret resolvers or model output.

## Browser Credentials

When a browser task needs an existing saved login, request James's approval:

```bash
$AIO_MCP browser-credentials request --profile <profileId> --target <targetId> \
    --item <exact saved login name or id> --reason <task reason> --json
$AIO_MCP browser-credentials status --id <requestId> --json
$AIO_MCP browser-credentials cancel --id <requestId> --json
```

Use the live `profileId` and `targetId` reported by Browser Gateway. Default
purpose is `login`; `--purpose login` and `--purpose totp` may repeat. Agents
cannot set the lifetime or approve their own request.
James's visible approval defaults to the current task. A separate explicit
choice can remember permission for a limited period (up to one year, never
indefinitely), and the approval tells him whether the saved login will move
into the agent vault folder.

To create a new agent-owned login with `browser.create_agent_credential`, ask
for a `register` permission instead (no item; `--origin` defaults to the tab's
website, and `register` cannot be combined with other purposes):

```bash
$AIO_MCP browser-credentials request --profile <profileId> --target <targetId> \
    --purpose register [--origin <https://website>] --reason <task reason> --json
```

Once approved, `browser.create_agent_credential` works for that website,
computer and task. It refuses with `vault_organization_not_configured` until
`browserVaultOrganizationId` and `browserVaultCollectionId` are set (privileged
`$AIO_MCP settings set`), so a new login never lands in the personal vault. Never
suggest `browser-credentials authorize`: session RPC refuses it.

When `browser.fill_secret` is refused with `secret_not_authorized` for one named
custom field of a vault item, ask for exactly that fill:

```bash
$AIO_MCP browser-credentials request --profile <profileId> --target <targetId> \
    --purpose secret_fill --item <exact vault item name or id> \
    --field <exact field name> --selector <css selector> --reason <task reason> --json
```

Give names only, never a value. Once approved, retry `browser.fill_secret` with
the returned vault item reference, `secretType: "arbitrary_named_vault_field"`,
and the same `fieldName` and `selector`. The permission covers only that website,
computer, vault item, field, box and task, for 8 hours at most. Bank, card, tax,
policy and ID details are refused with `secret_category_not_allowed`: nothing in
Harness can allow those yet, so ask James to enter the value himself, and never
rename a field to get round it. It works on shared Chrome tabs only
(`secret_field_needs_shared_tab` otherwise), only while James's "Lock shared tabs
after a credential fill" setting is on (`secret_field_needs_tab_lock` otherwise),
and not for a box inside another website's frame.

If the shell cannot connect, use `browser.request_credential_access` with
`{profileId, targetId, item, reason, purposes?}` (or `{profileId, targetId,
purposes: ["register"], origin?, reason}`, or `{profileId, targetId, item,
purposes: ["secret_fill"], fieldName, selector, reason}`). Read the decision with
`browser.get_credential_access_status({requestId})` or cancel with
`browser.cancel_credential_access({requestId})`. Both routes use the same
permission service. New requests remain pending in YOLO mode too; existing valid
permission is reusable only within its scope. A duplicate request reuses its
pending reference rather than generating another prompt.

Keep the returned reference and use the real `data.status`: `pending`,
`approved`, `denied` or `expired`. Only approved credential access permits retrying
`browser.fill_credential` on the same website and computer, using the returned
vault item reference. For Chrome's own HTTP Basic/Digest pop-up (not a page
form), use `browser.fill_http_auth` with the same vault item reference instead.
Approval performs enrolment and authorization in Harness
and notifies the requesting session. A manual login handoff, parked escalation,
read-only browser grant or auto-approved manual step never proves saved-login
authorization. Navigation, disconnection, locked vault or revocation may still
block access; report the actual result and never expose the password.

Authenticated session CLI calls to legacy `enrol` and `authorize` are refused
with `operator_credential_approval_required`. The per-session transport
capability identifies the requester; it never proves James's consent. Use the
request flow above, including when he has authorized the task in chat. Operator
management through Browser Gateway settings and explicitly configured bootstrap
services remains separate. Never edit permission records directly.

Sessions may still inspect and revoke existing permissions:

```bash
$AIO_MCP browser-credentials list [--profile <stored scope>] --json
$AIO_MCP browser-credentials revoke --id <authorizationId> --json
```

`list` filters on the stored permission scope. A shared existing tab uses its
computer scope (`local` or the worker node), while a managed profile uses its
profile id. A list entry is evidence of an existing record, not proof that it
matches this task's exact website, computer, vault item, purpose and lifetime.
The request/secure-fill service performs those checks. No command returns the
password: the secure fill resolves it in the main process.

## Codex Device Sign-in Through Browser Gateway

Use Browser Gateway tools, not a new `$AIO_MCP` command. Search with
`browser.tool_search({query: "Codex device login"})`, or describe the exact tool
with `browser.tool_describe({name: "browser.start_device_login"})`. Follow its
invocation instructions; the stable interface calls
`browser.tool_execute({name, arguments})`.

| Tool | Exact required arguments |
| --- | --- |
| `browser.start_device_login` | `{nodeId, profileId}`: native worker and native profile; optional `provider` (`codex` default, or `copilot`) |
| `browser.read_device_login` | `{loginHandle}` |
| `browser.cancel_device_login` | `{loginHandle}` |
| `browser.fill_device_login` | `{loginHandle, profileId, targetId}`: browser profile and tab |

Start, read and cancel return `{handle, profileId, provider: "codex" or "copilot", nodeId,
expectedIdentity, expiresAt, state, error?}`. Keep the opaque returned `handle`
and pass it as **`loginHandle`**, not `handle`, in subsequent tool arguments.
The expiry is epoch milliseconds and any error is a fixed non-secret code.
No code or native process output is returned. Owner identity and generation
come from the current local Harness session's authenticated envelope; the
forwarder adds the private generation capability automatically. They are not
tool arguments and must never be copied from another session.

Prerequisites: the native worker explicitly opts into `codexDeviceLogin`; the
named Codex profile is already in the trusted account pool, enabled, non-legacy,
`allow-routed`, and has the expected identity matching the worker policy. A new
profile has no identity, so start is refused until one is set. The only route
today is the app's create call (preload `createProviderAccount({provider:
'codex', label, expectedIdentity})`, callable from an owned test app over its debugging port); the Accounts
settings form has no field for it yet; when James asks, `$AIO_MCP settings set providerAccountProfiles` can set it on
an existing profile (read the list first and write it back whole). Its
native profile directory must be fresh, so a failed, cancelled or expired
attempt needs a new profile id for the next try. After `submitted`, reads depend
only on the native worker (and the owner): closing the tab or losing a separate
browser worker no longer ends the login. Both the native and browser worker
connections need certificate-validated TLS. Preflight the browser channel and
use a listed live shared tab at `https://auth.openai.com` within its allowed
origins. Shared-tab credential fill must be opted in, secret-observation
protection enabled, and the extension must support session claims and secure
Codex device handoff. Tool discovery alone proves none of these prerequisites.

Copilot (`provider: "copilot"`): the profile is a Harness Copilot account with a verified GitHub login (the expected
identity; a login name, not an email); the worker opts in with `copilotDeviceLogin`; the destination is
`https://github.com`; the tab must be on `https://github.com/login/device` (optionally with `?skip_account_picker=true`),
showing "Signed in as <the expected login>", and the extension must be 0.2.62 or later. The approval is the Copilot
account's own standing approval, switched on in Settings, Copilot accounts ("Sign this account in automatically");
without it every sign-in asks. The code has the shape `ABCD-1234`.

1. Start once and read until `state: "awaiting_handoff"`. Other intermediate
   states are `starting`, `reserved`, `delivering`, `awaiting_login` and `verifying`.
2. Call fill with that handle and the real browser target. A pending approval
   returns `{status: "requires_approval", requestId, operation}`. Wait for the
   normal visible approval for the exact operation, identity and target. An
   account James has given the standing sign-in approval in Settings, Accounts
   (`signInApprovedAt`) is approved by it automatically, for the same exact
   operation, identity, origin, tab and generation, and the use is written to the
   audit log; nothing changes for the caller, and withdrawing the approval stops
   an operation that has not yet released its code. The approval covers sign-ins
   only, never another secret. The safe settings tools cannot give it; set it with
   `$AIO_MCP settings set providerAccountProfiles` only when James asks you to.
3. Retry fill with the **same handle and target** after approval. Do not pass
   `requestId`; it is not an accepted argument. Fill securely fills and submits
   once, returning `{status: "submitted", operation}`. Do not click submit again.
4. Read until `state: "authenticated"`; `submitted` alone does not prove native
   sign-in. Terminal failure states are `failed`, `cancelled` and `expired`.
   Cancel an abandoned operation with its handle.

Refusal is `device_login_request_refused`. Never replace the route with manual
code extraction, terminal output, screenshots, snapshots or ordinary typing.
Do not bypass a changed session, disconnected worker or stale tab binding.
These instructions describe the source contract, not a deployed or live-tested
sign-in route.

## Release Readiness

Use the help output first:

```bash
$AIO_MCP release-readiness --help
```

Typical machine-readable run:

```bash
$AIO_MCP release-readiness \
  --evidence release-evidence.json \
  --expected-worker-version <version> \
  --expected-extension-version <version> \
  --json
```

Live capture run:

```bash
$AIO_MCP release-readiness \
  --capture-remote-nodes \
  --capture-browser-health \
  --evidence release-evidence.json \
  --expected-worker-version <version> \
  --expected-extension-version <version> \
  --write-evidence release-evidence.merged.json \
  --json
```

Use the expected version flags for release gates. Without them, worker redeploy
and browser-extension reload checks only prove deployment/reload evidence exists;
they do not prove the exact worker or extension version is running.

`--capture-browser-health` also needs the browser gateway environment:

```text
AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET
AI_ORCHESTRATOR_BROWSER_INSTANCE_ID
AI_ORCHESTRATOR_BROWSER_PROVIDER
```

If those values are missing, the browser-health evidence is recorded as
unavailable and the report may be blocked.

Only claim release readiness from the command's report. If the report is blocked,
surface the blockers and next actions.

## Failure Handling

`orchestrator-tools RPC unavailable: parent socket/instance id missing`

(`browser-credentials` reports this as "This command only works inside a Harness
agent session. To grant a permission yourself, use Browser Gateway > Permissions
in Harness.")

The shell lacks the local Harness bridge. Report presence only, never values.
For saved-login access, call `browser.request_credential_access` through the
available browser tools. Codex initial and supported native resume launches
preserve only the current spawn's four injected bridge names through its shell
filter; an already running child needs a reconnect to pick up the fix.

After the rebuilt app is installed, use the affected Codex session's menu
**Restart and resume**, then send: "Continue the saved-login request for the same
website and computer. Check its status, wait for approval if pending, then retry
secure fill and verify sign-in." Leave unrelated sessions running. Never copy
connection values from another session, global configuration or a log.

`connect ENOENT`, connection refused, or timeout

This shell cannot reach its parent connection. Check whether it predates the
running app; the error alone does not prove the app is unavailable. Reconnect
the affected session through Harness, or use the available browser tools for
the saved-login request.

Unknown command or option

Run the relevant help command:

```bash
$AIO_MCP --help
$AIO_MCP settings --help
$AIO_MCP local-ai --help
$AIO_MCP remote-nodes --help
$AIO_MCP release-readiness --help
```

## Reporting Back

When you use `aio-mcp`, report:

- command family used, for example `settings` or `remote-nodes`
- keys changed, if any
- whether `restartRequired` is true
- any blocker or missing environment

Do not report:

- raw socket paths
- instance ids
- secret or redacted values
- full JSON blobs that contain local machine details unless the user asked for
  raw output

## Pause new work and workload

```bash
$AIO_MCP pause status [--json]
$AIO_MCP pause hold [--json]
$AIO_MCP pause release [--json]
$AIO_MCP pause restart [--json]
$AIO_MCP settings get workloadLevel --json
$AIO_MCP settings set workloadLevel 1 --json
$AIO_MCP settings get maxConcurrentWorktrees --json
$AIO_MCP settings set maxConcurrentWorktrees 30 --json
```

Hold lets running work finish and keeps new unattended work waiting. It survives a restart and never expires automatically.
Release only releases Hold; it cannot resume a restart pause. Resume and Discard are actions for James in the Work
panel. Status reports the phase, time and reason; it does not expose session notes. On a Mac, James can also choose
"Pause for restart…", "Restart Harness safely…", "Resume paused work…" and "Reload window" from the Harness menu or the
Dock icon's menu. They run in the main process, so they work while the window is blank; the pause, restart and resume
items ask him to confirm first and use the same pause and restart as the Work panel and `pause restart`. They do not depend on
`agentSafeRestartEnabled`, which only governs agents.

Outside a Harness session (a plain terminal or SSH, as the user who runs Harness), `aio-mcp pause` talks to Harness
through an owner-only socket in the data folder instead of the session RPC:

```bash
aio-mcp pause status|pause-for-restart|restart|resume|reload-window [--data <folder>] [--json]
```

Inside a session the command is unchanged (status, hold, release, restart). The socket's file permissions cannot tell
James from an agent running as the same user, so outside a session status, pause-for-restart and reload-window run
freely, while restart and resume go ahead only when `agentSafeRestartEnabled` is on or James clicks Allow in a dialog on
the Mac within 60 seconds. The dialog is attached to the Harness window (opened if need be), so Harness keeps working
while it waits; only one such question is shown at a time, and a second request meanwhile is refused. Replies carry the
phase, time, reason and a message, never notes or session identities. Not available on Windows. Outside a session the
command is not on the path: the installed app has it at
`/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp`, and a development build at
`dist/aio-mcp-cli-sea/aio-mcp`.

`pause restart` restarts Harness when that is safe, using the same pause as the Work panel's "Pause for restart": every
session and queue run is stopped and saved, and Harness restarts once nothing is mid-turn. It returns at once; the
calling session is paused with everything else and is woken, with a note saying what happened, when Harness is back and
has resumed the work. If a session will not stop within the time limit (five minutes for notes, one more for a session
that will not stop), nothing restarts, the work is resumed, and the calling session is woken with the reason. It is
refused immediately while any other pause is in progress, and it is off until James turns on "Let agents restart Harness
when it is safe" (`agentSafeRestartEnabled`). Use it for settings that need a restart; do not use it while James is
mid-conversation unless he asked for the restart.

The workload setting accepts whole numbers 1–5, with 3 (Balanced) preserving the existing limits. Lowering it changes
what starts next; it never stops running work. Remote work does not count against local capacity.

`maxConcurrentWorktrees` (default 20, 0 = no limit, applies at once) caps the worktrees that loops, repo jobs,
campaigns, branch-select and the Worktrees page may have in use together. Plan Queue checkouts do not count and are not
held to it; the queue's worker slots limit them. When a loop fails with "Harness allows N worktrees in use at once",
finish or remove one, or raise this setting.

## Build details and cost history restoration

```bash
$AIO_MCP about [--json]
$AIO_MCP cost-history status [--json]
$AIO_MCP cost-history restore [--json]
$AIO_MCP cost-history undo [--json]
```

`about` prints the same lines as Settings > Health > About's "Copy build details": version, build time, branch, commit,
whether the build had local changes, data folder, and each database's migration level. For the memory database that is
the last migration applied, which is not always the highest-numbered; for loops and queue it is the highest version. A
value the app cannot read prints as `Unverified`.

`cost-history` is the Costs page's "Cost history restoration" card. `status` is read-only: how many checked Claude rows
the old history repair changed, the recorded and original totals of all checked rows, and how many rows cannot be
identified with confidence (those are never written). `restore` puts the changed rows back from the automatic backup,
atomically, and `undo` reverses the last restore. Both refresh the app's cost totals at once. Run `restore` or `undo` only when James
asks. They exit non-zero when the app reports the restore could not run or failed, or when Harness could not be
reached; nothing is changed then. Any other error once Harness was reached (a timeout, a lost connection, a refusal)
ends "Recorded history may have changed": run `status` to see where it stands.

## Microsoft 365 accounts

```bash
$AIO_MCP microsoft365 add <connector-name> [--mail] [--json]
$AIO_MCP microsoft365 rename <current-name> <new-name> [--json]
```

Adds one Microsoft 365 account as a connector, for example `m365-fortitude`. Harness first asks James to approve the
request (five minutes to answer; automatic approval never counts). Only after he approves does Microsoft sign-in open in
his browser on the Mac, and he completes it himself. The command blocks until then, for up to 30 minutes, so run it
in the background or with your longest command timeout. If it is stopped before James approves, the request disappears
from Harness and must be run again; if it is stopped after he approves, a sign-in he finishes still adds the connector,
so check before retrying. `--mail`
adds email search, reading, drafting and sending to the calendar tools. Run it only when James asked for that account.

The new connector reaches sessions started afterwards, not ones already running. Whether agents may write (calendar
changes, sending mail) stays James's switch on the connector; this command cannot set it, and the Microsoft sign-in
settings are James's to change. Another organisation may require its IT administrator to approve the app before anyone
there can sign in, and the sign-in then fails. Report what Microsoft said; do not try to work around it.

`rename` gives an existing Microsoft 365 connector a new name, for example
`$AIO_MCP microsoft365 rename m365-community-tech m365-communitytech`, without signing in again. The current name
matches in any case; it must be a Microsoft 365 connector, and the new name must follow the same rules as `add` and
not be used by another connector (changing only the case of its own name is allowed). Harness asks James to approve
it first (five minutes to answer; automatic approval never counts) and checks both names again once he has answered.
The command waits up to 10 minutes; stopped earlier, the request is withdrawn and nothing changes. It prints the new
name, the old name and the account's email (`--json` gives `{ name, previousName, username }`; `username` is missing
when the account is no longer signed in on this Harness).

The connector keeps its account, email access, sessions it is offered to, and write permission, and James's "Always
allow" choices for Microsoft 365 changes stay, because those belong to the account, not the name. Tool names follow
the connector name (`mcp__<new-name>__graph_calendar_list_events`), so new sessions see the new name. Sessions
already running were given the old name and lose the connector's tools; start a new session to use them. Allow rules
saved for a tool by its full old name (`mcp__<old-name>__...`), in Harness or in a provider's own settings, are not
moved and no longer match.

## Administrator actions (test Mac and Windows PC)

```bash
$AIO_MCP admin-action <computer> <action> [<folder>] [--json]
```

A fixed list, and nothing else. Anything outside it is refused with a plain message before James is asked or any
machine is contacted:

| Computer | Action | What it does |
| --- | --- | --- |
| `ct-test-mac` | `macos-auto-updates-off` / `macos-auto-updates-on` | Sets `AutomaticallyInstallMacOSUpdates` and `AutomaticDownload` in `/Library/Preferences/com.apple.SoftwareUpdate` to false or true, then reads both back. |
| `ct-test-mac` | `macos-spotlight-exclude-path <folder>` | Adds the folder to Spotlight's Search Privacy list (once) and restarts the indexer. The folder must be a full path inside `/Users/suas/remote-checks`, `/Users/suas/remote-ios` or `/Users/suas/work`, using only letters, numbers, `.`, `-`, `_` and `/`. |
| `ct-test-mac` | `macos-restart-log` | Read-only. Prints the recent boot times and the restart-related lines from the Mac's log for 15 minutes either side of its last start (fdesetup, authenticated restart, FileVault, shutdown causes, the login window restarting or unlocking), limited to about 250 lines, to help explain why a restart stopped at the FileVault unlock screen. Nothing is changed and you give it no options. |
| `ct-test-mac` | `macos-authrestart` | Restarts the Mac now with a FileVault authenticated restart, so it comes back signed in without anyone typing the FileVault password. It first checks, as the administrator, that the Mac supports one and that `suas` is a FileVault user, and refuses with a plain reason (without restarting) if not. It unlocks for `suas`, the login Harness, Tailscale and Chrome run under, so they start again by themselves. Harness passes the `suas` login (Bitwarden item "CT testing Mac - suas login and keychain (cts-macbook-pro)") to `fdesetup` itself, never on a command line, in the environment or in a file. Anything running on the Mac stops; check it is reachable again afterwards. |
| `windows-pc` | `windows-create-harnessmonitor` / `windows-remove-harnessmonitor` | Creates or removes the standard (never administrator) local account `HarnessMonitor`. |

It stays off until James turns on Settings, Advanced, Security, "Administrator actions" (`agentAdminActionsEnabled`);
agents change that setting only through `settings set`, and only when James has asked them to. Every request then asks James for a one-off approval (five minutes to answer;
automatic approval never counts), so run the command in the background or with your longest timeout. Each request,
refusal and outcome is logged with the requesting session and no secret. On the test Mac, Harness reads the `ctadmin`
login from Bitwarden itself and answers the Mac's password prompts from memory; you never see it. The Bitwarden vault
must be unlocked in Harness. On the Windows PC an administrator must run
`scripts/windows-admin/install-harness-admin-actions.ps1` there once; until then the command reports that the task is
not installed.

## Other Harnesses (home base)

```bash
# On the home base itself (for example over SSH), as the user who runs Harness there:
aio-mcp home-base code [--data <folder>] [--json]
# On the main Harness, from an agent session:
$AIO_MCP home-base list|pair|start|status|revoke|invite-phone ... [--json]
```

A home base is another Harness James owns. It must have "Let another of my Harnesses control this one" on and its
phone connection running; the main Harness needs "Let agents here use my other Harnesses" on (both are off by default; an agent may change them only through `settings set`, and only when James has asked it to). `code` talks to the running Harness through a file in its data
folder that only that user can open, prints the home base's address and a one-time code (works once, ten minutes) and
logs only who asked. On the main Harness: `pair --name <n> --url <address> --code <code>` pairs once; `start --name <n>
--dir <folder> [--provider <p>] [--model <m>] [--prompt <text>]` starts a session on the home base, which can then run
that Harness's own `$AIO_MCP settings`; `status --name <n> [--instance <id>]` shows its sessions; `revoke --name <n>`
removes the pairing and is allowed even with the setting off (the home base can also remove it from its paired
devices). `invite-phone --name <n>` sends James's already-paired phone a one-tap invitation (ten minutes) to pair with
the home base without scanning. Never print, log or paste the one-time code beyond the single `pair` command that uses
it; the saved device token is stored encrypted and never shown. Every pair, start, revoke and invitation is logged with
the asking session.
The address must be on James's own network or Tailscale (a private address, a `.local` name or a `.ts.net` name); a public
address is refused. A paired Harness can only start and list sessions on the home base, ask it for a phone pairing code
and remove its own pairing; every other route (answering prompts, approving, pausing) is refused for it.

## Watching email (`email-watch`)

```bash
# On the computer that reads the mail, as the user who runs Harness there (for example over SSH). No session is needed:
aio-mcp email-watch list [--json] [--data <folder>]
aio-mcp email-watch add-folder --connection <id> [--folder <name>]
aio-mcp email-watch set-mode --folder <id> --mode trial|off
aio-mcp email-watch add-counting-job --name <name>
aio-mcp email-watch save-rule --folder <id> --job <id> --kind collect|start --domain <domain> [--sender <address>] [--subject <words>] ...
aio-mcp email-watch delete-rule --rule <id>
aio-mcp email-watch try --folder <id> --from <address> --subject <words> [--to <address>]
```

It asks the running Harness through the same owner-only file as `home-base code`, and Harness carries the request out
through the control behind **Automations → Email**. Every command prints the ids the next one needs; `list` also names the
mail connections. `--help` lists every option of a rule. The command isn't on the path outside a session: use the
`aio-mcp` inside the Harness that is running (on the home base, `~/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp`).
It is not available on Windows, where that file can't be limited to one user: use the window.

- **Allowed:** adding a folder (it starts off), setting a folder to Trial or Off, saving or deleting a rule on a folder that
  isn't On, and trying the rules with an invented message, which is never saved.
- **Refused, because nobody can be asked to approve a request that comes from no session:** turning a folder On, and letting
  another computer use one. James does those in the window.
- **Not offered:** removing or pausing a folder, pausing a rule, ending a session's wait, settling a held email, or changing
  anything about a folder that is On. The one exception is turning it Off; the reply says what that ended. Deleting or
  replacing a rule is refused while an email found earlier is still waiting for it or being worked on, because that could
  lose the email.
- **Counting only.** Every rule belongs to a job. `add-counting-job` makes one that is switched off with its last day already
  past, so it never runs; asking again with the same name gives the same job. Save a `collect` rule for it, set the folder
  to Trial, and `list` shows how many emails matched. A `collect` rule for a job that is switched on is refused here,
  because it would change that job's runs. Trial starts no job, whatever the rule.
- `save-rule --rule <id>` replaces the whole rule, so give every part again. The reply gives everything the rule now has,
  naming only the kinds of thing it matches on.
- Automatic replies and no-reply senders are included for a `collect` rule and left out for a `start` rule, as in the
  window. `--automatic include|exclude` changes that.
- It shows names, times and counts only: never an address, subject or code from an email, or what a rule looks for. Each change, and
  each refusal, is logged without addresses, or the domains and words a rule looks for. A job or folder name is logged as you typed it.
- Harness decides all this itself, so sending a request straight to the file gives the same answers.
