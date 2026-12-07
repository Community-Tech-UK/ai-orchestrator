# Measure the queue (Phase 2): live checks

Status: checks 1 to 3 passed on 12 November 2026 against a dev app built from the queue worktree; check 4 passed on 7 December 2026 against the running Harness's real queue history (evidence below). All four checks have evidence. One cosmetic defect filed as LT-1030. Deferred from [2026-11-04-pq-a5-measure_plan.md](2026-11-04-pq-a5-measure_plan.md); only the queue coordinator may close it.
Prerequisites: the integrated build of this change installed and restarted as the running Harness app (restarting is James's decision, never a worker's: live sessions would end), and a scratch git repository with a base branch and a `package.json` that defines the default checklist's npm scripts (as `defineDefaultScripts` does in the coordinator spec).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md), [standing register](livetest-remediation-register.md). A reproduced defect becomes a new `LT-NNN` row in the register (`node scripts/next-lt-id.mjs`); per-check evidence stays here.

What the worker already proved in-loop (not deferred): every measure computed from fixture events and verdicts, the timing rows written by a whole run against a temporary git repository (both sessions' start and end with provider and model, one landing time with the pre-commit check's machine load), slot waits through the scheduler, usage waits, the page and the status tool in plain words, and that a failing timing write never reaches the queue. These checks need the real app, real providers and real time.

## 1. Queue health shows on the page of the rebuilt app

- [x] Open the Plan Queue page, Now tab. (Passed 12 Nov 2026, see the evidence run below.)
- Expected: a "Queue health, last 14 days" section with nine labelled lines and a Refresh button. Lines built from finished work (attempts that land, documents that land, passed checks that did not land, passed the first check, rounds spent on items that were set aside) show real percentages; the timed lines read "Nothing measured yet" until a run has finished on this build. Pressing Refresh reloads without an error banner.
- Why deferred: needs the rebuilt, restarted app.

## 2. A real run leaves timings and fills the timed lines

- [x] (Passed 12 Nov 2026, see the evidence run below.) In the scratch repository, start a Plan Queue run with one small plan and real providers. When it lands, call `plan_queue_status` (no run id) and read `queueHealth`.
- Expected: "Time a check takes" and "Time to land" show a typical time with a count of 1; "Time to land" lists its steps (including the pre-commit check). Read-only SQL on the app's queue database shows `session-start` and `session-end` rows for the worker and the checker (provider and model filled), one `landing-timing` row with `outcome` `landed`, and `loadStart` and `loadEnd` numbers. `plan_queue_status` output stays compact: the health block is under 1.5 KB.
- Why deferred: needs real provider sessions and a real pre-commit run.

## 3. A slot wait is recorded and the next start follows quickly

- [x] (Passed 12 Nov 2026, see the evidence run below.) Start a run with `worker_slots: 1` and two small plans.
- Expected: one `slot-wait` row for the second plan (`kind` `worker`), with `freeToStartMs` under 60000, which is the "Free slot to next start" target.
- Why deferred: needs real timing on a real scheduler.

## 4. Comparison with the baseline, two weeks after Phase 5 lands

- [x] (Passed 7 Dec 2026, see the second evidence run below.) Two weeks after Phase 5 is on `main`, read Queue health and compare with the baseline table in the plan's as-built notes (attempts that land 39% against 70% or more; passes not landed 29% against 5% or fewer; free slot to next start under 1 minute). Record the first Phase 2 week's figures for "rounds spent on items that end parked" as the baseline for the half-as-many target.
- Why deferred: the comparison point does not exist yet.

## Evidence run — 2026-11-12 (queue livetest worker)

**Setup.** Worktree of branch `queue/2026-11-04-pq-a5-measure-plan-6f52ee`: `npm run build:main`, `npx ng build --configuration development`, and `npm run build:aio-mcp-dist` all exit 0. Dev app launched with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-006f52ee`, `--remote-debugging-port=9561`, focus emulation on, a fresh profile, and a scratch git repository (base branch `main`, a pre-commit hook that sleeps 2 s, small plans that each create one file). Driven over CDP with `window.electronAPI` (`createInstance` for a parent session, `planQueueStart`). Real providers: workers were Claude `opus[1m]`, checkers Codex `gpt-5.6-terra`. These checks ran on a dev app built from this branch, not on James's running Harness (restarting that is his decision); the code path is the same.

**Setup finding (not a defect).** The first attempt, before `build:aio-mcp-dist` had run, parked its only document as `triage-failed`: the dev app logged "Orchestrator-tools MCP not configured — aio-mcp SEA binary … missing", so the triage session had no `plan_queue_report_triage` tool. After building the aio-mcp binary and relaunching on a clean profile, triage, work, checking and landing all ran. Any dev-app queue run needs `npm run build:aio-mcp-dist` first.

### 1. Queue health shows on the page of the rebuilt app — PASS
- Plan Queue page, Now tab, empty profile: heading "Queue health, last 14 days" with the nine lines (Attempts that land; Documents that land; Passed checks that did not land; Passed the first check; Wait from a free slot to the next start; Time a check takes; Time to land; Time spent waiting rather than working; Rounds spent on items that were set aside) and a Refresh button. Every measured line read "Nothing measured yet"; "Rounds spent on items that were set aside" read "None". Four further lines from other plans (tests failing in more than one job, new findings from round 3 on, two full-test-run lines) sit below them.
- After the run in check 2 finished, the finished-work lines showed real percentages (100% of 1 attempt, 100% of 1 document, 0% of 1 passed check, 100% passed the first check).
- Pressing Refresh three times (empty, after run 1, after run 2): no alert or error banner (`[role=alert]`, `.error`, `.error-banner` all empty), values reloaded.
- Observation: "Full test runs on your test machines 97% (467 of 483)" shows in a throwaway profile. That line reads the machine-wide `scripts/remote-checks` run log by design (`plan-queue-test-machine.ts`), so it is not isolated by the profile path. It is not part of this plan's nine lines.

### 2. A real run leaves timings and fills the timed lines — PASS
Run `2d5b9ffe` (one plan, default slots): discovered, working, verifying, landing, landed, round 1. Read-only SQL on `/tmp/aio-lt-queue-006f52ee/loop-mode/loop-mode.db`, table `plan_queue_item_events` (payloads in `detail_head`):
- `session-start` worker `{"provider":"claude","model":"opus[1m]"}` and `session-end` (role, instanceId) 07:26:18 to 07:26:40.
- `session-start` checker `{"provider":"codex","model":"gpt-5.6-terra"}` and `session-end` 07:26:42 to 07:29:41. (Provider and model are on the start rows; end rows carry role and instance id, as `plan-queue-timings.ts` documents.)
- One `landing-timing` row: `{"outcome":"landed","commitCheckMs":2175,"publishMs":164,"totalMs":3139,"loadStart":3.35,"loadEnd":3.35}`, preceded by a `landing-start` row.
- Page after the run: "Time a check takes: 3 min typically (1 checks)"; "Time to land: 3 seconds typically (1 landings): the pre-commit check 2 seconds, adding it to the base branch 0 seconds"; "Time spent waiting rather than working: 0% (0 seconds waiting …, 3 min working)".
- `plan_queue_status` with no run id, called by the parent session through the orchestrator MCP tool: `queueHealth` came back with the same wording; the health block is 886 characters (under the 1.5 KB limit) and the whole tool result 1,513 characters (the parent's own count of the text; not re-measured).
- Wording quirk found here: "1 checks", "1 landings" for a count of one. Filed as LT-1030 (P3).

### 3. A slot wait is recorded and the next start follows quickly — PASS
Run `a3fd7147` with `config.workerSlots: 1` and two plans (b, c). The first plan worked, was checked and landed (landing-timing 07:36:00); the second sat `queued` from 07:31:58 until a slot freed. One `slot-wait` row, for the second plan: `{"kind":"worker","waitedMs":243007,"freeToStartMs":498}` at 07:36:01, followed immediately by its worker `session-start`. `freeToStartMs` 498 is under the 60,000 target. The page then read "Wait from a free slot to the next start: 0 seconds typically (1 starts)" (LT-1030), and "Time spent waiting rather than working: 29% (4 min waiting for a free slot or for usage, 10 min working)". The one-slot worker keeps its slot through checking and landing, so the wait covers the whole first attempt; both plans landed in round 1 and the `usage-wait` rows are absent (no provider ran out of usage).

### 4. Comparison with the baseline — NOT RUN (open)
Needs real queue history from two weeks after Phase 5 is on `main` (today is 12 Nov 2026, and the Phase 2 build has not run on James's real queue for a week yet). Remaining action: on or after the comparison date, read Queue health in the running Harness and compare with the plan's baseline table, and record the first week's "rounds spent on items that end parked" figure as the half-as-many baseline. Only the passing of time can satisfy this; no James decision is involved.

### Cleanup
Parent session terminated; dev app (main pid 33684) and the static renderer server stopped; `/tmp/aio-lt-queue-006f52ee*` profile, scratch repository and helper scripts, `dist/renderer-dev` and `_scratch/lt-*` removed. A build side effect (`app-server-protocol.gen.ts` version string) was reverted. The only tracked change in the worktree is the new LT-1030 row and section in `docs/plans/livetest-remediation-register.md`.

## Evidence run — 2026-12-07 (queue livetest worker, resumed after a usage wait)

Check 4 only; checks 1 to 3 are as recorded above and were not rerun. Source: the running Harness's real queue history, read through the `plan_queue_status` tool (no run id) and, to cross-check it and to get the baseline week, read-only SQL (`sqlite3 -readonly`) on `~/Library/Application Support/harness/loop-mode/loop-mode.db`, using the same counting rules as `plan-queue-health.ts` (an attempt is an item whose first `preparing` event falls in the window; only landed or parked items count). No dev app was started, nothing was written, no setting was changed.

### 4. Comparison with the baseline — PASS

**Is the comparison date here?** Yes. Phase 5 is `pq-b3`, `pq-c1` and `pq-c2` in the programme plan; their plan commits are on `main` dated 8 November 2026 (`7dee96ac8`, `b3f5af385`, `d5a1195d3`), so two weeks later was 22 November. The tool's 14-day window on 7 December covers roughly 23 November to 7 December, entirely after that point.

**Figures now** (`queueHealth` from `plan_queue_status`, 7 Dec 2026; the SQL cross-check gave identical counts: 278 finished attempts, 236 landed, 234 passed, 3 passed and parked, 42 parked items, 35 rounds):

| Measure | Baseline (plan) | Target | Now | Met |
|---|---|---|---|---|
| Attempts that land | 39% | 70% or more | 85% (236 of 278) | yes |
| Passes not landed | 29% | 5% or fewer | 1% (3 of 234 passed checks) | yes |
| Free slot to next start | first Phase 2 week | under 1 minute | 2 seconds typically (810 starts) | yes |
| Rounds spent on items that were set aside | first Phase 2 week (below) | half of that | 35 rounds on 42 items in 14 days | yes (see below) |

Other lines on the same block, for the record: documents that land 80% (155 of 194); passed the first check 55% (143 of 258); a check takes 5 min typically (454 checks); time to land 7 seconds typically (208 landings; checks after the merge 27 seconds, pre-commit check 2 seconds, adding to the base branch 1 second); "Time spent waiting rather than working" 89% (1985 h 9 min waiting for a free slot or usage, 255 h 13 min working).

**Baseline for "rounds spent on items that end parked" (the half-as-many target).** The first Phase 2 week is taken as the first seven days of timing rows in the real queue database. The first row is 5 November 2026 18:38 UTC (James's rebuild and restart is dated 10 November in the programme plan, but timing rows exist from 5 November in this database, so I used the first row as the start). Same counting rules, items first prepared from 5 Nov 18:38 to 12 Nov 18:38:

- 252 finished attempts, 186 landed (74%), 174 passed, 6 passed and parked, **66 items set aside, 130 rounds on them**.
- By park reason (items / rounds): needs-james 24/40, round-limit 15/51, missing-document 8/0, needs-setup 6/9, worktree-error 4/2, cancelled 4/9, land-blocked 3/17, no-progress 2/2.
- Free slot to next start that week: median 1.33 seconds over 3,870 slot-wait rows (all kinds, not only worker starts, so not the same population as the page's 810).
- The alternative reading (seven days from 10 November 00:00 UTC) gives 303 finished attempts, 219 landed, 84 items set aside, 149 rounds; it makes the comparison easier, so the 5 November reading is the stricter baseline and the one to quote.

**Reading the half-as-many target.** Now: 35 rounds on 42 items in 14 days, which is about 17.5 rounds a week against 130 in the baseline week, and 0.13 rounds per finished attempt against 0.52. Both ways it is well under half. By park reason now (items / rounds): needs-james 21/29, needs-setup 17/6, cancelled 4/0; no round-limit, land-blocked, worktree-error, no-progress or missing-document parks at all.

**Limits of this comparison.**
- The plan's target is rounds on items that end parked "for non-code reasons". The Queue health line counts every set-aside item and does not split by reason; the park-reason breakdown above is from SQL on `park_reason`, and I did not classify each reason as code or non-code (the baseline's largest group, round-limit at 51 rounds, is plausibly code-related, and it has disappeared). Whichever way they are grouped, needs-james (40 then, 29 now, over twice the span) is the largest remaining group.
- "Passed plans left open (50 in 6 weeks)" and "hook timeouts sent back to a worker (7 in 4 days)" are in the plan's target table but are not Queue health lines and are not part of this check; I did not measure them. "Passes not landed" (3 in 14 days) is the closest related measure.
- A before and after comparison across different workloads and many other changes (Phases 3 to 6 and unrelated work landed in between) shows the targets are met, not which change caused it.
- The "waiting rather than working 89%" line sums waits across every queued item, including long waits for a slot; it is not one of the targets and I did not investigate it.

### Cleanup
Nothing to clean up: no dev app, no profile, no scratch files were created. The only file changed is this document.
