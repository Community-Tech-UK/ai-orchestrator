# Plan Queue batched checks: installed-app check

> **Found a defect while running these checks?** Record a reproduced defect in
> [the remediation register](livetest-remediation-register.md), with an index row and observed behaviour,
> root cause, required behaviour and acceptance. Add implementation notes to an active follow-up plan;
> do not add new work to a completed plan. The original remediation implementation is
> [recorded here](2026-07-19-livetest-failure-remediation_plan_completed.md).
> Keep per-check evidence in this file. Before running a campaign, read
> [the campaign runbook](livetest-campaign-runbook.md).

Plan: [batched checks implementation](2026-11-02-plan-queue-batched-checks_plan_completed.md).

**Status:** every check has now passed; the last (hook skip on real landings) passed on 2026-12-07 ([evidence](#evidence-run--2026-12-07-hook-skip-on-real-landings-item-2-passed)). Earlier history: pending one item. The 2026-11-06 installed run proved shared checks, receipts, separate reviews,
the saving and cleanup; see [the evidence below](#evidence-follow-up--2026-11-06-sharing-and-saving-proved-labels-and-hook-open).
The installed wording read passed on 2026-11-07 ([evidence](#evidence-follow-up--2026-11-07-on-screen-wording-read-on-the-installed-app)).
The waiting message passed on 2026-11-08 ([evidence](#evidence-follow-up--2026-11-08-waiting-message-during-a-grouped-run)). Still open: the hook skipping its repeat test run on a real landing. On 2026-11-08 a real landing showed the skip firing where it must not: a checklist that ran no tests ([LT-1016](livetest-remediation-register.md#lt-1016)), and never firing for plan landings because the rebuilt architecture list broke the exact match ([LT-1017](livetest-remediation-register.md#lt-1017)); see [the evidence below](#evidence-follow-up--2026-11-08-hook-skip-on-a-real-landing-and-lt-1016).
On 2026-11-11 the app rebuilt on 10 November (with both fixes) had made 13 real landings here and none showed the skip on code (one showed the hook correctly refusing it); the hook script itself was proved against real git indexes ([evidence](#evidence-follow-up--2026-11-11-landings-since-the-rebuild-and-a-real-index-probe-of-the-hook)). That one item stays open.

**Prerequisites:** a rebuilt and restarted installed Harness with these changes, an ordinary parent session
with the Plan Queue tools, and a disposable project with a runnable checklist and at least three independent
small implementation plans. Use available approved provider accounts. Do not restart James's running app or
change his real runs without his agreement. Any browser verification uses `windows-pc`; do not switch to the Mac
without permission for this task. No browser is needed when the supported queue tools expose the evidence.

Why originally deferred: the installed app at implementation time did not load changed TypeScript from this checkout. Unit/integration
tests exercise the real scheduler, flow, receipt sharing, fallback, managed Git copies and rendered labels;
this remaining check specifically confirms a rebuilt installed app running real worker and checker sessions.

## 1. A busy project shares one checklist among waiting jobs

Before starting, confirm the effective check limit is one. `verification_slots: 1` alone does not guarantee this:
Workload levels 4 and 5 raise it to at least three and four respectively (`queueAdmission` → `limitsFor`).
Balanced (level 3) preserves the requested limit. Changing the global Workload setting requires James's approval
because it affects new work across projects; record its original value and restore it after the test.

1. In the disposable project's parent session, call `plan_queue_start` with
   `{"kind":"plans","worker_slots":3,"verification_slots":1,"check_batch_size":4}` and a project-appropriate
   `verifier_gates` checklist. Do not use Harness's npm scripts in a project that does not define them.
2. Call `plan_queue_status` with the returned `run_id`. While the first checklist/checker occupies the single
   check slot, allow at least two further workers to finish. Confirm those jobs are waiting for checks together;
   a run with no simultaneous waiting jobs cannot establish batching behaviour.
3. Allow the occupied check slot to finish, then observe the next group. During its checklist, one job is being
   checked and the other members remain waiting, with the message naming the job they are being checked with.
4. After the shared checklist passes, each member gets its own independent checker. Inspect the run's item verdicts:
   group members' receipts have their own `head`, the same `testedTree`, and the same group identity/base/member list.
   No member may reuse receipts after its recorded commit changes.
5. Let the run finish. Read its summary and inspect the run card: it reports fewer checklist runs than distinct
   covered jobs, for example "2 test runs covered 3 jobs" when one solo check precedes a successful pair. The grouped
   job cards say "Checked together with 1 other job" for a pair. Record the actual counts and any fix rounds; a failed
   group or later fix correctly increases the run count and must not be described as a successful saving.
6. Confirm no temporary combined/base check copy remains after its action completes. Read-only inspection is enough;
   do not manually remove real branches or folders as part of this check.

**Expected:** one admitted check slot covers each combined checklist; every job retains its own independent review;
the receipts describe the exact tested tree; the installed UI and final summary show the observed saving. Other hook
checks still run. A hook test step is skipped only when its staged code matches the fully green tested tree,
allowing solely that landing's explicit document closure changes.

Record the build/restart used, settings, observed waiting jobs, actual checklist/job totals, receipt comparison,
temporary-copy cleanup and whether any jobs required fixes. Mark this check passed only with current evidence.

## Evidence run — 2026-11-04

- James reported rebuilding, committing and pushing the implementation, then explicitly approved a disposable
  repository, temporary branches/local commits and paid worker/checker sessions for this test.
- The running app exposes `check_batch_size` through `plan_queue_start`. This establishes tool availability,
  not successful batching or a verified installed build identity.
- Prepared one minimal Node project at
  `_scratch/batch-live-20261104/project-lcz9h35x`, with three untracked independent plans (alpha, beta, gamma).
  Its baseline commit is `5f8a1805155707c047592e06189f27c4fc4ab769`. The unchanged baseline test deliberately
  waits 75 seconds without CPU load so later workers can become ready together. No dependencies were installed.
- Attempted the supported `create_automation` route to start an ordinary parent in that project's directory.
  Both the default-provider request and an explicit same-provider (`codex`) request were refused:

  > Cannot raise scheduled job model (the effective model tier is unknown or higher) above the calling session.
  > Use this session's model, effort and auto-approval limits, or ask the user to change the job in the Automations form.

- The refusal occurs at model-authority validation before automation creation. No fixture queue run, worker,
  checker, combined copy or landing started. No app restart, settings changes, real-run changes or push occurred.
  The refusal does not demonstrate a batching defect. The exact refusal is retained in
  `_scratch/batch-live-20261104/launcher-blocked.json`; fixture setup is in the adjacent `fixture.json`.
- This attempt did not verify simultaneous waiting jobs, shared receipts, checklist/job totals, installed UI
  labels, hook reuse or temporary-copy cleanup. The check remains open and has not been renamed completed.
- To resume without changing model permissions, start an ordinary session in the prepared project's directory
  and give it `_scratch/batch-live-20261104/start-test-prompt.txt` from the Harness checkout. The prompt starts
  only the three disposable plans and records the returned run identifier for receipt inspection. The small
  fixture is retained for that continuation; remove it after evidence collection and AIO-managed cleanup.

## Evidence follow-up — 2026-11-04, completed disposable run

James supplied `_scratch/batch-live-20261104/parent-final.md` after starting an ordinary parent session in the
prepared fixture. Independently inspected the specific run through `plan_queue_status`, queried only its rows
using a read-only SQLite connection, and checked the actual fixture Git state and focused tests.

- Run `5701333c-f018-4a04-8408-b2c4d6ae5e00` is completed. Alpha, beta and gamma all landed in round 1 with
  independent PASS verdicts and no findings. The persisted configuration has three requested worker slots,
  one requested check slot, batch size four, the intended Node checklist and no post-merge gate.
- Exactly three `checklist-run` events cover three distinct jobs. They started within 1,743 ms of each other;
  each receipt ran for about 75 seconds and exited zero. Each has its own HEAD and a different `testedTree`;
  none has `checkGroup`. There was no shared checklist in this run.
- Current supported settings inspection reports `workloadLevel: 5`. The executing path in
  `src/main/work-admission/queue-admission.ts` takes the greater of the configured check limit and the workload
  minimum; `workload-policy.ts` defines a minimum of four at level 5. The observed simultaneous checks are
  consistent with that policy. No historical setting snapshot was captured before this run, so the current
  setting is not presented as a separately proven historical value.
- The fixture has only its main checkout and `main` branch. All three landed commits are present, and the five
  baseline files are byte-identical to the fixture's base commit. Re-ran the three module test files: six tests
  passed, exit zero. Did not repeat the slow baseline test; its actual gate output is in the persisted receipts.
- Three hidden retained-plan files remain, each byte-identical to its corresponding completed plan. They were
  preserved; this observation alone does not establish a cleanup defect. No queue worktree or branch remains.
- Exact run/item/event/verdict rows are retained as `plan_queue_*.json` beside the parent report.
  `independent-inspection.json` records the independent comparison; `independent-focused-tests.log` contains
  the fresh focused-test output. No real database writes, app restart, source changes or settings changes were made.

**Result:** ordinary installed queue execution, independent review, landing and queue Git cleanup passed.
The waiting-group prerequisite was not met, so receipt sharing, batching savings, grouped installed UI labels
and hook reuse remain unverified. This is an inconclusive batching test, not a reproduced batching defect.
Requested approval to rerun the three-job fixture with Workload temporarily set to Balanced, then restore it.
No setting has been changed while that approval is pending. The fixture remains available for that continuation.

## Evidence follow-up — 2026-11-04, Balanced rerun authorized

James explicitly approved temporarily changing Workload from level 5 to Balanced (3), rerunning the three-job
test, then restoring level 5. Read the setting through the supported tool before preparation and after the
launcher attempt; both returned 5. No Workload change was made, so there is no outstanding restoration.

Prepared three new untracked plans (delta, epsilon, zeta) in the same disposable repository, preserving the
first run's commits, evidence and retained files. Attempted to prepare a disabled, same-provider parent
automation before changing any setting. The supported launcher again refused it at model-authority validation
with the same exact error recorded above. No retry run or session started. Did not bypass that restriction,
change model permissions, or start a run in the main Harness repository.

The existing ordinary fixture parent can continue using
`_scratch/batch-live-20261104/balanced-retry/start-test-prompt.txt`. That prompt carries James's explicit
temporary-setting authorization, verifies level 3 before starting, and requires restoring and reading back
level 5 after completion or launch failure. It records new run and restoration evidence separately under
`balanced-retry/`; `setup.json` records the prepared, not-started state. Batching remains unverified.

## Evidence follow-up — 2026-11-04, Balanced rerun failure

The fixture parent supplied `balanced-retry/parent-final.md`, `observations.json`, `run-start.json`,
`workload.json` and `workload-restored.json` under `_scratch/batch-live-20261104/`. Read those reports and
snapshots in full; do not treat their conclusion as a replacement for receipt inspection.

- The real run was `557b9f7f-3127-436c-b6e4-33ed0bf04b68`: three requested workers, one effective check slot,
  batch size four, two maximum rounds, the unchanged Node checklist and no post-merge gate. The parent's first
  brace-glob start matched no documents and completed empty; its fallback glob started the real run.
- Snapshots at 21:43:36Z and 21:45:49Z show epsilon verifying while delta and zeta were both `awaiting-slot`.
  The waiting-group precondition was met in this attempt.
- At 21:47:24Z, delta was parked as `worktree-error`: `Could not run Harness checks: Command failed: npm ci`
  followed by `/bin/sh: npm: command not found`. Zeta then checked alone. The final notice reported two landed
  jobs, one parked job, and two test runs covering two jobs. This is not successful receipt sharing or a saving.
- The parent recorded Workload changing from 5 to 3 before the run, then restoring it to 5 at 21:49:32Z and
  reading back 5. Delta's branch and work remain preserved; it has not been resumed, force-landed or discarded.
- The npm-not-found failure was independently reproduced through the actual source runtime against the same
  dependency-free fixture with PATH `/usr/bin:/bin`: `_scratch/batch-live-provisioning-fix/runtime-red.json`.
  Traced the queue's forced `npm ci` and raw-environment install fallback; registered the reproduced defect as
  [LT-723](livetest-remediation-register.md#lt-723), with implementation tracked in
  [the active provisioning plan](2026-11-04-plan-queue-check-copy-provisioning_plan_completed.md).
- Source-runtime verification after the fix passes the original fixture without installing packages or creating
  a lockfile. A real managed combined copy of the preserved delta commit and current fixture main runs the four
  focused delta/zeta tests successfully under the stripped parent PATH, cleans up the copy, restores the branch
  and worktree sets, and preserves delta/main. Evidence: `runtime-green.json`, `combined-runtime-green.json`
  and `install-env-runtime-green.json` under `_scratch/batch-live-provisioning-fix/`.
- The new focused regression run passes three files and 64 tests. That source-runtime evidence does not verify
  a rebuilt installed app, full queue receipt sharing, grouped installed UI labels, hook reuse or the parked
  item's recovery. The canonical gates and independent review are tracked by the active follow-up plan.

**Result:** batching acceptance remains open. Fix the provisioning defect, complete the source verification and
fresh review, then rerun the installed procedure after the fixed app is rebuilt/restarted. Preserve the parked
branch until normal recovery or an explicitly requested discard. A lone resumed delta can verify recovery but
cannot establish batching; any further real rerun must retain the approved effective single-slot setup and
restore Workload afterwards.

## Evidence follow-up — 2026-11-04, provisioning fix source verification

The [active LT-723 follow-up](2026-11-04-plan-queue-check-copy-provisioning_plan_completed.md) now has a passing final
focused run (four files, 85 tests), freshly compiled stripped-PATH provisioner proof, and all eight canonical
gates on a stable code snapshot. `_scratch/batch-live-provisioning-fix/compiled-runtime-green.json` records
success with the original manifest unchanged and no modules/lockfile created. The full-suite JSON reports
37,470 passed assertions, eight existing skips and zero failures; its raw footer reports 2,955 passed files
and one existing skipped file. Actual commands, exits and source/HEAD/index stability are recorded in
`_scratch/batch-live-provisioning-fix/canonical-test-retry/finish.json`.

The first seven gate results were retained only after verifying the corrected full-test run used exactly the
same source snapshot, HEAD and index. The initial full-test invocation was rejected before tests by the
obsolete `--minWorkers` option; the corrected `--maxWorkers=2` invocation passed without changing source or
tests. No failing test was suppressed or converted into a pass.

A fresh independent completion review is still in progress; it is not claimed passed here. The remaining
installed provisioning scenario has been separated into [the LT-723 installed-app retest](2026-11-04-plan-queue-check-copy-provisioning_livetest_completed.md),
which requires James's rebuilt/restarted installed app and records exact settings, grouping evidence, cleanup
and restoration. This source verification does not close that retest or the owning batching procedure. The
parked delta branch is preserved, and no new installed queue run or Workload change occurred for these gates.

## Evidence follow-up — 2026-11-04, independent source review passed

The fresh verifier returned `VERDICT: PASS` with no unresolved actionable findings in
`_scratch/batch-live-provisioning-fix/fresh-gate/report.md`. It independently reran the 85 focused tests and
compiled stripped-PATH smoke, audited all eight gate logs and raw full-suite JSON, and matched the unchanged
source fingerprints, HEAD and index to that evidence. The [source repair plan](2026-11-04-plan-queue-check-copy-provisioning_plan_completed.md)
is closed under the live-test deferral policy. [The installed LT-723 retest](2026-11-04-plan-queue-check-copy-provisioning_livetest_completed.md)
remains pending a rebuilt/restarted installed app. This broader batching document also remains open; source
verification has not proved installed receipt sharing, grouped UI labels, hook reuse or delta recovery.

## Evidence follow-up — 2026-11-05, real group with lost later-member reuse

The [installed provisioning retest](2026-11-04-plan-queue-check-copy-provisioning_livetest_completed.md#evidence--2026-11-05-real-shared-check-and-later-member-recheck)
records current installed repair-file identity, James's restart, exact settings, waiting snapshots and
receipt comparison for run `62cd9771-061f-4c40-bf3a-bf153c83c33a`. Its source evidence is the exact
run/item/event/verdict rows under `_scratch/batch-live-20261104/installed-retest-20261105/`.

The persisted rows correct the fixture parent's inference that no batch ran. Theta checked alone while
eta and iota waited together under Workload 3 and one effective check slot. At `01:18:04.471Z`, a real
checklist event covered eta and iota in group `5c57aac4-d2ec-4a28-9fe6-4416e3b93f2d`. Eta's PASS
receipt records own HEAD `b29c41d16ccdc1d603bd9803d494e581b38f4c56`, shared tested tree
`7c5daffed145db620a0724e205ba6162274c7319`, base `10c1dfaebd1d718858a8ca6026a4219fa7c08531`
and both members. Its successful Node output includes both members' tests. This proves installed
combined-copy provisioning and checklist execution, rather than relying on a together label or absence
of the former npm error.

After eta landed at `01:20:51.005Z`, iota entered verification and started a solo checklist at
`01:20:52.480Z`. Iota's final independent PASS uses HEAD `93c6941fea05af7b27ef0718bfb210a81b0bb7a2`
and tested tree `83f70328d726ddf3bb0289710e1ba7f228ef544f`, with no group. All three jobs landed in
round 1 without findings; three actual checklist events covered three distinct jobs. A real batch occurred,
but its successful machine evidence was not retained through the later member's independent review.

Filed [LT-724](livetest-remediation-register.md#lt-724); the
[active repair plan](2026-11-05-plan-queue-group-receipt-reuse_plan_completed.md) preserves strict evidence identity,
separate independent reviews and mandatory serialized landing synchronization. Source repair is not
claimed complete here. Workload restoration responses read back 5 by `01:24:36Z`. Parent-reported Git
cleanup/baseline checks and preserved delta are distinguished from this documentation task's independent
receipt inspection in the linked retest.

**Result:** LT-723's installed provisioning path passed; full batching acceptance did not. Both live-test
documents stay pending, with unchanged requirements for both members' shared receipts, observed savings,
cleanup and remaining installed UI/hook behaviour. A new installed pass will be needed after LT-724's
source repair is verified and the fixed app is rebuilt/restarted. Delta remains preserved; no forced
landing, discard or app/settings/database mutation was performed by this documentation task.


## Evidence follow-up — 2026-11-05, receipt-reuse source repair verified

The [receipt-reuse source repair](2026-11-05-plan-queue-group-receipt-reuse_plan_completed.md) now passes all eight canonical checks on an unchanged
snapshot and a new fresh independent completion review. The first review's late dirty/source-input
finding was reproduced and corrected. The final five-file focused selection passes 134 tests with
no failures/skips; a separate compiled production-flow test uses real Git/SQLite and a real local Node
gate to prove two checklists for three jobs, three separate reviews, own-HEAD/shared-tree receipts,
retained checked base and the actual later landing merge. This is source/runtime evidence, not an
installed-app pass. Canonical full-suite output is 37,968 passed assertions, zero failures and 11
skips outside the task; source/HEAD/index fingerprints remain unchanged. Exact raw logs and review
are under `_scratch/batch-group-reuse-fix/canonical-04/` and `fresh-gate-2/report.md`.

The [new installed sequential-reuse procedure](2026-11-05-plan-queue-group-receipt-reuse_livetest_completed.md) keeps the rebuilt/restarted-app check
pending. Three fresh untracked disposable plans and a guarded ordinary-parent prompt are prepared
under `_scratch/batch-live-20261104/group-reuse-installed-retest/`; none has started. No new paid
session, Workload change or app restart occurred for source verification. Supported Workload readback
is 5. Read-only cleanup/baseline proof in
`_scratch/batch-group-reuse-fix/fixture-preserved-after-gate.json` independently confirms the five
baseline files, only the main checkout, main plus parked delta's unchanged branch/tip, and no modules
or lockfiles. This supplements the earlier attributed parent observations without rewriting them.

**Closure decision:** this live-test document remains pending with its original full acceptance.
Do not infer installed receipt reuse, savings, labels or hook behaviour from source tests. Preserve
delta for ordinary recovery or James's explicit direction; no forced landing or discard occurred.

## Evidence follow-up — 2026-11-06, sharing and saving proved; labels and hook open

Run `617f650a-8705-4e82-a5be-10c5b0000a25` passed [the sequential-reuse retest](2026-11-05-plan-queue-group-receipt-reuse_livetest_completed.md#evidence--2026-11-06-one-shared-check-survived-three-sequential-reviews),
which holds the exact rows and Git comparison. Against this document's procedure:

- Steps 1 to 4 passed: effective single slot under Workload 3, jobs waiting together, one shared checklist,
  separate independent checkers, and receipts with own HEADs, the same `testedTree` and the same group.
  The "being checked with" waiting message in step 3 was not observed, because no status reading fell in that window.
- Step 5, partly: the end notice reported "1 test run covered 3 jobs", with no fixes. The run card and the job
  cards' "Checked together with 2 other jobs" label were not inspected in the installed app. The receipts that
  drive that job-card label are present on all three jobs, but that does not prove what the screen shows.
- Step 6 passed: no combined or base check copy remains.

**Still open:**

1. **On-screen wording.** Agents no longer need James for this. `plan_queue_status` with `run_id` and
   `evidence: true` now returns the page's words from the same code the page uses. Run through that code, this
   run's saved rows give "1 test run covered 3 jobs" and "Checked together with 2 other jobs" on all three jobs
   (`group-reuse-installed-retest/evidence-tool-output-on-saved-rows.json`), and the component tests render those
   labels. After the next rebuild, call it for run `617f650a-8705-4e82-a5be-10c5b0000a25` to confirm the installed
   app. The waiting message only exists while a group is being checked, so read it the same way during a later
   grouped run. These prove data and wording, not the pixels on James's screen.
2. **Hook skip.** The fixture has no Harness hook, and other repositories ignore the proof variables, so no
   fixture run can show this. It needs a real queue landing in the Harness repository whose code exactly matches
   a fully green tested tree. Expected: the hook prints "Skipping related tests: this exact staged tree already
   passed the queue checklist." and still runs its other steps. No such landing has occurred since the rebuild:
   the only recent real attempts did not land.

**Result:** batching itself works on the installed app. This document stays pending for those items only.

## Evidence follow-up — 2026-11-06, test project removed

James approved discarding the parked delta job and deleting the disposable project. Delta was discarded through
`plan_queue_control` (run `557b9f7f-3127-436c-b6e4-33ed0bf04b68`), which removed its branch, then
`_scratch/batch-live-20261104/project-lcz9h35x` was deleted with no process using it and no active run there.
Delta's 30-day undo lived in that folder, so it is gone too. Delta's recovery was never tested and is not claimed.
Evidence stays under `_scratch/batch-live-20261104/`, including the saved commit list in
`group-reuse-installed-retest/fixture-final-commit-list.txt`, and queue records stay in Harness's history.
The remaining checks here do not need this project.

## Evidence follow-up — 2026-11-07, installed build read; wording read refused

Installed archive modified `2026-11-06T18:54:58Z`; the packaged app last exited at `18:58:52Z` and has been
logging since, so it is running that archive. Compared with the local build at `2026-11-07T00:36:53Z`
(`group-reuse-installed-retest/installed-build-proof-20261107.json`): 79 of 91 queue files match, including
`plan-queue-run-evidence`, check groups, group landing, verification, start verification and checker spawn.
The 12 that differ are later work: the 00:22 commit and uncommitted landing-wait changes in the checkout.
That later work is not on the installed app and has no live evidence.

Open item 1 is still open. `plan_queue_status` for run `617f650a-8705-4e82-a5be-10c5b0000a25` was not read:
a resumed session's Harness tool calls were refused with `EVIDENCE_CAPTURE_REQUIRED execution=not_started
reason=SOURCE_MESSAGE_MISSING`, because no recorded input anchors that session. The rollout mode was not
changed and the database was not used instead. Rerun the read from a session with a recorded message.
Open item 2 is unchanged: no queue landing has reached this repository since the rebuild.
`start-test-prompt.txt` is superseded; its project and parked job were removed on 2026-11-06.

## Evidence follow-up — 2026-11-07, wording read blocked by unsaved messages

Retried `plan_queue_status` for run `617f650a-8705-4e82-a5be-10c5b0000a25` with `evidence: true` after James's
next message. Refused again with `SOURCE_MESSAGE_MISSING`, before execution. Read-only inspection of the
conversation ledger shows the cause is not a stale replay: neither of James's two messages to this session since
it woke at 00:32Z was saved as his message, although the session received and answered both. Registered as
[LT-728](livetest-remediation-register.md#lt-728). The evidence mode was not changed and the wording was not read
from the database. Open item 1 needs a session whose typed messages are saved, or LT-728 fixed. Items 1 and 2
remain open.

## Evidence follow-up — 2026-11-07, on-screen wording read on the installed app

After session `xhsbd42yj` hibernated and was woken at 02:03Z, its evidence mode was re-read as Claude's `off`
(the [LT-728](livetest-remediation-register.md#lt-728) root cause), and the same call succeeded. `plan_queue_status`
with `run_id: 617f650a-8705-4e82-a5be-10c5b0000a25` and `evidence: true` on the installed app (archive
2026-11-06T18:54:58Z, batching files identical to the current build) returned:

- `onPage.checks`: "1 test run covered 3 jobs".
- `onPage.checkedTogether` on kappa, lambda and mu: "Checked together with 2 other jobs".
- All three receipts: own HEAD, the same `testedTree` `4fcd74336b995aee51806b279a1751f3d47b9e7f`, the same check group
  `3d3c1625-425c-4037-958e-b0910d394f1f` with all three members, exit 0. One `checklist-run` event, three separate
  checker sessions, all three landed in round 1.

**Open item 1 passed** (data and wording from the page's own code; not a pixel check of James's screen, as
defined above). Open item 2, the hook skip on a real landing, and the waiting message during a later grouped run
remain open.

## Evidence follow-up — 2026-11-08, hook skip on a real landing and LT-1016

The landings below were made by the installed app between 2026-11-07 18:00Z and 2026-11-08 03:10Z. The exact
build for each was not identified; the archive was replaced again at 08:39 local on 8 November, before this fix existed. Read-only inspection of the ten queue landings in this
repository since the 2026-11-06 rebuild (all from `livetests` runs, checklist `npx tsc --noEmit` and `npm run lint`):

- The hook's output is kept only when a landing fails, so the printed "Skipping related tests" line cannot be read
  back for a successful landing. Each landing's `landing-timing` row does record `commitCheckMs`.
- Exactly one landing met the skip condition: item `d6b89b52` (`2026-09-27-livetest-agent-runtime-residuals`),
  commit `3cb1ae812` on 7 November at 20:19Z. Its two receipts both passed on a tree identical to the landed tree
  outside closed documents (`git diff-tree`), and its commit check took 2,584 ms for 252 changed files, including
  program code and four spec files. The other nine differed from their tested tree in at least one file, so the
  hook ran its tests as before (commit checks of 2.6 s to 400 s).
- So the skip does fire on a real landing, but here it fired after a checklist that ran no tests at all. That breaks
  the approved rule (skip only when the code "already passed the full checklist") and left that code with no test
  run anywhere in the queue. Registered as [LT-1016](livetest-remediation-register.md#lt-1016).
- Fix in source: `checkedTreeForLanding` (`src/main/plan-queue/plan-queue-landing.ts`) also requires a checklist
  command that runs tests (`isTestCommand`, shared with the receipt classifier in `plan-queue-gate-receipts.ts`) whose
  receipt is `passed`. New `plan-queue-landing.spec.ts` cases `no-test-run` and `unrecognised-tests` failed before the
  fix and pass after it; `green` (with `npm run test:quiet`) still grants the skip.

- The app rebuilt at 20:50 local on 8 November contains the LT-1016 fix (`isTestCommand` is in its compiled
  `plan-queue-landing.js`).
- Five `plans` landings on 8 November (12:29Z to 16:59Z, eight-command checklists, all green) never skipped: each
  landed commit also changed `docs/generated/architecture-inventory.json` against its tested tree, rebuilt by the hook
  before `test:staged`, and the hook demanded an exact tree match. Commit checks took 83 to 264 seconds. So the skip
  could fire for almost no real plan landing. Registered as [LT-1017](livetest-remediation-register.md#lt-1017) and
  fixed in source: the hook's check ignores regenerated documentation only. The hook now prints
  "Skipping related tests: this staged code already passed the queue checklist."

**Item 2 stays open.** After both fixes are in a rebuilt app it needs two real landings in this repository: a plan job
whose full checklist (with `npm run test:quiet`) passed on exactly the landed code, where the commit check is short;
and a livetest job that changed code, where the commit check runs the related tests. The printed line can only be
read if the hook output is kept, so the evidence is the tree comparison plus `commitCheckMs`, as above.

## Evidence follow-up — 2026-11-08, waiting message during a grouped run

Installed app repackaged 20:50 local on 8 November. Disposable project
`_scratch/batch-live-20261108/project` (Node, no packages, baseline test waits 150 s), four independent plans
(`2026-11-08-wait-{one,two,three,four}`). Started by a one-time automation (second attempt; the first, at 09:47,
was blocked by the scheduled-session approval defect fixed in
[the approvals plan](2026-11-08-scheduled-session-tool-approvals_plan.md)). Run `5b97f206-ac31-46e2-aa0a-a4f386cc0df2`:
`worker_slots` 4, `verification_slots` 1, `check_batch_size` 4, checklist `node --test tests/*.test.mjs`, no post-merge
gate. Workload stayed at 5 (unchanged); the machine-wide one-checklist-at-a-time limit made the jobs wait. Evidence,
rows and snapshots are under `_scratch/batch-live-20261108/evidence/`.

- 21:31:55Z: wait-three's solo checklist running; wait-four and wait-two `awaiting-slot`, page step
  "waiting for a free check slot".
- 21:34:17Z: one checklist for a group of three (leader wait-four; members wait-one, wait-two). Read at about 21:34:20Z
  with `plan_queue_status` `evidence: true`:
  - wait-one: step "2026-11-08-wait-one: waiting to be checked with another job, 2 min", hint
    "Waiting to be checked together with 2026-11-08-wait-four_plan.md";
  - wait-two: the same, "3 min";
  - wait-four: "Checking 2026-11-08-wait-four: tests running".
  **The waiting message passed.** The step line itself says "another job"; the hint names the job.
- All four landed in round 1 with separate Codex checker sessions and PASS verdicts. Final notice:
  "Landed 4, parked 0, skipped 0, not reached 0. 4 test runs covered 4 jobs." No combined copy, queue branch or
  worktree remains; four hidden retained-plan files remain in the project, as in earlier runs.

**No saving in this run, and why.** Order of events: wait-three (checked alone) landed at 21:35:36, while the
three-job group was being checked on the old base. wait-four, whose verification had already begun, used the group
receipts and landed at 21:38:22. wait-two and wait-one had to re-check on the new base, as a group of two at 21:36:51.
wait-four's landing then moved the base again, so wait-one (still waiting for its checker turn) re-checked alone at
22:05:56, after waiting behind a real work-finding check. Each re-check followed the rule that receipts apply only to
the exact code tested. When jobs finish at staggered times and checklists run one at a time, landings of jobs outside
a group cancel the group's results for members that have not yet started their own review. This is a limit of the
design, not a reproduced defect. Options for James: hold other landings in a folder while a group's checklist runs,
or let a member keep its receipts when the newly landed changes touch none of its files.

The automation's closing `automation_result` was refused with "This scheduled run has already ended (succeeded)…",
because the scheduled run ended when the parent's first turn ended; the queue run itself was unaffected.

## Evidence follow-up — 2026-11-11, landings since the rebuild, and a real-index probe of the hook

Read-only work by a queue livetest worker; no dev app was launched (nothing here needed the screen), no setting, database
row, branch or source file was changed. Evidence is under `_scratch/batch-live-20261111/` in the root checkout
(`landings.tsv`, `summary.txt`, `hook-probe-output.txt`).

**Build.** Installed `app.asar` modified 2026-11-10T20:04Z. It contains `isTestCommand` (the LT-1016 fix, in the compiled landing code).
The LT-1017 fix is in `scripts/run-git-hook.js`, which the hook runs from this repository's own checkout, not from the installed
archive (`DOCUMENTATION_ARTIFACTS` is absent from the archive, as expected). Both are in the checkout at `36611bb65`.

**Landings.** Read-only query of `plan_queue_item_events` (`landing-timing`, outcome `landed`) in the queue database for
2026-11-10 20:04Z onwards: 19 landings, 13 in this repository (6 in another project, where the hook ignores the proof variables).
All 13 were `plans` jobs with the same eight-command checklist including `npm run test:quiet` (every receipt `passed`).
For each I compared the receipts' `testedTree` with the landed commit (`git diff-tree`, documents excluded) and read
`commitCheckMs`. Result:

- Nine landed commits carried no code of their own or code that differed from the tested tree (a group's combined tree, or a
  moved base). The hook correctly had no proof for those. Short commit checks among them (3 to 6 s) are landings with no
  program files in the commit, so they say nothing about the skip.
- Two landings had code identical to the tested tree: `3d6e1fd1` (commit `ace29874a`) and `4ed0a546` (commit `851c5889f`).
  - `3d6e1fd1` changed only its own closed documents (no program files), `commitCheckMs` 3,246: consistent with the skip, but it
    cannot distinguish skip from nothing-to-test.
  - `4ed0a546` is the useful case. Four program files and two spec files, code identical to its tested tree, yet
    `commitCheckMs` 105,690, so the tests ran. The only differences from the tested tree were documents: its group's tested tree
    held a runbook (`docs/runbooks/recall-replay-quarterly.md`, added on the other group member's branch) that the landing
    did not carry, and the other member's closed documents, which the first member's earlier landing had already put on main.
    `testedLandingIndex` ignores only the landing's own closed documents, so a different document cancels the skip. This
    follows the stated rule (exact code and documents, bar regenerated documentation and the landing's own closures), but it
    means a group member that lands second is likely to run its tests again even when its code is unchanged.
- No `livetests` job has landed in this repository since the rebuild, so "a livetest that changed code runs the hook's
  related tests" has no real landing yet.

**Hook script against real git indexes.** A probe (`/tmp` script, since deleted) called the real `runHook('pre-commit')` from
`scripts/run-git-hook.js` with the real `git write-tree` and `git diff-tree` on temporary index files (so no worktree or index
here was touched), the proof variables set to this checkout's tree, and recorded, rather than ran, the npm steps. Output in
`hook-probe-output.txt`:

| Staged index compared with the tested tree | Related tests (`test:staged`) | Other steps |
| --- | --- | --- |
| identical | skipped, hook printed "Skipping related tests: this staged code already passed the queue checklist." | all six recorded |
| only `docs/generated/architecture-inventory.json` differs | skipped, same line | all six recorded |
| `src/main/register-aliases.ts` (regenerated code) differs | runs | all six recorded |
| a program file differs | runs | all six recorded |
| another document differs | runs | all six recorded |
| proof variables unset | runs | all six recorded |

Focused specs `plan-queue-landing.spec.ts`, `run-git-hook.spec.ts`, `plan-queue-squash.spec.ts`: three files, 84 tests passed,
exit 0 (`npm run test:quiet`, in the worktree).

**Result.** The fixes work as designed at the hook script and in source; the rebuilt app has made real landings that did not
refute them (`4ed0a546` shows the refusal path with real data). The live check still needs, on the rebuilt app, one real
`plans` landing whose program code equals its tested tree and whose own closed documents are the only difference (expected:
commit check of seconds, not minutes), and one `livetests` landing that changes code (expected: commit check as long as the
related tests). Neither has occurred; they depend on which jobs the queue lands next, so an agent cannot stage them without
changing real runs. **Item 2 stays open.** The other items in this document are unchanged and already passed.

## Hook skip on a real landing in the Harness repository

**Steps.** On the rebuilt installed app (archive 2026-11-10T20:04Z or later, with the LT-1016 and LT-1017 fixes), let the queue
land two real jobs in this repository. First, a plans job whose full checklist, including `npm run test:quiet`, passed on exactly
the code that lands and whose own closed documents are the only difference from the tested tree. Second, a livetests job that
changes code. Read each landing's `commitCheckMs` from the `plan_queue_item_events` `landing-timing` row and compare the receipts'
`testedTree` with the landed commit using `git diff-tree`.

**Expected result.** The first landing's commit check takes seconds (the hook skipped its related tests but still ran its other
steps). The second landing's commit check runs the related tests and takes as long as they do.

**Why deferred.** It needs two real queue landings in this repository with those exact shapes. Since the rebuild, 13 landings
occurred and none was the first shape (`4ed0a546` had identical code but a different document, so tests correctly ran) and none
was a livetests landing with code. An agent cannot stage these without changing James's real queue runs.

## Evidence run — 2026-12-07, hook skip on real landings (item 2 passed)

Read-only work by a queue livetest worker. No dev app was started (nothing needed the screen), and no setting, database row,
branch or source file was changed. Scripts, the per-landing table and the notes are in
`_scratch/batch-live-20261207/` in the root checkout (`q.py`, `cls.py`, `cls-with-header.tsv`, `lt-code.txt`).

**Build.** Installed `app.asar` modified 2026-12-07 10:12 local; its compiled `plan-queue-landing.js` contains `isTestCommand`
(the LT-1016 fix). The LT-1017 fix is in `scripts/run-git-hook.js`, which the hook runs from this repository's own checkout.
The query below covers landings from 2026-11-11 00:00 local onwards, all after the 2026-11-10 20:04Z rebuild that carried both fixes.

**Method.** For every `landing-timing` event with outcome `landed` and a `commitCheckMs` in `loop-mode.db` (read only), in runs whose
workspace is this repository: 250 landings (162 `plans`, 88 `livetests`). For each I took the item's receipts from its verdict
(`gatesRun`: command, `testedTree`, classification) and compared the receipts' `testedTree` with the landed commit's tree using
`git diff-tree -r`, excluding only what the hook and `testedLandingIndex` exclude: `docs/generated/architecture-inventory.json` and
the landing's own `_completed.md` / `_closure_completed.json` files. "Code" below means changed files outside `docs/` and `.md`.

**Plans landing, code identical to the tested tree (expected: seconds).** 158 of 162 plan landings have a test command that
passed in their checklist (82 with identical code, 76 with different code); 4 lack a recorded tested tree and are not counted. Of the plan landings with spec files in the commit and
a passed test gate:

| Landed code compared with tested tree | Landings | Commit check, fastest / median / slowest |
| --- | --- | --- |
| identical (the skip applies) | 73 | 1.8 s / 2.2 s / 20.4 s |
| different (tests must run) | 70 | 51.6 s / 183.4 s / 952.0 s |

Examples of the first row: `7390f60a` (commit `c72db31e3`, 26 code files, 10 spec files) 1,805 ms; `c3ae762d` (`ff86a24b9`, 127 code files,
49 spec files) 1,972 ms; `d04918ad` (`505fbdfc1`, 127 code files, 39 spec files) 7,936 ms. A commit that changes dozens of spec files
cannot run its related tests in two seconds, so the hook skipped them and, per the 2026-11-11 real-index probe, still ran its other
steps. In the second row the same kind of commit takes minutes: `0d1cae7b` (`b214cd55a`, 3 code files, 2 spec files) 183,423 ms; `82831102`
(`a3cc9ee6c`, 18 code files, 8 spec files) 951,985 ms. This is the contrast the 2026-11-11 run lacked (it had one such case,
`4ed0a546`, and it showed the refusal path). The printed line "Skipping related tests: this staged code already passed the queue
checklist." is still unreadable for a successful landing (the hook output is kept only on failure), so the evidence is the tree
comparison plus `commitCheckMs`, as the earlier sections defined. Also seen: group members landing second ran their tests when a
different document or a moved base made the trees differ (the rule working as designed, recorded 2026-11-11).

**Livetests landing that changed code (expected: tests run).** 49 of the 88 `livetests` landings changed files under `src/` or
`scripts/`. All 49 took between 47.2 s (`81dfa6db`, 1 code file, 1 spec file) and 1,022 s (`94345cbe`); none took seconds. Every
livetest checklist in this period ran no tests (all 88 have no passed test gate), so the queue gave the hook no proof, and the
related tests ran, as expected. The other 39 `livetests` landings changed only documents or evidence files (for example `f818368ff`,
`3c63afaf8`, 2.1 s and 3.5 s), which say nothing either way.

Focused specs `plan-queue-landing.spec.ts`, `run-git-hook.spec.ts`, `plan-queue-squash.spec.ts`: three files, 91 tests passed, exit 0
(`npm run test:quiet`, run on the Windows PC, in the worktree).

**Result: item 2 passed.** Both shapes the check required now exist on the rebuilt app: plan landings whose program code equals the
fully green tested tree commit in seconds, and livetest landings that change code run the related tests for as long as they take.
This rests on timing and tree comparison, not on reading the printed line. **No check in this document remains open.**
