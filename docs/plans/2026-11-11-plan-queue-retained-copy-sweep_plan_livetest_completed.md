# Plan Queue clears its old hidden copies of plans: installed-app checks

> **Found a defect while running these checks?** Record a reproduced defect in
> [the remediation register](livetest-remediation-register.md), with an index row and observed behaviour,
> root cause, required behaviour and acceptance. Add implementation notes to an active follow-up plan;
> do not add new work to a completed plan. Keep per-check evidence in this file. Before running a campaign,
> read [the campaign runbook](livetest-campaign-runbook.md).

Plan: [2026-11-11-plan-queue-retained-copy-sweep_plan_completed.md](2026-11-11-plan-queue-retained-copy-sweep_plan_completed.md).

**Status:** both checks run 7 December 2026 and passed (evidence below). Not renamed; the coordinator closes it after the verifier.

**Prerequisites:** the installed Harness rebuilt from a main commit that contains `src/main/plan-queue/plan-queue-recovery-copies.ts`,
running for at least an hour. Do not restart James's app to get there; wait for his next rebuild. No browser is needed. No queue
run is needed either: the sweep runs on the queue's timer when nothing is queued.

**Why these are deferred:** unit tests cover the name match, the age rule, links, folders, failures and the hourly limit,
and a pump test covers the wiring. Only the installed app proves the timer reaches the sweep and the real database gives the
right folders.

## 1. Week-old copies are gone, younger ones stay

Steps: run from the repository root, read-only:

```bash
node -e '
const fs=require("fs"),p=require("path"),week=7*864e5,now=Date.now();
for (const d of ["docs/plans","docs/specs","/Users/suas/work/communitytech/docs/plans"]) {
  let old=0,young=0;
  for (const n of fs.readdirSync(d)) if (/^\..+\.aio-(retained|prepared)-/.test(n)) {
    fs.lstatSync(p.join(d,n)).ctimeMs < now-week-2*36e5 ? old++ : young++; }
  console.log(d,"older than a week:",old,"younger:",young); }'
```

Expected: "older than a week" is 0 in every folder (the two-hour margin covers the hourly timer), and "younger" is not
0 in `docs/plans` while the queue is editing plans.

## 2. The app log records what it removed

Steps: `grep "removed old recovery copies" "$HOME/Library/Application Support/harness/logs/app.log"*`.

Expected: lines naming a folder and a count from after the rebuild, if any copies had reached a week by then.
No "could not remove a recovery copy" warnings.

## Evidence run — 7 December 2026

Run by the Plan Queue livetest worker, read-only, against the installed Harness (no dev app was started; neither check
needs one, and nothing was restarted). Prerequisite check: the installed app's `app.asar` was rebuilt at 00:25:06 on
7 December and the app has logged an hourly sweep line at :30 past each hour since (01:30, 02:30, 03:30, 04:30 UTC), so it
had been running well over an hour when the checks ran at 04:37 UTC. The source file `plan-queue-recovery-copies.ts`
last changed in commit 605957757 (12 November), well before that rebuild; its sweep lines appear in the log from
1 December onward.

### 1. Week-old copies are gone, younger ones stay — PASS

The command from the check, run from the root checkout at 04:37 UTC on 7 December:

```
docs/plans older than a week: 0 younger: 77
docs/specs older than a week: 0 younger: 0
/Users/suas/work/communitytech/docs/plans older than a week: 0 younger: 0
```

"Older than a week" is 0 in all three folders, and "younger" is 77 in `docs/plans` (the queue is editing plans), as expected.

### 2. The app log records what it removed — PASS

`grep "removed old recovery copies" app.log*` found 81 lines, all level info, subsystem `PlanQueueRecoveryCopies`, from
1 December 01:02 UTC to 7 December 04:30 UTC. Four of them are after the 00:25 rebuild, all for the `docs/plans` folder
of this repository (removed counts 1, 1, 1, 2). Totals by folder across the log: `ai-orchestrator/docs/plans` 148,
`ai-orchestrator/docs/specs` 1, `communitytech` 8, `communitytech/docs/plans` 4, and 48 across the six
`work-finder-reset-2026-11-22` phase folders, so the real database supplies the right folders. `grep "could not remove a recovery copy"`
over every `app.log*` file: 0 lines. No warnings or errors from that subsystem at all.

No defect reproduced; nothing filed in the remediation register. Stale plan text: none found.
