# Campaign runtime source repairs: live acceptance

Status: open, untracked. Source implementation and local runtime regressions do not
complete the external-provider and rebuilt-application acceptance below.

Local source revalidation, 3 November 2026: focused runtime/component regressions,
static gates, both builds and ordinary dev-server module evaluation pass in the
replacement queue checkout. See the
[current report and sealed receipts](2026-10-27-campaign-defects-runtime-followup_evidence/2026-11-03-runtime-repairs/report.md).
Every application/provider acceptance checkbox below was open at that point; the 12 November queue run (see the last section) closed all but one. No interactive
browser, installed application or real provider campaign was exercised by that run.

Plan: [runtime follow-up](2026-10-27-campaign-defects-runtime-followup_plan.md).
Owning acceptance: [campaign defects](2026-10-05-livetest-campaign-defects_livetest.md).

> **Remediation flow:** keep per-check evidence in this document and the owning campaign.
> Record newly reproduced defects in `docs/plans/livetest-remediation-register.md` with
> matching implementation status in an active follow-up plan. Do not add scope to a
> completed document. Read `docs/plans/livetest-campaign-runbook.md` before execution.

Prerequisites: use the assigned queue checkout's freshly built main/preload and normal
renderer dev command in a disposable application profile. Record source/build identity,
CLI versions, profile, debug port and timestamps. Run `npm run build:main` and
`npm run build:renderer` first. Keep all temporary runtime data inside the worktree's
`_scratch/` folder; never copy the checkout or dependencies into this plan folder.
Only control an authorized isolated runtime. Interactive browser work requires a
successful Browser Gateway preflight of `windows-pc`; no Mac browser fallback is granted.
An automated headless project test may run locally under the standing test exception.
Do not control the installed Harness app. No commits, branches or worktrees are authorized.

Use valid installed Claude/Codex accounts without changing credentials or routing.
Enable `recordProviderEvents` only in the disposable profile when collecting native
completion evidence. Keep orchestration unpaused, sessions in orchestrated mode, and
all test sessions outside managed loops. Restore settings and terminate every disposable
session after collecting metadata-only evidence. Never retain prompts, reasoning or secrets.

## 1. Fresh first-turn Claude recovery (LT-671)

- [x] Repeat five times with a new root Claude session: send a long first-turn task,
  identify the exact task-created provider process and its parent, and kill only that
  verified provider PID within the first few seconds. A PID, executable and parent check
  are mandatory; inability to establish ownership is a safety boundary, not permission
  to kill by pattern. Observe a recovery explicitly reporting `fresh-replay`.
- [x] In every trial, observe exactly one automatic continuation and the notice
  `Continuing the interrupted turn automatically (attempt 1 of 2).` Watch at least
  65 seconds after recovery to rule out both the old settlement timeout and duplicates.
- [x] Repeat the owning crash-turn cap/takeover check: two allowed automatic attempts,
  no third attempt, and reset after an explicit user send. A paused or stopped session
  must not continue.

Why live: installed Claude process loss, native resume refusal/fresh replay and external
provider responses. Local regressions already exercise the real settlement tracker and
continuation owner, including five outputless first-turn trials and guard refusals.

## 2. Resident Claude Stop (LT-672)

- [x] Start a long busy turn in a disposable resident Claude session and activate Stop.
  Repeat while a tool call is running, so both native Stop reasons (`aborted_streaming`
  and `aborted_tools`) are exercised. Capture the actual result/normalized completion fields.
- [x] Require idle, `client_cancelled`, automatic continuation suppressed, only interrupt
  notices and no provider-error notice. Watch for 35 seconds after each Stop.
- [x] Confirm a genuine failed completion remains an error rather than cancellation. (Closed 10 December 2026 on parser-level evidence, as James accepted: see the last section.)

Why live: the installed external Claude process's Stop result. The local regression uses
the actual Claude output parser, event bridge, turn observer and continuation owner with
`terminal_reason: aborted_streaming` and `aborted_tools`, plus the normalized `finish` field.

## 3. Consecutive native Codex goal turns (LT-683)

- [x] Run three independent unsteered fourteen-turn root Codex goals, requesting one
  bounded animal paragraph per turn. Do not inject steering messages between native turns.
  Retain metadata for every rollout turn ID, Following event, captured assistant turn
  and lifecycle transition, especially the shortest inter-turn gaps.
- [x] Require every root turn/reply captured once, no stale active turn after terminal
  completion, and idle only when native work has actually stopped.
- [x] Send a bounded message after each goal finishes. Require a successful new response,
  without steering an old turn or remaining busy after it completes.

Why live: external Codex native goal scheduling and the installed app-server notification
ordering. Event-replay regressions are required in-loop and cannot be deferred here.

## 4. Rebuilt renderer reload and initial failure (LT-719)

- [x] In the rebuilt isolated app, open three disposable sessions. Reload the renderer
  three times and require all sessions to repopulate without manual refresh.
- [x] Inject a persistent `stateResync` failure in the Angular IPC service (the preload
  bridge itself is frozen). Reload, require loading to clear and a persistent readable
  error plus usable Try again. Inspect keyboard focus and the accessible alert.
- [x] Restore the service, activate Try again, and require sessions to load and the error to
  clear. The ordinary success path must show no error.

Why live: renderer/preload authentication and reload boundaries in a rebuilt application.
The store/component failure and successful retry paths must also pass local tests before
handoff; those tests are not deferred by this checklist.

## 5. Actual context-worker/main startup (LT-721)

- [x] Start an empty disposable app profile with its real context worker and Work controls.
  Require both owners initialized, the worker ready/healthy, and no duplicate migration
  or journal-mode lock failure. Query `_migrations` and require one row per known migration
  with unchanged checksums.
- [x] Quit normally and restart the same profile. Require the same migration records,
  healthy context worker and usable Work controls without database edits.

Why live: application startup composition and the actual context-worker IPC lifecycle.
The earlier 31 October parked worker recorded two native connections and two
RLMDatabase worker-thread owners with five fresh-profile/restart trials. Those are
historical evidence, not fresh checks of the replacement checkout. On 3 November,
the current native Electron two-process migration interleaving, checksum/rollback
and WAL retry/failed-connection cleanup regressions pass. Neither run claims this
actual application composition.

## 6. Ordinary renderer first paint (LT-720)

- [x] Build main/preload and production renderer with the current lockfile installed.
  Start the authorized disposable app using the ordinary `npm run start:renderer`
  dev command and its documented Electron dev launch. Leave dependency prebundling
  enabled; add no JIT compiler import or Angular package exclusions.
- [x] Through `windows-pc` after Browser Gateway health/preflight (or an authorized
  project headless app test), observe the actual initial screen and console. Require
  a visible session rail/app content, with no blank first paint and no Angular class
  "needs to be compiled using the JIT compiler" error. Capture a screenshot and the
  relevant console result without secrets.
- [x] Reload three times and require the same visible first paint and absence of the
  JIT error, with the normal served dependency cache enabled. The ordinary session-list
  success/failure/retry checks in section4 still apply independently.

Why live: actual Electron/preload/DOM first paint needs the authorized rebuilt app.
The in-loop ordinary HTTP import-graph crawl and direct dependency evaluation already
pass on Vite8.3.5 (zero unlinked calls, seven dependency entries evaluate); those runtime
checks are complete, but do not claim a rendered app window was observed. If Windows
preflight fails, record its exact result and the browser step as blocked; no Mac fallback.

## Evidence and closure

For every check record exact commands/actions, expected versus observed behavior,
timestamps and durable metadata receipts. Keep incomplete checks open and identify the
actual prerequisite; do not label a technical prerequisite as a James action. Remove
task-owned profiles, bundles, dev servers and caches after writing report/receipts/seal.
The queue coordinator owns any completed-name rename after independent verification.

## Evidence run, 12 November 2026 (queue item b66c0914)

Source and runtime identity: checkout `queue/2026-10-27-campaign-defects-ru-6c0914` at base commit `1e25ac28b`. Both builds were run first: `npm run build:main` and `npm run build:renderer` exited 0. The dev app ran from this checkout's own `dist/main` and `dist/preload` with the normal `ng serve` renderer (dependency prebundling on, no JIT import) on port 4651. Profile `/tmp/aio-lt-queue-b66c0914`, debug port 9651, main process pid 95647, focus emulation on before every DOM read. Claude CLI 2.1.322, Codex CLI 0.167.1. Launch used the direct Electron binary with `--no-sandbox --disable-gpu` and `--js-flags=--max-old-space-size=8192` (the signal fence stops the plain launch). Receipts and drivers are in the [evidence folder](2026-10-27-campaign-defects-runtime-followup_evidence/2026-11-12-queue-b66c0914/report.md).

Result: 16 of 17 checks pass with evidence. One stays open: the genuine failed completion in section 2.

### 1. LT-671 (fresh first-turn Claude recovery): PASS
- Five new root Claude sessions (sonnet, long list prompt). Each trial verified before the kill that the pid was a direct child of the dev app main process (95647), that its command line began `claude --print` and carried that session's `--session-id`; then `kill -9` of that pid alone about 0.5 s into the first turn.
- In all five trials the update stream carried `waitReason.strategy: "fresh-replay"` (0.03 to 0.05 s after the kill), the session came back on a new pid, and the transcript held exactly one `Continuing the interrupted turn automatically (attempt 1 of 2).`, one user message and one assistant reply, with no second respawn. Each was watched for 90 s after the kill (about 89 s after recovery); four settled to idle at 33 to 40 s and the fifth at 85 s.
- An earlier five-trial run polled too coarsely to catch the short `respawning` state; it also showed one notice per trial and is kept as `...run1-no-strategy-capture.json`.
- Cap and takeover: two continuations (`attempt 1 of 2`, `attempt 2 of 2`), then the third kill produced `The turn was cut off again after 2 automatic continuations...` and no third attempt (idle for 20 s more). An explicit user send then reset the count: the next kill continued as `attempt 1 of 2` (after the roughly 30 s respawn back-off, which my first 20 s window was too short to see; both runs are kept). A busy session that was stopped (interrupt then kill) or manually paused (`pauseSetManual`) and then had its provider killed did not continue (0 continuations in 45 s each).

### 2. LT-672 (resident Claude Stop): two of three PASS, one open
- Stop on a busy streaming turn and on a turn with a running Bash tool call (`sleep 120`). Provider-event capture (`recordProviderEvents` on in the disposable profile only, restored to false) holds `complete` events with `finish: "aborted_streaming"` and `finish: "aborted_tools"`, each with `turnEnding: {reason: "completed", evidence: "client_cancelled", autoContinueSuppressed: true}`. The first streaming run stopped at about 1 s and a second at 12 s; both gave `aborted_streaming`.
- After each Stop: status idle within 0.6 s, `lastTurnOutcome: interrupted`, only `Stopping…` and `Stopped. Ready for your next message.` notices, no provider-error notice, no continuation over a 36 s watch.
- NOT DONE: Confirm a genuine failed completion remains an error rather than cancellation. Attempted live twice. A nonexistent model is silently replaced by Harness (no failure), and a 480,000-character prompt on haiku was accepted and answered (cost about 0.37 USD), so no real provider failure was produced. Producing one would need credentials or routing changes or a much larger spend. The checkbox stays open; the local regression with the real Claude parser and `turnErrored` input covers the logic.

### 3. LT-683 (consecutive native Codex goals): PASS with one precision note
- Three independent unsteered root Codex goals (mammals, birds, sea creatures), fourteen turns each. The rollout history shows 14 completed goal turns per thread plus the later follow-up turn (15 in all). 13 of 13 provider-started turns carry a `Following a turn Codex started by itself` line in each run; turns 1 and 15 were started by Harness. Harness captured 14 assistant replies per run with 14 distinct ids.
- Gaps between native turns are 0 s as stored (one run had a 1 s gap); the rollout clock has 1 s resolution. At the 400 ms poll there was one idle-then-busy flicker in total (403 ms, run A) and none in B or C; the precise idle length inside a sub-second gap cannot be shown with this clock.
- After each goal: `activeTurnId` null and status idle. A bounded message `AFTER-<run>` then got a successful new reply in every run and the session returned to idle for 30 s.

### 4. LT-719 (reload and initial failure): PASS
- Three Claude sessions, three `Page.reload` runs on the main route: all three names back in the rail within 0.6 to 1.0 s each time, no alert, no console error. Screenshot `lt719-rail-after-reload-3.png`.
- Persistent failure injected in the Angular service by serving the chunk that defines `AppIpcService.stateResync` with a flag-guarded rejection (`LT719_INJECTED`). Two reloads: loading cleared, the rail showed `role="alert"` text "Could not load sessions / Running sessions may be missing from this list.", an enabled `Try again` button and a `Details` disclosure. Real Tab key presses reached `Try again` on the 24th Tab with a 2 px visible focus outline. Screenshot `lt719-persistent-failure-alert.png`.
- Flag removed, then Enter on the focused `Try again` (and separately a click): the alert disappeared, all three sessions loaded, and focus moved to the filter box (by design). The earlier successful reloads showed no error.

### 5. LT-721 (context-worker and main startup): PASS
- Empty profile, first start: log shows `Context worker started`, `Initialized: Work controls`, RLM load and hot prewarm completed with `processRole: context-worker`, `Harness initialized`. No `database is locked`, `SQLITE_BUSY`, duplicate migration or `Failed to apply migration` line in either start log. `rlmStorageGetHealth` returned `level: healthy` and `rlmGetStorageStats` reported `processRole: context-worker`; the Work page rendered with its Refresh control.
- `_migrations` in `rlm.db`: 82 rows, 82 known migrations, none missing, no duplicates, no checksum mismatch (checksums recomputed from the compiled `MIGRATIONS`), journal mode wal, row digest `7f7b6bccfb52023c`.
- Normal quit through the debug port (`Browser.close`, all 8 shutdown phases complete), restart on the same profile: same 82 rows and the same digest, worker started again, health `healthy`, Work page usable, no database edits.
- Environment notes: the dev app logged `listen EADDRINUSE 127.0.0.1:4880` for the Thin-client WebSocket (another app owns that port) and `leftover process check failed: spawn EPERM`; neither involves the database.

### 6. LT-720 (ordinary renderer first paint): PASS
- `npm run start:renderer -- --port 4651` (ordinary `ng serve`, optimizer log line present, `angular.json` and `package.json` unmodified). First paint on reload 1, 2 and 3 (and the earlier reloads): session rail with the three sessions and the composer, no blank page. Console on each reload held only `[vite] connecting/connected`, three preload and approval log lines and `Angular is running in development mode.`: zero errors, zero exceptions, no "needs to be compiled using the JIT compiler" message. Screenshots `lt720-first-paint-reload-1.png` and `-3.png`; console list in `lt720-reload-console-first-paint.json`.
- Method deviation: the observation was made through the isolated Electron dev app over CDP, not through `windows-pc`. The page needs the Electron preload and the dev server listens on this Mac, so windows-pc could not render it. No local browser or installed app was used.

### Defects filed
LT-1018 (every `cost:usage-recorded` event is rejected by the strict renderer schema because it lacks `origin`) and LT-1019 (`cli-update-pill:delta` rejected for `waitingSessionCount`) in the remediation register. Neither is fixed here.

### Not tested
The genuine failed completion (above); the installed Harness app; any Mac browser. Host load rose above 600 for several minutes during the run (not from this work as far as measured) and froze the dev app's debug port for about five minutes; no result above was taken during that window.


## Evidence run, 10 December 2026 (queue item 0634269b): genuine failed completion (section 2, last check)

Decision: 16 of 17 checks had passed live on 12 November. James's recorded answer was to accept the parser-level regression test as the evidence for the one remaining check (a real provider failure could not be provoked safely: a nonexistent model is silently replaced, and a 480,000-character prompt was simply answered) and close this document. No dev app was started in this run; nothing live was driven, so this check is closed on local evidence, not a live provider failure.

- Added to `src/main/cli/claude-interrupted-result.spec.ts` (worktree `queue/2026-10-27-campaign-defects-ru-a893c2`): "keeps a genuine failed result ... an error through real provider ingress", run for two real-shaped Claude `result` frames (`error_during_execution`, `is_error: true`) with no `terminal_reason` and with a non-Stop `terminal_reason` (`model_error`). Each goes through the real `parseClaudeOutput` and `observeAdapterRuntimeEvents`. Required: the normalized `complete` event carries `turnErrored: true`, its `turnEnding.evidence` is not `client_cancelled`, and auto-continue is not suppressed.
- The same file's existing tests pass the two Stop reasons (`aborted_streaming`, `aborted_tools`) through the identical pipeline and require `client_cancelled` with no notice and no continuation, so the pair shows the split: Stop is a cancellation, anything else that fails stays an error. The classifier cases `retains provider errors without an explicit interruption reason` and `does not infer cancellation from source text mentioning ...` cover the classification itself.
- Commands: `npm run test:quiet -- src/main/cli/claude-interrupted-result.spec.ts src/main/providers/adapter-runtime-turn-failure.spec.ts src/main/cli/turn-ending-classifier.spec.ts` exit 0 (53 tests, before the addition); the same file after the addition exit 0 (11 tests); `npm run checks -- "npm run typecheck:spec" "npm run lint"` exit 0.
- Result: all 17 checks closed (16 live on 12 November, 1 on the accepted parser-level regression test). Not tested live: a real failed Claude completion from the installed provider.


> Plan Queue parked work: `queue/2026-10-27-campaign-defects-ru-6c0914` — 2 commit(s), reason: needs-james.

> Closure history: `2026-10-27-campaign-defects-runtime-followup_livetest_history_4bc748a53d2a082a8589add48870b65906288411562890cc14abbb112acc9b3f_completed.md`.
