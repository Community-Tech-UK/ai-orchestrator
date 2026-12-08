## Snapshot of 2026-10-20-oct2-phaseA-safety-and-truth_history.md

# Phase A implementation evidence

Plan: [safety and truth](2026-10-20-oct2-phaseA-safety-and-truth_plan.md)

## Execution constraints and decisions

- Code checkout: `.worktrees/queue/2026-10-20-oct2-phasea-safety-d0099e`; branch unchanged, no commits or staging. Root planning documents edited in place only.
- Queue worker instruction supersedes full-suite, packaged build, restart and completion rename steps. Targeted tests/static checks run here; independent verifier owns full suite, coordinator owns integration/completion rename. Packaged build must run from integrated root checkout.
- No standalone spec is linked: backlog and answered decisions are the requirements source.
- Subsystems assigned separate ownership under subagent-driven-development; root retains integration, evidence and static checks.
- Initial Step 8 rationale (superseded by the round-1 correction below): late retrieval was discarded for all following messages to keep stale-query blocks out of machine turns. The required immediately-following-human exception is now restored with bounded ownership.

## Progress

- Steps 5.1, 9 and 13: regression run failed 3/25 as expected (`_scratch/test-run.pid-95041.log`); implementation passes 25/25 (`_scratch/test-run.pid-98252.log`).
- Step 8: machine retrieval and late parking tests failed 4/19 (`_scratch/test-run.pid-36710.log`); implementation passes 19/19 (`_scratch/test-run.pid-18423.log`). Existing parking assertions deliberately replaced with drop assertions, explaining stale-query ownership.
- Read-only cost investigation found the real repair marker already present today. Details and remediation requirement will be recorded with Step 1's evidence. No data/settings writes or app restart performed.

## Step 14: active files accidentally added by 3be08c73a

69 paths remain tracked and active in this worktree (revalidated 24 October: `docs/plans/2026-10-10-oct-phase0-confirmed-fixes_plan.md` is now untracked and gone from disk, so it leaves the list). This is the reviewable list; no index changes made. Queue coordinator commits are not James explicitly asking for a commit: run git rm --cached on this revalidated list only when he asks, in that same commit. Files must stay on disk.

- `claude_oct-todo.md`
- `docs/plans/2026-09-18-plan-queue_livetest.md`
- `docs/plans/2026-09-19-browser-persistent-approvals_livetest.md`
- `docs/plans/2026-09-22-opencode-provider_livetest.md`
- `docs/plans/2026-09-22-worker-offline-resilience_livetest.md`
- `docs/plans/2026-09-23-browser-login-recipe-persistence_livetest.md`
- `docs/plans/2026-09-23-mimo-token-plan-allowance_livetest_superseded.md`
- `docs/plans/2026-09-23-outstanding-plans-sweep_livetest.md`
- `docs/plans/2026-09-24-codex-compaction-turn-visibility_livetest.md`
- `docs/plans/2026-09-25-mimo-session-resilience_livetest.md`
- `docs/plans/2026-09-25-mobile-app-improvement_plan_livetest.md`
- `docs/plans/2026-09-27-codex-compaction-reliability_livetest.md`
- `docs/plans/2026-09-27-livetest-agent-runtime-residuals_livetest.md`
- `docs/plans/2026-09-27-livetest-human-external-residuals_livetest.md`
- `docs/plans/2026-09-28-copilot-acp-stdout-eagain_livetest.md`
- `docs/plans/2026-09-28-crash-turn-auto-continue_livetest.md`
- `docs/plans/2026-09-28-hardened-mode-provider-support_livetest.md`
- `docs/plans/2026-09-30-codex-followup-local-package_livetest.md`
- `docs/plans/2026-09-30-session-title-quality_livetest.md`
- `docs/plans/2026-10-01-hidden-resource-governor-cap_livetest.md`
- `docs/plans/2026-10-02-provider-hardening_livetest.md`
- `docs/plans/2026-10-02-session-sidechats_livetest.md`
- `docs/plans/2026-10-03-aux-llm-lmstudio-dual-gpu_livetest.md`
- `docs/plans/2026-10-04-local-ai-cli-parity_livetest.md`
- `docs/plans/2026-10-04-localhost-browser-approval_livetest.md`
- `docs/plans/2026-10-04-plan-queue-autonomous-decisions_livetest.md`
- `docs/plans/2026-10-05-claude-auth-darkwake_livetest.md`
- `docs/plans/2026-10-05-livetest-campaign-defects_livetest.md`
- `docs/plans/2026-10-05-saved-login-access_livetest.md`
- `docs/plans/2026-10-07-automation-standard-opus_plan_livetest.md`
- `docs/plans/2026-10-07-windows-chrome-startup-routing_livetest.md`
- `docs/plans/2026-10-08-windows-pc-outage-visibility_plan_livetest.md`
- `docs/plans/2026-10-10-mimo-multi-account_livetest_superseded.md`
- `docs/plans/2026-10-10-oct-housekeeping_livetest.md`
- `docs/plans/2026-10-10-oct-phase0-confirmed-fixes_livetest.md`
- `docs/plans/2026-10-10-oct-phase1-token-levers_livetest.md`
- `docs/plans/2026-10-10-oct-phase1-token-levers_plan.md`
- `docs/plans/2026-10-10-oct-phase2-loops-converge_livetest.md`
- `docs/plans/2026-10-10-oct-phase3-calm-screen_plan.md`
- `docs/plans/2026-10-10-oct-phase4-tooltips_livetest.md`
- `docs/plans/2026-10-10-oct-phase4-tooltips_plan.md`
- `docs/plans/2026-10-10-oct-phase4b-tooltips-migration_plan.md`
- `docs/plans/2026-10-10-oct-phase4c-tooltips-finish_livetest.md`
- `docs/plans/2026-10-10-oct-phase4c-tooltips-finish_plan.md`
- `docs/plans/2026-10-10-oct-phase5-later_livetest.md`
- `docs/plans/2026-10-10-oct-phase5-later_plan.md`
- `docs/plans/2026-10-10-plan-queue-large-status_livetest.md`
- `docs/plans/2026-10-11-mimo-saved-usage-session_livetest_superseded.md`
- `docs/plans/2026-10-11-oct-followups_livetest.md`
- `docs/plans/2026-10-11-oct-followups_plan.md`
- `docs/plans/2026-10-11-session-restore-instruction-discovery_plan_livetest.md`
- `docs/plans/2026-10-12-oct-phase5-parked-followups_plan.md`
- `docs/plans/2026-10-13-autosave-banner-false-alarms_livetest.md`
- `docs/plans/2026-10-13-evidence-startup-delay_livetest.md`
- `docs/plans/2026-10-13-mimo-settings-sign-in_livetest_superseded.md`
- `docs/plans/2026-10-13-oct-parked-followups_plan.md`
- `docs/plans/2026-10-13-opencode-effort-variant-startup_livetest.md`
- `docs/plans/2026-10-13-opencode-launch-environment_livetest.md`
- `docs/plans/2026-10-13-opencode-startup-remediation_livetest.md`
- `docs/plans/2026-10-13-plan-queue-large-status-acceptance-followup_plan.md`
- `docs/plans/2026-10-13-plan-queue-provider-account-control_livetest.md`
- `docs/plans/2026-10-13-plan-queue-resumed-landing-safety_livetest.md`
- `docs/plans/2026-10-14-local-model-plan-execute-ab_plan.md`
- `docs/plans/2026-10-14-mimo-reasoning-cap-cutoff_livetest.md`
- `docs/plans/2026-10-14-mimo-usage-login-token-persistence_livetest_superseded.md`
- `docs/plans/2026-10-14-provider-swap-account-scope_livetest.md`
- `docs/plans/2026-10-14-worker-auto-update_livetest.md`
- `docs/plans/browser-gateway-credential-login_livetest.md`
- `docs/superpowers/plans/2026-09-19-agent-reachable-loop-resume_livetest.md`

## Verified queue changes (Steps 0, 3, 4)

- Original queue baseline: 36 files / 542 tests passed (`_scratch/test-run.pid-74376.log`). First added regression run: 3 new failures (checkpoint root escape, base-sync escape, settling with background work). Final entire queue set: **36 files / 558 tests passed**, 120.6 s (`_scratch/test-run.pid-81918.log`, JSON same PID). Existing coverage retained; 16 tests added (13 safety/nudge + 3 parent messenger). Final orphan/ceiling focused run: 20/20 (`pid-92591`).
- Coordinator 657 and item-flow 655 lines after cohesive extraction, leaving >40 lines each without raising ceilings.
- Shared checkout guard checks regular gitfile, canonical top-level, expected branch (except intentional detached landing) and canonical common directory. Git ceiling is per-call. Escape/failure probes leave temporary roots unchanged; unknown leftovers retained with visible detail.
- Existing `.worktrees/queue/2026-10-10-oct-phase4-tooltips-78d48c` has a regular gitfile pointing to missing registration; left untouched for housekeeping.
- `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` confirmed in installed changelog as introduced in 2.1.4; queue Claude roles also deny whole-tool `ScheduleWakeup`.
- Global `~/.config/git/hooks/plan-spec-guard.sh` updated under Decision 18 to reject active histories/open decisions pages; 4/4 active/completed temporary-repo probes pass. Backup `_scratch/plan-spec-guard-before-phaseA.sh` is evidence.

## Parent notices, retrieval, permission scope and labels (Steps 5, 8, 9, 12, 13)

- Queue children retain visible completion lines, result storage, hooks and cleanup without child-result/all-children turns. Ordinary children use only new summaries, bounded to <8,000 encoded characters with stored-overflow counts.
- Messenger defaults questions to queue page, posts notices through `emitSystemMessage`, and sends an explicit model-visible run-end summary. `plan-queue-parent` cost purpose and `internalSource` are captured at dispatch/completion and cleared for later user input.
- Once cache entries consumed on first recheck; batch/request-id paths retain one recheck; session rules reusable. Hour hint deliberately removed. RED 4/29 (`pid-42925`), GREEN 5 files/50 (`pid-56378`).
- Parent messages RED 2/3 (`pid-72873`), GREEN 3/3 (`pid-85474`). Summary/orchestration 29/29 (`pid-52303`). Billing/context 64/64 (`pid-88256`); retrieval/dispatch provenance 22/22 (`pid-5177`).
- Broad targeted runtime regression: **12 files / 251 tests passed**, 32 s (`_scratch/test-run.pid-13476.log`). Covers normal send/cancel, close-all, real communication, costs, retrieval, child completion, status merge, phone label, synthesis, orchestration and once permissions.

## Cost data correction and LT-707

Original audit explicitly uses BST. Authoritative cutoff **1792222279000** = 2026-10-17 08:31:19 BST = 07:31:19 UTC (root `_scratch/oct2-audit/_verify-3.md:21`, `aio2-tokens-db.md:105`). Initial investigation treated 08:31 as UTC; that timestamp and the initial $664.91 aggregate are superseded. Correct read-only evidence: 913 backed-up Claude alias rows since cutoff, 338 changed, original $4,477.681085460001 vs current $3,801.4430545550003, reduction $676.2380309050008. Maintenance markers show the old repair already ran today. No real database writes. LT-707 records the existing-history remediation still required.

## Codex, helper trial, tooltip (Steps 6, 7, 10)

- Cap reaches app-server start/resume and actual exec argv. Native chats, Codex tuning and >100,000-byte queue-document exemptions remain uncapped. Queue metadata flows through spawn policy/factory. Rejected keys removed selectively and logged; accepted settings remain. Diagnostics show accepted window then prefer provider observations.
- Ephemeral app-server rows carry native counts. Exec rows carry aggregate usage with request count/max input/compactions explicitly null and measurement-availability fields; no invented per-request zeroes. Stop drains late native notifications before summary emission.
- Actual read-only credit probe: 10 finished threads, 5 max input 269752–271226, 5 448558–451379. All `account/usage/read` results had `threadUsage:null`. No conclusion about plan-credit premium. Evidence `_scratch/codex-credit-check-results.json`; repeatable script `scripts/codex-thread-credit-check.ts` includes spawned-process late-exit regression.
- Helper-trial companion `scripts/codex-helper-checker-pass-rates.ts` joins applied policy exposures to latest item verdict. Snapshot `_scratch/codex-helper-checker-pass-rates.json`: off 16 PASS/8 FAIL/8 unknown, full 12 PASS/6 FAIL/12 unknown; both decided-item rates 66.7%, 351 unassigned, 0 mixed. This is not round-history or one-week evidence. No trial-setting migration made.
- Step 7 dependency remains explicit: original `scripts/codex-helper-trial-report.mjs` is absent from this branch. Git history contains its future Phase-1 implementation, requiring newer records/arm names; wholesale transplant would bring incompatible assumptions. The tested current companion is available now; integrate it into the original report after AIO lands Phase B. AIO owns that landing, and this worker is forbidden from merging sibling branches. This is an implementation dependency, not a deferred test passed by inference.
- Real unread-dot render test initially failed because directive was absent, then passes after import/imports fix. Component stays 1484/1485 lines.
- New question destination classified/defaulted/validated/surfaced in orchestration metadata. Generic Orchestration tab renders it; Advanced-sections registry intentionally unchanged because it owns only the Advanced category, avoiding a duplicate control. Settings uniqueness/surfacing14 tests pass.
- Focused Codex groups:31 new tests,163 adjacent spawn/factory/appserver/provider-turn tests;14 settings tests; latest reporting/probe5 tests pass (`_scratch/test-run.pid-33090.log`). Typecheck/spec typecheck and focused lint pass. Generated protocol scratch removed.

## About, cost display, helper termination (Steps 2 and 11 code)

- Additive validated read-only runtime-info IPC exposes captured build commit/dirty status and actual applied RLM/loop migration levels. Unknown metadata stays unknown. sync-dist writes and mirrors a build stamp including untracked-source dirtiness; no app launch performed.
- Decision15(a) one-shot showCost migration enables stored display once; later user opt-outs survive.
- Helper count and both close choices reach renderer facade/list, preload schema, desktop/thin-client handlers, manager/lifecycle and termination coordinator. Per-call policy overrides stored policy. Empty session/no draft skips dialog; draft still confirms. Detach updates supervisor registration, continuity and explicit nullable parent state so helpers remain visible roots when parent disappears. Schema/eventbus/store test covers normal null update through parent removal.
- Deliberately replaced old source assertion that request can never terminate: Step11 explicitly requires empty-session bypass; new behavioral assertions cover empty/draft/helpers. No skipped tests or weakened success conditions.
- Core TDD red5/45 then green45. Broad12files150 tests pass (`_scratch/test-run.pid-1526.log`); final state/termination6files61 pass (`_scratch/test-run.pid-30143.log`). Focused lint exposed old preload console/generic/array-style issues; canonical full lint passes without new suppressions or unrelated edits.
- LT707 entry added to tracked worktree register. Required old active remediation-plan filename was absent (completed predecessor immutable); new active root `/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-07-19-livetest-failure-remediation-followup_plan.md` links the open restoration work and remains untracked.

## Independent review and verification rounds

- Fresh Step1 scoped safety review: **VERDICT PASS**, independently11/11 tests (`_scratch/test-run.pid-29264.log`), no actionable findings; `_scratch/phasea-evidence/cost-safety-review.md` records source fingerprints. This is not an overall full-suite/restart/recovery verdict.
- Canonical checks all exited0 after implementation, with full output in `_scratch/phasea-evidence/before-note-fix-*.log` and matching receipts. Earlier transient test typing failures are preserved in `initial-*` logs/receipts; fixed without weakening tests. An after-freeze tsc/spec recheck also exited0.
- Root self-review then reproduced a quiet-note observer throw escaping the queue (`pid-56011`,1/4 failed). Added catch/log containment with no provider-turn fallback; coordinator/messenger/pause targeted rerun and canonical post-fix rerun are being recorded. This is a reliability correction to the new synchronous note port, not an assertion-only change.
- Independent combined review is reading the updated diff and reproducing focused behavior; full repository suite is deliberately not run by this worker per task instruction.

## Final worker verification and handoff

- `npx tsc --noEmit`: exit 0, 27.93 s; `_scratch/phasea-evidence/typecheck.log`.
- `npm run typecheck:spec`: exit 0, 48.63 s; `_scratch/phasea-evidence/typecheck-spec.log`.
- `npm run lint`: exit 0, 13.53 s; `_scratch/phasea-evidence/lint.log`.
- `npm run check:ts-max-loc`: exit 0, 0.8 s; `_scratch/phasea-evidence/ts-max-loc.log`.
- `npm run build:main`: exit 0, 38.38 s; `_scratch/phasea-evidence/build-main.log`.
- `npm run build:renderer`: exit 0, 20.33 s; `_scratch/phasea-evidence/build-renderer.log`.
- `npm run verify:ipc`: exit 0, 2.11 s; `_scratch/phasea-evidence/verify-ipc.log`.
- `npm run verify:ipc-usage`: exit 0, 23.04 s; `_scratch/phasea-evidence/verify-ipc-usage.log`.
- `npm run check:contracts`: exit 0, 0.34 s; `_scratch/phasea-evidence/check-contracts.log`.
- `npm run verify:exports`: exit 0, 0.82 s; `_scratch/phasea-evidence/verify-exports.log`.

- All10 canonical static/build/integration checks pass after the final code fix. Renderer has existing bundle-budget warnings; command exits0. Full repository suite intentionally not run under the worker task contract.
- Final quiet-note/coordinator/pause set:3files133/133,195.0s (`_scratch/test-run.pid-59933.log`). Final root context/provenance/summary/messenger set before containment addition:5files28/28 (`pid-28260`). Whole queue558/558 precedes the single additional containment test; that test independently passes4/4 (`pid-90206`) and the affected coordinator subset133/133 passes afterward. Counts are overlapping selections, not a claimed unique grand total.
- Fresh combined reviewer **VERDICT PASS for worker code handoff only**,182 focused tests independently passed plus independent tsc/lint/diff checks; no unresolved actionable code findings. Report `_scratch/phasea-evidence/handoff-review.md`. Reviewer explicitly leaves clean install/full suite/integration/live checks unverified.
- Current source exactly matches review SHA256 **7777a45ca4f9444b3c6b4efc5daece730ae7fb0c67dd7cd9d50f6032522f2309** over binary working diff and sorted untracked source bytes.106 tracked changed paths,32 new source/test files; no manifest/lockfile/compiler/runner/CI/ignore changes, no new suppressions or skipped tests.
- Both compiled build stamps (`dist/src/main/app/build-info.json` and `dist/main/app/build-info.json`) matched HEAD542f1f690fae155ecec3e6dddfc901c008fec3b7 with dirty=true. Receipt `_scratch/phasea-evidence/build-stamp-receipt.json`. No app launched.
- Report, seal and receipts live in worktree `_scratch/phasea-evidence/`; runtime cleanup is recorded separately in `cleanup-receipt.json`. Only newly generated `dist/` is removed; pre-existing supplied dependency symlinks and other AIO worktrees remain untouched.
- Open requirements: Step7 original-report integration after PhaseB; future PhaseB injection-policy cross-check; safe root package build/install/restart and live periods; provider credit evidence currently unavailable; LT707 reviewed restoration; Step14 index removal only in James's explicitly requested commit. Active filenames are preserved. No commit, staging, stash, branch/worktree creation, manual integration or restart.

## 21 October resume: verification and once-permission correction

- Resumed retained HEAD `2300ada43f094749ec35e3276344393ddb289625`; merge base with current main remains `542f1f690fae155ecec3e6dddfc901c008fec3b7`. No branch/worktree creation, switching, staging, commit or manual base sync. The root plan, history and livetest remain untracked.
- Rechecked the actual dependency rather than treating the old parked note as authority: current main `86970a6b97c11fe0b9aeb462fa18063c0332cd01` and the root checkout still contain neither `codex-helper-trial-report.mjs` nor `turn-injection-policy.ts`. Phase B remains on `queue/2026-10-20-oct2-phaseb-land-bu-863a90` at `c22a481cc2dcab19b8b8ff2a377f611b6d753f0a`. Step 7's original-report integration and Step 8's policy comparison remain implementation dependencies, not live-test passes. Receipt: worktree `_scratch/phasea-resume-evidence/dependency-receipt.json`.
- Step 14 list revalidated at 70 active tracked paths; no index change. The supplied global hook still rejects active histories/open decisions pages. Generators ran successfully without changing tracked output.
- Initial fresh worker replay passed 45 files / 557 tests uncached in 89.2 s, plus both typechecks, lint, LOC, both builds, IPC/contracts/exports checks. The independent reviewer passed 222 existing tests but then reproduced two uncovered defects: **R1**, a direct deferred "Allow once" also permitted a later distinct identical command; **R2**, duplicate-resource batch approvals overwrote each other. That fresh review correctly returned **FAIL**, retained in `_scratch/phasea-resume-evidence/fresh-review.md`; the initial green commands are not a passing gate for the corrected source.
- Root independently reproduced **6/11 failures** with committed-location regressions before changing production code (`once-request-identity-red.log`, exit 1; raw `_scratch/test-run.pid-69721.log`). Correction: once grants use a request-specific JSON tuple, reusable rule grants use a separate resource tuple, and consumption deletes the actual matched cache entry. Audit/learning and session/always decisions are preserved. The original once test intentionally now rechecks the same request ID; accepting a new request ID was the missing boundary, not a legitimate requirement to retain.
- Corrected permission/IPC/deferred-flow group passes **8 files / 43 tests**, exit 0, 5.7 s (`once-request-identity-green.log`, raw `_scratch/test-run.pid-70153.log`). Coverage includes allow/deny identity, two identical resources in allow-all/deny-all batches, queued request rechecks, real IPC/flow card delivery, reusable session rules, persistence, never-delegable rules and provider resume. All filesystem writes in these tests are isolated fixtures, not James's databases/settings.
- Both final typechecks, lint, LOC and both builds pass after the correction. Final broad focused run passes **52 files / 596 tests**, uncached, exit 0, 94.0 s (`final-focused-tests.log`; raw `_scratch/test-run.pid-70973.log` and matching JSON).
- A **different fresh reviewer returned VERDICT: PASS for the scoped code handoff**, no unresolved actionable findings, after independent uncached **19 files / 168 tests** (43 permission/IPC/flow, 125 queue/cost/Codex/dialog). Its report is `_scratch/phasea-resume-evidence/postfix-fresh-review.md`. It reviewed the whole retained-plus-working diff: **139 paths**, SHA-256 **2494eb08cbfec86be685de9e790ad04d3b57f9feda50498574081e4ee342fed4**. The worker's three-file correction is uncommitted; all earlier work remains in checkpoint `2300ada43`. No unresolved code-review findings remain, but this is not the assigned queue verifier's full-suite/clean-state verdict.
- Final command receipts (actual exits all 0): `npx tsc --noEmit` 21.47 s; `npm run typecheck:spec` 36.92 s; lint 11.33 s; LOC 0.50 s; main build 27.32 s; renderer build 15.92 s. Generators and IPC/contracts/exports checks also exit 0; generated tracked output is unchanged. Renderer retains its existing bundle-budget warning; IPC-usage runs in its documented warn-level mode. Both final build stamps report HEAD `2300ada43` and dirty=true, correctly identifying the uncommitted correction. Full repository suite intentionally not run by this worker.
- Handoff report, source/evidence seal and combined command receipts are `_scratch/phasea-resume-evidence/report.md`, `seal.json` and `command-receipts.json`. Runtime cleanup is recorded in `cleanup-receipt.json`: remove only this run's generated `dist/` after writing the report/seal/receipts. Supplied dependencies and pre-existing Vitest cache are preserved. No dependency install, database cluster, browser binary, copied checkout or app process was created.
- **Remaining requirements are unchanged:** Step 7 original-report integration and Step 8 post-landing policy comparison need AIO's Phase B landing; Step 14 untracking needs James's explicit commit request; LT-707 restoration needs separately verified remediation; installation/restart and elapsed/provider/Windows checks stay in the active livetest. The assigned checker must base-synchronize through AIO, run its required full verification, and report its verdict with `document_complete: false` only if the code-integration checkpoint passes. This worker has not called the verifier's verdict tool, integrated, restarted or renamed any document.


## Coordinator recovery checkpoint — 21 October 2026

- Current root main was `86970a6b9`; original Phase A retained tip `2300ada43`, 138 changed paths. Main-run live status initially confirmed 0 landed, 15 parked, five skipped; completed meant run ended only.
- Supported `plan_queue_control adopt` succeeded for run `9b6a2192-c5b4-43a2-b2de-c08859cd080c`. Supported `set-routing` revalidated the existing worker route `codex / gpt-6.1-sol / account_ids [legacy]`, automatic checkers, without moving any other run.
- Added an explicit code-integration checkpoint to the source plan, preserving every original requirement and active filename. Foreground waits, full canonical gates, fresh completion-gate review and broad/security audit escalation are mandatory. Only the assigned checker may report a genuine code-integration PASS with `document_complete:false`; whole-plan closure remains forbidden while implementation dependencies remain. No Land anyway or manual Git integration is authorized by this checkpoint.
- Supported `resume-item` resumed only original item `5d4d9b4c-0ca5-482c-8929-fe1601d0099e`. AIO reattached its original worktree; observed clean at `2300ada43`, then state working. No new queue run or duplicate item was created.
- Fresh scoped independent review: [_scratch/queue-resume-2026-10-21/phasea-step4-independent-review.md](../../_scratch/queue-resume-2026-10-21/phasea-step4-independent-review.md). Retained-source Step 4 behavioral probes exited 0; no actionable issue found in that inspected flow. This is explicitly FAIL/unverified for whole-plan acceptance: no clean install/full suite/full-diff acceptance was claimed. The assigned queue checker still owns those gates.
- Current active-plan/retained-branch inventories are under root `_scratch/queue-resume-2026-10-21/`; 19 existing modified/untracked active plan files were found, including the two coordination ledgers and LT-707 follow-up. Original token-levers `528c17`, tooltip `1b2e67`, Phase 5 `3e8047`, and repaired follow-ups `546c7e` are preserved; their historic run routes are unchanged. Tooltip run remains paused, including its obsolete queued Phase 5 item.
- Checklist: [x] repository/instructions/source plans/live state inspected; [x] original Phase A item resumed through supported controls; [ ] independent entire-diff/gate acceptance and integration; [ ] integrated root package build; [ ] James-controlled install/restart and runtime proof; [ ] Phase B prerequisite code and ordered retained landings; [ ] dependent plan completion. No restart is requested yet.


## Coordinator Step 4 finding and retained-item repair

- Fresh focused reviewer reproduced a High liveness defect in the newly added nudge path: the rearmed checker can report its verdict in a tool-only, empty-assistant-text completed turn; the tracker emits no outcome, leaving the accepted verdict pending. This is an actual-source state-machine reproduction, not an observed historical live incident. Report and executable probe: root `_scratch/queue-resume-2026-10-21/phasea-nudge-output-review.md`, `nudge-zero-output-probe.cjs`, and `nudge-zero-output-probe.log`. Exit 0 for this probe means the defect reproduced and its nonempty-text positive control worked, not a passing acceptance gate.
- Supported pause caught the original item awaiting-slot before final checker acceptance. AIO had checkpointed the permission correction at `ea634f59c` and synchronized main in `09972fde9`; the branch/worktree and all work remain retained. No Land anyway, manual merge or alternate verdict injection occurred. The earlier code-handoff PASS is preserved but does not cover this newly reproduced edge.
- Source plan Status now says IN PROGRESS and Step 4 is unchecked. The integration checkpoint requires a real tracker/nudge/flow regression for report-only completion, genuine second no-verdict completion, initial spawn settling and background inhibitors; implement the lifecycle repair, rerun current verification and obtain a new independent review. The same original item is the repair target, not a new queue job.

- The supported item-resume control rejected the held awaiting-slot item with `Illegal plan queue item transition: awaiting-slot -> queued`; it made no transition. No retry of that unchanged control was attempted. Resuming the paused run has started the assigned verifier on this same original item. The updated source plan requires independent disposition of the confirmed finding through `plan_queue_report_verdict`; an actual FAIL returns it to the original worker through AIO's normal flow. No pending verdict or worker state was injected.
- Preserved the completed permission-correction handoff, both fresh reports, seal, receipts and raw tests before further work: 77 evidence files under root `_scratch/queue-resume-2026-10-21/phasea-before-nudge-repair-20261021T132358Z/`, with SHA-256 snapshot manifest. These are evidence files only, not a copied checkout/dependency tree.


## Actual assigned-verifier round 1 outcome

- The assigned checker called `plan_queue_report_verdict`: actual FAIL, eight findings; AIO transitioned the same retained item to fixing, round 1. This is machine-accepted verdict evidence, not a child-session SUCCESS notice. Exact status/verdict captured at root `_scratch/queue-resume-2026-10-21/phasea-round1-actual-verdict.json`.
- All six static/build gates exited 0. The full-suite gate actually exited 1: one of 34,486 tests timed out in an untouched Local AI Guard file. The isolated file then passed 64/64; this does not certify a green full suite. Full receipts/logs/results are preserved in root `_scratch/queue-resume-2026-10-21/phasea-round1-verifier-evidence/` with SHA-256 manifest.
- High finding confirms the report-only nudge stall. Medium finding concerns Step 8's user-message exception versus the earlier deliberate drop-all rationale. Other low-confidence findings concern missing-folder cleanup, nested Git ceilings, summary delivery bookkeeping, guard coverage and running-helper tooltip counts. The original worker must reproduce/fix or dispute each with evidence; no blind edits, waived gate or acceptance-body rewrite. All actionable findings remain part of the active original item.

- Full-suite timeout handling: `docs/testing.md` documents `AIO_TEST_MAX_FORKS=N` (CI pins 2) and warns that CPU starvation can fail timing-sensitive specs. For the next final full gate, use documented load-aware execution or a recorded fork cap to reduce contention if needed; do not change timeout assertions, skip the file, or treat its isolated 64/64 rerun as full-suite acceptance.


## Fresh follow-up: delayed old completion after nudge busy

- A different focused context inspected the in-progress tracker repair and confirmed an actionable High ordering gap in actual runtime source. Communication awaits evidence drain before publishing normalized completion, while Codex idle is independent; idle can settle the old turn and start the nudge before the delayed old completion crosses the new busy boundary. The new started flag alone cannot distinguish that completion. Source report: root `_scratch/queue-resume-2026-10-21/phasea-nudge-late-complete-review.md`. This is not claimed as a live occurrence or an executed end-to-end reproduction.
- Supported `plan_queue_control pause` returned done; live status confirmed run paused, original Phase A item queued, round 1, same retained branch. All round-1 findings remain attached. No manual branch, worktree, merge, state injection or verdict bypass. The worker's in-progress repairs are preserved through AIO's checkpoint lifecycle.
- Added mandatory actual-communication held-drain regression and completion-ownership repair requirement to the active root plan before resuming. The worker must reproduce this additional ordering, preserve report-only/empty-turn and spawn/inhibitor protections, rerun current verification and obtain another fresh completion-gate review. Plan and history remain active and untracked; previous focused passing counts do not cover this new gap.

- Follow-up behavioral evidence: the real communication/Codex/tracker/flow boundary regression reproduced the premature second outcome (`test-results.pid-35562.json`, exit 1); the earlier pid-35227 failure was a fixture issue and is not counted as reproduction. After the request-count completion fence, pid-35688 passes 22 tests. Both red and green raw logs/results are preserved with hashes under root `_scratch/queue-resume-2026-10-21/phasea-late-completion-red-green/`.
- Current repaired revision's worker checks: pid-36675 passes 813 focused tests, uncached; both typechecks, lint, LOC, both builds and IPC/contracts/exports checks exit 0 in worktree `_scratch/phasea-round1-remediation/`. These are worker results only, not clean-install/full-suite/independent acceptance. Original item remains active pending fresh review and the assigned checker verdict; no landing, packaging or restart is claimed.


## 21 October resumed round-1 remediation

- Started from clean AIO-retained checkpoint `b4f252757113ae298997b3ed2a60dd22bbc09325`, whose 21-file paused checkpoint already contains findings 1–7 repairs. Inspected that checkpoint and the full retained path inventory against main `86970a6b9`; did not repeat or discard its changes. Current new source scope is only the request-count fence in `plan-queue-instance-tracker.ts` plus `plan-queue-verdict-completion-boundary.spec.ts`.
- Confirmed the additional Step 4 race with real `InstanceCommunicationManager` context-evidence draining, real Codex `runCodexInputSend`, tracker, same-session nudge and item flow. Before repair, releasing the old completion after new busy produced two outcomes before the new verdict (expected RED, exit 1, `_scratch/phasea-round1-remediation/completion-race-red.log`). Existing normalized completion already captures request count synchronously before awaits. The five-line tracker correction compares that count against the live request count, rejecting stale ownership while permitting the new empty/tool-only completion. The regression then passes, accepts the pending verdict only when its own turn ends, and retains the one-nudge bound. Codex outer sends are serialized in its input queue; asynchronous normalized completion can outlive that queue.
- Finding 1 checkpoint repair uses genuine start evidence (working status/tool traffic/output), preserving initial idle/complete suppression. Real tracker→nudge→flow tests cover report-only verdict consumption, a second empty no-verdict turn, background inhibitors and one-nudge behavior. New lifecycle group: 3 files / 22 tests exit 0.
- Finding 2 checkpoint repair preserves the original Step 8 human exception rather than rewriting acceptance: a bounded WeakMap slot can serve only the immediately following human input. Any automated/internal/continuation input invalidates even unresolved retrieval. Deadline group passes 23 tests, including human and machine-before/after-result cases. The old drop-all rationale above is historical, not current behavior.
- Findings 3/4/6 checkpoint repairs distinguish absent from foreign folders, release only the expected missing item registration (no global prune), use the nearest nested Git ceiling, and directly test wrong branch/common dir, detached landing, refused spawn parking and conservative failed-folder cleanup. Missing-folder group 5/5; direct guard/cleanup 9/9; ceiling 2/2. Existing foreign data stays retained.
- Findings 5/7 checkpoint repairs acknowledge only included child results after confirmed delivery (including admission redelivery); failed/held/suppressed sends and capped overflow stay eligible. Bounded payloads retain useful result prose. Summary/delivery 6/6; row component 29/29 covers running-helper tooltip count agreement.
- Finding 8: no Local AI Guard code/test/suppression/timeout changes. Its repository spec passes 64/64 in the current focused run; the earlier full-suite exit 1 remains a failed gate until the assigned verifier records a successful full run. Worker instructions reserve that full run to the verifier.
- Current uncached focused verification: **54 files / 813 tests**, exit 0, 103.82 s, fork cap 2, 0 failed/pending (`_scratch/phasea-round1-remediation/focused.log`, `focused-results.json`, `focused-vitest.log`, command receipt). Both typechecks pass (18.67 s / 35.66 s), lint (10.41 s), LOC (0.88 s), main build (26.95 s), renderer build (17.54 s); all actual exits 0. Renderer retains the existing bundle-budget warning. Generators leave tracked output unchanged; IPC/contracts/exports pass; IPC usage exit 0 in documented warn-level mode. Build stamps identify retained HEAD `b4f252757` with dirty=true; no app launched.
- Fresh independent review completed using `task-completion-gate` and its broad/security escalation: **VERDICT: PASS for code handoff only**, no unresolved actionable code findings. Independently replayed 54 unique files / 813 uncached tests (0 failed/pending/todo), both typechecks, lint, LOC and IPC/contracts/exports, all exit 0 (`_scratch/phasea-round1-remediation/fresh-review.md` plus receipts). Retained/working/new-spec fingerprints match the reviewed source. Full clean-install/full-suite acceptance remains with the assigned queue verifier, not this worker. Evidence/report/receipts live under worktree `_scratch/phasea-round1-remediation/`; `seal.json`, `command-receipts.json` and `cleanup-receipt.json` retain the final source/evidence fingerprints and runtime cleanup.
- Rechecked Phase B dependency: original helper-trial report is absent in both this checkout and root, and no `turn-injection-policy.ts` is present in this checkout. Step 7 integration and Step 8 post-landing comparison remain real implementation dependencies. Step 14 untracking, LT-707 restoration and existing live checks stay open. Plan/history/livetest remain active and untracked at their original root paths. No commit, staging, branch/worktree creation, manual integration, real database/settings write, restart or completion rename.

- Fresh independent review now returns **VERDICT: PASS — code handoff only**, with no unresolved actionable code findings. It independently replayed 54 unique files / 813 tests (591 changed-spec tests plus 222 adjacent tests), both typechecks, lint, LOC and contracts/exports/IPC, and applied task-completion-gate with broad/security escalation. Clean install, independently rebuilt artifacts and unfiltered full-suite acceptance remain assigned-checker work. Report preserved at root `_scratch/queue-resume-2026-10-21/phasea-current-remediation-evidence/fresh-review.md`. Root recomputed all four reported retained/working/tracker/regression fingerprints and they match.
- Concurrent shared-root work appeared after the initial 104-path snapshot: seven account-handoff source/test files, only `src/main/instance/instance-manager.ts` overlaps Phase A. Ownership question is pending with James; no root code was altered, staged, committed or integrated by this coordinator. Hash receipt and retained 14,100-byte diff are under root `_scratch/queue-resume-2026-10-21/concurrent-account-handoff-custody/`. Preserve these edits; let supported AIO landing safeguards report any blocker rather than bypassing them.

- AIO checkpointed the reviewed repair as `c28e5a38c` and moved the same original item to verifying. The assigned checker started a broad test run (`_scratch/test-run.pid-61013.log`); no final result/verdict yet. The running log reports a failure in untouched `opencode-native-command-runtime.spec.ts`, false/available-catalog case. Root read-only inspection found that this spec builds InstanceManager with Object.create and does not initialize the newly added deferredInputContexts field, while sendInput now accesses it at entry. This is a diagnostic hypothesis for the checker/repair worker, not an independently replayed root diagnosis. Preserve both available-catalog success and withdrawn-catalog rejection behavior; do not waive the failure or accept a negative test that merely catches fixture initialization failure. Wait for the real test process and assigned verdict.


## Actual assigned-verifier round 2 outcome

- Assigned checker submitted actual FAIL with 11 findings; AIO transitioned original item to fixing, round 2. Exact machine verdict is preserved at root `_scratch/queue-resume-2026-10-21/phasea-round2-actual-verdict.json`. New High finding confirms the native OpenCode fixture accesses missing deferredInputContexts, producing COMMAND_EXECUTE_FAILED; false/available case fails, withdrawn case passes for the wrong reason. Checker reproduced branch failure 3/3 and base success 2/2. Keep both behaviors meaningful.
- The completed broad run's JSON reports 34,505 passing / 1 failing tests; raw log/JSON are preserved with SHA hashes at root `_scratch/queue-resume-2026-10-21/phasea-round2-verifier-evidence/`. Machine-verdict test totals differ from JSON; retain the raw JSON as the count evidence. The full gate remains failed.
- Additional findings concern unconditional dispatch-hook semantics, nudge lock/cancellation, inhibitor release, selective-key trial attribution, close-bypass/guard coverage, already-promoted missing checkout, dead root-spawn fallback, duplicate About CSS, and missing clean install. Several are explicitly low-confidence source concerns; original worker must reproduce/fix or dispute with concrete behavioral evidence under receiving-code-review. No automatic acceptance of speculative fixes or rewriting acceptance.
- Root read full install-git-hooks.js, install-global-gitignore.js and rebuild-native-modules.js. The first two do write shared repo/global configuration; package postinstall chains them after native setup. Added a concrete proposed isolation route to the plan: lockfile-exact npm ci with lifecycle scripts disabled in managed checkout, then explicit required dependency/native initialization and ABI checks while preserving root dependencies. The next independent checker must verify this route or accurately report a remaining limitation; installed-lockfile equality alone is not clean-state evidence. No installation or config write was done by root.

## 21 October round-2 worker remediation

- Resumed clean retained checkpoint `c28e5a38c44a7824e25cc87caa912596e0090733` in the existing AIO checkout. Compared the retained diff against `86970a6b9`; no commit, staging, stash, branch/worktree change, manual merge, restart or completion rename.
- Findings 1–10 are repaired in the working tree; exact per-finding dispositions are in worktree `_scratch/phasea-round2-remediation/report.md`. Finding 11 is recorded as an unverified installation gate, not a pass. `package.json` and `package-lock.json` remain byte-unchanged against the base; supplied dependencies were preserved. No npm ci or native initialization was performed by this worker.
- Reproduced finding 1 with the original available-catalog test (exit 1, `_scratch/test-run.pid-59315.log`). Initialized the prototype fixture's DeferredInputContexts and made the withdrawn case require the exact catalog-withdrawal error. Actual IPC→manager→ACP tests now exercise their intended success/rejection paths.
- Added behavioral regressions for early dispatch commits, nudge Hold/Park latency and rejected-send reason, inhibitor clearance without a fresh idle event, selective helper-policy exposure, active/restored/unloaded empty-close states and already-promoted missing-folder cleanup. Expected RED run: 18/83 failures (`pid-62245`); inhibitor release RED: 2/5 (`pid-64302`). No test was skipped or weakened. The rewritten TypeScript AST close guard accounts for the intentionally allowed empty-session exception.
- Initial worker and independent focused runs both passed 55 files / 742 tests, but the fresh reviewer correctly returned **FAIL** for an additional provenance race: a queued machine input stamped a busy parent's cost source before the preceding human completion. Its report/probe/actual exit receipt remain in `_scratch/phasea-round2-remediation/fresh-review*`. This failure is not waived by the green focused run.
- Committed-location real CodexCliAdapter input-queue + real manager/communication regression reproduced that attribution error (`pid-75132`, exit 1). Correction uses a separate `onProviderDispatch` observer and keeps the original admission-hook condition and ordinary early receipt/context/watchdog commit timing. Native OpenCode commands also carry the observer. The regression now passes old-human → queue-machine → next-human cost purposes and checks that both admissions/checkpoints occur before the queued turn dispatches (`pid-75656`, 3 files / 26 tests).
- Current broader uncached focused run: **57 files / 898 tests**, exit 0, 91.28 s (`targeted.log`, raw `pid-75980`). Main typecheck, lint, LOC, both builds, generators and IPC/contracts/exports checks exit 0. Spec typecheck found a test-fixture config typo, corrected from workingDirectory to workingDir; postfix spec check exits 0 (22.97 s), then the uncached dispatch regression exits 0 (7.37 s). Failed and successful receipts are preserved separately. Renderer retains the existing bundle-budget warning. Both build stamps identify `c28e5a38c` with dirty=true.
- Different fresh completion-gate review is in progress. No worker/full-suite/clean-install/whole-plan PASS is substituted for the assigned verifier's gate. No live UI/app/provider behavior is claimed; Windows close checks remain in the existing live-test document. Step 7 original report and Step 8 injection-policy comparison still need Phase B; Step 14 and LT-707 remain open as previously recorded.

- The second fresh review returned **FAIL** for another verified ordering: observer-only ordinary sends carried full request-count ownership guards, so admitting a later queued notice could abort the earlier human input when its OS write callback accepted the bytes. Its actual Codex queue/native-runner probe is sealed in `postfix-fresh-review.md` and associated logs/receipts. Independent 57/898 focused tests and all static/build gates had passed; those green results did not waive the native-write defect.
- Strengthened the repository regression to retain actual `runCodexExecProcess`/`writeChildStdin`, replacing only OS child streams and holding the first write callback. It reproduced the exact AbortError before repair (`native-write-red.log`, raw `pid-86019`, exit 1). Ordinary sends now carry only the observer callback; deferred/cancellable/explicitly guarded sends keep the full inputDispatch. The regression plus cancellation/deadline group passes 26 tests (`native-write-green.log`, raw `pid-86217`).
- Final worker checks on that correction: **58 files / 899 tests**, uncached, exit 0, 94.02 s (`targeted.log`, raw `pid-86610`); main typecheck 24.18 s, spec typecheck 28.35 s, lint 9.75 s, LOC 0.81 s, main build 20.16 s, renderer build 11.62 s, all exit 0. Generators and IPC/contracts/exports pass; no generated tracked output changes. The existing renderer budget warning remains. Coordinator 658 and item-flow 657 lines retain at least 40 lines of space; communication 2546 meets its unchanged ratchet.
- A third, genuinely fresh completion-gate context is reviewing the frozen correction. Prior FAIL reports stay intact. Current root plan/history/livetest remain active and untracked; full suite and clean installation are still assigned-verifier gates, not worker passes.


## Round-2 fresh-review corrections remain active

- Worker initially passed 55 files/742 focused tests and static/build checks. Fresh code-handoff review independently replayed those tests, then returned FAIL on a reproduced provenance race: a queued machine-parent send stamped metadata before actual provider dispatch and reclassified the preceding human completion. Preserved report/probe/receipt: root `_scratch/queue-resume-2026-10-21/phasea-round2-provenance-finding/`.
- Worker moved observation to the provider dispatch boundary and reran 57 files/898 tests plus canonical static/build checks; a test-fixture type error was corrected and spec typecheck reran with exit 0. The first failed typecheck evidence remains preserved. A different fresh reviewer independently replayed all 898 tests and all six static/build gates but returned FAIL on the real native-write path: observer-only ordinary sends acquired request-count cancellation fencing, allowing a later queued input to abort an earlier human stdin acceptance callback. The worker's earlier regression replaced execSendMessage and missed that boundary.
- Exact second fresh report and native-write probe source/log/receipts/seals are preserved under root `_scratch/queue-resume-2026-10-21/phasea-round2-native-write-finding/`. Required correction: observer-only boundary notification for ordinary input without adding request-count/cancellation admission semantics; retain full owner guarding on existing cancellable/deferred/guarded input, early commit semantics and real native-write three-turn provenance regression. Rerun verification and use another genuinely fresh reviewer. These are scoped review FAILs within the same original AIO fixing round, not accepted queue verdicts, whole-plan completion or grounds to land.

- Count clarification for the round-2 full run: raw JSON reports numTotalTests 34,514 = 34,505 passed + 1 failed + 8 pending/skipped, with zero todo. The machine verdict's total therefore agrees; the earlier note calling it a count difference omitted the skipped cases. Names include platform-dependent worker/ps/hardened-spawn checks and existing draft/review cases. No root or worker change waived that failed full gate. Current diff review must still verify no added skips or weakened assertions.

## Round-2 final worker handoff after fresh review

- Third independent completion-gate context returns **VERDICT: PASS for code handoff**, no unresolved actionable findings. It reviewed the retained merge-base diff plus working changes and the untracked native-write regression, using the broad/security escalation. Independently replayed **60 distinct files / 834 uncached tests**, both typechecks, lint, LOC, both builds, IPC/contracts/exports and secret scan: all exit 0. Source hashes match across 153 paths. Exact report/seal/command receipts: worktree `_scratch/phasea-round2-remediation/final-fresh-review.md` and `final-fresh-review-evidence/`.
- Worker final focused run remains 58 files / 899 tests, all passing. Both earlier fresh FAILs and their red/green evidence remain preserved; neither was waived. Findings 1–10 repaired; finding 11 is an explicit unverified clean-install limitation. Full suite and clean installation remain assigned-verifier gates. Phase B dependencies, Step 14 authority, LT-707 restoration and existing live checks remain open. No whole-plan completion or queue acceptance claimed.
- Report, source/evidence seal and command receipts are written before runtime cleanup. Cleanup is limited to regenerated ignored build outputs/new caches and dedicated scratch runners/probe source; supplied dependencies and pre-existing .vite are preserved. Actual deletion and final source invariance are recorded in worktree `_scratch/phasea-round2-remediation/cleanup-receipt.json`. Root plan/history/livetest remain active and untracked; no commit, staging, branch/worktree change, integration or completion rename.


## Actual assigned-verifier round 3 outcome and original-item continuation

- AIO checkpointed the last reviewed correction at `777c5f259`; root independently matched all 153 reviewed source fingerprints. Final fresh code-handoff PASS and full evidence are preserved in root `_scratch/queue-resume-2026-10-21/phasea-round2-remediation-evidence/`. No integration occurred.
- The third assigned checker called the real verdict tool: **FAIL**, six findings, documentComplete false. AIO parked the same original item at round-limit and ended the run. Full persisted verdict, including all gates, is root `_scratch/queue-resume-2026-10-21/phasea-round3-full-verdict.json`; tool status snapshot is `phasea-round3-actual-verdict.json`. The queue detail contains only five findings; the full verdict also includes the dirty-stamp concern. All six are carried forward.
- All seven canonical gates reported exit 0. The actual worktree full-suite JSON independently preserved by root reports 34,528 passed, zero failed, eight skipped; skipped case identities match the prior run exactly. Raw log/JSON plus SHA manifest: root `_scratch/queue-resume-2026-10-21/phasea-round3-verifier-evidence/`. This green suite does not waive review findings.
- Clean-install limitation was resolved by the checker: lockfile-exact install with lifecycle scripts disabled, explicit native setup/ABI verification and clean-copy static/build/full-suite checks all reported exit 0. Its first clean-copy suite lacked a Git index and failed the architecture generator; it added an isolated fixture Git snapshot and reran successfully. That temporary fixture was not an integration into the user's repository. The checker recorded disabled lifecycle scripts explicitly. No root/shared dependency install was done by this coordinator. AIO subsequently removed the managed checkout (worktreePath null), including its temporary clean-copy repository and supplied-dependency backup; retained branch/code remains.
- Coordinator monitoring correction: verifier-r3/gate-exits.txt stopped updating after the first typecheck and was not current command progress. Supported list_host_processes and live runtime traces confirmed ongoing activity, and the actual full-suite log/JSON established its result. The stale artifact was never used to certify a pass. New plan guidance requires reconciling gate locations/exits and preserving all raw evidence in root before the final verdict, excluding dependencies/source copies.
- Current new concerns: missing structured child summaries in the transcript formatter; harvest guard divergence; conflated Git probe failure/identity mismatch; Pause/restore bookkeeping; loop/headless usage identity/coverage; dirty flag value. Original worker must reproduce/fix or substantiate a dispute for every concern, preserving fail-closed checkout behavior, bounded newly delivered summaries and untracked production-source dirty detection. Active status and affected as-built boxes reopened. No whole-plan rename, Land anyway, manual merge, staged change or restart.

## 21 October resumed round-3 remediation: current code handoff

- Resumed clean retained HEAD `777c5f2593b40862674b3d54049bb09cef7e4ed2` in the existing AIO checkout, base/main `86970a6b97c11fe0b9aeb462fa18063c0332cd01`. No task branch/worktree creation or switching, stage, commit, stash, manual base synchronization or integration. No standalone spec exists. Root Markdown documents were edited only at their absolute root-checkout paths; active filenames stay untracked.
- **Finding 1 repaired.** Actual handler/delivery/transcript formatter regression reproduced the missing SUCCESS/FAILED list (2/6 RED). Bounded structured summaries now match included child IDs, with new-only acknowledged delivery/redelivery and stored overflow. The entire pretty-printed payload is bounded with wrapper reserve; actual delivered-envelope tests assert at most 8,000 characters even with escaped controls. Initial GREEN 3 files/10 tests; frozen broad replay passes the same boundary.
- **Finding 2 repaired.** Real Git finalization and boot-reconciliation regressions reproduced active histories/decisions reaching integration (five RED failures). The common harvest rule now agrees with queue squash and the inspected shared hook. Active files are blocked; completed variants land. Focused GREEN 5 files/56 tests. No shared index mutation.
- **Findings 3–4 repaired.** Actual Git failure and killed-child timeout retain typed operational inspection failures instead of claiming a foreign folder; both remain fail closed. Only genuine quiet symbolic-ref exit 1 permits detached handling. Invalid metadata retains mismatch diagnosis. Worker/checker/restart/prompt/landing paths refuse unproved writes/spawn and retain the checkout/branch. Pause/park clear stopped IDs; restoration finally clears snapshots/pending verdicts. Failed verifier restoration cannot fall through to checkpointing checker edits, even if a later probe succeeds. Late-result and landed-cleanup regressions pass. Final uncached queue-domain replay: **41 files / 596 tests**, exit 0, 116.62 seconds. Coordinator/flow are 658/654 lines without ratchet changes.
- **Finding 5 repaired.** Authoritative loop run IDs reach fresh, persistent and branch Codex spawns. Explicit headless job/run identity survives both routing branches and actual factory/config/subscription/termination/JSONL delivery; fresh-eyes callers supply their owning loop run. Persistent-loop summaries flush on termination. Standalone reviews omit unknown owning IDs; trial keys/correlation text are never substituted. Unknown native request/token metrics remain null. RED 5/21, focused/adjacent GREEN **14 distinct files / 356 tests**, scoped lint exit 0. These selections overlap the final broad replay and are not summed.
- **Finding 6 justified dispute accepted by fresh reviewer.** Retained the conservative dirty flag. Actual sync-dist fixture probe reports clean=false, untracked active doc=true, untracked production source=true, untracked bundled runtime asset=true, then clean=false after removing changes; the runtime asset also reaches the built tree. Counting docs limits signal, but ignoring untracked source/assets would falsely attribute changed production code to clean HEAD. Probe fixture was removed immediately. Both real build stamps identify retained HEAD with dirty=true. Evidence: `build-stamp-probe.json` and `build-stamp-receipt.json`.
- **Frozen worker gates:** uncached **65 files / 816 tests**, exit 0, 125.16 seconds, zero failed/pending/todo. Both typechecks, lint, LOC, both builds, generators and IPC/IPC-usage/contracts/exports checks all exit 0. Renderer retains the existing 1.35 MB initial-bundle budget warning. Raw output, actual exit receipts and JSON are in `worker-gates/` within the evidence archive.
- Initial typechecks/main build caught an unnecessary formatter-helper import whose action type covered commands only; replaced it with pretty-printed payload measurement and replayed every static/build gate. Initial broad replay loaded the landing RED before its fix (1/816 failed); its archival helper also failed on a closing parenthesis in a progress-log path. Both raw failures and the parser error remain in `pre-freeze-worker-gates/`; the corrected helper records process exit before archival. The subsequent frozen 816/816 replay establishes the current result.
- **Genuinely fresh completion-gate review: VERDICT PASS for code handoff only**, no unresolved actionable findings, `document_complete: false`. Applied broad/security `repo-health-audit` escalation across the entire retained diff plus working/new source. Independently replayed **57 files / 658 tests**, zero failed/pending, and both typechecks/lint/LOC/both builds, all exit 0. All **163** source fingerprints match worker seal aggregate SHA-256 **424ea9585d913898ca6642d193473b44d3f5b4f34c06ada77643b7ff203facdb**. Exact report and machine verdict: `fresh-review/report.md`, `fresh-review/verdict.json`; raw logs/JSON/exit receipts and reviewer seal sit beside them. Every helper and foreground command finished before handoff.
- **Current acceptance limits remain explicit:** assigned AIO verifier must perform the current clean-install/full-suite gates in the exact registered checkout, then report its actual tool verdict. This worker/fresh handoff review did neither and does not substitute historical green logs. Full-tree receipt `dependency-receipt.json` confirms neither HEAD nor main contains the original helper-trial report or turn-injection policy: Step 7 original-report integration and Step 8 post-landing comparison remain Phase B implementation dependencies. Step 14 actual untracking still needs James's explicit commit request; LT-707 restoration and installed/provider/elapsed/Windows checks stay open. No real database/settings write, app launch, install/restart or completion rename.
- Evidence archive: ROOT `/Users/suas/work/orchestrat0r/ai-orchestrator/_scratch/queue-resume-2026-10-21/phasea-round4-remediation-evidence/`. It contains the report, source/evidence seals, actual receipts, RED/GREEN and independent raw logs/JSON, dependency/build observations and cleanup receipt; no dependency tree or copied checkout. Runtime cleanup removes only newly generated `dist/`, `.angular/`, compiler caches and scratch runners, preserving supplied dependencies and pre-existing `.vite`. Source invariance and actual removals are recorded in `cleanup-receipt.json`.


## Assigned verifier-r5 outcome: green clean gate, four new findings

- AIO checkpointed the five fixes/dirty-stamp dispute at `dc414887c` and assigned a fresh checker. Independent code handoff passed 57 files/658 tests and all six static/build checks; root independently matched all 163 source hashes. Worker frozen group passed 65 files/816 tests and all static/build/integration checks. Complete report, seals and raw evidence exist in both root `phasea-round4-remediation-evidence/` and coordinator snapshot `phasea-round4-repair-evidence/` under `_scratch/queue-resume-2026-10-21/`.
- Current assigned gate performed npm ci with scripts disabled in the exact registered checkout, initialized required dependencies/native modules, and recorded every disabled lifecycle step without changing shared Git config. All seven canonical gates exited 0. Full suite: 2,722 files, 34,556 passed, zero failed, eight unchanged skipped cases, 424.2 seconds; raw output/JSON and actual exit receipts are preserved in root `_scratch/queue-resume-2026-10-21/phasea-round5-verifier-evidence/`. Root rechecked a clean worktree and all 163 source hashes after the gate. No additional clean-copy repository was needed.
- The assigned checker nevertheless called the actual verdict tool **FAIL** with four findings, documentComplete false; AIO returned the original item to fixing, resumed-cycle round 1. No missing-verdict failure occurred (erroredRounds remained zero and live runtime activity was checked). Full persisted machine verdict: root `phasea-round5-full-verdict.json`; tool snapshot: `phasea-round5-actual-verdict.json`. No landing or integration.
- Findings: restoreVerifier throwing inside StoppedByUser can strand verifying/slot state; a recovery park failure escapes the per-item catch; overlapping pending child synthesis can repeat IDs; deleting the rollback snapshot after a transient inspection failure can allow future Resume to checkpoint unreverted checker fixture edits. Four receiving-code-review dispositions are required. The latest active plan explicitly calls for stop/slot, recovery continuation, delivery ownership and Resume/recovery rollback regressions without weakening safety or losing delivery eligibility. Prior green checks and code-handoff PASS do not waive these findings.
- Shared root remains at `86970a6b9`; its original staged diff and seven concurrent account-handoff files remain byte-unchanged since custody capture. Ownership answer remains pending; no foreign code or index was changed by this coordinator. No restart/package is ready.


## 21 October verifier follow-up: four findings repaired, scoped handoff

- Resumed clean retained `dc414887c` in the supplied AIO checkout; main/merge-base `86970a6b9`. No source/spec copy into root, no commit/stage/stash/branch/worktree change, no install or app restart. The plan/history stay active and untracked at their absolute root paths. No standalone spec is linked.
- Initial regressions reproduced all four findings (5/25 RED). Stopped-checker restoration failures now park worktree-error even before verifier ID publication; park failures cannot abort later boot recovery; pending child summaries reserve included IDs across overlap; transient restore inspection retains its baseline and a durable retry marker so Resume restores before reattach/checkpoint advancement, including after restart. Real Git tests cover checker commits, repeated inspection failure and later restoration; active-checker Resume is rejected before Git, and successful Discard releases retained state.
- First fresh scoped review returned FAIL for two further reservation leaks, each independently reproduced: synchronous redelivery listener throw and admission-cap expiry. Both repaired: shared delivery performs idempotent failure confirmation for initial and queued sends; failed/expired queued admissions notify origin callbacks before forgetting metadata. Real admission-service tests cover cap eviction, explicit failure and removal while retaining other live suppressed batches. The callback registry extraction keeps admission service at 695 lines; item flow is 677. No ceilings/configs/dependencies changed.
- Final uncached domain replay: **49 files / 700 tests**, exit 0, 88.05 s; separate actual runtime response/child-completion replay **2 files / 11 tests**, exit 0. Both typechecks, lint, LOC, both builds, alias/IPC generators and IPC/export/contracts checks exit 0. Spec typecheck/lint replayed after the intentional one-line assertion change requiring the third abandonment callback. Renderer retains its existing bundle-budget warning. Historical red runs, one fixture setup correction, and the intermediate 699/700 exact-registration mismatch remain separately preserved. No test skip, harness weakening or full-suite worker run.
- Second genuinely fresh **scoped VERDICT PASS**, no unresolved actionable findings, independently 6 files/88 tests and 2 files/30 tests, both exit 0. All 12 follow-up path hashes match, as do all 167 retained/current seal paths. Aggregate SHA-256 `3b130df920b5fd190411d759f6f6a74863d814dcf41a8e3aea3bf00f655ffdf8`. This review covers the follow-up, not whole retained-plan acceptance.
- ROOT evidence: `/Users/suas/work/orchestrat0r/ai-orchestrator/_scratch/queue-resume-2026-10-21/phasea-round1-followup-evidence/`. Current `report.md`, `fresh-review-final.md`, `source-seal.json`, `review-source-match.json`, final domain/static/build receipts, raw logs/JSON and previous FAIL evidence are preserved. Report/seal/receipts written before cleanup; `cleanup-receipt.json` records new artifact/cache removal and preservation of supplied dependencies/pre-existing runtime paths. No database cluster, browser binary, copied checkout or dependency installation was created.
- Assigned verifier still owns current clean-install/full-suite acceptance, with `document_complete: false`. Step 7 original-report integration and Step 8 post-landing comparison still need Phase B; Step 14 untracking still needs James's explicit commit request; LT-707 restoration and installed/provider/elapsed/Windows observations stay open. No integration, release, real DB/settings write or `_completed` rename is claimed.
- Cleanup completed after report/seal/receipts: 8 new generated artifacts removed; pre-existing dist paths and supplied dependency/cache paths retained. All 167 sealed source fingerprints still match; final worktree diff-check exits 0. No command/reviewer remains running.


## 21 October round-2 verifier continuation: rollback handoff

- Resumed retained checkpoint `8522d97b8` in the supplied AIO checkout, base/main `86970a6b9`. All nine current code/test edits stay in that checkout; active plan/history stay untracked at their original absolute root paths. No project commit, staging, stash, branch/worktree change, install/restart, integration or completion rename. No standalone spec is linked.
- The three assigned findings are addressed: every ordinary verifier rollback error keeps the snapshot/durable marker and parks without checkpointing; the marker precedes bounded detail and Pause errors fit the same 8,000-character IPC limit; native fixture READY now follows SIGINT-handler setup, retaining/strengthening native outcomes without runtime or timeout changes. Initial RED and intermediate failures remain preserved, including one fixture backoff timeout and the intentional update of the old stuck-verifying Pause expectation.
- First fresh review correctly returned FAIL for disappearing checker folders silently losing rollback; second fresh review correctly returned FAIL for Git-locked missing-registration release escaping before rollback handling. Both have independent and committed-location real-Git RED evidence. Missing release is now inside guarded verifier cleanup; Hold/Park refresh persisted paths and preserve stopped-role/slot cleanup on failure. Resume recreates only the registered checkout while preserving the original checkpoint before rollback; every saved row keeps the anchor across restart/interruption. Git locks remain respected, worker work without a checker obligation remains intact, and boot recovery covers null/missing/locked paths. Both original independent probes now pass.
- Final worker uncached domain: **47 files / 663 tests**, exit 0, 97.04 s. Focused 3 files / 81 tests overlaps; five earlier complete native-file runs each passed 7/7. All 11 static/build/generator/integration checks exit 0; generated tracked output is unchanged. Renderer retains its existing 1.35 MB budget warning. Full suite was not run by this worker.
- Third different fresh completion-gate context returns **VERDICT PASS for code handoff only**, no unresolved actionable findings. Full retained/current 168-path judgment review with repo-health-audit escalation; independent **60 files / 730 tests**, new 2-case partial-rollback Git probe, both typechecks/lint/LOC/IPC/contracts/exports and both builds all exit 0. The independent probe interrupts rollback after HEAD reset already succeeded, verifies durable original anchors and lock refusal, then reconstructs the flow and restores correctly after fixture-owner unlock. All commands/fixtures finished before handoff.
- ROOT evidence: [_scratch/queue-resume-2026-10-21/phasea-round2-rollback-evidence/worker-report.md](../../_scratch/queue-resume-2026-10-21/phasea-round2-rollback-evidence/worker-report.md). Current review `handoff-fresh-review.md`; source seal `source-seal.json`; consolidated `command-receipts.json`, handoff worker/reviewer receipts and raw logs/JSON. All **168** fingerprints match aggregate SHA-256 `44042e2369b5ea86f93a40ab4ad8cde9189cd862c44cf44580c457d1504ed925`. Both historical FAIL reports and prior source seals remain preserved. Report/seal/receipts are written before cleanup; its exact results follow in `cleanup-receipt.json`.
- Assigned AIO verifier still owns clean installation and current unfiltered full-suite acceptance with `document_complete: false`. Step 7/8 Phase B dependencies, Step 14 explicit commit authority, LT-707 restoration and existing installed/provider/elapsed/Windows checks remain open. Nothing in this scoped PASS authorizes closing the plan, installing/restarting, writing real data or integrating manually.
- Cleanup completed after report/seal/receipts: **21,768** regenerated ignored build/cache files (101,176,235 bytes) and **50** already-archived runner originals removed. Untouched pre-existing output/cache entries and supplied dependencies remain. No Git fixture directory remains; all **168** source hashes still match; final diff-check exits 0. Exact ownership/deletion/archive evidence: `cleanup-receipt.json`. Every foreground command and fresh reviewer finished.


## 21 October round-7 assigned verifier: clean install + full suite green, FAIL on two medium defects

- Verified retained `10ae5af5b` in the registered AIO checkout (base/main `86970a6b9`); tree before/after identical. Lockfile-exact `npm ci --ignore-scripts` plus hand-run dependency install scripts and the Electron native rebuild (better-sqlite3 ABI 146) all exit 0; root Git-hook/global-ignore installers, puppeteer downloads, electron-winstaller and core-js banner disabled. Supplied dependencies restored afterwards, fresh tree deleted.
- All seven canonical gates exit 0 on the fresh tree; full suite **2723 files / 34594 tests**, 8 skipped (unchanged), 378 s.
- FAIL findings: (1) landed cleanup's new missing-checkout release (`plan-queue-item-landing.ts:127`) is outside its try, so a locked registration for a vanished folder keeps session IDs and the pump skips the whole run; (2) cost provenance (`communication-completion-cost.ts:23-31`) is never cleared at completion, so later direct adapter turns (orchestrator responses, lifecycle replays) are booked as `plan-queue-parent`. Three low findings also recorded. document_complete false.
- ROOT evidence: [_scratch/queue-resume-2026-10-21/phasea-round7-verifier-evidence/README.md](../../_scratch/queue-resume-2026-10-21/phasea-round7-verifier-evidence/README.md) with install/gate logs, exit receipts, raw runner output and tree seals. No real DB/settings write, browser, commit, integration or rename.

## 21 October round-7 findings: resumed original-item worker repairs

- Resumed the clean retained `10ae5af5b` in the exact supplied AIO checkout; merge base/main `86970a6b9`. No branch/worktree creation or switch, commit/stage/stash, manual integration, dependency install, real DB/settings write, browser/desktop use or restart. No standalone spec is linked. Plan/history remain active and untracked in the root checkout.
- All five findings reproduced before production fixes. Locked landed-registration release now retains custody/detail and clears only stopped IDs, allowing the real pump to start later work. Cost provenance consumes at synchronous provider completion before evidence drains, with frozen booking identity and interim usage peeks. A pre-checker guard refusal carries no invented rollback obligation; stale previous-round verifiedMainCommit clears before guards, while genuine snapshots/IDs/pre-create baselines/markers retain recovery. Persistent-loop usage seeds from bounded initialization evidence or starts at a conservative first valid measurement boundary. Generic Claude cutoff allows only a bounded one-second DB-booking/purpose-receipt gap; the audited installed-start cutoff remains unchanged.
- Current committed-location coverage includes real temporary Git locks/foreign folders, real queue pump and rollback/restart paths, manager/Codex/native-write/communication overlap with held completion evidence, real app-server initializer RPC/notification/reconnect ordering, and in-memory SQLite transactional/provider/backup/idempotency checks. No scripts against James's real data. First Claude pair is 2 ms apart in LT-707 evidence; source calls recordUsage before synchronous recordInstanceTurnAttribution. The allowance is 1,000 ms, and the fixture still repairs cumulative rows earlier than that bound.
- Initial broad domain replay: 776 passed / 1 failed, unchanged retirement-control test's one-second checker-spawn wait before cleanup while builds were concurrent. No timeout/assertion change. Entire isolated retirement file then passed 26/26. Final uncached broader replay with documented AIO_TEST_MAX_FORKS=2 and no concurrent builds: **56 files / 780 tests**, zero failed/pending/todo, exit 0, 102.24 s. Final selection replaces an unmatched usage-booking filter with the actual initializer usage spec; the three additional cases pass. Earlier REDs, intermediate fixture/setup failures and the broad failure remain archived.
- Both typechecks, lint, LOC, both builds, generators and IPC/contracts/exports checks all exit 0 (11 receipts). Generated tracked output is unchanged. Renderer retains its existing 1.35 MB budget warning. Source seal: **169 paths**, aggregate SHA-256 `6e670f9f4364eb7b08d54f634cb93ba53ff7f9b14e659dd5bc0c322f4e53aaea`; current hashes match. No manifest/lockfile/compiler/runner/lint/CI/ignore/migration-checksum changes.
- Genuinely fresh whole-retained-diff review is running under task-completion-gate with broad/security audit escalation. Its verdict remains pending; no claim of independent acceptance. The assigned AIO checker still owns current clean install/initialization/full-suite gates and its actual verdict with document_complete false. Step 7 original report and Step 8 policy comparison remain Phase B dependencies; Step 14 untracking needs the explicit commit request; LT-707 restoration and existing installed/provider/elapsed/Windows checks remain open.
- Evidence ROOT: [_scratch/queue-resume-2026-10-21/phasea-round3-remediation-evidence/worker-report.md](../../_scratch/queue-resume-2026-10-21/phasea-round3-remediation-evidence/worker-report.md), `source-seal.json`, `static-build-receipts.json`, `final-targeted-receipts.json`, all raw test logs/results and historical REDs. Cleanup will follow finalized report/seal/receipts and fresh review; supplied dependencies and the two pre-existing .vite files are preserved.
- First genuinely fresh retained-diff completion review returned **FAIL**, despite independent 66-file/831-test and nine static/build passes. Its separate real manager/communication/Codex/native-write probe reproduced terminal rejected-send provenance leaking into the following direct orchestrator reply; no completion event had consumed the tag. Exact review/probe/raw exits: `fresh-review/report.md`, `fresh-review/failed-turn-provenance-replay.log`, `fresh-review/probe-replay-receipt.json`. The implementer then reproduced it in the repository regression (`rejected-dispatch-red`, exit 1).
- Correction: a native-send wrapper captures the actual dispatch token and releases only that token on rejection, before error recovery can swallow the rejection. It does not clear on successful early resident return or clear newer dispatches with the same source. A throwing legacy observer also releases only its newly created tag (separate RED). Successful completion still consumes synchronously before evidence awaits. The communication wiring is net-zero LOC at its existing ceiling; no cancellation/admission guards were added. Postfix full domain/static verification and a different genuinely fresh review are pending. Original FAIL evidence is preserved; old 169-path seal is `source-seal-before-rejected-dispatch.json`, updated source seal aggregate `e55dce995f2a7d4bd092ea8a62a625ce0bbb00824ab74b9f8e9cb8c8f8c84a45`.

- Second genuinely fresh review returned **FAIL**: independent 96 files/1,198 tests, all 11 static/build gates and the first independent failed-turn probe passed, but a new direct overflow-retry probe failed. Its retained retry dispatch could re-tag a queue turn outside the rejection boundary. Repository reproduction also failed RED. Correction wraps the existing `runInputRetry` scope in the request-owned provenance boundary while preserving its original guard/owner/retry behavior. Focused GREEN: 4 files/44 tests; broader replay and a third fresh context are pending. Evidence: `fresh-final-review/report.md`, `overflow-retry-red.log`, `overflow-retry-green-receipt.json`; old source seal retained as `source-seal-before-overflow-retry.json`.

- Current frozen-source worker replay after the overflow correction passes **62 files / 870 tests**, uncached, exit 0 (107.12 s). All 11 static/generator/build/IPC/contracts/exports gates and both historical independent probes pass with full raw logs (`retry-final-targeted-receipts.json`, `retry-final-static-receipts.json`). All 169 hashes match aggregate `38365e318f078ec1227a75502956a443222738084c1002985ff59d4210f4463b` after gates. Third genuinely fresh retained-diff review is running in `/root/fresh_retry_gate`; no completion claim or source edits while it reviews.

## Third fresh-review correction (verification in progress)

Third fresh review returned FAIL despite 96 files/1,199 tests, both previous probes and all 11 gates passing. Two real Gemini probes show event-owned recovery can dispatch before the original native promise rejects; the shared cleanup capture then deletes the retry tag, and its successful 100-input/10-output-token usage loses queue-parent attribution. Review/probes/raw exits: `fresh-retry-review/report.md`. Repository reproduction fails 3 of 12 tests (`overlap-owner-red`, exit 1). Correction uses module-level AsyncLocalStorage, an existing project correlation idiom, to keep each send/retry capture independent while retaining legacy pre-send observers. No admission/cancellation/identity scope change. Focused GREEN: 4 files/49 tests, exit 0; includes real Gemini success/failure, direct replay, both failure orders and legacy cleanup. Broader replay and fourth fresh review pending; old source seal in `source-seal-before-overlapping-attempts.json`.

Implementer review found an observer that throws before changing provenance could claim the existing tag through its finally capture. Added meaningful RED (1/11 failed), then captured only a successfully changed tag; observer-ownership-green passes 2 files/14 tests. The in-flight 96-file replay also collected that new RED before the production correction (1 failed/1,204 passed); its attempt-final-targeted receipts are superseded, retained as FAIL, and are not frozen-source evidence. A new attempt-guard-final-targeted replay runs against unchanged final source.

Latest frozen-source gates: **96 files / 1,205 tests**, uncached, exit 0, 121.64 seconds (`attempt-guard-final-targeted-receipts.json`); all 11 static/build/generator checks and all four independent probes exit 0 (`attempt-final-static-receipts.json`). The real Gemini independent attribution probe now books 100 input / 10 output tokens with queue source and queue-parent purpose. All 169 hashes still match aggregate `4180b76b856be17e9f0d0c1df664468d31187063eb9462209a060019eba51ccb`. Fourth fresh completion review pending; clean install/full suite remain reserved to assigned checker.

## Fourth fresh-review correction (verification in progress)

Fourth review FAIL: all 96 files/1,205 tests, four earlier probes and 11 gates passed, but real resident Claude exit retained the tag and misattributed a replacement replay; accepted ACP RPC failure also retained it without completion/exit/rejection. Exact FAIL report and three probes remain in `fresh-attempt-review`. Repository RED: four failures (two generation fences, resident exit and accepted ACP), exit 1. Native error handling now retires only its async attempt before observer/recovery awaits; current resident exit retires after the stale-event guard and before recovery deferral. Stateless process exits retain their tag until completion. Generation/restart fields fence replacement tags. Focused paid/empty resident outcomes, actual ACP protocol error, direct replay, frozen paid failure attribution and old native event/new retry all pass. Codex fixture now forwards its real runner exit event before completion, exercising the stateless exception. `native-lifetime-paid-green` passes 2 files/20 tests. Expanded frozen replay/static/probes and fifth fresh review pending. Current seal: 170 paths, `8146f6916a550e8a6ecd3f4c6a8329c7c2e643b6bc94a40a1a944563ced5922e`; prior seal preserved in `source-seal-before-native-lifecycle.json`.

The original independent resident-attribution probe intentionally asserted the old stale-tag precondition to reach the later wrong-attribution assertion. Its original source/FAIL evidence is untouched. `resident-attribution-green.spec.ts` changes only that precondition to expect undefined; all downstream native replay/usage assertions remain. The repository regression independently covers both repaired conditions.

Frozen native-lifecycle verification: **105 files / 1,290 tests**, uncached, exit 0 (147.4 seconds); all 11 static/build/generator/IPC/contracts/exports gates and all seven native probe replays exit 0. Receipts: `lifecycle-final-targeted-receipts.json`, `lifecycle-final-static-receipts.json`. All 170 sealed sources remain unchanged; aggregate `8146f6916a550e8a6ecd3f4c6a8329c7c2e643b6bc94a40a1a944563ced5922e`. Fifth fresh completion review required before cleanup/handoff.

Fifth fresh review independently reproduced the suspected long-lived channel boundary: real first communication send lazily creates an ACP channel in its async attempt and completes; second accepted queue turn dies without completion. Current resident exit uses attempt-aware retirement, so inherited first-send context prevents clearing the second tag. `fresh-lifecycle-review/lazy-channel-exit.spec.ts` and its corrected native-exit observation fail expected undefined versus plan-queue. Earlier fixture isRunning assumption is not a product finding. Implementer source remains frozen pending final reviewer report/seal. Planned repair separates current-session exit from attempt-specific errors; sixth fresh review required after verification.

## Fifth fresh-review and cancellation corrections (verification in progress)

Fifth FAIL finalized after independent 105 files/1,290 tests, 11 gates and seven prior probes passed. Actual lazy two-turn ACP native channel exit inherited first-send async context, leaving the second tag. Original product RED is retained in `fresh-lifecycle-review`; repository `session-exit-red` fails that exact boundary. Current resident SESSION exit now clears its current tag after stale-adapter/generation fencing regardless of channel context; native ERROR retirement remains attempt-specific and protects newer retries. `session-exit-green`: 2 files/21 tests pass.

Implementer review also traced the accepted ACP cancellation branch: interrupt completes, accepted send resolves idle, and no complete/error/exit is emitted. New actual native cancellation regression fails RED (1/8 failed), then a terminal-idle acknowledgment releases only its own captured tag; busy resident acknowledgments remain live. No timing/deferred status heuristic or admission/interrupt contract changed. `session-and-cancel-green`: 5 files/63 tests pass, including actual Stop lifecycle. Frozen final replay/static/eight probes and sixth fresh review pending. Seal170: `e69269f5b6758a47f8b584e56d64477cb72d5809f919cd1641d8ee65de3b4a9d`; prior seal saved as `source-seal-before-session-exit.json`.

Latest frozen-source worker gates: **105 files / 1,292 tests**, uncached, exit 0 (261.84 s); all 11 static/generator/build/IPC/contracts/exports gates and all eight native probes exit 0. Receipts: `session-final-targeted-receipts.json`, `session-final-static-receipts.json`. All 170 hashes still match `e69269f5b6758a47f8b584e56d64477cb72d5809f919cd1641d8ee65de3b4a9d`. Sixth fresh context required before handoff/cleanup.


## 21 October final round-7 worker code checkpoint

- All five assigned findings and five subsequent independent native-lifetime findings are repaired. Sixth genuinely fresh task-completion-gate review, including whole-retained-diff broad/security repo-health-audit escalation: **VERDICT PASS for code handoff only**, no unresolved actionable findings; `document_complete: false`. Report: root `_scratch/queue-resume-2026-10-21/phasea-round3-remediation-evidence/fresh-session-review/report.md`. Every started command and reviewer finished.
- Worker frozen replay: **105 files / 1,292 tests**, uncached, exit 0 (261.84 s); 11 gates and eight native probes exit 0. Independent replay: **105 files / 1,292 tests**, exit 0 (161.88 s); eight prior probes plus a new real resident busy/paid/held-evidence/direct-replay probe exit 0; all 11 gates and both post-probe builds exit 0. The final review's initial cumulative-cost fixture error is preserved with unchanged assertions and explained in its report. No repository/source change followed the frozen gates.
- All **170** source fingerprints match aggregate SHA-256 `e69269f5b6758a47f8b584e56d64477cb72d5809f919cd1641d8ee65de3b4a9d`; retained HEAD `10ae5af5b` and index unchanged. ROOT evidence contains `worker-report.md`, `source-seal.json`, `command-receipts.json`, current worker/fresh-review receipts and raw runner logs/JSON. Earlier FAIL reports, REDs, fixture corrections and source seals remain. Report/seal/receipts are finalized before runtime cleanup; exact results follow in `cleanup-receipt.json`.
- Assigned AIO checker still owns current clean-install/initialization/full-suite acceptance and actual verdict. Phase B Steps 7/8 dependencies, Step 14 commit-dependent untracking, LT-707 restoration and existing installed/provider/elapsed/Windows checks stay open. Plan/history remain untracked under active names at their original ROOT paths; no standalone spec, commit/staging, dependency install, branch/worktree change, manual integration, real-data write, install/restart or completion rename.

- Final cleanup completed after report/seal/receipts: **21,775 generated files (100,931,637 bytes)** and **98 already-archived runner originals** removed. Supplied node_modules and both baseline cache files retained. All **170** source hashes still match; diff-check exit 0, HEAD/branch unchanged and staged paths empty. Exact receipt: `phasea-round3-remediation-evidence/cleanup-receipt.json`. Every foreground process and reviewer finished; the code checkpoint is ready for the assigned verifier, not whole-plan completion.

## Resumed worker at a656f3b58: source-matched handoff revalidation

- Read the active root plan/as-built notes, retained log/diff and prior fresh-review evidence. Current main/merge base remains `86970a6b97c11fe0b9aeb462fa18063c0332cd01`. All 170 current source hashes exactly match the prior sixth fresh-review PASS, aggregate `e69269f5b6758a47f8b584e56d64477cb72d5809f919cd1641d8ee65de3b4a9d`. No source or test edits were necessary; no new independent review is claimed for this resume. The assigned verifier still owns current independent acceptance.
- Rechecked dependencies rather than relying solely on the parked note: original `scripts/codex-helper-trial-report.mjs` and `src/main/instance/turn-injection-policy.ts` remain absent from both this checkout and root main. Phase B's active status still reports ordered landings unperformed. Step 7 original-report integration and Step 8 post-landing comparison remain implementation dependencies. Shared hook, queue squash and harvest retain their active-history/open-decisions rules. Step 14 still waits for James's explicit commit request.
- Initial uncached focused replay: **1,289 passed / 3 failed**, exit 1. I ran it before rebuilding the runtime removed by the previous cleanup. All three failures are in the real Worker cases of `claude-direct-failed-usage.spec.ts`, which load `dist/main/cli/spawn-worker/cli-spawn-worker-main.js`; the missing-module error and acknowledgement timeout are archived. After `build:main`, the unchanged entire native-worker file passes **20/20**, exit 0 (15.33 s), and the complete unchanged selection passes **105 files / 1,292 tests**, zero failed/pending/todo, exit 0 (136.41 s). No fixture/assertion/timeout/product change. Run `build:main` before these native tests after cleanup.
- Fresh gates all exit 0: main typecheck 17.62 s; spec typecheck 30.61 s; lint 8.04 s; LOC 0.65 s; main build 18.80 s; renderer build 11.21 s; both generators and IPC/contracts/exports checks. Generated tracked output is unchanged. Renderer retains its existing 1.35 MB initial bundle warning. Both build stamps identify `a656f3b58` with dirty=false. No worker full suite or dependency installation was run.
- ROOT evidence: `_scratch/queue-resume-2026-10-21/phasea-resumed-worker-a656f3b58/`: `worker-report.md` maps all 15 numbered steps to actual status; `source-seal.json`, `evidence-seal.json`, `command-receipts.json`, `postbuild-receipts.json`, raw runner logs/JSON, dependency/build-stamp receipts and `test-summary.json` retain both failed and passing executions. Report/seal/command receipts were finalized before cleanup. `cleanup-receipt.json` records **21,775** generated build/cache files (100,931,639 bytes), archived runner originals and four scratch scripts removed; supplied node_modules and both baseline cache files remain. All 170 source hashes still match; HEAD/branch unchanged, worktree/index clean and diff-check exit 0. Every started foreground command finished.
- Updated only the root active plan/history, keeping them untracked under their original names. No standalone spec, commit/stage/stash, branch/worktree creation or switch, manual integration, route/settings/real-database write, app install/restart or browser/desktop use. Current assigned clean-install/full-suite/verdict acceptance, Phase B dependencies, Step 14, LT-707 restoration and existing live checks stay open. The retained code is ready for that verifier; whole-plan completion is not claimed.


## Coordinator: verified checkpoint blocked by overlapping root edits (21 October)

The actual assigned Cursor checker recorded **PASS**, no findings, `documentComplete: false`,
for retained checkpoint `bc8c0f40431014cc95d7c7db3afadda601b02034` after the hook-test synchronization repair.
Its tool verdict records exit 0 for lockfile-exact clean installation, native initialization and
all seven canonical gates. Full suite: **2,724 files / 34,621 passed / 0 failed / 8 unchanged skips**.
Current full raw runner output/JSON and native terminal exit 0 are retained separately from the old
`a656f3b58` evidence. Separate current install/static raw logs were not located; the actual assigned
verdict retains their exit receipts. Do not substitute the older archive for current raw evidence.

AIO subsequently parked the item as **land-blocked**, retaining the PASS. Its exact refusal:
`Couldn't merge src/main/instance/instance-manager.ts: only Markdown documents can be merged with your edits. Overlapping paths: docs/plans/livetest-remediation-register.md, src/main/instance/instance-manager.ts.`
Main remains `86970a6b97c11fe0b9aeb462fa18063c0332cd01`; nothing landed. The seven concurrent
account-handoff source/test files match the original custody hashes. Their ownership/scope remains
with James to resolve; no stash, reset, manual commit/merge, force landing or unchanged retry.
The supported control inventory includes retry-landing but provides no safe overlap-resolution action.

Evidence: root `_scratch/queue-resume-2026-10-21/phasea-hookrepair-cursor-full-verdict.json`,
`phasea-bc8-final-landing-status.json`, `phasea-cursor-bc8c0f404-verifier-evidence/`, and
`coordinator-current-state.json`. The queue run ended with 0 landed, 15 parked and 5 skipped;
that run status does not complete the plans. Phase B integration, packaging/restart and dependent
original work remain pending. Keep this plan/history active and untracked.


## Coordinator: installed-runtime and supported promotion route rechecked

- Live MCP binary comes from `/Applications/Harness.app`; supported host diagnostics identify Harness PID 24910, running about ten hours. The package is version 0.1.0, app.asar dated 21 October 11:49:33 UTC. Its tracker lacks the background-work inhibitor and its verdict-nudge module is absent. The old package has no build commit stamp/runtime-info endpoint, so an exact installed commit is not asserted. No app/browser/desktop was launched or controlled.
- All 172 reviewed source hashes still match retained checkpoint `bc8c0f404`. The actual assigned PASS and full-suite exit remain acceptance evidence for code integration only; no new verifier was launched merely to repeat unchanged checks.
- Read-only SQLite URI (`?mode=ro`) inspection found AIO's prepared squash `2249eea6e86edeff564e97a5f80c65ed0f3d654b`, parent `86970a6b9`. It was built by AIO after the actual checker PASS and real hook. It is not on main. The misleading persistence field name `landed_commit` means prepared commit here, not successful promotion. AIO can reuse it on supported retry while its parent is still the base tip; changed base/source must follow AIO synchronization/verification.
- Read-only three-version previews for both overlap files exit 0 with zero conflict regions. The seven account-handoff files have 99 insertions/8 deletions and retain all original custody hashes. A clean preview does not grant permission to edit someone else's source or bypass the Markdown-only resolver. The owner must resolve the dirty source work before supported retry-landing; the no-manual-commit instruction remains in force. No unchanged retry was attempted.
- Evidence in root `_scratch/queue-resume-2026-10-21/`: `phasea-supported-integration-route-current.json`, `phasea-landing-ro-db-receipt.json`, `phasea-root-overlap-readonly-preview.json`, and `phasea-retained-checkpoint-recheck.json`. Current plan Status is rewritten in place; plan/history stay active and untracked. Phase B, packaging, ordered original-plan recovery and whole-plan closure remain pending.


## Spec-typecheck and flaky-wait repair (24 October, worker handoff)

- The coordinator's merge of main `1ee52cbd8` into `bc8c0f404` is finished on the branch as merge commit `599719575` ("Plan queue checkpoint: round 3 work"); the worktree started clean. The 23 October handoff left exactly two merged-tree blockers open, and this round closed both. No commit, staging, branch change, merge abort, install/restart or completion rename; the three edited spec files stay uncommitted for the coordinator.
- TS2493 reproduction first: `npm run typecheck:spec` exited 2 at `low-disk-space-watcher.spec.ts:64/:70` and `scratch-sweep-scheduler.spec.ts:111` ("Tuple type '[]' of length '0' has no element at index '0'"). Root cause: zero-parameter `vi.fn((): boolean => true)` mocks indexed as `mock.calls[n]![0]`. The mocks now declare typed `NotificationInput` parameters (the same fix the aio-tidies plan records and main carries via oct2-housekeeping). No assertion changed; both files are byte-identical to main's tip blobs (`blob-match-vs-main.txt`). Spec typecheck exits 0.
- Flaky-wait repair: `normalPassLanding` in `plan-queue-retirement-control.spec.ts` polled `store.getItem(item.id)?.verifierInstanceId` with `vi.waitFor`'s default one-second deadline across real Git checkpoint/spawn work — the wait the round-3 verifier found and the round-7 broad replay failed ("one-second checker-spawn wait"). Repaired with the sibling's deferred-promise pattern (`:506-524`): a passthrough `store.upsertItem` spy releases a deferred when this item is saved with a truthy `verifierInstanceId` (the publication write at `plan-queue-item-flow.ts:431`, synchronously visible through better-sqlite3), then the original assertion runs unconditionally. Production timing, assertion semantics and test timeouts unchanged; the helper's six call sites (nine tests) all pass.
- Targeted tests: storage specs **2 files / 13 tests**, exit 0 (9.5 s); retirement-control **26/26** twice, exit 0 (64.8 s then 26.1 s — the spread is the load sensitivity the one-second deadline was exposed to). Fast static checks: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc` all exit 0. `generate:aliases`, `generate:ipc` and `generate:architecture` leave no tracked change. Full suite, clean-install and build gates remain the assigned verifier's acceptance and are not claimed here.
- Evidence: ROOT `_scratch/queue-resume-2026-10-24/phasea-ts2493-flake-repair/` — `worker-report.md`, `command-receipts.json`, raw `gate-*.log`/`test-*.log` with exit receipts, `source-seal.txt` and `blob-match-vs-main.txt`. No runtime, dependency install, compile tree, database or browser step was created. Steps 7/8's Phase B dependencies, Step 14's commit boundary (James's commit request), LT-707 restoration and the deferred live checks in the live-test document remain open; plan and history keep their active untracked names.

## Round-9 exec-context-window remediation (24 October, worker handoff)

- The assigned verifier's round-2 finding is repaired in code: Codex exec fallback now records the emitted `model_context_window` cap as `config.effectiveContextWindow` in `codexExecContextWindowArgs`, so `resolveContextWindow` and every exec context diagnostic (`context` event totals, `getCapabilities().contextWindow`) publish the configured 272,000-token machine window instead of the stale 200,000 catalogue value. RED first — probe-shaped synthetic-native-exec tests driving `execSendMessage` failed with `contextTotals=[200000]` and `effectiveContextWindow=undefined`, exactly the verifier's probe output; GREEN after the one-helper fix and the `CodexCliConfig.effectiveContextWindow` doc-comment update. Uncapped sessions (chat, `planQueueLargeDocument`, `codexContextTuning: 'codex'`) clear the field and keep the catalogue fallback. The field now means "window in effect for the thread" for both transports: app-server records the accepted thread-request config (`logPolicy`), exec records the override the process was spawned with (Codex clamps it to the model maximum).
- New `codex-exec-context-window.spec.ts` covers the exec context-event data flow the existing argv and app-server tests missed; `codex-thread-policy.spec.ts` pins the recording contract for capped/chat/exempt/Codex-tuning cases. Targeted replay **57 files / 710 tests** (codex adapter directory, `codex-cli-adapter*.spec.ts`, `codex-exec-*.spec.ts`, `adapter-factory-codex.spec.ts`, `codex-machine-usage-flow.spec.ts`) exit 0; both typechecks, lint, LOC, ui-hints, IPC/contracts/exports checks and `build:main` exit 0. Compiled on `dist/main` with the verifier's own probe shape: the corrected equality variant exits 0 reporting `capabilities=272000, contextTotals=[272000], effectiveContextWindow=272000`, while the verifier's original probe now exits 1 at its `assert.notEqual(total, 272000)` bug assertion — the reproduced defect is gone. Evidence: ROOT `_scratch/queue-resume-2026-10-24/phasea-round9-exec-window-repair/`. Full suite and clean-lockfile-exact install remain the assigned verifier's gates. Step 7's Phase B integration, Step 8's comparison, Step 14's commit boundary, LT-707 restoration and the deferred live checks all remain open; plan and history keep their active untracked names.

## Step 7/8 integration checks (24 October, worker handoff)

- Scope: the 23 Oct coordinator handoff's finding 2 ("finish those integration checks"), finding 1's disposition and a Step 14 revalidation. No standalone spec is linked. Worktree `queue/2026-10-20-oct2-phasea-safety-d0099e` at `8bf43b574`, one changed file (`scripts/__tests__/codex-helper-checker-pass-rates.spec.ts`, +60). No commit, staging, branch change, install/restart, real-data write or completion rename.
- **Step 7 integration check (companion ↔ Phase-1 trial report).** Four contract tests pin `summarizeCheckerPassRates` to the rows `codex-helper-trial-report.mjs` produces and consumes: `parsePolicyLog` rows from both writer eras (pre-rebuild numeric `at`/`atMs`/`legacyFormat`/hashed `armKey`/`control`↔`full` and `candidate`↔`off`, as the live 22-24 Oct log rows show; rebuilt string `at`/raw `armKey`/`off`↔`full`/`armSource`) and `plan_queue_items` rows carrying the `verdict_json` blob `plan-queue-store.ts` writes. Pinned: era-verbatim joins (hashed and raw keys), an item spanning both writers is `excludedMixed` — the helper-trial rebuild flipped which `sha256` parity gets which arm name (`codex-thread-policy.ts:12` even→control/full vs Phase 1 `resolveTrialArm` even→off), so arm names must never be mapped and level is the ground truth; verdict-only counting (a `documentComplete: false` code-integration PASS counts as a pass); non-policy record rows (helper-count/child-outcome/review-outcome) ignored. Teeth: a wrong-polarity arm-name bucketing mutation fails 5/7 tests (`test-companion-contract-red-mutation.log`); after reverting, 7/7 green (`test-companion-contract-green.log`) and the companion is byte-identical to HEAD. No companion behaviour change was needed.
- **Step 7 remaining seam (recorded, not executable here).** The one-call wiring lives inside `scripts/codex-helper-trial-report.mjs`, which exists only on the Phase 1 queue branch (Phase 1 is still in verifier remediation at `4a3cd3`, 24 Oct). Dependency receipt: absent from this tree, from main `2b949b0df` and from the Phase B branch `queue/2026-10-20-oct2-phaseb-land-bu-863a90`; present on `queue/2026-10-10-oct-phase1-token-le-*`. Transplanting the 1,500-line sibling script would collide with Phase B Step 8 item 1's landing. Recorded seam: add `verdict_json` to the report's `SELECT id, state, round, created_at, updated_at FROM plan_queue_items` (`:1620`), call `summarizeCheckerPassRates(items, logEntries)` on the comparison's window slice, publish beside the per-arm plan-queue aggregate, import via the report's `.mjs` + `.d.mts` convention (or port the ~30-line summarizer); the report's arm aggregates exclude pre-rebuild-arm threads as legacy while the companion's level bucketing counts them — the pass-rate section covers more items by design and must say so.
- **Step 8 check (recorded in the plan's Step 8 item 3).** Read the Phase 3 branch's `turn-injection-policy.ts`/`context-engine.ts` (`queue/2026-10-10-oct-phase3-calm-scr-a4427f`) against this tree's code-index carrier: the under-four-words skip runs no lookup at all (`planTurnInjection`, `context-engine.ts:150-162`), `includeCode` gates the code lookup itself, `filterCode` de-dups per `relativePath:startLine` and `CODE_ENTRY_PATTERN` parses `renderResults`' exact entry format (executable probe: 2/2 entries, empty-language fence included), and the 8K cap counts the entries. Caveats: `formatContextBlock`'s wrapper tokens (~70) sit outside the cap accounting; a truncated or nested-fence entry parses short and falls back to all-or-nothing de-dup (still capped). Re-confirm at landing if either file changes; the merge must keep this tree's earlier machine-input skip and late-result rule in `buildInputContexts`.
- **LT-707 (finding 1) referenced, not reimplemented.** Read-only against the July follow-up's `cost-entries-a0-restore.ts` (uncommitted in `queue/2026-07-19-livetest-failure-re-ffb4df`): same install boundary `1792222279000` resolved from the first purpose receipt, reading the 12-column `cost_entries_a0_backup` this branch's repair writes — compatible per source. Full re-verify remains owed after that item lands. **Step 14 revalidated read-only:** `git diff-tree --diff-filter=AM 3be08c73a` re-run and each path re-checked tracked/exists/active — 69 of 70 remain; `docs/plans/2026-10-10-oct-phase0-confirmed-fixes_plan.md` is untracked and gone from disk and leaves the list above. No index writes.
- Gates: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`, `npm run verify:architecture` and the targeted companion spec (7/7, twice) exit 0. Full suite, clean install and builds remain the assigned verifier's gates (no main/renderer source changed). Read-only data access only (`sqlite3 -readonly`, file reads); the 24 Oct companion run (off 25/18/8 = 58.1% vs full 20/15/12 = 57.1%, 382 unassigned) is evidence gathering, not the required week. Evidence: ROOT `_scratch/queue-resume-2026-10-24/phasea-step7-8-integration-checks/` (`worker-report.md`, `command-receipts.json`, `dependency-receipt.json`, `source-seal.txt`, `policy-log-arm-level-distribution.json`, `companion-cli-output.json`, `code-entry-pattern-probe.txt`, `step14-revalidated-69-paths.txt`, RED/GREEN test logs). Step 7's report wiring and week-long comparison, Step 8's post-landing re-confirmation, Step 14's commit boundary, LT-707 restoration and the deferred live checks remain open. Custody note: the plan/history/livetest became tracked on main at coordinator checkpoint `2b949b0df` (24 Oct 09:30) although the Finishing section still asks for their active names to stay untracked — flagged for the coordinator, not altered here; this round's document edits are left uncommitted in the root checkout.

## Round-1 verifier remediation (25 October, worker handoff)

- Scope: the assigned verifier's four round-1 findings against the retained branch. Worktree edits staged (not committed) — `generate:architecture` reads git index blobs, so the inventory must be generated from staged content (the Phase 1 branch's round-7 note records the same requirement). No commit, branch change, install/restart, real-data write or completion rename.
- **Finding 1 — stale architecture inventory.** `npm run verify:architecture` exited 1 on a clean tree: the committed inventory recorded 332 large-file rows against 339 indexed and stale sizes (`settings.types.ts` 889/890, `settings-control-policy.ts` 872/873, `instance-communication.ts` 2546/2543). Regenerated with `npm run generate:architecture` after the source fixes were staged; the write now matches the indexed tree and `verify:architecture` exits 0. `generate:ipc` idempotent (no tracked change).
- **Finding 2 — Codex adapter ceiling raise reverted.** The 704 → 759 allowlist raise is gone; the entry is back at 704 with the file at 730 lines. Idle native usage notification accounting (`seedIdleUsage` + `handleIdleUsage`, verbatim bodies) moved to new `src/main/cli/adapters/codex/codex-idle-usage-tracking.ts` (`CodexIdleUsageTracker`, host-config constructor in the `CodexEphemeralUsageLog`/`sendCodexAppServerMessage` idiom); the adapter and `codex-app-server-notification-adapter.ts` call sites use the tracker. Targeted replay `src/main/cli` + both scripts specs: **288 files / 3,376 tests**, exit 0.
- **Finding 3 — checker pass rates wired into the helper-trial report.** `scripts/codex-helper-trial-report.mjs` + `.d.mts` adopted verbatim from the Phase 1 queue branch tip `6af92678b` (`queue/2026-10-10-oct-phase1-token-le-4a3cd3`) and the recorded seam executed: `verdict_json` added to the plan-queue SELECT; `summarizeCheckerPassRates(items, logEntries)` called in `runReport` on the comparison's window slice; `checkerPassRates` published beside `planQueueArms` in the JSON and rendered after the plan-queue table with the coverage note (level bucketing counts pre-rebuild-arm threads the arm aggregates exclude as legacy — the pass-rate view covers more items by design). The report is plain-node ESM, so the ~30-line summarizer is ported into it (the seam's second option) and parity with the companion is pinned by `scripts/__tests__/codex-helper-trial-report-pass-rates.spec.ts` (three parity cases over both writer eras/mixed/verdict-only/non-policy fixtures plus an end-to-end CLI case with a real policy log and `plan_queue_items.verdict_json` fixture asserting rendered and JSON rates). Wrong-polarity mutation of the port fails 4/4 (`pass-rates-red-mutation.log`), reverted and green 4/4 + companion 7/7 (`pass-rates-green.log`). Phase 1's landing reconciliation (add/add on this path at Phase B Step 8 item 1) must keep the pass-rate section. Adoption rationale: the verifier classified the wiring as implementation work that cannot defer to a live check; the file exists on no other ref reachable for this tree; Decision 13(a) needs the integrated report for the week.
- **Finding 4 — LT-707 register link.** The register detail's implementation-status link targeted `2026-07-19-livetest-failure-remediation_plan.md#lt-707`, which exists in no checkout. It now points at the actual owning section — the active `2026-07-19-livetest-failure-remediation-followup_plan.md`'s `## LT-707` (where the recovery flow's as-built lives).
- Gates: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run build:main`, `npm run build:renderer`, `npm run verify:architecture`, `npm run verify:ipc`, `npm run check:contracts`, `npm run verify:exports` all exit 0. Full suite and clean lockfile-exact install remain the assigned verifier's gates and are not claimed. Evidence: ROOT `_scratch/queue-resume-2026-10-25/phasea-round1-fixes/` (`worker-report.md`, `command-receipts.json`, `source-seal.txt`, RED/GREEN logs). Open: Step 7's week-long comparison and Decision 13(a) migration, Step 8's post-landing re-confirmation, Step 14's commit boundary, LT-707 restoration, the report's Phase 1 landing reconciliation and the deferred live checks. Plan and history keep their active names; document edits stay uncommitted in the root checkout.

## Round-1 follow-up (25 October, worker resume): A1 window-boundary fix

- Resumed the retained item after the app restart at coordinator checkpoint `5c8860f36`. Re-verified the round-1 fix claims against source before anything else (report adoption = Phase 1 tip `6af92678b` + only the 62-line recorded seam; companion unchanged; LT-707 link target exists; LOC entry 704 / adapter 730) and re-ran the targeted tests plus all eleven static/build gates on the checkpointed tree — all green (`phasea-a1-window-fix/command-receipts.json`).
- Fresh completion-gate review 1 of the round-1 fix diff (`009858e54..5c8860f36`): **PASS**, one advisory A1 — the pass-rate call site summarised the raw `plan_queue_items` slice, so with a past `--until` an item settled AFTER `--until` still counted its verdict, contradicting `aggregatePlanQueue`'s `settledAfterWindow` treatment and the recorded seam ("the comparison's window slice"); the e2e fixture had accidentally pinned the wrong behaviour (items settled 22 Oct 21:59Z counted against `--until 2026-10-22`T00:00Z). Treated as actionable because Decision 13(a) rests on these numbers.
- Fix (3 files, uncommitted in the worktree for the coordinator): the call site drops an item only under exactly the aggregate's skip rule (`FINISHED_STATES.has(state) && nonNegative(updated_at) && updated_at >= options.untilMs`); rows without usable timestamps are never dropped and bucket by verdict (unknown only without a usable verdict). Exported `summarizeCheckerPassRates` body byte-unchanged — companion parity preserved. Render note and `.d.mts` field doc describe the rule. e2e: counted items moved inside the window; new `late-settled` boundary case (in-window off exposure, PASS, settled after `--until`) asserts the exclusion plus the cross-table match with `settledAfterWindowItems`. RED `expected { passed: 2 } to deeply equal { passed: 1 }` (`red-late-settled-counted.log`) then GREEN (`green-after-fix.log`).
- Review 2 (the A1 delta): PASS with one low doc-wording nit — "rows without usable timestamps stay visible as unknown" overstated the verdict bucketing; reworded in both the `.d.mts` and the call-site comment. Review 3 (final scoped): **PASS, no unresolved actionable findings** (`fresh-review-3-wording.md`). Gate cycle closed; no self-certification.
- Safe partial revalidations of the open items (read-only): Step 14 — 72 paths in `3be08c73a`, now **66** still tracked/on disk/active (6 renamed `_completed` elsewhere; three of those since 24 Oct: oct-phase4-tooltips, plan-queue-large-status_livetest, plan-queue-large-status-acceptance-followup). List: `queue-resume-2026-10-25/step14-revalidated-25oct.txt`. No index writes. Step 8 — no Phase 3 drift in `turn-injection-policy.ts`/`context-engine.ts` since 24 Oct, so the recorded pre-landing comparison stands. LT-707 — `cost-entries-a0-restore.ts` still only on `queue/2026-07-19-livetest-failure-re-ffb4df`; the post-landing re-verify is not yet owed.
- Gates after the fix: both scripts specs (2 files / 11 tests), both typechecks, lint, LOC, ui-hints, verify:architecture, verify:ipc, check:contracts, verify:exports, build:main, build:renderer all exit 0 (renderer keeps its pre-existing 1.48 MB initial-bundle budget warning). `generate:aliases`/`generate:ipc` idempotent. Full suite and clean lockfile-exact install remain the assigned verifier's gates and are not claimed. Evidence: ROOT `_scratch/queue-resume-2026-10-25/phasea-a1-window-fix/` (`worker-report.md`, `command-receipts.json`, `source-seal.txt`, `a1-fix.patch`, RED/GREEN logs, three review reports). Open items unchanged; plan and history keep their active names; document edits stay uncommitted in the root checkout.

## Round-2 verifier remediation (25 October): checker pass-rate writer-era population

- The assigned verifier's round-2 finding (high, confidence 100) is reproduced and fixed. Root cause: `summarizeCheckerPassRates` was called with `logEntries` — the slice that remains AFTER `runReport`'s pre-existing-thread filter removes every `legacyFormat` thread. `parsePolicyLog` marks rows legacy for numeric `at` OR `control`/`candidate` arms, and the production writer `session-policy-log.ts:27` always emits `at: Date.now()` + sha256-hashed `armKey`, so every production row was dropped before the calculation: real data showed all items unassigned, and a mixed-era item lost its legacy-side exposure so `excludedMixed` never fired (the verifier's real-CLI fixtures: current-writer off PASS → `off.passed=0/unassigned=1`; legacy off + newer full → `full.passed=1/excludedMixed=0`).
- Fix: the call site feeds the calculation `policyHistory.filter((entry) => entry.atMs >= options.sinceMs)` — every in-window policy row of BOTH writer eras, exactly the companion CLI's policy population (`at ∈ [since, until)`, no era filter). The arm aggregates keep `logEntries` unchanged (their pre-existing-thread exclusion is deliberate — "the arm aggregates exclude pre-rebuild-arm threads as legacy"); the A1 settled-after-window item filter is preserved; the exported `summarizeCheckerPassRates` body stays byte-identical to HEAD (companion function parity intact). The coverage note's "covers more items than the arm aggregates above by design" is now actually true.
- RED first (`phasea-round2-era-population-fix/red-current-writer-ignored.log`: `expected { passed: +0 } to deeply equal { passed: 1 }`) via a new real-CLI e2e with production-shaped rows (numeric `at`, `arm: 'candidate'|'control'`, `armKey: sha256(itemId)`) plus a mixed-era pair on one item id; GREEN after the fix (2 files / 12 tests). The verifier's own reproduction script, copied to /tmp so its evidence directory is untouched, now exits 1 at its "bug present" assertion — `reproducedBug: false` with the verifier's expected values (`verifier-probe-rerun-legacy.json` / `verifier-probe-rerun-mixed.json`).
- Scoped fresh completion-gate review: PASS. One low advisory (unreachable reader edge divergences vs the companion: any `*.jsonl` vs the writer's date-named files; explicit `recordType: null`) and two doc nuances, all resolved as prescribed — `parsePolicyLog` now reads only `YYYY-MM-DD.jsonl` and treats explicit `recordType: null` as non-policy (exact companion population parity; verified no fixture writes non-date policy files), and the `.d.mts` cites `aggregatePlanQueue`'s `settledAfterWindow` rule rather than the attribution-filtered `settledAfterWindowItems` array. Re-verified after those edits; verifier probes still show the bug gone.
- Gates: both scripts specs (2 files / 12 tests), `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run verify:architecture`, `npm run verify:ipc`, `npm run check:contracts`, `npm run verify:exports`, `npm run build:main`, `npm run build:renderer` all exit 0 (renderer keeps its pre-existing 1.48 MB initial-bundle budget warning). Full suite and clean lockfile-exact install remain the assigned verifier's gates and are not claimed. Evidence: ROOT `_scratch/queue-resume-2026-10-25/phasea-round2-era-population-fix/` (`worker-report.md`, `command-receipts.json`, `source-seal.txt`, `era-population-fix.patch`, RED/GREEN logs, probe re-runs, `fresh-review-era-population.md`). Open items unchanged; plan and history keep their active names; document edits stay uncommitted in the root checkout.

## Round-3 verifier remediation (25 October): post-cutoff verdicts on still-active rows

- The assigned verifier's round-3 review (`phasea-independent-round3-review/`) ran its Gate 0 against the retained tree — lockfile-exact `npm ci --ignore-scripts` plus explicit native rebuild/ABI verification, all seven canonical gates, and the full suite (2,777 files / 35,271 tests, 9 unchanged skips, exit 0) — and returned FAIL with one finding (medium, confidence 100): the checker pass-rate report counted post-window verdicts for items still `fixing`/`landing`. Root cause: the `--until` filter time-fenced only FINISHED rows, but `finishVerification` (`plan-queue-item-flow.ts:525,535-553`) stores the verdict as the write that moves the item to `landing` (PASS) or `fixing` (FAIL), so a post-cutoff write may BE the post-cutoff verdict — future information as of the cutoff — while `aggregatePlanQueue` lists the same item in `inFlightItems`. The verifier's real-CLI probe (`probe-post-window-active.py`) reproduced it on this tree (`off.failed=1` for a `fixing` item exposed 20 Oct with FAIL updated 23 Oct against `--until 2026-10-22`).
- Fix (3 files, uncommitted in the worktree for the coordinator): a still-active row last written at/after `--until` keeps its place but withholds its verdict — the row buckets as **unknown, never a pass** (the reviewer's "conservatively exclude or mark unverifiable future active-row verdicts"; the live-test document requires unknown outcomes visible per arm). Rows last written before the cutoff bucket by their as-of-cutoff verdict (pinned: in-window FAIL on `fixing` and in-window PASS on `landing` still count); the A1 settled-after-window exclusion, the never-drop unusable-timestamp seam and the `summarizeCheckerPassRates` body (companion parity) are unchanged. `.d.mts` field docs and the rendered pass-rate note describe the rule. Trade-off recorded: without decision timestamps (a production schema change whose pre-change rows would still need this fallback) an active row with a genuinely in-window verdict that was touched later is under-counted, in the same conservative direction the reviewer prescribed.
- RED first (`phasea-round3-active-verdict-fix/red-new-test.log`): the new real-CLI fixing/landing boundary case fails on unfixed source (`expected { passed: +0, failed: 2 } to deeply equal { passed: +0, failed: 1 }`); the verifier's probe (run from a /tmp copy so its evidence stays untouched) exits 1 with the same defect. GREEN after the fix: 2 files / 13 tests; the probe exits 0 (`off.failed=0`, `off.unknown=1`, item still in `inFlightItems`). Mutation teeth: disabling the withholding fails the new case again (exit 1), reverted — and because that revert also restored the pre-fix file, the fix was re-applied identically and the whole gate battery re-run on the final state.
- Gates (final state): `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run verify:architecture`, `npm run verify:ipc`, `npm run check:contracts`, `npm run verify:exports`, `npm run build:main`, `npm run build:renderer` all exit 0 (renderer keeps its pre-existing initial-bundle budget warning); `generate:aliases`/`generate:ipc` idempotent. Full suite and clean-install acceptance of the changed delta remain the assigned verifier's gates (its round-3 Gate 0 covers the pre-fix tree) and are not claimed.
- Dependency-tree anomaly (environmental, flagged for the coordinator): before this round the worktree's supplied `node_modules` had been replaced (~20:11–20:14 UTC 25 Oct) by the ROOT checkout's dependency tree — vitest 4.1.12 and 236 lock-entry version drifts against this branch's `package-lock.json` (vitest 3.2.7), crashing `npm run test:quiet` (`Package subpath './vitest.mjs' is not defined`), while the round-2 GREEN log shows the same worktree ran vitest 3.2.7 at 02:52. Restored a lockfile-exact tree with the reviewer-accepted dependency-init route: `npm ci --ignore-scripts --no-audit --no-fund` (exit 0), `npm run rebuild:native` (exit 0), `node scripts/verify-native-abi.js` (exit 0, better-sqlite3 ABI 146 = Electron 42.11.15) and `npm rebuild esbuild node-pty lmdb msgpackr-extract @parcel/watcher electron-winstaller puppeteer core-js --foreground-scripts` with `PUPPETEER_SKIP_DOWNLOAD=true` (exit 0). The ROOT checkout's dependency tree was not touched; the restored tree is retained as the worktree's working dependencies (removing it would leave the item unverifiable).
- Evidence: ROOT `_scratch/queue-resume-2026-10-25/phasea-round3-active-verdict-fix/` (`worker-report.md`, `command-receipts.json`, `source-seal.txt`, RED/GREEN logs, mutation-teeth log, probe re-runs, dependency-init receipts). Open items unchanged (Step 7's week-long comparison and Decision 13(a) migration, Step 8's post-landing re-confirmation, Step 14's commit boundary, LT-707 restoration, the report's Phase 1 landing reconciliation, the deferred live checks); plan and history keep their active names; document edits stay uncommitted in the root checkout.

## Verifier round-1 remediation (26 October): fixtures, landing blocker, cross-session retrieval, LT-707 integration

- The independent verifier's round 1 of 3 (evidence `_scratch/queue-resume-2026-10-26/phasea-independent-verifier-f6179c1b1/`, against the retained tree at `f6179c1b1` — the October base merge `d21fdce4b`) returned FAIL with four findings; all four are repaired in the worktree, uncommitted for the coordinator. No commit, staging beyond the noted checkouts, branch change, install/restart, real-data write or completion rename. RED reproduced first: a clean-tree replay of `instance-cross-session-pause.spec.ts` + `instance-input-provenance-dispatch.spec.ts` exited 1 with all five pause tests (`TypeError: Cannot read properties of undefined (reading 'beginInput')` at `instance-manager.ts:1446`) and the provenance case (`expected two snapshots, received one`).
- Finding 1 — two distinct causes. (a) The pause fixture's `Object.create(InstanceManager.prototype)` manager never initialized the branch-new `deferredInputContexts` field; it now assigns a real `DeferredInputContexts` (the seam two sibling specs already use), no pause/retry assertion touched; the other `InstanceManager.prototype` fixtures never call `manager.sendInput`. (b) The provenance expectation predated the October base's deferred-commit boundary (main's `deferredDispatch` gained `isAutomaticInstanceInput` in `d21fdce4b`): automatic turns commit admission/checkpoint at their own provider dispatch, not at enqueue. The test keeps the human turn's early-commit pin (snapshot/admission x1 while the queue notice waits) and now pins the waiting automatic turn commits nothing until its dispatch, exactly once after. GREEN 5/5 pause, 8/8 provenance.
- Finding 2 — the branch's committed diff still renumbered LT-707 to LT-708 in the two active local-model documents, which `plan-queue-squash.ts`'s `stagedActiveDocuments` refuses. Followed the July follow-up's cleared-24-Oct landing fix exactly: `git checkout main -- docs/plans/2026-10-14-local-model-plan-execute-ab_plan.md docs/plans/2026-10-14-local-model-plan-execute-ab_plan_livetest.md` in the worktree (byte-exact `main` text, staged for the coordinator's checkpoint). The correction is preserved outside the landable diff: the register's LT-708 numbering note (adopted wholesale with finding 4) records that the root-checkout working copies are repointed at LT-708 and that any LT-707 reference in the committed text means the LT-708 entry; the local-model campaign lands its own working copies. `git diff --name-only main -- docs/plans` (worktree + staged index) lists only the standing-register-exempt `livetest-remediation-register.md`; the three-dot form agrees after the coordinator's checkpoint. Guard untouched.
- Finding 3 — delivered cross-session messages consumed late human retrieval. The verifier's runtime probe (`cross-session-context-probe.json`: `isAutomatic: true, crossSessionDeliveredContext: "fixture late human context"`) exposed that `beginInput`'s hand-rolled predicate (and the retrieval/reminder gates' own flag checks) missed `crossSessionSourceId` although `isAutomaticInstanceInput` classifies it as automatic. All three decision points now apply the shared classification. Regressions with the real `CrossSessionMessagingService.sendMessage` option shape (`crossSessionSourceId`/`crossSessionSourceDisplayName`/`crossSessionHopCount`): helper-level in `instance-input-contexts.spec.ts` (no retrieval for cross-session options; a late human result is never attached to a delivered message before or after it settles; machine turns retain nothing) and manager-level in `instance-manager-context-deadline.spec.ts` (cross-session joins the machine-input skip cases and both cross-session variants of the late-retrieval eligibility matrix). The gates also stop retrieval/reminders for `autoContinuation` turns (machine-authored; `beginInput` already treated them as non-human; no test pinned otherwise). Green: deadline 26/26, input-contexts 7/7.
- Finding 4 — the LT-707 restoration code was absent (a missing integration prerequisite, not a live check). Integrated the July follow-up's owning work VERBATIM from `queue/2026-07-19-livetest-failure-re-9dc40b` @ `899ca610b` (its base is this branch's merge-base `d21fdce4b`, so its diff is purely its plan-owned changes) — restore module + fixtures, trusted-sender-gated `cost:history-restore-*` channels (explicit action only), preload domain, shared types, Costs card with read-only `reloadFromDatabase` + memory-only spend preservation, its LT-707 register entry (superset of this branch's wording, adopted wholesale), `docs/testing.md` note, and its test-environment fixes (dependency-resolution manifest comparison, SEA guard, finality fixture writes, PID-receipt parsing). Overlap handling: `infrastructure.channels.ts` = union (their three restore channels + this branch's `APP_GET_RUNTIME_INFO`); `src/preload/generated/channels.ts` and `docs/generated/architecture-inventory.json` regenerated (`generate:ipc` 1,216 channels; `verify:architecture` passes). Re-verified on this tree: restore + handlers + tracker 55/55, cost components 57/57, dependency/SEA/process-fixture/worker-diagnostics 94/94, `default-loop-native-finality` 8/8 (the verifier's three flaky full-run failures and the round-8 `dependency-compatibility` install artifact are covered by the adopted fixes), cost/IPC surface 125 files / 1,639 tests. The adoption is the recorded Step 7 pattern: the owning item lands the same content (identical files merge cleanly either order; channel hunks do not overlap), and its independent verification/landing remains owed there. James's authorized restoration run remains a live check (livetest section 1 updated with the card flow).
- Gates: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run build:main`, `npm run build:renderer`, `generate:aliases`, `generate:ipc`, `generate:architecture`, `verify:architecture`, `verify:ipc`, `check:contracts`, `verify:exports` all exit 0 (renderer keeps its pre-existing initial-bundle budget warning). Targeted uncached replays: instance 209 files / 3,325 tests; core/system + ipc 125 / 1,639; renderer cost + preload + scripts + fixtures + worker-agent 150 / 1,542; session 54 / 571; orchestration + automations 312 / 3,751; global-pause + renderer-integration 9 / 183 — all exit 0. Installed tree matches the merged lockfile (vitest 4.1.12 via `d21fdce4b`); `dependency-compatibility` passes against the supplied tree. Full suite and clean lockfile-exact install remain the assigned verifier's gates and are not claimed.
- Evidence: ROOT `_scratch/queue-resume-2026-10-26/phasea-round1-verifier-remediation/` (`worker-report.md`, `command-receipts.json`, `source-seal.txt`, logs). Open items unchanged except LT-707's code dependency (now integrated; its live run and the owning item's landing remain): Step 7's week-long comparison and Decision 13(a) migration, Step 8's post-landing re-confirmation, Step 14's commit boundary, the report's Phase 1 landing reconciliation, the deferred live checks; plan and history keep their active names; document edits stay uncommitted in the root checkout.

## F1 test-worker isolation (26 October): inherited `VITEST=true` is not proof of a test worker

- The 26 Oct independent review of `e5bab71bc` (evidence `_scratch/queue-resume-2026-10-26/independent-phasea-current-review/`) returned FAIL with one finding (F1, high, confidence 100): the round-2 teardown fix's logger sink gated its raw-stderr route on `process.env['VITEST'] === 'true'` alone, so native production-bundle children spawned from specs (which inherit the flag) wrote INFO lines to stderr and both promotion cases in `plan-queue-doc-merge-streaming.spec.ts` failed their unchanged `stderr: ''` assertion in the full suite and an uncached focused replay. Reproduced first on the retained tree (RED, 2 of 3 failed; the child's stderr carried `[INFO] [WorktreeIntegration] WorktreeIntegration: promoted integration branch at root {...}` from `worktree-integration.ts:498`) — `phasea-f1-testworker-isolation/red-before-fix-streaming-focused.log`.
- Fix at the sink predicate, not the test environment (the reviewer's child-env deletion was diagnostic evidence only): new `src/main/logging/vitest-worker-detection.ts` exports `isVitestTestWorkerProcess()` — true only when vitest's `__vitest_worker__` worker-state global is present on `globalThis` (vitest's own proof of a test worker: `provideWorkerState(globalThis, state)` in the worker runtime before test modules load; installed vitest 3.2.7 `chunks/base.B6Opl8PE.js:180` / `chunks/vm.CXMd5FHa.js:727`; absent from plain children, Electron, production). `logger.ts`'s `writeToConsole` gate now uses it: real test workers keep the raw-stderr route that bypasses vitest's fire-and-forget `onUserConsoleLog` RPC (the 26 Oct teardown-RPC fix preserved unchanged), while env-inheriting ordinary children and production keep the console path exactly as before. Predicate evaluated per write (fresh `vi.resetModules()` managers keep working); a future vitest renaming the global falls back to the production console path (tests catch the returning race, production never changes with the fallback). `logger.ts` stays 699 LOC (comment recompressed, +1 import); no LOC allowlist change.
- Tests: three new pins in `logger.spec.ts` (`console sink isolates the Vitest test worker (F1)` — worker route writes raw stderr once and never `console.info`; the F1 child scenario (global removed + `VITEST=true` inherited) uses `console.info` and never stderr; no test marks keeps the production console path), with a shared `outsideVitestWorkerRuntime` helper that restores global/env before any assertion. Every existing assertion unchanged; the streaming spec's three tests pass on the real production bundle in a real inherited-env child (3/3 GREEN); the round-2 boundary-flush site `loop-convergence-cost-safety.integration.spec.ts` and its console-spy batch stay green (8 files / 163 tests, zero unknown-test boundary flushes).
- Gates (final state): `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`, `npm run check:ui-hints`, `generate:architecture` + `verify:architecture` (inventory tracks only ≥800-line files; output byte-identical), `generate:aliases`/`generate:ipc` idempotent, `verify:ipc`, `check:contracts`, `verify:exports`, `build:main`, `build:renderer` all exit 0 (renderer keeps its pre-existing initial-bundle budget warning). Targeted uncached replays: logger 13/13; streaming 3/3 RED→GREEN; boundary + console-spy 8/163; plan-queue + logging + worker-agent 116/1,611; cli-adapters native 29/500; orchestration + doc-review + mcp 345/4,195 (selections overlap, not summed). Full suite and clean lockfile-exact install remain the assigned verifier's gates and are not claimed.
- Evidence: ROOT `_scratch/queue-resume-2026-10-26/phasea-f1-testworker-isolation/` (`worker-report.md`, `command-receipts.json`, `source-seal.txt`, RED/GREEN logs, gate logs). Three code files staged in the worktree for the coordinator (staging only — the architecture generator reads git index blobs); no commit, branch change, install/restart, runtime or completion rename. Open items unchanged (fresh clean-install/full-suite independent acceptance of this delta, Step 7's week-long comparison and Decision 13(a) migration, Step 8's post-landing re-confirmation, Step 14's commit boundary, LT-707's live restoration by James, the owning July item's verification/landing, the report's Phase 1 landing reconciliation, the deferred live checks); plan and history keep their active names; document edits stay uncommitted in the root checkout.

## Rejected cost-history IPC repair (26 October, worker handoff)

- Scope: the assigned review's single finding (medium, confidence 100) at `59fcbaa90` — rejected cost-history IPC promises escape the LT-707 maintenance card without an error and leave a stale preview actionable (evidence `_scratch/phasea-independent-59fcbaa90-20261026-final-review/`). Follows the plan's import-closure ceiling remediation (recorded in the plan's dated section). Two files changed in the worktree, uncommitted for the coordinator: `src/renderer/app/features/cost/cost-history-restore.component.ts` and its spec. No standalone spec is linked.
- Reproduced first (RED): `refresh()`/`run()` had `try/finally` without `catch`, so a rejected `ipcRenderer.invoke` promise escaped `ngOnInit`'s `void this.refresh()` and the template click handlers (`message=null`, `stalePreviewRetained=true`, `canRestore=true`). Six new rejection regressions failed 6/6 on the retained tree and Vitest itself caught the escaped unhandled rejection from the initial-check path (`red-before-fix.log`).
- Fix in the card (the layer that owns the wording and preview state): a rejected status call drops any stale preview and shows "Could not read cost history."; a rejected apply/rollback call states an **unknown outcome** ("Restoration could not be confirmed; it may or may not have run. Check again to see the recorded history." / "The undo could not be confirmed; …") and never the resolved-summary "was rolled back; recorded history is unchanged", because a rejected transport call proves nothing about the write. The post-action state re-check now runs before the outcome message is published, so a failed re-check cannot hide the unknown-outcome message (the reviewer's all-rejected fixture) and the preview shows the post-action state when the re-check succeeds; `busy` spans the re-check. The preload/service layers still return raw invoke promises like every other IPC domain; the card no longer lets them escape.
- Regressions GREEN: 30/30 in the component file (24 pre-existing tests/assertions untouched), cost feature 2 files / 63 tests (final recheck identical), untouched main-side restore/handler specs 2 files / 22 tests. Probe evidence in the reviewer's own shape: `probe-rejected-ipc-fixed.mjs` exits 0 (no escape, `stalePreviewRetained:false`, `canRestore:false`, unknown-outcome wording; successful re-check preview kept), and a verbatim copy of the reviewer's original probe exits 1 at its first bug assertion — the defect is gone; the reviewer's evidence directory was not touched.
- Gates: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run verify:architecture`, `npm run build:main`, `npm run build:renderer` all exit 0. Full suite and clean lockfile-exact install remain the assigned verifier's gates and are not claimed.
- Evidence: ROOT `_scratch/queue-resume-2026-10-26/phasea-rejected-ipc-repair/` (`worker-report.md`, `command-receipts.json`, `source-seal.txt`, RED/GREEN logs, both probes with logs, gate logs, `diff-stat.txt`). No runtime, dependency install, database access or browser step was created. Open items unchanged (fresh clean-install/full-suite independent acceptance of this delta, Step 7's week-long comparison and Decision 13(a) migration, Step 8's post-landing re-confirmation, Step 14's commit boundary, LT-707's live restoration by James, the owning July item's verification/landing, the report's Phase 1 landing reconciliation, the deferred live checks); plan and history keep their active names; document edits stay uncommitted in the root checkout.

## 2 November resumed source handoff (supplied managed checkout)

- Resumed the supplied `queue/2026-10-20-oct2-phasea-safety-43cf28` at AIO's paused checkpoint `27603161c`. No source/test edits were needed on this resume; all 225 committed retained-source fingerprints remain unchanged. This entry is the current handoff; earlier branch/checkpoint notes remain historical. No branch/worktree creation, switch, staging, commit, merge or manual integration occurred.
- The pause interrupted fresh review after two already-committed repairs: monotonic ownership prevents stale cost-history status promises from replacing a newer preview; the helper report preserves unknown outcomes for every eligible arm sharing an inconsistent child identity. A new genuinely fresh `task-completion-gate` review with broad/security `repo-health-audit` escalation returns **VERDICT: PASS for source handoff only**, no unresolved actionable finding, `document_complete: false`. Own uncached independent runs pass 529/529 and 233/233 across 42 distinct files; fourteen actual report CLI controls, containment/property controls and a redacted range secret scan pass. The review maps every original item 0–14 to source evidence and remaining obligations. An initial scratch-probe relative-import error is disclosed in the review and is not a production failure.
- Current worker verification: all seven canonical static/build gates exit 0 (application/spec typechecks, lint, LOC, UI hints and both builds), plus alias/IPC generation, architecture/IPC/contracts/exports checks and native ABI verification. Fourteen command receipts retain raw output and actual exits. Both build and source checks identify the current committed checkpoint; tracked/index status stays empty. Renderer retains its existing initial-bundle budget warning. The full suite and renewed independent clean installation are expressly reserved to the assigned AIO checker, not claimed passed here.
- Revalidated Step14 read-only: 61 current active tracked candidates, unchanged since pause. No index removal or commit authority inferred. No real database/settings write, provider probe, app/browser start, package install/restart or completion rename occurred. The root plan/history/live documents were already tracked and dirty; their custody is preserved, with only this dated history section appended.
- Current evidence: ROOT [`_scratch/queue-resume-2026-11-02/phasea-new-checkout/resume/worker-report.json`](../../_scratch/queue-resume-2026-11-02/phasea-new-checkout/resume/worker-report.json) and [`resume/fresh-gate/report.md`](../../_scratch/queue-resume-2026-11-02/phasea-new-checkout/resume/fresh-gate/report.md). Original RED/GREEN reports, previous FAILs, raw runners, source seals and command receipts are retained in that archive; an interrupted prior reviewer issued no verdict and is not counted as acceptance. Final report/seal/receipts precede cleanup; exact removals and source/dependency preservation are recorded afterward in `resume/cleanup-receipt.json`.
- **Still open:** assigned current clean-install/full-suite/all-eight integration acceptance; the further week and conditional settings migration; Step8 post-landing policy reconciliation; Phase1 report and July-owner verification/landing; Step14 explicit commit boundary; every existing safe-install/restart, actual LT-707 restoration, provider/billing, day/week and Windows live check. No new deferral or requirement waiver was created. The source is ready for that assigned verification; the plan remains active and is not completed.

## Moved from the plan on 8 December 2026: hand-over notes that stood above the title

## Assigned-verifier repair handoff (2 November)

All seven findings supplied with this resume are repaired in the supplied managed
checkout. This is a repair-source handoff, not whole-plan acceptance. The fresh review
returns **VERDICT: PASS** with no unresolved actionable finding across all 35 repair
paths. The 236-path retained-source seal identifies the exact proposed source; clean
installation, full-suite and whole-retained-diff acceptance remain the assigned AIO
verifier's work. No commit, staging, stash, branch/worktree lifecycle action, manual
integration or completion rename occurred. No standalone spec is linked.

- [x] Canonical Claude model constants replace the two hardcoded attribution IDs;
  the original model-token guard and actual attribution-sink controls pass.
- [x] Verified landing refusals retain the recorded PASS, checkpoint and Retry landing.
  Preserve parking bypasses restoration, registration release and folder removal.
- [x] Checkout-recreation failures retain their work-folder diagnostic and worktree-error
  reason; ordinary synchronization failures retain their merge-conflict classification.
- [x] Closing only a parent clears surviving helpers' orchestration parent link and
  restores parent capabilities; grandchildren retain their legitimate worker role.
- [x] Original checkout proof spans rollback, leftover recovery, checkpoint/reattach,
  landing return/build, destructive writes and all queue/result/error boundaries.
  Refusals retain exact private Git-directory path/device/inode proof before stopping
  writers. Parking, restart, conflicted boot, missing-folder hold and Resume cannot
  adopt, commit, release or delete a replacement. Real-Git owner/refusal controls pass.
- [x] Remove unused prompt helpers and both obsolete weak-checkout helpers, retaining
  the original root-folder protection controls against the live stronger guard.
- [x] Retain late context until actual provider dispatch, including refusal, cancellation
  and overlapping sends. Skip cost-log reads when no surviving backup exists; reuse
  compact unchanged-file evidence while refreshing live totals and changed files.
  The cost card explicitly distinguishes an empty backup from unavailable evidence.

Seven historical fresh-review FAIL reports and their immutable RED logs remain evidence,
never relabelled PASS. Each actionable finding was repaired before another fresh review.
The final reviewer independently replays all eight subsequent counterexample configs
and the first preserve/isolation config unchanged, with every actual exit 0. Its
independent context/cost/helper/rendered-card selection passes 115 tests; adjacent
model/IPC/dispatch checks pass 130; both final adapted specs pass 41. These overlap other
selections and are not additive coverage counts.

Final current worker queue replay: 15 files / 286 passed, exit 0. Isolated unchanged
hold recovery: 43 passed, exit 0. Final application/Electron and spec typechecks, lint,
LOC/UI hints, architecture and alias/IPC generation/verification, exports/contracts,
and both production builds exit 0. The renderer retains the existing bundle-budget
warning. The first broad queue failure and first final queue failure remain recorded;
no timeout, runner configuration or old file-preservation assertion was weakened.
Two final spec adaptations require exact wrapped refusal/cause/original proof and make
both filesystem namespaces see the same synthetic BigInt metadata.

Architecture generation uses the normal scripts and a disposable alternate index of
HEAD plus proposed source, because the generator reads index blobs and real staging is
forbidden. Its own run preserves the real index fingerprint. Later Git stat-cache
refresh changes index bytes but not its staged mode/blob entries; those still equal
HEAD. The coordinator must stage proposed source and generated inventory together.

Evidence at ROOT
[`_scratch/queue-resume-2026-11-02/phasea-round1-repairs/worker-report.md`](../../_scratch/queue-resume-2026-11-02/phasea-round1-repairs/worker-report.md),
`final-source-seal.json`, `final-repair-seal.json`, `receipts.jsonl`,
`final-verification-summary.json`, `handoff-gate/report.md` and `raw-runner/`.
The report/seals/receipts precede runtime cleanup; its actual removal manifest and
post-cleanup source/custody checks are recorded separately in `cleanup-receipt.json`.
Supplied dependencies and pre-existing runtime paths are retained. Rebuild main before
native queue testing after cleanup.

No installed-app/browser/external-service check, real-data/settings write or dependency
installation is claimed. No new live deferral is introduced. Every original conditional
integration, measurement, explicit commit boundary and existing
[live check](2026-10-20-oct2-phaseA-safety-and-truth_livetest.md) remains open. The worker
deliberately does not run the full suite or clean installation. `document_complete`
remains false and this active ROOT plan is neither copied nor renamed.

## Merge-conflict resume handoff (31 October)

The coordinator's in-progress merge of `main` has no remaining conflicts. The worker
regenerated `docs/generated/architecture-inventory.json` from the merged index and
staged only that resolved file. Both conflicting 829-line entries survive, together
with the incoming scratch-cleanup entries and the current report-test entry. All
other incoming staged files and both merge heads are unchanged. No commit or merge
abort occurred; the coordinator must finish the merge.

- [x] Resolve and stage the generated inventory; independently reproduce its bytes
  and confirm that neither parent's entries are dropped. Fresh scoped review:
  **VERDICT: PASS**, with no actionable finding in this conflict repair.
- [x] Rerun focused inventory, dependency, LOC and scratch-cleanup tests: 109 passed,
  none failed or pending. The first run's two dependency failures remain recorded;
  synchronizing this worktree's stale installation with the merged lockfile fixes
  them without changing either dependency manifest. Dependency installs are retained.
- [x] Application/Electron and spec typechecks pass after installation synchronization.
  Lint, LOC, UI hints, alias/IPC generation and architecture verification also pass.
- [x] Preserve report, source seal, command receipts and review evidence at ROOT
  `_scratch/queue-resume-2026-10-31/phasea-merge-resolution/`; remove the task-owned
  installation cache after writing the report and seal. Cleanup evidence is recorded
  separately, with source and index invariance checked afterward.

This is a conflict-repair handoff, not renewed whole-plan acceptance. The full suite
was not run, as instructed; builds and live checks were not repeated for this
generated-file-only repair. The assigned verifier still owns clean/full integration
acceptance. All original conditional/live obligations remain open. No new live
deferral, standalone spec, completion rename, branch/worktree change or manual
integration. `document_complete` remains false. Earlier handoff notes follow.

## Current repaired-source handoff (31 October)

The post-hook restore repair and every subsequent actionable fresh-review finding are
implemented and worker-verified in the original managed checkout. A genuinely fresh
whole-retained-source review returns **VERDICT: PASS**, with no unresolved actionable
findings, for the 224-path frozen source. Final typechecks/lint/generators/extras and both
builds pass. Current safety/display and report regressions pass; independent actual Git
and JSON/text CLI checks pass. This is source handoff only: the assigned AIO verifier's
exact clean installation, full suite and all-eight integration acceptance remain OPEN.
All original conditional integrations, week-long measurements, commit-authority and
existing live obligations remain OPEN. `document_complete` remains false; the plan stays
active at this exact root-checkout path and is neither copied nor renamed.

Final source evidence and the independent report are under ROOT
`_scratch/queue-resume-2026-10-31/phasea-posthook-restore-repair/`:
`worker-report.md`, `final-source-seal.json`, `receipts.jsonl` and
`fresh-checker-availability-gate/report.md`. Final runtime cleanup is recorded in
`cleanup-receipt.json`; its actual source/custody checks follow cleanup.

## Historical independent FAIL: post-hook restore erases replacement-checkout work (31 October)

Original Phase A item `5d4d9b4c-0ca5-482c-8929-fe1601d0099e` is **not accepted** at
checkpoint `fd47cc133d86212788b61da13902a56fc8177f07`. The prior queued-removal repair
remains supported. A distinct **High Step 3** defect is now reproduced through actual
immutable landing code and real Git: after the real commit hook waits, the final restore
rechecks only the saved folder's own top level, then runs `read-tree`, forced checkout and
recursive clean. Replacing that folder during the hook with another repository's linked
checkout of the same branch name lets restoration erase its tracked edit and delete its
untracked file. The normal owning control passes; the actual strong common-directory guard
refuses the replacement; the hook releases normally. The one authorized probe exits **1**.
This is synthetic-fixture data loss, not a claim that user data was affected. All fixture
process groups were confirmed absent and the fixture was removed.

Source chain, exact approved probe, raw before/after evidence, source hashes and cleanup:
[landing-restore-finding.md](../../_scratch/plan-queue-2026-10-30/phasea-fd47-fresh-whole-gate/landing-restore-finding.md).
Repair through this same original AIO item. Revalidate the intended repository/common
directory and item checkout identity **before every destructive post-hook restore or
failure cleanup**, preserving refused paths, their work and recoverable metadata. Include
copied-document and marker cleanup; a blind branch-only guard is insufficient and must not
reject legitimate owned detached landing/recovery. Add durable actual-Git normal, failure,
cancellation and late identity-replacement controls without weakening existing assertions.
Rerun relevant verification, all eight native canonical gates and applicable extras, then
obtain a new genuinely fresh whole-retained-diff gate. Full verification, remaining semantic
review and all original conditional/live obligations stay open. `document_complete` remains
false; no completion rename, manual integration or waiver. Earlier notes below are historical.

## Historical independent FAIL: queued cleanup loses late work (30 October)

Original Phase A item `5d4d9b4c-0ca5-482c-8929-fe1601d0099e` is **not accepted for integration**
at checkpoint `f554f346963728f855b6987a42e607f2888dd3b9`. A fresh, narrowly authorized
actual-source Git fixture reproduces a **High** cleanup-safety defect: `removeWithProof`
proves ownership, a clean tree and the saved checkpoint before cleanup waits for
`GitWriteQueue`; the queued `worktree remove --force` repeats none of those proofs.
After enqueue, switching to a foreign branch and adding uncommitted work still deletes
that work and deregisters the checkout. Keeping the owning branch and only adding
uncommitted work also loses it, so repeating the branch guard alone is insufficient.
The normal clean-owner and wrong-branch-before-call refusal controls pass. Actual probe
exit: **1 (RED)**. This executes the production post-restart row-only cleanup path;
the registered-creator and recursive-fallback gaps are source-traced, not independently
executed counterexamples. No real user data or candidate was changed; the fixture was removed.

Primary finding, reproducible probe, all command exits, before/after trees, source hashes,
controls and cleanup: [queued-cleanup-finding.md](../../_scratch/plan-queue-2026-10-30/phasea-f554-whole-gate/queued-cleanup-finding.md).
Repair through this original item's native owner. Repeat complete branch/common-directory
custody, clean/dirty-tree and saved-checkpoint/head proof **inside the queued destructive
removal**, immediately before forced Git removal or recursive fallback. Cover every entry,
including registered-creator and post-restart row-only cleanup. On refusal, preserve foreign
or newly edited work and recoverable item/worktree/restoration custody; do not force cleanup,
weaken guards or silently clear the saved path. Add real-Git controlled-barrier regressions
for late branch/common-directory changes, same-branch late edits and changed head; retain
clean-owner/early-refusal controls and current rollback/sync/recovery, lock/missing-checkout,
provisioned-file and idempotent behavior.

The prior eleven-path repairs and scoped PASS remain qualified handoff evidence. This review
has not completed semantic review of all 216 retained paths. Exact clean installation and
required initialization, all eight canonical gates, applicable extras and a new genuinely
fresh whole-retained-diff acceptance remain **open**. Keep every original conditional/live
requirement and existing live document; no new live waiver or completion rename.
`document_complete` remains false. The earlier checkpoint notes below remain historical.

> 30 October worker update: the queued-write and damaged-record findings below are repaired in this checkout. The latest genuinely fresh scoped review passes. Assigned clean-install/full-suite/whole-retained-diff acceptance and every original conditional/live requirement remain open. See the [current worker handoff](../../_scratch/queue-resume-2026-10-30/phasea-final-safety-repair/worker-report.md).

> 31 October worker update: the queued-cleanup finding above is now repaired and reproduced RED/GREEN through the actual service/manager/helper and real Git. Complete proof is repeated inside every queued removal, retry and recursive fallback; late changes, locks and disappearance retain recoverable custody. The assigned pause-control timing finding and clean-install limitation are also addressed. Current focused/static/build checks and a fresh independent scoped replay pass; whole-retained-diff/full-suite acceptance is still required. See the [31 October handoff](../../_scratch/queue-resume-2026-10-31/phasea-wait-remediation/worker-report.md).

## Additional independent FAIL: rollback after a queued branch change (30 October)

Original Phase A item `5d4d9b4c-0ca5-482c-8929-fe1601d0099e` has a new **High** checkout-safety finding
at frozen checkpoint `72a3654fe146724ae0d69314a05ee36934f3c3aa`. `revertToSnapshot`
(`plan-queue-git.ts:82`) proves item ownership before waiting for `GitWriteQueue`, but its queued
callback (:84–85) repeats only the weaker repository-top-level check. A branch change during that
wait invalidates the strong proof before destructive reset/restore/rm/clean operations.

A controlled isolated-Git probe executes the actual immutable guard, queue and rollback. Its owning-branch
positive control passes. After the outer proof and enqueue, a foreign fixture branch receives committed
work; the actual strong guard correctly refuses it. Releasing the queue nevertheless lets rollback
resolve, rewind that foreign branch, restore base content and delete its added file. The safety probe
exits **1 (RED)**. This is a reproduced fixture violation, not a claim that production data was affected.
All disposable fixture repositories/worktrees were removed; real branches and candidate files were untouched.

Source hashes, exact fixture commands/exits, before/after trees, control, cleanup and reproducible probe:
[`queued-revert-finding.md`](../../_scratch/plan-queue-2026-10-30/phasea-recovered-fresh-review/queued-revert-finding.md).
Repair through this original item: repeat the strong item branch/common-directory proof inside the queued
mutation immediately before destructive Git. A late refusal must preserve foreign content and the existing
worker checkpoint/restoration obligation. Add a durable event-barrier regression; preserve the owning-branch
control, foreign/common-directory refusals, missing/locked-checkout recovery and legitimate worker edits.
No force cleanup, weakened guard, manual integration or completion waiver. Existing damaged-cost/rollout
findings, the failed full-suite gate and whole-diff/fresh/clean-install/all-eight-gate requirements stay open.

## Additional independent FAIL: damaged rollout usage (30 October)

Continue only original Phase A item `5d4d9b4c-0ca5-482c-8929-fe1601d0099e`.
The adopted helper report has a second damaged-record defect, separate from cost-attribution rows.
A fresh reviewer fully read the report at immutable checkpoint `72a3654fe146724ae0d69314a05ee36934f3c3aa`
(SHA-256 `adec4f9090f5c2ed806f211467ffbcaab4f2636997ad095060ac127ab4f91268`) and ran its actual CLI
on a paired synthetic fixture: 40 chat threads per arm, three completed turns each, 23 days.
Malformed final cumulative-usage records inside completed rollouts are silently skipped by
`parseRolloutSync` (:432–438); remaining positive requests satisfy `hasMeasuredRolloutTree` (:829–837).
The damaged case exits 0 with zero unknown rollout/chat roots, Cheaper input/turn 25 versus Full 100,
and `cheaper-justified`. Restoring only the missing braces exits 0 with Cheaper 150 versus Full 100
and `full-stays`. Both cases keep the same exposures, completion markers and wall-clock values.
No real data, providers, candidate files or dependencies were touched; disposable fixtures were removed.

Full source/caller trace, reproducible command, raw outputs, actual exits and cleanup/hash receipts:
[`torn-rollout-finding.md`](../../_scratch/plan-queue-2026-10-30/phasea-recovered-fresh-review/torn-rollout-finding.md).
Repair through this original adopted-report item in coordination with the existing Phase 1 owner.
Missing/unattributable rollout usage must remain unknown and withhold a favorable chat recommendation;
restoring records must recover the correct comparison. Add a durable actual-CLI regression, preserving
valid/known-zero measures, independently measured negative outcomes, chat/queue independence, checker
pass-rate/cutoff behavior and every existing threshold. Do not blindly port the older Phase 1 report.
The earlier torn-cost defect and failed pause-control full-suite gate remain separate open requirements.
Whole-retained-diff fresh acceptance, exact clean installation/required initialization, all eight current
canonical gates and applicable extra checks remain open. No completion rename, integration PASS or waiver.

## Integration checkpoint: independent FAIL before round-2 repair (30 October)

The retained checkpoint `accc6a26cffe7d98bba6246ca25a572739fd01cc` is **not accepted for code integration**.
Fresh independent source review has confirmed two actionable defects:

1. **Unused checker implementation (completion-gate 6.3).** The newly added
   `src/main/plan-queue/plan-queue-verdict-nudge.ts:3` exports `PlanQueueVerdictNudge` with no runtime or test callers.
   The actual item flow constructs `PlanQueueVerifierReminders`, calls it before checker retirement, and clears its
   state on retirement. That incoming main implementation already supplies the intended two bounded reminders.
   The nudge-named tests exercise this live item flow, not the unused class. Remove the obsolete implementation
   through the original item; do not wire the superseded one-nudge policy back in or remove the live regressions.
   Its small size does not waive an actionable finding.
2. **Unreadable cost evidence can produce a favorable recommendation (completion-gate 0.3/4.5).** The adopted
   `scripts/codex-helper-trial-report.mjs` increments `unparsableLines` and skips a malformed cost row (:241), yet
   returns `readable: true` (:266). Other valid rows can leave that instance and its item measured (:924).
   The executing `runReport` reader/aggregation path (:1679–1682) passes only the resulting unknown-item count
   to `computeVerdict` (:1795–1801), so `off-justified` (:1292) remains reachable without accounting for the missing
   amount. Printing the corrupt-line count is not a guard. The complete reader, item measurement, aggregation and
   verdict bodies are byte-identical to the frozen Phase 1 path whose reviewer recorded the paired runtime defect.
   This Phase A source trace is independent; the original runtime reproduction remains attributed to Phase 1,
   and no new Phase A execution is claimed. Exact source/evidence hashes and caller trace are in
   [`torn-cost-phasea-source-finding.md`](../../_scratch/plan-queue-2026-10-30/phasea-checkpoint-fresh-gate/torn-cost-phasea-source-finding.md).

Coordinate the adopted-report repair through this original Phase A item and the existing Phase 1 owner; do not
create a duplicate repair item. Before fixing, reproduce the torn/restored input pair through the actual CLI with
current-format fixtures: date-named policy JSONL and a `plan_queue_items` schema containing `verdict_json`.
Unreadable/unattributable cost evidence must remain unknown and withhold a favorable/default recommendation;
restoring the row must yield its correct comparison. Preserve Phase A's checker pass rates and cutoff rules,
independently measured negative outcomes, known zero rows, chat/queue independence and every existing threshold.

The native checker's reported PASS does not replace this plan's required clean-install and whole-retained-diff
acceptance. This independent pass has mechanically scanned all 215 changed files but has **not** completed a
whole-file review of them, and has not run a clean installation or the canonical gates. The coordinator directed
that installation and the expensive full run wait for source repairs. No missing check is represented as passing.
Precise coverage, raw native verdict, source findings and preservation receipts are recorded in
[`_scratch/plan-queue-2026-10-30/phasea-checkpoint-fresh-gate/report.md`](../../_scratch/plan-queue-2026-10-30/phasea-checkpoint-fresh-gate/report.md).

Continue only the original retained item. Before another code-integration PASS, obtain a fresh review of the
entire updated retained diff using `task-completion-gate` and the required `repo-health-audit` escalation,
resolve every actionable finding, and perform the checkpoint's exact clean installation and explicit required
dependency/native initialization in its existing registered checkout, preserving supplied and root dependencies.
Then run all eight current canonical gates, including `check:ui-hints`, both builds and the uncached full suite,
plus the applicable architecture/IPC/contracts/exports/native checks, retaining raw logs and actual exits.
The integration checkpoint instructions below remain governing. Do not waive a failed or missing gate, use
Land anyway, manually merge, rename completion documents or mark the whole plan complete.
`document_complete` remains false, and every original conditional dependency and live requirement remains open.

## Verifier findings (23 Oct, coordinator handoff)

1. High - LT-707 cost-history RESTORATION is not in this diff. The recovery flow is implemented on the July remediation
   follow-up's queue branch (`cost-entries-a0-restore.ts`, fixture tests, James-controlled `cost:history-restore-*`
   channels) - do NOT reimplement it here; once that item lands, reference it and re-verify.
2. Medium - Steps 7/8 still carry Phase B integration requirements (the checker pass-rate companion is not yet
   integrated into `scripts/codex-helper-trial-report.mjs`; the short-message policy vs code-index blocks check is
   open). Finish those integration checks.

**Resolution (25 October).** Finding 2 is done: the pass rates are integrated into the report (round-1 finding 3,
plus the A1 window-boundary correction below) and the short-message/code-index check is recorded in Step 8 item 3
(re-confirm at the Phase B landing). Finding 1 stays open by design: LT-707 restoration is the July follow-up's
work — the register link now points at its owning section and the post-landing re-verify is owed there.


## Moved from the plan on 8 December 2026: coordinator integration checkpoint

### Coordinator integration checkpoint

Resume the original item `5d4d9b4c-0ca5-482c-8929-fe1601d0099e` on retained branch
`queue/2026-10-20-oct2-phasea-safety-d0099e`; do not create a duplicate attempt.
This checkpoint prepares prerequisite code for integration, not whole-plan closure. Preserve every requirement
and unchecked item below. Step 7's original-report integration and Step 8's post-landing policy comparison
remain implementation work after Phase B; genuine live checks remain in the linked livetest.

Workers and assigned queue checkers: run commands in the foreground and wait for their actual exit status.
If a tool yields a running process/cell, keep polling until it finishes. Wait for every helper reviewer too.
Do not end your turn to wait, use a wakeup as a completion signal, or treat child SUCCESS as acceptance.
The installed queue does not yet contain this branch's Step 4 protections.

Before integration, independently verify the entire retained code diff after AIO's base synchronization,
using `task-completion-gate`, all canonical gates including the full suite, and fresh review of all touched
surfaces. Report any actionable defect as FAIL and fix it through this original item. The assigned checker
must follow the completion gate's broad-diff/security escalation with `repo-health-audit`; the scoped
Step 4 probe alone is not acceptance of the 138-file handoff. The assigned checker
must also supply the completion gate's clean-state, lockfile-exact installation evidence; the worker's
supplied/shared dependencies and old passing logs are not independent clean-install evidence. Keep any
installation inside the AIO-managed checkout and preserve the root checkout's supplied dependencies.
This requirement applies even when `node_modules` is already present: preserve the supplied install,
then perform the exact clean install below. An install-only-if-missing default does not satisfy this
plan's explicit verifier requirement. The 31 October worker clean-install receipts establish that the
isolated route works; they do not replace the assigned verifier's own clean-state/full-suite evidence.
If that gate cannot be performed, report its precise limitation and do not certify it as passed.
The round-2 checker declined npm ci because the root postinstall also changes shared Git configuration
and the global ignore file. Source inspection confirms those side effects, but matching the existing
installed lockfile is not a clean install. Investigate a lockfile-exact `npm ci --ignore-scripts` inside
this AIO-managed checkout, followed by explicit required dependency/native initialization and ABI checks
per the native-packaging runbook, without running the shared Git-hook/global-ignore installers. Preserve
supplied dependencies for safe restoration; do not install into or rebuild the root dependency tree.
Document every disabled lifecycle step and actually run all required build/test initialization before the
canonical gates. This is a proposed isolation route to verify, not permission to report a failed or
incomplete install as passed. Do not alter repository manifests/locks or weaken checks to make it work.
Use the exact existing registered AIO checkout for that installation and its canonical gates; its real Git
index already satisfies index-dependent generators. Do not create an additional checkout/clone, Git worktree,
Git-init snapshot or manual snapshot commit for this gate. Standard automated specs may retain their isolated
Git fixtures. Preserve supplied dependencies separately, install fresh dependencies in the managed checkout,
run required lifecycle/native initialization there, then run and await the canonical gates on that same tree.
The assigned checker
must call `plan_queue_report_verdict` before ending its turn, including when checks fail. Only when this
code-integration checkpoint actually passes may it report `PASS` with `document_complete: false`.
That supported result permits integration without closing this plan; it does not certify the remaining
implementation or live requirements. Do not report whole-plan completion, rename documents, use Land anyway,
manually merge, or waive a failed/missing gate. Record exact evidence and remaining work in the root history.


**Round-1 finding — worker repair verified; independent queue acceptance pending.** A checker can reply to the
same-session verdict nudge by calling `plan_queue_report_verdict`, emitting tool events and no nonempty
assistant text, then completing. `beginTurn` resets `seenAssistantOutput`; tracker complete/idle handling
requires it; reportVerdict only stores the pending verdict. The completed report-only turn therefore does
not reach finishVerification and can remain verifying. Actual Codex completed-turn handling permits empty
content. The root-only cutoff continuation is not guaranteed for queue children.

Read the focused report at `_scratch/queue-resume-2026-10-21/phasea-nudge-output-review.md` in the root checkout.
Reproduce with a real tracker/nudge/flow regression, then fix the smallest complete lifecycle seam. Acceptance:
(1) a report-only nudged turn settles and consumes its pending verdict; (2) a genuine second completed turn
without a verdict is handled without stalling; (3) initial spawn-settling events still cannot finish an
unstarted turn; (4) background inhibitors and one-nudge bounds remain effective. Trace actual provider event
mapping and continuation behavior; do not require invented assistant prose or accept a pending verdict before
its turn has really finished. Preserve foreground execution, rerun affected/final gates and obtain another
fresh completion-gate review. The isolated probe is not a claim that a live incident was observed.

The assigned checker has now submitted a real round-1 FAIL with eight findings; the original item is fixing.
Read the exact preserved verdict at root `_scratch/queue-resume-2026-10-21/phasea-round1-actual-verdict.json`.
Use `receiving-code-review`: reproduce each concern, repair confirmed defects, and support any dispute with
concrete source and behavioral evidence. Preserve the Step 8 intent and investigate the prior rationale for
discarding all stale blocks; do not silently rewrite acceptance to obtain a PASS. The full-suite command exited
1 on a Local AI Guard timeout; that file's isolated passing rerun does not turn the full gate green. A current
successful full run remains necessary after corrections, without suppressing or weakening the unrelated test.

**Additional Step 4 finding — delayed completion crosses the nudge boundary (worker repair verified).** The first
report-only repair is necessary but not sufficient. A fresh source review found that InstanceCommunication
captures the old request count, then awaits output/evidence drain before publishing normalized complete.
Codex independently publishes idle after sendAppServer returns. That idle can settle the old turn, allowing
the verdict nudge to begin and publish new busy, before the old complete is released. The repaired tracker
accepts any complete after busy without a turn/request-count fence and can prematurely settle the new turn.
This is a source-proven admissible scheduling path, not a claimed live occurrence or end-to-end reproduction.

Read root `_scratch/queue-resume-2026-10-21/phasea-nudge-late-complete-review.md` and trace the actual provider,
communication and flow lifecycle before changing it. Add a failing regression with a held real communication
evidence drain, idle-first settlement, new nudge busy and release of the old completion. It must assert no
premature second outcome and then acceptance of the new turn's own completion/verdict. Fix completion ownership
or lifecycle serialization at the appropriate seam; do not merely ignore stale events before busy, because
the confirmed gap is after busy. Retain tool-only/empty completion, initial-spawn protection, background
inhibitors and one-nudge bounds. Recheck all original round-1 findings, rerun current gates and obtain a fresh
independent completion-gate review. Earlier green lifecycle tests do not cover this ordering.

**Prior repair: third assigned-verifier FAIL (dispositioned; latest FAIL below).** Resume this original retained item after its round-limit
park; do not create a duplicate. Read the complete machine verdict at root
`_scratch/queue-resume-2026-10-21/phasea-round3-full-verdict.json`; the queue detail lists only five of its six
findings. Apply `receiving-code-review`: reproduce confirmed behavior before fixing; support disputes with
source and behavioral evidence. Address all six; low confidence is neither proof nor permission to ignore.

1. Restore per-child SUCCESS/FAILED results in the visible all-children-completed transcript. Trace the actual
   formatter consuming `data.summaries`. Keep only newly included child IDs, delivery acknowledgement and the
   encoded payload bound; restoring the old unbounded array would regress Step 5. Add a real formatter/delivery
   regression and measure the whole payload if it now carries both message and structured summaries.
2. Trace `active-plan-documents.ts` through harvest/auto-integration and align its history/open-decisions rule
   with queue squash and the commit hook. Prove active files are refused on each affected surface and closed
   `_completed` variants remain allowed. Do not change the shared index or stage active lifecycle documents.
3. Reproduce identity mismatch versus operational Git failure (including timeout). Keep every failure safe:
   no commit/reset/spawn in an unproved checkout. Distinguish inability to inspect from a proved foreign folder;
   do not solve the wording concern by treating a failed probe as a valid checkout.
4. Check non-verifying Pause failure and restoreVerifier-throw paths for stale role IDs, snapshots and pending
   verdicts. Prove teardown and late-result behavior, then repair confirmed cleanup gaps without weakening guards.
5. Trace real loop/headless Codex invokers and persistent-loop usage delivery. Preserve actual job/run linkage
   where available and explicit unknown native metrics; never invent IDs/counts or substitute a trial key
   without proving it is the required identity. Add actual data-flow coverage for the intended Step 6 measurement.
6. Investigate the build-stamp dirty-flag concern against Step 2's intent. Preserve truthful detection of untracked
   production source/runtime assets. Do not hide source changes or rewrite acceptance just to remove a low-value
   docs-only label; a justified dispute is acceptable when the present behavior is the required truthful signal.

Rerun affected/static/build checks, obtain a genuinely fresh independent review of the entire updated retained
diff, and fix/review again until no actionable finding remains. The assigned queue verifier must then run its
current clean-state/full suite and report its actual tool verdict. Preserve every original open dependency.
Before any final verifier tool call, archive its raw command logs, actual exit receipts, review reports and seals
under the ROOT `_scratch/queue-resume-2026-10-21/` (evidence only), link them in the root history and record cleanup.
AIO removes the managed checkout after parking/landing. Exclude dependency trees and temporary source snapshots
from that archive; preserve the shared root dependencies and clean up only verifier-created temporary fixtures.
Do not use a stale gate file as proof of command progress or success; reconcile all command exits and locations.

**Prior repair: actual FAIL after the `verifier-r5` clean gate.** The original item is already fixing
through AIO; do not create another job. Read all four findings and actual gate exits in root
`_scratch/queue-resume-2026-10-21/phasea-round5-full-verdict.json`. Prior clean/static/full commands all passed;
new defects still require reproduction and repair, or a substantiated dispute under receiving-code-review.

1. Exercise spawnVerifier's StoppedByUser catch with restoreVerifier throwing a checkout/inspection error.
   It must reach a safe recoverable state with stopped IDs/roles cleared and the verification slot released,
   not remain verifying without a tracked checker. Cover the real item-flow transition/slot behavior.
2. Exercise a boot-recovery item's park failure. Recovery must continue for later items and report the first
   failure observably; it must not claim that the failed item recovered or silently abort the outer loop.
3. Reproduce overlapping all-children builds while the first delivery is pending. Keep pending delivery
   ownership separate from confirmed acknowledgement so successful overlapping prompts do not duplicate a
   child. Trace actual held/suppressed/redelivery/failure outcomes and parent cleanup; failed or discarded
   delivery must not permanently lose eligibility. Preserve new-only results and the whole encoded bound.
4. Exercise a transient inspection failure during verifier rollback with deliberately changed verifier fixture
   files, then Resume/recovery. Preserve a guarded rollback obligation until restoration succeeds, before any
   worker checkpoint can adopt unreverted checker edits. Clearing stopped roles is still required; neither
   a stale forever-owned snapshot nor deleting the only rollback anchor is a safe solution. Trace the actual
   checkpoint/reattach/persistence lifecycle before choosing a minimal design and test the resumed path.
   Cover both ordinary uncommitted checker edits and an improper checker commit, in the same process and a
   fresh/restarted flow. Include the negative case: legitimate uncommitted worker work without a pending
   verifier rollback must remain intact and must not be mistaken for unrestored checker data.

Keep existing safety and dispatch/native-write regressions. Freeze the corrected source, rerun affected and
static/build checks, obtain another genuinely fresh whole-retained-diff review, then let the assigned AIO
checker perform current clean/full gates and call its verdict tool. Use the registered checkout, preserve
root dependencies, archive all raw evidence in root before the tool call, and keep document_complete false.

**Prior repair: assigned-verifier FAIL at `8522d97b8` (repaired; latest findings below).**
Reproduction/raw evidence is in root `_scratch/queue-resume-2026-10-21/phasea-round6-verifier-evidence/`;
repairs and historical review results are in `phasea-round2-rollback-evidence/`.

1. Reproduce ordinary Git restoration errors, including index-lock failure, through actual verifier outcome,
   parking and run-hold paths. Every restoration failure must release stopped roles/verification slots and
   reach a safe recoverable state without checkpointing checker edits. Preserve both the in-memory baseline
   and a durable rollback obligation until restoration succeeds. Cover same-flow and JSON-persisted fresh-flow
   Resume with committed and uncommitted checker edits, and preserve legitimate worker edits without an obligation.
2. Reproduce a parked detail exceeding 8,000 characters. The persisted rollback obligation must survive the
   bound and restart; Resume must restore before reattachment/checkpoint. Do not merely weaken the length bound.
3. The fresh remediation review returned FAIL for a disappearing checker checkout. Read
   `phasea-round2-rollback-evidence/fresh-review.md` and its independent runnable probe. Preserve the worker
   baseline/obligation when the folder is absent; a null path is not successful restoration. Recover an
   identity-proven item checkout and restore before ordinary reattachment can advance checkpointCommit, or
   refuse safely. Cover parking, hold and recovery, same/fresh flow, improper checker commits and legitimate
   worker changes. Do not solve it by resetting or removing unrelated work.
   A different fresh review also returned FAIL: `phasea-round2-rollback-evidence/fresh-final-review.md`.
   A locked missing-checkout registration makes its release throw before restoration handling. Cover actual
   Git lock failure for Hold/Park and boot recovery, durable state after restart and Resume after operator
   unlock. Preserve the deliberate lock; do not force-remove it. Park safely, clear stopped IDs/slots and
   retain rollback before any reattachment/checkpoint.
4. Investigate the meaningful-stop native-process full-suite failure. Preserve the original failure and
   three isolated passing reruns plus the passing full rerun; substantiate a flake disposition or repair its
   cause without weakening production behavior or test expectations. The next fixed-tree verifier still owns
   current lockfile-exact clean installation, required initialization and all seven canonical gates.

The supplementary independent matrix at `rollback-matrix-independent/report.md` passed six inspection-error
and legitimate-worker cases. It is scoped evidence only, not coverage of ordinary Git errors or long details.
Obtain another genuinely fresh retained-diff review after fixes, then an actual assigned checker verdict.
Archive evidence in root before its verdict; keep all original requirements and document_complete false.

**Latest assigned-verifier FAIL at `10ae5af5b` (worker repairs below; independent acceptance pending).** Resume the original retained item after its
round-limit park. Read all five findings in root `_scratch/queue-resume-2026-10-21/phasea-round7-full-verdict.json`
and `phasea-round7-verifier-evidence/README.md`. Use receiving-code-review: reproduce, repair confirmed
behavior, or support any dispute with source and behavioral evidence. All gates passed; that does not
waive these findings. No duplicate job, manual integration, Land anyway, renamed completion or real-data write.

1. Reproduce actual locked-registration failure for a vanished landed checkout through finishCleanup and
   the coordinator pump. A release failure must not leave stale session IDs/pending cleanup that silently
   skips the whole run forever. Respect the Git lock, retain required cleanup/recovery evidence and prove
   subsequent items can progress safely; do not force-remove the lock or lose branch/worktree custody.
2. Reproduce cost provenance across a queue parent summary followed by direct adapter sends from real
   orchestrator-response/lifecycle replay or mode-change paths. A completed queue turn must not label later
   unrelated work plan-queue-parent/plan-queue. Bind/consume provenance at its actual dispatch/completion
   boundary, preserving queued/native input, request-count fences, delayed completion and overlapping-send
   regressions. Do not merely clear whichever newer turn happens to be current when an old completion arrives.
3. Reproduce checkout refusal before any checker has actually started. Do not claim checker restoration is
   pending when no checker could have edited anything. Keep foreign-folder refusal safe, while preserving
   genuine rollback obligations for started checkers, including cancelled spawn before ID publication,
   missing/locked checkout, partial rollback and persisted fresh-flow recovery.
4. Reproduce persistent loop app-server re-initialization/resume with historical cumulative token usage.
   Seed/bound the usage baseline so pre-resume history is not booked as new input/request count. Trace actual
   notification/init/begin ordering; preserve new-thread accounting, deltas, unavailable metrics, max-request
   measurement and real loop/job identity. Do not invent historical request counts or turn unknowns into zero.
5. Reproduce the generic-install first Claude per-turn cost row booked just before its first purpose record.
   Protect already-correct per-turn rows at that boundary without masking a broad range of genuinely cumulative
   history. Preserve the fingerprinted-install protection, provider separation, transactional backup/idempotency
   and unchanged migration checksums. Support the selected boundary with source/fixture evidence; no scripts
   against James's real database/settings.

Rerun affected and all static/build checks, freeze source and obtain another genuinely fresh whole-retained-diff
completion-gate review with repo-health-audit escalation. Fix/review until no actionable finding remains, then
let the assigned checker perform current clean-install/full canonical gates and its actual verdict. Archive all
raw receipts/reviews/seals in root before the verdict; preserve dependencies and keep document_complete false.

**Current checker recovery at `a656f3b58`.** The original main-run item remains the only prerequisite
in scope. A supported Pause interrupted the replacement after the first installed Claude checker ended
without a verdict; this is not a failing code verdict or plan completion. Read root
`_scratch/queue-resume-2026-10-21/phasea-checker-foreground-incident.json`,
`phasea-r8-checker-missing-verdict-paused.json` and `phasea-checker-dependency-recovery.json`.
The original supplied node_modules was restored before alternate checker starts. The interrupted fresh
dependency tree was preserved ignored, then AIO removed that old managed checkout when Grok failed and
parked the item. The current checkout was recreated by supported resume-item from a656f3b58; use its
current AIO-supplied dependencies. Paused replacement evidence remains in root phasea-paused-r9-evidence/.
Never copy dependency/source trees into the evidence archive.

The initial alternate Antigravity checker failed before doing verification. AIO selected the static
Gemini 3.5 Flash (Medium), absent from the authenticated live agy model list. The legacy gemini route
actually selects agy, not the standalone gemini CLI; do not treat their installation/auth as interchangeable.
The run was paused again, preserving source and the first errored counter. No global catalog/settings edit.

The SuasMimo checker reached the provider but was limited before doing verification; its reported reset
is 22 October 23:59:59 UTC and the fresh monitor cache shows plan/monthly allowance at 100%. It was
paused without accepting it. The one ComTechSpare startup also reached a provider limit before verification and was paused.
The Grok route authenticated and selected live grok-4.7, but native inference repeatedly returned HTTP429
and the installed queue parked verifier-unreliable after the second errored attempt. Monthly 0% was not
proof of short-term capacity. Keep that failure; do not retry unchanged or reset counters manually.
Only this run's checker route is now Cursor, model claude-opus-5-5-high, through supported set-routing.
Supported resume-item reopened the original branch at the worker handoff stage. There is no new code
finding: confirm the retained source seal and hand off for assigned verification; do not invent changes
or repeat old failures as fresh work. Any actual source edit still needs current checks and a new fresh review.
Cursor-agent live models lists this exact Claude Opus 5.5 High ID; its included usage cache is about
93.67%, so preserve normal provider quota/credit policies. This is a separate backend from Claude CLI
and has a different model family from the Codex worker. Neither cache nor startup is acceptance.
Resume this parked original item with supported resume-item after route validation; no duplicate.
Preserve the CodexSUAS worker and all other runs. Resume the run through AIO;
do not resume-item from awaiting-slot,
create a duplicate, manually integrate, reset the errored counter, or report a verdict as the parent.

Assigned checker: inspect the entire retained diff/current acceptance and the fresh PASS at root
`phasea-round3-remediation-evidence/fresh-session-review/report.md`; independently execute current clean
install/required initialization and all seven canonical gates in this exact registered managed checkout.
Do not reuse interrupted r8/r9 attempts or earlier green runs as current acceptance. Preserve supplied
dependencies; skip only the documented shared hook/global-ignore installers and initialize required native
dependencies explicitly. No extra checkout, Git-init snapshot, manual commit or weakened gate.

The assigned checker is itself a genuinely fresh, independent context which did not implement the work.
Perform its entire retained-diff audit directly; do not spawn helper/subagents or parallel model fan-out.
This avoids the observed background-wait failure and further provider throttling. It does not waive the
worker's already-preserved fresh review, any audit surface, clean install, full suite or actual verdict.

The recreated checkout's focused native-worker tests need compiled dist/main/cli/spawn-worker assets.
After clean install/initialization, run build:main before those tests. The resumed worker demonstrated three
missing-module failures before build, then unchanged native file 20/20 and full selection 1,292/1,292 PASS.
Evidence: root phasea-resumed-worker-a656f3b58/worker-report.md. This is setup ordering, not a test waiver.

Run and await commands in the foreground. Do not use run_in_background, shell backgrounding, Monitor,
ScheduleWakeup or end a turn to wait. If the native tool yields a running command, poll its supported
foreground-wait mechanism until the actual exit. Wait for every reviewer before ending. The installed
queue still lacks this branch's Step 4 protections. Archive exact raw logs, exits, reviews/seals and cleanup
receipts under ROOT `phasea-cursor-bc8c0f404-verifier-evidence/` before calling plan_queue_report_verdict.
Preserve the prior a656 Cursor evidence; do not overwrite earlier reports/receipts as if current. A genuine
PASS may use document_complete:false for code integration; FAIL must report all actionable findings and
then the same original item repairs them. Do not claim whole-plan completion or waive missing/failed gates.

## Moved from the plan on 8 December 2026: the Status text as it stood


On main: code only (hand-merged 7 Nov 2026, commit `1be60be5f`); the plan stays open for the items below.

OPEN in the supplied AIO checkout on `queue/2026-10-20-oct2-phasea-safety-43cf28`.
2 November resume: repair the assigned verifier's seven findings against the retained
checkpoint. All seven assigned findings and subsequent actionable repair-review findings
are implemented and worker-verified. Final affected queue checks, isolated hold recovery,
application/Electron and spec typechecks, lint, LOC/hints, generators/contracts and both
production builds pass. A genuinely fresh independent repair-source review returns
VERDICT: PASS without unresolved actionable findings. Evidence and exact limits are in
the 2 November as-built handoff below.

Next: assigned AIO verification of this uncommitted repair and the retained branch.
The assigned verifier owns clean installation, the full suite and whole-retained-diff
acceptance. All original conditional integrations, measurements, Step 14's explicit commit
boundary and existing live checks remain open. No application restart, real-data write,
manual integration or completion rename. `document_complete` remains false.


## Close-out, December 2026

Round written 8 December 2026 (job on a Plan Queue checkout cut from `84048cf40`). Measured against main at that commit. "Met" means the step's own yardstick holds on main; "met another way" means main reaches it by a different design, which stays; "not met" names what was missing and says whether this round built it. Test runs named here were run on the Windows PC through `npm run test:quiet` and passed.

### CO1. Steps 0 to 14 against main

- **Step 0 (room in two queue files; guard `_history`): met another way.** Main raised the two files' size ceilings instead of moving blocks (`scripts/check-ts-max-loc.*`: coordinator 863, item-flow 893; `npm run check:ts-max-loc` passes). The history guard is met: `ACTIVE_PLAN_DOCUMENT_PATTERN` lists `_history` and `-decisions-for-james` (`src/main/workspace/git/active-plan-pattern.ts:16`, pinned by `active-plan-pattern.spec.ts`), the global hook lists them too (`~/.config/git/hooks/plan-spec-guard.sh:16`), and the queue's landing lets only `_history_<hash>_completed.md` through (`plan-queue-squash.ts:156-157`).
- **Step 1 (cost-repair cutoff): met.** `cost-entries-a0-repair.ts:34` takes the earlier of the marker and the first per-turn Claude booking, `:52` skips Claude rows at or after it, `:125` falls back to the documented install start; `cost-entries-a0-repair.spec.ts` and `cost-purpose-history.spec.ts` pass. Its real-data "Done when" reading is the open LT-707 check (1.3) because this install ran the old repair first.
- **Step 2 (restart, About rows, one-off showCost): met.** Wired end to end, see the live-check file's 8 December section; `build-info.spec.ts` and `settings-migrations.show-cost.spec.ts` pass. Its checks 2.2 passes; 2.1, 2.3 and 2.4 wait there.
- **Step 3 (queue proves its own work folder): met another way for items 1 and 2, met for 3, built a test for 4.** Main proves identity through `assertQueueCheckout` (`plan-queue-orphan-checkout.ts:82`) called from checkpoint (`plan-queue-worktree.ts:251,310`), revert (`plan-queue-git.ts:75`), sync and landing (`plan-queue-landing.ts:90`, `plan-queue-squash.ts:82`), reattach, the spawn guard (`plan-queue-spawn-guard.ts:13`) and the reconciler; `plan-queue-checkout-identity.spec.ts` shows revert, restore, sync, landing and landing-restore refusing a foreign checkout and checkpoint, reattach and remove refusing a foreign repository. Item 3 (`GIT_CEILING_DIRECTORIES`) came in the hand merge (`git-env.ts`, `git-env.spec.ts`). Item 4: `WorktreeManager.createWorktree` already force-cleans a failed creation and deletes its branch (`worktree-manager.ts:210-215`), but its test mocked the cleanup. Added `worktree-manager.spec.ts` "leaves the root checkout, its branches and its work-folder list as they were when creation fails after git made the folder": a real-git failure after `worktree add` succeeded leaves no folder and the root's status, branch list and work-folder list identical. The stray `.worktrees/queue/2026-10-10-oct-phase4-tooltips-78d48c` no longer exists in the root checkout, so nothing to list.
- **Step 4 (checkers wait for their own background work): met.** The tracker holds a settle while `hasInhibitor` is true (`plan-queue-instance-tracker.ts:48-49,92,254`); two reminders (`plan-queue-verifier-reminder.ts:22`); `FOREGROUND_CHECK_RULE` in the worker and checker prompts (`plan-queue-prompts.ts:30,214,235`); `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` (`claude-env-pack.ts:112`) and `ScheduleWakeup` denied (`claude-cli-argv-builder.ts:360`); the unused nudge class is gone. Tracker and prompts specs pass. The weekly rate is live check 3.1.
- **Step 5 (queue stops waking the owning chat): items 1 and 3 met another way, item 2 and item 4 were not met and are now built.** Item 1: the child-completion handler returns before reporting any engine-owned session (`instance-child-completion-handler.ts:130-133`, `engine-ownership.ts`), so no `child_completed` and no all-children turn; main also skips the visible "Child completed" line and the close, which stays. Item 3: `postNote` and the "Send queue questions to" setting (`planQueueQuestionsDestination`, nine files) are on main; the messenger spec pins the default. Item 2: main listed only unreported children but had no length cap; built `child-completion-summary.ts` (about 8,000 characters, "N more results are stored and not listed here"), used by the handler and `notifyAllChildrenCompleted`, with `child-completion-summary.spec.ts` and a handler spec. Item 4 is CO3 below.
- **Step 6 (Codex machine work under 272K, measurable): items 3, 4, 5 met; item 1 was not met and is now built; item 2 dropped.** The cap and the key-only retry are on main (`codex-thread-policy.ts`, `codex-thread-requests.ts:60-62`, specs pass); the large-plan exemption is stamped by the queue (`plan-queue-item-flow.ts:333`, `plan-queue-checker-spawn.ts:61`, `plan-queue-triage.ts:168`); the effective window is shown (`codex-cli-adapter.ts:128`) and the session-policy log records `contextWindow`, `largeDocumentExempt` and `rejectedKeys` per thread. Main's usage receipts carried no request sizes at all (`requests: null` on all 4,811 real receipts), so the "Done when" line could not be read: see CO5.
- **Step 7 (pass rates in the Codex helper trial): partly met, remainder handed on.** `scripts/codex-helper-checker-pass-rates.ts` and its spec are on main and pass; the trial report (`scripts/codex-helper-trial-report.mjs`) does not call it. See CO6.
- **Step 8 (machine messages skip retrieval; late results): met.** Machine-written messages skip retrieval (`instance-input-contexts.ts:123`, origin passed from `instance-manager.ts`) and the later-turn reminder (`instance-manager.ts:1866-1869`); a late block is attached only to a person's next message (`instance-continuity-input-queue.ts:91`). Both named tests exist and pass: `instance-input-contexts.spec.ts` (lines 12 and 49) and `instance-manager-context-deadline.spec.ts`. Item 3's rules are on main (`turn-injection-policy.ts` and its spec). See CO7.
- **Step 9 (cancelled OpenCode compaction): met.** `opencode-acp-updates.ts:20,22`; `status-merge.spec.ts:57` has `cancelled`.
- **Step 10 (dead tooltip): met.** `AioTooltipDirective` imported and listed (`instance-list.component.ts:92,96`); `instance-list-tooltips.component.spec.ts` passes.
- **Step 11 (closing a session with helpers): met.** `childPolicy: 'orphan-children'` per call (`instance.schemas.ts:316`, `instance-termination.ts:338`); dialog and store specs and `instance-termination.spec.ts` pass; dialog and tooltip shown in the dev app on 16 Nov (live check 6.1 to 6.3); the Windows run waits.
- **Step 12 (Allow once means once): met.** `consumeOnHit` (`permission-manager.ts:176,612,1158`); `permission-manager.once.spec.ts` and `user-action-request.component.spec.ts` pass; no "next hour" text left in `src`.
- **Step 13 (phone label): met another way.** The label comes from the shared presenter and reads "waiting" (`mobile-gateway-push.ts:116`); `mobile-gateway-push.spec.ts` passes.
- **Step 14 (stop tracking mistaken plans): not met, by design.** It waits for a commit James asks for. Still tracked from `3be08c73a` in this checkout: `claude_oct-todo.md` and `docs/superpowers/plans/2026-09-19-agent-reachable-loop-resume_livetest.md` (2 of the original 71). Nothing in git's index was touched.

### Built this round

- **CO3.** Main recorded a turn the queue starts in the owning chat as plain `chat` spend, with no `internalSource` and no queue purpose (checked in `communication-completion-cost.ts` and `spend-purpose.ts`; 0 such rows in the real log). Built through main's own `onProviderInputDelivered` hook: `plan-queue-parent-send.ts` builds the send options for every queue message to a run's owner (messenger, parent notices, handover and the previous-owner note); on delivery it sets a tag in the new `src/main/instance/turn-cost-tag.ts`; the cost recorder reads the tag into the row's purpose `plan-queue-parent` and `internalSource` (`communication-completion-cost.ts`, `cost-attribution.ts`) and the turn's completion clears it (`instance-communication.ts`, one line). Tests: `instance-communication.turn-cost-tag.spec.ts` (tagged turn then ordinary turn, mid-turn usage, usage settling after completion, another session untouched) and a messenger spec. Known limit: the tag is in memory only and a turn that dies with no completion leaves it until the next completion on that session.
- **CO5.** Step 6's "Done when" was not measurable (all 4,811 receipts unmeasured), so the receipt was extended rather than adding the branch's separate log: `requests`, `maxRequestInput` and `windowCap` (`ephemeral-usage.ts`, `codex-ephemeral-usage.types.ts`, `codex-ephemeral-usage.schemas.ts`; new fields optional so older rows still read). Exec fallback and a thread with no sample report unmeasured, never zero. Test: `ephemeral-usage.requests.spec.ts`. The exact read-only query is in live check 5.2. Compatibility note: the receipt schema is strict, so a controller older than a remote worker running this code would refuse that worker's receipts; both run the same build in normal use.
- **CO1 Step 3 item 4 and Step 5 item 2** as above.

### Dropped (reason in one line each)

- **CO3, the branch's AsyncLocalStorage cost-provenance rewrite of message delivery:** main's delivery hook carries the same fact with a smaller change (above).
- **CO4, the branch's reorganising of the queue's code, landing-identity capture, failed/missing checkout cleanup, parking and prompt-context extractions, worktree-cleanup and worktree-manager changes, and its Pause and set-aside behaviour changes:** no behaviour of Step 3 is missing on main (CO1), main's layout and ceilings stay.
- **CO5, the branch's Codex usage log, its job and run ids:** main's receipts already carry `jobId` and `instanceId`; request sizes were added to them instead. **The K3.5 credit-check script (`codex-thread-credit-check.ts`):** the 10-thread probe returned no billing usage for any thread (live check 5.3), so it cannot settle the question yet; it stays a live check.
- **CO6, Step 7's remaining part:** handed to `docs/plans/2026-12-06-dec-02-close-the-trials_plan.md` (its Step 4, list item S5), which already shows pass rates beside the Codex rule. **The branch's trial-report rework (+600 lines), the K3.5 credit check, review and loop run ids:** dropped; that plan owns the report.
- **CO7, the branch's deferred-context rework of the instance manager, the child-completion summary class and the redelivery handlers:** Step 8's items and both named tests are met on main (CO1); the cap on the all-helpers prompt was built separately, small.
- **CO8, the branch's test and tooling changes:**
  - logger routing inside Vitest workers: not on main and not ported; the branch added it for `EnvironmentTeardownError` in two October full runs, none of the targeted runs this round (549 files in `src/main/plan-queue`, instance, cost and Codex areas) showed one, and no failing test asks for it.
  - process fixtures: already on main (`parsePidReceipt` in `src/tests/fixtures/process-fixture.ts`).
  - dependency compatibility: main compares the whole `package.json`; the branch narrowed it to dependency fields. A policy choice, main's stricter check stays; the spec passes.
  - SEA repeatability: main's spec has no skip for a Node without the SEA fuse. It passed on the Windows PC; not run on this Mac (not checked). Dropped as a convenience skip, not behaviour.
  - build stamp in `sync-dist`: met another way (`scripts/sync-dist.js` writes `build-info.json` with builtAt, branch, commit and dirty).
  - wait budgets in queue specs: dropped; the whole queue spec folder passed.
  - model constants: already on main (`OPUS_55` and `SONNET_55` in `provider.types.ts`).

### Checks run

- Targeted: `src/main/plan-queue`, `src/main/instance/instance-communication*`, `communication-completion-cost*`, `src/main/core/system`, `orchestration-handler*`, `instance-child-completion*`, `src/main/cli/adapters/codex`, `src/shared`: 549 files, 8,780 tests passed (exit 0). Plus the named Step specs: 50 files, 817 tests passed; `worktree-manager.spec.ts` 22 passed; tooling specs 8 files, 61 passed.
- `npm run typecheck` 0, `npm run typecheck:spec` 0, `npm run lint` 0, `npm run check:ts-max-loc` 0, `npm run build:main` 0. `generate:architecture` and `generate:ipc` produced no change.
- Not run: the full suite (the verifier's), `build:renderer` (no renderer file changed; renderer type-check passes), any packaged or dev app.

### Verifier round 1 (8 Dec 2026)

- Finding: the 8,000-character cap on the all-helpers prompt counted only name + summary, so long `conclusions` (sent in the same payload and serialised with `JSON.stringify`) could push the prompt past 8,000.
- Fix (`src/main/instance/child-completion-summary.ts`): each entry is now measured as its whole JSON form; an oversized first entry is cut summary-first, then conclusions, and tightened until the JSON really fits (escaping can lengthen text). Spec adds three cases: several long conclusions stop at the cap, one result with huge conclusions is cut to fit, JSON-escaped text still fits.
- Checks: `child-completion-summary.spec.ts`, `instance-child-completion-handler.spec.ts`, `orchestration-handler.spec.ts`: 74 passed (exit 0). `npm run typecheck` 0. eslint on the two changed files clean.

### Verifier round 2 (8 Dec 2026)

- Finding 1: the cap summed only the result entries, but the chat receives them inside `formatCommandResponse` (envelope, pretty-printed JSON with indentation, `totalChildren`, the report request). One oversized result gave an 8,000-character entry and an 8,482-character message.
- Fix: the message body now comes from one builder (`src/main/orchestration/all-children-completed-message.ts`), used both by `notifyAllChildrenCompleted` and by `capChildSummaries`, which measures the real `formatCommandResponse` text (including the "N more stored" and "others still running" wording) and keeps results until that text would pass 8,000. An oversized first result is cut summary-first, then conclusions, and tightened against the same measure. The handler passes `othersStillRunning` to the capper. Spec now measures the delivered text and has a case (a 7,700-character result) that fits bare but not wrapped.
- Finding 2: the earlier report had `deferred_checks: []` although the livetest file lists seven. Fix: all seven are listed in the new report under the titles in the file's "Deferred checks" list.
- Checks: `child-completion-summary.spec.ts`, `instance-child-completion-handler*.spec.ts`, `instance-child-completion-cached-wave.integration.spec.ts`, `orchestration-handler.spec.ts`: 80 passed (exit 0). `typecheck`, `typecheck:spec`, `lint`, `build:main`, `check:ts-max-loc`: exit 0.

### Verifier round 3 (8 Dec 2026)

- Finding: when one result is shown alone and cut to fit, only `summary` and `conclusions` were shortened. The helper's name comes from the model's `spawn_child` `name` (no length limit in `orchestration-protocol.ts`, used as `displayName` in `instance-manager.ts`), so a 9,000-character name gave a 9,597-character message.
- Fix (`src/main/instance/child-completion-summary.ts`): `cutToFit` first cuts a name over 200 characters to 200 plus "…", then measures the bare message with that name and gives the rest to summary and conclusions as before. The remaining field, `childId`, is an app-generated instance id, not model text.
- Spec: two new cases, a 9,000-character name (shown alone, cut, message under 8,000) and a long name, summary and conclusions that all need JSON escaping. Both fail with the name limit removed (checked by setting it to `Infinity`: 2 of 10 failed) and pass with it.
- Checks: `npm run test:quiet -- child-completion-summary.spec.ts instance-child-completion-handler.spec.ts instance-child-completion-cached-wave.integration.spec.ts`: 3 files, 40 tests passed (exit 0). `npm run checks -- typecheck, typecheck:spec, lint, check:ts-max-loc`: all exit 0 (Windows PC).

### Second checker, round 1 (8 Dec 2026)

- Finding: the queue cost tag was set by `onProviderInputDelivered` and cleared only by the adapter `complete` handler, so a queue turn that exited or was replaced before completing left the tag for the next ordinary turn.
- A second route to the same fault, found while fixing it: `onProviderInputDelivered` runs after the adapter's `sendInput` returns, and Gemini's `sendInputImpl` (`gemini-cli-adapter.ts:748`) awaits the whole response, so its `complete` (and the clear) came before the tag was set, and the tag then labelled the following turn.
- Fix: the tag is now a send option (`turnCostTag` on `InstanceSendInputOptions`, threaded by `InstanceManager.sendInput` and typed on `PlanQueueInstancePort`). `InstanceCommunicationManager.sendInput` commits it in `commitDispatch`, beside `committed = true`: every committed input sets the label or clears it, so the next turn never inherits one. The adapter exit handler (non-stale exits) also clears it. `planQueueParentSendOptions()` passes the tag and no longer takes the parent id; `tagTurnCost` became `setTurnCostTag(id, tag | undefined)`.
- Known limit, accepted: a queue turn that is resent through a new `sendInput` (auth-repair resend) or that the user steers mid-turn is costed as chat from that point. Overflow retries reuse the original dispatch and keep the label. Both are rare and fall back to the pre-change label rather than mislabel ordinary work.
- Spec (`instance-communication.turn-cost-tag.spec.ts`), three new cases through the real `sendInput`: a provider that completes before its send returns (Gemini-like) keeps the queue label on that turn and not the next; a queue turn with no completion is replaced by the next ordinary send; an exit clears it. With the exit clear removed and commit only setting (never clearing), the last two fail (2 of 7). `plan-queue-parent-messenger.spec.ts` and `plan-queue-handover.spec.ts` now expect the `turnCostTag` option instead of the delivery hook.
- Checks: `npm run test:quiet --` turn-cost-tag, parent-messenger, handover, parent, `instance-manager.send-input`, `instance-communication-cancellation`, `instance-communication-attachment-boundary`, `communication-completion-cost` specs: 8 files, 160 tests passed (exit 0). `npm run checks -- typecheck, typecheck:spec, lint, check:ts-max-loc, build:main`: all exit 0 (Windows PC). The first run failed `check:ts-max-loc` by one line in `instance-manager.ts`; the new option was folded onto an existing line.



- [x] Step 7: companion report ships with its Phase-1 row contract tested (both writer eras, the parity-flip hazard excluded by level, verdict-only counting, non-policy rows ignored; wrong-polarity mutation fails 5/7, reverted). The report wiring is done: `codex-helper-trial-report.mjs`/`.d.mts` adopted verbatim from the Phase 1 branch tip `6af92678b`, `verdict_json` added to the report's plan-queue SELECT, the ported `summarizeCheckerPassRates` called on the comparison's window slice (items settled at/after `--until` excluded exactly as `aggregatePlanQueue`'s settledAfterWindow rule; a still-active row last written at/after `--until` keeps its place but withholds its verdict — unknown, never a pass — because the post-cutoff write may be the post-cutoff verdict itself (round-3 repair, real-CLI fixing/landing cases pinned); rows without usable timestamps are never dropped and bucket by verdict; RED/GREEN e2e pins the boundary) with every in-window policy row of BOTH writer eras (production's numeric-`at`/hashed-key records included — the arm aggregates' pre-existing-thread filter stays with the arm aggregates; `parsePolicyLog` matches the companion's date-named files and recordType handling) and published beside the per-arm plan-queue aggregate with the coverage note; parity pinned to the companion and end-to-end CLI wiring tested (4/4; wrong-polarity mutation fails 4/4, reverted), with real-CLI coverage for current-writer and mixed-era records. Phase 1's landing must keep the pass-rate section when it reconciles the add/add on the report. Week-long comparison remains pending in the live-test document and no premature settings migration was made.
- [x] Step 8: machine retrieval/reminders skipped; a late result may serve only the immediately following human input, and any machine input invalidates even unresolved retrieval. The short-message/code-index policy comparison is recorded in Step 8 against the Phase 3 branch (rules cover the carrier; wrapper-token and unparseable-entry caveats noted); re-confirm there if either file changes at landing.
- [x] Step 9: cancelled OpenCode compaction finishes its row.
- [x] Step 10: real unread-dot tooltip directive rendered and verified.
- [x] Step 11: helper-aware choices, per-call child policy, loaded-idle-empty-session bypass with restored/active/loop/queue protection and a rewritten source guard; retained helper visibility and tooltip counts.
- [x] Step 12 code: once grants keyed to the approved request and consumed on one recheck; distinct identical calls ask again; duplicate-resource batch grants and session rules retained; misleading hour copy removed. Resume correction passed a different fresh code-handoff review.
- [x] Step 13: desktop push labels distinguish waiting for input from permission.
- [x] Step 14 preparation: active tracked paths listed in history (70 initially; revalidated 24 October at 69 after one path completed elsewhere, and 25 October at 66 after three more were renamed `_completed` elsewhere); no index writes. Actual untracking remains tied to James asking for the commit.
- [x] Resumed `a656f3b58` handoff revalidated without source changes: all 170 reviewed hashes match; fresh post-build 105-file/1,292-test replay and all static/build/generator/contract gates pass. Native-worker tests require `build:main` after runtime cleanup. Initial failures remain archived. Report/seal/receipts precede cleanup; supplied dependencies and two baseline caches retained. Exact statuses for every step are in the [current report](../../_scratch/queue-resume-2026-10-21/phasea-resumed-worker-a656f3b58/worker-report.md). This does not close the pending assigned verification or requirements below.

No standalone spec was linked. The root history records implementation decisions, RED/GREEN evidence, command receipts,
trial/credit aggregates, the candidate-path list and the reproduced LT-707 defect. All live-only checks are owned by the
[separate live-test document](2026-10-20-oct2-phaseA-safety-and-truth_livetest.md). Step 7's report wiring is implemented
(adopted from the Phase 1 branch with the reconciliation recorded); its week-long comparison stays a live requirement,
not a passed check.


   Resume and the complete `LandingCheckoutRestoreError` message. File/index/ref snapshots and
   stopped-session assertions remain unchanged. Persisted identity proof is intentional; user-facing
   display continues to use the existing plain-language formatter.
2. **Investigated: broader timing failures.** The current two-worker replay covered every file named
   in the timeout finding plus the repair boundaries: 12 files, 365 passed and one timed-out
   `plan-queue-run-hold.spec.ts` case (`restart=true, committed=false`, about 5,510 ms), exit 1.
   Coordinator, Git and pause-landing cases passed. The fresh independent one-worker replay passes
   all 130 tests, including all four real-lock/restart cases; that case took about 4,056 ms. Neither
   timeouts nor assertions were changed. The differing outcomes do not establish a cause, replace
   the failed replay, or certify full-suite acceptance. Both raw outcomes are retained for the
   assigned verifier.
3. **Safety disposition verified: keep partly removed folders.** A real permission-denied Git
   experiment and an executable manager regression confirm Git can delete its own `.git` pointer
   and registration before failing to remove the remaining files. Once ownership proof is gone,
   the recursive fallback must refuse. The new regression verifies surviving file contents and
   branch, retained manager session, no success event and no recursive fallback. It ran here with
   no skip. Re-enabling deletion from stale proof would violate the no-lost-work rule; no deletion
   authority was relaxed. Windows/root environments retain the existing permission-fixture guard.
4. **Fixed: queued removal-result proof survives parking.** `parkQueueItem` feeds a refused removal's
   detail through `retainRefusalProof` before its bounded final transition and records the work-folder
   failure. The new RED/GREEN regression keeps the leading original-registration marker and proves
   a fresh flow refuses Resume after the folder changes to a foreign branch, without spawning work.
5. **Fixed: positive permission hint check.** The permission-card spec requires
   `Allows this command once.` while keeping the deny-call scope assertions. Removing the hint can
   no longer satisfy this regression.
6. **Fixed: restoration card.** Persistent Restore/Undo buttons retain keyboard focus during
   confirmation and completion; Cancel returns focus to the initiating button. Undo now requires
   confirmation stating its effect on recorded costs. Busy handlers reject repeated activation,
   and unavailable Restore remains focusable with its preview explanation. The card hides when
   no backup rows exist and there is no outcome to report. Clean backed-up histories keep Undo
   available. Angular fixture DOM regressions reproduce the three UI defects RED and pass GREEN.
   Changed-line screen-and-wording review: All clear.

Verification: application typecheck, spec typecheck, lint, LOC, UI hints, main build, renderer build
and architecture verification all exit 0. Renderer build reports the initial-bundle budget warning
(1.65 MB versus 1.00 MB); no budget was changed. Independent `task-completion-gate` repair review:
**VERDICT: PASS**, no actionable findings in the seven-file repair diff, six files / 130 tests pass,
zero skips. The separate broader replay's exit 1 remains explicit above. Full suite and clean-install acceptance are reserved for the assigned queue verifier under the existing worker instructions.
No installed app, browser, real cost database or live screen-reader session was exercised: these checks
use disposable Git repositories, fixture databases and Angular's rendered test DOM, per the plan's
headless-only worker boundary. Existing live checks remain in the linked live-test document.

Report, independent review, source seal, raw RED/GREEN/replay logs and actual command receipts are
archived at ROOT `_scratch/queue-resume-2026-11-02/phasea-round2-repairs/`. Cleanup receipts distinguish
new build/cache files removed after verification from pre-existing output and retained dependencies.
Plan filename stays active; no commit, stage, branch/worktree change, manual integration or
`_completed` rename was performed. No whole-plan completion is claimed.

> Plan Queue parked work: `queue/2026-10-20-oct2-phasea-safety-43cf28` — 4 commit(s), reason: land-blocked.
