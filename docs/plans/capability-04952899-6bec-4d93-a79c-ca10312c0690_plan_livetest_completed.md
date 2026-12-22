# Live test: a failing queue check compared with main on the same machine

Plan: [capability-04952899-6bec-4d93-a79c-ca10312c0690_plan_completed.md](capability-04952899-6bec-4d93-a79c-ca10312c0690_plan_completed.md).
Defects found here go into `docs/plans/livetest-remediation-register.md` as a new LT-NNN (reserve with `node scripts/next-lt-id.mjs --reserve`); evidence stays in this file.

Prerequisites: the reviewed checkpoint built and started as a fresh dev copy with `node "$(git rev-parse --path-format=absolute --git-common-dir)/../scripts/remote-checks/dev-app.js" start --port <p> --data /tmp/aio-lt-failing-check` (it picks the test Mac or the PC; no AI tool sign-in is needed for the check logic, but the run needs one worker and one checker the copy can start: name them in `routing`, or add `--needs <tool>` for a computer that has it). Drive the copy at `http://127.0.0.1:<p>` over CDP. Make a parent session with `electronAPI.createInstance`, then start the two fixtures below with `electronAPI.planQueueLiveTestFixtureStart({parentInstanceId, routing: {workers: [...], verifiers: [...]}, workload: 'failing-test', routeCutOnce?})`. Remove each with `planQueueLiveTestFixtureRemove({fixtureId})` and stop the copy (`stop --port <p>`), then remove `/tmp/aio-lt-failing-check` on that computer.

What this proves and does not: the fixture's checks run a stand-in test route inside the scratch repository that prints the `Ran on <machine> in <n>s.` line itself, because the real runner only sends repositories listed in `scripts/remote-checks/projects.js` to a test machine and a cut on the shared PC would stop other jobs. So it shows Harness comparing a real job's failing check with main on a real job folder and comparison copy; it does not show a real test machine being reached or dropped. The ssh route has its own specs in `scripts/remote-checks/`.

## Failing check on the same machine as main is not blocking

- Steps: (1) Start a fixture with `workload: 'failing-test'` and no `routeCutOnce`. (2) Let the job run until its checks have run (the item's detail passes "Running checks"). (3) Read the job's verdict receipts (`plan_queue_verdicts.gates_json` in the copy's database, or the item's check details in the Plan Queue page).
- Expected: the `npm run test:quiet` receipt has `classification: failed`, `ranOn: the Windows PC`, `baseline: also-failing-on-base`, `timedOut: false`, and `failingTests` naming `test/fixture.test.js › fixture the known failure`. The job is not sent back to its worker for that failure (no fix round is used) and goes on to the independent check.
- Why deferred: needs a rebuilt copy of the app, a worker and a checker running real turns, so it cannot run in a unit test.

> Passed (2026-12-22)

## A route cut for one comparison holds the job and uses no round

- Steps: (1) Start a fixture with `workload: 'failing-test', routeCutOnce: true`; `planQueueLiveTestFixtureList()` shows `routeCut: 'armed'`. (2) Let the job's checks run. (3) Read the item's detail and its receipts, then the list again.
- Expected: the receipt's `ranOn` is `the Windows PC`, `timedOut` is true and its `tail` ends with "The comparison with main ran on a different machine, so this check did not finish."; the item goes back to waiting (detail "The checks did not finish in time, which says nothing about the work. They will run again."), its round count is unchanged; the list shows `routeCut: 'used'`. After the retry the receipt is `also-failing-on-base` as in the first check.
- Why deferred: same as the first check.

> Passed (2026-12-22)

## Evidence run — 2026-12-22

Build: `queue/capability-04952899-6bec-4d93-00029f` at `b580ce971` (same commit as `main`, no local changes), tree `2937d07d`. Copy started with `dev-app.js start --mac --port 9531 --data /tmp/aio-lt-queue-5300029f` on the test Mac (`--mac` because the PC has no AI tool signed in). Driven over CDP with focus emulation. Parent session `c12qzt8mb`. All times UTC.

Routing: worker `claude` / `sonnet`, checker `codex` (it ran `gpt-5.6-terra`). A first attempt naming Claude as both was refused with `PLAN_QUEUE_CHECKER_REFUSED` (the checker must be from a different maker); nothing was created.

| Fixture | Run | `routeCutOnce` | Result |
| --- | --- | --- | --- |
| `4d40c777` | `28b1b6a5` | no | checker PASS 03:46:21, landed 03:46:27 |
| `be8d5dc7` | `8368f19a` | yes | checker PASS 03:44:35, then landed |
| `6e9add78` | `defea750` | yes | checker PASS 03:50:11, landed 03:50:16 (run to capture the cut receipt) |

### Failing check on the same machine as main: passed

Run `28b1b6a5`, `plan_queue_verdicts.gates_json`, one receipt:

```json
{"command":"npm run test:quiet","head":"e732425f2321283caf526633d45876c5f8429a99","exitCode":1,"timedOut":false,"ranOn":"the Windows PC","durationMs":160,"classification":"failed","baseline":"also-failing-on-base","failingTests":["test/fixture.test.js › fixture the known failure"]}
```

Events: `working` → `awaiting-slot` → `verifying` 03:43:34, checker started 03:43:35, verdict PASS, `landing` → `landed`. No `fixing` state and no second worker session, so no fix round was used. The item ends at round 1, which is the checker's own round; `errored_rounds` 0, no park reason.

### A route cut for one comparison: passed

The queue does not save the receipts of a run that only timed out (`plan-queue-verification.ts` records a `check-timeout` event with the command and duration, then returns). So step 3's "its receipts" cannot be read from the database or the page for the cut run. To read them, the copy's main process was attached through the Node inspector and `PlanQueueGateRunner.prototype.compareWithBase` was wrapped to keep a copy of what the real method returned (no behaviour change, no file edited), then restored before the checker finished. Run `defea750`:

- Start: `routeCut: "armed"`.
- Cut attempt, 03:47:58: `ranOn: "the Windows PC"`, `timedOut: true`, `exitCode: 1`, `classification: "failed"`, `baseline: "new"`, tail ends "The comparison with main ran on a different machine, so this check did not finish."
- Events: `check-timeout` `{"command":"npm run test:quiet","durationMs":176}` at round 0; `verifying` → `awaiting-slot` with detail "The checks did not finish in time, which says nothing about the work. They will run again."; back to `verifying` in the same second.
- Retry, 03:47:59: `ranOn: "the Windows PC"`, `timedOut: false`, `baseline: "also-failing-on-base"`, same failing test. The stored verdict receipt matches it.
- Round stayed 0 through the cut and the retry; no `fixing` state; then checker PASS and landed.
- Afterwards: `routeCut: "used"`.

Run `8368f19a` showed the same event sequence, `routeCut: "used"` and an `also-failing-on-base` stored receipt.

### Cleanup

All three fixtures removed through `planQueueLiveTestFixtureRemove` (0 left), parent session ended, copy stopped, `/private/tmp/aio-lt-queue-5300029f` deleted on the test Mac, ports 9531 and 9229 free. The inspector's own delayed close threw `require is not defined` once in the disposable copy (test tooling, not the product); stopping the copy closed it.

No defect was reproduced, so no register entry.
