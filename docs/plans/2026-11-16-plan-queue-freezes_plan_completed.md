# Stop the Plan Queue freezing the app

## Status

- **State:** items 1–6 implemented and verified 16 Nov 2026 (item 6 in a smaller form, see below). V1–V3 pass. V4 needs a rebuilt and restarted installed app and a day of use: deferred to the livetest document (V4 under Verification).
- **Done:** checks-summary index (migration 58) and rewritten read; one waiting status per parked job; announcements merged per run and built once; phone listener uses the ready-built run; lease timer reads live campaign leases once per pass; process-tree listing makes one `pgrep` call per tree level.
- **Decisions:** item 4 keeps the phone listener running without a phone (its item states drive the "needs an answer" push). Item 6's async rewrite was dropped (58 synchronous callers); see item 6. A waiting status is compared with what the store would keep, so a job carrying recovery receipts is not rewritten every pass either.
- **Evidence:** V1 on a fresh copy of the live database: `checksSummary` 0.4–0.5 ms on the largest runs (was 1.3–3.1 s), `listRunSnapshots(50)` 15 ms (was up to 751 ms). V3 on the Windows PC with the live database (every running run paused first): migration 58 applied, parked job `c016c329…` written once then unchanged for over four minutes (live app: every ~20 s), no main-process stall, pushes reach the window with the run. Full suite 49,812 passed; `npm run checks` green.
- **Open:** none beyond V4. Two independent reviews passed (the first's three minor points were fixed and rechecked).

## Why the app freezes

James reported heavy beachballing on 16 Nov 2026. The app's own logs (`userData/logs/app.log*`, 14 Nov 12:09 to 16 Nov 08:54, about 44 hours) record:

- 780 main-process freezes ("Main process event loop stall detected"), about 47 minutes in total: 437 of 1–3 s, 328 of 3–10 s, 15 over 10 s, the worst 22.3 s.
- 22 "Renderer heartbeat stalled" reports (the visible beachball, 10–24 s each). Every one sits on top of a main-process freeze, so the window is waiting on the main process, as it was on 9 Nov.
- Slow request handlers ("IPC handler blocked the main event loop") add up to only ~65 s, so last week's causes (fixed in [the 9 Nov plan](2026-11-09-session-switch-freezes_plan_completed.md)) are not what is happening now.

The app already records a 30 s CPU profile when freezes repeat (`src/main/runtime/main-process-stall-profiler.ts`). The five newest are in `userData/diagnostics/main-stall-profiles/` (15 Nov 22:59 to 16 Nov 08:37). Busy time below is how long the main thread was running JavaScript inside the 30 s window:

| Profile | Busy | Plan Queue run summary | Browser lease timer |
|---|---|---|---|
| 15 Nov 22:59 | 16.1 s | 12.8 s (79%) | 1.5 s |
| 15 Nov 23:36 | 21.1 s | 15.9 s (75%) | 2.5 s |
| 16 Nov 00:06 | 24.4 s | 20.7 s (85%) | – |
| 16 Nov 00:22 | 21.6 s | 18.0 s (83%) | – |
| 16 Nov 08:37 | 21.3 s | 19.8 s (93%) | 0.6 s |

Almost all of the Plan Queue time is one SQLite read, `PlanQueueHistoryStore.checksSummary()`.

### Cause 1: the checks summary rereads the whole queue history for every job

- Every `PlanQueueCoordinator.save()` (`src/main/plan-queue/plan-queue-coordinator.ts:383`) calls `announce()`, which emits `state-changed`.
- Two listeners each rebuild the whole run with `getRunDto()` (`plan-queue-coordinator.ts:447`): the panel push in `src/main/ipc/handlers/plan-queue-handlers.ts:29` and the phone gateway in `src/main/mobile-gateway/mobile-gateway-plan-queue-source.ts:58`. The phone listener does the work even when no phone is connected.
- `getRunDto()` calls `checksSummary(runId)` (`src/main/plan-queue/plan-queue-history-store.ts:128`), which wraps `PLAN_QUEUE_CHECK_SUMMARIES_SQL` (line 96) in an outer `WHERE run_id = ?`. SQLite pushes that filter in, then for each job in the run scans all of `plan_queue_item_events` (no index on `reason`) and runs `json_each` on each match.
- On James's data (`userData/loop-mode/loop-mode.db`: 121,669 events, 849 of them `checklist-run`) this took 1.32 s for the running 152-job run and 2.84 s for the largest (332-job) run, measured read-only with the sqlite3 command line. Each save therefore costs two of these.
- Tested on a copy: a partial index on `reason = 'checklist-run'` plus starting the join from the events (`CROSS JOIN`) gives the same answer (293 runs, 119 jobs) in 2.6 ms. Without the index the reordered query takes 10 ms, but that grows with the history.
- `listRunSnapshots()` (`src/main/plan-queue/plan-queue-store.ts:235`) uses the same SQL for every run and was seen at up to 751 ms (`plan-queue:list`).

### Cause 2: one parked job is rewritten every few seconds

- Job `c016c329…` (in the running 152-job run) is parked `needs-setup` and linked to two capability repairs, one per missing setup step. That is a valid state.
- `PlanQueueCapabilityService.reconcile()` (`src/main/plan-queue/plan-queue-capability-service.ts:148`) runs on every queue pass and calls `publishWaitingStatus()` once per repair. Each call writes its own wording into the job's `detail` if it differs (line 171). The two repairs have different wording, so they overwrite each other on every pass.
- Watched live on 16 Nov: the job's `updated_at` changed at 08:57:16, 08:57:35, 08:57:56 and 08:58:15, flipping between "A genuine human boundary remains…" and "The owning session must explicitly authorise repairs…". Every flip is a `save()`, so two slow summaries (cause 1) plus a push of the whole 152-job run to the window.
- The 08:37 profile shows this path directly: `reconcile → publishWaitingStatus → save → announce` held 16.8 s of 30 s.

### Cause 3: smaller main-thread costs found on the way

- **Browser lease timer.** `BrowserCampaignRuntime.renewLeases()` (`src/main/browser-gateway/browser-campaign-runtime.ts:248`) runs every minute and calls `listGrants()` once for every campaign the store has ever held. `rlm.db` holds 1,271 campaigns (1,266 expired) and 24,156 grants, of which 85 are live. 0.6–2.5 s per profile.
- **Stopping a session.** `killProcessGroup()` (`src/main/cli/adapters/base-cli-process-utils.ts:66`) lists descendants with one blocking `spawnSync('pgrep')` per process in the tree, each allowed 2 s. 1.4 s in the 00:06 profile while Plan Queue sessions were being closed.
- **Panel pushes.** Each announcement sends the whole run (152 jobs) to the window, and nothing merges announcements that come in a burst.

Not worth changing now: `vcs:get-status` (274 slow calls, 36 s in total, ~130 ms each; mostly the cost of starting four `git` processes) and `provider-account:list` (87 calls, 15 s).

## Goals

1. A Plan Queue job change costs milliseconds of main-thread time, however large the run or its history.
2. Nothing rewrites a job whose content has not really changed.
3. A burst of queue changes produces one summary rebuild and one window push per run, not one per change.
4. The minute timer and session shutdown do not block the main thread for long.

## Part A: the two big causes

1. **Fast checks summary.** Add a migration `0NN_plan_queue_checklist_event_index` at the next free loop-store version (58 on 16 Nov: `loop-schema.ts` uses up to 56, `plan-queue-capability-migration.ts` 57, and 46–49 are reserved in `PLAN_QUEUE_RESERVED_MIGRATIONS`; recheck, because the Linear plan is adding migrations) creating `CREATE INDEX IF NOT EXISTS idx_queue_events_checklist ON plan_queue_item_events(reason) WHERE reason = 'checklist-run'`. Rewrite `checksSummary(runId)` to start from the checklist events and filter `items.run_id = ?` inside, forcing the order with `CROSS JOIN` as tested. Keep the `CASE … ELSE '{}'` guard around `json_each`, because other events' `detail_head` is not always JSON. Keep `PLAN_QUEUE_CHECK_SUMMARIES_SQL` for `listRunSnapshots()`, but make it start from the indexed events too, and check its plan with `EXPLAIN QUERY PLAN`.
   - Could break: counts must match exactly, including a check run whose members span several runs (each run counts it once). Existing tests in `plan-queue-history-store.spec.ts` and `plan-queue-store.spec.ts` cover the counting; add one for a multi-run check and one asserting the plan uses the index.
2. **One status per parked job.** Change `publishWaitingStatus()` so it works per job, not per repair: gather every waiting repair linked to the job, build one `detail` from them in a stable order (repair `created_at`, then id), and save only if it differs. With one repair the wording must stay exactly as today. With two or more, list each repair's status line under the existing "Original check still open." wording, one line per repair plan.
   - Could break: the panel and phone show `detail`; the multi-repair wording is new. Add a test in `plan-queue-capability-service.spec.ts` with two repairs on one job that runs `reconcile()` twice and asserts the second pass makes no save.

## Part B: one summary per change burst

3. **Build the run once per announcement and merge bursts.** In `PlanQueueCoordinator.announce()`, collect run ids and emit once per run on the next turn of the event loop (`setImmediate`), reusing the existing `quietly()` bookkeeping. Emit a ready-built `PlanQueueRunDto` with the event so the two listeners stop calling `getRunDto()` themselves. The renderer only reads `event.run` (`src/renderer/app/core/state/plan-queue.store.ts:321`), so dropping per-item ids is safe; keep `itemId` only if a listener needs it (none does today).
   - Could break: tests that expect `state-changed` synchronously after `save()`. `_whenSettledForTesting()` and the coordinator test helpers must flush the pending announcements; update the helpers, not the assertions.
4. **Phone gateway does nothing without a phone.** `createLivePlanQueueSource().subscribe` should take the ready-built run from the event (item 3) and skip the projection when the gateway has no connected client, if the gateway can tell it that. Check `mobile-gateway-plan-queue-handlers.ts` for when `subscribe` is called before deciding.
   - Decided: the listener now takes the ready-built run, so it does no database reads. It still projects the run without a connected phone, because `MobileGatewayPlanQueueHandlers` uses the item states it sees to send the "needs an answer" push notification to a phone that is not connected. The projection is a plain copy of the run's fields.

## Part C: smaller causes

5. **Lease timer looks only at live campaign grants.** Replace the per-campaign `listGrants()` loop in `renewLeases()` with one query for live grants whose `requested_by` starts with `campaign:`, grouped by campaign in memory, then apply the existing renew or revoke rules to the campaigns that have any. A campaign with no live grant needs no work today either (the loop already `continue`s).
   - Covered by `browser-campaign-runtime.spec.ts`; add a test with many expired campaigns asserting one grant query per pass.
6. **(Optional) Stop listing descendants with blocking calls.** Make the descendant listing asynchronous (`execFile('pgrep')`), listed before the group signal as now, so a CLI's shell commands are still found before they are re-parented. `killProcessGroup()` is synchronous today; this needs its callers in `base-cli-adapter.ts` traced and changed in the same step. If that turns out larger than expected, record the reason here and drop the item rather than add a parallel path.
   - Decided: dropped the async rewrite. `killProcessGroup()` has 58 call sites in 16 files, several of which use its true/false result straight away, so it would have changed every adapter's stop path. Instead the listing asks `pgrep -P` for a whole level of the tree at once (it takes a comma-separated list on macOS and Linux), so stopping a session costs one blocking call per tree level (usually two or three) rather than one per process. Covered by `base-cli-process-utils.spec.ts` (one call per level) and the real-process tree test.

## Verification

- **V1 Timings on real data.** Rerun `_scratch/beachball-2026-11-16/` timing on a fresh read-only copy of `loop-mode.db` with the migration applied: `checksSummary` for the largest run under 20 ms, `listRunSnapshots(50)` under 50 ms.
- **V2 Tests.** Targeted specs for each item, then `npm run checks` and `npm run test:quiet`.
- **V3 Dev app with a big queue.** Start the dev app with `dev-app.js` and a copy of James's `loop-mode.db`, let the queue pass run for five minutes, and confirm: no "Main process event loop stall detected" above 1 s caused by the queue, and the parked job's `updated_at` stops changing.
- **V4 Installed app:** deferred, see [the live checks](2026-11-16-plan-queue-freezes_plan_livetest.md).

## Until the fix ships

The single biggest trigger is the 152-job run that is currently running, together with the parked job flipping between its two repairs. Dealing with either of the two setup repairs for the parked job should cut the freezes straight away; pausing the run alone does not stop the flipping, because the queue pass refreshes waiting statuses whatever the run's state.
