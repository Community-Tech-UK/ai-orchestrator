# Plan Queue reliability: installed-app checks

> **Found a defect while running these checks?** Record a reproduced defect in
> [the remediation register](livetest-remediation-register.md), with an index row and observed behaviour,
> root cause, required behaviour and acceptance. Add implementation notes to an active follow-up plan;
> do not add new work to a completed plan. Keep per-check evidence in this file. Before running a campaign,
> read [the campaign runbook](livetest-campaign-runbook.md).

Plan: [reliability plan](2026-11-05-plan-queue-reliability_plan.md).

**Status:** all seven checks passed. Checks 1 and 2 on 6 November, 3 to 6 on 12 November, and check 7 on 14 November 2026
after the LT-1121 fix (a failed start is now counted before the job is parked, so a shared start fault sets aside at most
two jobs and the rest wait). Check 7 failed on 12 November; that result and the defect are kept in the earlier evidence
and in [the remediation register](livetest-remediation-register.md). Evidence is in "Evidence run: 12 November 2026" and
"Evidence run: 14 November 2026" below. Check 4 was re-measured on 14 November after a verifier found one slow handoff left unexplained; it still passes, and the
one slow case is explained and recorded as a follow-up. Open item: the fix is in the branch and has run only on a dev app built from it;
the installed app needs a rebuild to carry it.

**Prerequisites:** the installed Harness built at 09:31 on 6 November 2026 or later, which holds this work. A
disposable project with a runnable checklist and at least three small implementation plans, started from a session
in that folder, because `plan_queue_start` uses the caller's folder. Never run these against the real backlog first. Do
not restart James's app. No browser is needed; use the queue tools and the database (read-only).

**Why these are deferred:** unit and integration tests cover the scheduler, flow and gate runner with fakes. Only a real
run proves real sessions, real test runs and the live pump behave together.

## 1. Earlier discards moved to real fields — PASSED 6 November 2026

Steps: read `plan_queue_items` read-only.
Expected: 550 rows with `discarded_at`, none with the old text left, and migration 050 recorded.
Evidence: 828 parked rows, 550 discarded, 278 on the list; `050_plan_queue_item_discard` applied.

## 2. The hourly sweep dates kept work and removes nothing — PASSED 6 November 2026

Steps: count `refs/plan-queue/discarded/` in each repository, and read `discard_ref_expires_at`.
Expected: all 17 references still there, dated 30 days after the first sweep.
Evidence: 10, 3, 2, 1 and 1 references. All 17 rows expire 2026-12-06 10:05 UTC.

## 3. Only one checklist runs at a time — PASSED 12 November 2026

Steps: start two runs in two disposable folders, each with a saved checklist and two plans, with Workload at 5.
Expected: `checklist-run` events never overlap, and each test run's log shows `[test pool] 8 test worker(s)`. A check
that hits the time limit shows up as a `check-timeout` event and not as a failed verdict.
Why deferred: needs two real runs.

## 4. The longest-waiting job goes first — PASSED 12 November 2026, re-measured 14 November 2026

Steps: during check 3, compare when each job reached `awaiting-slot` with when it started checking.
Expected: the earliest waiter starts next, whichever run it belongs to, and a freed turn is taken within a few seconds.
Why deferred: needs real runs.

## 5. Undo a discard — PASSED 12 November 2026

Steps: discard a parked job holding code in the disposable project, then call `plan_queue_control` with
`restore-discarded`.
Expected: the branch returns at the same commit, the job is back on the list, and Retry landing or Resume works.
Why deferred: needs a real parked job. The button comes with step 6.3.

## 6. Full suite time with turns on — PASSED 12 November 2026

Steps: after check 3, read full test durations from `gates_json`, removing repeats.
Expected: about 10 minutes or less per full run, and no timeouts from overlap. Baseline: 25 of 33 timed out on 6 November.
Why deferred: needs real runs at normal Workload.

## 7. A shared fault holds the run — PASSED 14 November 2026 (after the LT-1121 fix; failed on 12 November)

Prerequisite: a build holding Part 2.
Steps: in a disposable project with four plans, make worker starts fail the same way, for example with a read-only
`.worktrees` folder, then put it right.
Expected: at most three jobs are set aside and the rest stay waiting (with the LT-1121 fix, at most two). The run shows "On hold" with the error, and live
work carries on. One job is tried after 10 minutes, and when it starts the hold lifts by itself. Resume lifts it at once.
Why deferred: needs a real run and a real fault.

## Evidence run: 12 November 2026

Run by a Plan Queue livetest worker (item `948eb61c`). Dev app built from the item's branch (`build:main`, a development
renderer build, and `build:aio-mcp-dist`), isolated profile `/tmp/aio-lt-queue-002fbe63`, debug port 9617, Workload 5,
driven over CDP with focus emulation on, through the same `planQueue*` calls the page makes. Disposable git projects in
`/tmp/aio-lt-queue-002fbe63-proj/{a..m,t}`, each with small "write one text file" plans and a saved checklist. Real Claude
workers and Codex checkers ran every job. All times are local, read from `plan_queue_item_events` and
`plan_queue_verdicts.gates_json` in the profile's `loop-mode.db`.

Set-up notes. (1) Without `npm run build:aio-mcp-dist` every triage session ended "without answering" and both first runs
went On hold at 09:23 and 09:24. That was my build, not the queue, but it was a real shared fault (see check 7). (2) Because
the checklist for a run is the saved list for its folder, I saved a stand-in list per disposable folder: `sleep 25` plus a
three-spec `npm run test:quiet` for checks 3 and 4, and the real full-suite `npm run test:quiet` for check 6. (3) The
session was stopped for about an hour between 10:56 and 14:47, so I relaunched the same profile for the last parts of
checks 5 and 7.

### 3. Only one checklist runs at a time: PASSED

Four rounds of real runs in two folders at once (rounds 1 to 3 below), and one more app for the time limit.

- No overlap. Round 2 (09:40 to 09:48, runs `a` and `b`, three plans each): check windows were b4 09:41:07.1 to 09:41:40.0
  (32.95 s), group b3+b5 09:41:40.07 to about 09:42:10.2 (30.1 s), group a3+a4+a5 09:42:13.4 to about 09:42:41.4 (27.9 s).
  Each began after the one before it ended. Round 1 (b1, b2, a1, a2) and round 3 (below) were also strictly one at a time,
  across both folders.
- Worker count. All nine `test:quiet` logs written that morning (two from my own trial runs, seven from queue checks) (`_scratch/test-run.pid-*.log`) open with
  `[test pool] 8 test worker(s)`, including 18.0 of 18 cores busy at the start (09:36:12). The three full-suite runs of
  round 3 report "8 test worker(s)" in their progress lines.
- Time limit. A separate dev app (profile `/tmp/aio-lt-queue-002fbe63-t`, port 9618) ran one job whose only check was
  `sleep 3000`. At 10:35:41 the history holds `check-timeout {"command":"sleep 3000","durationMs":2700020}` (45 minutes),
  then "The checks did not finish in time, which says nothing about the work." and the job went back to `awaiting-slot`.
  The database holds 0 verdict rows for it, so the timeout was not recorded as a failed verdict. I stopped the app after
  the retry started.

### 4. The longest-waiting job goes first: PASSED on order; timing caveat

Round 2 jobs reached `awaiting-slot` in this order: b4 09:41:06.96 (took the turn at once), b3 09:41:09.17, a3 09:41:09.86,
a5 09:41:13.89, a4 09:41:14.36, b5 09:41:14.72. Checks started in that order across both runs: b3 at 09:41:40.07 (waited
30.9 s, matching its entry time), a3 at 09:42:13.41 (63.5 s), then a5, b5 and a4 together at 09:42:44.77 to .09 (90.5 to
91.7 s), which are three jobs sharing group results, released within 1.3 s of each other. Round 3 (full suite): a7 ran
first, then a6 (09:50:48.7), then b7 with b6 (09:50:52.3, 09:50:54.3), then c1 (09:51:14.0), the same order as they
arrived. Freed turns were taken after 0.03 s (b4 to b3), 3.2 s, 3.4 s, 0.1 s and 2 s. One handoff was slower: after the
eight-minute b6+b7 run, b6 started at 10:11:39 and c1 at 10:11:52, 12 to 25 s after the measured command time ended
(the machine's load average was 43 to 70, and the run's setup and clean-up time is not recorded separately). Order met;
"within a few seconds" met for five of the six handoffs I could time. This measure (end of the check command to the
start of the next one) is not the same as "a freed turn is taken", and the history had no record of what happened in
between, so the slow handoff was left unexplained on 12 November. The 14 November re-measure below explains the same
pattern and closes it.

### 5. Undo a discard: PASSED

Project `c`, one plan, a checklist of `test -f <gate file>` (absent) and `maxRounds` 1. The worker made its files, the check
failed, and the job was set aside `round-limit` with branch `queue/2026-11-12-greeting-c1-7a82ab` at
`1f7162d2599253c3ad67e6841f265b82ba647f2a`. `discard-item`: the branch disappeared, `refs/plan-queue/discarded/5095f75d-...`
held `1f7162d`, `discardedBy` James, and `discardRefExpiresAt` was exactly 30 days later (2,592,000,000 ms). Then
`restore-discarded`: the branch returned at `1f7162d2599253c3ad67e6841f265b82ba647f2a` (same commit), `discardedAt` was
null, the saved reference was gone, and the job was back on the list as `parked`. I created the gate file and used
`resume-item` at 14:50:22: the job went to `verifying` and had `landed` by 14:56. The page button was not
exercised; I used the same control the button sends.

### 6. Full suite time with turns on: PASSED

Round 3, Workload 5, two folders with the real `npm run test:quiet` checklist, read from `gates_json`: a7 376,723 ms
(6.3 min), a6 376,638 ms (6.3 min), the shared b6+b7 run 474,134 ms (7.9 min). All exit 0, `timedOut` false, classification
`passed`, none a repeat. Baseline on 6 November: 25 of 33 timed out. Now 0 of 3 distinct full runs timed out, each under
10 minutes, even with the machine load average at 25 to 43 at landing. The checks ran one at a time (a7, a6, then b6+b7,
then c1).

### 7. A shared fault holds the run: FAILED on one point (LT-1121); the rest worked

Disposable projects with a read-only `.worktrees` folder, so each start failed with
`EACCES: permission denied, mkdir '.../.worktrees/queue'`.

- FAILED: "at most three jobs are set aside and the rest stay waiting". Default run (3 worker slots, 4 plans), runs `f` and `g`:
  all four jobs went to `preparing` within 4 ms and were parked `worktree-error` within 100 ms (run `f`: 09:54:07.754 to
  .831). Workload 5 raises the slot count to 5, so the pump launches every job at once. Six-plan runs: `h` parked 5 and left 1
  waiting, `k`, `l`, `m` the same; `i` and `j` parked all 6. With nothing left waiting, `f`, `g`, `i`, `j` ended `completed`
  and nothing was left for a trial. Filed as LT-1121.
- Worked: the run shows "On hold ... Last error: EACCES ...", and the hold text names the error.
- Worked: one job is tried after 10 minutes. Run `h` (hold set 09:56:01, fault still in place): trial `h6` at 10:06:02.83,
  failed the same way and went back to `queued` ("Waiting for the run to come off hold"), never set aside; second trial 30
  minutes later at 10:36:06.59, same result. After I fixed the folder and relaunched, the trial at 15:09:02.90 started the
  worker (`preparing > working` at 15:09:03.81), the job ran to `verifying`, and the hold lifted by itself.
- Worked: Resume lifts it at once. Run `l`, folder fixed, hold present, `resume`: `holdReason` null within 10 ms; `l6` then
  started at 15:12:47.7. An earlier, accidental case agrees: the unbuilt-bridge triage hold on run `b` cleared in under 3 s
  after Resume (09:26:39), and run `a`'s hold lifted by itself when its first trial started at 09:33:30.
- Not tested: "live work carries on" during a hold (no worker was running when a hold began, because every start failed).

### Cleanup

Both dev apps and the renderer server were stopped, every session terminated and every leftover run cancelled; the
profiles, disposable projects, database copies and helper scripts under `/tmp/aio-lt-queue-002fbe63*` were removed. No
code was changed; the only repository change is the LT-1121 row and section in the remediation register.

## Evidence run: 14 November 2026

Run by a Plan Queue livetest worker (item `948eb61c`), resumed after check 7 failed on 12 November (LT-1121). The fix was
made in the item's branch first: `PlanQueuePreparationErrors.defer` now counts a failed start with the run breaker before
the job is parked, and `PlanQueueRunBreaker.isHeldFault` sends any start that hits the fault the run is held for back to
`queued` (the trial, and every start already in flight when the hold began). The third matching failure sets the hold and
waits like the rest, so at most the first two are set aside.

Set-up. Dev app built from the branch (`build:main`, `build:aio-mcp-dist`, the renderer already served on :4567), isolated
profile `/tmp/aio-lt-queue-002fbe63`, debug port 9620, focus emulation on, driven over CDP through the same `planQueue*`
calls the page makes. **Run on this Mac, not the test Mac**: I first started the copy on the test Mac, but it only has
Claude, and a queue run refuses to start without a checker from another provider (`no installed provider other than claude
is available for verification`), so I stopped it and used this Mac, where Codex is installed. Workload 5, Claude workers
and Codex checkers. Disposable git projects in `/tmp/aio-lt-queue-002fbe63-proj/{p,q,r,s}` (hooks disabled inside those
throwaway repos, because the global hook refuses to commit `_plan.md` files), each with a saved checklist of `true`. Times
are local, read from `plan_queue_item_events` in the profile's `loop-mode.db`. A slip of mine: my first two attempts to start
`q` and `r` pointed at project `p` by mistake and made two empty runs that finished at once (`8937a5b2`, `ddfb378f`); they
did not touch run `p` (`2e3b4c32`) and the runs below are the correct ones.

### 7. A shared fault holds the run: PASSED

Fault: the project's `.worktrees` folder read-only, so each start failed with `EACCES: permission denied, mkdir ...`.

- **At most two set aside, the rest stay waiting (the LT-1121 failure).** Run `p`, four plans (the 12 November case that lost
  all four): all four went `queued > preparing` at 08:52:18.712 to .713. Then p2 and p3 went back to `queued` ("Waiting for
  the run to come off hold", 08:52:18.794 and .799) and p1 and p4 were parked `worktree-error` (08:52:18.802 and .807). Final:
  2 parked, 2 waiting, run "On hold". Run `q`, six plans: five launched together at 08:53:36.16; q4, q5 and q3 went back to
  waiting (.240 to .245), q1 and q2 were parked (.245, .250); 2 parked, 4 waiting. Run `r`, six plans: 2 parked, 4 waiting,
  the same.
- **The run shows "On hold" with the error.** The run's hold text read "No new work is starting, because three jobs failed the
  same way. Work in progress carries on, and Harness will try one job again shortly. Last error: EACCES: permission denied
  ..." in all four runs.
- **Live work carries on during a hold (not tested on 12 November).** Run `s`, eight plans. Five workers were up (five
  worktrees in `.worktrees/queue`) before I made `.worktrees/queue` read-only at 08:55:04. At 08:57:40.34 to .57 the next
  three starts failed as slots freed: s6 and s7 parked, s8 back to waiting, and the run went on hold. s1, s2, s3 and s5 landed
  at 08:57:37 to 08:58, and s4, still being checked when the hold began, was `verifying` until it landed at about 09:00:50,
  all under the hold. The held run's only other job, s8, stayed `queued`.
- **One job is tried after 10 minutes, and when it starts the hold lifts by itself (fault put right).** Run `p`, hold set
  08:52:18.8, I made `.worktrees` writable at 08:53:54. The trial started p2 at 09:02:22.38 (10 min 3.6 s after the hold),
  `preparing > working` at 09:02:22.516, and p3 started 0.14 s later at 09:02:22.52 while the hold was already gone: the run's
  hold text was empty at the next read (09:04:18) and both jobs went on to `verifying` with Codex checkers.
- **A trial that meets the same fault goes back in line, never set aside (fault still there).** Run `r`, hold set at
  about 08:53:37: trial r3 started at 09:03:37.396, hit the same EACCES and went `preparing > queued` ("Waiting for the run to
  come off hold") at 09:03:37.444. It was never parked and the run stayed on hold.
- **Resume lifts it at once.** Run `q`, folder made writable at 08:53:54, Resume at 08:53:57. The hold text was empty at the next
  read, and the four waiting jobs (q3 to q6) started workers at 08:53:57.21 to .51 (within 0.3 s).

### Gates and tests

Before the live run: `plan-queue-safety.spec.ts`, `plan-queue-run-breaker.spec.ts` and `plan-queue-error-class.spec.ts`
passed (36 tests), including a new spec that launches five starts failing the same way in one pass and expects at most two
set aside, and a spec for a start that hits the held fault. The whole `src/main/plan-queue` folder ran 2050 tests; the one
failure was `plan-queue-coordinator-routing.spec.ts` "holds a run when jobs keep failing the same way", which expected three
parked and one waiting. That is the old behaviour this fix removes, so I changed it to two parked and two waiting; it passes (42
tests in that file). `npm run checks` passed all seven (typecheck, spec typecheck, lint, ts-max-loc, ui-hints, build:main,
build:renderer). The full suite ran 46,816 passed and 2 failed, both in `scripts/remote-checks/remote-run.linux.spec.ts`
("reports no slot when all of them stay busy past the wait"), a machine-timing test on the Windows PC; run on its own the
file passes (22 of 22). Not otherwise investigated.

### 4. The longest-waiting job goes first: re-measured under normal load, PASSED

Re-run on 14 November because the 12 November evidence left one handoff at 12 to 25 s unexplained. Same dev app and
profile as above (this Mac, Workload 5, load average about 6 to 17), six disposable projects `a` to `f` with four plans
each, 24 jobs. Each run's checklist was one command that wrote `S <ms> <folder>` when it started and `E <ms> <folder>`
20.0 s later to a log file, so the end of every check is known to the millisecond rather than inferred. Start times of
each check come from the `checklist-run` events, and arrival times from `awaiting-slot` events in `loop-mode.db`.

- 12 checks ran, never overlapping (each started after the previous `E`). Time from one check ending to the next
  starting, where another job was already waiting: 0.99, 1.11, 1.04, 2.29, 1.57, **8.62** and 0.50 s (seven handoffs).
  Four other gaps were 19.0, 13.1, 92.6 and 115.6 s, and in each one nothing was waiting: the next job reached
  `awaiting-slot` after the gap had begun (for example 44:36.86 against a check that ended 44:18.3), so those are idle
  time, not handoffs.
- The 8.62 s handoff, explained. A check ended at 09:41:34.08. The pump took the turn again within about 0.3 s: the
  `slot-wait` events record `freeToStartMs` of 1,287, 2,397, 3,143, 4,470, 5,570 and 6,950 for six jobs that started one
  after another, about 1.1 s apart (09:41:34.38 to 09:41:40.05). Five of them had waited 82 to 84 s, and no command ran
  for any of them (no `checklist-run` event; each went on to start a Codex checker), which fits jobs whose group's
  combined check had already run, so each only passed through the turn. The sixth, `d`, had arrived at
  09:41:21.8, later than all five, so it correctly went last, and its own command started at 09:41:42.68. Order was
  right and the turn was never idle. What the 8.6 s shows is that every job passing through takes about 1.1 s of the
  turn even when it runs no command (`startVerification` adds the job to `checklistTurns` at
  `plan-queue-item-flow.ts:483` for any job when the run has checks). That is a small cost per member of an already
  checked group, not a stall; no defect is filed because no stated requirement was broken and nothing was left waiting
  with a free turn.
- The slow 12 November handoff (b6+b7, 12 to 25 s, load average 43 to 70) may have the same cause (b6 started at 10:11:39
  and c1 at 10:11:52, with b6 and b7 sharing one combined check). That is my reading, not proven: that data was not kept,
  and the load was far higher.
- Verdict: the longest waiter went first every time, and a freed turn was taken within 0.3 s to 2.3 s in all seven
  handoffs. Only the time to the next *command* reached 8.6 s once, for the reason above. Check 4 stays PASSED, with that
  follow-up recorded for a later change: let a job whose group result is already cached skip the turn.

### Not tested

- The Plan Queue page's own "On hold" banner as drawn on screen; I read the run's hold text from the same call the page uses.
- The installed app. It does not carry the fix until it is rebuilt.

### Cleanup

All runs cancelled (`p`, `r`, `s`; `q` had finished) and the six sessions terminated; the dev app was closed over CDP and
no process using the profile remained. The generated Codex protocol file the launch rewrote (a newer local Codex version) was
restored. Profile, disposable projects and helper scripts under `/tmp/aio-lt-queue-002fbe63*` are removed after this report.

The check 4 re-measure on 14 November ran in a second dev app (profile `/tmp/aio-lt-queue-002fbe63`, port 9620). It used
the renderer another session already served on :4567 and changed no code. All six runs completed, the app was closed
over CDP, and the profile, the six disposable projects, the timing log and the helper scripts were removed.

## Evidence run: 7 December 2026

Resumed after waiting for provider usage. All seven checks were already recorded as passed, so no check was re-run live and
no dev app was started. Confirmed from the branch (`queue/2026-11-05-plan-queue-reliabil-8a8f4b`, which now equals `main`
at `b7eaeab85`): the LT-1121 fix is in the tree (`PlanQueueRunBreaker.isHeldFault` at `plan-queue-run-breaker.ts:92`, used by
`plan-queue-error-class.ts:52`), the register row for LT-1121 reads "source fix verified", and the three unit spec files
that cover it (`plan-queue-run-breaker`, `plan-queue-safety`, `plan-queue-error-class`) pass: 36 tests, run on the Windows PC.
Still true from the 14 November run: the installed app carries the fix only after a rebuild, and the Plan Queue page's
"On hold" banner as drawn on screen was not looked at.
