# Capability repair 9a4de061: runtime probe and original check rerun

Status: all three checks have passed. Section 2 passed with stand-in originals, which James accepted on
24 December 2026 as the replacement for the Community Tech check.
Root-owned active live-test document; only the queue coordinator may close it.
Prerequisites: coordinator integration of the verified change, then a rebuilt Harness app containing it.
Owner: [repair plan](../_archive/plans/capability-9a4de061-39a1-49f9-a276-9f60c33e10d6_plan_completed.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md), [standing register](livetest-remediation-register.md).
A reproduced defect goes into the register as a new LT item; per-check evidence stays here.

Why these are deferred: this plan was started in this repository by its owner (cross-project handoff). The
capability repair record for 9a4de061 belongs to `/Users/suas/work/communitytech` and had no repair run or item, so
`plan_queue_report_capability_probe` answered "This item does not own a capability repair". The code now links such
an owner-started item to the repair (see section 3), but only the rebuilt coordinator does that, so the probe and
the rerun below need the rebuilt app.

## 1. Source-presence guard on a rebuilt app

- [x] Steps: in a rebuilt app, with a parked original whose check was reported as a `setup` gap and whose run folder
  has no project files (for example a parent folder holding only plans), let the queue run its capability pass.
- Expected: the original is not resumed; the repair is held for its owner with one plain notice naming the
  application repository; the owner's explicit resume still works. A folder with a project file resumes normally,
  and a `capability`-class gap is unaffected.
- Why deferred: needs a rebuilt app and a live parked original in a source-less checkout. The same paths are
  covered by unit tests in `plan-queue-capability-service.spec.ts` and `plan-queue-source-presence.spec.ts`.

> Passed (22 December 2026): observed in an isolated test-Mac copy, see the evidence run of that date.

## 2. Originating check rerun

- [x] Steps: after landing, the coordinator reruns the communitytech check "Implement demonstrated AIO defects and
  meaningful regressions; run focused and canonical gates; fresh independent acceptance." against application source.
- Expected: the original receives its own independent evidence; this repair does not mark it passed.
- Why deferred: only the coordinator reruns an original check, and only after landing of a repair item it has
  linked (section 3). If this item lands before it is linked, the repair stays unlinked for good (a landed item is
  never linked, because its pass never required the probe) and the original
  (`6d040113-174b-4216-aee1-4418917eebf2`, run `3b0741d0-3e78-4d0a-853c-c6e448627d83`) stays waiting on it.

> Passed (22 December 2026) with stand-in originals, not with the Community Tech check. James discarded that job on
> 26 November and agreed to retire its plan, so it was never checked against application source and never received
> evidence of its own. The rerun behaviour itself was observed on disposable jobs; see the evidence run of that date.
> James accepted that as the replacement on 24 December 2026; see the evidence run of 27 December.

## 3. Owner-run link and probe retention

- Link in place (24 Nov 2026): the running coordinator now contains this change (landed on main as `7cabf1e16`) and
  `plan_queue_status` for run 3b0741d0 shows repair 9a4de061 `running`, repair run 04acb509, item state `working`. The
  remaining step is the checker's `plan_queue_report_capability_probe` call.
- [x] Steps: rebuild and restart Harness from a build that contains this branch, before this item has passed or
  landed (a build from main does not contain it until it lands: the 22 Nov 22:34 rebuild had neither change in
  `dist/main/plan-queue`). With this plan's item (`2aa3bf49-c8e7-48ca-8256-d7e2b4ca32cb`, run
  `04acb509-bb1a-4b2f-a3b5-547f744b2673`) still queued, working, verifying or parked without a PASS, wait one queue
  pass, then read `plan_queue_status` for the communitytech run and call
  `plan_queue_report_capability_probe` from this item's checker.
- Expected: the repair record 9a4de061 shows this run and item as its repair run and item (state running); the
  probe is accepted and retained; this run is not paused or cancelled by the repair; a further gap reported by this
  item is recorded on the same repair, not a new one. After landing the coordinator reruns the original check.
- Why deferred: needs the rebuilt coordinator and the live repair record. Rebuilding and restarting James's running
  Harness is his step (it has live sessions); a queue worker or checker cannot do it, and the probe tool refuses
  ("This item does not own a capability repair") until the link exists. Unit tests in
  `plan-queue-capability-service.spec.ts` ("a repair the repository owner queued in their own run") cover the link,
  the wrong-name, wrong-repository and cancelled-run cases, items that already passed (landed, landing, parked
  after PASS, or in a completed run) are not linked, an item still under review is linked and its PASS then needs
  the probe, and the no-nested-repair rule.

> Passed (22 December 2026): from the saved production record (link, probe, no pause, rerun after landing) and a
> disposable copy (further gap on the same repair); see the evidence run of that date.

## Evidence run, 26 November 2026 (Harness session, installed app rebuilt 24 Nov 20:59)

Checked through supported controls only (`plan_queue_status`, `plan_queue_control`, `aio-mcp plan-queue`). No run was paused, moved or restarted for this.

- **Section 3, link: observed.** `plan_queue_status` for run 3b0741d0 (the communitytech original, item `6d040113`) showed repair `9a4de061` with `repairRunId` 04acb509 and `repairItemState` landed. Run 04acb509 (this repair's item `2aa3bf49`) ran from the owner's resume to a landing (verdict PASS, round 1, landed commit `4a1c4d503`) and was never paused or cancelled by the repair.
- **Section 3, probe retained and further-gap rule: not observed.** The status output does not show the repair record's probe receipt, and no further gap was reported on this repair live. The probe is still required for this repository by `assertCanPass`, so a PASS and landing imply one was attested, but I did not read the receipt. Box left unticked.
- **Section 2, original check rerun: observed, with a different outcome than hoped.** After the repair landed the original (`6d040113`) was resumed twice on the rebuilt app; each time its worker parked it again as waiting for a capability repair, and the queue recorded "The repaired control did not satisfy the original check". The repair did not mark the original passed (as required). The original's cause was that its plan lived in the Community Tech repository, which holds no application; the plan was retired as superseded on 26 Nov. Box left unticked: no independent evidence for the original check was produced.
- **Section 1, source-presence guard: not observed live.** Every parked original resumed during this campaign ran in a folder with a project file within one level (communitytech holds work-finding), so the guard never refused. Covered by unit tests only. Still open.
- **Related fix verified live (not a box here):** the 26 Nov owner-repair linking change (landed repairs in a finished owner run) linked repairs `17468a77` and `d8fee224` to their landed work-finding items on the first queue pass after the rebuild, and both originals moved to "Rechecking the original acceptance criteria" without a manual resume.

## Evidence run, 7 December 2026 (queue livetest worker, resumed after a usage wait)

Checked through supported controls only (`plan_queue_status` with evidence for run 3b0741d0, the fixture source, and the focused specs). No run was paused, moved or restarted, and no dev app was started (nothing below could be driven in one).

- **Section 3 (probe retention, further-gap rule): cannot now be run.** `plan_queue_status` for run 3b0741d0 shows repair `9a4de061` as `cancelled`, detail "Every originating check passed or was withdrawn", with the check "Implement demonstrated AIO defects and meaningful regressions..." `withdrawn`, repair run 04acb509 completed and its item `landed`. The repair record is closed, so a probe can no longer be attached to it and no further gap can be recorded on it. The link itself was already observed on 26 Nov. Box left unticked: the probe receipt was never read, and it now cannot be.
- **Section 2 (original check rerun): will not happen.** The original item `6d040113` is parked (`needs-setup`, discarded at 1795687183863), its plan was retired as superseded on 26 Nov, and the check is withdrawn. The repair did not mark it passed. Box left unticked: no independent evidence for the original check exists or will be produced here.
- **Section 1 (source-presence guard live): not observed.** The dev-app test-run fixture (`planQueueLiveTestFixtureStart`, `src/main/plan-queue/plan-queue-livetest-fixture.ts`) builds a scratch repository with a sample plan and has no way to produce a parked original with a waiting `setup`-class gap in a source-less folder; that needs a real worker model to report a gap. A copy on the PC has no signed-in AI tool, and a repair run may not open another repair, so no gap was reported. Box left unticked.
- **Unit coverage re-run today (Windows PC):** `npm run test:quiet -- src/main/plan-queue/plan-queue-capability-service.spec.ts src/main/plan-queue/plan-queue-source-presence.spec.ts`: 2 files, 72 tests passed, exit 0 (the guard held-and-notified-once, application repository named, resumes with source present, `capability`-class gap unaffected, owner resume after hold, and the owner-run link cases).
- **Stale plan text:** none of the five direct changes (`dd8c3e81c`, `c7c998fc0`, `66215a7d4`, `7cabf1e16`, `aabbaa527`) touches these sections' claims, except that section 2 and 3 steps ("coordinator reruns the original", "probe from this item's checker") are overtaken by the repair record now being `cancelled`.

## Evidence run, 22 December 2026 (queue livetest worker)

Two sources, kept apart below: the running Harness's saved queue record, read with `sqlite3 -readonly` (nothing was
changed, paused or restarted), and an isolated development copy on `ct-test-mac` (port 9772, data
`/tmp/aio-lt-queue-a52a3300`, tree `9bc891c29b1f7f40ee503ba02a421c9cbb7af3f9`, which is the tree of branch commit
`5975ddfa2`; launched 08:50 UTC). The copy used disposable Git repositories with no real work in them, real Claude
workers and real reviewers. The workers were told by their disposable plans what gap to report, so the run proves what
Harness does with a report, not that a worker would choose to make it.

### Saved production record for repair `9a4de061` (section 3)

This had not been read before (the 26 November and 7 December runs say so).

- Link: the record has `ownerRun` true, repair run `04acb509`, repair item `2aa3bf49`.
- Probe accepted and retained: `probeReceipt` (623 bytes) is stored. Computer `ct-test-mac`, launch mode `dev`,
  `isPackaged` false, operation "Read the checked-tree copy's runtime identity and invoke
  electronAPI.planQueueLiveTestFixtureList()", observed 24 November 00:59:39 UTC. `probeCheckedCommit` is
  `737645c88b029d71a69afc9e8d8e65c5bce08c59`, the commit the item's round 1 PASS reviewed, and the receipt's tree
  `dde3b7acd5821a99babfef78a92b155f7330939f` equals `git rev-parse 737645c88^{tree}`.
- Not paused or cancelled: the item's events show no pause; run `04acb509` completed at 01:01:32 UTC on 24 November, the
  second the item landed.
- Rerun after landing: the original `6d040113` went from parked to queued at 01:01:32, and parked again at 01:06:49
  waiting on a further gap its own worker reported. No verification evidence is stored on the origin. Its state is
  `withdrawn`; James discarded the job on 26 November 09:59 UTC.
- Further gap from this repair's own item: none was reported in production (no repair or origin row names run
  `04acb509` or item `2aa3bf49` as its source). Observed in the copy, below.

### Disposable copy: what was set up

- `app` (has `package.json`, no Harness launcher): the stand-in application repository.
- `bare` (only a README and untracked plans): a folder with no application.
- `proj` (has `package.json`): a folder with a project file.
- Originals, each parked `needs-setup` after its worker reported a gap with `repairRepository` = `app`:
  A in `bare`, class `setup`, repair `01e9f900-13cb-4651-b632-5876ae9b5a44`, item `d6e396e1`;
  D in `bare`, class `capability`, repair `68d69e30-c665-4191-b004-d169b0026f9a`, item `b40ea11a`;
  E in `proj`, class `setup`, repair `79b0e382-2ab5-4ce1-a309-b288db72a31e`, item `a6c70060`.
  Two earlier jobs whose workers did not copy the test values exactly (one reported `setup` for a `capability` case,
  one left out `repairRepository`) were discarded and replaced by D and E.
- The owner then queued the three `capability-<id>_plan.md` files in `app` as an ordinary run (`d58742d1`). All three
  repairs linked to those items (`ownerRun` true).

### Section 1: source-presence guard (copy)

- A (no application, `setup`): after its repair landed (`11207a7e9b`), the original was not resumed (still parked,
  round 0). The repair read `waiting`, held for its owner: "The original check was not sent again:
  `.../lt-repos/bare` holds no application to run it on (no package.json or similar project file), so it would report the
  same missing setup. The application is in `.../lt-repos/app`: start a run there with plan_queue_start. Resume the
  original job to recheck it."
- One notice: the owner session of `bare` received that text once ("Harness could not move on after a repair landed:
  ...", 09:00:07 UTC). After the later queue passes, three more landings and the manual resume below, the count was
  still 1.
- Owner's resume: `resume-item` on A released the hold ("Its owner resumed the original job. Rechecking the original
  acceptance criteria."), the job ran, and it landed `8f6aba2968`.
- Folder with a project file: E was resumed by the queue with no help once its repair landed, and landed `d707c98b81`.
- `capability` gap: D, in the same folder with no application, was resumed by the queue and landed `9951ee2e1c`.

### Section 2: the originals are rerun and get their own evidence (copy)

D, E and A each went `retrying` after its repair landed and `passed` only when its own reviewer reported the check,
each with a different checkpoint and a byte comparison against the file the repair added to `app`
(`2a39eaa1`, `f5346484`, `0f13aaef`). No repair marked an original passed: each origin stayed `waiting` until the
original's own job was rerun.

### Section 3: further gap stays on the same repair (copy)

E's repair plan told the agent to report a further prerequisite first. A worker on item `ec1e21ff` did (09:01 UTC): the
same record `79b0e382` read `waiting` with "Add unblock-e.txt to the live-test folder" and "No nested repair was
started", the number of repair records stayed 5, and the job parked `needs-setup` with "This repair needs something else
first: ...". The run was neither paused nor cancelled. After the file was added and the job resumed, it landed
`dc72f55d0b` and E was rerun as above. One resume in between ran on the small model of the test's owner session and
ended without reporting (`worker-error`); the run's worker was switched to the stronger model and resumed again.

### Found while running this (not one of these checks)

The first time, the further prerequisite was reported by the job's readiness agent, and the job was then set aside as
"Harness couldn't check whether this document is ready to work on" after a second agent was started. The repair record
kept the right reason. Filed as **LT-1458** in the remediation register (open).

### Unit coverage

`npm run test:quiet -- src/main/plan-queue/plan-queue-capability-service.spec.ts
src/main/plan-queue/plan-queue-source-presence.spec.ts`: 2 files, 101 tests passed, exit 0 (Windows PC).

## Evidence run, 27 December 2026 (queue livetest worker)

No check was run again and no development copy was started: all three boxes were already ticked with a `Passed`
line. The one thing left was James's decision, listed under "Waiting" below.

- **Decision.** The question put to James: one check was meant to re-run a Community Tech job that he dropped on
  26 November, so it can no longer be run as written; the same re-run behaviour was shown on throwaway test jobs on
  22 December; is that good enough to close this file? His answer: "Yes: accept the throwaway test as the replacement
  and close the file". `plan_queue_status` shows it against this job (run `df14d6be`, item `c6c0b4f6`) as "Already
  decided on 24 Dec".
- **What it settles.** Section 2 stands on the 22 December disposable-job evidence (jobs A, D and E). The Community
  Tech original `6d040113` still has no evidence of its own, and none is claimed; James accepted the replacement.
- **Link repaired.** The header's plan link pointed at the old active name; the plan is now in the archive.

## Waiting (added by the queue)

Nothing is waiting. Asked on 22 December 2026: James's decision to accept the documented disposable-job rerun as a
replacement for the named Community Tech check. Answered yes on 24 December 2026 (evidence run of 27 December).
