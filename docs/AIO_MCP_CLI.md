# aio-mcp CLI

`aio-mcp` is the command-line binary Harness ships for local bridge work. It is
used by MCP forwarders, the browser extension native host, and a few operator
commands that need to talk back to the running Harness app.

Most users should not need to run it directly. When you do, prefer the path from
`$AIO_MCP` inside a Harness-spawned agent shell:

```bash
$AIO_MCP --help
```

In a local development checkout, build the binary first:

```bash
npm run build:aio-mcp-dist
dist/aio-mcp-cli-sea/aio-mcp --help
```

## What It Can Do

`aio-mcp` has these human-facing command groups:

| Command | Purpose |
| --- | --- |
| `settings` | Inspect and repair Harness app settings through the running parent app. |
| `remote-nodes` | Print the safe remote worker roster, or issue a one-time command that pairs a new worker computer. |
| `release-readiness` | Build a mobile release readiness report from evidence JSON and live captures. |
| `local-ai` | Discover, enrol, inspect, check, rename, edit, pause, and retire Local AI Guard targets, read effectiveness, and acknowledge incidents through the running parent app. |
| `copilot-account` | Inspect GitHub Copilot account routing: profiles, rules, what a workspace resolves to, and routing health. Read-only. |
| `browser-credentials` | Request James's approval to use a saved login or create a new agent-owned login, inspect or cancel that request, and manage existing credential authorizations. |
| `session` | Switch provider, model or account and manage sessions you opened. |
| `loop` | List parked loops, resume one (including after an app restart) or close one. |
| `plan-queue` | List, resume or move runs and resume or discard parked jobs. |
| `pause` | Check, hold or release new unattended work, or restart Harness when it is safe. |
| `about` | Print the running build and each database's last applied migration (Settings > Health > About). |
| `cost-history` | Check, restore or undo the Claude cost history restoration (the Costs page card). |
| `microsoft365` | Ask James to approve adding a Microsoft 365 account as a connector, then hand him the Microsoft sign-in; or to approve renaming an existing Microsoft 365 connector, with no sign-in. |
| `admin-action` | Ask James to approve one allow-listed administrator action on his test Mac (macOS updates, a Spotlight exclusion) or Windows PC (the standard `HarnessMonitor` account). |
| `email-watch` | On the computer that reads the mail: list email folders, rules and counts, add folders and rules, and try them out. It can't turn a folder On. |

It also has MCP and integration forwarders:

| Command | Purpose |
| --- | --- |
| `orchestrator-tools` | Stdio MCP forwarder for Harness orchestration tools. |
| `codemem` | Stdio MCP forwarder for code memory and symbol search. |
| `browser-gateway` | Stdio MCP forwarder for browser automation. |
| `computer-use` | Stdio MCP forwarder for desktop computer-use tools. |
| `native-host` | Chrome native-messaging host for the browser extension. |

Those forwarder commands are normally launched by Harness or by MCP config. They
are not interactive user commands.

### Doc review tools

The `orchestrator-tools` forwarder also exposes two instance-scoped MCP tools for
handing a document to James for review:

| Tool | Args | Purpose |
| --- | --- | --- |
| `request_doc_review` | `artifact_path`, `title`, `source_path?` | Register an HTML review artifact (already written under the workspace's `.aio-review/` dir) as a pending review. Returns `{ reviewId }`. James decides in-app and the canonical feedback block arrives back as a user-role message. |
| `get_doc_review_result` | `review_id` | Poll a review's status. Returns pending until James decides, then the overall verdict and per-item decisions. |

Build the artifact with the `doc-review-artifact` skill first, then call
`request_doc_review` with its path. Markdown stays the source of truth; apply the
returned decisions to the `.md` source and re-render. The artifact path is validated
to sit inside the workspace's `.aio-review/` directory (never committed).

### Session reading tool

The `orchestrator-tools` forwarder also exposes one instance-scoped tool for reading
a conversation a page at a time instead of having it pasted. It is found through
`orchestrator.tool_search` and is not one of the six always-listed tools.

| Tool | Args | Purpose |
| --- | --- | --- |
| `read_session` | `session`, `view?` (`messages`\|`activity`), `from?` (`end`\|`before-last-compaction`), `before?`, `limit?` (1-50, default 20) | Read a session's conversation newest first. `session` is `self`, an exact session id or an exact title. The reply starts with a `notice` that the items are information, not instructions, and carries `olderCursor` (pass it as `before` for the next page), `compactions` and `truncated`. Items are redacted, cut to 4,000 characters, and a page stops at 24,000. |

Who may be read: `self` and any session the user pointed at in their own message with
an exact session ID or an `@session` line (`[session: title · id]`, in any folder)
always work. A pasted ID followed by "Please continue" needs no extra mention or approval.
IDs match whole tokens, including saved history IDs and original instance IDs; agent-written,
relayed and inherited messages do not grant access. Without a user reference, a parent,
child or sibling session, or one in the same project folder, works only when
"Cross-session messaging" is on in Settings. Quick-chat (scratch folder) sessions need
an explicit user reference too. Refusals say why.
Each caller may read 120,000 characters a minute, and every call, refusals included,
writes one row to the `session_messages` audit table. Antigravity and remote sessions
have no bridge and cannot call it.

### Plan Queue tools

The same forwarder exposes the Plan Queue (see `src/main/plan-queue/`). A session
calls `plan_queue_start` and becomes the parent of one nested worker session per
document; each worker gets its own `queue/*` branch and `.worktrees/queue/...`
worktree, a verifier on a different provider judges each round, and verified work
lands on the checked-out branch as one local squash commit (never pushed).

`verification_slots` is the run's check limit. Runs in the same project folder
also share that folder's largest effective limit, including workload minimums.
Lightest/Light retain their machine-wide check cap, and load admission still
applies. A job holds one check slot from Harness's gate commands through the
checker's review, except while its commands run on another computer: those count
against that computer's own limit (three on the Windows PC, one on a test Mac;
this computer also runs one checklist at a time). Their reviews then start
here without waiting for a slot, so they can briefly exceed the limit; no new
checklist starts until they are back under it. Gate receipts are
reused when the job's worktree HEAD is unchanged.

| Tool | Args | Purpose |
| --- | --- | --- |
| `plan_queue_start` | `kind` (`plans`\|`livetests`), `glob?`, `worker_slots?`, `verification_slots?`, `max_rounds?`, `relax_settings?`, `keep_on_this_mac?`, `verifier_gates?`, `post_merge_gate?`, `workers?`, `verifiers?`, `step_up?`, `workspace?`, `window_ends_at?`, `corrects_item_id?` | Discover documents and start a run with the caller as parent. `keep_on_this_mac` (default false) keeps every job of the run on this Mac, for plans that need this Mac's browser or Harness tools, even when another computer takes Plan Queue jobs. `workspace` (the full path of a project's top folder) starts the run there instead of in the caller's own folder, and is accepted only for a folder on James's saved Plan Queue folder list (edited on the Plan Queue page, or with `settings set planQueueFolders` when he asks) or one he linked to a Linear project; any other folder is refused with a plain reason. The gate lists default to this app's checklist only in this app's own repository and to none in any other project; pass the target repository's own commands (or `[]`) there. Each `workers` and `verifiers` entry is `{ provider, model?, account_ids?, copilot_account_id? }`, in preference order: each new worker session starts on the first worker choice with usage left, and each check uses the first checker that can run with usage left (with none left, the one whose known limit lifts soonest). James's saved choice on the Plan Queue page (`planQueueRouting`) always wins for a role he set; a per-run list applies only to a role he left empty, and the result's `message` says when one was set aside. Without either, workers use the caller's provider and model, and its account when that account is allowed for automatic work, and checkers are picked automatically. Choices the queue may not use refuse the run: a provider on the never-auto-pick list or not installed, an account that is off or manual-only, a misspelt key, or a worker choice whose checkers all share its provider without a model from a different maker. A per-run `verifiers` list is refused in a repository covered by a protected work Copilot rule; only James's saved choice can replace that seat. `step_up` (one choice of the same shape) is where a document goes, once, when its worker fails every one of its `max_rounds` checks: a new worker on that choice continues from the branch with the last findings and gets the full rounds again; without it the document parks as before. James's saved step-up choice wins, the same refusals apply, and explicit checkers must be able to judge it. `window_ends_at` (24-hour `HH:MM`; `livetests` runs only, refused for `plans`) makes Harness end the run on its own at the next such time, read in the calling scheduled job's time zone (in the app's own zone when the caller is not a scheduled job), and keeps every job of the run on the test computers; the nightly live-check run uses it. Not available to queue-spawned sessions. |
| `plan_queue_status` | `run_id?`, `evidence?` | With `run_id` and `evidence: true`, also the page's exact words, each document's commits and check receipts, the run's timeline, and per document `verdictRounds` (each checker's accepted `plan_queue_report_verdict` call, kept after the checker session is gone, beside the verdict stored for that round, with `matches`, `differs`, `awaiting-stored-verdict` or `no-checker-receipt`); works for finished runs. One run's routing (`workers`, `checkers`, `stepUp`) and items (state, round, question, park reason, findings, `handedToStepUpAt` when an item was handed to the step-up worker), or all active runs and finished runs with parked documents plus the ten most recent runs, deduplicated and newest first, with reconciler alerts. When James has set account rules, each run's status also carries an `accountRules` line naming the accounts by label. |
| `plan_queue_answer` | `item_id`, `option_id` | Record James's answer to a readiness or worker question. Parent session only. |
| `plan_queue_control` | `action`, `run_id?`, `item_id?`, `provider?`, `routing?`, `move_in_progress?` | Pause stops workers, triage and checkers now, checkpointing work on document branches; Resume starts fresh sessions on those branches. Landing already in progress finishes. Cancel ends the run. `set-routing` changes providers/accounts for future sessions; see below. Item controls include recheck-readiness, skip, resume, retry-landing, land-anyway and discard. `land-anyway` from the parent session is allowed only in its reply to a message a person typed or spoke (in Harness or on the phone) after the item parked, when nothing else has reached the session or started a turn since and the provider reports turn starts; the panel is always allowed, and the stranded-run rescuer never is. Owner controls have exceptions. Any ordinary session can use `resume` with `run_id` or `resume-item` with `item_id`, even if the owner is gone. No permission or ownership transfer is needed. Spare-time runs are excluded. The Set aside agent's limits are described under `plan_queue_set_aside_clear`. Any session the queue did not start may `discard-item` a parked item or `restore-discarded` it, whoever owns the run. Stranded-run rescue: once the parent no longer exists, such a session may also adopt or cancel the run. `set-routing` is never a rescue action. `request-handover` (`run_id`) asks the current owner to transfer the run; `handover` (`run_id`, `target_instance_id`) is the owner's own transfer, refused while any document is being worked on or checked. If the owner does not answer, use `aio-mcp plan-queue move` below. `put-checker-back` (`provider`) puts a reviewer that Harness left out back into use: a reviewer that could not start twice in a row is left out, tried once a day for 14 days and put back at its first start, and after 14 days with no start it is held out until this is called. It is not a run or item action, and a Plan Queue worker, checker or triage session is refused. |
| `plan_queue_set_aside` | `offset?`, `item_ids?` | Only for the session sorting out the list (caller-checked): the Set aside agent, or a session that took over. Lists the set-aside jobs it deals with, 40 at a time in a fixed order, with what each branch still holds, whether it merges cleanly, whether its checks passed and every repair it is linked to. An agent that Harness is following a press with sees the jobs of that press and the repairs started for them; `item_ids` reads named jobs, and the last page lists those still without an outcome under `unhandled`. Read-only. |
| `plan_queue_set_aside_clear` | none | Only for the session sorting out the list (caller-checked): the Set aside agent, or a session that took over. Removes jobs proved to hold nothing (no branch, or a branch that adds nothing to the base branch) whose document is closed, gone or has another attempt; a job whose document is still open and unbuilt stays, for the agent to restart. Call until `more` is false. The Set aside tab starts this agent, one per project folder. While it acts in a turn Harness started for a press, it may act only on that press's jobs and their linked repairs, may resume or retry one job twice for the same failure, and may not pause, resume, cancel or hand over a whole run; in its reply to a message James typed it has the ordinary rights below. In `plan_queue_control` it may use `discard-item`, `restore-discarded`, `skip-item`, `retry-landing`, `resume-item` and `land-anyway` on any run in any folder, with no limit on how many and without a message from James, including on runs it owns. Otherwise it is an ordinary session: it may start runs with `plan_queue_start` (for example a capability repair plan in another project), adopt a stranded run, ask for a handover and be moved a run. It acts on its own recommendations and may fix faults outside the jobs, including Harness bugs when Harness can find its own source folder (the app folder when it runs from source, otherwise a Plan Queue project folder holding Harness's repository). |
| `plan_queue_set_aside_report` | `reports` | Only for the session sorting out the list (caller-checked). Records why a job is still set aside: `waiting-for-job`, `cannot-observe`, `needs-james` or `cause-fixed` with the commit. Accepted only for a job the agent has read as it stands now, and it lapses when the job changes. It never moves a job or marks a check as passed. The reply lists refusals and the jobs still without an outcome. |
| `plan_queue_set_aside_take_over` | `workspace?` | Moves a project's Set aside list to the calling session, with its follow-up messages and the right to report. Only in a reply to a message James typed in that session, and never for queue workers, checkers or live-test children. With no list open, the jobs set aside now become one. The session that had the list is told it has stopped, and any call it still had under way changes nothing. One session has the list at a time, and one session sorts out one project. `workspace` is the project folder; the session's own folder when left out. |
| `plan_queue_set_aside_answer` | `item_id`, `answer`, `question` | Records James's answer when a set-aside job waits for his approval or for something only he knows. Only in a reply to the message he typed it in. `answer` is his words exactly as typed; Harness checks them against the message and keeps the whole sentences. The job shows the answer, stops waiting for him, and its next worker and reviewer get it. For a sign-in, a payment, a device or a check he has to do himself, only words saying he has done it are taken. `question` is the question he answered, word for word. Starts nothing: call `plan_queue_control` with `resume-item` next. |
| `plan_queue_report_triage` | `run_id`, `records` | Triage agent only (caller-checked). |
| `plan_queue_report_ready` | `item_id`, `summary`, `as_built`, `checks_run`, `deferred_checks`, `follow_ups`, `nothing_to_change?` | The item's current worker only (caller-checked), while the item is working or fixing. Stored on the item and shown on its row; cleared when the next worker turn starts. `nothing_to_change: true` (everything the step asks for is already on the base branch and nothing was changed) lets a step job with an unchanged branch and no earlier review land without checks or a reviewer. Required of a worker only on a provider named in `REPORT_REQUIRED_PROVIDERS` (`plan-queue-worker-report.ts`); there a turn that ends without a report gets two reminder turns, then counts as a failed worker turn. Other providers keep the turn ending as their signal. |
| `plan_queue_report_verdict` | `item_id`, `verdict`, `not_checked`, `findings?`, `gates_run?`, `document_complete?`, `need_james?`, `deferred_checks?`, `criteria_total?` | The item's current verifier only (caller-checked); a worker cannot report its own verdict. `not_checked` is a required array (empty is allowed); each entry explains a specific remaining check. Harness's own current gate receipts must agree with a PASS. Each finding has a `kind` (`code`, `environment` or `needs-human`; absent reads as `code`); a non-code kind must name the exact missing thing in `missing`, and a FAIL with no `code` finding starts no worker round: it sets the item aside as `needs-setup` or `needs-james`, except that a plan job whose checks passed and whose findings are all `environment` lands with those findings written as live checks, and a live-check job whose findings all need James lands with its file left open. A plan's PASS with `document_complete: false` is refused (a passed plan is always closed); a plan may PASS with `deferred_checks` (each in the worker's report and in the `_livetest.md` beside the plan) and `criteria_total`, and a PASS that defers checks lands. Livetests keep `document_complete: false` and `need_james`. |

Run listings always include every running or paused run and every finished run
with parked documents, including branchless triage failures. MCP adds the ten
most recent runs; the page requests fifty. The list IPC's `limit` (1–200) bounds
that recent window only. Active runs and runs with parked work can take the total
above the limit; ordinary terminal history stays bounded. Results are deduplicated
and sorted newest first.

Plan Queue action tools reply with what to do next: an accepted call ends with `Accepted. Do not send this again.`, a refused one with `Refused: <reason>. Do not retry unless the reason has changed.`, and a call that timed out says the action may still have been applied, so check the status before retrying. `plan_queue_set_aside_clear` and `plan_queue_report_triage` are the two exceptions, because their reply can mean "call again". `plan_queue_set_aside_report` names the jobs that still need an outcome instead.

`set-routing` requires `run_id` and a full `routing` object (`step_up` optional):

```json
{"action":"set-routing","run_id":"<run-id>","routing":{"workers":[{"provider":"codex","account_ids":["<account-id>"]},{"provider":"claude"}],"verifiers":[{"provider":"claude"}]},"move_in_progress":false}
```

Choices use the same fields and order rule as `plan_queue_start`. `workers: []`
inherits the session that started the run; `verifiers: []` selects checkers automatically; leaving out `step_up` clears it (stop and wait for James).
The choice is validated before saving, including installed CLIs, automatic-account
eligibility, exclusions and checker diversity. An agent's checker list cannot
replace a protected work Copilot seat. James's choice from the page has the
same authority as his saved choice. Saved defaults stay unchanged.

On a running run, `move_in_progress: true` stops and checkpoints its in-progress
sessions, then restarts them with the new choice. Otherwise existing sessions
keep their provider until their next new session. Pause → change → resume is the
simple path. Paused runs start nothing until resumed. Routing changes are logged
and sent to the parent. The page also offers Pause all and Resume all; MCP keeps
controls scoped to one run.

## `copilot-account` (read-only)

```bash
$AIO_MCP copilot-account list            # profiles and their sign-in state
$AIO_MCP copilot-account rules           # routing rules
$AIO_MCP copilot-account route ~/work/x  # which account this folder uses, and why
$AIO_MCP copilot-account route ~/work/x --origin=automation   # ...for an automated run
$AIO_MCP copilot-account doctor          # conflicts, warnings, ambient token vars
```

Add `--json` to any of them for machine-readable output.

`route` assumes an **interactive** session unless you pass `--origin`. That
assumption changes the answer: `automationPolicy` and the provider-exclusion list
only apply to automatic origins, so a workspace can resolve fine interactively
and be refused for every automated run. The assumed origin is always printed
(`Enterprise (owner, as interactive)`), and `--origin automation` (or `--origin=review`,
`loop`, ...) asks the question an automation would actually get. Both the spaced
and `=` forms work; `--origin` with no value is an error rather than a silent
fallback.

**There are deliberately no write commands.** `copilotAccountProfiles` and
`copilotAccountRoutingRules` decide which GitHub identity services a repository,
and this CLI cannot tell the operator apart from an agent — `$AIO_MCP` is
injected into every agent shell. An agent able to add a profile or move the
default could route enterprise code through a personal seat, which is the exact
mistake Copilot account routing exists to prevent. Changes are made in
**Settings › GitHub Copilot Accounts**, or, only when James asks, with
`$AIO_MCP settings set` (see Settings Safety, which lists the rules that apply).

Results are re-parsed through `.strict()` schemas on the way out, so a Copilot
profile home path or a token cannot reach a terminal, a pipe, or a log even if a
future change adds one upstream.

## Runtime Requirements

Settings, loop control, remote-node roster, and remote-node release-readiness
captures need a local orchestrator-tools RPC socket and a known Harness instance
id. Harness injects these into local spawned agent shells:

```bash
AIO_MCP
AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET
AI_ORCHESTRATOR_INSTANCE_ID
AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY
```

`$AIO_MCP` points at the packaged or locally built `aio-mcp` binary. Harness also
prepends the binary's directory to `PATH`, so `aio-mcp` may work directly in that
agent shell. Use `$AIO_MCP` in scripts because it is explicit and survives path
differences between packaged and development builds.

These commands fail outside a local Harness-spawned process. The capability is
private to the current spawn: never copy connection values from another session
or put them in command arguments. Remote agents do not receive the local repair
environment. The browser credential request tools remain the available route
when a session's shell does not have the CLI connection.

For Codex, Harness preserves these four injected names in the private prepared
configuration's shell environment policy. Existing inheritance, exclusions and
other variables remain unchanged. Initial launches and supported native resumes
use the current spawn's bridge; already running children keep their previous
configuration until that session reconnects.

Browser-gateway forwarders and `release-readiness --capture-browser-health` use
separate browser gateway environment variables:

```bash
AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET
AI_ORCHESTRATOR_BROWSER_INSTANCE_ID
AI_ORCHESTRATOR_BROWSER_PROVIDER
```

Those values are normally passed to the browser-gateway MCP forwarder. They are
not part of the generic `$AIO_MCP settings ...` shell repair environment. If
they are missing during a browser-health release capture, the command records
browser gateway health as unavailable rather than opening a browser connection.

## Settings

The settings command is the main self-repair interface for local agents. It
uses the running Harness app, not direct file edits, so validation, normalization,
renderer broadcasts, restart flags, and cache invalidation stay consistent.

```bash
$AIO_MCP settings list [--json] [--category <category>] [--all]
$AIO_MCP settings get <key> [--json]
$AIO_MCP settings set <key> <json-value> [--json]
$AIO_MCP settings reset <key> [--json]
```

Examples:

```bash
$AIO_MCP settings list --all
$AIO_MCP settings list --category mcp --json
$AIO_MCP settings get maxTotalInstances --json
$AIO_MCP settings set remoteNodesEnabled true
$AIO_MCP settings set maxTotalInstances 20
$AIO_MCP settings set defaultModelByProvider '{"codex":"gpt-5.1-codex"}'
$AIO_MCP settings reset remoteNodesEnabled
```

`settings set` parses the value as JSON first. That means `true`, `20`, arrays,
and objects become typed values. If JSON parsing fails, the value is treated as a
plain string.

Useful categories include:

- `general`
- `display`
- `orchestration`
- `memory`
- `advanced`
- `review`
- `network`
- `mcp`
- `rtk`
- `remote-nodes`
- `mobile`
- `auxiliary-llm`

The privileged list surface currently returns all classified `AppSettings` keys.
`--all` is accepted and forwarded for audit-style calls, but it does not
currently reveal extra rows.

### Settings Safety

The settings CLI is privileged when it runs from a known local Harness instance.
It can update settings that the ordinary safe MCP `set_setting` tool cannot
write. This is deliberate: it gives Harness-owned agents a repair path when a
broken setting prevents normal operation.

Because of that, the two surfaces have different write boundaries:

| Surface | Boundary |
| --- | --- |
| `set_setting` / `reset_setting` MCP tools | `open`-tier keys only. |
| `$AIO_MCP settings set` / `reset` | Every key. Change one only when James asks you to. |

There is no per-key "can the CLI change it" answer any more: since 4 December 2026 James decides every setting through
this command as well as the Settings page ("All of them via the CLI"). The `Policy` column reports the safe MCP tool tier
only, so a `read-only` policy does not mean this CLI is blocked. Every write is logged as `privileged_set` /
`privileged_reset`, and the app's settings-change hooks run for it, so the Settings page and the parts of Harness that
cache a value pick up the change. The safe tools still refuse the keys that were closed to them, and secret-tier keys
stay unreadable by `get`.

Some settings are changed on their own page one step at a time, under rules the schema cannot see. This command writes
the whole value, so it applies the same rules to the whole change, refuses with the reason and stores nothing:

- **Claude, Codex and MiMo accounts** (`providerAccountProfiles`, `providerAccountPools`): each provider that has an
  enabled account keeps one; no account is turned on beside or in place of another until James has confirmed on the
  Accounts page that he pays for every account in that pool (the command can neither confirm nor withdraw that); a
  one-year token's switch can be turned on only once Harness has minted the token (the token's record cannot be written
  or removed, only its switch); an account a running session is using cannot be removed.
- **GitHub Copilot accounts** (`copilotAccountProfiles`, `copilotAccountRoutingRules`): an account a running session
  uses cannot be removed ("That Copilot account is in use by a running session. End or switch that session first."), and
  a routing rule cannot name an account that is not in the list ("Routing rule X references unknown profile Y").
  Removing an account from `copilotAccountProfiles` also removes that account's routing rules, as the page's Remove
  does; that rules change is stored, announced and logged as its own `privileged_set`. The list's own schema keeps one
  default account and no duplicate rule target. The page's click-through confirmation for moving a protected rule to
  another account is not applied: the page lets you delete a rule without one, so the same result is open here.
  Resetting `copilotAccountProfiles` clears every account and rule, so it is refused while a session uses an account;
  resetting `copilotAccountRoutingRules` clears the rules only.
- **Microsoft 365 "Always allow"** (`graphAlwaysAllowedChanges`): each tool must be one of the six Microsoft 365 change
  tools ("Not a Microsoft 365 change: X"), and each key must be a trimmed, lower-case account email, which is how the
  card stores it and how a connected account is matched. A tool newly added for an account that is not connected is
  refused, as the card does; approvals the map already holds stay writable if their account has since been removed.
- **Plan Queue Linear team rules, folder links and connection**: saved only after the checks the Plan Queue page makes (below).

Every other key is checked by its own schema only, the same as the Settings page's write of it. That covers the six
Computer Use keys, the other Microsoft Graph keys (`graphClientId`, `graphAuthority` and `graphScopesJson` are read
when the Microsoft connector first starts, so changing them needs a restart, and malformed JSON there breaks the
connector; `graphAgentWritableAccountsJson`, the mailboxes agents may change, takes effect on the next Microsoft 365
call, and a malformed value there lets no mailbox be changed), the two Workspace Secret Card keys, the post-fill
observation lock, `browserLocalComputerEnabled` (restart needed), `allowPrCreation`, `providersExcludedFromAutomation`,
`keepSessionsGoing` and `providerSignalFenceEnabled` (applies to sessions started afterwards).

The 13 keys opened first on 4 December 2026 (`providerAccountProfiles`, `providerAccountPools`, `planQueueRouting`,
`planQueueAccountRules`, `planQueueFolderChecklists`, the three Plan Queue Linear settings, `codexBackupKeepThree`,
`contextEvidenceModeByProvider` and the three Local AI Guard fallback-policy and budget keys) and the five switches
for agent powers added on 1 December 2026 (`agentDeviceSignInGithubAccount`, `agentAdminActionsEnabled`,
`homeBasePairingEnabled`, `homeBaseOperatorEnabled`, `agentSafeRestartEnabled`) work the same way. There is no
`settings propose`: it existed only for a key `settings set` refused, so it and its approval card are gone, together
with the `agentSettingProposalsEnabled` setting.
`planQueueAccountRules` is the never-use and use-last account list for Plan Queue
sessions and automation runs: a never-use account is never started on, switched to or
woken on by the queue or a fresh automation session, and a use-last account is used
only when nothing else can run. It is set on the Plan Queue page, or by a session James asks with
`settings set` (since 4 December 2026), and read live by the queue and at the start of each automation run. It
does not affect sessions James opens himself, loops, or automations that wake an
existing session. A Copilot automation follows only the never-use list, because it
always runs on its folder's Copilot account.
`planQueueFolderChecklists` is the saved checklist for each project folder: the commands
Plan Queue runs to check work there and after merging a moved base branch. A folder with
a saved checklist always uses it, whatever `verifier_gates` and `post_merge_gate` a session
passes to `plan_queue_start`; a caller may name gates only for a folder with no saved list.
It is edited on the Plan Queue page, or by a session James asks with `settings set` (since 4 December 2026). Write one
only when he asks, because the commands run in a shell. `settings set` replaces the whole list, so read it first and keep
the folders already there.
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
`planQueueFolders` is the saved Plan Queue folder list: the project folders a session may
start a run in from another folder, with the `workspace` argument of `plan_queue_start`. Any
folder that is neither on the list nor linked to a Linear project (`planQueueLinearFolderLinks`, a separate list that is read beside this one and never copied into it) is refused with a plain reason, and a folder inside a project (not its
top folder) is refused too. James edits it on the Plan Queue page, or a
session he asks adds a folder with this CLI. Add a folder only when James asks, because a run
works in the folder it starts in, with commands that run in a shell. `settings set` replaces the
whole list, so read it first and keep the folders already there:

```bash
$AIO_MCP settings get planQueueFolders
$AIO_MCP settings set planQueueFolders '["/Users/me/work/shop","/Users/me/work/blog"]'
```

It stays closed to the safe `set_setting` MCP tool.

On 2026-08-29 the two credential-vault unlock keys
(`browserVaultMasterPasswordFile`, `browserVaultAutoUnlock`) and the shared-tab
credential-fill switch (`browserAllowSharedTabCredentialFill`) were opened to this
CLI on the operator's instruction, so that unattended portal logins do not
require a GUI step. They remain closed to the safe `set_setting` MCP tool.

Secret-tier keys are not readable through `settings get`, so `settings list` is
the only place their redacted value appears. All of them are writable,
including `browserVaultMasterPasswordFile`, which is secret-tier (so its value
is redacted in `list` and refused by `get`).

Secret-tier values are not printed:

- `list` shows redacted secret values.
- `get` refuses secret keys.
- `set` and `reset` can operate on secret keys, but report only redacted old and
  new values.

Do not paste CLI output into issues, docs, or chat if it contains local paths,
hostnames, socket paths, or any value you have not checked. The command is
designed to redact secrets, but the surrounding environment may still be
sensitive.

### Setting up Spare time from the command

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

## Remote Nodes

Use this command to check the safe worker roster exposed by the running Harness
app:

```bash
$AIO_MCP remote-nodes
$AIO_MCP remote-nodes --json
```

### Pairing a new worker computer

An agent setting up a worker can pair it without the Other computers page:

```bash
$AIO_MCP remote-nodes pair --label ct-test-mac
$AIO_MCP remote-nodes pair --label ct-test-mac --ttl-minutes 15 --json
```

It issues one single-use pairing credential through the running app, the same
kind Copy Command issues, and prints the ready-to-run `aio-worker pair "<link>"`
command, the canonical connection config and the expiry. The lifetime defaults
to 60 minutes, which is also the maximum. Harness must be accepting worker
connections ("Let your other computers connect" on the Other computers page).
The long-lived manual pairing token (`remoteNodesEnrollmentToken`) is never
read or changed.

Run the printed command on the new computer, for example over SSH. The link
carries every address this computer answers on; the worker tries them in order
and keeps the first that answers. The command contains the credential, so never
paste it into chat, logs or files other than the worker config. The pairing
shows on the Other computers page with the requesting session's name and can be
revoked there. Chat agents without a shell can use the deferred
`issue_remote_node_pairing` tool instead (search the orchestrator tools for
"pair a new remote worker node").

Only Harness-spawned local sessions can issue a credential. Agents running on a
worker computer are refused.

### Sending a follow-up prompt to a `run_on_node` session

`run_on_node` starts an agent on a worker computer and `read_node_output` reads
its reply. To give that same session a second (third, ...) prompt, use the
orchestrator tool `send_node_input` with `{instanceId, message}` (search the
orchestrator tools for "follow-up prompt to run_on_node"). It returns as soon as
the turn has started (`started: true`); read the reply with `read_node_output`
and `waitMs`. If the turn has not visibly started within 15 seconds it returns
`started: false` and the message is still being delivered, so read the output
before sending again.

It is deliberately narrow. It only accepts an instance the calling session
itself started with `run_on_node` (the instance must be remote and record the
caller as its spawn parent), and only while that instance is idle. It refuses
interactive user sessions, other sessions' instances, local instances, an
instance that is working, waiting for an answer or finished, and a second send
while the first is still starting. It is not on the ask-first allowlist, so an
ask-first session holds the call for approval. Terminate the instance with
`terminate_node_instance` when you are done.

## Local AI Guard

Local AI Guard targets are durable runtime records rather than ordinary
`AppSettings` keys. Use the dedicated command family instead of editing the
database or trying to write them through `settings set`:

```bash
$AIO_MCP local-ai discover [--json]
$AIO_MCP local-ai list [--json]
$AIO_MCP local-ai validate '<config-json>' [--json]
$AIO_MCP local-ai enrol '<config-json>' [--json]
$AIO_MCP local-ai set-lifecycle <target-id> <enrolled|paused|retired> [--paused-until <epoch-ms>] [--json]
$AIO_MCP local-ai status [--json]
$AIO_MCP local-ai recheck <target-id> [--kind lightweight|functional] [--json]
$AIO_MCP local-ai rename <target-id> <label> [--json]
$AIO_MCP local-ai update <target-id> <patch-json> [--json]
$AIO_MCP local-ai summary [--window 24h|7d|30d] [--json]
$AIO_MCP local-ai acknowledge <incident-id> [--json]
```

`discover` returns the same bounded, non-secret endpoint metadata used by the
Health Centre. `validate` runs the worker, endpoint, model, and functional
canary checks without writing a target.

`enrol` is deliberately not a blind create operation. The Electron parent:

1. rejects an already managed endpoint;
2. runs functional validation against the supplied configuration;
3. refuses empty results or any failed required probe;
4. checks for a duplicate again; and
5. writes the target through the authoritative repository.

Use `--json` for agent-driven work. The configuration must satisfy
`LocalAiTargetConfigSchema`, including at least one expected model, a canary
chosen from those models, and at least one routing role for an enrolled target.
Endpoint URLs may not contain userinfo and must use a literal loopback, private,
or Tailscale IPv4 host.

`set-lifecycle` makes the same repository change as the Settings UI. A paused
or retired target stops its health checks and canaries at once; `retired` is
the way to stop managing an endpoint you no longer route to. `--paused-until`
is accepted only with `paused` and must be a future epoch-milliseconds time.
Take the target id from `local-ai list --json`.

The remaining subcommands mirror the Health Centre and make the same runtime calls:

- `status` is the Health Centre page: overall state, then per target its label, id, state,
  the helper roles it may take, and the age and outcome of the worker, endpoint, model and
  canary checks, followed by open and acknowledged incidents. Probe messages and evidence are
  left out.
- `recheck` is "Run check". `--kind functional` also runs the canary. The CLI waits as long as
  the target's own probe settings allow; if it still times out, the check may be running (a
  functional check waits for a busy target), so read the result with `status`.
- `rename` changes only the display label: it does not reset health checks or routing. New
  targets are named like `windows-pc · LM Studio`.
- `update` is "Edit". The patch uses the same strict schema as the UI: it cannot change a
  target's location, provider, or endpoint id, but it can change the base URL and lifecycle,
  as the UI can. Prefer `set-lifecycle` for lifecycle changes.
- `summary` is "Local AI effectiveness": local versus fallback tasks, tokens, and cost.
- `acknowledge` is the incident "Acknowledge" button.

The table output is easier for a person to read. Use `--json` when another tool
will parse the result.

## Loop

Lists parked loops, restarts one and closes one. A loop parks in two ways that outlive the
process that started it: `paused` (an operator pause, or the boot-time
running→paused reconcile) and `provider-limit` with no end time (usage-aware
throttling). Both are resumable; every other terminal status is not.

```bash
$AIO_MCP loop list [--all] [--limit <n>] [--json]
$AIO_MCP loop resume <loop-run-id> [--json]
$AIO_MCP loop close <loop-run-id> [--json]
```

`list` shows only resumable loops by default, each with the exact `resume`
command for it. `--all` adds the terminal runs and says why each one cannot
resume.

`resume` re-hydrates the loop from its stored checkpoint when the app has been
restarted since it parked, then starts the next iteration — the same parent-side
path as the renderer's Resume button. It exits non-zero with the refusal reason
when the loop is terminal, unknown, already running, or has no checkpoint to
restore from. Restoring an isolated loop whose managed worktree has been deleted
fails closed rather than silently falling back to the workspace root.

`close` ends one stored run for good without starting it. It is for an old
paused or parked run whose chat has gone, so the app's Close button (in the
chat's "Past loop prompts" list) can no longer be reached. It goes through
`LoopStore.closeStoredRun`, the same call as that button: status becomes
`cancelled`, the end time and reason are set, and the stored checkpoint is
marked cancelled, so `resume` refuses it and `loop list --all` shows it ended.
It prints the run's start date, its goal (shortened) and that it can no longer
be resumed. It never stops a running loop: a run this app holds in memory
(running, or paused after being opened), a run being restored, a run that
already ended and an unknown id are each refused with the reason and left
unchanged. Only a paused run, or a `provider-limit` run with no end time, that
the app does not hold can be closed. One exact id per call; there is no
"close all".

`close` has the same gate as `resume` with one difference. Neither has a rule
for sessions the Plan Queue started. `resume` is refused at `maxSpawnDepth`
because it starts agent work; `close` starts none, so it stays available there.
It raises no approval prompt, and it cannot be undone: a closed run cannot be
resumed.

Resuming spends provider tokens and starts agent work that writes to the loop's
workspace or worktree. It is a deliberate write command, unlike
`copilot-account`, because the alternative was that only a human at the renderer
could ever restart a parked loop.

Be clear about what does and does not gate it:

- There is **no approval prompt**. Unlike the release and calendar mutations on
  the same socket, `loop resume` does not raise a permission request — that
  would put a human click back in the path this command exists to remove. The
  comparable precedent is `run_on_node`, which also starts fresh agent work
  without a dialog.
- Following that precedent, `loop resume` **is** refused for a session that has
  reached `maxSpawnDepth`, the same guard that strips `run_on_node` from such a
  session. `loop list` stays available to it.
- There is **no per-loop ownership check**: any local instance the parent knows
  may resume any resumable loop, and `loop list` shows every recorded run's
  workspace path and goal preview. That is the same visibility an agent shell
  already has by reading `.aio-loop-state/` or the loop-mode database directly,
  so it is not a new disclosure, but it is worth knowing before you widen who
  gets a Harness shell.

This is not `aio-loop-control`. That separate binary is the control channel
*inside* a running loop iteration — it needs the per-iteration
`AIO_LOOP_CONTROL_FILE` in its environment and only records `complete`,
`block`, `wakeup` and `fail` intents for the loop it is running in. Nothing
there can restart a loop that has already parked.

## Plan Queue

Shows who owns each Plan Queue run, moves a run to another session, lists or discards set-aside jobs, and reads Queue health.

```bash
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
```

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

`health` prints Queue health in the Plan Queue page's own words: the heading, the notice when there is one, then one
`label: value` line per measure, including where full test runs happened. The notice appears only while tests have
moved to this Mac because a test machine can't be reached. `--json` gives `{ heading, notice, lines }`, with `notice`
null when there's none. It reads `plan_queue_status`, so it needs Harness running, and sessions get the command
once the bundled `aio-mcp` CLI has been rebuilt.

`list` shows the runs that can be moved: every running and paused run, and
finished runs in the current folder (or a folder inside or around it) that still
hold set-aside jobs. It says
how many finished runs elsewhere were left out; `--all` lists them too. Each run
shows its set-aside count and its owner ("this session" for
the caller, never its own injected id) and the exact `move` command for runs
another session owns. It reads the same data as `plan_queue_status`.

`move` makes the calling session, or the `--to` session, the run's owner. It
acts with James's authority, the same path as Move on the Plan Queue page, so
the current owner does not have to agree. This is what an agent uses when a
`request-handover` goes unanswered, for example because the owner is asleep or
busy with something else. The `plan_queue_control` handover stays owner-only.

It is refused when:

- the caller is a session the queue started (a worker, checker or triage);
- the run is unknown, or has finished with no set-aside jobs left, or the target already owns it;
- the target is not an existing session, was started by the queue, has failed, or is a helper agent (it would close with its parent);
- any of the run's documents is being worked on or checked. Pause the run first.

The new owner is told it now owns the run and receives its pending questions and
end-of-run summary; a target that is asleep is woken to take it over. The
previous owner is told the run moved, unless it is asleep or gone. The move is
logged with the session that asked for it. There is no approval prompt: use it
only for work James has asked you to do, and say which run you moved and why. Unlike
`loop resume`, it is not refused at `maxSpawnDepth`: moving starts no session
itself. A paused run stays paused after a move. Any ordinary session can resume
it when James wants the work to carry on.

`jobs` lists the set-aside jobs in the current folder, or a folder inside or around
it, with each job's id, why it stopped and its document. `--all` adds other folders.

`discard` removes set-aside jobs from the list and deletes their branches, like
Discard on the Plan Queue page. It runs `discard-item` on `plan_queue_control` for
each job, so any session the queue did not start can use it, whoever owns the run or
whichever folder the job is in. Ids are sent 10 to a call.

A parked job always leaves the list. Any work the branch held is kept for 30 days;
bring a job back with `restore-discarded` on `plan_queue_control` (the page has no
button for this). A worktree on the job's own branch has its edits saved to the branch
and is removed. Nothing is deleted until the work is safe, so anything git will not
release stays on disk: a branch another worktree has checked out, a worktree on another
branch or with an unfinished merge or rebase, or anything in a project folder that has
gone. The command lists what was left, and the job's detail says why. Only a job that is not
parked fails. The command reports each job and exits with an error if any failed or
timed out. It is safe to run it again, because Harness may still have finished the work.
There is no approval prompt.

## Browser Credentials

### Saved-login approval for sessions

Request the exact saved login against the live browser target. Take `profileId`
and `targetId` from Browser Gateway; for a shared tab these identify that tab,
not a managed profile to create or a computer name to guess.

```bash
$AIO_MCP browser-credentials request --profile <profileId> --target <targetId> \
    --item "Portal test login" --reason "Sign in to finish this task" --json
$AIO_MCP browser-credentials status --id <requestId> --json
$AIO_MCP browser-credentials cancel --id <requestId> --json
```

`request` defaults to the `login` purpose. Repeat `--purpose login` and
`--purpose totp` if both are needed. The session cannot select a lifetime or
approve its own request. James sees the session, reason, exact website and
computer, saved-login title, requested purposes, duration, and any proposed move
into the agent vault folder. Access defaults to the current task; remembering it
for a limited period (up to one year, never indefinitely) is a separate choice
in that approval.

The request stays `pending` until James decides, including in YOLO mode.
Existing valid permission may be reused within its scope. Repeated requests for
the same task and access reuse the pending reference. Read the actual
`data.status`: `pending`, `approved`, `denied` or `expired`. Only `approved` with
credential authorization metadata permits a retry of secure fill. A manual
handoff, parked escalation or read-only browser grant does not grant saved-login
access. Denial and expiry never perform enrolment or authorization.

After approval, Harness enrols the item and authorizes the exact website,
computer, vault item and purposes. The originating session receives the decision
and can retry `browser.fill_credential`; no password appears in the result.
The live website and computer are checked again before approval is applied and
before secure fill. Navigation, disconnection, a locked vault or changed login
can prevent completion; inspect status rather than treating a button click as
successful authorization.

When the shell connection is unavailable, call
`browser.request_credential_access` with `{profileId, targetId, item, reason,
purposes?}`. Poll with `browser.get_credential_access_status({requestId})` or
cancel with `browser.cancel_credential_access({requestId})`. These tools and CLI
commands use the same service and permission checks. Do not repair this by
editing permission records or borrowing another session's connection.

### Creating a new agent-owned login (register)

`browser.create_agent_credential` needs a `register` permission for the website
the new login is for. When it is refused with
`credential_not_authorized:...`, ask James through the same approval:

```bash
$AIO_MCP browser-credentials request --profile <profileId> --target <targetId> \
    --purpose register [--origin https://dashboard.example.com] \
    --reason "Create a monitoring account for this task" --json
```

or `browser.request_credential_access({profileId, targetId, purposes:
["register"], origin?, reason})`. There is no `--item`: the login does not exist
yet. `--origin` defaults to the tab's website; give it when the login URI you
will pass to `create_agent_credential` is on another website. `register` cannot
be combined with other purposes.

James sees the website, computer, "create a new agent-owned login" and your
reason, and approves with one click, for this session or a limited period. The
agent-folder setting never answers a register request. The permission is scoped
exactly as saved-login access is: a shared tab authorizes by its computer (node
id, or `local`), a managed profile by its own id. Once approved,
`browser.create_agent_credential` works for that website, computer and task with
no further steps. It saves the new login in the `AIO-Agent` folder inside the
Bitwarden organisation and collection named by the `browserVaultOrganizationId`
and `browserVaultCollectionId` settings, and refuses with
`vault_organization_not_configured` while either is empty, so nothing lands in
the personal vault. Set them with `$AIO_MCP settings set` (privileged CLI; closed
to `set_setting`). To type the new password into the sign-up form, request
saved-login access for the returned `vaultItemRef` as usual.

### Filling one named vault field (secret_fill)

`browser.fill_secret` can type one custom field of a vault item, such as a
portal's recovery answer, into one box on the page. When it is refused with
`secret_not_authorized`, ask James for exactly that fill:

```bash
$AIO_MCP browser-credentials request --profile <profileId> --target <targetId> \
    --purpose secret_fill --item "Example portal (AIO-Agent)" \
    --field "Portal recovery phrase" --selector "#userIdentificationAnswer" \
    --reason "Answer the recovery question to finish registering" --json
```

or `browser.request_credential_access({profileId, targetId, item, purposes:
["secret_fill"], fieldName, selector, reason})`. Give names only: there is no way
to pass a value, and none is ever shown, returned, logged or stored with the
request. `--field` must be the exact name of one filled-in custom field on the
item (`custom_field_not_found` and `custom_field_ambiguous` otherwise), and
`secret_fill` cannot be combined with other purposes.

James sees the website, computer, vault item, field, box, reason and vault
folder, and approves or denies in one click. Once `approved`, retry
`browser.fill_secret` with the returned `vaultItemRef`, `secretType:
"arbitrary_named_vault_field"`, and the same `fieldName` and `selector`. The
permission covers only that website, computer, vault item, field, box and task.
Changing any of them needs a new request. It can be used again for the same fill
until the session ends, for 8 hours at most, and cannot be remembered for longer.
If the field is renamed, emptied, removed or duplicated in the vault after
approval, the fill is refused rather than using a similar one. An item outside
the agent vault folder is moved into it on approval, and the approval says so.
Neither YOLO mode nor the agent-folder setting answers it.

Fields or boxes named like bank, card, tax, policy or ID details are refused with
`secret_category_not_allowed`. Harness has no way to allow those yet, on the
Permissions page or anywhere else, so James enters them himself. The check reads
the names, so never rename a field to get round it. If only the selector reads
that way, use another selector for the same box and say so in the reason.

It works on shared Chrome tabs only. After the fill, the extension shows agents
`[saved secret]` in place of the value, and refuses screenshots and scripts on
that site until the page has moved on. A Harness-managed profile has no
such lock, so a request there is refused with `secret_field_needs_shared_tab`. If
James has switched off "Lock shared tabs after a credential fill", every request
is refused with `secret_field_needs_tab_lock`. A box
inside a frame from another website cannot be filled this way.

### Codex device sign-in tools

These are Browser Gateway MCP tools carried by the `browser-gateway` forwarder,
not separate `aio-mcp` CLI commands. Discover them with
`browser.tool_search({query: "Codex device login"})` or
`browser.tool_describe({name: "browser.start_device_login"})`. Follow the returned
invocation instructions; the stable tool interface uses
`browser.tool_execute({name, arguments})` for these tools.

| Tool | Required arguments | Result |
| --- | --- | --- |
| `browser.start_device_login` | `{nodeId, profileId}`, optional `provider` (`codex`, the default, or `copilot`) | Start one native sign-in; return the operation view below. `profileId` names the native profile for that tool. |
| `browser.read_device_login` | `{loginHandle}` | Return the current operation view. |
| `browser.cancel_device_login` | `{loginHandle}` | Cancel the operation and invalidate its handoff; return its view. |
| `browser.fill_device_login` | `{loginHandle, profileId, targetId}` | Request approval, then securely fill **and submit** once. Here `profileId` and `targetId` identify the real browser tab. |

Start/read/cancel return `{handle, profileId, provider: "codex" or "copilot", nodeId,
expectedIdentity, expiresAt, state, error?}`. Pass the returned **`handle` as
`loginHandle`** in subsequent requests. `expiresAt` is epoch milliseconds;
`state` is `starting`, `awaiting_handoff`, `reserved`, `delivering`,
`awaiting_login`, `verifying`, `authenticated`, `failed`, `cancelled` or `expired`.
`error`, when present, is a fixed non-secret failure code. No response contains
the device code, native command output or caller ownership fields.

The native worker must explicitly enable `codexDeviceLogin` with an expected
identity. Its profile must already be registered in Harness's trusted Codex
account pool, enabled, non-legacy and `allow-routed`, with the same expected
identity; its native profile directory must be fresh. The caller is a current
local Harness session. Its forwarder supplies the private generation capability
automatically in the authenticated envelope; never add owner, generation or
capability fields to tool arguments or copy them from another session.

**Copilot.** `provider: "copilot"` names a Harness Copilot account (its profile id, with a verified GitHub login as
the expected identity; the identity is the GitHub login, not an email). The worker opts in with `copilotDeviceLogin`
(`{enabled: true, expectedIdentity: "<github login>"}`), the destination is `https://github.com/login/device` in a tab
that shows "Signed in as" the expected login, and the extension must be 0.2.62 or later. The approval is the account's
own standing approval ("Sign this account in automatically" in Settings, Copilot accounts); without it every Copilot
sign-in asks. The code is `ABCD-1234`; the extension fills the eight boxes, presses Continue, then Authorize on the page
that follows (livetest check 17 proves that second page).

Both worker connections (native sign-in and browser delivery) require
certificate-validated TLS. The destination must be a live shared extension tab
at `https://auth.openai.com`, allowed by its origin policy, with shared-tab
credential fill opted in, secret-observation protection enabled, and extension
support for session claims and secure Codex device handoff. Use Browser Gateway
health, preflight and listed targets; a configured URL or advertised capability
alone does not prove that the required connection is live.

Read until `state` is `awaiting_handoff`, then call fill. Pending consent returns
`{status: "requires_approval", requestId, operation}`. Wait for the normal visible
approval of that exact operation, identity and target; retry fill with the same
handle and browser target. There is **no `requestId` input**. Success returns
`{status: "submitted", operation}`; do not send a separate submit click. Read the
operation until `authenticated` before claiming native sign-in succeeded.
Cancellation, expiry, a changed session or connection, and stale target bindings
can refuse the handoff. Never work around a refusal by extracting the code from
output, snapshots or screenshots, or by typing it with ordinary browser tools.
This documents the source interface, not deployment or live sign-in evidence.

### HTTP sign-in prompts (Basic/Digest)

Chrome sometimes shows its own username/password pop-up instead of a page form
(HTTP Basic or Digest auth, e.g. a staging site behind a server login). That
prompt is browser UI, so `browser.fill_credential` cannot type into it. Use
`browser.fill_http_auth({profileId, targetId, vaultItemRef, url?})` instead: it
navigates the tab with the saved login staged inside the extension for that one
navigation, answers the prompt from it, and returns `{ httpAuth: 'answered' |
'rejected' | 'not_challenged', tab }`. The signal is an `httpAuthChallenge`
field on `navigate`, `find_or_open`, `reload` or `snapshot` payloads.

The same standing login approval as `browser.fill_credential` covers it; run
`browser.request_credential_access` first when it is not approved yet. The
password never enters the page, so the tab stays readable afterwards and the
agent can carry on checking the site. A `rejected` result means the saved
password is wrong for the site: the prompt is cancelled and will not loop — do
not ask the user to type it in Chrome. Plain-http targets are refused with
`http_auth_insecure_origin` (the password would travel unencrypted), except
loopback for local development. The current build answers prompts on shared
existing Chrome tabs; managed profiles follow later.

### Legacy operator management

`list` and `revoke` remain available to authenticated sessions. Legacy enrol and
authorize payload formats remain documented below, but the session CLI refuses
both with `operator_credential_approval_required`; a session connection does not
prove operator consent. Use `request` above for new session access. Operator
management through the Browser Gateway settings and explicitly configured
bootstrap services retains its own route.

Historical enrol/authorize command forms, rejected from the session CLI:

```
aio-mcp browser-credentials enrol --item "ProContract (AIO-Agent)" \
    --origin https://procontract.due-north.com

aio-mcp browser-credentials authorize --node windows-pc \
    --origin https://procontract.due-north.com \
    --purpose login --purpose totp \
    --vault-folder AIO-Agent --expires-in 90d \
    --note "ProContract unattended login"

aio-mcp browser-credentials list [--profile default]
aio-mcp browser-credentials revoke --id <authorizationId>
```

### Scope: the part that is easy to get wrong

`authorize` needs exactly one of `--local`, `--node <nodeId>` or
`--profile <id>`. This is not cosmetic. At fill time
`credentialAuthorizationProfileScope` resolves a shared existing tab to its
**node** scope, because a shared tab's own profile id is per-tab and ephemeral;
only a managed browser profile authorizes by its own id. A grant on the wrong
scope is created happily and can never match, and the failure appears much later
as `credential_not_authorized:no_authorization_for_profile`.

- Your everyday Chrome on a worker machine: `--node windows-pc`
- Your everyday Chrome on this machine: `--local`
- An agent-managed browser profile: `--profile aio-procurement`

`--node` takes either the friendly name (`windows-pc`) or the roster UUID; the
name is resolved to the id, because the id is what the fill actually looks up. An
unknown scope is refused main-side and the error lists the real ones with both
name and id. The scope is printed back on success, so a wrong one is visible at
the point of creation.

### Origins

`--origin` and `--purpose` may be repeated. Origins take the form `https://host`
or `https://*.host` for a subdomain wildcard, and are normalised the way a
browser normalises them, so an international host is punycoded and a trailing dot
is dropped rather than stored in a form that could never match.

A non-default port is KEPT, because the fill-time matcher compares against
`new URL(pageUrl).host`, which includes one. A council portal on `:8443` works.
The scheme's own default port is dropped, as a browser drops it.

Refused: a path in a host field, embedded credentials (`https://user@host`),
empty labels, and a non-leading wildcard. A path in a full URL is dropped
rather than refused, so you can paste an address bar.

Also refused: a wildcard whose base is a public suffix. `*.com` and `*.co.uk`
are grants over an entire registry rather than an organisation.

The same origin rules apply to `enrol`, so a login you can bind is always a login
you can authorize. All of it is enforced in the main process rather than in the
CLI process, because the CLI binary is not the only thing that can reach the RPC
socket.

`authorize` takes the purposes `login`, `register`, `totp` and `email_code`.
`secret_fill` is deliberately not offerable here, so financial and identity secret
fills stay off this door. A session asks for one named field with `request`
instead (above).

Expiry is required, never defaulted: `--expires-in 90d` or `12w`, or
`--expires-at <epoch ms>`. Standing consent is capped at one year, enforced in
the main process by the same `assertAuthorizationExpiry` the Settings UI uses.

`--move-into-folder` moves a vault item into the agent folder when it lives
elsewhere. It widens what an authorized fill can reach, so it is never implied.

No command prints a password. Enrolment returns a vault item reference and a
username only.

### Why this exists

Until 2026-08-29 enrolment and authorization were renderer-only, and the enrol
schema stated that an agent must never enrol its own credential. The operator
overruled that: a required GUI step per portal was the one thing preventing
unattended operation, and the work being blocked was always authentication
rather than approval. The legacy formats reuse the Settings UI's request
schemas. The saved-login approval flow now supersedes direct session enrolment
and authorization: agents request access, and the operator decides before the
services perform either operation. Approval to send anything a person will see
is a separate control and is unaffected.

## Release Readiness

Use this command to build the mobile release readiness report from evidence:

```bash
$AIO_MCP release-readiness --evidence release-evidence.json
$AIO_MCP release-readiness --evidence release-evidence.json --json
$AIO_MCP release-readiness \
  --evidence release-evidence.json \
  --expected-worker-version <version> \
  --expected-extension-version <version>
```

It can also capture live remote-node and browser-gateway evidence:

```bash
$AIO_MCP release-readiness \
  --capture-remote-nodes \
  --capture-browser-health \
  --evidence release-evidence.json \
  --expected-worker-version <version> \
  --expected-extension-version <version> \
  --write-evidence release-evidence.merged.json
```

Pass the expected version flags when this command is used as a release gate:

```bash
--expected-worker-version <version>
--expected-extension-version <version>
```

Without those flags, the worker redeploy and browser-extension reload checks
only require deployment/reload evidence. They do not prove the deployed worker
or extension matches a specific version.

Manual evidence flags are available for the release steps that cannot be
captured automatically:

```bash
--harness-restarted-at <ms|iso|now>
--native-host-drill-ran-at <ms|iso|now>
--native-host-drill-passed
--native-host-drill-node <name>
--native-host-drill-summary <text>
--testflight-released-at <ms|iso|now>
--testflight-bundle-id <id>
--testflight-build-number <number>
--testflight-beta-group-attached
--testflight-smoke-passed
--play-released-at <ms|iso|now>
--play-package-name <name>
--play-version-code <code>
--play-track internal
--play-committed
--play-smoke-passed
```

Run `$AIO_MCP release-readiness --help` for the current concise usage text.

## Troubleshooting

`orchestrator-tools RPC unavailable: parent socket/instance id missing`

`browser-credentials` says instead: "This command only works inside a Harness
agent session. To grant a permission yourself, use Browser Gateway > Permissions
in Harness." Every `aio-mcp` command needs a Harness agent session; it does not
work from an ordinary terminal, even with the full path to the binary.

The shell lacks one or more connection values, including its private capability.
Check presence only:

```bash
node -e 'for (const key of ["AIO_MCP", "AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET", "AI_ORCHESTRATOR_INSTANCE_ID", "AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY"]) console.log(key + ": " + Boolean(process.env[key]))'
```

Never print the values. For saved-login access, use
`browser.request_credential_access` immediately if that tool is available.
After installing a rebuilt Harness, reconnect only the affected Codex session:
open its session menu and choose **Restart and resume**. This refreshes its
current-spawn bridge while preserving the conversation. Then send:
"Continue the saved-login request for the same website and computer. Check its
status, wait for approval if pending, then retry secure fill and verify sign-in."
Do not restart unrelated sessions or copy connection values into the shell.

`connect ENOENT` or a timeout

These errors show that this shell cannot reach the parent connection. Check the
running app and whether this session was launched before an app restart; they
do not prove the app is down. Use available browser tools for saved-login access,
or reconnect the affected session through Harness and retry.

`Unknown settings option` or `Unexpected settings ... argument`

Run:

```bash
$AIO_MCP settings --help
```

For strings that begin with `--`, put the option after the required positional
arguments only when the command supports it, or encode the value as JSON if that
fits the setting.

`settings set` wrote a string instead of a structured value

Quote valid JSON as a single shell argument:

```bash
$AIO_MCP settings set defaultModelByProvider '{"codex":"gpt-5.1-codex"}'
```

## Development Notes

The dispatcher lives in:

- `src/main/mcp/aio-mcp-dispatcher.ts`
- `src/main/mcp/settings-cli.ts`
- `src/main/mcp/remote-nodes-cli.ts`
- `src/main/mcp/release-readiness-cli.ts`

The binary path resolver checks:

1. `<resourcesPath>/aio-mcp-cli/aio-mcp[.exe]`
2. `dist/aio-mcp-cli-sea/aio-mcp[.exe]`

When adding a new `AppSettings` key, keep the settings CLI surface in sync:

1. Add the key and default to `AppSettings` and `DEFAULT_SETTINGS`.
2. Add user-visible metadata when appropriate.
3. Classify the key as `open`, `read-only`, or `secret`.
4. Confirm `aio-mcp settings list --all --json` reports it with safe redaction.
5. Add or update tests for the key's safe MCP behavior and privileged CLI behavior.

Focused verification for CLI changes:

```bash
npm run test:quiet -- \
  src/main/mcp/settings-cli.spec.ts \
  src/main/mcp/aio-mcp-dispatcher.spec.ts \
  src/main/mcp/orchestrator-tools-rpc-server.spec.ts \
  src/main/mcp/orchestrator-settings-tools.spec.ts \
  src/main/mcp/remote-nodes-cli.spec.ts \
  src/main/remote-node/agent-pairing-command.spec.ts \
  src/main/mcp/release-readiness-cli.spec.ts

npm run build:aio-mcp-dist
dist/aio-mcp-cli-sea/aio-mcp --help
dist/aio-mcp-cli-sea/aio-mcp settings --help
dist/aio-mcp-cli-sea/aio-mcp local-ai --help
```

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
