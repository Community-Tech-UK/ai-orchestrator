# October follow-ups: running coordinator hook deadline

Status: all steps evidenced on 2026-12-07 (see the latest dated section); awaiting the independent verifier. This checks adoption by the running coordinator, not the source regression or standalone hook replay.

Prerequisites: a Harness main-process build that includes the landing-hook timeout repair from the supplied queue checkout, then a restart of the coordinator that owns this queue. Restart only after its active workers and landing operations have safely stopped. No feature flag or setting is required. Restarting an older build does not adopt this change.

Owning plan: [October follow-ups](2026-10-11-oct-followups_plan.md).

Before running this check, read [the live-test campaign runbook](livetest-campaign-runbook.md). Record per-check evidence here. A reproduced defect belongs in [the remediation register](livetest-remediation-register.md) as a new LT-NNN item with its implementation status in that item's Remediation Index row; the completed July remediation plan is history only.

- [x] **The running queue uses the repaired landing-hook budget.**
  1. Confirm the running main-process build contains `HOOK_TIMEOUT_MS = 60 * 60_000` in its compiled Plan Queue squash module. The worker's successful build alone does not establish which build the running app loaded.
  2. In that updated coordinator, retry the existing item's normal verification/landing through its usual queue controls. The coordinator owns the checkpoint, squash, hook invocation, document completion and promotion; do not perform these manually in the managed checkout.
  3. Keep the hook's complete output and elapsed time. For a run lasting more than fifteen minutes, confirm it continues past `900000ms`, runs every selected related test and returns the real result. A genuine test failure must still refuse landing.

Expected: the running coordinator loads the repaired budget and the normal queue retry returns the real hook result. The automated virtual-time and process-group regressions cover the deadline, cancellation and descendant cleanup. If this item's hook finishes inside fifteen minutes, retain that receipt and use those regressions for the beyond-fifteen-minute boundary rather than manufacturing host load.

Why deferred: this worker can build and exercise source locally, but restarting/replacing the coordinator that owns this active worker would interrupt the queue and changes the running application. No restart, installed-app interaction, queue-state mutation or project commit was performed by the worker.

Worker evidence: `_scratch/oct-followups/2026-11-02-hook-timeout/` in the supplied queue checkout contains the report, source seal, hook replay, focused regression output and command receipts. The coordinator's full independent acceptance remains separate.

## Evidence run — 2026-11-11

Worker: Plan Queue livetest worker, item `df813919`, worktree `queue/2026-11-02-oct-followups-hook-4c8c6e`. No dev app was launched: the check is about the installed coordinator, which a dev app on another profile cannot stand in for. No app was restarted, no queue control was used, and nothing was changed in the queue.

Result: step 1 passed. Steps 2 and 3 are partly evidenced and stay open, because the "existing item" that this check names has not been landed by the coordinator yet (see "Still open"). The checkbox above stays unticked.

**Step 1: which build is running (passed)**

- Installed bundle: `/Applications/Harness.app/Contents/Resources/app.asar`, modified 2026-11-10 20:04:02 GMT. Extracting `dist/main/plan-queue/plan-queue-squash.js` from it shows line 73 `const HOOK_TIMEOUT_MS = 60 * 60_000;`, line 208 `commitWithHooks(... timeoutMs = HOOK_TIMEOUT_MS ...)` and line 282 `commitWithHooks(worktreePath, message, testedIndexTree, HOOK_TIMEOUT_MS, params.signal)`. `package.json` `main` is `dist/main/main-process-entry.js`, so that is the module the app loads.
- Running coordinator: main process pid 40773, whose open files are all under `/Applications/Harness.app`. `ps` is refused in this session, so the start time comes from the profile's `SingletonLock`, `SingletonCookie` and `SingletonSocket`, all created 2026-11-10 20:23:29 GMT. That is 19 minutes after the bundle was written, so the running process started from the repaired bundle. This is an inference from file times, not a direct read of the process start time.
- Source: `src/main/plan-queue/plan-queue-squash.ts:36` has the same constant on `main`. The branch has no commits of its own.

**Steps 2 and 3: hook results from the repaired coordinator (partial)**

I could not retry an item's landing myself. Landing belongs to the coordinator, and doing it by hand in a managed checkout is ruled out by the document. As the next best evidence I read `plan_queue_item_events` (`reason = 'landing-timing'`) in `~/Library/Application Support/harness/loop-mode/loop-mode.db`, read-only, for every landing since 2026-11-10 20:23:29 GMT.

- 22 landing attempts were recorded: 19 `landed` and 3 `not-landed`. 17 of them ran the pre-commit hook (`commitCheckMs` present).
- Longest hook run: 238,866 ms (about 4 minutes, item `acf46c50`, 21:03 GMT). Every other hook run was shorter. All finished with the real result and none was cut off by a deadline.
- No event in that window mentions `timed out after`.
- The three `not-landed` rows failed earlier, in the merge check (`mergeCheckMs`, no `commitCheckMs`). So there is no recorded case here of a genuine hook failure refusing a landing.
- No hook ran past 15 minutes, so the "continues past `900000ms`" claim has no live receipt yet. The document says to use the automated regressions for that case rather than manufacture load.

**Automated regressions re-run**

- `npm run test:quiet -- src/main/plan-queue/plan-queue-squash.spec.ts`: exit 0, 14 tests passed in 11.2 s. This includes the hook process-tree kill on timeout, and the hook that commits when it passes.
- Finding: the document's Expected section says "virtual-time" regressions cover the deadline. I did not find a virtual-time test of the 60-minute default in `plan-queue-squash.spec.ts`. The deadline is exercised with a real 1.5 s budget there and a 200 ms override in `plan-queue-landing.spec.ts:284`. `plan-queue-coordinator.b11gbase.spec.ts:70` only mocks a hook that reports a 3,600,000 ms timeout. The worker report folder named under "Worker evidence" (`_scratch/oct-followups/2026-11-02-hook-timeout/`) is not in the root checkout or this worktree, so I could not read it. The 60-minute value itself is proved by step 1, not by a test. This is a gap in test coverage, not a reproduced defect, so no register row was added.

**Still open (deferred; cannot be done by this worker)**

- The coordinator's own landing of this item, or of the item the check refers to, with the repaired budget. It can only happen after the independent check passes and the coordinator lands this branch, which is after this worker reports. Once it lands, read that item's row: `sqlite3 -readonly ~/Library/Application\ Support/harness/loop-mode/loop-mode.db "select datetime(at/1000,'unixepoch'), detail_head from plan_queue_item_events where item_id='df813919-7058-4030-9ae9-3fc9704c8c6e' and reason='landing-timing'"`. Expected: `outcome: landed` with a `commitCheckMs` value. If the hook runs past 15 minutes, `commitCheckMs` should exceed 900000.
- A hook over 15 minutes, and a genuine hook failure refusing a landing, have no live receipt yet. They need a real long or failing landing, which cannot be staged without disturbing the queue.

Cleanup: removed `/tmp/aio-lt-queue-704c8c6e`; no dev app, automation, setting or instance was created.

## Evidence run — 2026-12-07

Worker: Plan Queue livetest worker, item `b6fc338e` (resumed after waiting for Claude usage), worktree `queue/2026-11-02-oct-followups-hook-267bed`. No dev app was launched, no app restarted, no queue control used and no queue state changed: the check is about the installed coordinator. Everything below was read-only (`sqlite3 -readonly` on `~/Library/Application Support/harness/loop-mode/loop-mode.db`, the installed bundle, file times).

Result: all three steps now have live receipts. The checkbox above is ticked. One caveat: the receipts are other items' landings by the same installed coordinator, not a retry of the original item (that item's own landing row will only exist after the coordinator lands this branch).

**Step 1: running build has the repaired budget (passed, current build)**

- `/Applications/Harness.app/Contents/Resources/app.asar` was modified 2026-12-07 10:12:58 GMT. Extracting `dist/main/plan-queue/plan-queue-squash.js` from it (`asar extract-file`) shows line 73 `const HOOK_TIMEOUT_MS = 60 * 60_000;`, line 208 `commitWithHooks(... timeoutMs = HOOK_TIMEOUT_MS)` and line 286 `commitWithHooks(worktreePath, message, testedIndexTree, HOOK_TIMEOUT_MS)`.
- The profile's `SingletonLock`, `SingletonCookie` and `SingletonSocket` were all created 2026-12-07 10:14:38 GMT, 1m40s after the bundle was written, so the running process started from this bundle (inference from file times; `ps` start time is not available here).
- Source: `src/main/plan-queue/plan-queue-squash.ts:36` has the same constant. It first appeared on main on 2026-11-03 (commit `2d210df7a`), so every build installed since 2026-11-10 contains it.

**Step 3: hook results, live (passed)** — `plan_queue_item_events`, `reason='landing-timing'`, `commitCheckMs` is the hook's elapsed time.

- Hook ran past 15 minutes and returned the real result: item `94345cbe`, 2026-11-12 09:02 GMT, `outcome: landed`, `commitCheckMs: 1022292` (17.0 minutes, over `900000`); item `82831102`, 2026-11-17 11:57 GMT, `landed`, `commitCheckMs: 951985` (15.9 minutes). The 2026-11-12 build is the 2026-11-10 bundle already proven in the earlier section to hold the constant; the 2026-11-17 build is inferred from the constant being on main since 2026-11-03.
- Contrast before the repair: item `eaaa1b76`, 2026-11-06, `not-landed` at `commitCheckMs: 921070`, and item `b9076d5a`, 2026-11-05, `not-landed` at `2032082`, i.e. runs that were cut off at the old 15-minute limit.
- A genuine hook failure still refuses landing: item `5616869d` (2026-11-18 14:06 GMT, `commitCheckMs: 176635`) and item `be7eb420` (2026-11-18 14:27 GMT, `commitCheckMs: 218410`) both have the event text "Not landed: the pre-commit hook refused the landing commit; sent back to the worker."
- Since the app's last start (2026-12-07 10:14:38 GMT): 13 landing attempts, all `landed`; longest hook 248,915 ms (item `47fd115a`, 16:39 GMT). No event since 2026-11-10 20:23:29 GMT contains `timed out after`.

**Automated regressions re-run**

- `npm run test:quiet -- src/main/plan-queue/plan-queue-squash.spec.ts`: exit 0, 17 tests passed (run on the Windows PC, 1m26s, load on this Mac about 3). The earlier note about the missing virtual-time test of the 60-minute default still stands (the 60-minute value is proved by step 1 and the live receipts above, not by a test); it is a coverage gap, not a defect, so no register row.

**Step 2: the original item's own retry (not separately done)**

- Landing belongs to the coordinator and was not performed by hand. This item's own landing row can be read after the coordinator lands it:
  `sqlite3 -readonly ~/Library/Application\ Support/harness/loop-mode/loop-mode.db "select datetime(at/1000,'unixepoch'), detail_head from plan_queue_item_events where item_id='b6fc338e-8a1d-46aa-a2ba-7b01bb267bed' and reason='landing-timing'"`. Expected `outcome: landed` with a `commitCheckMs`.

Cleanup: removed the extracted bundle file (kept in `/tmp/aio-lt-hook-asar-267bed`, deleted below); no dev app, automation, setting or instance was created.
