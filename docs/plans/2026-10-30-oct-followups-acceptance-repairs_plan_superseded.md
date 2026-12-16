> **Superseded, 26 November 2026 (James agreed).** Task 2 (the eight default Queue checks) is done on main (`check:ui-hints` in the default gates, `plan-queue-default-gates.spec.ts`). Task 3 (wording for the passed-audit no-change hold) describes a bug that cannot happen on current main: main uses a boolean `mergeHeld` and the no-change path stages no hold. Task 1 (form-field names guard and opaque-control ratchet) was not wanted enough to rebuild: the parser reports 129 unnamed fields, many likely false alarms, and the saved attempt is 364 commits behind main and conflicts in 11 files. The saved branch `queue/2026-10-30-oct-followups-accep-f4980d` is kept for 30 days after the job was discarded and can be restored with `restore-discarded`. If screen-reader labels are wanted later, write one small fresh plan for that alone.

# October follow-ups: repair confirmed acceptance gaps

On main: no (work is on queue branches; its Status below says in progress).

> **For agentic workers:** Use `superpowers:executing-plans` in the AIO-supplied checkout. Use fresh independent reviewers for acceptance. AIO owns checkpoints, integration, completion renames and cleanup; workers must not stage, commit, merge, switch branches or create worktrees.

**Status:** IN PROGRESS, updated 4 November 2026. Tenth fresh review confirmed a new false pass: the hidden-input exception also made an empty hidden input appear to supply readable label text to another field. The own-field exemption and name-supplier role must be separated. First seven canonical commands passed; full tests never started on that rejected candidate. Final correction, full verification and a new independent PASS remain required. This ROOT plan remains active/untracked; no staging, commits, branch/worktree operation or completed rename is authorised.

**Goal:** Finish three existing requirements: a reliable shared form-field naming guard with the original opaque-control ratchet, all eight default Queue verification commands, and truthful wording for a passed-audit no-change review hold.

**Architecture:** Keep the Angular template parser and collected template facts as the source of truth. Share field-name association semantics with the existing ESLint Angular AST adapter; remove the separate HTML regex reader. Repair the existing Queue default and end-card classification without changing account choices, merge permission or running-run settings.

**Tech stack:** Existing TypeScript, Angular compiler/template tooling, CommonJS ESLint plugin and Vitest. No new dependency.

**Requirements reference:** Original October follow-ups plan, parts 7f and 3g, plus the repository's canonical verification checklist. Read `docs/plans/2026-10-11-oct-followups_plan.md`, or its `_plan_completed.md` successor if AIO has renamed it, and the corresponding history/live-check documents. These are existing accepted requirements, not a new spec or a request to repeat the whole earlier plan. There is no separately linked spec for this remediation.

## Prerequisite and boundaries

- [ ] Reconstruct only missing prerequisite pieces directly required by these three repairs in the supplied checkout. The resumed instruction to fix every verifier finding supersedes the earlier stop-and-wait prerequisite for this bounded work. Use the existing AST reader and merge/persistence paths; checkpoint `25343957a26dc5355ffd799cbd00e64281d00129` is read-only reference evidence. Do not import an owned branch, recreate unrelated October follow-ups, or perform AIO lifecycle operations. No claim is made that the earlier checkpoint has landed.
- Preserve all unrelated source, user edits, existing live-test evidence and the original plan's requirements. Do not edit a `_completed` document. Record this remediation's as-built evidence here while this file remains active.
- Before changing code, read whole affected files, callers, types and tests. Before renderer or visible-diagnostic edits read `docs/screen-and-wording-guide.md`, `docs/angular-conventions.md` and `docs/architecture.md`. Apply the guide's review requirements.
- Reproduce first. Verify the real parser/CLI/formatter behavior before updating expected behavior in tests. No test weakening, skipped checks, blanket exemptions, fresh debt for genuinely unnamed fields or arbitrary acceptance of an earlier PASS.
- No browser is needed for the synthetic parser, CLI or formatter checks. Any real browser work must preflight Browser Gateway and target `windows-pc`; no Mac fallback without James's explicit permission. Genuine existing provider/installed-app/human checks remain open with their original evidence. Anything runnable through local tests, CLI or seeded runtime must be verified in-loop.

## Confirmed evidence and review focus

The fresh review used the actual candidate utility and `scripts/ui-hints/template-facts.ts` with harmless in-memory templates. A normal for/id pair returned zero unnamed fields in both readers. The following mismatches reproduced with exit 0:

| Synthetic template | Regex unnamed | Angular-facts unnamed | Defect |
| --- | ---: | ---: | --- |
| `<label for="q">Search</label><input data-id="q">` | 0 | 1 | `data-id` is treated as `id` |
| `<input aria-label="">` | 0 | 1 | Empty label falsely accepted |
| `<input data-aria-label="Search">` | 0 | 1 | Unrelated attribute falsely accepted |
| `<!-- <label> --> <input>` | 0 | 1 | Comment changes label nesting |
| `<input [attr.data-check]="x > y" aria-label="Search">` | 1 | 0 | Quoted greater-than truncates tag |

The existing field-name spec passed all five tests despite these defects. The canonical `analyze(process.cwd())` reported `unnamedFields: 23`, while that spec asserted zero through the regex reader. **These 23 are not 23 confirmed runtime accessibility violations:** the current parser misses some valid bound for/id and wrapping-label names. Reconcile each case against actual template semantics before changing markup or activating the guard.

The original 7f change explicitly requires the Phase 4 reader/record logic, promotion of the zero count to the guard and lint plugin, and an opaque-control growth ratchet. The existing parser count is report-only; neither the new field rule nor the opaque ratchet is wired into `scripts/ui-hints/rules.ts`/`types.ts` or the ESLint plugin.

Two further executing-path defects were confirmed:

- `packages/contracts/src/schemas/plan-queue.schemas.ts` labels `CANONICAL_GATES` as the AGENTS checklist but omits `npm run check:ui-hints`. Defaults flow through Queue tool operations into the run snapshot and the verifier prompt. The current run and its recorded PASS both contain seven commands.
- With a synthetic final audit that returns `passed`, the actual `handleVerifiedNoChangeReviewDrivenCompletion` sets `mergeHoldKind: 'final-audit-blocked'`. The actual `describeLoopEnd` then says the final check needs sign-off. `loop-coordinator.ts` calls this helper, and `loop-control.component.ts` passes the saved kind to the formatter. The review hold is correct; its explanation is false for a passed audit.

Review especially: real versus fake attribute names; quoted attribute content/comments; valid static/bound labels and control-flow/inline templates; a deliberately unnamed field reaching both real checks; and the distinction between a genuine audit review requirement and a passed-audit no-change handoff. Every class is pinned below.

## Task 1: Use one field-name analysis, then enforce the original guard and ratchet

**Files to read/change:**

- `scripts/ui-hints/template-facts.ts`, `template-sources.ts`, `analyze.ts`, `types.ts`, `rules.ts`, `baseline.ts`, `baseline.json`, `cli.ts`, `lint-link.ts` and `eslint-rules/ui-hints.js`, `eslint.config.js`.
- Remove `src/renderer/app/shared/utils/form-field-accessible-names.ts` after replacing every caller. Replace/move its useful regression coverage from `form-field-accessible-names.spec.ts` into the canonical parser/guard tests; do not keep a second whole-tree HTML walker.
- Existing tests: `scripts/__tests__/ui-hints-facts.spec.ts`, `ui-hints-measurement.spec.ts`, `ui-hints-rules.spec.ts`, `ui-hints-ratchet.spec.ts`, `ui-hints-baseline.spec.ts`, `ui-hints-lint-link.spec.ts`, `eslint-ui-hints.spec.ts` and shared `ui-hints-fixtures.ts`.
- If a shared semantic module is needed for the CommonJS lint adapter, put the pure field-name association implementation in `scripts/ui-hints/form-field-names.js` with a matching `.d.ts`; both adapters consume it. No second HTML parser, runtime TS loader or lint subprocess.

**Interfaces:** Preserve `parseFacts(source, files?, copy?)` and `analyze(root, reasons?)` as the canonical APIs. Both audit/guard output and ESLint must use the same field-name association decisions, with thin AST projections only. Existing `ElementFact` fields stay typed. Keep one predicate for the existing `analysis.counts.opaque` definition and use it for both measurement and the ratchet.

- [ ] Run the existing field-name and UI-fact tests before edits. Add failing canonical fixtures for every mismatch above, both field and label attribute spelling, empty/whitespace names, a label comment, quoted `>` content, a valid single-quoted attribute, real static for/id, matching bound `[id]`/`[attr.for]`, a wrapping label with nested readable content and an actually unnamed field. Cover both inline and external templates and Angular control-flow regions. An input whose actual type is hidden must not be reported as a screen-reader field.
- [ ] Reproduce the semantic failures through the current utility, then implement the field-name semantics on real Angular AST facts. Attribute spelling must be exact. Comments must never supply labels. A label's meaningful accessible text/attribute and static or bound association must be represented without parsing raw tag text. Bound expression matching must preserve quoted text rather than deleting whitespace inside string literals.
- [ ] Re-run canonical analysis, enumerate its apparent unnamed fields and classify all 23 observed cases against the actual templates. Enhance the reader for legitimate parser omissions; repair only fields that really lack a name. Read each affected component/template and its tests before editing. Preserve genuine names and existing wording. Do not add meaningless labels, claim all 23 are violations, baseline them away or replace the AST reader with regex.
- [ ] Make the real counter reach zero, then promote it to a strict guard. The documented `npm run check:ui-hints` path must fail for a genuinely unnamed field with source file and line, and succeed after that field receives a real name. The field-name debt must remain zero; neither a new baseline entry nor an exemption may silently permit a genuine unnamed field.
- [ ] Add the corresponding enabled form-field rule to the existing ESLint plugin/config and its linkage check. Reuse the canonical association semantics through a shared pure helper if needed. Extend the shared fixture parity tests so ESLint and the canonical reader agree for all proven boundaries, including inline virtual HTML source locations. Remove the old regex reader and update every internal caller in the same change.
- [ ] Implement the original opaque-control growth ratchet using the current canonical opaque predicate and the existing per-owner record mechanism. Record the actual existing opaque inventory once, without pretending it is zero; a new opaque control/increased count must fail the real guard. Preserve legitimate recorded controls, require normal record tightening on a decrease and verify that moving unrelated debt cannot hide growth. Do not blanket-exempt opaque controls or introduce a new product policy for their runtime behavior.
- [ ] Exercise `runCheck` on a disposable tiny fixture tree containing an unnamed input: prove the real guard fails before giving it a name and passes afterwards. Exercise the real ESLint config on the same inline/external cases. Add a second opaque fixture and prove the real growth guard fails. Keep all existing tooltip, naming, wording-ledger and baseline integrity checks; no changes to their thresholds to manufacture green output.
- [ ] Run `rtk npm run test:quiet -- scripts/__tests__/ui-hints-facts.spec.ts scripts/__tests__/ui-hints-measurement.spec.ts scripts/__tests__/ui-hints-rules.spec.ts scripts/__tests__/ui-hints-ratchet.spec.ts scripts/__tests__/ui-hints-baseline.spec.ts scripts/__tests__/ui-hints-lint-link.spec.ts scripts/__tests__/eslint-ui-hints.spec.ts`, then `rtk npm run check:ui-hints` and `rtk npm run lint`. Record raw results and the final canonical counts. The synthetic invalid fixtures must be outside the real renderer tree and removed after verification.

## Task 2: Restore the missing default Queue verification command

**Files:** `packages/contracts/src/schemas/plan-queue.schemas.ts`, `packages/contracts/src/schemas/__tests__/plan-queue.schemas.spec.ts`, `src/main/plan-queue/plan-queue-tool-operations.spec.ts` and `plan-queue-coordinator.spec.ts`; read `src/main/plan-queue/plan-queue-tool-operations.ts`, `plan-queue-coordinator.ts`, `plan-queue-item-flow.ts` and verifier prompt construction to trace the actual default path.

**Interfaces:** `DEFAULT_PLAN_QUEUE_CONFIG.plans.verifierGates` remains the ordered default array, snapshotted when a run starts. Explicit caller overrides, including `[]`, keep their existing meaning. Already persisted runs retain their saved configuration; agents must never rewrite their database rows.

- [x] Add a failing lifecycle regression showing that a no-override new plan run snapshots all eight AGENTS commands below and passes them into the actual verification prompt/enforcement path, including `npm run check:ui-hints` between the LOC check and the main build. Do not add a standalone assertion that merely mirrors the default constant.
- [x] Add the missing command to `CANONICAL_GATES`, without changing live-test defaults or inventing other checks. Preserve the npm `typecheck:spec` heap wrapper.
- [x] Extend the same meaningful coordinator/contract coverage to show that an explicit override is preserved, and that an existing persisted seven-command snapshot is not mutated by a default change. Reuse existing fixtures; do not mock away gate enforcement.
- [x] Run `rtk npm run test:quiet -- packages/contracts/src/schemas/__tests__/plan-queue.schemas.spec.ts src/main/plan-queue/plan-queue-tool-operations.spec.ts src/main/plan-queue/plan-queue-coordinator.spec.ts` and inspect the executing start-to-prompt path. A source constant existing on disk is insufficient proof that new runs receive it. Old runs still needing the omitted check must receive separately attributed execution evidence from their coordinator, rather than a retroactive claim that their recorded verifier ran it.

## Task 3: Keep the no-change review hold, give it a truthful explanation

**Files:** `src/main/orchestration/loop-final-audit-blocked-completion.ts`, its `.spec.ts`, `loop-merge-hold.ts` and its tests; `src/shared/loop/loop-end-wording.ts` and `.spec.ts`. Read the actual caller in `loop-coordinator.ts` and the renderer consumers in `loop-control.component.ts` and `loop-past-runs-panel.component.ts`.

**Interfaces:** `handleVerifiedNoChangeReviewDrivenCompletion` must still stop in `completed-needs-review`, retain work on its branch, and require the existing operator action. `describeLoopEnd` must describe the real reason. Genuine failed-audit and audit-needs-review behavior must keep their present safety behavior.

- [ ] Reproduce the actual helper with a harmless synthetic `runLoopFinalAudit` result of `passed`, then pass its saved hold to the actual formatter. Add a failing regression showing that the resulting card wrongly says the final check needs sign-off.
- [ ] Assign a truthful existing review reason/kind to the passed-audit repeated/no-change handoff if one exists. If none exists, add the smallest correctly named persisted value and update all internal callers/types/tests together. Because old saved runs outlive this code, retain a compatible interpretation of their old values; never reinterpret a genuine `final-audit-blocked` record as a successful audit.
- [ ] Cover the passed-audit no-change handoff, genuine `needs-review`, failed gate audit and restored historical record. In all applicable review-hold cases assert that the hold stays set, no automatic merge is enabled and the terminal status/operator requirement are unchanged. Assert the passed-audit case does not claim its final check is blocked. Verify both current and past-run wording routes use the same truthful result.
- [ ] Run `rtk npm run test:quiet -- src/main/orchestration/loop-final-audit-blocked-completion.spec.ts src/main/orchestration/loop-merge-hold.spec.ts src/shared/loop/loop-end-wording.spec.ts`. Confirm the main caller-to-saved-evidence-to-renderer path by reading it; no live provider run is needed to prove this classification repair.

## Final acceptance and evidence

- [ ] After the focused repairs pass, run all eight canonical commands on the final combined candidate, in this order. Keep full logs locally, concise results in the report and each command's real exit status. Do not substitute the worker's earlier seven-command PASS.

```bash
rtk proxy npx tsc --noEmit
rtk npm run typecheck:spec
rtk npm run lint
rtk npm run check:ts-max-loc
rtk npm run check:ui-hints
rtk npm run build:main
rtk npm run build:renderer
rtk npm run test:quiet
```

- [ ] Obtain a genuinely fresh `task-completion-gate` review covering the final diff, acceptance mapping, test integrity, dependencies, security, async/state, performance, UI/accessibility and persisted-state behavior. Run any deeper review escalation required by that skill. Fix every actionable finding and repeat with a new reviewer until there are none. A PASS carrying an unresolved acceptance defect does not close this plan.
- [ ] Record reproducible synthetic probes, final source identity, command receipts and which runtime/UI paths were checked. Existing genuine live checks remain explicit and unclaimed; do not defer local tests, parser/CLI behavior or the false end-card reproduction. No new live deferral is needed for these repairs.
- [ ] Hand the verified work to AIO for its managed checkpoint, integration and document lifecycle. Keep this plan untracked and active until all required items above are implemented and verified. Only then may AIO update its as-built status and rename it `_plan_completed.md`. No worker performs manual staging, commits, merges, branch/worktree changes, deployment or account/settings changes.

## Observations deliberately outside this remediation

The earlier verifier also mentioned RTK preview retries, synchronous disk scanning, retirement partial failures, trace-worker fallback, live-check deferrals and historical authority wording. The bounded fresh investigation did not establish a further reproducible acceptance defect for those notes. In particular, refusing a changed RTK preview is explicitly required and fails closed; the proposed scan-stall duration was not measured; retirement source ordering alone did not establish lost work or an approved atomicity requirement. These observations are not silently marked fixed or used to expand this plan. Existing unanswered human decisions and unverified live checks remain open in their owning documents.

## Historical worker preflight report, 30 October 2026

**Result: prerequisite blocked, not ready for acceptance verification.** This checkout is at `507d1592dd9417258ce6aaf1241fbe5d3a5f536e` on the supplied AIO branch. The prerequisite checkpoint `25343957a26dc5355ffd799cbd00e64281d00129` exists locally, but is not an ancestor of this checkout. More decisively, the required `src/renderer/app/shared/utils/form-field-accessible-names.ts` and its spec are absent from this checkout's tracked tree, whereas both exist at that checkpoint. The current `loop-final-audit-blocked-completion.ts` also lacks the checkpoint's `stageMergeHold` import and calls, including the call that Task 3 is intended to repair. This is missing prerequisite source, rather than an unexplained test or environment failure.

The plan's first prerequisite explicitly requires reporting this condition and letting the coordinator recover it through AIO. Accordingly, no source was changed, no owned branch was imported, and no branch/worktree lifecycle operation was performed. Tasks 1, 2 and 3 all remain open. There is no separate linked spec. No test, lint, typecheck, build, independent acceptance review or synthetic post-repair verification was run, because implementation stopped at the required prerequisite check. No live-test deferral was created: this requires coordinator recovery, not a human/provider/app test.

### Command receipts

All commands ran from the supplied worktree unless an explicit `-C` path appears. Exit statuses below are the underlying commands' statuses reported by the command tool.

| Command | Exit | Observed result |
| --- | ---: | --- |
| `rtk git status --short` | 0 | Clean worktree before investigation. |
| `rtk proxy git rev-parse HEAD` | 0 | `507d1592dd9417258ce6aaf1241fbe5d3a5f536e`. |
| `rtk proxy git cat-file -t 25343957a26dc5355ffd799cbd00e64281d00129` | 0 | `commit`; the recorded prerequisite object is available for read-only comparison. |
| `rtk proxy git merge-base --is-ancestor 25343957a26dc5355ffd799cbd00e64281d00129 HEAD` | 1 | Prerequisite checkpoint is not an ancestor. |
| `rtk proxy git ls-tree -r --name-only HEAD -- src/renderer/app/shared/utils/form-field-accessible-names.ts src/renderer/app/shared/utils/form-field-accessible-names.spec.ts` | 0 | No entries: both required source files are absent. |
| `rtk proxy git ls-tree -r --name-only 25343957a26dc5355ffd799cbd00e64281d00129 src/renderer/app/shared/utils` | 0 | Contains both required field-name files. |
| `rtk proxy cat src/main/orchestration/loop-final-audit-blocked-completion.ts` | 0 | Read entire current helper; no `stageMergeHold` import/call. |
| `rtk proxy git show 25343957a26dc5355ffd799cbd00e64281d00129:src/main/orchestration/loop-final-audit-blocked-completion.ts` | 0 | Read entire prerequisite helper; its no-change completion calls `stageMergeHold(state, 'final-audit-blocked')`. |
| `rtk proxy git -C /Users/suas/work/orchestrat0r/ai-orchestrator status --short --untracked-files=all -- docs/plans/2026-10-30-oct-followups-acceptance-repairs_plan.md` | 0 | `?? docs/plans/2026-10-30-oct-followups-acceptance-repairs_plan.md`; plan remains untracked in the root checkout. |

**Handoff seal:** investigation-only handoff. All implementation and acceptance items remain unchecked; no PASS or completion is claimed. AIO must recover the landed October follow-ups prerequisite into the managed candidate before restarting this plan. No database cluster, browser, compile cache, dependency install, copied checkout or background process was created, so there is no worker runtime to remove. The only intentional write is this report and status update in the original root-checkout plan.

## Resumed worker findings and as-built report, 31 October 2026

**Result: 1 of 3 repairs implemented and checked; whole-plan acceptance remains blocked.** This resume started at `fbda81db27cda241adc8b7be07769693832f413c`, merge-base `507d1592dd9417258ce6aaf1241fbe5d3a5f536e`. The existing Task 2 implementation and tests were already in the coordinator checkpoint; this resume did not recreate them. There is no separate linked spec.

### Findings and actual status

| Round-2 finding | Actual result |
| --- | --- |
| 1: Task 1 guard, shared naming and opaque ratchet absent | Confirmed, still open. The prerequisite field-name utility/spec are absent. The existing AST audit reports 138 unnamed fields and one opaque control in 318 templates in this checkout, rather than the earlier candidate's 23. These are parser counts, not a claim of 138 confirmed runtime accessibility violations. No zero count, strict field rule, shared adapter or opaque ratchet is claimed. |
| 2: Task 3 truthful saved review-hold classification absent | Confirmed, still open. `loop-merge-hold.ts` is absent and `handleVerifiedNoChangeReviewDrivenCompletion` has no `stageMergeHold` call; the current formatter accepts only `mergeHeld`, not the prerequisite's saved kind. Changing wording alone would not preserve the required hold behavior. |
| 3: Plan stale and incomplete | Corrected the status and acceptance mapping in this canonical ROOT document. The previous worker had copied and edited an active plan inside the worktree instead of editing this original; removed that erroneous tracked duplicate. This root document remains untracked and active. No completion or whole-plan PASS is claimed. |
| 4: Task 2 override/historical-snapshot coverage allegedly missing | Disproved by reading and executing the existing regression. `plan-queue-default-gates.spec.ts:119` checks ordered defaults in storage and the actual spawned verifier prompt; `:127` covers both `['npm run lint']` and `[]`; `:136` restores a seven-command serialized snapshot through a fresh DAO, spawns its verifier and confirms the snapshot stays unchanged. A fresh independent source review confirms this coverage with no actionable Task 2 finding. |

### Task 2 evidence and verification

The actual path is `plan-queue-tool-operations.ts:84-94` (argument mapping), `plan-queue-coordinator.ts:364-386` (defaults plus overrides and persistence), `plan-queue-store.ts:342-358` (stored values override defaults), `plan-queue-item-flow.ts:452-458` (saved gate list supplied to verifier spawning), then `plan-queue-prompts.ts:251-253` (required commands in the verifier prompt). Tests use real contract parsing, tool operations, coordinator, SQLite persistence and item flow; provider session creation is a test port. No real queue/database row was changed. The one-line default repair remains at `packages/contracts/src/schemas/plan-queue.schemas.ts:441`; live-test defaults are unchanged.

Re-read original red/green evidence rather than relying on earlier narrative: `_scratch/test-run.pid-44108.log` records the lifecycle default failure specifically for the missing UI-hints command, with override and legacy tests passing; `_scratch/test-run.pid-68664.log` records all four passing after the repair. Current verification selected the three plan-named Queue specs plus the lifecycle and prompt specs. All five files passed (181 tests, exit 0). Both current typechecks and lint also exited 0. No tests, assertions, thresholds or production code were changed on this resume.

| Current command (all executed through `rtk proxy`) | Exit | Full log in this worktree |
| --- | ---: | --- |
| `npm run test:quiet -- packages/contracts/src/schemas/__tests__/plan-queue.schemas.spec.ts src/main/plan-queue/plan-queue-tool-operations.spec.ts src/main/plan-queue/plan-queue-coordinator.spec.ts src/main/plan-queue/plan-queue-default-gates.spec.ts src/main/plan-queue/plan-queue-prompts.spec.ts` | 0 | `_scratch/oct-acceptance-resume/queue-focused.log`; raw runner log `_scratch/test-run.pid-42576.log` |
| `npx tsc --noEmit` | 0 | `_scratch/oct-acceptance-resume/typecheck.log` |
| `npm run typecheck:spec` | 0 | `_scratch/oct-acceptance-resume/typecheck-spec.log` |
| `npm run lint` | 0 | `_scratch/oct-acceptance-resume/lint.log` |
| `npm run audit:ui-hints` | 0 | `_scratch/oct-acceptance-resume/ui-hints-audit.log`; report-only audit, not a repaired guard |
| `git diff --check` | 0 | Direct command result; whitespace check only |

### Prerequisite, independent review and required next action

Fresh read-only Git checks reconfirm that prerequisite checkpoint `25343957a26dc5355ffd799cbd00e64281d00129` exists but is not an ancestor of this worker (`merge-base --is-ancestor` exits 1). `ls-tree HEAD` lists none of the field utility, field utility spec or merge-hold module; the same exact paths at the prerequisite checkpoint list all three. The parent plan also still says its implementation is not on main. This is a current source dependency, not an inherited assertion that James must make a routine decision.

**Ruling:** honor this plan's explicit prerequisite boundary: AIO must recover the prerequisite through its managed lifecycle. Do not import the owned branch or independently reconstruct its missing implementation. The fresh reviewer independently reached the same conclusion. Tasks 1 and 3 cannot truthfully be marked repaired in this checkout; after recovery, both repairs and the final combined gates still need to run. This report is an incomplete handoff, not a request for acceptance or a live-test deferral.

A fresh agent with no inherited transcript reviewed `main...HEAD`, acceptance coverage and executing paths using `task-completion-gate`. Its scoped Task 2 source/coverage verdict was PASS with no actionable finding; its whole-plan verdict was **BLOCKED, acceptance FAIL**. It did not duplicate the parent's gates. This is expressly not a full task-completion-gate PASS. The initial inherited-context spawn failed with an invalid thread-store/no rollout found error; `fork_turns: none` succeeded. Review evidence is retained at `_scratch/oct-acceptance-resume/independent-review.md`.

Not run: full or slow suite (explicit worker prohibition), builds/final combined eight-command acceptance (required repairs are still blocked), new Task 1/3 post-repair probes/tests (no repairs exist), and live app/browser/provider checks (none needed to establish the source dependency). Existing live checks remain open in their own documents. No new live-test document is appropriate for this missing source dependency. No branch, worktree, commit, stash, merge, deployment or credential action was performed by this worker.

**Handoff seal and cleanup:** `_scratch/oct-acceptance-resume/source-seal.json`, `commands.jsonl`, `prerequisite-receipts.jsonl`, `audit-command.jsonl`, `independent-review.md`, `report.md` and the small command logs retain this resume's evidence. No copied checkout, database cluster, browser install, new dependency install or standalone application runtime was created. Existing tests created and removed their disposable fixture repositories/databases through teardown. All invoked command sessions exited; dependencies already present inside this worktree are retained for the verifier. No unrelated runtime or pre-existing caches were deleted. Final cleanup and root-plan status checks are recorded in `cleanup-receipt.json`.

> Plan Queue parked work: `queue/2026-10-30-oct-followups-accep-32c8b0` — 2 commit(s), reason: round-limit.


## Historical worker preflight and as-built notes, 3 November 2026

**Result: BLOCKED, 0 of 3 repairs complete in this supplied candidate.** Current HEAD is `2d210df7a867cb970dade9d4672657525e75f27c`; `main...HEAD` is empty and the initial worktree is clean. The 31 October report above is retained as historical evidence for its named candidate, not current proof.

1. **Task 1 blocked:** successful Git tree checks show that the required field-name reader and spec are absent from HEAD, while both exist at prerequisite checkpoint `25343957a26dc5355ffd799cbd00e64281d00129`. The checkpoint exists but its ancestry check exits 1. The original follow-ups plan still records its implementation as not on main.
2. **Task 2 reopened:** the current `CANONICAL_GATES` at `packages/contracts/src/schemas/plan-queue.schemas.ts:434-446` has seven commands, omitting `npm run check:ui-hints`. The prior lifecycle regression `src/main/plan-queue/plan-queue-default-gates.spec.ts` is also absent. The checked Task 2 boxes were stale for this candidate and are now unchecked. Historical PASS evidence was not reused.
3. **Task 3 blocked:** `src/main/orchestration/loop-merge-hold.ts` is absent from HEAD and exists at the prerequisite. Read the entire current final-audit helper and end formatter: the no-change helper does not stage a hold and the formatter has no saved hold-kind input. Rewording this older implementation would not preserve the required behavior.

**Ruling and next action:** honor the plan's explicit prerequisite boundary. AIO must recover the missing October follow-ups source through its managed lifecycle, then restore/reapply Task 2 and resume all three repairs against the resulting candidate. No owned branch was imported or missing parent implementation reconstructed. There is no separately linked spec to update. No human approval, browser or live-test deferral is appropriate for this missing source prerequisite.

**Current verification limits:** no code changed, so no targeted tests, typechecks, lint, builds, synthetic post-repair checks or fresh acceptance review ran on this attempt. The full suite remains reserved for the verifier. Only read-only source/Git preflight checks were performed; no task completion or current test PASS is claimed.

**Report, seal and receipts:** `_scratch/oct-acceptance-preflight-2026-11-03/report.md`, `source-seal.json`, `commands.jsonl` and small per-command logs in the supplied worktree. Receipts include real exit statuses: prerequisite ancestry 1 (not an ancestor), candidate/prerequisite tree reads 0, candidate diff 0 (empty), whitespace check 0, and root plan status 0 (`??`, untracked). Only this original root-checkout plan and ignored evidence files were written. The document remains active with its original filename.

**Runtime cleanup:** no database cluster, browser binary, copied checkout, compile cache, dependency install or background process was created. There is no created runtime to delete. Existing dependencies and all AIO-owned resources were left in place.

## Current resumed worker as-built notes, 4 November 2026

**Status: acceptance in progress; hidden name-supplier regression correction active.** The ninth review's finite native type correction passed focused checks, but the tenth review confirmed its hidden-input success could falsely supply another field's name. No overall PASS, completed document or runtime-cleanup claim is made. This original ROOT plan remains untracked and active; no separate spec exists.

### Scope and candidate

The supplied checkout began clean at HEAD/main `2d210df7a867cb970dade9d4672657525e75f27c`. Latest explicit fix-every-finding authority superseded the historical prerequisite stop only for necessary pieces of these three repairs. No owned branch/checkpoint was imported and unrelated October follow-ups were not reconstructed. All changes remain uncommitted by instruction: 86 tracked modifications and eight untracked implementation/test files in the last 94-file candidate. An empty HEAD-to-main commit comparison is not this effective working candidate. AIO owns checkpoint/integration/lifecycle; this worker performs no project staging, commits, branch/worktree operation or completion rename.

### Three repairs and executing paths

1. **Shared field names, hard guard, original opaque ratchet.** Canonical Angular facts and the ESLint AST adapter consume one pure CommonJS helper, never a second HTML walker. H13 runs before warn/exempt/record/init/transfer handling and cannot be recorded as field-name debt. The same opaque predicate drives audit and per-owner inventory/growth/stale/transfer checks. Historical old records without that bucket are remeasured from their real git-archived renderer source, with temporary snapshots removed in finally.

   This older base had 138 apparent omissions, not the earlier candidate's 23: 14 valid bound associations required reader corrections; 124 genuinely unnamed fields in 50 owners received meaningful names. Existing visible wording was preserved. Current production remains 318 templates /13,269 elements /2,011 controls /zero reported unnamed /one opaque control. Counts alone never establish semantic correctness. Initial classification is `_scratch/field-name-classification.json` and `field-name-canonical-inventory.json`. The absent old renderer regex utility was not recreated.

   Current shared semantics cover exact native attributes/casing/binding kinds, view/readable-text provenance, authored empty results, bounded string/list composition, known reference/ID normalization, correlated selectors, first native label/ID ownership, detached template ancestry and textarea self-value exclusion. Native button values, submit/reset captions and image alt text use the same bounded graph. One effective projection applies proven Angular static/bound ordering, known attribute/nullable-ARIA removal, exact IDL property aliases and direct DOMString id/for conversion. Genuine Full-versus-DOM-only mixed-ARIA ambiguity is checked conservatively, without a mode flag or another parser. The remaining finite native-type branch failure below is not accepted.

2. **Eight Queue defaults.** `CANONICAL_GATES` adds UI hints between LOC and main build. The actual path is contract default -> tool operations -> coordinator saved config -> store -> item flow -> spawned verifier prompt. The new lifecycle regression uses those real components and SQLite, checks ordered eight-command defaults, explicit custom overrides including [], and byte-identical saved seven-command snapshots. Existing enforcement is a verifier-prompt requirement; no new mechanical verdict validator or rewrite of real run settings is claimed. Baseline/red/green evidence includes `_scratch/test-run.pid-3866.log`, `pid-31269.log`, `pid-22453.log`; current independent focused results are in the review folders.

3. **Truthful saved no-change hold.** Passed final-audit repeated/no-change completion stages verified-no-change before termination; genuine review/failed-audit recovery retains final-audit-blocked. Finish/termination evidence preserves the hold. Existing end_evidence_json is projected through summary queries/schema into current/history/chat shared wording. Successful operator Accept clears only after required checks and pause ownership; failed/raced acceptance retains it. Immediate and restart finalizers retain held work. Old known-kind/boolean-only records remain compatible; no migration or automatic merge-policy change. Focused red/green evidence includes `_scratch/test-run.pid-55015.log`, `pid-87740.log`, `pid-80281.log`, `pid-6530.log`, plus independent actual persistence/coordinator/renderer tests.

### Fresh reviews and corrections

Every review used a genuinely new context with task-completion-gate and the required expanded repo-health passes. No failed review, author PASS or adapter parity was treated as acceptance. Relative review paths below live under `_scratch/oct-acceptance-repair-2026-11-03/`.

| Review | Reproduced finding and disposition | Evidence |
| --- | --- | --- |
| 1 | Mutually exclusive views lent labels/target text. Corrected view/text provenance. | `independent-review/report.md`; `_scratch/field-scope-fix/` |
| 2 | Authored empty/unreachable/short-circuit results supplied names. Corrected bounded value semantics, void/unary and repeated-right work. | `independent-review-2/report.md`; `_scratch/field-expression-fix/` |
| 3 | Composed finite references bypassed real targets. Corrected bounded reference graph/matcher and mixed/empty-ID paths. | `independent-review-3/report.md`; `_scratch/field-reference-fix/` |
| 4 | Valid joined fragments and wrapped/conditional spreads rejected. Corrected whole-string/list composition without Cartesian strings. | `independent-review-4/review.md`; `_scratch/field-text-composition-fix/` |
| 5 | Separate array readability disagreed with reference model. Unified bounded expression/list graph and memoized evaluator. | `independent-review-5/review.md`; `_scratch/field-array-readability-fix/` |
| 6 | Equivalent interpolation/property IDs and known typeof-array targets rejected. Corrected canonical identity parts/selector branches and narrow typeof folding. | `independent-review-6/review.md`; `_scratch/field-association-normalization-fix/` |
| 7 | Wrapping labels named later controls; composed expressions lost same-condition correlation. Corrected native ownership and shared Boolean guards; own review also corrected detached declarations, nonnull falsy values and textarea self-text. | `independent-review-7/review.md`; `_scratch/field-label-control-and-correlation-fix/` |
| 8 | Genuine native input values/default captions/alt rejected. Corrected native channels, exact proven IDL properties and same-attribute selection/removal. | `independent-review-8/report.md`; `_scratch/field-native-input-name-fix/` |
| 9 | Finite known submit/reset and button/submit type alternatives rejected. Corrected using one shared graph/Boolean manager and native-kind prefix automaton; focused checks pass, final acceptance pending. | `independent-review-9/report.md`; `_scratch/field-finite-native-types-fix/` |

| 10 | Own-field hidden exemption also made an empty hidden input a readable ARIA target. **Role-specific correction active; no acceptance.** | `independent-review-10/report.md`; `_scratch/field-hidden-target-role-fix/` |

Own intervening checks also corrected native HTML casing, CSS/style/animation bindings mistaken for native attributes, cosmetic template attributes borrowing declaration-parent labels, and later readable duplicate ARIA IDs masking an empty first target. Immutable before/after proof and focused receipts are under `_scratch/field-html-case-fix/`, `field-binding-kind-fix/`, `field-template-attribute-boundary-fix/` and `field-aria-first-target-fix/`. Parent raw observations live beside this report's evidence. Each fix was actual-runtime checked before tracked test updates; existing assertion/threshold/skip/config protections remain.

### Latest rejected freeze and active finite-type correction

The last frozen helper SHA was `2613ffa79688e8742da3f78d382f3879408e0d507d8df49921a4641b98376537`. Parent independently checked eight owned hashes. `_scratch/field-native-input-name-fix/final-receipt.json` records all ten UI suites (2,557 tests, preserving prior 2,269), spec typecheck, focused lint, LOC, normal/historical guards and whitespace checks exit 0. Real143 canonical/configured-inline-and-external-custom-rule/CLI cases and336 actual Angular runtime states match their documented expectations. Counts remain unchanged and224 advisory reports are stable. No new source/markup/baseline/config/dependency/threshold change in that correction; own runnable probes were removed after receipts.

Review9 sealed all94 source hashes unchanged and reproduced `<input [type]="on ? 'submit' : 'reset'">`, its attr.type equivalent, and button/submit with value Proceed. Fresh Angular true/false components render genuinely named native controls and axe agrees, while canonical/configured inline-and-external lint/real CLI reject with H13. Static submit positive and ordinary text-value negative behave correctly. Both own probe commands have actual exit0 receipts; inner real CLI exits are preserved separately. Strict-H13 mutation modes leave records unchanged and opaque1-to2 growth fails. Historical remeasurement was read, not independently rerun this round. Its82-assertion stable raw JSON is passing, but standalone focused process-exit output was lost in a combined tool result and is explicitly unclaimed. No independent all-eight/full gate ran on this rejected source.

The worker's active design reuses the bounded graph, a fixed native-kind prefix automaton and the same Boolean manager for type/value/alt conditions, without enumerating rendered strings or using a second AST interpreter. Unknown or mixed nonnative type paths cannot borrow a value as a name. Proven hidden paths retain the existing exclusion. Runtime and focused verification must finish before the next frozen candidate, all eight author commands and another genuinely new independent review.

### Normal verification and environment history

Use the existing repository-pinned self-contained Node24.22.1 through scoped PATH. Initial shared linked dependencies loaded Vite7 rather than lockfile Vite8; a worktree-local exact npm ci --ignore-scripts --no-audit --no-fund succeeded with unchanged manifests. Skipping postinstall avoided global hook/ignore changes. Native preparation verified Electron42 ABI146. Actual isolated archive integrity/native SQLite smoke passed, and its app/data and all three processes were removed. Unchanged Vitest setup uses real SQLite WASM under plain Node; direct Node ABI137 loading of the Electron addon is not claimed.

The default Homebrew Node26 launcher lacks the SEA fuse, causing earlier masked failures. A temporary ignored Vitest diagnostic hook was restored byte-for-byte (receipt under `_scratch/runner-source-map-diagnosis/`); actual SEA assertions pass with the pinned runtime. One unchanged child-IPC test failed once, passed focused and the earlier successful full run; a deterministic mock race is a possible mechanism, not a proven historical cause. No unrelated test, timeout, package, compiler, runner or lint rule was weakened. An early LOC failure was fixed by removing one blank line, without raising limits.

Author `final-round5/` passed all eight commands and37,036 assertions with nine existing pending cases, but later semantic findings rejected that source. Subsequent partial/stopped runs are retained and never reused as current PASS. Rounds6–8 stopped full tests at fresh findings (test130/wrapper1). Round9 full tests never started. Round10 underlying first seven commands exited0 but the ignored receipt finalizer failed1 on Path/string concatenation; corrected runner only, raw failure preserved, source independently unchanged. Round11 first seven commands and wrapper all exit0, source unchanged; full tests never started after review9's finding. Current complete verification still remains required.

### Evidence and process limits

- Original markup worker initially read field/template context rather than every unchanged source/caller line before some edits. All37 owned files,12 adjacent specs and external-template callers were later fully read/reviewed. This does not retroactively satisfy initial read order. Review corrected a textarea description and whitespace-only user question; red/green proof retained. An existing composer test host received a real name; no assertion was weakened.
- Early implementer reruns of embedded-output reviewer scripts overwrote the first control-flow JSON and expanded second-review per-case JSON. Lost bytes were not fabricated. Original review observations remain; second original nine-case JSON has a pre-repair SHA copy, while expanded observations use an explicitly attributed original stdout transcription. See `_scratch/field-expression-fix/evidence-provenance.json`. Later reviewer originals are immutable and copied with SHA checks. Worker after-results are never called independent evidence.
- Actual compiler-mode differences, jsdom duplicate-ID cache limitations, axe MathML camel-attribute/nested-present-for disagreements, and unchanged upstream Angular label-association false positives for some uppercase/htmlFor forms are recorded explicitly. Native DOM observations are distinguished from reconstructed tree summaries. No dependency/rule is patched or suppressed to hide them. Known dynamic-data/two-letter/nontext purpose conventions remain unchanged.
- Initial disposable probe harness errors (record directory, quoting, import/evaluation/stale change detection) are retained and identified separately from product findings; corrected actual final probes supply evidence.

### Remaining acceptance and cleanup

Finish finite-type correction and focused checks; freeze source; run all eight ordered canonical commands; obtain a genuinely new independent full PASS with no unresolved actionable finding. Only then record final acceptance mapping/source identity/report/seal/command receipts. After those are written remove owned dist/runtime/compile caches and exactly identified disposable test/copied trees. Keep worktree-local installed dependencies and evidence, do not delete shared/pre-existing caches. Known Electron download cache predates this task (birth25October) and is not owned. No standalone database cluster/browser install was created.

No interactive browser, screen reader, real provider/account/settings/database or deployment action was performed. Actual parser/CLI/lint/Angular/SQLite/renderer/CLI-build paths are locally testable; no new live-test deferral substitutes for them. Existing unrelated installed-app/provider/human live checks remain open. AIO owns eventual checkpoint/integration/lifecycle; the explicit instruction keeps this plan active and untracked, with no commit or completed rename. Earlier detailed interim notes are archived under `interim-progress-record.txt`, `as-built-before-recovery-2026-11-04.txt` and `as-built-before-finite-type-fix-2026-11-04.txt` in the evidence folder, rather than repeated as current status.

### Current final finite-native-type freeze

The corrected helper SHA is `4b295ab770e62a0e85ab335793594fd3d13ff67edf9816d39cf347c6629c2f0f`. Parent independently verified all eight frozen owned file hashes. `_scratch/field-finite-native-types-fix/final-receipt.json` records all ten UI suites (2,696 passing tests), spec typecheck, focused lint, LOC, normal/historical guards and whitespace exit0. Only helper/shared fixtures/facts spec changed this cycle; no new source, markup, baseline, config, dependency or threshold change. All earlier assertions remain. Original three real CLI defects are fixed; expanded69 canonical/configured-inline-and-external-ESLint/CLI cases and414 actual Angular runtime transition states match. Counts remain318/13,269/2,011/zero unnamed/one opaque. Reviewer originals are SHA-identical; copied runnable probes and disposable trees removed, raw proof retained.

One shared graph/Boolean manager now combines guarded native kinds with value/alt readability, preserving same-selector correlation without enumerating strings or truth assignments. Unknown/nonnative paths cannot borrow values; finite all-hidden paths share the same summary and are excluded. An initially valid-looking dynamic-type/interpolated-null caption becomes explicitly blank on an actual true-to-false transition, confirmed by native DOM and axe; the guard correctly rejects that lifetime-unsafe template. Initial stale-change-detection harness output and corrected explicit detector proof are retained separately. This resolved observation is not an unimplemented requirement or deferred live check.

Normal `final-round12/` first-seven ordered gates are running on this frozen source while genuinely new `independent-review-10/` performs its independent final source/semantic review. The eighth author/full command follows only when no known actionable finding remains. Independent all-eight commands follow author all-eight PASS. Final acceptance mapping/report/seal/aggregate receipts and owned runtime cleanup remain pending; no earlier source PASS substitutes for them.

### Tenth fresh review: hidden exception mistaken for readable target

Parent's final helper-delta review reproduced `<input type="hidden" id="q"><input aria-labelledby="q">`: the hidden input correctly needs no own label, but the shared native-name result is also used recursively as a target's readable name, so the visible input falsely passes. Parent static DOM/axe proof is `parent-hidden-reference-target-probe.json`, helper unchanged during the probe. Genuinely fresh review10 independently confirmed actual Angular DOM/axe violation, canonical unnamed0, both real configured ESLint modes no messages, and actual CLI exit0. A hidden target with its own meaningful aria-label remains valid; an empty span target is correctly rejected. Immutable reviewer proof is `independent-review-10/hidden-target.json` and raw CLI/log receipts; the reviewer sealed FAIL with all source hashes unchanged and released source; all its commands and disposable runtime are finished.

Author `final-round12/` first seven canonical commands and wrapper exit0 with all94 source hashes unchanged; full tests never started. This regression requires separating the exemption from needing an own name from actually supplying readable text to another field, while preserving mixed hidden/native own-field behavior and explicit named targets. No new browser/name policy or blanket hidden-target exclusion is authorised. Another new reviewer follows the repair. No overall acceptance or cleanup claim is made.

The hidden-role repair's expanded runtime checks also exposed an existing false pass from following a referenced element's own aria-labelledby chain. This is within the real-readable-target acceptance criterion, not an optional preserved convention. Actual Angular/axe before/after checks now cover two/three-hop hidden/span/visible-input targets, direct aria-label and own-text positives, empty/cycle/multiple-IDREF controls. The [W3C Accname1.1 Recommendation](https://www.w3.org/TR/accname-1.1/) computation step2B/Example1 corroborates stopping the second traversal; the newer1.2 document is a draft, not the normative basis. Primary-source receipt is `reference-chain-primary-source.json`. Four old synthetic fixture positives are being legitimately strengthened from unnamed0 to1 after code/runtime proof; no valid assertion is weakened. Known jsdom duplicate-ID registration-cache disagreement remains separately attributed to the tool and not guessed as a product defect. Full/fresh acceptance still remains required after this correction.

> Plan Queue parked work: `queue/2026-10-30-oct-followups-accep-f4980d` — 1 commit(s), reason: worktree-error.
