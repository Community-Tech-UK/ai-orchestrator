# Five Plan Queue defects from 10 December: live checks

Prerequisites: a test copy built from a commit that contains the fixes. Start it with `dev-app.js` (`docs/plans/livetest-campaign-runbook.md` section 3) and drive it over its debugging port. The checks below use a throwaway repository on the test computer, as the 10 December run did (`/tmp/pq-scratch`).

Plan: [2026-12-13-plan-queue-dec10-defects_plan_completed.md](2026-12-13-plan-queue-dec10-defects_plan_completed.md). Defect write-ups: LT-1277, LT-1278, LT-1282, LT-1286 and LT-1289 in the [standing register](livetest-remediation-register.md).
Remediation flow: read [campaign runbook](livetest-campaign-runbook.md); record a reproduced defect in the [standing register](livetest-remediation-register.md) with a number from `node scripts/next-lt-id.mjs --reserve` and a matching section in an active follow-up plan. Never append requirements to a completed plan. Per-check results stay here. Rename this document `_livetest_completed.md` only after every check passes with evidence.

## Checks

1. **LT-1282: one model's spent weekly allowance stops only that model.**
   Steps: on a computer whose Claude sign-in shows "Weekly (all models)" below 100% and one model's own weekly window at 100%, start a one-plan run with workers on another Claude model, then one with workers on the spent model.
   Expected: the first job starts at once. The second waits with "Waiting for usage" until that model's window resets.
   Why deferred: needs a real account whose figures show one spent model window, which can't be arranged on demand.
   > Passed (2026-12-15): see Evidence run 2026-12-15, check 1 (figures set through the new live-test quota control, not a real account's; the run and the wait are the real queue code).

2. **LT-1277: an automatic checker skips a signed-out provider.**
   Steps: on a computer where Copilot is installed but not signed in and another checker is signed in, start a one-plan run with `relax_settings: true` and automatic checkers.
   Expected: the job is checked and lands with a checker other than Copilot. The app log shows `Plan queue checker passed over: no account can start a session there` for Copilot, with the sign-in reason. No `verifier-unreliable` set-aside.
   Why deferred: needs a test copy on a computer with a signed-out Copilot.
   > Passed (2026-12-14): see Evidence run 2026-12-14, check 2.

3. **LT-1286: a quit during a Codex worker's first turn doesn't set the job aside.**
   Steps: start a run with two Codex workers. While both are still on their first turn, quit the test copy normally, then relaunch it. Do this three times.
   Expected: after every relaunch both jobs carry on as `working` (or `fixing`). None is set aside with "worker failed to start: Codex app-server runtime closed".
   Why deferred: needs repeated quits and relaunches of a test copy with real Codex workers.
   > Passed (2026-12-14): see Evidence run 2026-12-14, check 3.

4. **LT-1278: a job waiting for usage isn't called "Paused".**
   Steps: run a job whose worker provider has no usage left, then look at the Plan Queue page. Pause another job by hand.
   Expected: the first job's row says "Waiting for usage · next try HH:MM", and the run summary counts it as waiting for usage, not Paused. The hand-paused job still says "Paused".
   Why deferred: needs a provider with no usage left and the rendered page.
   > Passed (2026-12-14): see Evidence run 2026-12-14, check 4.

5. **LT-1289: a moved job records the model it really started on.**
   Steps: let a job wait two hours for usage so it moves to another provider (or seed a job whose saved move names Codex in a run whose worker model is a Claude model), then read `plan_queue_status` with `evidence: true`.
   Expected: the `session-start` record names the Codex model or no model, never the Claude model.
   Why deferred: needs a real move, or a seeded move in a test copy.
   > Passed (2026-12-14): see Evidence run 2026-12-14, check 5 (move shortened by backdating the wait's start; the move and start record are the real code).

## Evidence run 2026-12-14

Plan Queue live-check worker, dev app on the test Mac (`ct-test-mac`), port 9569, data `/tmp/aio-lt-queue-cf5b8c78`, tree `647f2808…` (HEAD `800845386`, which contains the five fixes). Driven over CDP with focus emulation on (`document.hidden` false). Throwaway repository `/tmp/pq-scratch-cf5b8c78` and queue fixtures; both, the data folder and the copy are gone (`dev-app.js status` lists no copy; `ls` of both folders fails). Settings after the runs: `providersExcludedFromAutomation` `[]` and autonomy `trusted`, as at the start. The copy's `getStartupCapabilities` on that Mac: Claude, Codex, Antigravity, Cursor ready; Copilot "isn't signed in".

### Check 1 (LT-1282): not run, still deferred

Claude figures on this account (`quotaGetAll`, 14 Dec 13:19 UTC): "Weekly (all models)" 16%, "Weekly (Fable)" 0%, credits row. No model window is spent and none can be spent on demand. Tried the nearest controlled route: a scripted stand-in `claude` (never a provider result) in the copy's `live-test-overrides` emitting `rate_limit_event` for `seven_day` (68%) and `seven_day_opus` (100%, status `allowed_warning`, so no limit hold). The session received the events (its notice read "close to its weekly allowance"), but `quotaGetAll` stayed unchanged for 6 s after each of two sends. Cause, read from source: `attachAccountTelemetryBridge` (`provider-runtime-service.ts:82`) only feeds a snapshot when the session has an account-pool route (`options.accountRoute`), and this copy has no signed-in pool account; making one needs a real sign-in. The usage figures themselves come from the real Anthropic endpoint (`claude-usage-endpoint-probe.ts:61`, fixed URL), which cannot be pointed elsewhere. The unit tests for the 10 December figures stay the only evidence. A capability gap is reported for the missing seam.

### Check 2 (LT-1277): PASS

Run `58193772-fadc-4683-8a10-e3682c0355c7`: ordinary Claude parent, `planQueueStart` with `config.relaxSettings: true`, routing left automatic, one plan. Exclusion list `[]` (relaxed). App log, 13:04 UTC, twice (checker chosen when the run started, and again when the worker finished):

- `Plan queue checker passed over: no account can start a session there` `{provider: copilot, reason: 'Copilot account "Existing Copilot account" is not signed in on this device. Sign in for this profile from Settings › GitHub Copilot Accounts.'}`
- `Plan queue verifier selected` `{workerProvider: claude, provider: codex, model: gpt-5.6-terra}`

Job events: `session-start` worker Claude `opus[1m]`, `session-start` checker Codex `gpt-5.6-terra`, `verifier-verdict-receipt` PASS round 1, then `landing > landed`. Run `completed`; the job is `landed`; no `verifier-unreliable`, no park.

### Check 3 (LT-1286): PASS, three quits

Each cycle: a Claude parent, two fixture runs (one job each) with Codex workers, Cursor checkers, `long` workload; waited until both jobs had a `session-start` and no `worker-claim` (first turn); quit by `Browser.close` on the copy's browser socket (log: `Cleanup complete`, `incompletePhaseCount: 0` on the last one); reopened; read after about 45 s.

| Cycle | Quit (UTC) | After relaunch |
| --- | --- | --- |
| 1 (`e76724bb`, `3d2d2e39`) | 13:21:34 | both `restart-resume` then new `session-start`, state `working` |
| 2 (`533287d4`, `555aa957`) | 13:23:37 | same (the copy did not reopen by itself because the reopen request is used once; I started it again with `dev-app.js start` on the same data folder) |
| 3 (`694870ec`, `f8de1634`) | 13:32:42 | same, reopened by itself |

`grep -c "worker failed to start"` on the copy's `app.log` after all three: 0. No job was parked.

### Check 4 (LT-1278): PASS

Waiting job: fixture run `f2ad1764…` (worker Claude `opus[1m]` only, checker Cursor). A scripted stand-in `claude` (never a provider result) first reported a rejected limit on a Claude session with a reset about 5 hours ahead, which put an `opus[1m]` limit in the copy's own ledger (`provider_limit_events`), so the job's start waited: note `Waiting for usage: claude (opus[1m]) has no usage left until 14 Dec, 18:09. Next try at 13:16.` Hand-paused job: fixture run `990edd79…` (Codex worker), `planQueueControl` `pause`. Plan Queue page (`/plan-queue`), text read from the DOM at 13:13 UTC:

- paused run summary: `1 document1 Paused`; its row `pq-item-state`: `Paused`
- waiting run summary: `1 document1 Waiting for usage (next try 13:16)`; its row `pq-item-state`: `Waiting for usage · next try 13:16`

Page also read `Paused · 1 document waiting to resume` for the paused run and `Running` for the waiting one. Screenshot (top of page only): `_scratch/lt/check4-plan-queue-page.png` in the worktree.

### Check 5 (LT-1289): PASS (seeded wait age)

Same run `f2ad1764…`. To avoid waiting two hours, the `usage-wait-began` row's `at` for that job was moved 9,000,000 ms (2.5 hours) earlier in the copy's `loop-mode.db`; everything after that is the real code. At the next try (13:16:57): `usage-moved` "Moved from claude to codex after waiting for usage", `usage-wait` `waitedMs 9302887`, note `Moving to another provider: claude had no usage for two hours, so this is starting on codex.`, then `session-start` `{"role":"worker","provider":"codex","model":null}`. The run's own worker model is still Claude (`workerProvider claude`, `workerModel opus[1m]`, routing `claude/opus[1m]`), so the record names no model instead of the Claude one. Read from the copy's `plan_queue_item_events`, which is the same record `plan_queue_status` with `evidence: true` serves; the status tool in this session talks to the installed app, not the test copy, so it was not used.

### Left open

Check 1 only. Nothing here needs James; it needs a Claude account whose figures show one spent model window, or a test seam that can set a Claude quota snapshot.

## Evidence run 2026-12-15

Plan Queue live-check worker (resumed after the capability repair landed). Dev app on the test Mac (`ct-test-mac`), port 9569, data `/tmp/aio-lt-queue-cf5b8c78`, tree `a29f3ebf…` (worktree HEAD `616c856f6`, which contains the `liveTestQuotaSnapshot` control and the five fixes). The first start landed on the Windows PC (no AI tool installed there), so it was stopped and restarted with `--mac --remote-only`. Driven over CDP with focus emulation on (`document.hidden` false). All times UTC, 14 Dec 2026. The copy's own capabilities: Claude, Codex, Antigravity, Cursor ready; Copilot not signed in.

### Check 1 (LT-1282): PASS (figures from the live-test control)

Figures. Before: `quotaGetAll` Claude "Weekly (all models)" 17%, "Weekly (Fable)" 0%. `electronAPI.liveTestQuotaSnapshot({action:'set', usage:{seven_day:{utilization:68, resets_at:+48h}, limits:[{kind:'weekly_scoped', percent:100, resets_at:+50h, scope:{model:{display_name:'Fable'}}}]}})` answered `pinned: true`; `quotaGetAll` then read "Weekly (all models)" 68/100 (reset 16 Dec 22:12) and "Weekly (Fable)" 100/100 (reset 17 Dec 00:12). The pin held for the whole check (`status` `pinned: true` at 22:16 and 22:24). The header pill read `CL 68%`. These are the figures the control sets, not a real account's reading.

Runs (throwaway fixture repositories made by `planQueueLiveTestFixtureStart`, Cursor checker, `small` workload, ordinary Claude parent):

- Run `ac4b9f08` (worker `opus[1m]`, not the spent model), from the copy's `plan_queue_item_events`: `queued` 22:13:53, `preparing` 22:13:53, `session-start` worker `claude` `opus[1m]` 22:13:54, then checked and `landed` 22:14:43. Started within one second, with the Fable window already spent.
- Run `202dc6b9` (worker `claude-fable-5-2`, the spent model), started 22:16:14: `preparing`, then back to `queued` at 22:16:25 with `usage-wait-began`, note `Waiting for usage: claude (claude-fable-5-2) has no usage left until 17 Dec, 00:12. Next try at 22:21.` The reset named is the Fable window's own (the all-models window resets 16 Dec 22:12). Tries at 22:24:19 and 22:29:24 gave the same answer; no `session-start` in between. Plan Queue page, text read from the DOM at 22:17: row `Waiting for usage · next try 22:21`, run summary `1 document1 Waiting for usage (next try 22:21)`.
- Run `a4706d31` (worker `opus[1m]`), started 22:17:08 while the Fable job was waiting: it stayed `queued` with no note until 22:24:19, because the test Mac's load was 25 to 33 on 10 processors and the queue holds new starts while a computer is overloaded (not related to Fable; the Fable job was held back by its usage wait either way). Once load allowed it, `session-start` `claude` `opus[1m]` 22:24:20 and it landed 22:25:10, while the Fable job tried again at the same second and kept waiting (`Next try at 22:29`).

Release. `liveTestQuotaSnapshot({action:'clear'})` at 22:30:57 gave `pinned: false` and a real refresh: "Weekly (all models)" 18%, "Weekly (Fable)" 0%. At the next try (22:34:29) the Fable job's `usage-wait` closed (`waitedMs 1085478`), `session-start` `claude` `claude-fable-5-2` at 22:34:30, and it landed at 22:35:31. So the wait lasted exactly as long as the Fable window showed spent. The window's own reset (about 50 hours away) was not waited for; the clear stands in for it.

Cleanup: three fixtures removed (`planQueueLiveTestFixtureList` empty), parent session terminated, pin cleared (`pinned: false`), `dev-app.js stop --port 9569` (status lists no copy on either computer). The data folder is under `/tmp` on the test Mac; the copy was stopped, no `shell` is available afterwards to remove it.

### Left open

Nothing. All five checks carry a pass. Check 1 rests on the live-test quota control (`liveTestQuotaSnapshot`), so a real account whose usage shows one spent model window has still not been observed.
