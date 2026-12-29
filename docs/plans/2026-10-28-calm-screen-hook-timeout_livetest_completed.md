# Live check: rebuilt Queue hook deadline

**Closed on 18 December 2026.** Every check passed or was closed by James below. Status lines further down are history.

## James's decisions, 18 December 2026

- Step 3 (a healthy commit check lasting more than 15 minutes) is **not completed, won't complete**. A 16-minute run in a throwaway repository behaved correctly.

These no longer stop this document from closing. Don't ask James for them again, and don't start a repair for them.

> **Found a defect while running this check?** Record a new `LT-NNN` item in
> `docs/plans/livetest-remediation-register.md`, including the index row,
> observed behaviour, root cause, required behaviour and acceptance. Add the
> matching implementation-status entry to the active remediation plan identified
> by `docs/plans/livetest-campaign-runbook.md`. Keep per-check evidence here.
> Read that runbook before starting a campaign. An unrun check is not a defect.

**Plan:** [Phase 3 plan](2026-10-10-oct-phase3-calm-screen_plan.md).

**Status:** Steps 1 and 2 are ticked; step 3 is open (see "Evidence run — 15 December 2026" near the end). Step 1
(running app carries the one-hour deadline): passed on the current build, bundle written 14 December 10:42:27 UTC and
app restarted 11:02:37 UTC (it was re-checked on 15 December; earlier builds are in the older sections). Step 2
(resume the existing item and keep its hook times and related-test result): the existing item was discarded on
9 November with no kept work, so it cannot be resumed. On 15 December James decided to accept the 7 December Phase E
Calm Screen landing (job `d2378ba0`, round-3 section) as this step's record; it is ticked on that basis. Step 3 (a
healthy hook past 15 minutes on the running build): none has run on the current build (as of 17 December, 26 landing
records since the 16 December 00:07:49 restart on the bundle written 15 December 23:28:06, longest 561,052 ms), so it waits
for a naturally long landing; nothing was forced. Only step 3 is
listed under "Deferred live checks" at the end. This check is additional to the existing 21 Phase 3 live checks.

**Prerequisites:** The Queue coordinator owns integration. After integration,
rebuild and restart the actual coordinating Electron app through its normal
development or packaging workflow. Use the instance coordinating this repository.
Do not switch, merge or promote the managed item branch manually. No rollout
flag or provider permission change is needed. Any browser or desktop interaction
must follow the current Windows-worker routing and approval rules.

## Check 1: the coordinating app uses the repaired hook deadline

- [x] Confirm the running app was rebuilt and restarted with the repaired
  `src/main/plan-queue/plan-queue-squash.ts`, whose default hook deadline is
  `60 * 60_000`, and whose `buildLandingCommit()` forwards that same default.

  > Passed (14 December 2026, round 3): the current build. `/Applications/Harness.app/Contents/Resources/app.asar`
  > written 2026-12-13 12:38:46 UTC holds `const HOOK_TIMEOUT_MS = 60 * 60_000;`, `timeoutMs = HOOK_TIMEOUT_MS` and the
  > `buildLandingCommit()` forwarding (2 hits each) and no 15-minute constant. The app quit at 13:38:20 UTC and its
  > latest startup is 13:52:37 UTC, with none since.

  > Passed again on a newer build (15 December 2026): the bundle was rewritten 14 December 10:42:27 UTC and the app quit
  > 11:01:26 UTC and started 11:02:37 UTC (the latest "Startup capability probe" line; none since). The bundle holds the
  > same three strings (2 hits each) and no 15-minute constant. Details in the 15 December evidence section.

- [x] Resume the existing item through supported Queue controls when its
  independent verifier and integration prerequisites are satisfied. Retain the
  hook start/end times and the actual related-test result, rather than treating
  a worker test-selection replay as an actual landing receipt.

  > Passed (15 December 2026): James decided option (a) below, accepting the 7 December landing of job `d2378ba0` as
  > this step's record (recorded readiness decision on this job). Its hook times and related-test result are in the
  > round-3 section and re-read in the 15 December section. The text below is the earlier question, kept as history; it no
  > longer waits on anyone.
  >
  > Was "Needs you" (14 December 2026): the existing item (queue job `3338f8d3…1ab34b`, Phase 3 Calm Screen plan) was
  > discarded on 9 November, keeps no branch, folder or saved-work ref, and its work has since landed through later
  > jobs, so it cannot be resumed. Its same-plan successor (job `9921f144`, landed 12 November) has hook times and
  > exit 0 but no recoverable test result. The only Calm Screen landing with a full record is the Phase E Calm Screen
  > live-check job `d2378ba0` (7 December; round-3 section). The Plan Queue page cannot bring the discarded job back:
  > its Set aside list leaves out discarded jobs, so there is no Resume button for it, and Restore refuses a job whose
  > work was not kept (round-4 section). Decide one: (a) accept that 7 December landing as this step's record, or
  > (b) start a fresh run of the Phase 3 Calm Screen plan from the Plan Queue page's "Start run" form (kind Plans,
  > pattern `docs/plans/2026-10-10-oct-phase3-calm-screen_plan.md`) and use that new job's landing. With (b), Phase 3's
  > code is already on `main`, so the new job may land only document changes; a commit with no source files skips
  > the related tests, and then it still gives no related-test result. An agent may not choose either: (a) changes
  > what the step accepts, (b) starts new work on the live queue.

- [x] **Not completed, won't complete (James, 18 December 2026); not a pass.** If healthy hook work lasts more than 15 minutes, confirm the coordinator
  continues waiting past that point and records the hook's actual exit result.
  If it finishes sooner, record that result but leave the elapsed-deadline part
  unverified; do not manufacture a passing observation. A stuck hook remains
  bounded at one hour, and Queue Pause must still cancel through the existing
  owned-process-group path.

  > Still open (17 December 2026): on the current build (bundle written 15 December 23:28:06 UTC, app restarted 16 December
  > 00:07:49 UTC) there are 26 landing records, the longest `commitCheckMs` 561,052 (16 December 01:30:39 UTC), under 900,000.
  > Nothing was forced. A throwaway-repo run of the current source (not the live Queue) held a 16-minute healthy hook to its
  > own exit 0; it does not tick this step. See the 17 December section.
  >
  > Still open (15 December 2026): on the current build (restarted 14 December 11:02:37 UTC) there are 15 landing records,
  > the longest `commitCheckMs` 577,893 (`ae6c65ac`, 15 December 15:04:35 UTC), under 900,000. Nothing was forced. See the
  > 15 December section.
  >
  > Open, deferred (14 December 2026, round 3). Six landings have finished since the latest restart (13:52:37 UTC on
  > 13 December); none had a hook over 900,000 ms, the longest being 409,685 ms (`e00a58a5`). Those hooks finished
  > sooner and exited 0, so per this step the elapsed-deadline part stays unverified. The 12 and 17 November landings
  > (1,022,292 and 951,985 ms, landed) ran on earlier builds and are history, not evidence for the current one. The
  > Pause clause no longer applies: since 14 November Pause waits for a commit that has begun (commit d74d0b4df). See
  > "Deferred live checks" at the end.

**Expected observable result:** A healthy hook that needs more than 900,000 ms
is not reported as timed out at 900,000 ms. The Queue records its actual result,
or its existing Pause cancellation, with the one-hour absolute bound intact.
The longer bound can retain the single landing lock for longer; this is an
intentional tradeoff, not a promise of faster tests.

**Why deferred:** Editing and testing the assigned worktree does not replace
modules already loaded in the coordinating app. This worker is forbidden to
integrate or commit the managed branch and has not rebuilt or restarted the
running coordinator. All source, static, focused-test and hook-selection checks
belong to the worker report and are not deferred by this document.

**Evidence:** Pending a rebuilt/restarted coordinator and a real Queue attempt.
The worker's source and command receipts are in its assigned worktree under
`docs/plans/2026-10-10-oct-phase3-calm-screen_evidence/2026-10-28-hook-timeout/`.

## Worker recheck: 2 November 2026, assigned 1ab34b

Status remains OPEN; no check box above is closed by this worker run. Root source
and compiled `plan-queue-squash` still declare the fifteen-minute deadline while
the assigned worktree's committed source and compiled artifact declare one hour.
This inspection does not certify the running coordinator's loaded modules.

The worker added two default/explicit-budget and signal-forwarding regressions.
Old-deadline mutation fails only the intended default case; the restored source
passes. Seven selected files / 60 tests, both typechecks, lint, size/UI hints and
whitespace pass. The actual hook exits 0 with an isolated index selecting the
changed regression spec (four passing tests). A fresh source-only corrective
review passes; its shell was denied, and it did not independently rerun gates.
No actual commit, historical large selection, app rebuild/restart or fifteen-
minute elapsed observation ran. The steps and prerequisites above remain required.

Current evidence: assigned worktree `_scratch/calm-hook-resume-2026-11-02/REPORT.md`,
`commands.jsonl`, safe red/green logs, hook-selection receipt and source seal.
The original 21 feature live checks remain separately open and unchanged.

## Evidence run — 12 November 2026 (Plan Queue livetest worker, item f75de6)

Status remains OPEN. This run proved the repaired deadline in the real compiled
module, with a real `git commit` hook. It did not prove it in the actual
coordinating app or on this item's own landing, which only the coordinator can
do after the verifier passes. No Check 1 box is ticked. No defect reproduced, so
no register entry was filed.

**Build under test:** worktree `.worktrees/queue/2026-10-28-calm-screen-hook-ti-f75de6`
(no commits ahead of its base; the root checkout's `plan-queue-squash.ts` also
now declares `60 * 60_000` at line 36). `npm run build:main` exited 0.
`dist/main/plan-queue/plan-queue-squash.js:73` reads `const HOOK_TIMEOUT_MS = 60 * 60_000;`.
`buildLandingCommit()` passes `HOOK_TIMEOUT_MS` to `commitWithHooks()` at
`plan-queue-squash.ts:276`, and `commitWithHooks()` defaults to it at line 189.

**Probe:** `_scratch/hook-lt/run.cjs` in the worktree. It builds a throwaway repo
under `/tmp/aio-lt-queue-f0f75de6`, adds a `pre-commit` hook, and calls the
compiled `commitWithHooks()` with no explicit timeout, so the default applies.
Each repo sets `core.hooksPath=.git/hooks`, because a global `core.hooksPath`
otherwise bypasses the hook (first attempt ran no hook and committed in 82 ms;
discarded). Hook runs are real; they are not a replay and not a landing receipt.

| Run | Hook | Result |
| --- | --- | --- |
| Long healthy hook | sleeps 960 s (16 min), exits 0, also starts a 960 s background child | Hook start 04:00:38Z, end 04:16:38Z. `commitWithHooks` returned at 04:16:39.012Z, elapsed **960,171 ms**, `exitCode: 0`, `timedOut` absent. A commit was created (`a197e13`). The old 900,000 ms deadline would have killed it at about 04:15:38Z. |
| Pause during hook | 120 s hook with a background child; `AbortSignal` aborted after 5 s (repeated at 20 s) | Call ended at 5,003 ms with `AbortError`. The hook never reached its "end" line, the child never wrote its line (checked after waiting past the hook's length), no commit was made, and no `sleep` process was left behind. |

Also run: `npm run test:quiet -- src/main/plan-queue/plan-queue-squash.spec.ts`, 14 tests passed.

**Dev app:** launched from the worktree with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-f0f75de6`
and `--remote-debugging-port=9568`. Its main process initialised, but no renderer
was being served on port 4567, so it logged `startup-failed` and began shutting
down. It needed `kill -9` to stop and is gone. The renderer is not involved in
this check, so the probe above is the evidence, not the dev app.

**What this closes and what stays open**

- Check 1 bullet 3 (hook lasting over 15 minutes is not cut off at 900,000 ms; Pause still cancels the owned process group): observed for the compiled module on a throwaway repo. It is still open for the real landing, where it must be seen on this item's own hook.
- Check 1 bullet 1 (the running coordinator was rebuilt and restarted with the repaired module): not done. Restarting the coordinating Harness with live sessions is not something a worker may do.
- Check 1 bullet 2 (resume this item through Queue controls and keep the hook start/end times and related-test result): not done. It needs the coordinator's own landing after the verifier passes.
- The one-hour absolute bound itself was not run to expiry (that would take 60 minutes and the constant is read directly from source and compiled output above).

**Cleanup:** `/tmp/aio-lt-queue-f0f75de6` removed; the dev app and probe processes are stopped. Logs stay under the worktree `_scratch/hook-lt/` (`long.log`, `long-hook.log`).

## Verifier round 1 corrections — 12 November 2026

Status remains OPEN (Check 1 still deferred; see the evidence run above).

**Finding 1 (no retained raw output).** The raw probe output is pasted here, so
the evidence no longer depends on a scratch directory. Source: the probe's own
`long.log` and the hook's `hook.log` (the probe is `_scratch/hook-lt/run.cjs` in
the item worktree, which is disposable).

```
call start 2026-11-12T04:00:38.841Z
call end 2026-11-12T04:16:39.012Z elapsedMs 960171
{"exitCode":0,"timedOut":false,"output":""}
hook.log (after waiting past hook length):
hook start 2026-11-12T04:00:38Z
hook end 2026-11-12T04:16:38Z
grandchild survived 2026-11-12T04:16:38Z

commits: a197e13 lt hook deadline probe
```

The 5 s Pause probe printed `call end ... elapsedMs 5003`, then
`{"exitCode":-1,"timedOut":false,"output":"REJECTED: AbortError This operation was aborted"}`,
then a `hook.log` containing only `hook start 2026-11-12T04:00:07Z` and
`commits: none`.

**Finding 2 (regression coverage).** Correct: the "two default/explicit-budget
and signal-forwarding regressions" described in the 2 November worker recheck
above belonged to a different worktree and are not in this branch's spec.
This run added three tests to `src/main/plan-queue/plan-queue-squash.spec.ts`:

- `commitWithHooks arms the one-hour deadline when no timeout is given`: spies on `setTimeout`, expects a 3,600,000 ms timer and no 900,000 ms timer.
- `landing duplicate-test evidence lands with the one-hour hook deadline, not the old fifteen minutes`: the same assertions through `buildLandingCommit()`, which proves it forwards the default.
- `commitWithHooks cancels a running hook and its descendants when the pause signal aborts`: passes an `AbortSignal`, aborts once the hook is running, expects `AbortError`, the hook's background child dead, and no commit.

Evidence: with the source at `60 * 60_000`, `npm run test:quiet -- src/main/plan-queue/plan-queue-squash.spec.ts` passes 17 of 17.
With `HOOK_TIMEOUT_MS` temporarily set to `15 * 60_000`, exactly the two deadline tests fail (`expected [ 900000, 2000 ] to include 3600000`); the source was then restored to `60 * 60_000` and confirmed. `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc` and `git diff --check` exit 0.

## Evidence run — 7 December 2026 (Plan Queue livetest worker, item cfa6fe)

Status remains OPEN. No Check 1 box is ticked, because bullet 2 needs this item's
own landing, which only the coordinator can run after the verifier passes. No
defect reproduced, so no register entry was filed. The dev app was not started:
nothing in this check touches the renderer, and the evidence below comes from
read-only reads of the real coordinating app's files.

**Bullet 1: the running coordinator carries the repaired deadline — observed.**

- Installed app `/Applications/Harness.app/Contents/Resources/app.asar`, written
  2026-12-07 10:12:58 UTC. A byte search of it finds `const HOOK_TIMEOUT_MS = 60 * 60_000;`
  (2 hits), `timeoutMs = HOOK_TIMEOUT_MS` (2) and
  `commitWithHooks(worktreePath, message, testedIndexTree, HOOK_TIMEOUT_MS)` (2).
  So the default and the `buildLandingCommit()` forwarding are both the one-hour value.
- The app's own log (`logs/app.log.1`) shows its latest start-up ("Bootstrapping:
  Startup capability probe") at 2026-12-07 10:15:24 UTC, two and a half minutes after
  that file was written, and none since. The app has therefore been restarted on the
  rebuilt file. `ps` is refused in this sandbox, so the process start time was not read
  directly; this is inferred from the log.
- The root checkout's `src/main/plan-queue/plan-queue-squash.ts:36` and
  `dist/main/plan-queue/plan-queue-squash.js:73` also read `60 * 60_000`. This worktree's
  `plan-queue-squash.ts:36` and `:281` match.

**Bullet 3: a hook over 15 minutes is not cut off — observed on real landings.**
Source: `plan_queue_item_events` rows with `reason = 'landing-timing'` in
`~/Library/Application Support/harness/loop-mode/loop-mode.db` (read-only). `commitCheckMs`
is the time spent in `commitWithHooks()`. Hook start/end times are not stored, only the
duration and the landing's start, so the elapsed times below are durations.

| Landing finished (UTC) | `commitCheckMs` | Outcome |
| --- | --- | --- |
| 2026-11-05 19:54:56 | 2,032,082 | not landed, for an unrelated reason (hook finished; the landing was refused because a merge involved a file other than Markdown) |
| 2026-11-06 05:12:24 | 921,070 | not landed, for an unrelated reason (hook finished and publish step ran; `main` could not be fast-forwarded) |
| 2026-11-12 09:02:31 | 1,022,292 | landed |
| 2026-11-17 11:57:22 | 951,985 | landed |

Each of these hooks ran past 900,000 ms and ended with its own result rather than a
900-second timeout. Caveat: the database does not record which build was loaded for each
landing, so this proves the behaviour of the coordinator at those dates, not of the
build restarted on 7 December. Since that restart there have been 13 landings, 10 with a
hook; the longest hook was 248,915 ms. None reached 15 minutes, so a hook over 15 minutes
on the restarted build has not been observed. The 12 November probe on the compiled module
(16-minute hook, exit 0) remains the only direct check of that build's deadline.

**Bullet 2: resume this item through Queue controls — not done.** This item's own landing has
not happened (its state is `working`). After the verifier passes, read its `landing-timing`
row from the database above and record `commitCheckMs` and the related-test result here.

**Stale text found in this document.** Check 1's last bullet and the "Pause during hook"
row of the 12 November run say Queue Pause cancels a running commit hook through the owned
process group. Source now says otherwise: `plan-queue-squash.ts:183` reads "It takes no abort
signal: Pause waits for a commit that has begun", and `commitWithHooks()` passes no signal.
That was changed by landed commit d74d0b4df (14 November, "Plan Queue pause and provider
switch"). The 12 November Pause probe described an older module and is superseded. The Pause
half of this check is therefore not applicable as written; the one-hour bound still applies.
The 3rd regression test the 12 November note lists (abort signal cancels the hook) is not in
this branch's spec, and correctly so: there is no abort path to test. The branch's spec holds
the two deadline tests (`arms the one-hour deadline when no timeout is given`; `lands with
the one-hour hook deadline, not the old fifteen minutes`).

**Commands run**

- `npm run test:quiet -- src/main/plan-queue/plan-queue-squash.spec.ts`: 1 file, 17 tests passed (run on the Windows PC, 69 s).
- Read-only: byte search of the installed `app.asar`; `sqlite3 -readonly` queries of the queue database; reads of `app.log` / `app.log.1`.

**Still open (deferred):** bullet 2 above, and the observation of a >15-minute hook on the
restarted build (needs a landing whose related tests run that long; do not force one).
No dev app, database cluster or copied source tree was created, so there is nothing to clean up.

## Evidence run — 13 December 2026 (Plan Queue livetest worker, item 0441e4)

(Superseded in part by the later round-2 and round-3 sections: Steps 2 and 3 are not ticked, and the 12 November landing is not the basis for Step 2. The build described under Step 1 was replaced: the bundle was rewritten 13 December 12:38:46 and the app restarted 13:52:37; see round 3.) No defect was reproduced, so no register entry was filed. The records below are
read-only reads of the real coordinating app's files (installed bundle, `app.log*`, the queue database
`~/Library/Application Support/harness/loop-mode/loop-mode.db`, `pmset -g log`). Times are UTC.

**Step 1: the running coordinator was rebuilt and restarted with the repaired deadline.**

- `/Applications/Harness.app/Contents/Resources/app.asar` written 2026-12-12 22:42:46. A byte search finds
  `const HOOK_TIMEOUT_MS = 60 * 60_000;` (2 hits), `timeoutMs = HOOK_TIMEOUT_MS` (2),
  `commitWithHooks(worktreePath, message, testedIndexTree, HOOK_TIMEOUT_MS)` (2) and no
  `const HOOK_TIMEOUT_MS = 15 * 60_000`.
- The newest "Bootstrapping: Startup capability probe" line in the app's logs is 2026-12-12 22:49:19, after that write,
  so the app was restarted on this file.
- Source in this worktree: `src/main/plan-queue/plan-queue-squash.ts:36` (the constant), `:189` (the default) and
  `:281` (`buildLandingCommit()` passes it).
- Two jobs have landed since that restart (finished 22:55:02 and 23:22:50; hook times 4,513 ms and 10,197 ms).

**Step 2: a real landing receipt, on replacement records.**

- The "existing item" is queue job `3338f8d3-f0a2-421a-938e-d489a31ab34b` (the `1ab34b` checkout of the 2 November
  recheck). Its last recorded result is `[plan queue] the pre-commit hook timed out after 900000ms`, with passing test
  files just before it. That is the original failure.
- It cannot be resumed as written: a Harness session (`c3avz764p`) discarded it on 2026-11-09 01:00:48, no branch, folder or kept-work
  ref for it remains, and the plan's work has since landed through later per-step jobs. The queue has a
  "restore discarded" control; it was not used, because it would reopen superseded work on the live queue.
- Replacement: job `9921f144`, same plan (`2026-10-10-oct-phase3-calm-screen_plan.md`), a real coordinator landing,
  not a worker replay. Landing started 2026-11-12 08:25:40 and finished 08:28:12 with outcome `landed`; the commit
  hook took 107,293 ms. So the hook ran to completion and `git commit` exited 0.
- Limits of this record: the database stores the landing's start, finish and the hook's duration, not separate hook
  start and end times. It does not store whether the hook ran the related tests or skipped them because the same staged
  code had just passed the queue's own checks (`scripts/run-git-hook.js`); either way they had passed.

**Step 3: the real coordinator waited past 15 minutes and recorded the hook's own result.**

| Landing finished | Hook duration | Recorded outcome |
| --- | --- | --- |
| 2026-11-12 09:02:31 (job `94345cbe`) | 1,022,292 ms | landed |
| 2026-11-17 11:57:22 (job `82831102`) | 951,985 ms | landed |

A 900,000 ms deadline would have reported either as timed out, so the coordinator then had the longer one. These are
not the build running now; step 1 shows that build carries the same value.

**The one-hour bound on a build since the 7 December restart, and a caveat.** Job `b435e3fa` started landing
2026-12-12 04:32:11 and was stopped at 06:53:18: `commitCheckMs` 3,736,060, parked as "the pre-commit check ran out of
time, so nothing changed on main". So it was not cut off at 900,000 ms and the hour did bound it. It is **not** evidence
of healthy work lasting over an hour, or even 15 minutes: `pmset -g log` shows the Mac asleep (lid closed, on battery)
for 8,169 of that landing's 8,466 seconds, so the whole landing had about 5 minutes awake. The deadline counts time
asleep. That is outside this check and is reported as a follow-up.

**Fresh run of the worktree code:** `npm run test:quiet -- src/main/plan-queue/plan-queue-squash.spec.ts`: 1 file,
17 tests passed (on the Windows PC, 233 s), including the two one-hour deadline tests.

**Dev copy:** `dev-app.js start --mac --port 9861 --remote-only` was tried, to repeat a 16-minute hook through a
disposable queue run on the current code. No copy started: the test Mac was at its three-copy limit and then
unreachable, with the job's end time close. It was extra evidence only; nothing above depends on it. No launcher,
tunnel or listener for port 9861 remains on this Mac.

## Evidence run — 14 December 2026 (Plan Queue livetest worker, item 61750f; answers verifier round 1)

(Superseded in part by the round-2 and round-3 sections below: Steps 2 and 3 are not ticked, and the build attribution of the table was corrected in round 3.) No defect was reproduced, so no register entry was filed. The finding was that Step 2's
landing record had no hook start and finish times and no related-test result. Both were looked for again. Times are UTC.

**Where the hook's times and test result are kept.** The Queue database keeps only phase lengths (`commitCheckMs`), not hook
start/end. Two other records do, both read-only:

- The landing commit's own author/committer date. Git stamps it when `git commit` starts, before the pre-commit hook runs.
  A throwaway repository with a 4-second `pre-commit` hook was used to confirm this (commit stamped at the start, not the end).
  So the commit's date is the hook's start (whole seconds).
- `~/.ai-orchestrator/remote-checks/runs.jsonl` (and `runs.old.jsonl`): `scripts/remote-checks/run-staged.js` appends one
  `kind: "commit"` line per hook test run, with its start time (`at`), `tookMs`, `ranOn` and `exitCode`. A line with
  `ranOn` set to a test machine and `exitCode` 0 means the related tests ran there and passed. A skipped run (the "already
  passed the queue checklist" path) logs nothing, and a run with no free machine logs `ranOn: "none"`, `exitCode: 69`.
  Neither skip applies to the rows below.

**Five real landings on two one-hour builds** (corrected in round 3; the original sentence put all five on one build).
The first two (07:36:41, 07:52:45) ran on the build written 2026-12-12 22:42:46 and restarted 22:49:19 (13 December run,
Step 1). The app was then rebuilt (bundle 2026-12-13 12:38:46), quit at 13:38:20 and restarted 13:52:37; the last three
(14:52:45, 19:29:12, 21:45:55) ran on that build. Both bundles carry the one-hour constant and its forwarding.

| Item (landed) | Hook start (commit stamp) | Test run in `runs.jsonl`: start, length, machine, exit | Hook end (start + `commitCheckMs`) | Staged source files |
| --- | --- | --- | --- | --- |
| `4c2fc459` (13 Dec 07:36:41) | 07:33:18 | 07:33:23.9, 194,686 ms, `harness-checks`, 0 | about 07:36:38 (`commitCheckMs` 199,788) | 6 |
| `92e1a1ca` (13 Dec 07:52:45) | 07:47:21 | 07:47:24.1, 317,519 ms, `harness-checks`, 0 | about 07:52:42 (`commitCheckMs` 320,651) | 27 |
| `577891af` (13 Dec 14:52:45) | 14:50:28 | 14:50:30.8, 130,795 ms, `harness-checks`, 0 | about 14:52:42 (`commitCheckMs` 133,500) | 2 |
| `e00a58a5` (13 Dec 19:29:12) | 19:22:12 | 19:22:22.4, 399,197 ms, `harness-checks`, 0 | about 19:29:02 (`commitCheckMs` 409,685) | 451 |
| `6d739690` (13 Dec 21:45:55) | 21:43:19 | 21:43:22.3, 149,564 ms, `harness-checks`, 0 | about 21:45:52 (`commitCheckMs` 152,795) | 1 |

How the rows were matched: the project name in the run line is the item's checkout name (`…-edfd22` is item `92e1a1ca-13ba-467e-a20d-bc2a06edfd22`,
and so on). In every row the run's own start plus its length lands within a second of the commit stamp plus `commitCheckMs`,
and the landing's recorded finish follows 3 to 11 seconds later (publish and restore). The test run is the hook's last
step, so its end is the hook's end. Every hook exited 0 (`git commit` succeeded and the item reached `landed`). The longest
(409.7 s) is under the old 900 s limit, so these rows show real landings with real related-test runs on the rebuilt app,
but not a wait beyond 15 minutes: that part still rests on the 12 and 17 November rows in the 13 December run.
The runs log does not store a test count; the run's exit 0 is the recorded result.

**The 12 November landing (job `9921f144`, the earlier Step 2 evidence).** What can be said, and what cannot:

- Hook start: the landed commit `14fbf3563` is stamped 08:26:13. Hook length 107,293 ms, so it ended at about 08:28:00. The
  Queue recorded the landing finished at 08:28:12 (publish took 1,028 ms; the rest is cleanup). Exit 0 (the commit exists and
  the item reached `landed`).
- Related tests: the Queue's checklist had passed on tree `59f33c36`, but the staged tree it landed differs from that tree
  in 53 files outside `docs/` (read with `git diff-tree`), so the hook's "reuse the checklist result" path was not taken
  (`testedLandingIndex` needs an exact match) and `npm run test:staged` ran. The commit changed 25 staged source files
  (13 of them spec files), so the selection was not empty.
- Not recoverable: how many tests ran, and whether they ran on a test machine or were skipped as "no machine free". The
  run log starts 30 November and `app.log` on 10 December, and the database stores no hook output. This landing therefore
  has hook times and an exit code but no recorded test result. That is why the table above is the main record for Step 2.
- Replay, not a receipt: the 13 spec files the landing changed were run on the current worktree code
  (`npm run test:quiet`, Windows PC, 52 s): 13 files, 222 tests passed. This is code from 14 December, not the landed tree.

**Commands run:** read-only queries of `loop-mode.db` and `runs.jsonl`; `git show`/`git diff-tree` on the landed commits; a
throwaway-repository commit-date test in `/tmp` (removed); `npm run test:quiet -- <13 spec files>` exit 0. No dev app,
database cluster or copied source tree was created. Plain-language point: a 15-minute-plus hook on the restarted build
has still not occurred; nothing was forced.

## Verifier round 2 corrections — 14 December 2026 (Plan Queue livetest worker, item 61750f)

(Heading date corrected in round 3: it read 15 December, a day that had not yet come. Round 3 also found that "the
restart at 2026-12-12 22:49:19" below was not the latest: the app was rebuilt and restarted again on 13 December at
13:52:37, so the 33 landings span two builds. Step 2 is no longer ticked.) No defect reproduced, so no register entry was filed. Both findings were right. Times are UTC.

**Finding 1 (Step 2 rested on the 12 November landing, whose test result is missing).** Accepted. That landing (job
`9921f144`) is removed as evidence for Step 2: its hook times and exit are known, but what its related tests did is not
recoverable, and the 222-test replay on later code is not a receipt for it. Step 2 now rests only on the five real
landings in the 14 December table, each with a recorded test run (machine, length, exit 0) matched to the commit stamp
and `commitCheckMs`. Those five are landings of other documents' jobs on the restarted build. The literal wording
("resume the existing item") cannot be met because that item was discarded on 9 November; the note under Step 2 says so.

**Finding 2 (Step 3 ticked with no hook over 15 minutes on the restarted build).** Accepted. Step 3 is unticked. A
read-only query of `plan_queue_item_events` (`reason = 'landing-timing'`) for every landing since the restart at
2026-12-12 22:49:19 returned 33 landings, all `landed`; the largest `commitCheckMs` is 409,685 (`e00a58a5`, 13 December
19:29:12), under 900,000. The 3,736,060 ms timeout of 12 December (`b435e3fa`) was before the restart and mostly the
Mac asleep, so it proves neither the new build nor healthy work. The compiled-module probe of 12 November and the
installed-bundle byte search (13 December) show the code path carries `60 * 60_000`; they are not an observation by the
running coordinator. Per the step's own wording, the hooks that finished sooner are recorded and the elapsed-deadline
part is left unverified. Nothing was forced.

**Commands run:** read-only `sqlite3 -readonly` query of `loop-mode.db` (above). No dev app, database cluster or
copied source tree was created, so nothing needed cleaning up. No code changed in this round.

## Verifier round 3 corrections — 14 December 2026 (Plan Queue livetest worker, item 61750f)

No defect reproduced, so no register entry was filed. All three findings were right. Times are UTC; the Mac's clock
is UTC+2, which is why this local date is 14 December while the latest landings are dated 13 December UTC. All reads
below are read-only: the installed bundle, `app.log*`, `shutdown.ndjson`, `loop-mode.db`, `runs.jsonl` and `git`.

**Finding 2 (two builds, not one).** Confirmed and corrected above (Step 1 note, the 13 December run's header, the
14 December table's lead-in, the round-2 header).

- `app.asar` is now dated 2026-12-13 12:38:46. Byte search: `const HOOK_TIMEOUT_MS = 60 * 60_000;` 2,
  `timeoutMs = HOOK_TIMEOUT_MS` 2, `commitWithHooks(worktreePath, message, testedIndexTree, HOOK_TIMEOUT_MS)` 2,
  `const HOOK_TIMEOUT_MS = 15 * 60_000` 0.
- `shutdown.ndjson`: packaged app quit 2026-12-12 22:41:25, then 2026-12-13 13:38:20, and nothing after.
  `app.log`: "Bootstrapping: Startup capability probe" at 2026-12-12 22:49:19 and 2026-12-13 13:52:37, and nothing after.
  `ps` is refused in this sandbox, so the process start time is inferred from these logs, not read directly.
- So 07:36:41 and 07:52:45 ran on the 12 December build (byte-searched by the 13 December run before it was replaced);
  14:52:45, 19:29:12 and 21:45:55 ran on the current one.

**Finding 1 (Step 2 ticked without a receipt for the item it names).** Accepted. Step 2 is unticked and carries a
"Needs you" line. What was checked:

- The item it names is queue job `3338f8d3…1ab34b` (Phase 3 Calm Screen plan): state `parked`, discarded 2026-11-09
  01:00:48 by session `c3avz764p`, no `discard_ref_expires_at`, no git ref matching `1ab34b` or `3338f8d3`, no folder
  under `.worktrees/queue/`. `restoreDiscardedWork()` (`src/main/plan-queue/plan-queue-discard.ts:103`) throws "This
  job's work was not kept" in exactly this case, so Restore cannot bring it back. Resume would requeue it at round 0
  (`plan-queue-item-flow.ts:790`) to redo Phase 3 work that has landed through 34 jobs of the same plan. That is a
  change to the live queue and to what the step accepts, so it is James's decision, not this worker's.
- Every queue job for a Calm Screen document was listed. Since the run log began (`runs.old.jsonl`, 30 November) two have
  landed: `d2378ba0` and `89cc0ab6` (both 7 December). Only `d2378ba0` has a hook timing and a `kind: "commit"` run line;
  `89cc0ab6` has neither. `9921f144` (12 November) predates the run log, so its test result stays unrecoverable.
- The one Calm Screen landing with a full record: job `d2378ba0` (`2026-10-20-oct2-phaseE-calm-screen_livetest.md`,
  checkout `…0f6d12`). Landed commit `5183be609` is stamped 16:09:52 (hook start). `runs.jsonl` has its `kind: "commit"`
  run at 16:09:54.668, `tookMs` 164,459, `ranOn: "harness-checks"`, `exitCode` 0, ending 16:12:39.1. The landing row
  reads `commitCheckMs` 167,031 (16:09:52 + 167.0 s = 16:12:39), `publishMs` 5,268, outcome `landed`, finished 16:12:46.
  The commit changed 15 files outside `docs/`, 8 of them spec files, so the test selection was not empty. It ran on the
  7 December build (bundle 10:12:58, startup 10:15:24, byte-searched by the 7 December run; `shutdown.ndjson` has no
  quit between 7 December 10:14:08 and 9 December 00:42:44). It is a different document from the one the step names,
  so it is offered to James as option (a), not used to tick the step.

**Finding 3 (Step 3 open).** Confirmed by a fresh query: since 13:52:37 on 13 December there are six landings (14:24:23
`274050a4` 2,866 ms; 14:52:45 `577891af` 133,500; 15:57:33 `fab75d8e` 4,485; 19:29:12 `e00a58a5` 409,685; 21:45:55
`6d739690` 152,795; 22:00:57 `fa4f8c7b` no hook timing), all `landed`, none over 900,000 ms. Step 3 stays open and
deferred; nothing was forced.

**Dev app:** not started. Every step is about the real coordinating app (its loaded build and its own landings), which a
disposable copy cannot show, and step 3 forbids manufacturing a long hook. No test computer was used for a copy.

**Commands run:** `npm run test:quiet -- src/main/plan-queue/plan-queue-squash.spec.ts` exit 0 (1 file, 17 tests, on
the Windows PC in 31 s), plus the read-only queries above. No database cluster, browser or copied source tree was
created, so there is nothing to clean up.

## Verifier round 4 corrections — 14 December 2026 (Plan Queue livetest worker, item 61750f)

No defect reproduced, so no register entry was filed. No code changed. Dev app not started (same reason as round 3).

**Finding 1 (step 2 told James to press a Resume button the page does not offer).** Right; corrected in the "Needs you"
line, the Status block and "Deferred live checks". What the code shows:

- The page's Set aside list is `store.parkedItems()` (`plan-queue-page.component.html:131`), which leaves out every
  discarded job (`plan-queue.store.ts:105`). Its Resume button lives only in that list
  (`plan-queue-parked-list.component.html:135`), so a discarded job has no Resume button. No other renderer file sends
  `restore-discarded`, so the page has no Restore either.
- Restore would refuse anyway: `restoreDiscardedWork()` throws "This job's work was not kept" when neither the branch
  nor the saved-work ref exists (`plan-queue-discard.ts:113`), which is this job's case (round 3). Its run
  `bfd20ea3…` is `completed`.
- The route that does exist is a fresh run from the page's "Start run" form (kind Plans, file pattern
  `docs/plans/2026-10-10-oct-phase3-calm-screen_plan.md`; that plan is still `_plan.md` in the root checkout). Its code
  is already on `main` (the plan's Status says "On main: yes"), so the new job may commit only documents. The commit
  hook skips compilation and Vitest when no source file is staged (`scripts/run-git-hook.js:30`), so such a landing
  gives hook times but no related-test result. The last Phase 3 landing, job `859ed042` on 27 November, already shows
  this pattern: its landing row has no `commitCheckMs`. Option (b) now says so.
- The new query in "Deferred live checks" was run read-only and returned that 27 November row, so it works.

**Finding 2 (no related-test result that satisfies step 2).** Needs James, as the finding says. Unchanged: option (a)
or (b) above.

**Finding 3 (no hook past 15 minutes on the restarted build).** Environment, as the finding says. A fresh read-only
query at 23:09 UTC on 13 December: six landings since the 13:52:37 restart, longest `commitCheckMs` 409,685, none over
900,000. Nothing was forced.

**Commands run:** the read-only `sqlite3 -readonly` queries above and `grep`/`sed` reads of the source. No database
cluster, browser or copied source tree was created, so there is nothing to clean up.

## Evidence run — 15 December 2026 (Plan Queue livetest worker, item f01283)

No defect reproduced, so no register entry was filed. No code changed. Times are UTC. All reads are read-only: the
installed bundle, `app.log*`, `shutdown.ndjson`, `loop-mode.db`, `runs.old.jsonl` and `git`. Dev app not started: every
step is about the real coordinating app's own build and landings, which a disposable copy cannot show, and step 3 forbids
manufacturing a long hook (same reasoning as rounds 3 and 4). No test computer was used.

**Step 2 settled by James's decision.** The recorded readiness decision for this job reads: "Accept the 7 December Phase E
Calm Screen landing, which has a full hook and test record, as this step's record" (option (a) in the "Needs you" line).
Step 2 is ticked on that basis. The landing's record was re-read:

- Job `d2378ba0-7671-43d7-81fc-ca2d4a0f6d12` (`2026-10-20-oct2-phaseE-calm-screen_livetest.md`) is `landed`. Its
  `landing-timing` row (`loop-mode.db`, 2026-12-07 16:12:46): `commitCheckMs` 167,031, `publishMs` 5,268, `totalMs` 176,111.
- Landed commit `5183be609` is stamped 2026-12-07 16:09:52 (the hook's start, per the 14 December note on commit stamps);
  start plus 167.0 s gives a hook end of about 16:12:39. It changed 17 files, 15 of them outside `docs/` (source and spec
  files, among them `codex-error-output.ts` and its spec), so the related-test selection was not empty.
- Related-test run, as read in round 3: `kind: "commit"` line at 16:09:54.668, `tookMs` 164,459, `ranOn` `harness-checks`,
  `exitCode` 0. **That run line can no longer be re-read:** `runs.old.jsonl` now begins on 10 December and `runs.jsonl` on
  15 December, so the 7 December line has rotated out. The round-3 section (above) is its retained copy. The hook times,
  `commitCheckMs`, outcome and commit stamp above were re-read today and agree with it.
- Build: that landing ran on the 7 December build (bundle 10:12:58). Not the build running now. This is the limit of
  what option (a) accepts: it shows a Calm Screen landing with a real hook and related-test result, not the discarded
  item and not the current build.

**Step 1 re-checked on the build running now.**

- `/Applications/Harness.app/Contents/Resources/app.asar` written 2026-12-14 10:42:27 (the Mac's local time shows 12:42:27,
  UTC+2). A byte search finds `const HOOK_TIMEOUT_MS = 60 * 60_000;` 2, `timeoutMs = HOOK_TIMEOUT_MS` 2,
  `commitWithHooks(worktreePath, message, testedIndexTree, HOOK_TIMEOUT_MS)` 2 and `const HOOK_TIMEOUT_MS = 15 * 60_000` 0.
- `shutdown.ndjson`: latest `will-quit` 2026-12-14 11:01:26. `app.log.2`: latest "Bootstrapping: Startup capability probe"
  2026-12-14 11:02:37, after the bundle was written; `app.log` and `app.log.1` have none. So the app was restarted on this
  bundle. `ps` is refused in this sandbox, so the process start time is inferred from the logs.

**Step 3 still unobserved.** Query: `plan_queue_item_events` where `reason = 'landing-timing'` and `at` is after 13 December
13:52:37 (the earlier restart): 21 records. Since the current build's restart (14 December 11:02:37) there are 15: 14
`landed` and one `not-landed` (job `b34c6259`, 19:43:58 on 14 December, `commitCheckMs` 2,532, so not a hook timeout; it
landed later at 21:46:21; why it was refused was not examined). The longest hook on the current build is `ae6c65ac`
(15 December 15:04:35) at 577,893 ms, under 900,000 ms. Hooks over 900,000 ms in the whole table are unchanged from
13 December: 12 and 17 November (earlier builds) and the 12 December sleeping-Mac case. Per the step's own wording, those that
finished sooner are recorded and the elapsed-deadline part stays unverified. Nothing was forced.

**Commands run:** read-only `sqlite3 -readonly` queries, `grep -a -o` byte counts on `app.asar`, `git log`/`git show --stat`
on `5183be609`. No tests were run (no code changed, and nothing in this check is a code gate). No database cluster, browser,
dev app or copied source tree was created, so there is nothing to clean up.

## Evidence run — 17 December 2026 (Plan Queue livetest worker, item 20f71a)

No defect reproduced, so no register entry was filed. Steps 1 and 2 were already passed and were not run again. Step 3
stays open. Times are UTC. Dev app not started: step 3 is about the real coordinating app's own landings, which a
disposable copy cannot show, and the check forbids manufacturing a long hook on the live Queue (same reasoning as the
13 to 15 December runs). `register:archive -- --apply` ran and changed nothing.

**Build now running (read-only reads).** `/Applications/Harness.app/Contents/Resources/app.asar` was written 2026-12-15
23:28:06 (the Mac's local time, UTC+3, shows 16 December 02:28:06). Byte search: `const HOOK_TIMEOUT_MS = 60 * 60_000;` 2,
`timeoutMs = HOOK_TIMEOUT_MS` 2, `commitWithHooks(worktreePath, message, testedIndexTree, HOOK_TIMEOUT_MS)` 2,
`const HOOK_TIMEOUT_MS = 15 * 60_000` 0. `shutdown.ndjson`: latest `will-quit` 2026-12-16 00:06:26. `app.log.1`: latest
"Bootstrapping: Startup capability probe" 2026-12-16 00:07:49, after the bundle write, none since. So the app was restarted
on this bundle. `ps` is refused in this sandbox, so the start time is inferred from the logs. `plan-queue-squash.ts` has not
changed since commit d74d0b4df (14 November).

**Step 3 on the running build.** Query: `plan_queue_item_events` where `reason = 'landing-timing'` and `at` is after the
16 December 00:07:49 restart: 26 records, 16 `landed`, the longest `commitCheckMs` 561,052 (job `68f62433`, 16 December
01:30:39). Over the whole table, hooks above 900,000 ms are unchanged: 5, 6, 12 and 17 November and the 12 December
sleeping-Mac case, all on earlier builds. A hook past 15 minutes on the running build has therefore not occurred, and the
elapsed-deadline part stays unverified, as the step says. Nothing was forced.

**Extra evidence, not a tick: the current source, a real 16-minute hook.** The 12 November probe pre-dates the 14 November
change to `commitWithHooks()` (it no longer takes an abort signal), so it was repeated on this worktree's current source,
which is identical to the running build's file. A script run with `npx tsx` imported `commitWithHooks` from
`src/main/plan-queue/plan-queue-squash.ts` and called it with no timeout (so the default applies) in a throwaway repository
under `/tmp` (`core.hooksPath=.git/hooks`, a `pre-commit` hook that sleeps 960 s and exits 0). Raw output:

```
call start 2026-12-17T03:25:29.261Z
call end 2026-12-17T03:41:29.587Z elapsedMs 960326
{"exitCode":0,"output":""}
hook.log:
hook start 2026-12-17T03:25:29Z
hook end 2026-12-17T03:41:29Z

commits: c3ad3bd lt hook deadline probe
```

The old 900,000 ms deadline would have ended it at about 03:40:29 with a timeout. It ran to its own exit 0 and the commit was
made. This is the module's own default, not the running app and not a Queue landing, so it does not tick step 3.

**Commands run:** `npm run test:quiet -- src/main/plan-queue/plan-queue-squash.spec.ts` exit 0 (1 file, 17 tests, on the
Windows PC in 30 s); the tsx probe above (exit 0, a 3 s smoke run first); `npm run register:archive -- --apply` exit 0
(register unchanged); read-only `sqlite3 -readonly`, `grep -a -o` and `stat` reads. **Cleanup:** the probe process has exited
(`kill -0` fails), `/tmp/aio-lt-queue-f620f71a-probe` and its hook log are removed, and the worktree's `_scratch` is removed.
No dev app, database cluster, browser or copied source tree was created.

## Deferred live checks

**Title:** Check 1, step 3: a healthy hook running past 15 minutes on the restarted build

**Steps:**

1. Confirm the installed app still carries `const HOOK_TIMEOUT_MS = 60 * 60_000;` and was restarted after its bundle was
   written (bundle date against the latest "Bootstrapping: Startup capability probe" line in `app.log`; round 3 shows how).
2. Wait for a real Queue landing whose commit-time related tests run longer than 15 minutes. Do not force one with an
   artificial hook on the live Queue.
3. Read that landing's row: `sqlite3 -readonly ~/Library/Application\ Support/harness/loop-mode/loop-mode.db "select
   datetime(at/1000,'unixepoch'), detail_head from plan_queue_item_events where reason='landing-timing' and
   json_extract(detail_head,'$.commitCheckMs') > 900000 order by at desc"`. Read the matching `kind: "commit"` line in
   `~/.ai-orchestrator/remote-checks/runs.jsonl` (start `at`, `tookMs`, `ranOn`, `exitCode`) and the commit's stamp for the
   hook start.

**Expected result:** `commitCheckMs` is above 900,000 and below 3,600,000, the landing outcome is the hook's own result
(`landed`, or a test failure), not "ran out of time" at 900,000 ms, and the landing finished after the restart time.

**Why deferred:** no landing since the latest restart (16 December 00:07:49 UTC; bundle written 15 December 23:28:06) has run a hook that
long (longest 561,052 ms, read 17 December). It needs a naturally long test run on the coordinating app; forcing one would hold the single landing
lock and manufacture the observation the step forbids. The one-hour bound is covered by source, the compiled module and the unit tests, not by this live step.
