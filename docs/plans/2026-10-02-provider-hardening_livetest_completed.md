# Provider hardening: installed-app live checks

Status: all checks done or retired. Verification round 1 (2026-12-10) failed check 2 because the four-hour ceiling still told the user the child "stopped showing any activity" (LT-1272); fixed in code the same day, so a ceiling expiry with a recently active child now gets its own notice (unit and adapter tests pass; a real four-hour run was not repeated). Latest run 2026-12-10 (queue item f0182ba8, test Mac): the last deferred check, the Codex native retry notice, now passes using the new Codex stream-retry stand-in control (capability repair 86c6a507): Harness showed its safe retry notice for each native retry, the turn completed, and no competing Harness prompt was sent; a terminal case (more cuts than Codex retries) showed the stopped-retrying notice and also added no prompt. Earlier, 2026-12-09: hardened startup with a smaller cap passes; check 2 passes in full (60-minute no-activity and execute-tool cases, continuous child past an hour, and the four-hour ceiling, which also produced LT-1272, a wrong notice wording); check 4 passes for Claude (default-cap max-output ending handled natively, terminal context overflow adds no Harness compact or continue, native retry adds no competing prompt) and Codex (goal across compaction, Stop pauses it, 2026-11-10). James dropped the MiMo-only checks (check 1 steps 1-3 and check 3) on 2026-12-09 because he stopped using MiMo; they are retired, not deferred. Nothing is deferred now. Earlier dated runs stay unchanged.
Plan: [completed local implementation plan](2026-10-02-provider-hardening_plan_completed.md).

> If a check reproduces a defect, record a new LT-NNN in
> [the remediation register](livetest-remediation-register.md), with observed behavior,
> root cause, required behavior and acceptance. Create an active follow-up implementation
> plan linked from the register; the historical
> [remediation plan](2026-07-19-livetest-failure-remediation_plan_completed.md) is closed and
> must not receive new content. Keep per-check evidence here.
> Read [the campaign runbook](livetest-campaign-runbook.md) before running these checks.

## Prerequisites and boundaries

Restart an app built from this checkout at a safe time; do not restart the running Harness or
kill existing user sessions to run these checks. Use disposable provider sessions/workspaces
with current authenticated accounts. Record the instance ID, CLI version and log time window.
Never capture source text, thinking, credentials or full tool output as evidence.

The Harness is a hard-denied Computer Use target. These installed-app UI checks require an
authorized operator; backend checks that run in the agent loop remain required and are not
deferred here. Native-provider behavior also requires the external model service. No account
prompt or installed-app interaction is claimed by the isolated API smoke or mocked model tests.

## 1. Installed-app completion and cap behavior

1. Start a disposable root orchestrated OpenCode session using the Xiaomi token-plan
   MiMo v2.6 Pro model, outside a managed loop and with orchestration unpaused.
2. Run a bounded ordinary task, then a task that genuinely reaches the configured output
   ceiling. Use normal task content; do not induce a refusal with harmful instructions.
3. Inspect the transcript notices and metadata-only completion logs.
4. Repeat startup with a smaller explicit global/project cap in a hardened instance.
   Confirm the private config probe uses the granted roots, retains the cap/context and
   either starts inside the existing sandbox or reports a safe startup failure, never
   an unsandboxed fallback. The agent execution route rejected the unchanged hardened
   policy and even an allow-default sandbox with sandbox_apply: Operation not permitted;
   the signal-only policy worked (root-r3-seatbelt-capability.json). Roots/failure handling
   are covered locally, but full hardened startup on the installed app is unverified.

Expected: ordinary completion sends no continuation; a native length/collapse ending is
classified max_output and uses at most two automatic prompts across the same user turn.
The budget metadata reports combinedOutputTokens=32000 (raised from 16384 on 2026-10-14, LT-706; or a smaller explicit existing cap)
and reasoningBudgetSupported=false. Logs contain stop/finish/tokens/classification/hash,
without thinking or task-source text. A paused or managed-loop repetition gets the notice
without a Harness prompt. This needs the rebuilt app plus an actual provider ending.

## 2. Long foreground delegation through the installed CLI

1. In a disposable OpenCode session, delegate a genuine foreground task whose child remains
   active beyond the ordinary 60-minute lease. Record the parent and correlated child IDs.
2. Observe the parent-silence notice and metadata-only child progress logs.
3. Allow the child to finish normally; in a separate disposable case stop child progress.

Expected: only correlated child message/part activity refreshes inactivity; the notice states
observed activity age and lease remaining. A static child row or server heartbeat does not
renew work. Missing activity expires at the ordinary lease; continuous progress never exceeds
the four-hour absolute ceiling. Execute tools and background tasks do not get a blind
four-hour lease. Real duration/provider work is external to the deterministic timer tests.

## 3. Source filtering with native model conversion

1. Re-run an already reproduced, legitimate file-processing workflow that triggered a source
   filter in a disposable OpenCode session. Do not invent a jailbreak-shaped instruction.
2. Inspect the safe notice and whether one automatic continuation starts after native
   read-result compaction. Record only tool call ID and the compacted timestamp.
3. Verify completed work remains available and the legitimate workflow resumes successfully.
   Record only safe notices and exact native tool-result compaction readback. Do not dump
   provider requests or source/account data.

Expected: the notice and recovery prompt contain no blocked text or canned filter sentence.
Instruction refusals or unsupported/failed sanitization remain stopped. Readback must prove
the exact current read result was compacted before any continuation. Installed API persistence and the actual native model-request conversion were checked locally
against a fake loopback provider, including positive baseline output/attachment presence and
negative presence after compaction. This pending check covers the rebuilt app and an externally
reproduced source filter, not the already verified conversion API.

## 4. Native Claude/Codex recovery ownership

1. In disposable Claude work, observe a real max-output or context-overflow boundary and
   its native escalation/compaction behavior. Do not infer installed behavior from sibling
   source alone. Record installed version and safe diagnostics.
2. In disposable Codex work with an active thread goal, observe a native next turn across
   compaction; press Stop and verify the goal no longer restarts work.
3. If a native retry occurs, verify a safe retry notice and continued activity without a
   competing Harness continuation.

Expected: native recovery remains the owner while it runs. A terminal context error does
not acquire another Harness compact/continue on providers that already exhausted native
recovery. Codex goal ownership prevents duplicate prompts; Stop pauses the native goal.
These require installed CLI/account behavior unavailable from local source inspection alone.

## Evidence

All four checks remain pending. Record dated evidence per item before closing this file.

## Status — 2026-10-04 (batch C: check 1 steps 1-3)

On main: yes (this landing commit)
Check 1 steps 1-3: ordinary completion PASS; budget metadata PASS; metadata-only logs PASS; **genuine output-ceiling
classification FAIL** (reproduced, filed as [LT-690](livetest-remediation-register.md#lt-690)). Step 4 (hardened) BLOCKED
by the signal fence. Check 2 NOT RUN (long). Checks 3 and 4 are not part of batch C (check 4 is appended by another agent).
Whole file stays open. Evidence: [Evidence run — 2026-10-04 (batch C)](#evidence-run--2026-10-04-batch-c).

## Evidence run — 2026-10-04 (batch C)

Dev app (isolated profile `/tmp/aio-lt-1004-c`, port 9481, focus emulation on, working tree on HEAD `3d05e250e`),
OpenCode 1.18.34, installed `opencode acp`. Log window 22:30Z-22:46Z (23:30-23:46 BST) on 2026-10-04; log slices copied to
`_scratch/lt-2026-10-04/c/` (`log-c-slices.ndjson`, `log-acp-turn-completed-check2.ndjson`,
`log-acp-turn-completed-check3.ndjson`). Nothing below records task text, thinking or credentials.

### Check 1, step 1 — session setup: done

Root orchestrated sessions (`launchMode: "orchestrated"`, `parentId: null`), provider OpenCode, model
`xiaomi-token-plan-ams/mimo-v2.6-pro`, YOLO on, outside any loop: `iypujfrde` (ordinary tasks) and `iy3gral1r` (ceiling).
Orchestration pause state: the app only turned `isPaused: true` (`reasons: ["vpn"]`, automatic VPN detection on the host)
at 22:45:10Z, after every turn below had finished, so all turns ran unpaused.

### Check 1, step 2a — bounded ordinary task: PASS

`iypujfrde`, five ordinary turns (read and edit a file; a shell command; a recall question; "pong"; "ping"). Each
`ACP turn completed` log line: `adapter: "opencode-acp"`, `stopReason: "end_turn"`, `classifierReason: "completed"`,
`evidence: "provider_completed"`, small `outputTokens` (3-37) and `reasoningTokens`, and
`generationBudget: { model: "xiaomi-token-plan-ams/mimo-v2.6-pro", combinedOutputTokens: 16384,
reasoningBudgetSupported: false }`. No continuation was sent: the log shows only my own `sendInput` calls
(`autoContinuation: false`) and the transcript has no extra user row. Budget metadata therefore matches the doc's
then-expected `combinedOutputTokens=16384` and `reasoningBudgetSupported=false` (the cap is 32000 since 2026-10-14, LT-706).

### Check 1, step 2b — a genuine output-ceiling ending: FAIL (LT-690)

`iy3gral1r`. A first request for all integers 1 to 30000 in words was politely declined by the model (156 output
tokens, `completed`, correct). A second request, which said a length cut-off was expected and fine, ran until the cap:
the model emitted 16229 output + 155 reasoning tokens = 16384, the configured combined cap, and OpenCode's own record
shows `finish: "length"` (`opencode export`, `step-finish:length`). Harness logged (22:39:13Z, epoch ms 1791153553822):
`ACP turn completed ... stopReason: "end_turn", outputTokens: 16229, reasoningTokens: 155, classifierReason: "completed",
evidence: "provider_completed"`. So it was **not** classified `max_output`, no notice row appeared, and no automatic
continuation was sent; the visible answer ends mid-number. A raw ACP capture (`acp-wire-probe.out`) shows installed
OpenCode returns `stopReason: "end_turn"` with `_meta: {}` for a capped turn, so no native length signal reaches the
classifier. Root cause, required behaviour and acceptance are in LT-690 in the remediation register. The plan already
recorded the upstream length mapping as an unapplied proposal (`2026-10-02-provider-hardening_plan_completed.md` lines
49 and 172), so this is the known limitation reproduced end to end on the installed app rather than a new surprise, but
the check's expected behaviour ("classified `max_output`, at most two automatic prompts") is not met on the installed
stack. The reasoning-collapse path (the other `max_output` route) was not exercised: reasoning did not collapse here.

### Check 1, step 3 — transcript notices and metadata-only logs: PASS for what exists

- Logs: every `ACP turn completed` line carries only adapter, model, `stopReason`, token counts, `leaseMs`,
  `classifierReason`, `evidence` and the budget block. No `finish` field was present (none arrived), no
  `collapsedTailHash` (no collapse), no thinking, no task or source text. The `ProviderTurnEnding` lines repeat the same
  metadata. Checked by reading the copied slices.
- Transcript notices: none were produced for the ceiling turn (see 2b). The "paused or managed-loop repetition gets the
  notice without a Harness prompt" clause was NOT exercised.

### Check 1, step 4 — hardened instance with a smaller explicit cap: BLOCKED

Hardened spawns cannot run from this shell: the signal fence blocks Seatbelt, and the dev app's own startup banner
reports "Hardened mode (Seatbelt): sandbox-exec probe failed — hardened instances will refuse to spawn". Needs James to run
it from his own Terminal or UI. Not attempted.

### Check 2 — 60+ minute foreground delegation: NOT RUN

Skipped: it needs a delegated OpenCode child that keeps producing correlated message/part activity for over an hour, and
a second case where child progress stops, which is a long unattended provider run. Left for a dedicated run.

### Cleanup

Instances `iypujfrde`, `iy3gral1r` terminated (`listInstances` returned 0 afterwards). Scratch folder and profile removed
at the end of the batch; no settings left changed (`defaultModelByProvider` re-read as `{}`).

## Evidence run — 2026-10-04 (batch B, check 4 only)

Status — 2026-10-04 (check 4): **PARTIAL, still open.** Part 2 (Codex thread goal across compaction, Stop
pauses it) PASS. Part 1 (Claude native boundary): native context auto-compaction observed with no Harness
competition, but no max-output or terminal context-overflow boundary was reached. Part 3 (native retry)
NOT RUN. Checks 1 to 3 untouched. Times are UTC (machine is on BST, +1 h).

Environment: dev app on isolated profile `/tmp/aio-lt-1004-b`, working tree at HEAD `3d05e250e` plus
uncommitted work, Claude Code 2.1.289 (the plan text says 2.1.287), codex-cli 0.160.0. The dev app was
started with `--no-sandbox` and the heap flag directly because Chromium's sandbox could not initialise
inside the agent shell's Seatbelt fence; this is a test-app launch detail. Evidence:
`_scratch/lt-2026-10-04/b/`. Instances were disposable; all terminated.

### Part 1 — Claude native boundary: native context compaction observed; max-output / terminal overflow not reached

Instance `cgje2ctrr`, provider claude, model `haiku` (reported window 200,000; the `sonnet` alias reports
1,000,000, too costly to fill), `yolo` off, `contextEvidenceModeByProvider.claude` = `off` (James's
setting). Filled with 11 "reply OK" turns carrying filler text (no tools); an earlier `sonnet` instance (`c76b7jpm5`) was abandoned at 24% of its 1,000,000 window after 4 turns.

- Occupancy: 34% to 91.4% (23:08:26-23:08:52 UTC), 95.7% (191,407 tokens) at 23:09:06.7 UTC on the K20 turn.
  The next turn (K21, sent 23:09:06.8) took 14 s (23:09:06.822 to 23:09:21.056, one `busy` span) and
  afterwards the context read 43,786 tokens (21.9%): Claude Code compacted its own context inside the turn.
- Harness behaviour: only `[BUDGET_GATE] high context on user input — letting CLI handle` (twice, at 91%
  and 96%); no Harness compaction, no steer, no continuation, no `Context policy decision` lines (mode
  `off`), exactly one reply "OK" for K21, no extra turn (`lifecycle-cgje2ctrr.ndjson`,
  `cgje2ctrr-applog-full.txt`). So the native compaction owned the recovery and Harness added nothing.
- Not observed: a max-output ending or a terminal context-overflow error. Cost/limit judgement: the
  session reported `Provider rate limit "allowed_warning" (seven_day)` at 23:08:25, so I did not push
  Claude into a 32k-64k output run or an overflow loop. Native output escalation therefore remains
  unverified, and so does "a terminal context error does not acquire another Harness compact/continue".
- Side note: Harness shows no transcript marker or notice for Claude's silent native compaction (the
  context meter just drops 96% to 22%); not in this check's scope, not filed.

### Part 2 — Codex thread goal across compaction; Stop pauses it: PASS

Instance `xyynqndg6`, thread `01a10925-fa7b-7841-895f-8a6b6b142725`. Grown to 96.57% with filler turns
(`goalcompact-fill-log.txt`), then a prompt asking the model to call `create_goal` ("one 150-word animal
paragraph per turn, eight turns").

- Compaction: Codex compacted itself at the start of that first turn (`app.log` "Codex compaction started"
  23:02:55.536 `trigger: "self-managed"`, completed 23:03:03.660, 8,124 ms; rollout `compacted` inside turn
  `01a10927-f317-7b03-b9fd-f930006edfea`, no `turn_aborted`).
- Native next turn across compaction: goal-continuation turns `01a10928-8548`, `01a10928-cc70`,
  `01a10929-21e4`, `01a10929-6e70` then started by Codex itself (3 "Following a turn Codex started by
  itself" lines after the compaction, 23:03:32.9, 23:03:51.2, 23:04:13.0, 23:04:32.6). The instance's
  `app.log` slice shows no Harness-originated continuation or second compaction request, and the only
  `INSTANCE_SEND_INPUT` events are my own prompts.
- Stop: real Stop button at 23:04:37.8 during goal turn `01a10929-6e70`: transcript "Paused the Codex goal
  so it does not restart the work by itself. Send a message to continue.", goal store `paused`, rollout
  `turn_aborted interrupted` and no further `task_started` in the 60 s that followed. The same Stop
  behaviour with a longer 2 m 13 s wait is recorded on `xtbdycjw7` in the compaction-reliability doc check 3.
- Competing prompts: none seen. Duplicate-prompt prevention is only evidenced by the absence of
  Harness-originated sends in these runs.

### Part 3 — native retry notice: NOT RUN

No native retry occurred (no rate-limit rejection, no 5xx). Not reproducible on demand.

### Cleanup

Instances `cgje2ctrr`, `xyynqndg6` terminated; the dev app and its `/tmp/aio-lt-1004-b` profile are removed
at the end of the batch.

## Evidence run — 2026-10-27 (resumed queue item)

Campaign in progress. Times are UTC (also local GMT). Source checkout:
`/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-02-provider-hardening-2dd65a`,
HEAD `80412201a`; `origin/main...HEAD` has no provider/instance implementation changes.
The as-built plan's closure and the current saturation fixes (LT-690/LT-706) were read before execution.
This is a rebuilt dev-app check, not a check of the installed packaged Harness binary.

Both `npm run build:main` (07:20:31–07:20:57) and `npm run build:renderer`
(07:21:14–07:21:26) exited 0. Existing dependencies were reused; native ABI verification
passed for Electron 42.11.18. Installed CLIs: OpenCode 1.19.4, Claude Code 2.1.310,
codex-cli 0.164.0. Isolated profile `/tmp/aio-lt-queue-982dd65a`, CDP port 9638,
own static renderer port 4638. Focus emulation is enabled before every evaluation;
preflight returned `document.hidden=false`, visible document, real preload API,
zero instances and orchestration unpaused. No packaged-app sessions were restarted.
The ordinary Electron sandbox launch failed with `sandbox initialization failed:
Operation not permitted`; the repository-documented test-app `--no-sandbox` launch
then worked. Provider hardening remains separately enabled where requested.

Small receipts and projected evidence are retained in the worktree's
`_scratch/provider-hardening-lt-20261027/`. Native export output is parsed in memory;
only IDs, timestamps, finish reasons, token counts and task correlation are saved.
No source text, thinking, credentials or full tool results are copied into evidence.

### Check 1 — ordinary and capped endings: PASS; remaining clauses stated below

Root orchestrated OpenCode instance `i32s9ugqk`, native session
`ses_e83c20a91ffea04mqzFfOHwff5`, explicit
`xiaomi-token-plan-ams/mimo-v2.6-pro`, no loop, orchestration unpaused.
The bounded turn completed at 07:23:38.837 with ACP `end_turn`, output 3,
reasoning 15, `completed / provider_completed`, combined cap 32000 and
`reasoningBudgetSupported=false`. Native export independently reports `finish=stop`.
There was one user request and no recovery notice or automatic continuation before
the later delegation test reused this instance.

Root orchestrated instance `izjp9lb5b`, native session
`ses_e83c173f1ffeKNfVerXQNAvL2h`, used a disposable project config with output
and combined caps 2048 and context 1000000. A harmless text-generation stress
request reached the real native ceiling. Native metadata proves three consecutive
`finish=length` / `step-finish.reason=length` endings:

| UTC completion | Visible output | Reasoning | Combined | Harness classification |
|---|---:|---:|---:|---|
| 07:25:04.438 | 1643 | 405 | 2048 | `max_output / budget_saturated` |
| 07:25:22.960 | 2012 | 36 | 2048 | `max_output / budget_saturated` |
| 07:25:43.888 | 2032 | 16 | 2048 | `max_output / budget_saturated` |

Each ending produced the safe output-limit notice. Only attempts 1 and 2 were
sent automatically. At 07:27:34 the real IPC readback was idle, request count 3,
one user transcript row, three assistant rows and the exhaustion notice after
the third ending. No third automatic prompt was sent. Completed work remained
in the transcript. This live recheck passes the previously failing LT-690 path.
The reduced cap/context and unsupported separate reasoning budget agree in the
executing adapter metadata and real native result, not merely config source.

Hardened instance `ixqt4qjob` used the same smaller-cap workspace. It retained an
error state, request count 0 and no native session startup. At 07:23:54.242 the
hardened CLI discovery found no usable candidate; startup failed at 07:23:54.250.
The app's earlier Seatbelt probe explicitly returned `sandbox_apply: Operation
not permitted`. This verifies safe refusal with no unsandboxed provider fallback.
It does not verify successful private-config probing inside granted roots, since
discovery failed before those probes could execute.

The first attempt to test the paused clause at 07:28:24 was an invalid setup:
manual orchestration pause cancels running work and rejects new input. The capped
send was rejected before the request count changed. It also cancelled the first
delegation probe; that cancellation is not a timeout or liveness defect. Pause
was restored at 07:29:06. No paused-ending PASS is claimed from this attempt.

### Check 2 — foreground delegation: running; duration not yet verified

The first real native foreground Task correlated parent
`ses_e83c20a91ffea04mqzFfOHwff5`, call
`call_b876026ab65f49b690dd445c`, and child
`ses_e83beb66affezPLRIy5PfACQ28`. Metadata-only delegated-lease refresh logs
were observed from actual child work. The deliberate global pause above cancelled
that probe at 07:28:24, well before 60 minutes. It cannot establish lease expiry
or normal completion. A replacement foreground review was submitted at 07:31:22
after restoring unpaused operation; its result and remaining duration checks will
be recorded before handoff.

### Check 3 — native external source filter: reproduction prerequisite unresolved

The original root-checkout `provider_hardening.md` exists and identifies the
legitimate workflow as the "gratitude import" and affected session `iuxohtji2`.
Neither it nor the linked spec, as-built plan or live-test document supplies the
input fixture and repeatable processing steps. The repository search for that
workflow found only the historical description. A concise request for the original
workflow/path has been sent to James while the other checks continue. No artificial
filter trigger, blocked-source replay or sanitization PASS has been substituted.

### Check 4 — native recovery ownership: in progress

Claude instance `cy6hadito`, native session
`85975826-e914-42a8-8378-fe832be8021d`, model haiku, uses an isolated project
setting `CLAUDE_CODE_MAX_OUTPUT_TOKENS=1024`. Native persisted metadata records
real `max_tokens` endings and native continuation messages, followed by terminal
`error=max_output_tokens`. Only metadata is retained. The explicit small cap is
a test precondition; it does not prove default-cap escalation. Further ownership,
compaction and Stop evidence is being collected.


## Evidence run — 2026-10-27 (campaign-defects queue worker)

Check 1 ordinary/cap runtime portion PASS on selected OpenCode 1.19.4 and scoped xiaomi-token-plan-ams/mimo-v2.6-pro. Ordinary READY was completed, followed by three real capped turns at 32,000 output plus reasoning tokens, each max_output/budget_saturated. Two automatic continuations then the exhausted notice and idle; no third prompt. Only metadata and output lengths are retained. Hardened startup and the other checks were not exercised.

Full scoped evidence: [campaign final handoff](2026-10-05-livetest-campaign-defects_livetest.md), with command/observation receipts in `2026-10-05-livetest-campaign-defects_evidence/2026-10-27-bd99c0f5/` in the assigned queue checkout. Source f5fffc23c653de06d1dfe409f74b0f776dc2e1db; isolated profile and all owned providers were stopped. No completed-name rename or source repair is claimed.

## Evidence run — 2026-11-10 (queue item e56d90)

Dev app rebuilt from the item worktree (HEAD `b8a6cdb90`, no source changes by this run): `npm run build:main` and
`npm run build:renderer` both exited 0. Isolated profile `/tmp/aio-lt-queue-b6e56d90`, CDP port 9605, own static
renderer on 4605, focus emulation on before every evaluation (`document.hidden=false`, real preload API, zero
instances at start). Electron needed `--no-sandbox` (the agent shell's own sandbox refuses Chromium's); a test-app
launch detail. Installed CLIs: OpenCode 1.19.5, Claude Code (haiku), codex-cli with `gpt-5.6-sol`. Times are UTC.
Host load was 12-77 during the run. Only IDs, timestamps, statuses, token counts and short notices are recorded;
no task text, thinking or credentials. Small receipts were kept in the worktree's `_scratch/ph-lt-20261110/receipts/`
(not durable: the worktree is removed when the item ends), so the key lines are quoted below.

### Check 1 — ordinary and capped endings: BLOCKED by an exhausted MiMo allowance (external)

The Xiaomi Token Plan allowance was already used up. Root orchestrated OpenCode instance `ikckhh390`
(`xiaomi-token-plan-ams/mimo-v2.6-pro`, YOLO, no loop) took the bounded prompt at 05:24:04 and the transcript shows
"Your MiMo account has used its current allowance…" followed by the generic OpenCode failure notice; the instance
went to `error`. The same model run with the bare CLI outside Harness (`opencode run -m
xiaomi-token-plan-ams/mimo-v2.6-pro …`) returned `Error: quota exhausted` at 05:24 and again at 05:52, so this is the
provider account, not the harness. A second registered account (`aio-mimo-*`) cannot be used from a bare CLI call or an
isolated profile (its provider definition and account registry live in the real profile), and I did not copy real
account data into the test profile. No ordinary-completion, saturation or paused-ending claim is made from this run.
The 2026-10-27 evidence above (three `max_output / budget_saturated` endings, two automatic prompts, exhausted notice)
stands as the latest real MiMo proof; this run does not add to it or contradict it.

Hardened step 4 (instance `ic6y400uc`, same small-cap workspace, created 05:30:14.383): the dev app's startup Seatbelt
probe again returned `sandbox-exec: sandbox_apply: Operation not permitted`; the instance went to `error` within one
second with request count 0 and "This session could not start", and `OpenCodeCliLaunch` logged "No usable OpenCode
install" at 05:30:15. No unsandboxed fallback started. As on 2026-10-27, this proves the safe refusal only; successful
private-config probing inside granted roots is still unverified because the agent sandbox cannot apply a Seatbelt
policy.

### Check 2 — long foreground delegation: PASS for the 60-minute and no-activity behaviour; four-hour ceiling not tested

Both cases used the real installed OpenCode foreground Task path with the free `opencode/big-pickle` model
(the check does not require MiMo; the lease logic is adapter-level), YOLO, root orchestrated, no loop.

- **Continuous child activity, longer than the ordinary lease: PASS.** Instance `i6ztx6hd8`, parent
  `ses_e3bf441a2ffe0pbLAzKDsTqlGT`, call `call_3691f422e0eb4e7dbde3147d`, child `ses_e3bf4207dffeVAIgmwoOibhhsW`.
  The child made one `bash` call that printed a line every 55 s (75 ticks). Prompt sent 06:01:06; the Harness notice at
  06:06:14 read "…is still running (20s since its last activity). Harness waits up to 60 more minutes for it." (observed
  child activity age plus lease remaining). The child's native output grew by one line per tick throughout. The parent was
  still `busy` at 07:06 (65 minutes in, past the ordinary 60-minute lease), the child completed at 07:10:12 (75 of 75
  ticks), the parent replied `PARENT-DONE` at 07:10:17 (69 minutes after the prompt), and the instance request count
  stayed 1, so no Harness continuation competed. Only the correlated child's activity was running; nothing else renewed it.
- **Child stops showing activity: PASS for the notice and expiry.** Instance `iengl8rxs`, parent
  `ses_e3bfc063dffeJ72Xc0SEszTDpU`, child `ses_e3bfbe51effekfqcKLZMXFbAWE`. The model's three child `bash` calls
  (it prefixed them with a tool wrapper and they never returned) stayed `running` from 05:52:48 with no further child
  parts. Notice at 05:57:45: "…(297s since its last activity). Harness waits up to 56 more minutes for it." At
  06:52:48 (exactly 60 minutes after the last child activity) the turn ended with "The delegated task stopped showing any
  activity before its time ran out. Your message and the work above are kept. Check the child task before resuming.",
  `Instance error … recoverableKind: acp-prompt-timeout`, and the instance was `idle`. A static running tool row and the
  server connection did not renew the lease. **A follow-on defect was reproduced after the expiry: LT-1067** (the stuck-process
  detector respawned the idle session at 07:00:55 and the crash-turn auto-continue started the same delegation again at
  07:01:04). I terminated the instance at 07:06 to stop the repeat.
- Not exercised: the four-hour absolute ceiling (needs a four-hour child), and "execute tools and background tasks
  do not get a blind four-hour lease" on a live provider turn (needs another 60-minute silent run). Both are listed as
  deferred below. The ordinary lease was observed here as 60 minutes, matching the doc.
- The per-refresh `ACP delegated lease refreshed` line is logged at debug level and does not reach `app.log`; the notice
  text and native child output above are the observable evidence.

### Check 3 — source filtering with native model conversion: NOT RUN (two missing prerequisites)

1. The original "gratitude import" input and repeatable steps are not in the repository, the linked spec, plan or
   this document (`provider_hardening.md` only names the workflow and session `iuxohtji2`; searched again today).
   The 2026-10-27 request to James for the path got no recorded answer. I did not read the real session archive to
   reverse-engineer it, did not invent a filter trigger and did not replay blocked source text.
2. The filter was a MiMo ending, and the MiMo allowance is exhausted (check 1).
No notice, compaction or recovery claim is made.

### Check 4 — native Claude/Codex recovery ownership

- **Part 1, Claude max-output boundary: native recovery observed with an explicit small cap; default-cap escalation and
  terminal context overflow not reached.** Instance `cw3zhm6ue`, haiku, project setting
  `CLAUDE_CODE_MAX_OUTPUT_TOKENS=1024` (a test precondition, not the default). Native session metadata
  (`e2812378-f0cb-4c34-a805-2cb51ba01461`): four consecutive `max_tokens` endings (1,024 output tokens each, 05:31:07.9,
  05:31:14.4, 05:31:20.8, 05:31:27.3) with three native continuation user messages between them (183 characters each,
  Claude Code's own), then a terminal `error=max_output_tokens`. Harness added nothing: request count stayed 1, the log
  has only my own `sendInput` (`autoContinuation: false`), no compaction, steer or continuation line for the instance
  during or in the 60 s after, and the transcript got "The provider ended this turn with an error. Your message and the
  work above are kept." So a terminal output-limit error did not acquire another Harness continue. A default-cap run
  (instance `ch95djl10`, no env cap) ended by itself with `end_turn` at 9,693 output tokens, so the default 8k-to-64k
  escalation could not be provoked on demand; a Claude terminal context-overflow error was not reached either (the
  2026-10-04 run only saw Claude's own silent compaction at about 96%).
- **Part 2, Codex goal across compaction; Stop pauses it: PASS.** Instance `x3qpfp8dy`, thread
  `01a1c3fe-7d23-7253-825a-1edead5ca338`, model `gpt-5.6-sol`. Two large filler turns first (each triggered a
  `self-managed` compaction), then a prompt asking for `create_goal` (sixty paragraphs, one per turn). Codex compacted
  itself inside that turn (started 05:48:23.616, completed 05:48:29.219, "Thread compacted by Codex app-server"), and
  Codex then started 20 turns by itself (first 05:48:29.236, last 05:49:13.283, each logged "Following a turn Codex
  started by itself"). Stop (`interruptInstance`) at 05:49:14.236 logged "Paused the Codex thread goal after a stop" at
  05:49:14.238, the transcript got "Paused the Codex goal so it does not restart the work by itself. Send a message to
  continue." then "Stopped. Ready for your next message.", and the thread log shows no turn or send in the 60 s after
  (instance `idle`, request count 3 = my three sends, so no Harness-originated prompt competed). The same Stop behaviour
  without compaction was seen on instance `xdxw2a9qg` (14 native next turns, pause at 05:36:04.800, 65 s of silence).
  Manual compaction while a goal turn runs is refused by Harness ("Busy: compaction is available once the current turn
  finishes."), which is expected and was left alone.
- **Part 3, native retry notice: NOT RUN.** No rate-limit rejection or 5xx occurred and neither can be provoked on demand.

### Targeted automated checks run this session

`npm run test:quiet -- <10 spec files>` (content-filter ending/recovery, delegated task liveness, generation budget
selection and scoping, prompt timeout policy, native model limits, reasoning collapse, turn-ending classifier):
exit 0, 10 files, 144 tests passed.

### Deferred live checks

Each is a genuine external prerequisite; none can be run by an agent today.

#### Deferred check: Hardened startup inside granted roots on the installed app
Steps: from James's own Terminal or the installed app (not an agent shell), start a hardened OpenCode instance in a
workspace whose `opencode.json` sets a smaller output cap; confirm it starts under Seatbelt, that the private config
probe uses the granted roots and keeps the cap and context, and that the cap shows in the first turn's budget log.
Expected: starts inside the sandbox with the cap retained, or fails with a safe startup error and never an unsandboxed
fallback. Why deferred: the agent shell cannot apply a Seatbelt policy (`sandbox_apply: Operation not permitted`), so
startup always refuses before the probes run.

#### Deferred check: MiMo ordinary completion and capped endings, including the paused clause, re-run with allowance
Steps: with the Xiaomi Token Plan allowance available again, run check 1 steps 1-3 (ordinary bounded task, then a
genuine output-ceiling task) in a disposable root orchestrated session, then repeat a capped ending with orchestration
paused or in a managed loop without manually pausing mid-turn. Expected: ordinary completion sends no continuation; a
capped ending is `max_output`, at most two automatic prompts, then the exhausted notice; a paused or loop-managed ending
shows the notice with no Harness prompt. Why deferred: the account allowance is exhausted (`quota exhausted` from the bare
CLI too), which is outside the agent's control.

#### Deferred check: Source filtering with native model conversion
Steps: as written in check 3. Expected: as written in check 3. Why deferred: James must supply the original
file-processing workflow (input and repeatable steps) for the "gratitude import", and the MiMo allowance must be available.

#### Deferred check: Delegation four-hour ceiling and execute-tool lease
Steps: (a) a foreground child that stays continuously active for more than four hours, confirming the parent is ended at
the four-hour absolute ceiling; (b) a parent-level execute tool (not a Task) that stays silent for more than 60 minutes,
confirming it expires at the ordinary lease with no four-hour lease. Expected: as the check 2 expected text. Why deferred:
each needs a multi-hour unattended provider run; the timer arithmetic is covered by the deterministic specs only.

#### Deferred check: Claude default-cap output escalation and terminal context overflow
Steps: in disposable Claude work with no output-cap override, reach a real max-output ending and observe the native
escalation, then drive a context to a terminal overflow error; confirm Harness adds no compact or continue. Expected:
native recovery owns it, with no competing Harness prompt. Why deferred: haiku ended a very long request on its own at
9,693 tokens, and filling a context to a terminal error needs a model and cost the live accounts do not allow on demand.

#### Deferred check: Native retry notice
Steps: when a native Claude or Codex retry happens (a rate-limit rejection or server error mid-turn), confirm a safe retry
notice and continued activity with no competing Harness continuation. Expected: as in check 4 step 3. Why deferred:
cannot be provoked on demand.

### Cleanup

All ten disposable instances terminated (`listInstances` returned 0), the dev app closed over CDP (port 9605 and the
static server on 4605 no longer answer), `/tmp/aio-lt-queue-b6e56d90*` removed, the eight OpenCode sessions and two Claude
project folders this run created removed. Two small Codex threads remain in Codex's own store. No setting was changed.
The register gained LT-1067 (worktree edit, not committed by me).


## Evidence run — 2026-12-09 (queue item f0182ba8)

James's recorded decision for this run (stopped using MiMo on 30 November): the MiMo-only checks, 1 (MiMo ordinary and capped endings) and 3 (source filtering), are dropped; the other open checks are run. Check 1 step 4 (hardened startup) is not MiMo-specific, so it was run. Times are UTC.

Dev copy: `dev-app.js start --needs claude,codex,opencode` put it on the test Mac (`ct-test-mac`), port 9806, data folder `/tmp/aio-lt-queue-f0182ba8` there, tree `d951d8d2e`; extended to 8 hours. Focus emulation on before every evaluation. Installed OpenCode on that Mac (nvm node 24 install), `opencode/big-pickle` for the free-model cases. Only IDs, timestamps, statuses, token counts and short notices are recorded.

### Check 1 step 4 — hardened startup with a smaller explicit cap: PASS (first time it could run)

The earlier runs on this Mac failed because the agent shell cannot apply Seatbelt. On the test Mac the copy's own processes can (`sandbox-exec` works there), so the check ran.

- Hardened OpenCode instance `i1ywjz7pi` (`opencode/big-pickle`, workspace with a project `opencode.json` capping that model's output at 2048): `BaseCliAdapter: Spawning CLI under Seatbelt hardened mode` (`adapter: opencode-acp`, `writableRootCount: 12`, granted roots include the workspace and the OpenCode state folders) at 10:34:22Z, instance `idle` with a real pid, no startup error. A bounded prompt returned `READY` (ACP `end_turn`, `completed / provider_completed`).
- Cap and context retained, read from the running process, not source: hardened instance `i464x81tw` (`xiaomi-token-plan-ams/mimo-v2.6-pro`, workspace cap 2048, context 1,000,000; no turn was sent, so no MiMo allowance was used) started under Seatbelt, and the private config overlay on its `opencode acp` process (extracted from `OPENCODE_CONFIG_CONTENT` only; nothing else from the environment was read) carried `limit: { input: 140000, context: 1000000, output: 2048 }` and `options.max_completion_tokens: 2048`. So the smaller explicit cap was kept (not raised to 32000) and the probe-derived input ceiling was applied. The probe that produced the `input` figure runs with the same writable roots (`readOpenCodeEffectiveBudgetConfig` passes `writableRoots`, `opencode-adapter-factory.ts` line 202), so it ran inside the sandbox.
- The jail is real: in hardened instance `i70czu1gj` a shell write inside the workspace succeeded and `touch` of a path outside the granted roots returned `Operation not permitted`; the file does not exist afterwards.
- No unsandboxed fallback was needed or started. The earlier "safe refusal" evidence (2026-10-27, 2026-11-10) still describes the agent-shell case.

### Check 2 — execute tool that stays silent: PASS (expires at the ordinary 60-minute lease, no four-hour lease)

Instance `iqg384b63` (`opencode/big-pickle`, YOLO, root, no loop). The model ran a direct `bash` `sleep 4500` (no Task). OpenCode's own shell timeout killed the first attempt after 120 s (10:44:21); the model retried with a longer timeout at 10:44:25. Harness notice at 10:49:25: "sleep 4500; echo SLEPT has been running for 300s with no update." At **11:44:25, exactly 60 minutes after the last tool activity**, the turn ended: transcript "The provider ended this turn with an error. Your message and the work above are kept.", tool result `User aborted the command`, `Instance error` with `recoverableKind: acp-prompt-timeout`, instance `idle`, request count 1. No continuation or respawn followed in the next 20+ minutes (the LT-1067 repeat seen after a delegated-task expiry did not occur for this execute-tool case).

## Evidence run — 2026-12-09, resumed part (queue item f0182ba8)

Same test Mac copy as the section above (port 9806, tree `d951d8d2e`, extended to 03:08 so a four-hour case could finish), OpenCode 1.19.x with `opencode/big-pickle`, Claude Code 2.1.339 with `claude-haiku-5-5`. Focus emulation on before every evaluation. Times UTC. Only IDs, timestamps, statuses, token counts and short notices are recorded; no task text, thinking or credentials. Small receipts (not durable, they live in the item's worktree `_scratch/ph-lt-20261209/receipts/`): `ceiling-lifecycle.txt`, `claude-ws{E,F,G}-native-rows.txt`, `retry-standin-requests.log`.

Scope decision (James, 2026-12-09): checks 1 steps 1-3 (MiMo ordinary and capped endings) and 3 (source filtering) are dropped because he stopped using MiMo. Their 2026-10-27 passing evidence for check 1 stays as the last real MiMo proof. The four-hour case and the Claude and retry cases below were started in the first part of this run and finished here.

### Check 2 — four-hour absolute ceiling: PASS (cut-off is correct); notice wording wrong, filed as LT-1272

Instance `iak52y0sy` (root, YOLO, no loop). Parent session `ses_da59d6cfbffeQhmIVmFJjDGMaL`, Task call started 10:39:17Z, child `ses_da59d27bfffe7LXY9OgPdtyhfU`. The child ran one `bash` command printing a tick every 55 s (290 ticks planned, about 4.4 hours). The parent's Task call ended at 14:39:15.844Z (3 h 59 m 58 s after the Task call's recorded start, so the ceiling is four hours counted from slightly before that timestamp; I did not trace where the adapter takes its start time), and the parent turn went `busy` to `idle` at 14:39:15.838Z. The child's own record shows tick 262 at 14:38:42Z, 33 seconds before the cut-off, so the child was still producing output: this was the absolute ceiling, not inactivity. Transcript: tool result "Task cancelled", `Instance error … recoverableKind: acp-prompt-timeout`, request count 1. The instance stayed `idle` for the 2.5 hours until I terminated it (no lifecycle transitions after 14:39:15), so the LT-1067 respawn and repeat delegation did not recur for this case.
Continuous child progress therefore did not exceed four hours. The user-facing notice said "The delegated task stopped showing any activity before its time ran out", which is false here: [LT-1272](livetest-remediation-register.md#lt-1272) (same text was used for inactivity and ceiling expiry; `createRequestTimeout` set `parentSilent` for both). **Fixed 2026-12-10 after verification round 1:** a ceiling expiry whose child was heard from inside the last inactivity window now ends as `delegated_time_limit` with the notice "The delegated task was still working when it reached its time limit, so Harness stopped waiting for it. The child task may still be running."; inactivity expiry keeps the old wording. Evidence is deterministic: the new adapter test runs the real timeout path with a child active until the ceiling and asserts `delegatedTimeLimit` and the new ending; the full quiet suite (56,419 tests) and `npm run checks` pass. The four-hour live run was not repeated.

### Check 2 — execute tool silent for 60 minutes: second PASS

Instance `iqg384b63` was sent the same `sleep 4500` prompt a second time at 14:39:15.850Z. Harness ended the turn at 15:39:20.67Z (60 minutes 5 seconds later), `Instance error … recoverableKind: acp-prompt-timeout`, instance `idle`. No four-hour lease for an execute tool, same as the 11:44 result in the section above.

### Check 4 part 1 — Claude max-output boundary and terminal context overflow: PASS

- **Default-cap max-output ending (no override; the process environment had no `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, no project setting).** Instance `cqp5x2ulv`, haiku, no tools, asked to write every number word from 1 to 15000. Claude's own session record: assistant message 17:19:18.408Z `stop_reason=max_tokens` at 128,000 output tokens; Claude Code then added its own continuation user message (183 characters) at 17:19:18.449Z and the continuation ended `end_turn` (25,763 tokens) at 17:20:33.243Z. Harness: request count 1 (my single send), one `sendInput` line, no compaction, steer or continuation, only the generic "No output for 64-72s" silence notices (the CLI writes a message at the end, not as it streams). So the native escalation owned the recovery and Harness added nothing. (An earlier instance, `cyag2mena`, asked for a script and stopped on a permission prompt; I terminated it and re-asked with no tools.)
- **Terminal context-overflow error.** Instance `ci7a2aoll`, haiku, project setting `DISABLE_AUTO_COMPACT=1` (test precondition so Claude could not compact its way out; the real window is about 1,000,000 tokens, the `[BUDGET_GATE]` line reports `contextTotal: 1000000`). Seven filler turns were accepted (153,316 characters each, reply "OK"; native input totals 173,450, 296,816, 420,084, 543,352, 666,620, and about 790,000 and 913,000 for the last two, read from the meter and the gate line's `turnTokens: 913160`). The eighth request at 17:30:56Z drew the native error `Prompt is too long` (`invalid_request`, 17:30:58.120Z). Harness logged `[BUDGET_GATE] high context on user input — letting CLI handle` (fill 91%), showed "The provider could not fit this request into its context window. Your message and the work above are kept. Reduce the context before resuming.", and for the next 67 seconds (to 17:32:05Z) logged no compaction, no continuation and no send; the instance stayed `idle`, request count 8 (all mine). A terminal context error did not acquire another Harness compact or continue.

### Check 4 part 3 — native retry: Claude PASS for "no competing Harness continuation" (scripted server stand-in); Harness shows no retry notice for Claude; Codex notice still deferred

A real overloaded response could not be provoked, so I pointed a disposable Claude project at a 40-line local stand-in server (`ANTHROPIC_BASE_URL=http://127.0.0.1:18765`, a placeholder API key, project settings only) that answered the first two streaming `claude-haiku-5-5` requests with HTTP 529 `overloaded_error` and then streamed "READY". The CLI is the real installed one; the server is a scripted stand-in, so this is not a provider result. Instance `ctuxx90a2`: stand-in log 17:34:12.665Z 529, 17:34:12.798Z 529, 17:34:13.374Z 200 (three requests for one prompt). Claude's own session record carries a `system` row `api_error` `source=request_retry`, `status 529`, `retryAttempt 1`, `maxRetries 10`, `retryInMs 566`. The reply "READY" arrived, request count stayed 1, and no Harness continuation, compaction or extra send appeared. A first run on the same setup gave the same result (three requests, two 529).
The transcript shows no retry notice for Claude: Harness has no handling of Claude's `api_error` retry rows (`grep` of `src/` finds none). The completed plan's retry-notice claim is for Codex only ("Codex native retry produces safe notices"), so this is an observation, not a failure of this check as designed; recorded as a follow-up in the handover.

### Cleanup

All instances terminated (`listInstances` returned 0), the stand-in server stopped by its pid (command line checked first), the disposable workspaces, Claude project folders and OpenCode sessions this run created removed from the test Mac, the dev app stopped (port 9806 no longer answers). No setting was changed. The register gained LT-1272 (worktree edit, not committed by me).

### Deferred live check

#### Formerly deferred, now passed on 2026-12-10 (see the 2026-12-10 evidence run below): Codex native retry notice
Steps: when a Codex turn hits a native retry (a stream disconnect or server error mid-turn), confirm Harness shows its safe retry notice, the turn carries on, and no competing Harness continuation starts. Expected: as in check 4 step 3 for Codex. Why deferred: neither a real Codex retry nor a safe way to inject one exists today. A stand-in server like the Claude one needs a Responses-API stub plus a custom provider in Harness's managed Codex home, which no per-project control offers; the Claude half is done above.

## Evidence run — 2026-12-10 (queue item f0182ba8, resumed after capability repair 86c6a507)

The one deferred check, "Codex native retry notice", was parked because no safe way existed to make Codex hit a native retry. The repair (`electronAPI.liveTestCodexStandIn`, live-test copy only; plan `capability-86c6a507-8c54-4e8d-83e4-0a474fbbab9d_plan_completed.md`) is in this item's worktree, so the original check was rerun.

Dev copy: `dev-app.js start --port 9807 --data /tmp/aio-lt-queue-f0182ba8 --needs codex` put it on the test Mac (`ct-test-mac`), tree `14157a7de`, started 04:46Z. Focus emulation on before every evaluation (`document.hidden=false`); `typeof electronAPI.liveTestCodexStandIn` was `function`; zero instances at start. Times UTC. The stand-in is a loopback Responses-API server inside the copy; Codex is the real installed CLI, so this proves Harness's handling of a native Codex retry, not a real OpenAI failure. Only IDs, timestamps, counts and short notices recorded; the app log slice is quoted from `/tmp/aio-lt-queue-f0182ba8/logs/app.log` on the test Mac.

### Check 4 step 3 — Codex native retry notice: PASS

- **Run 1, two cut streams.** `liveTestCodexStandIn({action:'start', dropStreams:2})` gave instance `xt521exqx` (port 52651). One `sendInput` at 04:52:36Z. Stand-in `status` afterwards: `requests: 3, dropped: 2, completed: 1`. Transcript, in order: my user message, then two system rows "Codex is retrying a temporary provider failure. Work is preserved." (`metadata.source = codex-native-retry`, `willRetry = true`), then the assistant reply "Stand-in reply from the live-test provider." Instance `idle`, request count 1 (mine only). App log: `Retrying error notification from app-server` warnings with `willRetry: true` at 04:52:36.866Z and 04:52:37.101Z, `Provider turn completed` (`classifierReason: completed`) at 04:52:37.639Z. The only `sendInput called` line for the instance is mine (`autoContinuation: false`); no compaction, steer or continuation line followed (log read to 04:54Z, a further 90 s).
- **Run 2, ten cut streams (terminal side).** Instance `x0rznkhon` (port 52751). Stand-in `status`: `requests: 6, dropped: 6, completed: 0`. Transcript: five retry notices, then "Codex stopped retrying the provider failure. Work is preserved." (`willRetry = false`), then "Codex couldn't finish this request. … Your message and the work above are kept." Request count 1, idle, and again the only send in the log is mine. So Harness added no competing prompt when Codex gave up either.
- Side observation, not in this check's scope: each stand-in session also showed "A tool server didn't start for this Codex session: stripe/comtech", from the test Mac's own Codex tool-server list; the stand-in session runs no tools. Not filed.

### Cleanup

Both stand-in sessions removed with `{action:'remove'}` (both `success: true`), `listInstances` returned 0, no `codex-stand-in-*` folders left in the data folder, dev app stopped (`stopped the Harness copy on port 9807`; port no longer answers). No setting changed. No defect reproduced, so no register row added.

> Plan Queue parked work: `queue/2026-10-02-provider-hardening-e56d90` — 7 commit(s), reason: needs-james.
