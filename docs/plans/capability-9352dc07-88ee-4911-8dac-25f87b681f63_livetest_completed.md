# Livetest: per-run thinking level A/B split

Plan: [capability-9352dc07-88ee-4911-8dac-25f87b681f63_plan.md](capability-9352dc07-88ee-4911-8dac-25f87b681f63_plan.md)
Remediation flow: reproduced defects go in `docs/plans/livetest-remediation-register.md` (reserve with `node scripts/next-lt-id.mjs --reserve`); see AGENTS.md Live-Test Deferral.
Prerequisites: a Harness build that contains commit 339d21c9c (the running app already advertises `effort`); a Claude account with usage left that is allowed for automation.

## Check: set a thinking level per queue run, with two runs active at once

Steps:
1. Start two disposable Plan Queue runs (for example two `planQueueLiveTestFixtureStart` runs in a live-test copy, or two real runs in different folders).
2. On run A call `plan_queue_control` set-routing with `workers: [{provider:"claude", model:"sonnet", effort:"low"}]`, `verifiers` as saved, `step_up: {provider:"claude", model:"claude-opus-5-5", effort:"high"}`. On run B set the same routing with `effort` omitted on the worker.
3. Read each run back with `plan_queue_status`.
4. Let each run spawn a worker and check the spawned session's thinking level in the session view.

Expected result: run A reports `claude / sonnet (thinking: low)` with step-up `claude / claude-opus-5-5 (thinking: high)`; run B reports no thinking suffix for its worker; the two workers run at different levels at the same time.

Why deferred: needs signed-in provider accounts and real worker spawns (usage cost). The isolated dev app has only the excluded SUAS Claude login, so this cannot run in the dev-app copy. Unit tests cover routing, validation, spawn mapping and read-back.

## Evidence run — 2026-12-11 (queue livetest worker)

Build: this item's worktree (contains 339d21c9c), dev copy on the test Mac (`ct-test-mac`), port 9569, data `/tmp/aio-lt-queue-ac019ab2`; started 02:20 UTC and stopped after the check. Focus emulation was on for every CDP call.

**Account limit (read this first).** James's answer allowed an automation-allowed Claude account for two short sessions. The copy only has the test Mac's own Claude login, which the copy itself reports as the SUAS account (the one excluded from automation). I could not sign a ClaudeAdapt account into the copy: a sign-in there is an interactive terminal login on the test Mac, and Claude keeps its login in the keychain, which SSH cannot reach. So no real Claude account was used for the thinking-level proof; step 4 below used a scripted stand-in `claude`, labelled as such. Nothing here is a provider result.

**Mistake to disclose.** Before the stand-in was in place, I started run A (and later run B) believing that setting the copy's SUAS login to "manual only" would keep workers off it. It did not. A copy with only the original (legacy) account skips the automation policy on purpose (`provider-account-routing-service.ts`, the `legacyOnly` branch: "Pre-pools behaviour, byte for byte"), so this is a trap for copies, not a product defect, and no register entry was filed. The queue placed each worker on that login (`account_route_resolved … profileId legacy`, origin `automation`). Run A's worker lived about 10 seconds (3 tool calls) before I paused the run; run B's worker was stopped within about 2 seconds of the pause. That is a brief, unplanned use of the excluded login. The copy's own policy for that account was changed (copy only, since stopped); the real app's settings were untouched. Both runs were then kept paused until the stand-in was installed.

### Steps 1 to 3: set and read back per run (real tool route)
Two disposable runs from `planQueueLiveTestFixtureStart` (small workload, worker `claude`/`sonnet`, checker `codex`). Run A (`013d3b57…`) was started with `reasoningEffort: low` on the worker and step-up `claude-opus-5-5` `high`; run B (`eb59e08a…`) with no effort on the worker, same step-up. Each was then set through the copy's own `plan_queue_control` set-routing (spoken to the copy's tool bridge as the copy's session, accepted both times) with the exact payloads in the check (A: worker `effort: "low"`; B: worker `effort` omitted; both step-up `effort: "high"`). Read back with the copy's `plan_queue_status`, both runs paused:
- A: `routing.workers` = `claude / sonnet (thinking: low)`, `stepUp` = `claude / claude-opus-5-5 (thinking: high)`.
- B: `routing.workers` = `claude / sonnet` (no thinking suffix), `stepUp` = `claude / claude-opus-5-5 (thinking: high)`.
Result: PASS, matches the expected result.

### Step 4: two workers at different levels at the same time (scripted stand-in)
A variant of `scripts/remote-checks/claude-limit-stand-in.js` that also logs the values of `--model`, `--effort` and `--resume` was installed at the copy's `live-test-overrides/claude` (the app's own live-test hook; "work" mode, 90 seconds per turn). Both runs were resumed together at 02:32:30 UTC. Both workers were busy at the same time (checked every 6 seconds for 36 seconds). Launch lines the stand-in logged, mapped to runs by the process's `AI_ORCHESTRATOR_INSTANCE_ID` and the run item's `workerInstanceId`:
- run A worker `cg6sg2v9f` (pid 91108): `--model sonnet --effort low`; session list shows reasoning effort `low`.
- run B worker `c7kulzdz0` (pid 91092): `--model sonnet --effort high`; session list shows reasoning effort `high`.
Run B has no chosen level, so its worker takes the app default for Claude, `high` (`resolveSpawnReasoningEffort`: unset means app default, `null` means send no flag). So "no thinking suffix" in the read-back means "app default", and here that is `high`. The app log shows `Live-test Claude stand-in in use; the real CLI will not run for this session` for both. Result: PASS for the Harness side (choice carried to each spawn and shown in the session view, two levels at once). Not proven: that the real Claude CLI behaves differently at the two levels; that is the CLI's own behaviour and needed a real account.

### Cleanup
Both runs cancelled, both fixtures removed (`planQueueLiveTestFixtureList()` empty), the parent session terminated (no sessions left), the stand-in, its log and the helper script deleted, the copy stopped (port 9569 no longer answers). No automations or settings in the real app were touched.

> Closure history: `capability-9352dc07-88ee-4911-8dac-25f87b681f63_livetest_history_d62c35f1c91f033a7708d7862b7d68977c29f730a2af270a4a0ed0216a186abd_completed.md`.
