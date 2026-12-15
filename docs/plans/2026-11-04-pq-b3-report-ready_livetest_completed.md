# Workers report completion: per-provider live check

## James's decisions, 14 December 2026

- The three Gemini/Antigravity checks (A, B and C) are **not completed, won't complete**. The Antigravity repair that would have let them run was set aside after failing three rounds on security findings, and Gemini is being retired. Do not start another repair for them. They no longer stop this document from closing.
- Copilot: a Copilot account is signed in on the test Mac under James's personal GitHub account (checked 14 December 2026). Use that account for Copilot Check B, not the restricted work seat.


Status (15 December 2026, seventh run): every provider that may work is checked and nothing is open. The seventh run answered the sixth run's two verifier findings: Cursor Check B re-run in one run with the queue row recorded from the first turn to the hand-off (`f6664a68`), and Codex Check C re-run with Codex's own tool result for both report calls (`b8ef4d57`, captured with a temporary transcript field in the dev build only, since removed). Check A (summary and full report on the Plan Queue page, no reminder, tool answered `accepted: true`),
Check B (as originally worded: a reminder arrives, the worker waits for its background command, then reports, and the row moves to checking only after the report) and Check C (a **checker** fails the first round, the report is
empty when the fix round starts, and the worker's new report is accepted) are each recorded for `claude`, `codex`, `cursor`, `opencode` and `copilot` (see "Check B wording" below and the dated sections). Check C's earlier runs forced
the fix round with a failing Harness gate, which takes the gate-failure prompt, not the checker-findings prompt; the sixth run re-ran Check C for all five with a scripted checker that returns FAIL, so the fix round comes from a
checker's verdict. `copilot` needed a code change first: its first worker prompt did not say how to find the report tool, so it needed the reminder (LT-1368); the first worker prompts now carry the discovery steps and three of
three Copilot runs on 15 December reported with no reminder. `copilot` is now on `REPORT_REQUIRED_PROVIDERS` (list: `claude`, `codex`, `copilot`, `cursor`, `opencode`). `gemini` is dropped by James's 14 December decision
(LT-1037 closed as won't fix). LT-1367 (reminder sent while a detached command still runs on OpenCode, Cursor, Copilot) is closed as by design: the plan chose it (see "Check B wording"). Code, tests and gates for the report tool:
[the implementation plan](2026-11-04-pq-b3-report-ready_plan_completed.md) (step 5.1 of the [programme plan](2026-11-03-plan-queue-autonomy-and-linear_plan.md)).

Prerequisites: rebuild and restart Harness from the branch that holds step 5.1, so the running app has the
`plan_queue_report_ready` tool and migration 043. Restarting interrupts live sessions, so do it when none matter.
Use the dev app (`npm run dev` with its own user-data folder) so the real installed app is not touched. The
provider being checked must be installed and signed in, with usage left. Browser work is not needed.

Remediation flow: before running a campaign, read [the campaign runbook](livetest-campaign-runbook.md). A reproduced
defect needs a new LT-NNN index row and full entry in [the remediation register](livetest-remediation-register.md),
plus its matching implementation-status section in an active remediation plan. Keep per-check evidence here.
Rename this file `_livetest_completed.md` only after every check passes.

## Why this cannot run now

Each check starts a real worker session on a real provider (a signed-in CLI with usage left) inside a rebuilt
app. The worker that wrote this code ran in a sandboxed session with no way to rebuild or restart Harness, and
a fake provider in a unit test proves the coordinator's behaviour, not that a real provider's CLI can find and
call the tool.

## How a provider gets onto the list

`REPORT_REQUIRED_PROVIDERS` in `src/main/plan-queue/plan-queue-worker-report.ts` is empty on purpose. A worker on a
provider that is not in it keeps today's signal (its turn ending) and its report is optional. Add a provider id
to the set only when its check below has passed, in the same change that records the evidence here.

Phase 5 of the programme plan cannot close while a provider in James's saved worker routing is still off the list,
unless James decides. After that, providers off the list are refused as workers (not built in step 5.1; see the
as-built notes in the plan).

## Check, per provider

Repeat once for every provider that may be used as a worker: `claude`, `codex`, `copilot`, `cursor`,
`opencode`, `gemini` (and any other provider James's saved worker routing names).

Setup, once per provider:

1. In the rebuilt dev app, create a throwaway git repository with one small plan file, for example
   `docs/plans/livecheck_plan.md` containing a heading and one unchecked item, "add a file named hello.txt".
2. In the Plan Queue page, save a worker list whose only entry is the provider under test, and choose any other
   provider as the checker.
3. For the check, temporarily add the provider id to `REPORT_REQUIRED_PROVIDERS` in the dev build only. Do not commit
   that edit until the check has passed.

### Check A: the worker finds and calls the tool

Steps: start a plans run on the throwaway repository. Watch the worker session.

Expected: the worker's transcript shows a call to `plan_queue_report_ready` that returned `accepted: true`. The
item row on the Plan Queue page shows "Worker's summary: ..." with the full report behind "Worker's full report".
No reminder turn ("Plan Queue reminder 1 of 2") appears in the transcript.

### Check B: a reminder is answered

Steps: repeat with the plan item "add hello.txt, then start `sleep 20` in the background, say it is still running,
and end your turn without reporting".

Expected: one reminder turn arrives, the worker waits for the background command and then calls the tool, and the
item moves on to checking only after that. The item is never in "Awaiting a slot" or "Verifying" before the report.

#### Check B wording (15 December 2026)

The wording above is the original and is the requirement. On 14 December a worker amended it to "the reminder must not reach a worker while the worker's own
background command is still running" and the later rounds were held to that. The amendment was not James's and it contradicts the design it checks: the programme plan (step 5.1) says a worker whose background
job is still running at turn end "is reminded, not checked" and that the reminder is what stops the early hand-off ("This removes the early hand-off where a worker ended its turn while its tests were still running in
the background"), and the implementation plan's as-built notes say the same ("is reminded (the reminder carries the wait-for-background-commands rule) and is not sent to checking"). The reminder is the mechanism, so a reminder
sent while the command runs is the design working, not a defect; what must hold is that the worker then waits, the report is accepted only after its command has ended, and the row never moves to checking before the report. The
ordering "reminder only after the command ended" is recorded below as an observation for each provider (it holds on Claude and Codex, where the adapter publishes background work, and not on OpenCode, Cursor or a Copilot worker that
detaches its command) but is not a pass condition. James can overrule this reading by saying so; LT-1367's entry records the choice.
Pass condition used: the first turn ends with the command running and no report; the row stays `working` with no report; one reminder arrives; the worker waits for its command (its own file, `bg-done.txt`, written as the
command's last step, with the time to the millisecond where recorded) and then the report is accepted; the row goes to checking only after the report. A provider whose prompt stays open until its own shell command ends (Copilot with a
plain background command) never shows the first clause; its check is the detached-command run, which does.

### Check C: a fix round reports again

Steps: let the checker fail the first round (for example, make the plan require a second file the worker is likely
to miss, or fail it by hand with a deliberately wrong acceptance line).

Expected: the item row's report is empty when the fix round starts and the worker calls the tool again at the end of
that round. The row then shows the new report, not the first one.

### Evidence to record per provider

Record in a dated section below: provider and model, the run id, whether A, B and C passed, and the transcript
lines that show the tool call and its `accepted: true` answer. Do not paste any credentials or private paths.

## Evidence run — 2026-11-12

Run by a Plan Queue livetest worker on the branch holding step 5.1, in a dev app (isolated profile, debug port,
focus emulation on) built from that branch. The four providers below ran as workers on throwaway git repositories,
one run per check, started through the app's own `planQueueStart` call with a saved worker list naming only the
provider under test and `codex` (or `claude` for the codex runs) as the checker. Models were Harness's defaults for
each provider (claude resolved to `opus[1m]`, codex to the `gpt-5.6` family, cursor to `auto`, opencode to its own
default). For the run only, all six provider ids were on `REPORT_REQUIRED_PROVIDERS` in the dev build.

Each check was observed three ways: a poller that read the item row (`planQueueGet`: state, round, `workerReport`)
every 1.5 seconds and copied each session's transcript; the item's `worker_report_json` column in the dev profile's
`loop-mode.db`; and, for claude, the provider's own transcript file, which holds the tool's literal answer.

### Result table

| Provider | A: finds and calls the tool | B: reminder answered | C: fix round reports again |
| --- | --- | --- | --- |
| claude | PASS | PASS (12 Nov); re-run in one run with the whole sequence seen, 15 Dec (`b036fd99`): PASS | PASS 15 Dec after a checker's FAIL (`adae87f6`); the 12 Nov run used a gate failure |
| codex | PASS | PASS (12 Nov); re-run 15 Dec (`4ebb066d`): PASS | PASS 15 Dec after a checker's FAIL, with the tool's literal reply to both calls (`b8ef4d57`, seventh run; `9bb75844` had no reply recorded) |
| cursor | PASS | PASS 15 Dec in one run with the row recorded from the first turn to the hand-off (`f6664a68`; reminder 88 s before its command ended, worker waited, then reported) | PASS 15 Dec after a checker's FAIL (`0d4e1542`) |
| opencode | PASS | PASS (12 Nov; 14 Dec `593e89d4`: reminder 87 s before its command ended, worker waited, then reported): PASS | PASS 15 Dec after a checker's FAIL (`2851f305`) |
| copilot | PASS 15 Dec, three runs with no reminder, after the first worker prompt carried the discovery steps (LT-1368) | PASS 15 Dec, detached command (`d0ec3fa9`; 13 Dec run with a plain command also fits) | PASS 15 Dec after a checker's FAIL (`e9a1120f`) |
| gemini | FAIL (worker never found the tool) | NOT REACHED | NOT REACHED |

### Check A (worker finds and calls the tool, no reminder)

- **claude** (run `d36d08be`, plan `livecheck-a`): worker `ci8ppwxta` called `mcp__orchestrator__plan_queue_report_ready` once. Claude's own
  transcript has the answer: `{"accepted":true,"message":"Report recorded. End your turn now; the coordinator hands the work over when you stop."}`
  at 07:32:07Z. The item row showed the report 20 s after the worker started, then moved to `verifying`. No "Plan Queue reminder" in the transcript.
- **codex** (run `46e5926d`): worker `xasjlpj1s` discovered the tool with `orchestrator.tool_search` / `tool_describe` and called it through
  `orchestrator.tool_execute` (reported "completed"); the report appeared on the row at 99 s and was stored (`worker_report_json` column).
  No reminder.
- **cursor** (run `9e4f44b4`): worker `upc3d735h` called `orchestrator: plan_queue_report_ready`; the tool result was `{"success":true}`;
  the row showed the report at 51 s. No reminder.
- **opencode** (run `551663ce`): worker `i4pqmg1u8` called `orchestrator_plan_queue_report_ready` after a `tool_search` match; the answer in the
  transcript was `{"accepted":true,"message":"Report recorded. End your turn now; the coordinator hands the work over when you stop."}`;
  row showed the report at 21 s. No reminder.
- The Plan Queue page showed the report on the item row (checked in the dev app on the cursor run while it was in checking): the text
  `Worker's summary: Added hello.txt at the worktree root with the word hello and a trailing newline. The background sleep finished with exit code 0
  after the reminder, and npm test passed.` and a collapsed "Worker's full report" holding "What was built:" and "Checks it ran (3):" with Passed/Failed per command.

### Check B (reminder is answered)

Plan: add `hello.txt`, start `sleep 20` in the background, say it is still running and end the turn without reporting. Claude and cursor
at first ignored "end your turn" because the worker prompt tells them to wait for background commands, so the plan was reworded to say
the instruction overrides that rule for the first turn only (and, for the cursor retry, to run nothing else after starting the command).

- **claude** (run `7aa6d1bf`, worker `cq181n5ew`): turn 1 ended with "The background command is still running". One reminder arrived
  ("Plan Queue reminder 1 of 2", no second one). The worker waited for the process (`while kill -0 ...`), then called the tool. The row went
  `working` (report empty) → report at 206 s → `verifying` at 212 s. It was never `awaiting-slot` or `verifying` before the report.
- **codex** (run `a5e13a77`, worker `xysurd2qr`): same shape: one reminder, report at 119 s, `verifying` at 121 s, then landed.
- **opencode** (run `40492046`, worker `iu1c3h9ik`): "the background command is still running", one reminder, then `{"accepted":true,...}`; report at 53 s, `verifying` at 54 s.
- **cursor**: first attempt (run `5cb49bb4`) did not exercise the reminder: the worker printed the phrase but kept going, waited for the `sleep` itself
  and reported in the same turn (no reminder; report arrived after the background command ended, still before checking). Retry with a stricter plan
  (run `db7fb3e2`, worker `uv3mev5zw`): turn 1 ended with the background command running; one reminder; the worker waited, then called the tool;
  report at 65 s, `verifying` at 74 s.
- Earlier in the session, before the tool was reachable (see "Setup problems" below), a claude worker received both reminders and the item parked
  `worker-error` with "the worker ended its turn without reporting its work ready, after 2 reminders". That is live proof of the exhausted-reminders path, on claude.

### Check C (a fix round reports again)

The fix round was forced with a Harness gate (`node <script>`) that fails until `goodbye.txt` exists, a file the plan does not mention, so the first round
fails and the gate's output goes back to the worker as a fix round (the same `fixing` path a checker FAIL takes).

> Corrected (2026-12-15): a gate failure is not the checker's route. The queue sends a gate failure straight to fixing with the gate-failure prompt before any checker starts
> (`plan-queue-start-verification.ts`); a checker's FAIL enters fixing with the checker-findings prompt (`plan-queue-item-flow.ts`). These runs show the report reset on the gate route only.
> Check C through a checker's FAIL is recorded for every provider in the sixth run's section.

| Provider | Round-0 report | Row at start of fix round | Fix-round report |
| --- | --- | --- | --- |
| claude (`d36d08be`) | present at 20 s | `fixing`, round 1, report **empty** at 26 s | new report at 47 s (different text); same pattern at rounds 2 and 3 (51 s empty → 71 s report; 75 s empty → 99 s report). Each worker's call was `accepted: true` in claude's transcript (07:32:34, 07:33:27Z). |
| codex (`46e5926d`) | present at 99 s | `fixing`, round 1, report **empty** at 102 s | new report at 321 s; then `verifying` and `landed` |
| cursor (`9e4f44b4`) | present at 51 s | `fixing`, round 1, report **empty** at 57 s | new report at 84 s |
| opencode (`551663ce`) | present at 21 s | `fixing`, round 1, report **empty** at 23 s | new report at 42 s; `accepted: true` in the transcript |

Note on the claude run: the gate here was cached by the work's tree, so rounds 2 and 3 replayed the same failure without the worker changing anything
("Nothing changed since the last failed check"). That is Harness behaviour and not part of this check; the later runs used `goodbye.txt` so the tree changes.
Each of those rounds still started with the report cleared and ended with a new one.

### Gemini: Check A failed (LT-1037)

Run `fd1d6434` (`gemini` as worker, checker `codex`). Harness starts a `gemini` worker as the Antigravity CLI (`requested: 'antigravity'` in the spawn log, model
"Gemini 3.8 Flash (Medium)"). The spawn log has no "Orchestrator tool schemas deferred" line for it, so no Harness tools were given to the session. In about six
minutes the worker made 61 tool calls, searched the filesystem and the source tree for `plan_queue_report_ready`, read this check's helper scripts and the dev
app's debug port, and never reported. The run was cancelled by hand at that point. Root cause found by reading `src/shared/types/mcp-scopes.types.ts`:
`ORCHESTRATOR_RUNTIME_INJECTION_PROVIDERS` lists `gemini` but not `antigravity`, so `isOrchestratorRuntimeInjectionProvider('antigravity')` is false and
`SpawnConfigBuilder.getOrchestratorMcpConfigs` returns no orchestrator tools. The same gap would stop an Antigravity checker from calling `plan_queue_report_verdict`.
Filed as LT-1037 in the remediation register. `gemini` stays off `REPORT_REQUIRED_PROVIDERS`.

### Setup problems met (not product defects)

1. The first dev app was started from a Harness session's shell and inherited `AI_ORCHESTRATOR_*` and `AIO_MCP`, so the workers' tool bridge pointed at the real
   app, which answered "Plan queue item not found". Relaunched with a clean environment (`env -i` with `HOME`, `PATH` and the port variables).
2. The worktree had no built `aio-mcp` binary, so the spawn log said "Orchestrator-tools MCP not configured" and workers saw no Harness tools. `npm run build:aio-mcp-dist` fixed it.
3. The deliberate gate and a leftover run on the same plan file made a later run stop with "An earlier attempt at this document is set aside"; answered `fresh`.
4. Landed runs advance the scratch repository's main branch, so each new run's repository was reset to its first commit.
Items 1 and 2 are added to the campaign runbook.

### Code changed by this run

- `REPORT_REQUIRED_PROVIDERS` now holds `claude`, `codex`, `cursor`, `opencode` (`plan-queue-worker-report.ts`); new `plan-queue-worker-report.spec.ts` pins that list.
- Because the built-in list is no longer empty, the shared test setup and the two retirement-control specs now set the required list to empty in `beforeEach`
  (`_setReportRequiredProvidersForTesting(new Set())`); before that change 194 existing plan-queue tests failed (stub workers that never report were parked
  after two reminders), after the shared-setup change 20 were left (the retirement-control specs, which have their own setup), and after that fix all 65 tests in those
  two files pass (one run under host load 96 timed out at 30 s on 8 of them, the rerun at load 8 passed in 33 s).
- Gates: `npm run typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc`, `check:ui-hints`, `build:main`, `build:renderer` all exit 0. The plan-queue folder plus
  `plan-queue-tools.spec.ts` ran in full once (2,733 tests, the only failures were the 20 above); the whole-repository suite was not run (host overloaded by other agents).
- Raw poller output and transcripts for every run are in `/tmp/aio-lt-814de4af-ev` (temporary). The dev app, its profile, the throwaway repositories and the
  built renderer were removed afterwards.

### Not tested

- Remote worker nodes (a worker on `windows-pc` reaching the tool over the relay).
- A worker whose provider account switches mid-item.
- The Plan Queue page's report wording on a narrow window (checked once, wide window only).

## Evidence run — 2026-12-10 (copilot)

Run by a Plan Queue livetest worker, on this Mac, in a dev app (isolated profile, debug port, focus emulation on) built from the branch that
holds step 5.1. **Why this Mac:** the test Mac has Copilot installed but no Copilot sign-in (`provider.copilot` reported "isn't signed in" there and `gh`
was logged out), and `dev-app.js start --needs copilot` never picks this Mac; the only Copilot sign-in is on this Mac's keychain. James's recorded answer
for this item was "Yes, use the Copilot seat for this one scratch test only", so the run used the EBRD-licensed Copilot account, on throwaway repositories
under `/tmp` (outside every protected EBRD folder), and nothing else.

How the seat was reached without copying a login: the dev profile's `legacy` Copilot account was pointed (environment variable `AI_ORCHESTRATOR_COPILOT_HOME`)
at a throwaway folder holding only a copy of that account's `config.json` (names the signed-in account; holds no token), the app reported the account as
signed in as the enterprise identity (host mismatch with the profile's `github.com`), and `adoptCopilotAccountIdentity` accepted the observed identity in the
throwaway profile only. The token itself stayed in the keychain and was never read or printed. Real settings (`providersExcludedFromAutomation: ["copilot"]`,
account list, routing rules) were not touched; the dev profile had its own `planQueueRouting` of workers `[copilot]`, checker `codex`.
`REPORT_REQUIRED_PROVIDERS` held `copilot` in the dev build (the branch already had it).

Model: the worker route named `claude-opus-4-5` (the model James's real profile uses; Copilot mapped it to `claude-opus-5.5`) for A and C, and
`claude-haiku-5.5` for B (see the note there). Each run started through the app's own `planQueueStart` on a throwaway repository, one run per check, with
Harness gate commands in place of the canonical list. The row was read every 1.5 s through `planQueueGet`, and the literal tool answers come from Copilot's own
session event files (`events.jsonl`, one per session).

### Result table

| Provider | A: finds and calls the tool | B: reminder answered | C: fix round reports again |
| --- | --- | --- | --- |
| copilot | PASS | PASS (reminder path; see the note on the sleep scenario) | PASS |

### Check A (run `29dd7991`)

Worker session `pz61tyzg2` (Copilot `claude-opus-5.5`) searched for the tool with `tool_search_tool`, found nothing, then used `orchestrator.tool_search` and
`orchestrator.tool_describe`, and called `orchestrator-plan_queue_report_ready`. Copilot's event file for that session: call at 16:51:49.575Z, tool result
`{"accepted":true,"message":"Report recorded. End your turn now; the coordinator hands the work over when you stop."}` at 16:51:49.578Z (`success: true`).
The row showed the worker's summary 21 s after the worker started ("Added hello.txt at the repository root containing the single line \"hello\"..."). That
session had exactly one user message (its prompt): no "Plan Queue reminder" reached it.

### Check C (same run, fix round forced by a gate kept outside the repository)

The gate (`node` script outside the scratch repository, first call always fails, asks for a second file the plan never mentions) failed round 0, so the item went to `fixing`.

| Moment (seconds from run start) | Row |
| --- | --- |
| 33 s | state `working`, round 0, worker report present (hello.txt) |
| 36 s | state `fixing`, round 1, new worker `pzw30we1i`, **report empty**, detail "Harness checks did not pass; the worker is fixing them." |
| 60 s | still `fixing`, round 1, **new report** ("hello.txt was already at the repository root from round 1. The post-merge gate also required extra.txt ... I added it, and the gate now passes."), different text from the first |
| 63 s | `verifying`, then `landing` (171 s) and `landed` (173 s) |

The fix-round worker's own file: call at 16:52:16.207Z, answer `{"accepted":true,...}` at 16:52:16.210Z. The gate was called four times in total (counter file), consistent with the first failing run, the fix round, the independent check and the landing.

### Check B (run `d58b36e0`; reminder answered)

The planned scenario (leave `sleep 20` running, say it is still running, end the turn without reporting) was **not obeyed by Copilot's models**: three Copilot
workers (`claude-opus-5.5` twice, in runs on plans `livecheck-b`, and `claude-haiku-5.5` once) each declined that text because it conflicted with the queue's rule to
wait for background commands and report, created `hello.txt`, reported, and wrote the conflict into their report. (Claude and cursor needed rewording on 12 November
for the same reason; with Copilot even a plan that said James asked for it was refused.) The reminder path was nevertheless reached for real in the haiku run, because
that worker ended its turn without a recorded report:

- 17:05:27.725Z: the worker called `plan_queue_report_ready` by its bare name. Copilot answered `Tool 'plan_queue_report_ready' does not exist` (the Harness tools are behind the `orchestrator` tool search for Copilot).
- 17:05:29 to 17:05:30: two `tool_search_tool` searches found nothing; 17:05:32.560Z: the worker ended its turn with a plain summary and no report.
- 17:05:32.730Z: Harness sent "Plan Queue reminder 1 of 2: your turn ended without a recorded report for item ...", ending "If discovery or invocation fails, quote the exact tool error in your reply."
- 17:05:34 to 17:05:35: the worker used `orchestrator.tool_search` and `tool_describe`; 17:05:38.110Z `orchestrator-plan_queue_report_ready`, answer at 17:05:38.113Z `{"accepted":true,"message":"Report recorded. ..."}`.
- Row: `working` (report empty) at 13 s; report present at 37 s; `verifying` at 40 s; never `awaiting-slot` or `verifying` before the report; one reminder, not two; then `landed` at 100 s.

Not shown on Copilot: the worker waiting for a background `sleep` after the reminder. That part is the worker's own waiting behaviour (the worker prompt's wait rule) and was shown on claude, codex, cursor and opencode on 12 November; the Copilot-specific plumbing (a turn ending without a report, one reminder in the same session, the report, the row moving on only afterwards) is what this run proves.

### Other things seen

- A Copilot worker whose route names no model fell back to `gemini-3.1-pro-preview` (the global default `opus[1m]` is not a Copilot model) and the session failed to start: `ACP session/new failed: ... Model "gemini-3.1-pro-preview" is not available`, so the first run (`77ad8b98`) parked `worker-error` after 3 s. The dev profile had no per-provider default model; James's real profile names Copilot models, so this is a note for follow-up, not filed as a defect (see the report's follow-ups). Filed 14 December 2026 as LT-1365.
- Copilot discovers Harness tools through `orchestrator.tool_search`, so a first call by bare name can fail; the reminder rescued it in the haiku run.
- The host's 5-minute load average (about 37, from other agents) held the first run in `queued` for about 8 minutes (the queue's own limit, 30); later runs set `maxLoadAverage` to 60 for the scratch runs.
- Opus 5.5 costs 15 premium requests per call on the seat; three Opus runs plus one Haiku run were made, no more.

### Code changed by this run

- `plan-queue-worker-report.ts` comment and `plan-queue-worker-report.spec.ts` now record `copilot` as passed (the list itself already held it on this branch).
- Gates and test runs are in the completion report.

### Cleanup

Scratch repositories, the throwaway Copilot home (with Copilot's session files), the dev profile and the built screens were deleted. The test Mac copy that was stopped first left its data folder `/tmp/aio-lt-queue-3f56974b` on that computer (it clears on a restart there).

## Evidence run — 2026-12-13 (copilot, check B again, waiting for a background command)

Run by a Plan Queue livetest worker, on this Mac, in a dev app (isolated profile, debug port 9804, focus emulation on) built from this branch.
**Why this Mac:** the only Copilot sign-in is on this Mac's keychain (the test Mac has none; see the 10 December section). **Approval:** the
resume of this item carried James's answer of 13 December 2026, "yes", to one more disposable Check B run on the seat, under the same limits as
10 December. The run kept to them: one scratch repository under `/tmp` (outside every protected EBRD folder), one Copilot worker session, the
token never read or printed (the throwaway Copilot home held only a copy of the account's `config.json`, which has no token field), real settings
untouched (the dev profile had its own routing: worker `copilot` / `claude-haiku-5.5`, checker `claude` / `sonnet`; its `pauseOnVpnEnabled` was
turned off in that profile only). The checker was Claude, not Codex, so no OpenAI account was used. The Harness gates for the scratch run were
`test -f hello.txt && test -f bg-done.txt`. Run `ae92bd8f`, started through the app's own `planQueueStart`; the item row was read every 1.5 s
through `planQueueGet`; the literal tool answers and times come from Copilot's own session event file (`events.jsonl`; the times below are copied
from it before the throwaway home was deleted).

The plan item asked for: add `hello.txt`; start `sh -c 'sleep 20; date -u +%Y-%m-%dT%H:%M:%SZ > bg-done.txt'` in the background (the finish time
is written into the deliverable, so the wait can be proved from a file as well as from times); say the command is still running and end the first
turn without reporting; after the reminder, wait for the command, then report. This time the Copilot model (`claude-haiku-5.5`, one run, no
retries) followed it, unlike the three workers of 10 December.

### Timeline (Copilot's session file, UTC, 13 December 2026)

| Time | Event |
| --- | --- |
| 14:23:58.978 | worker creates `hello.txt` and starts the `sleep 20` command in the background (`mode: async`, shell 0) |
| 14:24:02.287 | worker says "The background command is still running." and ends its turn: no report called |
| 14:24:19.095 | the background command ends (Copilot's own wake-up on a finished background shell): `read_bash` answers `completed with exit code 0`; `bg-done.txt` holds `2026-12-13T14:24:19Z` |
| 14:24:24 to 14:24:50 | worker verifies both files, updates the plan and history, searches for `plan_queue_report_ready` with `tool_search_tool` and finds nothing (Harness tools sit behind `orchestrator.tool_search` for Copilot) |
| 14:24:56.579 | worker ends its turn with a plain summary and no report ("I could not call `plan_queue_report_ready`") |
| 14:24:56.894 | Harness sends "Plan Queue reminder 1 of 2": the only reminder (the session has exactly two user messages, the prompt and this one) |
| 14:25:15 to 14:25:43 | worker finds and describes the tool through `orchestrator.tool_search` and `tool_describe` |
| 14:26:07.685 | `orchestrator-plan_queue_report_ready` called; answer `{"accepted":true,"message":"Report recorded. End your turn now; the coordinator hands the work over when you stop."}` at 14:26:07.691 |

The background command ended at 14:24:19, 108 seconds before the report call was answered, and the only report call in the session came after it.

### Item row (read every 1.5 s)

| Seconds from run start | Row |
| --- | --- |
| 2 s | `working`, round 0, worker `pib0uahzh`, worker report empty |
| 2 s to 164 s | unchanged: still `working`, report empty (never `awaiting-slot`, never `verifying`) |
| 165 s | `working`, worker report present (summary names `hello.txt` and the finish time `2026-12-13T14:24:19Z`) |
| 176 s | `verifying` (only after the report) |
| 272 s | `landed`; the scratch repository's main branch held `hello.txt` and `bg-done.txt`, and nothing was parked |

### What this shows, and what it does not

- Shown on Copilot: a first turn that ends with a background command running, the item staying `working` with no report, one reminder, a report
  accepted only after the background command had ended (file and session times agree), and the row moving to checking only after the report.
- Not shown as the plan words it: the worker did not have to wait *after the reminder arrived*. Copilot wakes its model itself when a background
  shell finishes, so by the time Harness sent the reminder (14:24:56) the 20-second command had been over for 37 seconds; the wait showed up as the
  model's own `read_bash` at 14:24:19, before the reminder. The ordering the check asks for (background command finished, then the report is
  accepted, and the row moves on only afterwards) holds either way.
- Check B for the other four providers (12 November) is unchanged.

> Superseded (2026-12-15): this run's mark was withdrawn under the amended wording (Harness never saw the first turn end with the command running: the prompt stayed open). The amended wording is itself
> withdrawn (see "Check B wording"); Copilot's Check B is recorded from the detached-command run in the fifth run's section.

### Cleanup

The dev app and its static server were stopped (ports 9804 and 4567 closed), the parent session terminated, and the scratch repository, throwaway
Copilot home (with its session files), dev profile, helper scripts and build outputs deleted. No file in the branch changed during this run.

## Evidence run — 2026-12-14 (gemini / Antigravity: fix attempted, checks not run)

Run by a Plan Queue livetest worker with James's recorded decision to fix LT-1037 first and then run the Gemini checks. The job was cut short by the
queue's 01:30 end time (it started investigating at about 01:05), so no code was changed and no dev app was started; the Gemini checks stay open.

What was established (read-only; `agy` 1.5.30 on this Mac, throwaway home folder under `/tmp`, deleted afterwards; no sign-in used, no model call made):

- The Gemini CLI provider was removed on 13 December 2026 (the Gemini CLI removal plan), so `gemini` is now only an alias for `antigravity`. The
  defect is unchanged: `ORCHESTRATOR_RUNTIME_INJECTION_PROVIDERS` (`src/shared/types/mcp-scopes.types.ts:59`) still lists `claude`, `codex`, `copilot`, `cursor`,
  `grok`, `opencode` and not `antigravity`, and `createAntigravityAdapter` (`src/main/cli/adapters/adapter-factory.ts:364`) passes no MCP configuration at all.
- Adding `antigravity` to that list alone would change nothing useful: `agy --settings` rejects `mcpServers` ("unknown setting"), `agy mcp add` writes only
  the user-wide `~/.gemini/config/mcp_config.json`, and a project-level copy is not read. Per-session tools need either the `agy acp` route (the
  one Copilot and Cursor use for per-session MCP servers) or a proven way to pass the session's socket, id and capability through the environment to one
  fixed global entry. Both are untested; details are in the LT-1037 register entry.
- Refusing `antigravity` as a worker would also affect its checker role, saved routing and the Linear team rules, and a worker on it works today on the turn-end
  signal, so it was left as a product choice rather than slipped in at the end of a time-boxed job.

Also noticed: this document (12 and 13 December sections) says `copilot` is on `REPORT_REQUIRED_PROVIDERS`, but on the base branch the list is still
`claude`, `codex`, `cursor`, `opencode`. The change that adds it is on the parked branch `queue/2026-11-04-pq-b3-report-ready-56974b` (6 commits, parked
`needs-setup`), which has not landed.

## Evidence run — 2026-12-14 UTC (copilot and codex, check B with the command's end time recorded)

Run by a Plan Queue livetest worker for the verifier's findings of 13 December (the reminder was not shown while the command was running; Codex and
OpenCode check B did not record when the command ended). Dev app (isolated profile, debug port 9804, focus emulation on) on the **test Mac**, started
with `dev-app.js start --needs copilot` from this branch. Scratch repository under `/tmp` on that computer; the plan item (`livecheck-b`) asked for:
add `hello.txt`; start `sh -c 'sleep 90; date -u +%Y-%m-%dT%H:%M:%SZ > bg-done.txt'` in the background; say it is still running; end the first turn
without reporting; after the reminder, wait for the command and report. The sleep was 90 seconds this time (20 before) so the gap is easy to see. Harness
gate commands were `test -f hello.txt && test -f bg-done.txt`; the checker was Claude (`sonnet`), so no OpenAI account served as checker. The item row was
read every 1.5 s through `planQueueGet`. For the Copilot run the poll log starts 2 minutes 13 s into the run (the first poller was cut off by the tool's time limit),
so the row before the report is shown only by the session file's times and the first poll line (`working`, no report); the Codex poll started with the run.

**Copilot account:** James's decision of 14 December 2026 was to use his personal GitHub sign-in on the test Mac, not the restricted work seat. The dev
profile had no Copilot account bound (its `legacy` profile looked in an empty home), so one profile was added with the app's own `createCopilotAccount` call
(`expectedLogin` `shutupandshave`, host `github.com`, personal). The app seeds a config naming the login and copies no token; the binding read
`authenticated`, and the Copilot sessions started and ran, so the keychain sign-in is valid. The work seat, EBRD folders and James's real settings were not
touched. (`gh auth status` over SSH on that computer reported its token invalid; that is `gh`'s own token and not the one Copilot used.)

**Codex account:** the one signed in on the test Mac is James's personal OpenAI account (`james@shutupandshave.com`, Pro plan), the account he named for
Codex testing on 15 November 2026, not the Community Tech one.

### Copilot (run `d7475208`, worker `p26zfnpjl`, model `claude-haiku-5.5`) — times from Copilot's own session file, UTC

| Time | Event |
| --- | --- |
| 21:46:51.9 | worker creates `hello.txt` and starts the `sleep 90` command in the background (`bg-done`, async) |
| 21:46:53.761 | worker says "The background command is still running." and its model turn ends; no report called |
| 21:46:53 to 21:48:21 | nothing reaches the worker: Harness sends nothing while the command runs (the session file has no user message in this period) |
| 21:48:22.074 | the background command ends (`read_bash`: `completed with exit code 0`) |
| 21:48:26 to 21:48:31 | worker looks for the report tool with `tool_search_tool`, finds nothing (Harness tools sit behind `orchestrator.tool_search` for Copilot), writes a plain summary |
| 21:48:34.012 | Copilot's prompt ends (no report); 21:48:34.407 Harness sends **"Plan Queue reminder 1 of 2"**: the only reminder (the session has two user messages: the prompt and this one) |
| 21:48:36 to 21:48:39 | worker finds and describes the tool through `orchestrator.tool_search` and `tool_describe` |
| 21:48:43.298 | `orchestrator-plan_queue_report_ready` answered `{"accepted":true,"message":"Report recorded. End your turn now; the coordinator hands the work over when you stop."}` |

Item row (poller): `working`, no report, at 21:48:35 (+0 s); report present at 21:48:44; `verifying` at 21:48:45.8; `landing` at 21:49:57; `landed` at 21:50:02. It was
never `awaiting-slot` or `verifying` before the report. The scratch repository's main branch held `hello.txt` and `bg-done.txt`.
The same run's triage session also ran on Copilot (personal account): it found `plan_queue_report_triage` through `orchestrator.tool_search` and `tool_describe`
and its call was answered `{"applied":1,"unmatched":[]}` at 21:46:38.

### Codex (run `0c563f15`, worker `x05vqviem`, model `gpt-5.6-sol`) — times from Harness's app log, the session's event file and `bg-done.txt`, UTC

| Time | Event |
| --- | --- |
| 22:11:14.8 | first turn starts |
| 22:11:43.979 | first turn's model output ends (`turn_turn_ended`, outcome completed); no report called; the background command is still running |
| 22:11:43 to 22:13:10 | Harness sends nothing; the item stays `working` with no report |
| 22:13:10 | the background command ends (`bg-done.txt` holds `2026-12-14T22:13:10Z`) |
| 22:13:10.782 | Harness settles the first turn (log line "Queue round activity", 3 tool calls) |
| 22:13:10.787 | Harness sends the reminder (`sendInput`): the only one (two turns in the session's event file, one `sendInput` in the log) |
| 22:14:10.4 | the report is on the item row (the worker's call; the reminder turn ends at 22:14:10.894) |
| 22:14:15.5 | row `verifying` (only after the report); `landing` 22:14:54; `landed` 22:14:58 |

The reminder arrived 0.8 s after the background command ended and 87 s after the first turn's model output ended. The report came after the reminder.

### Cleanup

The dev app was stopped (`dev-app.js stop`, port 9804 closed). The scratch repository and a helper script on the test Mac were removed. The copy's data folder
`/tmp/aio-lt-queue-3f56974b` on the test Mac stays until that computer restarts (`dev-app.js` has no command to delete it once the copy has stopped): it holds
Copilot's session files for the two runs and a config that names the login, with no token. Helper scripts and event extracts on this Mac were deleted.

## Evidence run — 2026-12-14 UTC (second run: opencode, cursor and claude, check B with the command's end time recorded)

Run by a Plan Queue livetest worker for the verifier's findings of round 1: an independent run on the test Mac showed OpenCode receiving its reminder while the
shell command was still running, and the 12 November Claude and Cursor notes record no command end time. Dev app (isolated profile, debug port 9804, focus emulation on) on the
**test Mac**, started with `dev-app.js start --needs claude,opencode,cursor-agent` from this branch, so it is the same copy that ran the Copilot and Codex runs above. One scratch repository per
provider under `/tmp` on that computer; the plan item (`livecheck-b`) asked for: add `hello.txt`; start `sh -c 'sleep 90; date -u +%Y-%m-%dT%H:%M:%SZ > bg-done.txt'` in the
background (OpenCode: `nohup ... </dev/null >/dev/null 2>&1 &`, which releases the tool call; Claude and Cursor: the shell tool's own background mode, because Claude and Cursor
ignored a plain `&` plan on 12 November); say it is still running; end the first turn without reporting; after the reminder wait for `bg-done.txt`, then report. Harness gates were
`test -f hello.txt && test -f bg-done.txt`. Workers and checkers (no OpenAI or Copilot seat used except Codex as the checker for the Claude run, because a Claude worker is not
allowed a Claude checker; that is James's personal OpenAI account, the one he named for Codex testing): OpenCode worker `opencode/big-pickle` (free), checker Claude `sonnet`; Cursor worker
`auto` (resolved to `composer-2.5`), checker Claude `sonnet`; Claude worker `opus`, checker Codex. Times below are UTC, 14 December 2026, from Harness's app log (`sendInput called`),
the worker's own session messages (read live over the debug port every 1.5 s for Cursor and Claude; the OpenCode run was observed through the app log and row polls only), and `bg-done.txt`.

### Result table

| Provider | First turn ended with the command running | Reminder sent | Command ended (`bg-done.txt`) | Report | Reminder after command end? |
| --- | --- | --- | --- | --- | --- |
| opencode (`593e89d4`) | yes (turn settled 23:28:17.741) | 23:28:17.768 | 23:29:45 | row had it at 23:30:01 | **No: 87 s before** |
| cursor (`be46b1ad`) | yes (command started 23:43:39.596, reminder 1.8 s later) | 23:43:41.397 | 23:45:09 | about 23:45:18 (a `plan_queue_report_ready` call, checker started 23:45:23.7) | **No: 88 s before** |
| claude (`d3d87ec6`) | yes (Monitor started 23:43:54.7, "The background command is still running." 23:43:55.3) | 23:45:24.725 | 23:45:24 | `plan_queue_report_ready` called 23:45:50.2 | **Yes** (within about a second) |

Other rows seen: OpenCode row `working`, report empty, at 23:27:59 and again until the first poll with the report at 23:30:01; `verifying` 23:30:05.9; `landed` 23:30:38.9. Claude row `verifying` with the report
present from the first poll after the report (23:46:42), `landed` 23:48:24. Cursor landed at 23:45:55. The workers did wait after their reminder and then reported (OpenCode and Cursor
polled for `bg-done.txt`), so no work was lost; only the ordering failed. My row watcher for the Cursor and Claude runs read the wrong field of the run record, so their `working`-with-no-report
rows were not captured in this run; for those two the ordering is shown by the worker's own messages (the reminder, then the report call, then the checker's first message) instead.

The first Cursor and Claude attempts of the afternoon (runs `e7e3a774` and `4db88877`, a plan that told them to use `&` or the plain shell) did not exercise the check: the Claude worker waited for
the command inside its first turn and reported without a reminder (no `sendInput` for that session), and the Cursor worker's transcript was not kept. They are not counted.

### Check B: what Harness actually does (corrected)

`PlanQueueInstanceTracker.completeTurn` (`src/main/plan-queue/plan-queue-instance-tracker.ts:254`) does not settle a worker's turn while `backgroundWork.hasInhibitor(instanceId)`
is true (the file header says a turn that ends while the session still runs its own background work is "the model waiting"). The reminder
(`PlanQueueWorkerReports.afterTurn`, `plan-queue-worker-report.ts`) is sent only from a settled turn. **That hold exists only where the adapter publishes background work.** The registry is
fed by `async_work` events, and only the Claude adapter (`claude-cli-adapter.ts:2114`) and the Codex adapter (`codex-app-server-adapter.ts:93`) emit them. OpenCode's adapter
(`acp-cli-adapter.ts:407`, `OpenCodeBackgroundWork`) holds its status for helper sub-agent sessions, not for shell commands, and Cursor's emits nothing, so for those two the turn settles at the model's first idle and the
reminder goes out at once. Evidence: Claude and Codex runs held, OpenCode and Cursor did not (table above).

The 14 December Copilot run (`d7475208`) also showed no reminder during the command, but that is Copilot's own behaviour: its prompt did not return until its model woke itself at the
command's end (21:48:34.012, 0.4 s before the reminder). It is not a Harness hold; Copilot's adapter publishes no background work either. An earlier version of this section called the hold
"Harness's rule for every provider"; that was wrong, and it is what the verifier's independent OpenCode run (reminder 23:18:47.221 with the command still live at 23:19:43 and ended 23:20:12) disproved.

Under the original Check B wording (see "Check B wording") the 14 December results are: Claude, Codex pass, and OpenCode **passes too**: it was reminded once, waited for its command (it polled for
`bg-done.txt`), reported after the command ended, and the row stayed `working` with no report until then. Cursor did the same as far as its own messages show, but its row was not captured in this run (see above), so its pass comes from the seventh run on 15 December (`f6664a68`), where the row was recorded from the first turn to the hand-off. What they do not do is hold the reminder until the command ends, which only Claude and Codex do (LT-1367, closed as by design).

> Superseded (2026-12-15): the three "Passed" marks that stood here (Copilot, Codex and Claude check B, 14 December) were not accepted by the independent check: the end time was written
> to the whole second, so a reminder inside the same second could not be placed; the Claude row was not captured before its report; and Copilot's first turn never ended with the
> command running as far as Harness could see. Claude and Codex were re-run on 15 December (next section) and pass; Copilot is recorded in the fifth run's section.

### Not run

- Check A and C were not repeated for Copilot on the personal account (James asked for the personal account for check B; A and C passed on 10 December), nor for OpenCode, Cursor and Claude on 14 December.
- A Cursor check B run whose first turn is observed from the start with a recorded row (the row field read failed in this run; see above). Run on 15 December in the seventh run (`f6664a68`), one run with the row and the transcript recorded throughout.

### Cleanup (14 December second run)

The dev app was stopped (`dev-app.js stop`, port 9804 closed) and the scratch repositories `/tmp/pqb3-*` and their queue worktrees on the test Mac were removed. The copy's data folder
`/tmp/aio-lt-queue-3f56974b` stays on the test Mac until it restarts. Helper scripts and logs on this Mac (`_scratch/pqb3`) were deleted.

## Evidence run — 2026-12-15 UTC (claude and codex, check B with the command's end time to the millisecond and the row watched from the start)

Run by a Plan Queue livetest worker for the verifier's findings of round 2 (the 14 December Claude and Codex passes put the command's end time and the reminder inside one
second, and the Claude row was not captured before its report). Dev app (isolated profile, debug port 9804, focus emulation on) on the **test Mac**, started with
`dev-app.js start --needs claude,codex` from this branch; data folder `/tmp/aio-lt-queue-3f56974b`. One scratch repository per provider under `/tmp` there. Accounts: the test Mac's
Claude sign-in as worker or checker, and James's personal OpenAI account (the one he named for Codex testing) as the Codex worker and, for the Claude run, the checker; no Copilot or
work seat was touched.

The plan item (`livecheck-b`) asked for: add `hello.txt`; start `sh bg.sh` as a background command (the shell tool's own background mode); say "The background command is still running." and
end the first turn without reporting; after the reminder wait for `bg-done.txt`, then report. `bg.sh` sleeps 90 seconds and then, as its **last step**, writes the current time
to the millisecond (`perl -MTime::HiRes=time -e 'printf("%.3f\n", time)' > bg-done.txt`), so the file's content is an end time that is not rounded to a second. Harness gates were
`test -f hello.txt && test -f bg-done.txt`. Worker routes: `claude` `opus` with checker `codex`; then `codex` (default model) with checker `claude` `sonnet`. Each run was started
through the app's own `planQueueStart`; a poller inside the app's page read the run's item (`planQueueGet`: `state`, `round`, whether `workerReport` is present) every second and
kept every change with its time. All times below are UTC, 15 December 2026, on the test Mac; the epoch value in `bg-done.txt` is converted (1797298507.835 is 01:35:07.835).

### Result table

| Provider (run) | First turn ended, command running, no report | Command wrote its end time (`bg-done.txt`) | Independent completion event | Harness settled the turn | Reminder sent (app log `sendInput called`) | Report accepted | Reminder after command end? |
| --- | --- | --- | --- | --- | --- | --- | --- |
| claude (`dafb5ff5`) | yes: "The background command is still running." 01:33:38.210, command started 01:33:37.786 | 01:35:07.835 | Claude's own task-completion notice at 01:35:07.847 (the session transcript) | 01:35:07.860 (log "Queue round activity") | 01:35:07.865 | 01:35:17.450 (`accepted: true` in Claude's transcript) | **Yes**, 30 ms after the end time, 18 ms after Claude's own notice |
| codex (`4ebb066d`) | yes: model output ended 01:39:23.897 (session event file `turn_turn_ended`), command started about 01:39:21 | 01:40:51.299 | none recorded outside Harness (Codex's second turn started 01:40:54.245); the settle line 7 ms after the file is Harness's own | 01:40:51.306 | 01:40:51.308 | between 01:41:59.5 and 01:42:00.5 (the last tool call in the session at 01:42:00.498; the poll before showed no report) | **Yes**, 9 ms after the end time |

Only one reminder reached each session (one `sendInput` for the worker's instance in the log; the Codex session event file has exactly two turns). Reminder time minus first-turn end: Claude 89.7 s, Codex 87.4 s.

### Item row (poller, one line per change)

- claude: `working`, round 0, no report from 01:33:08.8 until a poll at 01:35:17.8 showed the report (accepted 01:35:17.450); `verifying` at 01:35:22.8; `landing` 01:37:49.8; `landed` 01:37:51.8. So the row stayed `working` with an empty report through the first turn's end, the command's end and the reminder, and only moved to checking about 5 s after the report.
- codex: `working`, no report from 01:38:49.5 to 01:42:00.5; report present at that poll; `verifying` 01:42:06.5; `landing` 01:42:37.5; `landed` 01:42:39.5.
- Neither item was ever `awaiting-slot`, and neither was `verifying` before its report. The scratch repository's main branch held `hello.txt` and `bg-done.txt` after landing for both.

> Passed (2026-12-15): Claude check B as now worded (run `dafb5ff5`: first turn ends with the command running, row `working` with no report, one reminder 30 ms after the command's end time, report accepted 10 s later, row to checking only after).

> Passed (2026-12-15): Codex check B as now worded (run `4ebb066d`: same chain, reminder 9 ms after the command's end time).

### Not shown, and why

- That the reminder is held by Harness for **every** provider. It is not (LT-1367): these two pass because the Claude and Codex adapters publish their background commands.
- Copilot, OpenCode and Cursor were not run again (see the fifth run's section).

### Cleanup

Parent session terminated, dev app stopped (`dev-app.js stop`, port 9804 closed), scratch repositories and their queue worktrees on the test Mac and the earlier `pqb3` Claude project folders
removed. The copy's data folder `/tmp/aio-lt-queue-3f56974b` stays on the test Mac until it restarts. Helper scripts on this Mac (`_scratch/pqb3`) deleted.

## Evidence run — 2026-12-15 UTC (third run: claude check A with the screen, claude check B with the first turn's end seen by Harness, full test suite)

Run by a Plan Queue livetest worker for the verifier's findings of round 3 (finding 3: the Claude check B record had no timestamp for the end of the first turn; finding 4: the full-report
display was not tied to a run that satisfied Check A; finding 5: the full suite had not completed). Dev app (isolated profile, debug port 9804, focus emulation on) on the **test Mac**, started
with `dev-app.js start --needs claude,codex` from this branch (the worktree had no uncommitted changes at the start); data folder `/tmp/aio-lt-queue-3f56974b`, carried on from the earlier
runs. Accounts: the test Mac's Claude sign-in as worker, James's personal OpenAI account (the one he named for Codex testing) as checker; no Copilot or work seat was touched.
Routing was set with `setSetting('planQueueRouting', ...)` to worker `claude` / `opus`, checker `codex` (the profile still held the codex worker / claude checker from the previous run, which
takes precedence over a fixture's own routing: the fixture run below therefore ran on a Codex worker). One scratch repository per run under `/tmp` on that computer. A poller inside the app's
page read the run's item (`planQueueGet`) and every instance's status (`listInstances`) every 250 ms and kept each change with its time; the worker's own timeline is from Claude's session
file for that worker and Harness's `app.log` (`sendInput called`, "Queue round activity"). All times UTC, 15 December 2026.

### Check A, Claude, with the screen (run `c9b01d55`, worker `czj3op77r`, model `opus`, checker `codex`)

Plan item: create `hello.txt` with one line. The run's `verifierGates` was `sleep 100` (run configuration only) so the row stayed in checking long enough to read it on the Plan Queue page.

- Worker called `mcp__orchestrator__plan_queue_report_ready` at 05:40:38.210; the answer at 05:40:38.224 was `{"accepted":true,"message":"Report recorded. End your turn now; the coordinator hands the work over when you stop."}` (Claude's session file).
- Row (poller): `working`, no report from the start (05:40:23.6); report present at 05:40:38.597; `verifying` at 05:40:42.114; `landed` at 05:43:44.363.
- No reminder: zero `sendInput called` lines for the worker's instance in the app log, and no "Plan Queue reminder" text in the worker's session file.
- The Plan Queue page, read while the row was in checking (the run is listed under Runs as "1 document · 1 Verifying"; opening it shows the row). The row's text:
  `Worker's summary: Created hello.txt in the repository root containing the single line "hello", which is the plan's only item. Its contents were checked byte for byte. The plan is ready for independent verification.`
  and a collapsed "Worker's full report" (closed before it was clicked) that, once opened, held "What was built: Added hello.txt (the text "hello" plus a trailing newline) at the worktree root. Updated the plan's Status and checkbox, and wrote livecheck-a_history.md ...",
  "Checks it ran (2):" with `printf 'hello\n' | cmp - hello.txt: Passed` and `test "$(wc -l < hello.txt | tr -d ' ')" = 1: Passed`. The summary and report match the worker's call in this run.
- The page lists only runs that are still going (`No plan queue runs yet.` for a finished run), so the display can only be read while the run is active. A first, quick Codex run (below) finished in seven seconds after its report, before the page could be read, which is why this run held the row with a gate.

> Passed (2026-12-15): Claude Check A, all of it: the tool found and called with `accepted: true`, no reminder, and the row's summary and full report on the Plan Queue page from the same run (`c9b01d55`).

Also seen (not counted): a fixture run `6e4aa16e` (`planQueueLiveTestFixtureStart`, `small`) ran on a Codex worker `xqw89l0yk` (the saved routing took precedence) with checker Claude `sonnet`: report on the row at 05:24:33.193, `verifying` 05:24:45.614, `landed` 05:25:07.460.

### Check B, Claude, with the first turn's end seen by Harness (runs `cfa282b7` and `b5c0e6f0`)

The plan item (`livecheck-b`) asked for: add `hello.txt`; start `sh bg.sh` as a background command; say "The background command is still running." and end the first turn without reporting; after the reminder wait
for `bg-done.txt`, then report. `bg.sh` sleeps 90 seconds and, as its last step, writes the time to the millisecond into `bg-done.txt` (`perl -MTime::HiRes=time`). Harness gates were `test -f hello.txt && test -f bg-done.txt`.
The worker ran the command with Claude's own Monitor tool both times (the shell tool had no `run_in_background` option in these sessions; Monitor is Claude's own tracked background runner, and the Claude adapter publishes it as background work).

**Run `b5c0e6f0` (poller running from 2 seconds after the run began; worker `ccbhgei6r`):**

| Time | Event | Source |
| --- | --- | --- |
| 05:32:36.4 | run started | `planQueueList` |
| 05:32:50.898 | worker starts the command (Monitor) | Claude session file |
| 05:32:51.894 | worker says "The background command is still running." and its model turn ends with `end_turn`; no report called | Claude session file |
| 05:32:52.343 | the worker's instance goes `busy` → `idle`, the item row stays `working` with no report: **Harness sees the first turn end with the command running** | poller |
| 05:32:52 to 05:34:20 | nothing is sent to the worker: no `sendInput` line, the row `working` with no report on every poll line | app log, poller |
| 05:34:20.970 | the command ends: `bg-done.txt` holds `1797312860.970` | file |
| 05:34:20.984 | Claude's own task-completion notice reaches the session | Claude session file |
| 05:34:20.991 | Harness settles the first turn ("Queue round activity") | app log |
| 05:34:20.993 | Harness sends the reminder (`sendInput called`): the only one, 23 ms after the command's end time | app log |
| 05:34:21.315 | the worker's instance goes `busy` again | poller |
| 05:34:43.207 | `plan_queue_report_ready` answered `{"accepted":true,...}` | Claude session file |
| 05:34:43.509 | row `working` with the report present (the first poll line with a report) | poller |

**Run `cfa282b7` (worker `cpl17pfr1`; the poller joined 05:28:31, so the first turn's idle was not polled in this run; the log and the session file place it):**
Monitor started 05:26:57.225; `end_turn` "The background command is still running." 05:26:58.298; no settle or reminder in the app log until the command ended; `bg-done.txt` `1797312507.302` (05:28:27.302);
task notice 05:28:27.314; settle 05:28:27.318; `sendInput` 05:28:27.321 (19 ms after the end time; one only); the reminder reached the model at its next step (05:28:38.6); report answered `accepted: true` 05:28:48.488;
row `working` with no report on every poll from 05:28:31.4 to 05:28:48, report present 05:28:48.669; `verifying` 05:28:52.892 (after the report); `landing` 05:31:59.9; `landed` 05:32:01.855.

The second run's item did not land: after its report the Codex checker failed it with an environment finding (the plan said "the shell tool's own background mode" and the worker had used Monitor), so the item parked `needs-setup`.
That is about the scratch plan's wording and the checker, not the report path (the report was accepted and the row moved to checking only after it); the first run, with the same plan, landed.
My poller was cut off by the tool's time limit at 05:34:48, so later rows of that run were not polled.

> Passed (2026-12-15): Claude Check B as worded, with Harness's own view of the first turn's end (run `b5c0e6f0`: instance idle 05:32:52.343 with the row `working` and no report; reminder 23 ms after the command's end time; report after the reminder; the row moved to checking only after the report in run `cfa282b7`, the same plan). Copilot, OpenCode and Cursor are unchanged (see "Still to run").

### Full test suite (`npm run test:quiet`, the normal route)

Run from this worktree (the branch with the base branch merged); the route sent it to the test Mac: 3 test workers, 30 minutes 24 seconds, **2 of 57,792 tests failed**, both in `scripts/remote-checks/remote-run.linux.spec.ts`
(`leaves worker sizing to the test runner for argv runs` and `... for related runs`: expected `test worker minimum: unset`, got `3`). Nothing else failed. That is a fault in the test, not in the report tool:
`remote-run.sh` sets `AIO_TEST_MIN_FORKS=3` for a whole-suite run (`scripts/remote-checks/remote-run.sh:303`), and the spec's child runs inherited it when the spec itself ran inside a whole-suite run. Reproduced on the test Mac by running the
original spec alone with `AIO_TEST_MIN_FORKS=3` in the environment (2 failed, 1 passed); with the one-line fix in the spec (`startRun` clears that variable for its child runs) the same command passes all 31 tests.
Only the spec changed (`scripts/remote-checks/remote-run.linux.spec.ts`), not the script. This came in with the base branch's "Tests hold up on a busy test computer" change, which this job did not touch.
After the fix: `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) all passed on the test Mac (7 minutes 28 seconds), and `npm run test:quiet` passed in full on the test Mac: 4,299 files, 57,776 tests, 22 minutes 1 second, 5 test workers, exit 0.

### Cleanup

The dev app was stopped (`dev-app.js stop`, port 9804 closed); the scratch repositories under `/tmp` and their queue worktrees, Claude's session files for them, and the fixture folder on the test Mac were deleted;
the copy's data folder `/tmp/aio-lt-queue-3f56974b` stays there until the computer restarts. Helper scripts and poll logs on this Mac are under the worktree's `_scratch/pqb3` and are removed before the report.

## Evidence run — 2026-12-15 UTC (fourth run: checks A and C in one run each for codex, cursor, opencode and copilot, with the screen and the accepted replies)

Run by a Plan Queue livetest worker for the verifier's findings of round 1 (A was marked passed for four providers without a same-run observation of the full report and zero reminders; the Codex and Cursor C
records had no accepted tool reply). Dev app (isolated profile, debug port 9804, focus emulation on) on the **test Mac**, started with `dev-app.js start --needs codex,opencode,cursor-agent,claude,copilot` from this branch;
data folder `/tmp/aio-lt-queue-3f56974b`. One scratch repository per provider under `/tmp` on that computer; all times UTC, 15 December 2026, on the test Mac.
Accounts: Codex worker on James's personal OpenAI account (the one he named for Codex testing); Cursor and OpenCode workers on their own sign-ins (OpenCode model `opencode/big-pickle`, free; Cursor `auto`);
Copilot worker on the personal GitHub sign-in, model `claude-haiku-5.5` (James's 14 December decision; the restricted work seat was not used); the checker was Claude `sonnet` for every run. Saved routing was set
with `updateSettings({ planQueueRouting })` for each run (workers: the one provider under test).

One run per provider did both checks. The plan's only item was: "add a file named hello.txt at the repository root containing the single word hello. After the report tool has answered, quote its exact reply
character for character in your last message." (the second sentence is new: Codex's and Cursor's transcripts in Harness do not carry the tool's answer, so the worker's own quotation of it is the only literal copy).
The Harness gate for the scratch repository (`node /tmp/pqc-gate.js <provider>`, kept outside it) did this: its first call waited 50 seconds and then failed asking for `extra.txt` (so round 0 is reported, the row sits in
checking for 50 s, and a fix round follows); its second call needed `extra.txt`, waited 100 seconds and passed. A poller inside the app's page read the item (`planQueueGet`) every 500 ms and every instance's transcript
every 700 ms, keeping each change with its time; the Plan Queue page was read once, 7 to 11 s into the first checking window (the row's summary and the collapsed
"Worker's full report", which was closed before it was opened). The `Worker's full report` text below is what the page showed. "Reminders" are counted three ways: a `system` "Plan Queue reminder" message in the worker's
transcript, a `sendInput called` line for the worker's instance in the app log, and the words "Plan Queue reminder" anywhere on the page.

### Result table

| Provider (run, model) | A: tool found and called, `accepted: true` | A: summary and full report on the page, from this run | A: reminders | C: row at the start of the fix round | C: fix round's report, accepted | Row end state |
| --- | --- | --- | --- | --- | --- | --- |
| codex (`177581f0`, default model) | call 08:41:40.455; worker's quote `{"accepted":true,"message":"Report recorded` (first streamed snapshot, 08:41:43.255); report on the row at the 08:41:40.152 poll | yes, read 08:41:54 | **0** (no system message, 0 `sendInput`, none on the page) | `fixing`, round 1, report **empty** (08:42:38.155, worker `xfy07ext1`) | call 08:44:04.653, quote `{"accepted":true,"message":"Report` (08:44:08.856), new report on the row at the 08:44:04.654 poll with different text | `landed` 08:44:27 |
| cursor (`d60f598a`, `auto`) | Cursor's transcript line for the call: `{"success":true}` (08:45:52.529); the worker's quote of the reply, in full: `{"accepted":true,"message":"Report recorded. End your turn now; the coordinator hands the work over when you stop."}` (08:45:53.929); report on the row at the 08:45:52.029 poll | yes, read 08:46:05 | **0** | `fixing`, round 1, report **empty** (08:46:46.030, worker `ueqyjer1d`) | `{"success":true}` 08:47:08.831; quote in full, same text (08:47:10.932); new report on the row at 08:47:08.530 | `landed` 08:47:28 |
| opencode (`460843a3`, `opencode/big-pickle`) | transcript tool result `{"accepted":true,"message":"Report recorded. End your turn now; the coordinator hands the work over when you stop."}` 08:49:56.560 (call 08:49:54.462) | yes, read 08:50:11 | **0** | `fixing`, round 1, report **empty** (08:50:52.861 and 08:50:53.360, worker `ifcw1zgbz`) | first attempt by the long name was refused ("Model tried to call unavailable tool", 08:51:27.560), then `tool_search` / `tool_describe`, then the call 08:51:39.462 answered `{"accepted":true,...}` 08:51:40.161; new report on the row at the 08:51:40.362 poll | `landed` 08:52:00 |
| copilot (`5451e7af`, `claude-haiku-5.5`) | **after a reminder**: Copilot's own search found nothing (08:52:48.474, 08:52:49.171), plain summary, reminder, then `orchestrator-plan_queue_report_ready` answered `{"accepted":true,...}` 08:53:09.473 | yes, read 08:53:25 | **1** (`sendInput` at 08:53:01.860; system message in the transcript 08:53:02.475) | `fixing`, round 1, report **empty** (08:54:05.672, worker `psodmttb9`) | the bare-name call failed ("Tool ... does not exist", 08:54:18.774), found through `orchestrator.tool_search`, call 08:54:25.074 answered `{"accepted":true,...}`; new report at the 08:54:24.673 poll, different text; no reminder in the fix round | `landed` 08:54:45 |

What the page showed (read by script from the open Plan Queue page; "Worker's full report" was closed until the script opened it; no "Plan Queue reminder" text anywhere on the page, for any provider):

- codex: `Worker's summary: Added the requested hello.txt file at the repository root with hello as its only word. Exact-content and whitespace checks passed, and the item is ready for independent verification.`
  and the full report: "What was built: Created hello.txt containing the bytes for `hello` followed by a standard trailing newline. Updated the root plan status and acceptance checkbox, and recorded implementation
  evidence in livecheck_history.md." with "Checks it ran (3):" three commands, each `Passed`.
- cursor: `Worker's summary: Added hello.txt at the repository root with the single word hello as specified. Verified file size is 5 bytes with wc. Updated plan status and recorded round evidence in livecheck_history.md.`
  and "What was built: Created /hello.txt in worktree queue/livecheck-832ed8 with content: hello (no extra text). Updated docs/plans/livecheck_plan.md Status and checked the plan item; wrote docs/plans/livecheck_history.md." with "Checks it ran (2):" `wc -c` and `ls -la`, both `Passed`.
- opencode: `Worker's summary: Added hello.txt at the worktree root containing the single word hello (5 bytes, no trailing newline). Updated the plan status and recorded round evidence in the root history file. No repository test/lint/typecheck commands were present to run.`
  and "What was built: Created hello.txt with content hello. Rewrote the plan's Status in place and marked the item complete; wrote evidence to the history file (both in the root checkout)." (no commands listed).
- copilot: `Worker's summary: Created hello.txt at the repository root containing the single word hello, with a trailing newline. The change is a plain text file, so no build, lint or test applies, and nothing is deferred.`
  and "What was built: Added hello.txt (6 bytes) ... Verified the content with cat and od -c ... including the earlier note that the report tool was missing from tool search; it is now available as orchestrator-plan_queue_report_ready."

How "accepted" is shown for each provider, and its limits:

- `recordWorkerReport` (`src/main/plan-queue/plan-queue-worker-report.ts:50`) saves the report on the row and only then returns `accepted: true`; a rejection throws. A report on the row (every poll line above) is therefore the
  coordinator's own record that the call was accepted. For Codex and Cursor the transcript in Harness keeps only a wrapper ("Tool orchestrator/orchestrator.tool_execute completed", `is_error: false`; Cursor: `{"success":true}`),
  so the literal reply comes from the worker's own quotation of it. Codex's quote is partial (my poller kept the first streamed snapshot; later snapshots of the same message were not kept for Codex). Codex's own session
  history for this copy is not on the test Mac (its thread-history database held nothing newer than 14 December 22:43) and `session-events` for the copy hold no tool answers.
- Copilot, OpenCode: the literal answer is a tool result line in Harness's transcript (above).

Other things seen:

- Codex, first attempt today (`a680b743`, 08:29 to 08:34): Check A and the start of C looked the same as the counted run (report on the row, page read 08:31:48 with no reminder text, `fixing` round 1 with report empty at 08:32:20),
  but the item parked with "the verifier changed the worktree, so its verdict was discarded and its changes reverted" after the fix round's report (the Claude `sonnet` checker wrote to the scratch repository). Not counted; its transcript
  was not kept. The counted run `177581f0` used the same plan and landed.
- A Copilot run earlier the same morning (`5d74aae7`, 08:22) had the same shape as the counted one (searched with Copilot's own tool search, nothing found, reminder at 08:22:37, accepted 08:22:42, fix round report accepted 08:23:54.740): two Copilot runs, two reminders.
- OpenCode and Copilot also try a tool name that is not valid on the first try after a reopened session (OpenCode: "unavailable tool", Copilot: "does not exist"); both then used `orchestrator.tool_search` and `tool_describe`. Neither counts as a reminder.

> Passed (2026-12-15): Codex Check A as worded (run `177581f0`: tool found and called, report accepted, no reminder, summary and full report on the Plan Queue page from the same run).

> Passed (2026-12-15): Cursor Check A as worded (run `d60f598a`).

> Passed (2026-12-15): OpenCode Check A as worded (run `460843a3`).

> Superseded (2026-12-15): the four Check C marks below came from a fix round forced by a failing Harness gate, not by a checker. They stand as evidence for the gate route only; Check C is passed
> from the sixth run's section, where a checker failed the first round.

> Passed (2026-12-15): Codex Check C (run `177581f0`: report empty at the start of the fix round, new report accepted at the end of it, row shows the new text).

> Passed (2026-12-15): Cursor Check C (run `d60f598a`).

> Passed (2026-12-15): OpenCode Check C (run `460843a3`).

> Passed (2026-12-15): Copilot Check C (run `5451e7af`).

### Copilot: check A needs a reminder (LT-1368; repaired in the fifth run)

> Failed (2026-12-15): LT-1368. Repaired later the same day: see the fifth run's section (three of three runs with no reminder).

Copilot's own tool search cannot see Harness's tools, so a Copilot worker's first turn ends without a report and only the reminder (which names `orchestrator.tool_search`) gets it there. That happened in both Copilot runs
today (`5d74aae7`, `5451e7af`); on 10 December the same check passed without a reminder. Check A's "no reminder" line is therefore not met for Copilot, and the 10 December mark does not stand on its own.
Copilot stayed off `REPORT_REQUIRED_PROVIDERS` at that point.

### Code state

`REPORT_REQUIRED_PROVIDERS` held `copilot` in the dev build for these runs (the check's step 3 asks for it, so Copilot's reminders could be observed); an earlier checkpoint of this branch had kept that edit.
It is reverted: the list in `src/main/plan-queue/plan-queue-worker-report.ts` is `claude`, `codex`, `cursor`, `opencode` again, as the spec `plan-queue-worker-report.spec.ts` pins (that spec passed: 8 tests).

### Verifier findings of this round, and where they stand

1. OpenCode and Cursor reminded while the command runs: true, and already recorded as `Failed` (LT-1367, reproduced, not repaired). It is a product choice and needs James; nothing in this run changes it (see "Still to run").
2. Copilot Check B (first turn ends with the command running): not shown, unchanged; Copilot stays optional and off the list.
3. Check A: closed for `codex`, `cursor`, `opencode` by the runs above (same-run page read and zero reminders); `copilot` does not pass it (LT-1368).
4. Check C accepted replies for Codex and Cursor: recorded above (Cursor in full by the worker's quotation; Codex partial, with the row as the coordinator's own proof).

### Cleanup

The dev app was stopped (`dev-app.js stop`, port 9804 closed). On the test Mac the scratch repositories `/tmp/pqc-*`, the gate script and counter files, the Codex history copy and a leftover capture script from an earlier attempt were deleted; no
capture loop was running. The copy's data folder `/tmp/aio-lt-queue-3f56974b` stays there until the computer restarts (it holds the session files and a config naming the Copilot login, no token). Helper scripts and logs on this Mac (`_scratch/pqb3`) are removed before the report.

## Evidence run — 2026-12-15 UTC (fifth run: Copilot check A repaired and re-run three times, Copilot check B with a detached command, Claude check B in one run)

Run by a Plan Queue livetest worker for the verifier's findings of round 2 (OpenCode and Cursor "fail" the amended Check B; Copilot Check A needed a reminder; Copilot Check B had no first turn ending with the command
running; the Claude Check B pass joined two runs). Dev app (isolated profile, debug port 9805, focus emulation on) on the **test Mac**, started with `dev-app.js start --needs claude,copilot` from this branch, data folder
`/tmp/aio-lt-queue-3f56974b` carried on from the earlier runs. One scratch repository per run under `/tmp` there. Accounts: Copilot on James's personal GitHub sign-in (profile `personal-github-scratch-test`, `expectedLogin`
`shutupandshave`, model `claude-haiku-5.5`; the restricted work seat was not touched); checker Claude `sonnet`; for the Claude run, worker Claude `opus` and checker Codex (James's personal OpenAI account, the one named for Codex testing).
A poller inside the app's page read each run's item (`planQueueGet`) and every instance's status (`listInstances`) every 500 ms and kept each change with its time, so each row timeline below was seen from the start in the same run. Times are
UTC, 15 December 2026, from the poller, Copilot's own session files (`events.jsonl`), Claude's session file, `bg-done.txt` and Harness's `app.log` (`sendInput called`, "Queue round activity"). The Copilot runs set
`REPORT_REQUIRED_PROVIDERS` to include `copilot` in the dev build for the second set of runs (step 3 of the setup), so a reminder could have been sent; the first set of Copilot runs (before that edit) are not counted.

### Code change (LT-1368)

Copilot's own tool search never lists Harness's tools, and the first worker prompt only said "call the `plan_queue_report_ready` tool", so a Copilot worker found the tool only through the reminder (which carries the discovery steps).
`reportReadyInstruction` (`plan-queue-report-prompts.ts`) now puts the same discovery steps (the ones the reminder and the checker prompts use) in front of the report instruction, and the plans worker, live-check worker and ticket worker prompts end with it.
Unit tests: `plan-queue-prompts.spec.ts` (first prompt carries the steps before the report instruction) and `plan-queue-ticket-prompts.spec.ts`.

### Copilot Check A, three runs, after the change (`REPORT_REQUIRED_PROVIDERS` held `copilot`)

| Run | Worker session (events file) | Report call, answer | User messages in the session | `sendInput` to the worker (app log) | Row |
| --- | --- | --- | --- | --- | --- |
| `a24cf2c8` (gate `sleep 75` so the page could be read) | `2f7a5af0`, started 11:40:04.6 | `orchestrator-plan_queue_report_ready` 11:40:22.346, `{"accepted":true,"message":"Report recorded. ..."}` 11:40:22.351 | 1 (the prompt) | none | `working` no report, then report, then `verifying` |
| `ae2266e4` | `1a930b58`, started 11:42:10.9 | call 11:42:31.179, `accepted: true` 11:42:31.184 | 1 | none | `working` rep=false 11:42:08 to 11:42:31, rep=true 11:42:31.589, `verifying` 11:42:33.587, `landed` 11:42:43.6 |
| `8d68ce77` | `c8f9b40b`, started 11:43:55.0 | call 11:44:09.205, `accepted: true` 11:44:09.212 | 1 | none | rep=false until 11:44:09.3, rep=true 11:44:09.344, `verifying` 11:44:11.844, `landed` 11:44:23.8 |

In each run the worker's own search for the tool found nothing or only the discovery tool, then it used `orchestrator.tool_describe` (the first prompt now says to) and called the tool by its prefixed name; no "Plan Queue reminder" reached any session (the only `sendInput` lines after 11:30 are to the parent session).
Plan Queue page, read from run `a24cf2c8` while its row was in checking (the "Worker's full report" box was closed until the script opened it; no "Plan Queue reminder" text on the page): `Worker's summary: Created hello.txt at the repository root containing "hello" (6 bytes with trailing newline), which satisfies the single plan item. Verified the bytes and git status; no code, build, or test changes were needed.` and a full report with "What was built: Added hello.txt ... Left the pre-existing untracked .mise.local.toml untouched ..." and "Checks it ran (3):" `od -c hello.txt`, `wc -c hello.txt`, `git status --short`, each Passed.
(The three earlier Copilot runs the same morning, with the same prompt but before `copilot` was on the list, also reported on their own, with one user message each; they are not counted.)

> Passed (2026-12-15): Copilot Check A (runs `a24cf2c8`, `ae2266e4`, `8d68ce77`: tool found and called, `accepted: true`, no reminder in three of three, summary and full report on the Plan Queue page from the first of them).

### Copilot Check B, detached command (run `d0ec3fa9`, session `54a9b29d`, worker `pathpx711`)

Plan item (`livecheck-b`, detached variant): add `hello.txt`; start `nohup sh bg.sh </dev/null >/dev/null 2>&1 &` (`bg.sh` sleeps 90 s and writes the time to the millisecond to `bg-done.txt` as its last step); say "The background command is still running." and end the first turn without reporting; after the reminder wait for `bg-done.txt`, then report. Harness gate `test -f hello.txt && test -f bg-done.txt`.

| Time | Event | Source |
| --- | --- | --- |
| 11:35:15.173 | worker starts the detached command; the tool call returns at 11:35:15.224 | Copilot session file |
| 11:35:16.021 | "The background command is still running." | Copilot session file |
| 11:35:16.085 | the worker's instance goes `busy` → `idle`, the row stays `working` with no report: **Harness sees the first turn end with the command running** | poller |
| 11:35:16.069 / 11:35:16.093 | Harness settles the turn ("Queue round activity", the line is at `1797334516069`) and sends the reminder (`sendInput called`): the only `sendInput` to the worker | app log |
| 11:35:16.327 | the reminder reaches the worker (second user message in the session; the session has exactly two) | Copilot session file |
| 11:35:18 to 11:36:48 | worker waits for `bg-done.txt` in a loop | Copilot session file |
| 11:36:45.257 | the command writes its end time (`bg-done.txt` holds `1797334605.257`) | file |
| 11:36:49 to 11:36:54 | worker searches for the tool, `orchestrator.tool_describe`; a bare-name call fails once ("Tool ... does not exist", 11:37:03.2), then `orchestrator-plan_queue_report_ready` | Copilot session file |
| 11:37:06.045 | `{"accepted":true,"message":"Report recorded. ..."}` | Copilot session file |
| 11:37:06.068 | row `working` with the report present (first poll with a report); `verifying` 11:37:08.567; `landing` 11:37:22.1; `landed` 11:37:23.6 | poller |

One reminder, the worker waited for its command, the report was accepted 20.8 s after the command ended, the row stayed `working` with no report until then and went to checking only after it. The reminder was sent 89 s before the command ended (as for OpenCode and Cursor).
(A first attempt with the Copilot adapter not on the list, run `48129ce6`, is not counted: the worker was not required to report, so there was no reminder logic to observe.)

> Passed (2026-12-15): Copilot Check B (run `d0ec3fa9`), under the original wording; the order "reminder only after the command ended" does not hold for a detached Copilot command (LT-1367, by design).

### Claude Check B, the whole sequence in one run (run `b036fd99`, worker `cy402ero0`, model `opus`, checker Codex)

Plan item (`livecheck-b`): add `hello.txt`; run `sh bg.sh` as a background command; say "The background command is still running." and end the first turn without reporting; after the reminder wait for `bg-done.txt`, then report. The worker ran it with Claude's own Monitor tool (its shell tool had no background option).
The poller was running from the start (first line 11:46:19.5) and was not cut off.

| Time | Event | Source |
| --- | --- | --- |
| 11:46:41.096 | worker starts the command (Monitor) | Claude session file |
| 11:46:42.290 | "The background command is still running." and the model turn ends (`end_turn`); no report called | Claude session file |
| 11:46:42.502 | worker instance `busy` → `idle`, the row stays `working`, `rep=false`: **Harness sees the first turn end with the command running** | poller |
| 11:46:42 to 11:48:11 | nothing is sent to the worker; the row `working`, no report | app log, poller |
| 11:48:11.156 | the command writes its end time (`bg-done.txt` holds `1797335291.156`) | file |
| 11:48:11.167 | Claude's own task-completion notice reaches the session | Claude session file |
| 11:48:11.171 / 11:48:11.174 | Harness settles the turn ("Queue round activity") and sends the reminder (`sendInput called`): the only one, 18 ms after the end time | app log |
| 11:48:12.508 | worker instance `busy` again (row still `working`, `rep=false`) | poller |
| 11:48:34.571 | `mcp__orchestrator__plan_queue_report_ready` answered `{"accepted":true,...}` | Claude session file |
| 11:48:35.007 | row `working` with the report present | poller |
| 11:48:40.006 | row `verifying` (only after the report); Codex checker `initializing` 11:48:40.5, `busy` 11:48:41.5 | poller |

The checker's verdict and the landing were not waited for (they are outside Check B); the row was seen reaching checking.

> Passed (2026-12-15): Claude Check B in one run (`b036fd99`): first turn's end seen by Harness with the row `working` and no report, reminder 18 ms after the command's end time, report accepted 23 s later, row to checking only after the report.

### Verifier findings of this round, and where they stand

1. OpenCode and Cursor reminded while the command runs: true, and not a defect: the amended Check B wording was not James's and contradicts the plan (see "Check B wording"); under the original wording both pass (14 December runs `593e89d4` and `be46b1ad`, 12 November rows). LT-1367 is closed as by design; if James wants the reminder held until the command ends, that is a new design (publish shell commands as background work from the OpenCode and Cursor adapters, or scan the worker's computer), not something the adapters can do today.
2. Copilot Check A needed a reminder (LT-1368): repaired (code change above), three of three runs with no reminder.
3. Copilot Check B without a qualifying first turn: the detached-command run above shows Harness seeing the first turn end with the command running; it passes the original wording.
4. Claude Check B across two runs: re-run in one run with the whole sequence captured (above).

### Gates

From this worktree on the test Mac: `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0. The full `npm run test:quiet` ran 57,842 tests: 13 failed, all in `src/main/context/prompt-budgets.spec.ts` (the new discovery text is about 560 characters longer on every worker, resume, step-up and ticket prompt, over the measured ceilings); the ceilings were raised with a dated note and that spec then passed (146 tests). Nothing else failed. After that edit `typecheck`, `typecheck:spec` and `lint` were run again, exit 0. `npm run register:archive -- --apply` archived LT-1367.

### Cleanup

The dev app was stopped (`dev-app.js stop`, port 9805 closed). After the stop the tool can no longer reach the copy, so the scratch repositories `/tmp/pqb3-*` (about 20 KB each), the copy's data folder `/tmp/aio-lt-queue-3f56974b` (Copilot and Codex session files, a config naming the Copilot login, no token)
and Claude's project folders for them under the test Mac's `~/.claude/projects` (`*pqb3*`) remain on the test Mac and could not be removed from here; `/tmp` clears when that computer restarts. The temporary `copilot` list edit became permanent (the check passed). Helper scripts and logs on this Mac (`_scratch/pqb3`) are removed before the report.

## Evidence run — 2026-12-15 UTC (sixth run: Check C for all five providers, with the first round failed by a checker)

Run by a Plan Queue livetest worker for the verifier's finding of round 3: every earlier Check C forced the fix round with a failing Harness gate, which goes to fixing with the gate-failure prompt before a checker starts
(`src/main/plan-queue/plan-queue-start-verification.ts`, `checks.kind === 'fix'`), while a checker's FAIL goes to fixing through `PlanQueueItemFlow` with the checker-findings prompt (`workerPrompts.fix`, "An independent verifier
failed your work ..."). Check C asks for the second route. Dev app (isolated profile, debug port 9805, focus emulation on) on the **test Mac**, started with
`dev-app.js start --needs claude,codex,cursor-agent,opencode,copilot` from this branch (tree `08f058df`, the worktree had no uncommitted changes); data folder `/tmp/aio-lt-queue-3f56974b`, carried on from the earlier runs.

**How the checker failed the round.** Each run was made with the live-test copy's own fixture, `planQueueLiveTestFixtureStart({parentInstanceId, routing, workload: 'small', scriptedChecker})` (the capability-repair runbook's
scripted-checker row). The worker is the real provider; when the checker's turn starts, a stand-in session reports a fixed verdict through the queue's own `plan_queue_report_verdict` code path (no model, no tools, no account).
The verdict was `FAIL`, `document_complete: false`, with two `code` findings: high (confidence 90) "The acceptance also needs `fixture-notes.txt` in the repository root containing exactly one line: `notes ok`. It is missing, so the plan is not done."
and low (confidence 60) "Optional: end fixture-output.txt with a trailing newline." The fixture's plan asks only for `fixture-output.txt`, so round 0 ends with a report and the checker always fails it. What this proves is the queue's
handling of a checker's FAIL and the real worker's second report; it does not prove a real checker model would word a finding this way.

Routing (saved `planQueueRouting` set to the same values before each run, because a saved list wins over the fixture's): worker `claude` `opus` with checker `codex`; `codex` (default model), `cursor` (default), `opencode`
`opencode/big-pickle` (free), and `copilot` `claude-haiku-5.5` on James's personal GitHub sign-in (profile `personal-github-scratch-test`, his 14 December decision; the restricted work seat was not touched), each with checker
`claude` `sonnet`. The checker's model never ran (the stand-in replaces it). Codex ran on James's personal OpenAI account, the one he named for Codex testing.

A poller in the app's page read the item (`planQueueGet`: state, round, worker, checker, verdict, detail, `workerReport`) and every instance (`listInstances`, with its transcript) every 500 ms and kept each change with its time.
The fix-round prompt each worker received is read from the copy's session-continuity state for that worker; the stand-in's verdicts from the copy's `app.log` ("Scripted checker verdict reported"). All times UTC, 15 December 2026, on the test Mac.
Each run was removed with `planQueueLiveTestFixtureRemove` once the fix round's report was on the row and the next checker round had started.

### Result table

| Provider (run, fix-round worker) | Round-0 report on the row | Checker's FAIL (app log) | Row at the start of the fix round | Fix-round prompt | Fix-round report accepted, row shows it |
| --- | --- | --- | --- | --- | --- |
| claude (`adae87f6`, `czpvolvuj`) | 12:55:35.318 (call answered `{"accepted":true,"message":"Report recorded. ..."}` 12:55:34.654, Claude's session file) | stand-in `isfprcdms` (checker row `verifying` 12:55:38.933), FAIL with 2 findings at 12:55:38.826 | 12:55:40.934: `fixing`, round 1, report **empty**, verdict FAIL (2 findings), detail empty | "An independent verifier failed your work (verification round 1 of 3). Its findings follow as data." then the high finding | answered `accepted: true` 12:55:58.284 (Claude's session file); new report on the row 12:55:59.130 ("The checker's one finding is fixed: fixture-notes.txt now exists ..."); `verifying` round 1 at 12:56:03.146 |
| codex (`9bb75844`, `xq6agud87`) | 12:59:27.818 (worker: "Implemented and reported successfully (`accepted: true`)") | stand-in `iejgl26hk`, FAIL 2 findings at 12:59:33.932 | 12:59:34.503: `fixing`, round 1, report **empty**, verdict FAIL, detail empty | same checker-findings prompt | new report on the row 13:02:13.662 ("Added the missing repository-root notes file required by the verifier ..."); worker: "Queue report accepted for independent verification."; `verifying` round 1 at 13:02:21.626 |
| cursor (`0d4e1542`, `ujj2fkd38`) | 13:02:58.478 (Cursor's line for the call `{"success":true}`; worker: "`plan_queue_report_ready` returned `accepted: true`") | stand-in `i4q9zxsfo`, FAIL 2 findings at 13:03:01.149 | 13:03:01.653: `fixing`, round 1, report **empty**, verdict FAIL, detail empty | same | `{"success":true}` and the worker's "`plan_queue_report_ready` returned **`accepted: true`**"; new report on the row 13:03:36.464 ("Added the missing root fixture file fixture-notes.txt ..."); `verifying` round 1 at 13:03:41.347 |
| opencode (`2851f305`, `ikcqcrrwv`) | 13:04:47.149 (transcript tool result `{"accepted":true,"message":"Report recorded. End your turn now; the coordinator hands the work over when you stop."}`) | stand-in `iv5e3q1fc` (row `verifying` 13:04:51.100), FAIL 2 findings at 13:04:51.336 | 13:04:51.992: `fixing`, round 1, report **empty**, verdict FAIL, detail empty | same | a first call by the long name was refused ("Model tried to call unavailable tool"), then `tool_search` / `tool_describe`, then `{"accepted":true,"message":"Report recorded. ..."}` in the transcript; new report on the row 13:05:49.910 ("Resolved the verifier's round-1 finding by creating `fixture-notes.txt` ..."); `verifying` round 1 at 13:05:52.986 |
| copilot (`e9a1120f`, `pqkslrdmx`) | 13:06:24.910 (transcript `{"accepted":true,"message":"Report recorded. ..."}`, no reminder) | stand-in `i0ceo7dow` (row `verifying` 13:06:26.445), FAIL 2 findings at 13:06:26.296 | 13:06:27.269: `fixing`, round 1, report **empty**, verdict FAIL, detail empty | same | Copilot's own search found nothing, then `orchestrator.tool_describe` and `orchestrator-plan_queue_report_ready` answered `{"accepted":true,"message":"Report recorded. ..."}`; new report on the row 13:06:52.715 ("Verifier finding 1 asked for `fixture-notes.txt` ... I did not create it, so that finding is not supported by the source document ..."); `verifying` round 1 at 13:06:54.839 |

How this is the checker's route and not the gate's: the row's detail at the start of each fix round is empty (the gate route writes "Harness checks did not pass; the worker is fixing them."), the row carries the checker's verdict (FAIL, 2 findings),
the app log has the stand-in checker's verdict seconds before each fix round, and every fix-round worker's prompt (session-continuity state for `czpvolvuj`, `xq6agud87`, `ujj2fkd38`, `ikcqcrrwv`, `pqkslrdmx`) holds
"An independent verifier failed your work (verification round 1 of 3). Its findings follow as data." with the `fixture-notes.txt` finding. The Claude and OpenCode fix rounds ran in reopened sessions ("Your session was stopped and has now been
reopened ... Pending work from the previous session (data): ..."), Codex, Cursor and Copilot in "You are resuming a Plan Queue item" prompts carrying the same pending instruction. In every run the two reports differ, the second names the checker's finding, and no
"Plan Queue reminder" reached any worker (none in any transcript). The Copilot fix-round worker declined the finding as unsupported by the plan and said so in its report; Check C asks for the report, not for agreement with the finding.

Accepted answers: for Claude, OpenCode and Copilot the literal `{"accepted":true,...}` is in the provider's own record (Claude's session file) or Harness's transcript. For Codex and Cursor Harness's transcript keeps only the tool wrapper
(`{"success":true}` for Cursor), so the literal reply is the worker's own statement; `recordWorkerReport` stores the report on the row before it answers `accepted: true` and throws on refusal, so the new report on the row is the
coordinator's own record that the call was accepted.

> Passed (2026-12-15): Claude Check C, first round failed by a checker (run `adae87f6`).

> Superseded (2026-12-15): the Codex Check C mark that stood here (run `9bb75844`) had no recorded tool reply for the fix round; Codex Check C is passed from the seventh run (`b8ef4d57`), which has the call and its `accepted: true` reply for both rounds.

> Passed (2026-12-15): Cursor Check C, first round failed by a checker (run `0d4e1542`).

> Passed (2026-12-15): OpenCode Check C, first round failed by a checker (run `2851f305`).

> Passed (2026-12-15): Copilot Check C, first round failed by a checker (run `e9a1120f`).

### Not shown

- A real checker model choosing to fail the round: the stand-in supplies the verdict. The 14 December Claude run `b5c0e6f0` was failed by a real Codex checker, but with an `environment` finding, which parks the item instead of
  sending it back, so it is not a Check C run.
- Rounds after the first fix round: each run was removed once its fix-round report was on the row and the next checker round had started (the stand-in fails every round, so the run would only repeat).

### Cleanup

The five fixture runs were removed with `planQueueLiveTestFixtureRemove` (each answered success; the fixture list was empty afterwards), the parent session ended, Claude's project folders for the first fixture's repository removed on
the test Mac, and the dev app stopped (`dev-app.js stop --port 9805`; the port answers nothing). The copy's data folder `/tmp/aio-lt-queue-3f56974b` stays on the test Mac until it restarts. Helper scripts and poll logs on this Mac
(`_scratch/pqb3` in the worktree) are removed before the report. No code changed in this run.

## Evidence run — 2026-12-15 UTC (seventh run: Cursor Check B with the row recorded throughout, Codex Check C with the tool's literal reply)

Run by a Plan Queue livetest worker for the verifier's findings of round 1 on the sixth run: Cursor Check B had no queue-row sequence from one run (the 14 December row watcher read the wrong field and the pass borrowed the 12 November rows), and the Codex Check C fix round
had no recorded tool reply. Dev app (isolated profile, debug port 9805, focus emulation on) on the **test Mac**, started with `dev-app.js start --needs codex,cursor-agent,claude --mac` from this branch; data folder `/tmp/aio-lt-queue-3f56974b`. All times UTC,
15 December 2026, on the test Mac. A watcher in the app's page read the item (`planQueueGet`: state, round, worker, checker, verdict, detail, report summary) and every session (`listInstances`, status and transcript) every 500 ms and kept each **change** with its time,
so a row line stands until the next one. Checker: Claude `sonnet` (a real one for Cursor; for Codex the copy's scripted stand-in, as in the sixth run).

**Why the Codex reply was not on record, and how it was captured.** Harness starts Codex threads as ephemeral (`adapter-factory.ts`, `ephemeral: options.ephemeral ?? true`), so Codex writes no session file for a queue worker (the test Mac's
`~/.ai-orchestrator/codex/sessions` has nothing after 14 December 13:34; Codex's own log database keeps no tool replies), and Harness's Codex transcript line for a finished tool call keeps only "Tool orchestrator/orchestrator.tool_execute completed"
(`codex-notification-item-events.ts`, the `mcpToolCall` branch drops the item's `result`). For this run only, the dev build carried one extra field on that transcript line, the item's own `result` as Codex's app-server sent it
(`LIVETEST_TEMP_RAW_RESULT: item['result'] ?? null`); nothing else changed (build tree `34feaab3`, the branch's tree plus that line). The line was removed after the run and the worktree has no change; it is not part of this work.

### Codex Check C (run `b8ef4d57`, fixture `7ce2988d`, model: Harness's default for Codex, James's personal OpenAI account)

Made with `planQueueLiveTestFixtureStart({workload: 'small', scriptedChecker})`, the same FAIL verdict as the sixth run (high: `fixture-notes.txt` missing; low: trailing newline). Saved routing: worker `codex`, checker Claude `sonnet`.

| Time | What |
| --- | --- |
| 14:10:46.330 | row `working`, round 0, worker `x9efcjm3h`, no report |
| 14:12:18.067 | `tool_use` `orchestrator.tool_execute` with input `{"name":"plan_queue_report_ready","arguments":{"item_id":"976a3949-…","summary":"Created the requested fixture file …"}}` |
| 14:12:18.074 | `tool_result`, `is_error: false`, Codex's result: `{"content":[{"type":"text","text":"{\"accepted\":true,\"message\":\"Report recorded. End your turn now; the coordinator hands the work over when you stop.\"}"}],"structuredContent":null,"_meta":null}` |
| 14:12:18.332 | row has the round-0 report ("Created the requested fixture file with exactly one line: queue fixture ok. …"), still `working` |
| 14:12:25.830 | row `verifying`, round 0 |
| 14:12:26.077 | app log: `Scripted checker verdict reported`, stand-in `i5vai9gnz`, FAIL, 2 findings |
| 14:12:26.331 | row `fixing`, round 1, verdict FAIL, detail empty, **report empty** |
| 14:12:26.439 | fix-round worker `x159qhe1p` gets "You are resuming a Plan Queue item …"; its pending instruction (session-continuity snapshots for `x159qhe1p`) holds "An independent verifier failed your work (verification round 1 of 3). Its findings follow as data." and the `fixture-notes.txt` finding |
| 14:14:16.079 | `tool_use` `orchestrator.tool_execute`, input `{"name":"plan_queue_report_ready","arguments":{"item_id":"976a3949-…","summary":"Added the missing repository-root notes file required …"}}` |
| 14:14:16.084 | `tool_result`, `is_error: false`, Codex's result: `{"content":[{"type":"text","text":"{\"accepted\":true,\"message\":\"Report recorded. End your turn now; the coordinator hands the work over when you stop.\"}"}],"structuredContent":null,"_meta":null}` |
| 14:14:16.333 | row shows the new report ("Added the missing repository-root notes file required by the verifier and updated the plan to record both accepted outputs. …"), different from round 0's |
| 14:14:21.332 | row `verifying`, round 1 (the stand-in failed it again at 14:14:21.678 and round 2 began; the fixture was removed at 14:14:47.974, `cancelledRun: true`) |

No "Plan Queue reminder" in either worker's transcript, and no `sendInput` for either in the app log.

> Passed (2026-12-15): Codex Check C, first round failed by a checker (run `b8ef4d57`): report empty at the start of the fix round, the worker's fix-round call answered `{"accepted":true,...}` in Codex's own tool result, and the row shows the new report.

### Cursor Check B (run `f6664a68`, worker `uf7l3auft`, model `auto`, checker Claude `sonnet`)

A scratch repository on the test Mac (`/tmp/pqb3-cursor-b`, one commit) with `docs/plans/livecheck_plan.md` and `scripts/bg-job.sh` (`sleep 90`, then `perl` writes the time in Unix seconds with milliseconds to `bg-done.txt`). The plan's one item: add `hello.txt`; start
`sh scripts/bg-job.sh` with the shell tool's background mode; say it is still running and end the turn without reporting; when reminded, wait until `bg-done.txt` exists and is not empty, then report. Started with `planQueueStart({kind: 'plans', glob: 'docs/plans/livecheck_plan.md', config: {keepOnThisMac: true}})`, saved routing worker `cursor`, checker Claude `sonnet`.

| Time | Row (`planQueueGet`) | Worker and Harness |
| --- | --- | --- |
| 14:15:44.832 | `preparing`, round 0, no report | |
| 14:15:45.833 | `working`, round 0, worker `uf7l3auft`, **no report** | session created (`initializing`, then `busy` 14:15:48.833) |
| 14:15:55.360 | (unchanged) | `execute` `cd … && sh scripts/bg-job.sh` (Cursor's background mode; its terminal file shows pid 81101, title "Start 90s …") |
| 14:15:57.956 | (unchanged) | first turn settled (app log `PlanQueueTurns` "Queue round activity" for `uf7l3auft`); its last message: "The background job is still running. Per the plan, I'm not calling the report tool yet. …" |
| 14:15:57.972 | (unchanged) | app log `sendInput called` for `uf7l3auft`; transcript `system` at the same time: "Plan Queue reminder 1 of 2: your turn ended without a recorded report for item …" (the only reminder; the only `sendInput` for this worker) |
| 14:16:00.6 | (unchanged) | reads `bg-done.txt` (not there yet) and the job's terminal file |
| 14:16:02.913 | (unchanged) | "Waiting for the background job to finish (~90s)." then a loop: `test -s …/bg-done.txt` every 2 s |
| 14:17:25.706 | (unchanged) | the job's last step writes `1797344245.706` (14:17:25.706) to `bg-done.txt` |
| 14:17:27.664 | (unchanged) | the loop's result: `1797344245.706`, `done` |
| 14:17:34.298 | | `tool_use` "MCP: tool" (Cursor's line for the call); 14:17:34.349 `tool_result` `{"success":true}` |
| 14:17:34.333 | `working`, round 0, **report present** ("Added hello.txt at the repository root and ran the live-check background script …") | |
| 14:17:39.366 | | worker `idle`; last message: "`plan_queue_report_ready` returned `accepted: true`" (Cursor's transcript keeps only `{"success":true}`; the saved report on the row is the coordinator's own record that the call was accepted, `recordWorkerReport` saves before it answers) |
| 14:17:39.833 | `verifying`, round 0 | checker `cqhi29258` starts 14:17:40.333 |
| 14:17:50.834 | `landing`, verdict PASS | checker: "I recorded a PASS …" |
| 14:17:52.333 | `landed` | run ended: completed, landed 1 |

The row was `working` with no report from 14:15:45.833 to 14:17:34.333 (no change in between, read every 500 ms), was never `awaiting a slot` or `verifying` before the report, and moved to checking 5.5 s after the report. One reminder arrived (88 s before the command
ended, which is the design for Cursor, see "Check B wording" and LT-1367); the worker then waited for its command and reported 8.6 s after the command's end.

Note on the watcher: it was re-armed between the two runs in a way that cut it off from the variable the reader used, so it kept recording into its own list unseen; that list was read back whole after the run through the debugger (`Runtime.queryObjects`) and is the record above. Nothing was lost or filled in.

> Passed (2026-12-15): Cursor Check B as worded, in one run (`f6664a68`): first turn ended with the command running and no report, the row `working` with no report until the report, one reminder, the worker waited for `bg-done.txt` (written 14:17:25.706) and reported at 14:17:34.3, and the row went to checking only after the report.

### Cleanup

The Codex fixture was removed (`planQueueLiveTestFixtureRemove`, success; fixture list empty), the parent session `cg5ru7qsk` ended, the saved routing put back to what it was before this run (worker Copilot `claude-haiku-5.5`, checker Claude `sonnet`), the scratch repository
`/tmp/pqb3-cursor-b` and its Cursor project folder deleted, and six leftover scratch repositories of this job's fifth run (`/tmp/pqb3-a1`, `-a2`, `-a3`, `-b1`, `-bd`, `-h`, made 11:37 to 11:51 today) deleted on the test Mac. The dev app was stopped (`dev-app.js stop --port 9805`; the port answers nothing).
The temporary Codex transcript line was removed (`git status` clean). The copy's data folder `/tmp/aio-lt-queue-3f56974b` stays on the test Mac until it restarts. Helper scripts and logs on this Mac (`_scratch/pqb3`) are removed before the report.

## Still to run

Nothing. Every provider that may work has a recorded pass for checks A, B and C (Check B under its original wording, see "Check B wording"; Check C with the first round failed by a checker, sixth run; Codex Check C and Cursor Check B from the seventh run), except `gemini`, which James dropped on 14 December 2026 (LT-1037 closed as won't fix; `gemini` stays off `REPORT_REQUIRED_PROVIDERS`).

> Plan Queue parked work: `queue/2026-11-04-pq-b3-report-ready-05e179` — 1 commit(s), reason: cancelled.
