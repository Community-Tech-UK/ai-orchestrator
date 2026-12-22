# Live checks for capability repair 84cf9c51: scripted checker verdict for a disposable Plan Queue run

Plan: [capability-84cf9c51-86a6-417f-a249-6a655f2f3d83_plan.md](capability-84cf9c51-86a6-417f-a249-6a655f2f3d83_plan.md)

Prerequisites: a live-test copy of the reviewed checkpoint, started with `node scripts/remote-checks/dev-app.js start --port <p> --data /tmp/aio-lt-scripted-checker-<name>` (a rebuild: this change adds main-process code, a stand-in session path and a preload field). Drive it over CDP at `http://127.0.0.1:<p>`. The copy needs one provider signed in for the fixture run's worker (`--needs <provider>` if it is not Claude); no provider is needed for the checker. Reproduced defects go in `docs/plans/livetest-remediation-register.md` as described in the project's AGENTS.md. Read the control's row in [the capability repair runbook](livetest-capability-repair-runbook.md).

## A scripted PASS with one low finding reaches the job, and the finding is kept

> Passed (2026-12-22)

Steps (in the copy's page, `window.electronAPI`):
1. Make an ordinary session with `electronAPI.createInstance(...)` on the signed-in provider. Keep its `instanceId` as the parent.
2. `electronAPI.planQueueLiveTestFixtureStart({parentInstanceId, routing: {workers: [{provider: <signed-in provider>}], verifiers: [{provider: <a signed-in provider>}]}, workload: 'small', scriptedChecker: {verdict: 'PASS', findings: [{severity: 'low', summary: 'Probe suggestion: add a trailing newline note.', confidence: 60}]}})`. Keep `fixtureId` and `runId`. The result's `scriptedChecker` is `{verdict: 'PASS', findings: 1}`.
3. Wait for the job to go from `working` to `verifying` and on. Read `planQueueGet({runId})` and the checks the page shows for the job.

Expected result: the job's checker session is named "Queue verifier ..." but is a stand-in (its working folder is `<data>/queue-fixtures/<fixtureId>/scripted-checker`, `listInstances()` shows provider `opencode`, no model); the job's verdict is PASS and its saved report holds the low finding "Probe suggestion ..." as an optional suggestion; the job goes on to land (or to the landing step) without a further fix round; the app log has a "Scripted checker verdict reported" line for the checker session.

## A scripted mixed FAIL: only the high finding reaches the next fix prompt, and the report keeps both

> Passed (2026-12-22)

Steps:
1. Remove the first fixture (`planQueueLiveTestFixtureRemove({fixtureId})`), then start another as above with `scriptedChecker: {verdict: 'FAIL', findings: [{severity: 'high', summary: 'Probe high finding.', confidence: 90}, {severity: 'low', summary: 'Probe low finding.', confidence: 60}]}`.
2. Wait for the first checker round to end and the job to go back to a worker. Read the worker's next prompt (the prompt the session received; the queue logs it, and the session's first user message shows it) and the job's saved verdict for round 1.

Expected result: the second worker prompt names "Probe high finding." and does not name "Probe low finding."; the saved verdict for the round lists both findings; the same verdict is reported again in the next round (the run ends with the job set aside or stuck on the same finding, whichever the queue's rules say for a repeated FAIL), never by a real model.

## Bounds and refusals

> Passed (2026-12-22)

Steps and expected results, each on the same live-test copy:
1. `planQueueLiveTestFixtureStart` with `scriptedChecker: {verdict: 'PASS', item_id: 'x'}`, with `scriptedChecker: {verdict: 'FAIL', findings: [{severity: 'high', kind: 'environment', summary: 'x', confidence: 80}]}` (a non-code finding that names nothing missing) or with an unknown field inside `scriptedChecker` is refused, and `<data>/queue-fixtures` holds no new folder.
2. A run started the ordinary way (`electronAPI.planQueueStart` on any repository) never gets a stand-in checker: its checker session has a real provider.
3. `planQueueLiveTestFixtureRemove({fixtureId})` for a scripted fixture leaves no `scripted-checker` folder and no stand-in session in `listInstances()`; a following `planQueueLiveTestFixtureStart` with a scripted checker works (the stand-in limit was released).
4. From a normal (not live-test) Harness start the field cannot be used: `planQueueLiveTestFixtureStart` is refused with "can only be made in a live-test copy". Do this only on a copy the check owns; never on James's running app.

Why deferred: each needs a rebuilt dev app on a test computer, and the first two a signed-in provider in that copy for the fixture run's worker; unit tests (verdict schema, record and run-matching, stand-in session, adapter peer, spawn path) cover the code, and only a running copy proves the whole path from the page to a job's saved verdict.

## Evidence run — 2026-12-22

Build: the queue branch at `759b1109f` (tree `7e8127f6866780c9b1667d7364273122ba2a4032`, no uncommitted files), started
with `dev-app.js start --mac --port 9560 --data /tmp/aio-lt-queue-731fce77` on the test Mac. Driven over CDP from the
copy's page with focus emulation on. All runs used a Claude worker and named Antigravity as the checker.

Note on the steps: naming the worker's own provider as the checker is refused (`PLAN_QUEUE_CHECKER_REFUSED`, no model
from a different maker), and that happens before the scripted checker comes into it. Use a second provider.

### Scripted PASS with one low finding: passed

- Run `8ae9cb99` and a repeat, run `5a768499` (made to watch the sessions while they existed). Both `completed`, one
  round, job `landed` (`645e0a6b`, `0d19e612`), about 20 seconds each.
- Seen in `listInstances()` and the created event during the repeat: `Queue verifier · queue-fixture_plan (round 1)`,
  provider `opencode`, `currentModel` null, YOLO off, folder
  `/private/tmp/aio-lt-queue-731fce77/queue-fixtures/903736bb-…/scripted-checker`, metadata
  `planQueueScriptedChecker: true`. The worker was an ordinary `claude` session.
- Saved verdict on the job: `PASS`, one finding `low` / 60 / "Probe suggestion: add a trailing newline note."
- Plan Queue page, History: "Merged", "Passed — 1 low", "The reviewer left 1 optional suggestion" and the finding text.
- App log: `PlanQueueLiveTestScriptedChecker` "Scripted checker verdict reported", instance `inwvuzq0a` (and
  `i23ov2cxj` for the repeat), `verdict: PASS, findings: 1`.

### Scripted mixed FAIL: passed

- Run `47c2a4f5`: worker, FAIL (round 1), fix worker, FAIL (round 2), fix worker, FAIL (round 3), then job `parked`
  with reason `round-limit` and run `completed`.
- The second and third worker sessions' first user message held `<verifier_findings>` with only
  "1. [high, confidence 90] Probe high finding.", then "The verifier also left 1 lower-severity suggestions. They have
  gone to James." "Probe low" appeared nowhere in either message. The third also said the same finding failed twice.
- The saved verdict in each of rounds 1, 2 and 3 listed both findings; the park detail named both.
- All three checker sessions were stand-ins (`opencode`, no model, `scripted-checker` folder), and the log has one
  "Scripted checker verdict reported" `FAIL, findings: 2` line for each (`iczrk3aa5`, `itrr88uy6`, `ia1cp2fxo`).

### Bounds and refusals: passed (all four)

1. Refused, with no new fixture, folder or run: `item_id` ("Unrecognized key"), a non-code finding naming nothing
   ("must name the exact missing thing in \"missing\""), and an unknown field ("Unrecognized key").
2. With a scripted fixture record still in the profile, `planQueueStart` on a separate scratch repository (run
   `9e79fe70`) got a real checker: `codex`, `gpt-5.6-terra`, in the job's own worktree, not marked scripted. It ran the
   checks, passed and the job landed. The log gained no scripted-verdict line.
3. Release was tested against the limit of 8 stand-in sessions, not just one follow-up run. With the scripted fixture
   present only 7 question sessions could be made (the two fixtures removed earlier had given their places back). After
   `planQueueLiveTestFixtureRemove` there was no stand-in in `listInstances()`, no `scripted-checker` folder, and
   exactly one more question session could be made. All 8 were then removed. A new scripted fixture (`9feca2f1`) then
   ran its stand-in, landed and was removed.
4. A second Harness, started from the same build on the test Mac with no live-test settings and its own empty profile
   (port 9571), refused `planQueueLiveTestFixtureStart`, with and without `scriptedChecker`, with "Test queue runs can
   only be made in a live-test copy of Harness. This is not one." It made no `queue-fixtures` folder. It was then
   stopped (no processes left) and the Chrome native-messaging manifest was unchanged.

Cleanup: both apps stopped, and the copy's data folder, the scratch repository and the normal profile deleted from the
test Mac. No defect was found. All sessions and runs belonged to the disposable copy.

> Closure history: `capability-84cf9c51-86a6-417f-a249-6a655f2f3d83_plan_livetest_history_1da469f173b120c5214ed22af58742f890958e8927b57c521a48a6d88562ba31_completed.md`.
