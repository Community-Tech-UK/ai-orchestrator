# Round 2 verifier remediation

**Not ready for whole-plan acceptance.** The TypeScript regression and loose-evidence bloat are repaired. The experiment remains incomplete, and the full repository suite still has no current successful terminal result. No worker commit, staging, branch operation or completion rename occurred.

The canonical documents are the root checkout's `docs/plans/2026-10-14-local-model-plan-execute-ab_plan.md` and its adjacent `_plan_livetest.md`. Worktree planning snapshots were not edited. Their current dispositions and pre/post document hashes are recorded with this report.

## Findings and disposition

| Verifier finding | Actual disposition |
| --- | --- |
| 1. Experiment incomplete | **OPEN.** Three of ten historical controls and nine of twenty-seven eligible historical scores are retained. Seven controls/eighteen eligible scores, three strict D-input acceptance gaps, local matrices and pilot/full reports remain. Original items 1 and 9 are checked; twelve items and repair acceptance item 6 remain open. |
| 2. Root TypeScript fails on retained drivers | **FIXED.** Baseline reproduced exactly 100 TS4111 errors, actual exit 2 (`baseline-typecheck.*`). The historical `.mts` files are now inert byte-preserved archive members. The unchanged root compiler subsequently exits 0 (`checks-root-typecheck.*`). No exclusion, suppression, test or active TypeScript source changed. |
| 3. Excessive loose evidence files | **FIXED.** All 1,472 prior evidence files are sealed in one deterministic archive with a compressed complete path/size/mode/SHA-256 manifest. This includes all 1,078 previously tracked payload paths, original reports/seals/receipts and raw results. The archive is 2,065,608 bytes and its compressed manifest 55,789 bytes. Every member was verified before loose files were removed. See `../README.md`, `../historical-evidence.index.json`, and `checks-archive-verify.*`. |
| 4. Local checks cannot be deferred as Windows live checks | **CLARIFIED; local work OPEN.** The existing canonical `_livetest.md` already holds executable Windows setup/security, speed, tool/cache and matrix checks A2–A7, with exact commands/expected outcomes. These were not newly performed. Local controls/rescores remain in the plan, not moved or checked off. |
| 5. Full suite stopped without success | **UNVERIFIED.** The verifier reported two stopped attempts, not a passing exit. This worker is explicitly prohibited from running the full suite; no new full run was started and no passing result is inferred. The coordinator must obtain terminal full-suite evidence before acceptance. |

## Why scoring did not run

`ancestor-probe.*` executes the unchanged dependency guard against an empty task-owned nested fixture. It confirms ancestor resolution into the root checkout's TypeScript install and the guard's explicit rejection. The tiny probe directory was removed. No source checkout or dependency install was created.

`isolation.json` records a fresh sandbox command exiting 71 with `sandbox_apply: Operation not permitted`; the checked Docker, Podman, Colima, Lima and QEMU commands were absent from PATH. This is evidence about the tested local setup, not a shared-host outage claim. The worker's current instruction prohibits copying a checkout or `node_modules` outside its worktree. The older coordinator's temporary-export allowance does not override that instruction. No guard was weakened, shared dependency moved or inferred scoring receipt created.

The worker requested an explicit, bounded exception for one reusable system-temporary historical source export/install, with no model calls or extra spending and deletion after scoring. No answer is approval. Until an explicit answer or a proved allowed isolation route is available, dependent scoring remains unexecuted. Missing inputs/setup capability are not classified as model failures.

## Evidence and code integrity

The archive verifier reads hashes and archive members without extracting or executing scripts. Original report/seal/receipt contents remain unchanged inside the archive, including historical successful and failed runs. Their old absolute paths and instruction claims are historical data, not current authority.

The fresh reviewer independently compares all 1,078 tracked HEAD Git blobs and Git modes to their archive members, rather than trusting only the new manifest. It also checks actual compiler file selection; historical evidence must have zero entries in the compiled program. Results are in `fresh-review-integrity.json`, `fresh-review-compiler-population.json` and `fresh-review.md`.

Only benchmark README evidence links, canonical ROOT documents and evidence packaging changed. Runnable benchmark/application TypeScript, root compiler configuration, test expectations, dependency manifests, limits and generator inputs remain unchanged. The normal main build's protocol step produced no tracked source change. No new database, browser, model service, remote action, paid experiment or subscription change occurred in this round. The earlier Windows inventory is explicitly dated in both root documents; no new remote health claim is made.

## Verification and finishing

`checks.json` and each command receipt retain exact argv, environment overrides, runtime, actual exit, timeout state, full-output hash and duration. All ten current requested gates finished with actual exit 0: root/spec typechecks, root lint, LOC/UI hints, both builds, benchmark typecheck/lint and the focused benchmark suite (320 passed, zero failed/pending). Archive verification also finished with exit 0 for all 1,472 members. The full suite is deliberately not one of these worker commands. Only terminal receipts support passing claims; current source/document seals are written after results are reconciled.

Gate runtime uses the existing pinned Node v24.22.1 per command, without global shell changes. Top-level tsx commands use a short relative temporary directory to avoid the earlier absolute socket-path failure. The focused suite uses its normal system temporary directory for tiny generated synthetic fixtures, with no historical project/dependency copy. Summary/model calls are disabled. Installed worktree dependencies remain in place.

The worker writes this report, the source/document seal and all command receipts before deleting its owned compile/temp/test caches. `cleanup.json` records actual outcomes, and `FINAL-SEAL.json` binds cleanup to the pre-cleanup seal. Preexisting `dist` from the verifier and dependency installs are preserved. No historical source export/install or remote runtime was created by this round. No cleanup of unrelated files or old released process identifiers is attempted.
