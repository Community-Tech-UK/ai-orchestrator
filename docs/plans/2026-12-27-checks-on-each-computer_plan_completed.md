# Run several Plan Queue full checks at once, with a limit for each computer

## Status

Completed 29 December 2026. Asked for by James on 27 December 2026 (`lanternhq/_scratch/harness-check-throughput_prompt.md`).

- Built: steps 1 to 4, committed in `ae53b9b69` and `806e7b2d3`, installed since the 28 December 10:30 UTC build. Project checks, full suite and independent review passed. `370bb2e3d` and `846053149` are in the build running since 29 December 16:59 UTC.
- Shown live: the waiting order kept through the restart, up to five checklists at once, one shared by three builds, one at most on this Mac, Lantern HQ's check on the test Mac.
- Measured: 5.8 checks an hour against 3.9, each taking about twice as long. Failures rose; causes under "Final figures".
- James said no on 28 December to turning off "Checks" for the test Mac, and asked for PHP there instead. On 29 December he agreed that Lantern HQ's go first there (committed in `846053149`, installed).
- Decisions: the PC takes 3 checklists, the test Mac 1 and this Mac 1. The queue picks the computer before a checklist starts. A lower number on the Computers page wins. Lantern HQ's goes only to a test Mac.
- To weigh: this Mac's load limit holds every new checklist, those bound for another computer included. It stays, as asked.
- Replaces the "one checklist at a time" rule in [Use other computers first](2026-12-24-queue-other-computers-first_plan.md) and step 1.2 of [Queue reliability](2026-11-05-plan-queue-reliability_plan.md). The 80% option stays off.

## Starting point (installed app's queue history)

| Period | Full checklists | An hour while busy | Median | Slowest tenth | Passed | Timed out |
| --- | --- | --- | --- | --- | --- | --- |
| 20 to 27 December | 400 | 3.9 | 13.1 min | over 22.8 min | 345 (86%) | 5 |
| 25 to 27 December | 197 | 3.8 | 14.9 min | over 22.1 min | 164 (83%) | 1 |
| After: 28 December, 00:59 to 04:07 UTC | 19 | 6.1 | 24.2 min | over 34.8 min | 15 (79%) | 0 |
| Of those, from 02:13 (none of this session's own test runs) | 10 | 5.7 | 24.2 min | over 30.9 min | 9 (90%) | 0 |

The two "after" rows are a small sample with the test Mac unused. Four at most ran at once (02:35:36 UTC). 53 tries went back to waiting because the PC had no free place. "Timed out" counts whole checks stopped by the queue's limit, not single tests.

Outcomes one by one, from `by-project.mjs <since> <until>` (28 December):

| Project | Before: 20 December 00:00 to 27 December 21:00 UTC | After: 28 December 00:59:04 to 04:07:45 UTC |
| --- | --- | --- |
| Harness | 340: 290 passed, 28 sent to fixing, 13 shared checks failed, 5 stopped by the time limit, 4 at the round limit | 11: 9 passed, 1 sent to fixing, 1 shared check failed |
| Lantern HQ | 46: 42 passed, 3 sent to fixing, 1 at the round limit | 5: 3 passed, 2 sent to fixing |
| One More Floor | 12: 11 passed, 1 at the round limit | 4: 3 passed, 1 sent to fixing |
| Work Finding | 2 passed | none |

- Before, 55 of 400 failed (14%). Each has a failed command in the verdict of that same attempt, or is recorded as a time-limit stop (5) or a failed shared check (13). After, 5 of 20 (25%) up to 04:07:45 UTC. The 19-check row above ends at 04:07:04.876 UTC, at 4 of 19 (21%), before the fifth failure at 04:07:43.
- Computer: the 11 Harness checks are recorded on the PC. The 9 others have no computer recorded. They ran on this Mac by the installed code, which has no other route for those projects, and none of their results names another computer. The earlier checks have no recorded computer either, so a before figure for each computer can't be given.
- On the PC, 2 of 11. One was a fault in the build's own code (a duplicate import). The other was the shared check of three builds; its cause was not kept, and its first build then passed alone.
- The other 3 of 9. Two were Lantern HQ's `lists-page.component.spec.ts` passing its 5-second limit, in two different builds; load is the likely cause but unproven. One was a Gradle build whose background process disappeared; the build's worker blamed Harness's clean-up of leftover programs. Its next try, 03:10 UTC, was refused on that saved result without running again, because no code had changed.

Effectively one ran at a time. Measured with `_scratch/check-throughput/measure.mjs <since> [until]`, which only reads. Tries that went back to waiting (11 and 8) are left out here and must be left out afterwards too.

### Final figures (28 December)

| | 20 to 27 December | 28 December, 00:59 to 07:23 UTC (steps 1 to 3) | 28 December, 10:49 to 13:38 UTC (step 4 too) |
| --- | --- | --- | --- |
| Full checklists | 400 | 34 | 15 |
| An hour while busy | 3.9 | 5.5 | 5.8 |
| Median | 13.1 min | 26.7 min | 27.5 min |
| Slowest tenth | over 22.8 min | over 31.2 min | over 48.7 min |
| Passed | 345 (86%) | 27 (79%) | 11 (73%) |
| Timed out | 5 | 0 | 1 (test Mac) |

- Last column: the PC passed 6 of 9, One More Floor here 4 of 4, Lantern HQ on the test Mac 1 of 1, Harness on the test Mac 0 of 1. A small sample.
- The PC's 3 failures were all `check:ts-max-loc`: `c9af66fc1` left two files on main over their recorded length. Not the computer or the load.
- The queue can't tell that such a failure is already on main, because `extractVerifyFailureKeys` returns nothing for that output, so the builds are blamed. Older than this plan; not fixed here.
- Harness on the test Mac: `00097422` lost its connection after 35 minutes, `878c6958` was stopped at 45 minutes. On its second try, started 12:53 UTC, its own commands had ended by 13:32 and the comparison with main was still running at 13:44, so the queue had no result. Over 32 earlier runs the full suite there took a median of 32 minutes.
- At 13:42 UTC four Lantern HQ builds were waiting for checks, the longest since 10:54. The test Mac is the only computer that can take them, and one checklist at a time runs there.
- "Checks" off for the test Mac keeps Harness checklists away, as they need Tests and Checks, and still lets Lantern HQ's through, as it needs only Tests (`takes` in `queue-check-placement.ts`, `harness-remote-check.js`). Sessions' own `npm run checks` then go to the PC only. The Mac-only tests of a run on the PC still go to the test Mac, in one of its own three places, which the queue's limit of one doesn't count.

## Step 1. A limit for each computer

- [x] `ChecklistTurns` records which computer each running checklist uses. Limits: Linux 3, a test Mac 1, this Mac 1, never more than the computer's own places setting. It replaces the single count and the `queue-checklist` admission kind. Pause, Hold, load and workload rules still come from admission.
- [x] The scheduler picks a computer with a free place, in the saved order, for each waiting Harness checklist, longest wait first. Other projects' checklists run here and take this Mac's one place. A project is Harness only by its repository, never by its folder name.
- [x] The checklist runs on the chosen computer only (`AIO_QUEUE_CHECK_NODE`), so the comparison with main uses the same one.
- [x] If the chosen computer has no free place or can't be reached, the job gives its turn back at once, keeps its place in the line, and the queue sends checks to the other computers instead, trying that one again after two minutes. A computer that fails once a run has been accepted (the connection is lost, set-up fails or no usable report comes back) is tried again after five minutes. Once part of a checklist has finished there, the rest waits for that computer instead of starting again elsewhere.
- [x] The Mac-only tests of a run on the PC go to the test Mac once the PC has finished, since a PC with no free place must start nothing. If that fails they run here, one job at a time (`mac-turn.lock`). The list is the app's plus the project's own.
- [x] A checklist running on another computer doesn't count towards a run's or folder's limit of checks here. The two lightest workload levels still allow one check in all. Reviews still run here and still count, so a project with as many reviews running as its limit (four at the busiest level) starts no new checklist until one ends.

## Step 2. Keep a job's place in the line

- [x] Order waiting checklists by when the job last became ready for checks, read from its saved history, not from memory or `updatedAt`. At the 16:42 UTC restart on 27 December every held job's `updatedAt` was rewritten in restart order, including jobs waiting since 24 December.

## Step 3. Words and proof

- [x] Update `docs/architecture.md`, `docs/plan-queue-computers.md` and the `verification_slots` description.
- [x] Project checks, the full suite and an independent review pass.
- [x] Before the restart, save which builds are waiting and since when: `node _scratch/check-throughput/line.mjs`, saved in `line-before-restart.json` beside it on 27 December. Save it again if the restart comes much later.
- [x] After the restart, show from the installed queue's history that those builds kept that order. Repairs, and builds sharing a checklist, can rightly start earlier. (`order.mjs`: no start passed over a longer wait in the same project.)
- [x] Show at least one checklist shared by compatible builds that were marked Paused. (Three builds, started 01:34:57 UTC on 28 December.)
- [x] After James installs it: at least three full checklists at once, never more than one on this Mac, from the installed queue's history, and compare the table above. (`intervals.mjs` shows two here for two seconds at 03:41:28 UTC. That is its end time, the reviewer's start; the turn is given back when the commands finish, `checksFinished` in `plan-queue-item-flow.ts`.)
- [x] Lower the PC's places on the Computers page if failures or timeouts rise. Failures rose; James agreed on 28 December to keep 3 and measure again after the next install.

## Step 4. Lantern HQ's full check on another computer (separate change)

- `website`'s `test:php` runs on the test Mac with the rest, using Homebrew's `php@8.3`, installed there on 28 December. A whole check with it passed there that day (16:04 UTC start, 4,340 tests, 12 minutes). Before that, `806e7b2d3` ran it here afterwards, and an app built from it still does.
- [x] An entry in `scripts/remote-checks/projects.js`, a recipe in `remote-run.sh` with its Playwright browser, and a queue route for `npm run install:all` then `npm run check`.
- [x] Show the same result as this Mac on the same code, passing and failing, before the queue relies on it. The test Mac's matches; on the PC seven browser tests fail on good code, so it is left out. Figures are in `docs/testing.md`.
- [x] Match a test machine to the connected pairing when old pairings share its name.
- [x] A Lantern HQ check runs on the test Mac from the installed queue. (`fb7eea19`, 28 December, 11:29:11 to 11:40:29 UTC, passed.)
- [x] A checklist whose only test computer is a test Mac starts before every other, repairs included (`plan-queue-pump.ts`). Harness builds waiting since 24 December had kept the test Mac's one place. If this Mac is allowed as a backup, a second Lantern HQ checklist can also take its place ahead of older ones.
- [x] After the next install, the waiting Lantern HQ builds get the test Mac before Harness's. (`85694813`, waiting since 29 December 16:20 UTC, was picked at 17:10 ahead of Harness builds waiting since 28 December such as `62c365c4`; the test Mac's result came back at 17:20.)
- [x] A Harness check finishes on the test Mac from the installed queue. (`0885b553`, 29 December: result back at 14:30 UTC, passed review and went to landing at 15:05.) The first (`00097422`, 10:49 UTC) ran 35 minutes there, then this Mac's internet dropped for about a minute (workers, Codex and the run all lost contact, 11:23 to 11:24 UTC). The queue sent it to the PC.
