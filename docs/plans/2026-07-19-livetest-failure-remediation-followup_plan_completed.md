## Landing blocker to clear (24 Oct, coordinator handoff) — CLEARED 24 Oct

The landing guard refuses this branch because it carries two ACTIVE planning documents belonging to another plan:
`docs/plans/2026-10-14-local-model-plan-execute-ab_plan.md` and `..._plan_livetest.md` (the branch has modified
copies of files that now exist on main). Before the next landing attempt, in the worktree run
`git checkout main -- docs/plans/2026-10-14-local-model-plan-execute-ab_plan.md docs/plans/2026-10-14-local-model-plan-execute-ab_plan_livetest.md`
so those two paths match main exactly, let the coordinator checkpoint it, and confirm
`git diff --name-only main...HEAD -- docs/plans` lists nothing but this plan's own register entries. Do not edit those
two documents at all - they belong to the local-model plan.

Cleared 24 Oct (later): the two paths are checked out to `main`'s exact text in the worktree (staged for the
coordinator's checkpoint). The guard rule is `plan-queue-squash.ts`'s `stagedActiveDocuments` — any staged
`_plan`/`_livetest`/`_spec` document without a standing-register marker refuses the landing commit — so this
branch must not carry any change to those paths, including the round-6 LT-708 reconciliation. That
reconciliation deliberately leaves the branch: it stays in the register's LT-708 numbering note (reworded for
the exact state — working copies repointed at LT-708, committed copies left on `main`'s text whose LT-707
references mean LT-708) and in the local-model campaign's root-checkout working copies, which that campaign
lands itself. Confirmation: `git diff --name-only main -- docs/plans` (worktree and staged index against
`main`) lists only `livetest-remediation-register.md`; the committed three-dot `main...HEAD` form lists the
same once the coordinator checkpoints this revert. Targeted evidence (24 Oct, this worktree): the five
related spec files pass (112 tests — cost tracker, cost-history restore handlers, LT-707 restore flow, cost
history restore component, Costs page); `npx tsc --noEmit` 0 errors; `npm run typecheck:spec` exit 0;
`npm run lint` clean; `npm run check:ts-max-loc` exit 0 (pre-existing tolerance notes only);
`npm run check:ui-hints` clean; `npm run generate:ipc` and `npm run generate:architecture` current and
idempotent (the inventory refreshes the reverted plan document's line count and the register's; the reverted live-test doc is below its `largeFiles` threshold).


# Live-test failure remediation follow-up

**Coordinator note (23 Oct) - the queued document path is intentionally stale; do not "fix" it by recreating the old
name.** This plan was renamed from `2026-07-19-livetest-failure-remediation_plan.md` to this `-followup` name because
the old name's `_completed` target is the historical July campaign plan (kept intact; its register anchors must not
move). The queue item still records the old path, so the queue's automatic document close cannot run for it. The
coordinator lands this item's code through the operator landing path and closes THIS document by hand as
`2026-07-19-livetest-failure-remediation-followup_plan_completed.md`. Workers must not recreate the old colliding
path or rename this file back.


## Status

On main: yes, all of it. It arrived in four commits.

- `4dc49f422`, 6 November 2026, merged by hand by James: cost-history restoration (LT-1354, called LT-707 below),
  one-message plugin provider sessions (LT-709) and the fresh-profile migration race (LT-710).
- `2d210df7a`, 3 November 2026: the 60-minute queue hook limit.
- `83465362e`, 6 November 2026: the Copilot account and large-output command fixes (LT-780, LT-781).
- `339d21c9c`, 21 November 2026: triage tool discovery (LT-722).
- Added 23 December 2026: the test that `aio-mcp browser-gateway` exits when its input closes, even with file logging
  on. It was the one useful item the hand merge left on the branch.
- Left out on purpose: the branch's test relaxations (`dependency-compatibility.spec.ts`,
  `sea-build-repeatability.spec.ts`), and its documents and queue file changes, which `main` has moved past.
  The older `ffb4df` branch also has an atomic PID-file write in `provider-runtime-diagnostics.spec.ts`; optional
  test hardening, not carried over.
- Live checks: [command line, triage and landing](2026-07-19-livetest-failure-remediation-followup_plan_livetest_completed.md) and
  [cost history](2026-07-19-livetest-failure-remediation_plan_livetest_completed.md).
- Not owned here: LT-1018 to LT-1023, LT-1036, LT-1043 to LT-1051, LT-1422 to LT-1424, LT-1446 and LT-1473. The
  sections at the end only point to them; their status is in the [register](livetest-remediation-register.md) or the
  plan that fixes them.
- Every dated section, above and below, is history. Where one says work is unmerged or awaiting review, this block is right.

## Verification round 1 fixes — 2 November 2026

The coordinator checkpointed the prior worker handoff as `1b44d505b`; this round
starts clean at that commit on the same `bc1d55` branch and checkout. The worker
checked the verifier's findings against the current source and reproduced both
failure mechanisms without a full-suite rerun or artificial CPU load.

- [x] **Model-token guard:** the unchanged guard deterministically rejects the
  two concrete Claude 5.5 IDs in `frontier-cost-attribution.ts`; the baseline
  fails one test while the entire pause-control file passes. These paths are
  identical between `main` and the starting checkpoint. Added `OPUS_55` and
  `SONNET_55` to the existing shared pinned-model constants, then used them in
  frontier attribution, the existing accounting-only ID list and pricing keys.
  ID strings, prices and offered model lists are preserved; the guard and its
  allowlist are unchanged. Guard, provider, pricing, title-generation and HyDE
  checks pass (seven files / 641 tests).
- [x] **Pause-control timing:** traced normalized provider error → remembered
  reopened-worker failure → successful readiness → locked parking → real Git
  checkpoint/removal → parked state. The old test polled that final state with
  Vitest's default one-second deadline, despite the Git work having no such
  runtime contract. Holding only its checkpoint behind a fixture promise
  deterministically reproduces the same failed assertion; releasing it allows
  the real coordinator to finish. The retained test now controls this boundary,
  awaits coordinator settlement after releasing the real checkpoint and keeps
  the parked/worker-error and single-worker assertions. It additionally checks
  the original provider error in the parked detail. No production coordinator
  behavior, timeout or failure handling changed. The isolated case and the
  whole pause-control file pass. The verifier's historical run timing was not
  recaptured; this removes the demonstrated timing dependency rather than
  claiming a new production race fix.
- [x] **Current verification:** the final uncached explicit related selection
  passes 34 actual files / 987 tests, zero failures or skips. Default/Electron
  and spec typechecks, both lint commands, size/hint checks, both builds,
  IPC/export/contracts/architecture validation and whitespace checks pass.
  Generators already match their output and are byte-identical on repetition.
  The renderer's existing initial-bundle warning remains. No full suite was run
  by this worker; the prior verifier's red full gate still requires its rerun.
- [x] **Review and evidence:** fresh implementer review checks the minimal
  source change, unchanged guard/pricing/model-picker behavior and fixture
  assertions. No unresolved actionable issue was found; this is not an
  independent gate PASS. Both expected red reproductions, all green commands,
  raw test logs/JSON, selection, source seal and cleanup receipt are retained in
  [round-1 worker evidence](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-bc1d55/docs/plans/receipts/2026-11-02-remediation-review-round1/REPORT.md).

Only three product/test source paths change in this round. The historical owner
copy tracked inside the worktree, foreign active plans, original register,
previous sealed receipts and installed application are unchanged. The
authoritative owner is updated only here, stays active and is not renamed.
Dependencies remain available for the verifier; remove only this run's refreshed
main/renderer output and its own scratch tools after sealing. Actual removal and
post-cleanup hash checks are in the cleanup receipt. Run `npm run build:main`
before the next compiled runtime checks. No commit, index change, stash, branch
change, worktree creation, external provider request or real-history write was
performed. Existing live-test deferrals and their authority boundaries are unchanged.

## Resumed worker handoff — 2 November 2026

Current checkout: `queue/2026-07-19-livetest-failure-re-bc1d55`, initial/current
HEAD `d6a750862`. The checkout started clean. The worker read this entire root-owned
plan, its linked live-test supplement, current history and the `main...HEAD` diff.
No separate spec is linked. All recorded implementation checkboxes are already
checked, and all seven defect identifiers' implementations (LT-710 and migration
LT-723 share one repair) plus the hook deadline fix are present in this checkpoint.
Historical accounts naming other checkouts are not evidence for this checkout.

- [x] Confirmed the retained application wiring for explicit cost restoration and
  cache reload, scoped one-message provider sessions, migration ownership,
  authenticated CLI payloads/output completion and triage discovery. No further
  product-code or test changes were needed in this resume.
- [x] Regenerated aliases, preload channels and the architecture inventory. Only
  `docs/generated/architecture-inventory.json` needed updating: five existing
  branch channels, the restoration preload domain, and register/plugin-manager
  line counts were missing from the checkpoint's inventory. Every prior channel
  name/value remains intact. A second run of all three generators is byte-identical.
- [x] Fresh uncached baseline: five files / 63 tests pass. Fresh explicit focused
  selection: 24 files / 280 tests pass, including every changed spec, compiled
  CJS/ESM/application-archive provider execution, two native migration owners,
  real spawned CLI pipe/backpressure/exit behavior and queue deadline/teardown.
  The inventory generator's separate regression passes eight tests. No skips or
  failures in any of these runs; no full suite was run.
- [x] Default, spec and Electron-program typechecks, full lint, size/hint checks,
  both builds, IPC/export/contracts/architecture validation and whitespace checks
  pass. The existing renderer initial-bundle warning remains (1.65 MB versus a
  1 MB warning budget). The unchanged dependency guard passes with this checkout's
  supplied install; no dependency installation or manifest change was necessary.
- [x] Fresh implementer review of the retained repairs and generated delta found
  no actionable issue. This is not an independent completion-gate PASS. The full
  suite and fresh independent review remain the queue verifier's responsibility.

Current report, compressed exact logs, command receipts, source/artifact seal and
cleanup receipt: [2 November worker evidence](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-bc1d55/docs/plans/receipts/2026-11-02-remediation-resume/REPORT.md).
This report's results supersede prior worker results only for this checkout;
earlier evidence is not recreated or asserted present here. The root owner stays
at this exact path and active name; the historical owner copy tracked in the
worktree and foreign active local-model documents are unchanged. Root Git already
tracks this owner as modified/unstaged; its live-test supplement remains untracked.

Installed account/output acceptance, actual running-coordinator deadline acceptance,
three consecutive live Claude triage reports and James-controlled real-history
restore/undo/reapply remain open in the existing linked live-test documents. No
fresh provider/account request, browser or desktop interaction, real-history write,
installed-app replacement/restart, commit, staging, stash, branch change or worktree
creation was performed. Isolated automated tests manage and remove their own fixtures.

After sealing, remove only this run's disposable build output and scratch tooling,
preserving dependencies, unrelated pre-existing build directories and AIO's checkout.
The cleanup receipt records actual removal and post-cleanup source-hash verification.
Verifier: run `npm run build:main` before compiled-provider/worker tests. Coordinator:
retain this receipt directory, rewrite the temporary evidence link when landing and
regenerate the index-based architecture inventory after checkpointing new evidence.
The worker does not close or rename this plan.

## Post-merge hook deadline remediation — 30 October 2026

The resumed worker is addressing the coordinator's `git commit` hook timeout at
900,000 ms; no repository commit, staging, branch change or worktree creation is
authorized or performed. Earlier implementation/receipt folders remain intact.

- [x] Read the root-owned plan, current branch history and main-to-branch diff.
  The supplied tail contains passing tests before the queue kills the hook, not
  an assertion failure. Current discovery over the landing diff selects 883
  related files from 49 source paths, takes 52.161 seconds, and chooses one
  worker. A separate 300 ms CPU sample observes 17.97 busy cores of 18. The
  selected file durations in the retained verifier report sum to 1,292.842
  seconds before worker setup/import/environment costs (an estimate of the
  serial budget, not a newly executed serial run). A fixed 900-second
  deadline is incompatible with the deliberately host-aware single-worker pool.
- [x] Extend only the combined landing-hook budget to a bounded 60 minutes.
  Individual post-merge command budgets stay at 15 minutes; cancellation,
  process-group cleanup, explicit timeout arguments, test selection, assertions
  and the host-aware worker policy are preserved. Both the public default and
  `buildLandingCommit` use the same hook constant.
- [x] Reproduce the cutoff using a real child hook and Git fixture, advancing
  only the parent's deadline clock by 25 minutes. It fails before the production
  fix and commits the isolated fixture successfully after it. Existing explicit
  timeout/descendant-cleanup and landing tests also pass (31 tests in 3 files).
- [x] Finish the hook-check rerun and static/build checks. The actual combined
  hook checks take 1,751.352 seconds (about 29 minutes), exit zero and preserve
  the index: 887 files selected, 886 pass and one is skipped; 13,823 tests pass,
  six are skipped, no failures. The agent reporter emits only skip totals, so
  their names are not independently recorded by this run and skips are not
  treated as passes. The new two-file source change expands the original
  landing selection from 49 to 51 source paths, without dropping any of them.
  Both default/spec and Electron-program typechecks, full lint, size/hint
  checks, main/renderer builds, export/IPC/contracts/architecture validation
  and generator idempotence pass. The renderer's existing bundle warning remains.

Current report, exact logs, command receipts, source seal and cleanup receipt:
[hook-deadline evidence](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-ef5b00/docs/plans/receipts/2026-10-30-remediation-hook-timeout/REPORT.md).
The
hook-check wrapper executes the normal lint/generator/size/related-test steps
against `main...HEAD` plus current source edits. It suppresses only the generator
`git add`, preserving the worker's index, and injects the same landing source
selection instead of detaching or committing. It is not a claim that a real
landing commit was made. No full test suite is run by this worker.

The fresh implementer diff review finds no actionable issue: the same hook
constant reaches both call paths, explicit timeout/cancellation/process cleanup
and all existing assertions remain intact, and generators are current. It is
not an independent completion gate. The earlier 27/30 October receipts, the
historical owner copy tracked in this worktree and the foreign active local-model
documents are unchanged. The main build refreshed the pre-existing disposable
dist tree; that rebuilt output and this run's scratch runtime were removed
after sealing, retaining dependency/cache symlinks and the durable receipts. Actual
removal and post-cleanup source-hash checks are in the cleanup receipt. The
verifier must rebuild before compiled-worker tests. Coordinator: retain the new
receipt folder, rewrite this temporary evidence link on landing, and regenerate
the index-based inventory after checkpointing.

A fresh read-only reviewer attempt returned HTTP 429 with the provider's monthly
spend-limit refusal before reviewing anything. This is not a review PASS or an
assertion that all accounts are unavailable. The full independent completion gate
remains the queue verifier's responsibility. The already-running coordinator
cannot acquire this new deadline from source edits; installed/runtime acceptance
is recorded in [live check 4](2026-07-19-livetest-failure-remediation-followup_plan_livetest_completed.md#4-running-queue-hook-budget).
The worker does not replace or restart the installed app.

## Resumed worker integration — 30 October 2026

Current checkout: `queue/2026-07-19-livetest-failure-re-ef5b00`, initial HEAD
`0389bf165`. The checkout started clean and matched main, but lacked the LT-707,
LT-709, LT-710, LT-780 and LT-781 implementations described in the historical
handoffs below. Those handoffs are historical evidence, not current-checkout proof.
The worker recovered only this plan's changes from preserved branch
`queue/2026-07-19-livetest-failure-re-9dc40b` at `e871c3be3`, preserving newer main.
No separate spec is linked. The root-owned plan remains here and is never copied
into the worktree or renamed by this worker.

- LT-710/LT-723: deterministic and compiled two-native-connection checks reproduced
  the exact migration-001 duplicate receipt before the fix. After restoring the
  immediate write transaction and second discovery/checksum read, both pass.
  LT-723 in this plan means the Codex progress campaign's migration finding,
  which is the same defect as LT-710. Other pending campaigns independently used
  LT-723 for unrelated defects; their IDs and documents are not changed here.
- LT-780/LT-781: all four strict-transport account commands and the truncated
  65,536/450,316-byte output reproduced before recovery. The rebuilt transport
  regression now passes. Current authenticated-parent reads also pass: valid JSON,
  exit zero, no stderr; settings pipe/file outputs are identical (116,908 bytes,
  225 settings). Only aggregate receipts were retained. A route policy refusal is
  a valid read, not a successful provider spawn.
- LT-722: the regression reproduced missing Harness discovery instructions. Triage
  now shares the verifier's provider-neutral discovery route for its own report
  tool and verifies the actual `applied`/`unmatched` receipt or the exact tool error.
  Prompt, triage scheduler, native migrations and transport tests pass in the
  initial focused check. Real Claude acceptance remains separate from these tests.
- LT-707 recovery/source checks pass. The older branch's native-finality fixture
  edit is deliberately excluded: current main already has deterministic timers,
  a final-write acknowledgment and a stronger response assertion. Restoring the
  older real-time timeout would remove newer coverage.
- Delegation: both Claude attempts returned the service's spend-limit refusal
  (HTTP 429). The Copilot calls timed out at the tool boundary after 300 seconds;
  their partial changes were reviewed and checked directly, not counted as
  completed delegated work. No provider outage or all-account exhaustion is inferred.

Current command receipts and live aggregates: this worktree's
`_scratch/followup-resume/`. Final source/check seal, durable evidence, full
focused selection, static/build/generator results and cleanup are recorded below.
The full suite and fresh independent gate remain reserved for the queue verifier.
No real history restoration, installed-app replacement/restart, sign-in, commit,
stash, branch change or worktree creation has been performed.

### Final worker evidence and as-built notes — 30 October 2026

All six implementation groups are present and worker-verified in this checkout:

| Scope | Current result |
| --- | --- |
| LT-707 recovery | Narrow restore/undo, frozen attribution evidence, idempotence/rollback, live cache refresh, memory-only spend preservation and Costs card restored; isolated source/handler/component tests pass. Real history was not written. |
| LT-709 provider sessions | Compiled CJS/ESM activation, shipped SDK/helper and actual application-archive checks pass; one-message reply, invalid-package refusal, teardown and cache/timeout tests pass. The ordinary built-in-only session route stays truthful. |
| LT-710 / migration LT-723 | Deterministic/native two-owner race is red before and green after restoration. A real compiled context worker and main database owner also initialize one fresh profile with each current migration recorded once, then stop and remove the profile. |
| LT-780 | Four rebuilt account CLI reads pass against the strict transport and current authenticated parent; account writes and leak guards remain restricted. |
| LT-781 | Large piped output regression, failure status and logging-forwarder EOF lifecycle pass; live settings pipe/file results match exactly. |
| LT-722 | Shared provider-neutral discovery route and actual applied/unmatched reporting receipt are tested. Real Claude attempted once and stopped on a reported usage/spend limit; three consecutive reports remain unverified in live check 3. |

Final explicit focused selection: **129 files selected; 128 passed, one environment-skipped;
1,599 tests passed, six skipped, zero failures**. No full suite was run. Both typechecks,
lint, size/hint checks, main/renderer/CLI builds, IPC/export/contract validation,
architecture checks and generator idempotence pass. Generators preserve every existing
IPC channel and add exactly the five recovery/provider-session channels. The normal main
prebuild refreshes the installed Codex CLI protocol snapshot to 0.166.0. The renderer's
existing initial-bundle budget warning remains visible.

The six existing environment skips are not passes: two SEA cases lack this Node's SEA
capability; three process-descendant checks require denied process inspection; the optional
portable review-server copy is absent. They remain unchanged. Earlier failed focused runs
and the exact errors are retained, not overwritten.

Fresh implementer review corrected the two preload shortcuts left by the timed-out recovery
calls: both now use generated channel types directly. It also corrected triage's receipt
contract (the coordinator returns applied/unmatched, not the verifier's accepted flag), and
made the Costs focus test use the real restoration child with strict unknown-element checks.
The first broad run exposed three inherited native worker fixture setup races; one persisted
in isolation. The tests now hold only the fixture's timeout clock until its real child has
produced the prerequisite PID/output, then drive the same production timeout/grace path.
All original output bounds, truncation flags, failure statuses, taskkill calls, liveness and
duration assertions remain intact. No production process-execution code or timeouts changed.
The original broader selection then passes again after this fixture correction.

Current durable report, seal, receipts and compressed exact command logs:
[worker evidence](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-ef5b00/docs/plans/receipts/2026-10-30-remediation-followup/REPORT.md).
The preserved 27 October evidence is also retained unchanged under the worktree's Git-visible
`docs/plans/receipts/2026-10-27-remediation-followup/`; its original integrity seal passes.
The repository now ignores `*evidence/` folders, so receipts use this visible destination
without changing the ignore policy or staging anything. Coordinator: retain both receipt
folders and rewrite this temporary absolute link to the same repository-relative path when
landing. The architecture generator uses the Git index; regenerate after checkpointing the
new source/receipt files, as the commit hook normally does.

This is implementer evidence, not a fresh independent completion-gate PASS. Full-suite and
fresh independent review stay with the queue verifier. No plan/spec is closed or renamed.
The authoritative plan happens to be tracked in root (modified, unstaged); the supplemental
live-test document remains untracked there. No owner document was copied into this worktree. This base already tracks a historical
copy of this same owner path; that copy is left byte-identical to HEAD and was never
edited. Only this absolute root owner is authoritative and updated. Foreign active
local-model documents are untouched. No commit, stash, branch change, merge,
worktree creation, dependency install, real-history write, sign-in, or installed-app restart
was performed. The real Claude attempt and disposable provider fixtures are scoped above.

After the report/seal/receipts are written, remove this run's dist, Angular cache and scratch
runtime; retain pre-existing dependency links and AIO's checkout. Actual removal and the
post-cleanup source-hash recheck are recorded in the evidence cleanup receipt. Verifier:
run build:main again before compiled-worker/provider tests. The live checks stay in the
[follow-up supplement](2026-07-19-livetest-failure-remediation-followup_plan_livetest_completed.md), the
[existing recovery live-test document](2026-07-19-livetest-failure-remediation_plan_livetest_completed.md)
and Phase A's own live-test document.

## Merge-conflict handoff — 27 October 2026

This resume is limited to resolving the coordinator's in-progress merge, not the newer
unchecked follow-up items appended by other campaigns. The merge remains open for the
coordinator; the worker made no commit, abort, branch change or document rename.

- [x] Resolved and explicitly staged all three conflicted files. Plugins retains main's
  runtime-package/trust layout and retired legacy controls, plus this branch's imported
  and rendered one-message provider-session component. The obsolete `CommonModule`
  reference is removed. No tests, expectations, configuration or source contracts changed.
- [x] Regenerated preload channels from the merged contracts, then regenerated the
  architecture inventory after staging the resolved page. Every incoming main channel is
  preserved, with exactly five branch additions (three history-restoration and two
  provider-session channels). Retired legacy plugin/shared-connector channels stay retired.
  Both generators are idempotent, and staged bytes match the checked working files.
- [x] Baseline reproduced the page's `CommonModule is not defined` load failure. After
  resolution, focused checks pass: 12 actual spec files / 162 tests, including the page,
  child, contracts, inventory generator, compiled provider/archived-SDK runtime, readiness,
  timeouts, restoration handlers and Costs components. Main relocated the restoration
  handler spec under `handlers/__tests__`; its corrected explicit selection passes.
- [x] Both typechecks, lint, size/hint checks, both builds, IPC/export/contract validation
  and architecture verification pass. The renderer retains its existing bundle-budget
  warning. The three resolved files pass the whitespace check; the whole staged merge
  retains whitespace warnings in sealed evidence logs that are byte-identical to incoming
  main. Those unrelated receipts were preserved.
- [x] Fresh independent source-only review found no actionable issues; its command access
  was restricted, so its parent/index comparison and generator execution were not verified
  independently. The worker ran those checks successfully. This is not a full completion
  gate. Screen-guide section 6: All clear.

Evidence: this queue checkout's `_scratch/merge-resolution/REPORT.md`, `seal.json`,
per-command receipts/logs and `cleanup-receipt.json`. Final checks confirm no unmerged
index entries or conflict markers. Build output created by this run is removed after
sealing; existing dependencies are preserved. Run `npm run build:main` again before the
verifier's compiled-worker tests. The full suite/full independent gate remain with the
queue verifier, and existing installed-app/history/live-check ownership is unchanged.
The authoritative plan is edited only here in the root checkout and stays active.

## Latest resumed worker handoff — 27 October 2026, LT-710 / LT-780 / LT-781

This section supersedes earlier "open/unimplemented" statements for these three items;
those accounts remain historical evidence. No separate spec is linked. The worker read this
whole root-owned follow-up, the existing branch history/diff and the originating campaign
notes. Routine choice: implement the newly appended defects as part of this authorized
follow-up, retaining the earlier recovery/provider work and the separate benchmark ownership.
No commit, staging, stash, branch/worktree creation, root manifest edit, installed-app
replacement/restart, real-history write, sign-in or provider request was performed.

- [x] **LT-710:** reproduced the exact migration-001 duplicate-name failure both with a
  deterministic stale-discovery interleaving and two real native SQLite connections through
  compiled production code. `runMigrations` keeps a read-only current-schema fast path;
  otherwise it uses `BEGIN IMMEDIATE` and rediscovers/validates under the write lock. SQL
  and checksum errors still fail and roll back; callbacks do not count another owner's work.
  The compiled regression also proves lock-before-read and a current WAL database opening
  behind another writer. The native test compiles current source itself and removes both
  its build and database, avoiding a missing/stale `dist` dependency. A real trigger-induced
  automatic rollback preserves the original migration failure in the top-level message.
  No migration text, receipt uniqueness or checksum guard was weakened. The existing five-second
  lock contention deadline is unchanged; this fix does not promise unlimited startup waiting.
- [x] **LT-780:** recovered the already committed human/external campaign's narrow CLI fix
  and spawned transport regression from `4c4b4da50`, without importing its other files. All
  four account verbs failed against the strict real dispatcher before the fix and pass after
  it. The rebuilt local CLI also reads the current authenticated parent successfully; it
  reports two authenticated profiles. Route's `ok: false` is a valid policy refusal, not
  proof of a provider spawn. Account mutations and strict response-leak guards stay intact.
- [x] **LT-781:** the spawned real CLI reproduced only 65,536 of 450,316 expected JSON bytes
  with exit zero. The dispatcher drains stdout and stderr before explicit exit, preserving
  complete slow-reader output, nonzero parent errors and the existing forwarder lifecycle.
  A logging-worker forwarder regression caught the initial natural-exit orphan before the
  final fix; EOF now exits without waiting for a deadline. The rebuilt CLI's real-parent settings
  read returns complete, identical pipe/file JSON: 116,264 bytes and 225 settings. Only
  counts, lengths and hashes were retained, with no settings values or authentication data.
- [x] **Existing implementation retained:** the related cost restore/cache/undo tests and
  compiled provider-session, readiness and response-timeout regressions pass in this resume.
- [x] **Worker verification:** final explicit focused selection passes, 96 files / 1,005
  tests. It includes every discovered direct `runMigrations` test caller, relevant RPC/CLI
  tests, the unchanged dependency guard and the earlier recovery/provider regressions.
  Both typechecks, lint, size/hint checks, both builds, CLI bundle build, generators,
  IPC/export/contracts checks and architecture verification pass. The renderer's existing
  initial-bundle budget warning and pre-existing size tolerances are retained in logs.

Evidence is retained in this queue checkout's
[resume evidence directory](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-9dc40b/docs/plans/2026-10-27-livetest-remediation-followup_evidence/REPORT.md): report,
source/check seal, command receipts, live aggregate receipt and exact command logs. The
second fresh read-only source reviewer found no actionable findings after all three first-pass
findings were addressed. This is source review only, not the queue's independent full gate.
All source checks above ran against this checkout. The full suite was deliberately not run.
The final native probe also passes with `dist` temporarily absent, proving current-source
compilation. The coordinator preserves the evidence and converts the temporary absolute link
to its repository-relative destination after integration, before removing this AIO checkout.

The pre-existing local dependency tree failed the unchanged compatibility guard because it
contains extra SDK/transitive packages. It was moved aside intact while `npm ci --ignore-scripts
--no-audit --no-fund` made a temporary clean install; only the pre-existing native binding and
Electron executable were reused through links. The final dependency guard passes in that clean
install. After sealing, remove the temporary install/build output and restore the preserved
original tree. The verifier must prepare a compatible install and run `build:main` before
compiled probes, without relaxing the guard. Cleanup outcome is recorded with the evidence.

The worktree register gains only the three new scoped records; LT-707/LT-708 stay intact.
LT-709's newer shared-register reconciliation remains coordinator-owned as previously noted.
The generators are current for this working tree. Architecture file inventories use the Git
index, so the coordinator regenerates after adding the new specs/evidence to its checkpoint.

Remaining checks are explicit: full suite and fresh independent completion gate belong to
the queue verifier; installed executable acceptance is in the new root-owned, untracked
[follow-up live-test document](2026-07-19-livetest-failure-remediation-followup_plan_livetest_completed.md);
James's history restoration remains in the existing recovery live-test document; Phase A
prevention/live acceptance remains with Phase A. The installed checks require an integrated,
rebuilt installed executable, which this worker has no authority to replace or restart.
The worker leaves this plan active under its original follow-up filename for the coordinator.

## Current worker handoff — 27 October 2026, after verification round 1

The same queue checkout and branch remain in scope. The resumed worker addressed the four
independent-verifier findings without commits, staging, branch changes, worktrees, root
manifest edits, real-profile writes or app restarts. LT-707's committed recovery remains
preserved. No separate spec is linked: this plan, the root register's LT-709 acceptance and
the existing LT-707 live-test document define the work.

- Dependency mismatch: reproduced the shared-install failure, then `npm ci --ignore-scripts
  --no-audit --no-fund` in this worktree produced an independent install. The unchanged
  dependency compatibility spec and final related selection pass there. The root checkout's
  extra `@modelcontextprotocol/sdk` dependency is unrelated to this branch. Its manifests and
  this branch's manifests were not changed; the fail-closed guard remains intact.
- Corrected the stale LT-709 execution note: the originating compiled diagnostic exits 0
  with installation, active lifecycle, the expected reply and cleanup. Ordinary built-in
  session creation continues rejecting plugin identifiers, as the alternative route permits.
- Replaced the 30-second total limit with five minutes of inactivity. Provider events restart
  the clock. Also fixed the worker bridge's earlier five-second send cutoff; it now uses the
  same inactivity policy for model replies, scoped to the responding adapter. Other worker
  operations keep their existing short deadline. A real compiled synthetic provider taking
  31 seconds to answer fails before the fix and passes after it.
- Made the component's writable signals private, exposed readonly views and explicit input
  methods, and verified the folder/provider/message controls dispatch the chosen request.

Current evidence: 28 related files / 280 tests pass, zero skipped; both typechecks, lint,
size/hint checks, both builds, all generators, IPC/export/contract checks and architecture
verification pass. The full suite remains reserved for the independent verifier. Exact
commands, failures encountered, final results and cleanup are retained in this worktree's
`_scratch/lt709-review-round1/report.md`, `source-check-seal.json`,
`command-receipts.jsonl`, per-command logs and `cleanup-receipt.json`. This is implementer
evidence, not an independent completion-gate verdict.

**Verifier environment precondition:** the temporary install and builds are removed after
sealing, as the worker instructions require, and the coordinator-provided dependency links
are restored. While root dependency manifests differ, use a fresh worktree-local install
before the full suite; the restored shared install is deliberately not claimed compatible.
Prepare Electron serially before parallel compiled probes (its package lazily materializes
its executable), then run `npm run build:main`. Do not weaken or skip the compatibility
guard. Regenerate the architecture inventory after the new spec enters the coordinator's
index. Do not land changes to unrelated active local-model documents.

The later LT-709 register record remains in the root checkout's newer working copy, not
this queue base. Reconcile it on integration while preserving the existing LT-707/LT-708
register changes. The coordinator owns that integration and final document closure.
James-controlled history restoration and Phase A live acceptance remain pending in their
existing live-test documents. No real provider account request or manual screen inspection
is claimed; the new timing evidence uses isolated synthetic compiled runtime code.

## Current worker handoff — 25 October 2026

Checkout: `/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-9dc40b`
on `queue/2026-07-19-livetest-failure-re-9dc40b`, base `d21fdce4b`. No separate spec is
linked by this plan; LT-707's register entry and the linked live-test document define its
recovery acceptance. No commits, branch switches, worktrees, installs or real-history writes
were performed by this worker.

### Recovery decision and as-built state

The current base and this checkout initially matched exactly and contained no restoration
module, handlers, preload domain, shared restore types or card. The previous implementation
is preserved on `queue/2026-07-19-livetest-failure-re-ffb4df`. The worker read that implementation,
its tests and the current callers, then applied only that branch's plan-owned changes relative
to its merge base. It did not replace this checkout with the parked branch: newer base work,
including the current runtime requirements and global pause integration, is preserved.

The maintenance module, typed IPC/preload/service wiring, Costs card, read-only tracker reload
and memory-only spend preservation are restored, including the earlier evidence-freezing,
atomicity, idempotence, undo, contrast and announcement fixes. The earlier test-environment
fixes (dependency-resolution comparison, SEA capability guard, finality fixture writes and
PID-receipt cleanup) are included. `docs/testing.md` now documents the dependency-resolution
comparison accurately. The LT-707 register entry is restored; the unrelated benchmark defect
remains present as LT-708 with the existing numbering explanation. Both of that campaign's
tracked active documents remain byte-identical to this base, preserving the landing fix.
The prevention module is unchanged: Phase A still owns prevention and its verification.

### Current worker evidence

- Before implementation, the existing cost/repair/page/dependency/fixture checks passed
  (5 files, 76 tests). Restoring the preserved tracker and PID-receipt regressions before
  their implementations reproduced 9 failures: the missing reload method and invalid
  empty/corrupt PID parsing. After recovery the focused checks passed (7 files, 127 tests).
- Final explicitly selected related checks passed: 30 files, 739 tests, zero failures,
  6 environment skips. These cover the restore module, IPC/cache integration, Costs
  components, cost recording callers, the native-finality fixture, dependency/SEA checks
  and every `ProcessFixtureRegistry` consumer. Skips: 2 SEA cases because this Node lacks
  the SEA fuse, 3 descendant-inspection cases because process inspection is denied in this
  session, and the portable review-server copy comparison because that optional local
  `.claude/skills` copy is absent. None is counted as passed.
- `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`,
  `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run build:main` and
  `npm run build:renderer` all exited 0. Existing file-size tolerance notes and the
  renderer's initial-bundle budget warning remain visible in the retained logs.
- `generate:aliases`, `generate:ipc` and `generate:architecture` ran; `verify:ipc`,
  `verify:exports` and `check:contracts` passed. The generated channel change adds exactly
  the three restoration channels and removes or changes no existing channel. Architecture
  inventory uses the git index for file inventories, so the coordinator must regenerate
  after staging the new files and register, as the normal commit hook does.
- Fresh implementer review traced Costs card → service → preload → trusted, validated
  handler → transactional restoration/undo → read-only cache refresh. It checked the
  preserved-history scope, transaction rollback, later provider switching, memory-only
  spend, announcements and contrast against the focused runtime tests. This is an
  implementer review, not an independent completion-gate verdict.

Evidence in this worktree: `_scratch/lt707-worker/report.md`,
`_scratch/lt707-worker/source-check-seal.json` and
`_scratch/lt707-worker/command-receipts.jsonl`, with full per-command logs alongside them.
Build output and compilation caches created for this run are removed after sealing;
pre-existing coordinator-provided dependency links are retained. The verifier must run
`npm run build:main` before tests that spawn the compiled worker.

### Remaining ownership

| Item | Status |
| --- | --- |
| Recovery implementation and earlier review fixes | Implemented in this worktree; worker checks pass. |
| Register, generated outputs and current test guidance | Updated; foreign active documents preserved. |
| Full suite and fresh independent completion gate | Reserved for the queue verifier under the worker instructions. |
| James-controlled restoration, undo/reapply and restart against real history | Deferred to the existing linked live-test document; requires explicit James action in the rebuilt installed app. |
| Phase A prevention and live acceptance | Remain Phase A-owned; this worker makes no new verification claim for them. |

## LT-707

- Reproduced read-only on 20 October 2026: 913 post-cutoff Claude rows in the A0 backup,
  338 altered, $4,477.68108546 original versus $3,801.443054555 current.
- Prevention: implemented in the Phase A working tree; regression verification and
  fresh review remain owned by [Phase A](2026-10-20-oct2-phaseA-safety-and-truth_plan.md).
- Existing-history restoration: **implemented in the working tree on 23 October 2026 as a
  separately scoped, atomic and idempotent application maintenance flow with
  isolated-fixture tests. Not run against real history and not authorized to run except by
  James's explicit action in a rebuilt app.** No ad-hoc data writes. As-built below.
- Fresh completion gate on the recovery flow: owed to the independent verifier.
- James-controlled rebuilt-app execution: pending — exact procedure in the
  [live-test document](2026-07-19-livetest-failure-remediation_plan_livetest_completed.md).
- Live acceptance: pending, recorded in Phase A's live-check document.

### As-built (23 October 2026)

Queue worktree `queue/2026-07-19-livetest-failure-re-ffb4df` (base `1ee52cbd8`); changes are
left uncommitted there for the coordinator.

- `src/main/core/system/cost-entries-a0-restore.ts` — the maintenance flow.
  `restoreCostEntriesA0Backup` restores only affected Claude rows (alias models or
  attribution-tagged Claude, at/after the install's Claude per-turn boundary) from
  `cost_entries_a0_backup`, writing back only the fields the old repair rewrote. Correctly
  differenced cumulative-era rows, Copilot/Cursor ("reseller") corrections and rows booked
  after the repair are never touched; non-alias rows are classified with provider evidence
  frozen at the `a0-cost-deltas` repair time and ambiguous classifications fail closed (see
  the round-2 fixes below). Each row about to be written is snapshotted into
  `cost_entries_a0_restore_backup` first, so `rollbackCostEntriesA0Restore` can undo the run;
  snapshot, writes and the `a0-cost-restore` marker commit in one transaction.
  `inspectCostEntriesA0Restore` reports read-only before/after totals over the whole checked
  scope plus the count of rows that fail closed (`unverifiedRows`). The boundary resolves
  from the install's first Claude purpose receipt: the audited install's documented start
  (17 Oct 2026 08:31:19 BST, epoch 1792222279000) is recognised exactly by its recorded
  first receipt, other installs get the 1,000 ms booking/receipt margin — the same rule
  Phase A's prevention resolves (see the integration note below). Missing attribution
  evidence fails closed (`missing-cutoff`). The flow is deliberately never invoked at startup.
- `src/main/core/system/cost-entries-a0-restore.spec.ts` — isolated in-memory fixtures that
  reproduce the LT-707 damage with the pre-fix repair, then assert: narrow restoration of only
  the affected rows (backup originals intact, reseller corrections and newer bookings
  preserved, totals verified before and after), idempotence (second run writes nothing),
  rollback and re-restore, atomic failure (snapshot, writes and marker roll back together,
  then a clean retry), inclusive cutoff boundary behaviour, boundary resolution (audited
  fingerprint and generic margin), attribution-evidence parsing and the missing-evidence
  refusal.
- IPC: `cost:history-restore-status`, `cost:history-restore-apply`,
  `cost:history-restore-rollback` — contracts channel entries, trusted-sender-gated handlers
  in `src/main/ipc/handlers/cost-history-restore-handlers.ts` (registered from
  `ipc-main-handler.ts`), preload domain `src/preload/domains/cost-history-restore.preload.ts`;
  `src/preload/generated/channels.ts` regenerated with `npm run generate:ipc`. Apply and undo
  reload the live `CostTracker` cache after their database write (see the round-1 fixes
  below) so cost surfaces serve the restored values without a restart.
- Renderer: `CostHistoryRestoreComponent` on the Costs page (read-only status preview,
  confirm step before applying, outcome messages, "Undo last restoration") driven through
  `CostIpcService`; component spec included, and `cost-page.component.spec.ts`'s IPC mock
  gained the three maintenance methods.
- Register: LT-707 index row and detail section added; prevention recorded there as Phase
  A-owned, recovery as this work.

### Verification round 1 fixes (23 October 2026)

The independent verifier rejected round 1 with three findings. All three are fixed in the
same worktree; each fix is test-covered in-loop.

1. **CostTracker cache staleness (high)** — apply and undo mutated only the raw database,
   while `getSummary`/`getEntries`/`getBudgetStatus` serve an in-memory window, so cost
   summaries, history and budgets stayed wrong until restart (and re-attaching via
   `setDatabase` would have flushed the stale cache over the repair). Fix:
   `CostTracker.reloadFromDatabase()` — a read-only rehydrate that replaces the cached
   window from the database and never writes (contrast `setDatabase`, which flushes first) —
   called synchronously after `restoreStoredCostEntriesA0Backup` and
   `rollbackCostEntriesA0Restore` in `cost-history-restore-handlers.ts`. Coverage:
   `cost-history-restore-handlers.spec.ts` drives apply and undo through the real handlers
   against an isolated damaged-history fixture and asserts the tracker total equals the
   database total after each action (and that the database keeps the repaired/rolled-back
   values — the guard against a flushing reload); `cost-tracker.spec.ts` locks the read-only
   property directly.
2. **Spec typecheck red (high)** — `npm run typecheck:spec` failed with three TS2493 errors
   (no-arg `vi.fn` mocks indexed at `mock.calls[n][0]`): `low-disk-space-watcher.spec.ts`
   (x2) and `scratch-sweep-scheduler.spec.ts`. Inherited from the base, not introduced here,
   but the gate must be green. Fix: type the `notify` mocks with their real
   `NotificationInput` parameter. Gate now exits 0.
3. **Environment-blocked suite gate (high)** — the full-suite run in the verifier's
   environment hit two environment blockers, not restoration regressions: (a)
   `dependency-compatibility.spec.ts` rejected the shared root install because the root
   checkout's `package.json` had drifted in `scripts` only while `package-lock.json` matched
   byte for byte; (b) `sea-build-repeatability.spec.ts` spawned the verifier's Homebrew
   Node 26.3.0, which lacks the Node SEA fuse (`scripts/sea-build-support.ts`) that the SEA
   build scripts require (`.nvmrc` pins v24.15.0). Fixes: (a) `manifestDrift` now compares
   `package-lock.json` byte for byte and `package.json` only on the fields npm resolves the
   dependency graph from (`MANIFEST_RESOLUTION_FIELDS`) — scripts and other metadata cannot
   change the installed graph, while dependency-field drift and unparseable JSON still fail
   closed (contract-cases added to the linked-worktree test); (b) the SEA suite skips when
   `canBuildSeaWithNode()` is false, mirroring the build scripts' own fail-fast capability
   gate — verified under the verifier's exact Homebrew Node (2 skipped) and under nvm
   v24.22.0 (2 ran and passed).

Targeted evidence (23 October 2026, this worktree, round 1): the 9 touched/related test
files pass (84 tests: restore flow, restore handlers, tracker, cost handlers, both storage
specs, dependency-compat, SEA repeatability + support); `npx tsc --noEmit` 0 errors;
`npm run typecheck:spec` exit 0; `npm run lint` clean; `npm run check:ts-max-loc` exit 0
(pre-existing tolerance notes only); `npm run build:main` and `npm run build:renderer`
succeed. The full suite was reserved for the verifier's completion gate in that round.

### Verification round 2 fixes (23 October 2026)

The independent verifier rejected round 2 with three findings. All three are fixed in the
same worktree; each fix is test-covered in-loop.

1. **Provider evidence not frozen at the repair time (high)** — `readA0AttributionEvidence`
   classified each (instance, model) key by the latest attribution record in the log, so
   receipts written *after* the `a0-cost-deltas` repair could reclassify rows the repair had
   already written (provider switching preserves instance ids). A post-repair Claude receipt
   over Copilot-corrected rows made recovery restore their backup originals, undoing the
   reseller correction. Fix: classification is now frozen at the repair's own completion time
   (`readA0RepairCompletedAt` reads the `a0-cost-deltas` marker). Only records placed at or
   before that time count; later receipts are ignored and cannot change history. A key fails
   closed — absent from the frozen map, so its rows are never written — when its pre-repair
   tags conflict, when a tag cannot be placed in time (missing timestamp), or when the repair
   marker is missing entirely (alias models keep the repair's deterministic short-circuit and
   still restore). Fail-closed rows are disclosed: `inspectCostEntriesA0Restore` reports
   `unverifiedRows` and the Costs card renders "N rows cannot be identified as affected
   Claude rows with confidence, so they stay as they are." only when N > 0. Coverage in
   `cost-entries-a0-restore.spec.ts`: the verifier's smoke (pre-repair Copilot rows + later
   Claude receipt → reseller corrections preserved, nothing written), the reverse (pre-repair
   Claude + later Copilot receipt → rows still restored), conflicting pre-repair tags and
   unplaceable tags (both refused, counted), missing repair marker (alias rows restore,
   evidence keys fail closed), and a unit-level freeze matrix over the evidence reader.
2. **Deferred live-check expected whole-scope dollars from a changed-row summary (medium)** —
   the live-check's step 3 required "Restored 338 rows ($3801.44 → $4477.68)", reusing step
   2's sums over all 913 checked rows, but `restoreCostEntriesA0Backup` accumulates
   `beforeUsd`/`afterUsd` only over the rows a run changes and the component renders those
   directly. Fix: the summary semantics are kept (changed-row totals, now documented on
   `CostRestoreSummary`/`CostRestoreRollbackSummary`) and the live-check is aligned: step 3
   states the contract, requires a read-only query summing only the differing rows before the
   click, and pins the invariants (338 rows; $B − $A equals the step-1 reduction
   $676.238030905). Integration coverage now pins the same contract: the component spec's
   apply mock returns changed-row totals deliberately different from the preview's
   whole-scope pair (a message borrowing the wrong pair fails the test), the handlers spec
   asserts apply/undo dollars equal the single changed row's totals (0.15 → 0.45) and not
   the scope's (1.7 → 2), and the restore spec's existing pairs now carry the contract
   comment.
3. **Full-suite gate red on an inherited flaky fixture (high)** — `npm run test:quiet`
   exited 1 in the verifier's run: `default-loop-native-finality.spec.ts` 'partial-zero'
   failed `expect(finalWritten).toBe(true)` while a focused rerun of the same 8 tests passed
   (timing sensitivity, not a restoration regression; the spec is inherited unchanged from
   the base). Root cause: the fixture child wrote its final result and its FINAL_WRITTEN
   marker through async write callbacks while the parent SIGKILLs at its 150 ms timeout, so
   a child process starved under parallel test load could be killed before its writes
   completed. Fix (fixture only, no production code): the child's final result and marker are
   synchronous writes in one turn — SIGKILL can only land before or after both — and the
   timeout kill window is 1,000 ms (adapter config and the iteration payload together). The
   child's 25 ms inter-write delay, the pause structure, `activeTimeoutMs: 25`, the SIGKILL
   assertion and the partial-capture semantics under test are unchanged. Evidence: focused
   8/8 twice (11.1 s / 10.9 s), and a full `npm run test:quiet` run green (see below).

Targeted evidence (23 October 2026, this worktree, round 2): the 6 touched test files pass
(103 tests: restore flow incl. the new freeze regressions, restore handlers, cost tracker,
cost-history restore component, cost page, native finality — 8/8 in two focused runs);
`npx tsc --noEmit` 0 errors; `npm run typecheck:spec` exit 0; `npm run lint` clean;
`npm run check:ts-max-loc` exit 0 (pre-existing tolerance notes only);
`npm run check:ui-hints` clean; `npm run build:main` and `npm run build:renderer` succeed;
`npm run generate:architecture` refreshes the inventory (its only drift was a line count
from the main merge). The full suite — owed as finding 3's own evidence, not reserved for
the verifier this round — passes: `npm run test:quiet` 2,743 files / 34,931 tests green in
405.9 s, exit 0 (run log `_scratch/test-run.pid-42625.log` in the worktree).

### Post-merge landing gate (23 October 2026)

The landing `git commit` (repository pre-commit hook) refused after the base merge with 22
failures across four real-worker fixture specs (`cli-worker-failed-usage.spec.ts`,
`cli-worker-resident-cost.spec.ts`, `cli-worker-cancelled-usage.spec.ts`,
`claude-direct-failed-usage.spec.ts`) — every one
`Cannot find module '.../dist/main/cli/spawn-worker/cli-spawn-worker-main.js'` or
a consequence of the worker never starting. Cause: the squash's staged set pulls those specs
into `test:staged`, and they intentionally spawn the compiled `build:main` worker artifact
(their documented precondition is "Run after build:main"; the oct-phase0 plan records the
identical 22-failure signature as environmental in a never-built worktree). This worktree
had no `dist/` output at hook time. Fix (environment only, no code change): `npm run
build:main` in the worktree, producing `dist/main/cli/spawn-worker/cli-spawn-worker-main.js`.
Re-run evidence: the five dist-dependent spec files pass (5 files / 63 tests), and the
hook's `test:staged` step re-run over the landing squash's exact staged-source selection
(21 files, computed with `test-staged.js`'s own filter) is green — 586 test files / 9,814
tests; the full pre-commit hook body (`node scripts/run-git-hook.js pre-commit`) is green
(lint:fast, generate:aliases, generate:ipc, generate:architecture, check:ts-max-loc).
`npx tsc --noEmit` 0 errors; `npm run typecheck:spec` exit 0; `npm run lint` clean.
`npm run generate:architecture` refreshes the tracked inventory (its only drift was the
register's line count after the base merge); generators are otherwise idempotent. Standing
precondition for this gate in any worktree: run `npm run build:main` before the suite (the
AGENTS.md canonical checklist already orders it before `test:quiet`).

### Verification round 4 fixes (23 October 2026)

The independent verifier rejected round 4 with three findings (its round-4 list, formerly at
the top of this file). All three are fixed in the same worktree; each fix is test-covered
in-loop and no production-code change was needed for finding 1.

1. **Fixture cleanup flaked the full-suite gate (high)** — `provider-runtime-diagnostics.spec.ts`
   intermittently failed at its `fixtures.cleanup()` (the timeout test's `finally`) with
   `AggregateError: Fixture process cleanup failed` thrown from `ProcessFixtureRegistry.cleanup`.
   Root cause, reproduced deterministically before fixing: the timeout fixture writes its PID
   receipt with a non-atomic `writeFileSync`, so the probe's 75 ms SIGTERM can kill the fixture
   between `open` (which truncates) and `write`, leaving an empty receipt. `Number('')` is `0`,
   so `isFixtureProcessAlive(0)` threw `Invalid fixture PID: 0` (garbage parses give the same
   throw with `NaN`), and cleanup's catch — which only filters ENOENT/ESRCH — collected it into
   the AggregateError. Under full-suite load the fixture's node startup lands in that window
   more often, matching the intermittent-only signature; focused runs were always green.
   Fix (fixture only, no production code): `parsePidReceipt` in
   `src/tests/fixtures/process-fixture.ts` accepts only content that unambiguously names one
   process (trimmed digits, safe integer > 1, not the runner's own pid), and both `waitForExit`
   and `cleanup` skip anything else as unidentifiable — a corrupt receipt cannot name a process
   to wait on or kill, and failing the test would kill nothing (captured roots are already
   stopped before receipts are read). The named fixture now writes its receipt atomically
   (write a temp file, rename), so a probe SIGTERM leaves no receipt or a complete one.
   Coverage in `process-fixture.spec.ts`: five corrupt-receipt shapes (empty, whitespace-only,
   non-numeric, truncated, out-of-range) that fail on the pre-fix code with exactly the
   reproduced `Invalid fixture PID: 0`/`NaN` now resolve for both `waitForExit` and `cleanup`,
   and a valid receipt naming a live non-root process is still SIGKILLed. The other thirteen
   registry-consuming specs were re-run against the change.
2. **Status colours below the 4.5:1 minimum on the Costs page (medium)** — `#b25000`/`#1c7c3c`
   at 12px on the dark Costs page background `#07100e` measured 3.71:1 / 3.67:1. Fix: the card
   paints from the theme's accessible status foreground tokens (`--pill-warn-fg`,
   `--pill-ok-fg`, and `--pill-error-fg` for the outcome message's new `error` class) instead
   of hard-coded hexes. Both themes verified (WCAG relative-luminance ratio, text on the
   Costs page's `--bg-primary`) and locked in the component spec: dark (the pill tokens alias
   the base status colours) warn `#d9a13d` 8.37:1, ok `#4aa06f` 6.01:1, error `#d05f4e`
   4.98:1; light (the LT-630 pill foregrounds) warn `#92400e` 6.79:1, ok `#14532d` 8.73:1,
   error `#b91c1c` 6.20:1; the high-contrast theme as extra: 5.46–12.58:1. The spec asserts
   for each pair that its exact `_theme.scss` declaration still exists (so a theme edit fails
   there first) and the ratio stays ≥ 4.5:1, plus a source assertion that the component uses
   the tokens and no longer contains the old hexes.
3. **Result messages not announced (medium)** — the outcome messages were plain `<p>` text
   behind `@if (message(); as text)` driven only by signals, so there was no live region and
   the element arrived with its content. Fix: one persistent message region on the card (the
   `save-state-banner` idiom) that is always in the DOM and takes `role="status"` +
   `aria-live="polite"` for success/no-op outcomes and `role="alert"` +
   `aria-live="assertive"` for failures (rolled-back restore, missing-boundary refusal,
   rolled-back undo, IPC/status-read errors); text updates in the standing region announce.
   Coverage in `cost-history-restore.component.spec.ts`: the region exists, empty and polite,
   before any outcome; successful restore and undo announce as polite status; rolled-back
   restore, the missing-boundary refusal, undo failure and failed status reads announce as
   assertive alerts.

Targeted evidence (23 October 2026, this worktree, round 4): 512 tests across 20 spec files
pass — the fixture registry spec (10, including the five reproduced corrupt-receipt cases),
`provider-runtime-diagnostics.spec.ts` (77/77 standalone and in three runs under four-way
CPU load), the cost restore component (24), the Costs page (33) and cost tracker (31), the
LT-707 restore flow and its handlers (21 in 2 files), and every other registry-consuming
spec (`serve-review`, `plan-queue-process`, `codex-exec-input-receipt`,
`worker-node-executor.posix-cleanup`, `worker-rpc-dispatcher.node-ops`,
`worker-node-exec-policy`, `base-cli-stdin-write`, `codex-exec-native-outcome`, three codex
`.native` adapter specs, `loop-coordinator-cancel-preflight-verify`,
`loop-completion-detector` — 337 tests). `npx tsc --noEmit` 0 errors; `npm run typecheck:spec`
exit 0; `npm run lint` clean; `npm run check:ts-max-loc` exit 0 (pre-existing tolerance notes
only); `npm run check:ui-hints` clean; `npm run build:main` and `npm run build:renderer`
succeed; `npm run generate:ipc` and `npm run generate:architecture` are idempotent. `build:main`'s
documented prebuild refreshed the committed Codex protocol snapshot
(`app-server-protocol.gen.ts`) to the installed codex-cli 0.164.0 — committed generator
output kept current, unrelated to this work. The full suite stays the verifier's completion
gate (reserved per the queue rules); finding 1's evidence is the focused and load runs above.

### Verification round 5 fix (24 October 2026)

The independent verifier's next finding (coordinator handoff 24 Oct, medium; list formerly at
the top of this file) is fixed in the same worktree; the fix is test-covered in-loop.

1. **Maintenance reload erased memory-only cost entries (medium)** — `CostTracker.reloadFromDatabase()`
   replaced the whole cached window with the persisted rows after restore/undo, discarding
   newer cost entries that were still only in memory: `persistEntry` deliberately retains an
   entry in the window when its write-through INSERT fails (disk error, constraint — the
   entry is real recorded spend), so the reload silently erased those costs from summaries,
   history and budgets. Fix: `CostTracker` now tracks ids whose write-through has not
   succeeded (`unpersistedIds` — failed INSERTs and records made before persistence
   attached). `loadFromDb` merges those memory-only entries into the refreshed window in
   chronological order (window-capped like any other entry) and keeps the flag set
   consistent with the window and with what actually reached the database; a later
   successful write-through (e.g. `setDatabase`'s attach flush) clears the flag, and
   `recordUsage` window pruning, `clearEntries` and `cleanup` keep the set aligned. The
   reload stays strictly read-only — it never persists the retained entries.
   Coverage: `cost-tracker.spec.ts` drives a failing INSERT (SQLite trigger) before a
   maintenance-style row rewrite and asserts the memory-only entry survives
   `reloadFromDatabase` beside the refreshed row (entries, summary, budget status, table row
   count proving nothing was flushed), plus a multi-reload case that also locks
   chronological order; `cost-history-restore-handlers.spec.ts` covers the IPC smoke
   directly — a failed usage persist followed by apply and undo keeps the memory-only entry
   across both maintenance reloads while the repaired (2.0) and rolled-back (1.7) database
   totals are served, and the entry is never written into the table. All three regressions
   fail on the pre-fix code with the reproduced loss (entry missing from `getEntries`,
   `undefined` cost) and pass after the fix.

Targeted evidence (24 October 2026, this worktree, round 5): the two changed spec files pass
(37 tests), and the related suites pass (232 tests across the LT-707 restore flow, cost
handlers, the instance cost integration and instance-communication trio, and the cost
restore component). `npx tsc --noEmit` 0 errors; `npm run typecheck:spec` exit 0;
`npm run lint` clean; `npm run check:ts-max-loc` exit 0 (pre-existing tolerance notes only);
`npm run build:main` succeeds. `npm run generate:ipc` and `npm run generate:architecture`
are current (channels unchanged; the architecture inventory picked up the line-count drift).
Register: the LT-707 detail now records the reload contract's memory-only preservation and
its regression coverage, and its two stale links are repointed at this follow-up document
(the queued old path is deliberately not recreated). The full suite stays the verifier's
completion gate (reserved per the queue rules).

### Landing cleanup (24 October 2026)

**Correction (24 Oct, later):** the deletion described below was rejected by the independent
verifier and is reverted — both documents are restored in the worktree with their LT-708
reconciliation. See "Verification round 6 fix" below; the historical account is kept intact.
**Later still (24 Oct):** the landing guard then refused the restored reconciliation (any change to
those paths is a staged active document), so both documents are now held at `main`'s exact text — see
the cleared landing blocker at the top of this file.

The coordinator's land attempt was blocked: the queue worktree carried two foreign active
planning documents (`docs/plans/2026-10-14-local-model-plan-execute-ab_plan.md` and its
`_plan_livetest.md`, owned by the local-model plan/execute item — active `_plan.md`/`_livetest.md`
documents are never committed; they live untracked in the root checkout). Both are deleted from
the worktree. Before deleting, the one piece still needed — the LT-708 repointing the register's
LT-708 numbering note claims ("the local-model plan and its live-test doc are repointed at
LT-708") — was moved into the root-checkout copies at the same paths (the coordinator's 24 Oct
findings handoff in that plan copy is preserved alongside it), so the claim holds in those
documents' canonical copies. `docs/generated/architecture-inventory.json` was regenerated after
the deletions (the generator deliberately keys off the git index per its determinism contract)
and is current and idempotent. No product code changed in this cleanup. Pending items are
unchanged: the independent verifier's fresh completion gate on the recovery flow, James's
rebuilt-app run, and live acceptance.

### Verification round 6 fix (24 October 2026)

**Superseded in part (24 Oct, later):** the tracked-copy reconciliation restored below is now held at
`main`'s exact text — the landing guard refuses any change to those paths (see the cleared landing
blocker at the top of this file). Round 6's non-erasure requirement stands: both documents remain
tracked with their full content. The historical account is kept intact.

The independent verifier (queue verification round 2 of 3, 24 Oct) rejected the Landing
cleanup's deletion of the local-model plan/execute campaign's two active documents — one
high finding. The required merge-base-to-working-tree diff deleted the entire
`docs/plans/2026-10-14-local-model-plan-execute-ab_plan.md` (937 lines at the queue base)
and `docs/plans/2026-10-14-local-model-plan-execute-ab_plan_livetest.md` (509 lines) with no
replacement; the register still links to both and claims they are repointed at LT-708, so
landing would have erased another campaign's active requirements, resume instructions
(plan body and Resume checklist) and pending evidence (the live-test doc's deferred checks).
The documents were already tracked at the queue base, so the non-erasing state is to keep
them tracked with their LT-708 reconciliation, not to delete them.

Fix in the same worktree: both documents are restored (index and working tree) at their
pre-cleanup content — the plan's LT-707→LT-708 repointing with the register numbering note
("the pre-merge `main` register line numbered it LT-707 on 24 Oct, renumbered at the
2026-10-24 merge…") and the live-test doc's repointing. The merge-base-to-working-tree diff
for both paths is now exactly the LT-708 reconciliation (plan +6/−3, livetest +3/−3) and no
deletions; the register's numbering-note claim and its index-row/detail links hold in the
tracked copies again. The root-checkout copies at the same paths keep the coordinator's
24 Oct findings handoff. `docs/generated/architecture-inventory.json` was regenerated (the
plan re-enters `largeFiles`; the generator keys off the git index per its determinism
contract) and is current and idempotent. No product code changed.

Targeted evidence (24 October 2026, this worktree, round 6): the five related spec files
pass (112 tests — cost tracker, cost-history restore handlers, LT-707 restore flow, cost
history restore component, Costs page); `npx tsc --noEmit` 0 errors; `npm run typecheck:spec`
exit 0; `npm run lint` clean; `npm run check:ts-max-loc` exit 0 (pre-existing tolerance
notes only); `npm run build:main` succeeds; `npm run generate:ipc` and
`npm run generate:architecture` are current and idempotent. The full suite stays the
verifier's completion gate (reserved per the queue rules).

### Integration notes

- Phase A's branch already carries an LT-707 register entry and regenerates
  `src/preload/generated/channels.ts`. On merge: reconcile the register (same defect) and run
  `npm run generate:ipc` once both channel additions are present.
- The recovery flow and Phase A's prevention each resolve the Claude per-turn boundary with
  the same rule in their own module. If the rule ever changes, change both (or extract one
  shared helper).

### Not done here

No execution against James's history, no ad-hoc data writes, no install or restart of
Harness, no automatic restoration at startup, and no claim that restoration or live
acceptance is complete.

> Plan Queue parked work: `queue/2026-07-19-livetest-failure-re-ffb4df` — 4 commit(s), reason: land-blocked.

## LT-709

**Implementation status: implemented and worker-verified 27 October 2026; independent verification pending. Originally registered 26 October 2026.**

- Origin: the custom-provider proof in
  [Plugins cleanup Phase 1](2026-10-26-plugins-cleanup-and-global-connectors_plan_completed.md#phase-1-plugins-page-cleanup).
  That phase permits a failed proof to be registered while Plugins and Help omit the claim.
- Reproduced with the real compiled package manager, plugin manager, worker host, provider registry
  and provider manager in a disposable profile: install succeeds, activation fails on the compiled
  SDK bridge `require('file://...')`, no provider appears, and the ordinary creation schema rejects
  the plugin provider identifier. The diagnostic exits 1 at the expected failed assertion; this
  is failure evidence, not a green runtime gate.
- Definition, directly traced executing paths, required behaviour and acceptance are in
  [LT-709](livetest-remediation-register.md#lt-709). Evidence:
  [runtime report](../../_scratch/plugins-connectors-provider-runtime-report.md),
  [synthetic result](../../_scratch/plugins-connectors-provider-runtime-evidence.json), and
  [reproduction fixture](../../_scratch/plugins-connectors-provider-runtime-probe.cjs).
- Remediated on 27 October: compiled activation, scoped provider choices and an actual normalized
  assistant reply now pass through the new one-message session path on Plugins. This is the
  acceptance criterion's explicit alternative route; the ordinary built-in session picker still
  rejects plugin identifiers. There is no new claim of ordinary-session, tool or resume support.
  No real sign-ins or live-profile changes were made. LT-707 recovery remains separately verified.
- Numbering skips LT-708 because this plan already reserves it for the benchmark reconciliation
  recorded above, even though the root-checkout register still carries the older LT-707 row.

### LT-709 worker execution notes — 27 October 2026

Worker implementation finished in the existing `9dc40b` queue checkout; independent verification is pending. The originating
compiled proof was rerun against this checkout on 27 October and exits 0: installation,
active lifecycle, `Proof response: hello`, and cleanup pass. The ordinary-session schema
still rejects plugin identifiers, as permitted by the explicit alternative session route.
The original pre-fix failure is historical reproduction evidence only. No real profile,
credentials or provider account is used.

Implementation choice: use the acceptance criterion's explicit alternative to the
built-in-only ordinary session route. The Plugins page offers a one-message
provider session: choose an activated installed provider, send a message, display
the actual worker response, and terminate that session. Each send starts fresh;
no claim of ordinary session-picker support, history, tools or resumption is made.
The charge consequence is shown beside Send. This keeps the repair within the
existing runtime-provider architecture instead of relabelling a plugin as a built-in CLI.

- [x] Preserve native ESM imports in compiled worker and manager; resolve the shipped SDK.
- [x] Require registered provider adapters for provider-slot readiness.
- [x] Add validated, trusted-sender IPC and the explicit one-message session surface.
- [x] Prove compiled install/activation, response, teardown/uninstall and invalid-package failure.
- [x] Run focused regressions, fast static checks, generators and both builds.
- [x] Review changes, seal evidence, remove this run's temporary runtime and hand off.

The initial source baseline had one timeout in the runtime-package install test
(remaining tests passed); this is retained in `_scratch/lt709-worker/baseline.log`
and a subsequent unchanged run passed at the default timeout. No tests or timeout
expectations were weakened. The transient timeout is not counted as a passing baseline.
Full-suite execution and the independent gate remain reserved for the coordinator's verifier.

### LT-709 as-built and review evidence — 27 October 2026

- Worker and legacy manager imports use Node's native loader through `vm.compileFunction`
  with `USE_MAIN_CONTEXT_DEFAULT_LOADER`, so CommonJS compilation cannot turn file URLs
  into `require(fileURL)`. The compiled host resolves `dist/packages/sdk/src`, while the
  source host resolves `packages/sdk/src`; shipped helper resolution stays colocated.
- Provider slots require a registered adapter/factory, and the manager treats those
  registrations as the provider runtime when deriving readiness. Ready scoped provider IDs
  drive the new choices; a provider registered for another folder cannot be selected here.
- `runtime-provider:list` and `runtime-provider:send` use shared schemas, trusted-sender
  validation and typed preload/service methods. The Plugins child component activates choices
  only on explicit Find providers, discloses fresh unsaved text-only sessions and possible
  charges, renders the actual answer, and puts diagnostic details behind Details.
- Send subscribes before initialization, waits for normalized completion, bounds response size
  and time, refuses tool/permission-dependent work, rejects malformed output, and always
  terminates/unsubscribes. A counted provider-session lease prevents passive ten-second cache
  refresh from terminating an answering worker; explicit uninstall/cache clear still stops it.
- Compiled regressions exercise both CommonJS and ESM packages through real package/manager/
  worker/registry code and the new preload/IPC route. A delayed answer survives a simulated
  expired-cache refresh. They prove adapter termination, unregister on ordinary uninstall,
  invalid-package failure and source-free SDK/helper loading. An additional macOS headless
  Electron regression runs those shipped modules from an actual application archive.
- Red/green evidence includes the original compiled failure, false provider readiness,
  malformed output incorrectly reported as success, and refresh interrupting an in-flight
  answer. Final gates: typecheck, spec typecheck, lint, size/hint checks, main and renderer
  builds, generators, IPC/export/contract checks. The renderer's existing bundle-budget warning
  and Node's experimental native-loader warning are retained in logs.
- Implementer review checked the executing UI → service → preload → trusted validated IPC →
  scoped registration → worker session → normalized completion → teardown route, malformed
  events, cache lifetime and existing recovery regressions. Screen-guide section 6: All clear.
  The optional Angular skill suggests Jasmine; repository Vitest conventions take precedence.
- An exploratory headless archive probe initially failed during scratch archive deletion
  because Electron exposes archives as directories. That process was stopped and its PID's
  disappearance confirmed, and its exact disposable profile/archive were removed. The retained
  regression uses Electron's original filesystem for archive deletion and passes with cleanup.

Still reserved: the full suite and fresh independent gate. No manual screen inspection, real
provider account request, full signed installer build or real-history restoration was performed;
the worker used synthetic compiled/headless runtime evidence. Required real-history actions
remain in the existing linked live-test document and must be performed by James after integration.
This file stays active under its existing name for the coordinator.


### LT-707 register reconciliation and live-test dependency — 27 October 2026

The separate live-test worker rechecked real history read-only at 2026-10-27T02:10:52.114342+00:00:
913 protected rows, 338 cost differences, $4,477.681085460001 original versus
$3,801.4430545550003 current. No restore, undo, install or installed-app restart ran.
All seven check dispositions are in the root-owned
[recovery live-test document](2026-07-19-livetest-failure-remediation_plan_livetest_completed.md).

Implementation status remains: the restoration flow exists on recovery branch `9dc40b`
at `2c2ccfa1e`, but is absent from the live-test checkout and main. Independent recovery
verification/integration and checks 2–7 remain open. The recorded readiness choice permits
read-only preparation only; live history writes and safe installed-app restart still need
their own authority. The live-test worker cannot merge/promote the recovery branch under
AIO ownership rules and has not copied its implementation.

The live-test worktree's standing register now carries the cost-history LT-707 record and
preserves the separate benchmark record as LT-708, following this plan's existing mapping.
The register change awaits coordinator integration; root/main are not claimed reconciled.
The existing LT-709 record on the newer root register must also survive integration.
Root-owned live-test links now resolve to actual scoped-checkout evidence. Before this
worktree is removed, landing must preserve that evidence and rewrite temporary absolute
links to repository-relative destinations. No completed document was edited.

> Plan Queue parked work: `queue/2026-07-19-livetest-failure-re-9dc40b` — 4 commit(s), reason: verifier-unreliable.

## LT-780 / LT-781 — 2026-10-27 new live findings

Both defects are **reproduced, not implemented**. The human/external residual live-test worker
added their index rows and full observed/root-cause/required-behaviour/acceptance sections to
[the standing register](livetest-remediation-register.md#lt-780). This active follow-up is
updated instead of adding content to the historical `_completed` July plan. It remains under
its current active name; this worker leaves review corrections unstaged and makes no commit.
The previous queue coordinator checkpoint already tracked this active file; that does not make
it complete or authorize the worker to commit it.

- **LT-780:** all four documented `copilot-account` CLI reads double-wrap the authenticated
  transport payload. Live installed CLI calls fail; a correct-shape call through the same
  authenticated repository client succeeds and reports two authenticated identities. Existing
  focused CLI tests pass because they mock the boundary and pin the malformed wrapper.
  Remove the extra internal wrapper and add real client/dispatch coverage when implementing.
- **LT-781:** the installed settings-list CLI exits 0 after 65,536 piped bytes, leaving invalid
  JSON; regular-file stdout and a natural-exit invocation both return matching complete
  115,377-byte JSON results. The dispatcher forces process exit before stdout drains.
  Implement safe output completion and a spawned, large-result pipe regression.

Origin and per-check evidence: root-owned
[human/external residual live test](2026-09-27-livetest-human-external-residuals_livetest.md#evidence-run--2026-10-27-plan-queue-worker).
Receipts and source seal are retained in
[the durable evidence directory](2026-10-27-human-external-residuals_evidence/REPORT.md).
No production source or tests were changed by this campaign, and neither defect is claimed fixed.
The newer root register/follow-up already contain LT-708/LT-709 reconciliation absent from this
older checkout; integration must preserve those records and this append without replacing either
whole file. The tracked follow-up's old claim that it is untracked is historical, not its actual
Git state in this checkout.

### As-built review corrections — 27 October 2026

- Final identifiers are LT-780/LT-781 after scanning every registered checkout, including
  concurrently added LT-712/LT-713/LT-714 in the compaction campaign. No unrelated finding is
  renumbered. Both defects reproduce again and remain unimplemented.
- Original and fresh receipts now live in the durable evidence directory linked above. All
  original sealed bytes are preserved; `.log` files use `.log.txt` archive names for Git visibility.
- The direct isolated Electron launch succeeds with the documented no-sandbox/heap flags;
  disabling dev-server prebundling restores ordinary Angular rendering. The live Copilot command
  completes after 610.036 seconds with exit zero; the overall ACP turn ends normally. Local AI
  adjudication/enrolment remain limited by the isolated profile's lack of a reachable real model,
  not by app startup or authority to change an isolated setting. Secondary-Claude headless JSON
  also passes. Unrun production/human checks remain in the root owner.
- Main build, both typechecks, lint and uncached focused CLI/document and ACP tests pass. No
  production source/tests were changed, and neither CLI defect is claimed fixed.
- The root-owner harvest receipt proves that coordinator document preparation reads the new
  root evidence. No owner was copied into the branch; the worker does not run landing/closure.
  Runtime removal and final hashes are recorded in the evidence cleanup receipt and seal.

## LT-710

- **2026-10-27: open, no fix implemented.** During the saved-login queue worker's fresh isolated
  dev-app launch, `Work controls` database initialization threw `Failed to apply migration
  "001_add_optimized_indices": UNIQUE constraint failed: _migrations.name`. The same profile's
  read-only migration history contains that row committed before the error. Source traces both
  main and context-worker owners to the same database, with pending migration discovery outside
  the write transaction; concurrent stale discovery is the current hypothesis, not a captured
  deterministic interleaving.
- Scope and acceptance: [LT-710 register entry](livetest-remediation-register.md#lt-710).
  Per-run evidence: [saved-login live continuation](2026-10-05-saved-login-access_livetest.md#evidence-run--2026-10-27-plan-queue-safe-checks-and-isolated-startup).
- Saved-login focused tests and both builds passed before the launch. No database/startup code
  or tests were changed. Chromium sandbox/GPU failure independently blocked app readiness;
  do not promise that resolving the migration error resolves that restriction.
- The isolated app and its renderer server are stopped; the fixture database is removed after
  retaining non-secret migration metadata, report, seal and command receipts. No installed-app
  replacement, running-session restart, credential request or live sign-in was performed.
- Next agent work: deterministic two-owner migration regression; fix migration synchronization
  without weakening checksum/SQL failure handling; focused and canonical checks; fresh-profile
  runtime recheck. No new operator decision is required for isolated technical remediation.


## LT-710 — fresh-profile migration collision (27 October 2026)

Status: **open; reproduced during the automation-default live campaign; no code fix attempted.**
Main initialization failed applying migration 001 with a duplicate `_migrations.name`. The
context worker initialized the same fresh profile; restarting the initialized profile allowed
the automation checks to pass. Concurrent migration discovery before transaction entry is the
source-backed hypothesis; exact interleaving and a fix remain unverified.

Evidence, required behavior and acceptance: [LT-710 in the standing register](livetest-remediation-register.md#lt-710).
Per-check results: [automation default live checks](2026-10-07-automation-standard-opus_plan_livetest.md#evidence-run--2026-10-27-verifier-retry).
The original July remediation plan remains closed and unchanged, per the coordinator note above.

<a id="lt-722"></a>

## LT-722 — Plan Queue triage tool discovery (27 October 2026)

- [x] Add the Harness tool-discovery steps (as in the verifier prompt) to `buildTriagePrompt`,
  naming `plan_queue_report_triage`, with a prompt regression test.
Live acceptance remains unverified and is moved to
[follow-up live check 3](2026-07-19-livetest-failure-remediation-followup_plan_livetest_completed.md#3-claude-triage-discovery-lt-722):
three consecutive real Claude triage reports in a disposable repository. The 30 October
first attempt exited on a reported usage/spend limit before reporting, so it is not a pass.

Status: prompt repair implemented 30 October 2026; live acceptance pending. Found during the
[Plan Queue step-up live checks](2026-10-27-plan-queue-stuck-worker-step-up_plan_livetest.md#evidence-run--2026-10-27);
not part of that feature. Evidence, required behaviour and acceptance:
[LT-722 in the standing register](livetest-remediation-register.md#lt-722).



## LT-723 — migration discovery race, 27 October 2026

Status: implementation restored and worker-verified 30 October 2026; independent verification pending. This is the same migration-discovery defect as LT-710; the native race and actual context-worker/main fresh-profile checks pass. Historical discovery: found during the Codex exec progress live-test queue run. The context worker failed migration 001 with a duplicate migration-name constraint; two real database connections deterministically reproduced the same exception by interleaving one completed migration run between the other's pending-list read and transaction.

Scope: coordinate migration discovery/application across connections without weakening checksum or transaction guarantees. See [the register entry](livetest-remediation-register.md#lt-723--concurrent-migration-discovery-can-crash-the-fresh-profile-context-worker) for acceptance, and the [owning live-test evidence](2026-10-15-codex-exec-progress_livetest.md#evidence-run--2026-10-27) for the dated observation. The independent Electron sandbox denial and final GPU fatal exit remain environment observations, not an asserted consequence of this race. No production code, tests or expected results changed in the live-test campaign.

> Plan Queue parked work: `queue/2026-07-19-livetest-failure-re-ef5b00` — 4 commit(s), reason: land-blocked.

> Plan Queue parked work: `queue/2026-07-19-livetest-failure-re-bc1d55` — 3 commit(s), reason: cancelled.

## LT-1018 to LT-1023 — Phase D live-test defects, 11 November 2026

Status: implemented in the Plan Queue worktree `queue/2026-10-20-oct2-phased-tokens-d626d2` on 11 November 2026; independent verification pending. Defect detail and acceptance: [the standing register](livetest-remediation-register.md#lt-1018). Per-item implementation table and live evidence: [Phase D livetest](2026-10-20-oct2-phaseD-tokens_livetest.md#implementation-status-for-lt-1018-to-lt-1023).


## LT-1036 — tool cards show metadata JSON instead of command output, 11 November 2026

Status: observed and filed only; no fix. Found by the Codex exec progress live check ([evidence](2026-10-15-codex-exec-progress_livetest.md#evidence-run--2026-11-11)). The expanded "Tool calls" result card prints the message metadata as JSON and never the command's output, because `ToolGroupComponent.formatContent` prefers metadata over content. Detail and acceptance: [the register](livetest-remediation-register.md#lt-1036). The entry sits in the Codex exec progress worktree's copy of the register until that branch lands. Numbered 1036 because 1018 to 1035 were already claimed elsewhere.


## LT-1043 to LT-1051 — OpenCode 2 live-check defects, 11 November 2026

Status: filed in the register by the OpenCode 2 live-check queue item (worktree `queue/2026-10-16-opencode-2-support-728a47`). LT-1044 (Doctor omits OpenCode) is fixed there; LT-1043, LT-1045 and LT-1046 have fixes on the parked branch `queue/2026-10-16-opencode-2-support-1c80fb` that are not landed; LT-1047 to LT-1051 are open. Detail and acceptance: [the standing register](livetest-remediation-register.md). Per-check evidence: [OpenCode 2 live checks](2026-10-16-opencode-2-support_livetest.md), round 8 mapping.

## LT-1422, LT-1423, LT-1424, LT-1446 and LT-1473 — the queue's own live checks, 23 December 2026

Status: implemented in the Plan Queue worktree `queue/2026-12-06-dec-01-queue-keeps-796c38`; independent queue
verification pending. LT-1422 and LT-1423 were also run live. LT-1424 and LT-1446 still need one night on the installed
app (check 7). LT-1473 is covered by unit tests. Detail and acceptance: [the standing register](livetest-remediation-register.md)
(search by number). Evidence: [the queue keeps going live checks](2026-12-06-dec-01-queue-keeps-going_plan_livetest.md).

