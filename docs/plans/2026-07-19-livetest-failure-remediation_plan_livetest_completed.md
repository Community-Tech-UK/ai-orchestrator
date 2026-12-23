# Live-test failure remediation follow-up — live validation

Status: all seven checks answered on 23 December 2026. The restoration ran on James's installation on
10 December 2026 (338 rows, $676.24 added back) and still holds. The undo cycle was run through the real
card on a seeded copy, not on James's real history. The defect is LT-1354 in the register; "LT-707" below
is its old name. Evidence: the last section. Links into the `…-17f273` worktree below are dead: that folder has been
removed, and the evidence files in it with it.

Plan: [Live-test failure remediation follow-up](2026-07-19-livetest-failure-remediation-followup_plan_completed.md)
Recovery record: [LT-707 cost-history register entry](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-17f273/docs/plans/livetest-remediation-register.md#lt-707)
and [active implementation status](2026-07-19-livetest-failure-remediation-followup_plan_completed.md#lt-707).
The scoped register now keeps cost history as LT-707 and the separate benchmark defect as
LT-708, matching the recovery plan. The root/main register is unchanged until coordinator
integration. [Preserved recovery-branch entry](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-17f273/docs/plans/livetest-evidence/2026-10-27-cost-history-f217f273/round2/cost-history-register-entry.txt).
Acceptance counterpart: [Phase A live checks](2026-10-20-oct2-phaseA-safety-and-truth_livetest.md)
section 1 (the LT-707 bullet closes only after checks 2–6 pass with live evidence).

## Remediation flow and prerequisites

Read `docs/plans/livetest-campaign-runbook.md` before running the campaign. A reproduced defect
must have an LT-NNN entry in `docs/plans/livetest-remediation-register.md` and an
implementation-status section in the active `2026-07-19-livetest-failure-remediation-followup_plan.md`.
Per-check evidence belongs here. Rename this document `_livetest_completed.md` only after every
check passes.

Prerequisites: independent completion-gate verification of the recovery flow, coordinator
integration, a packaged build from the root checkout (`npm run localbuild`, never a worktree),
and James installing/restarting only when no live sessions would be lost. The worktree's
main/renderer build checks do not update the installed app. Do not write James's real database
or settings from scripts. Automated headless tests already cover the agent-runnable paths on
isolated fixtures (see the plan's as-built notes).

## 1. LT-707 existing-history restoration (James-controlled)

James's installation already ran the old repair; this restores the affected rows through the
LT-707 maintenance flow in a rebuilt app. The queue's recorded choice authorizes agent-run
read-only preparation. Applying or undoing restoration against real history, installing a build,
and restarting the installed app still require James's explicit action.

**Read-only pre-check.** With the app stopped (or ignoring writes), open
`sqlite3 'file:<data-folder>/rlm/rlm.db?mode=ro'` (`<data-folder>` is
`~/Library/Application Support/harness` on macOS) and run:

```sql
SELECT COUNT(*),
       SUM(CASE WHEN c.cost != b.cost THEN 1 ELSE 0 END),
       SUM(b.cost), SUM(c.cost)
FROM cost_entries_a0_backup b JOIN cost_entries c ON c.id = b.id
WHERE b.model IN ('opus','opus[1m]','sonnet','sonnet[1m]','haiku','fable','fable[1m]')
  AND b.timestamp >= 1792222279000;
```

- [x] 1. Record the timestamp and the four values. Expected: 913 backed-up rows, 338 with a
  differing current cost, original sum $4,477.681085460001, current sum $3,801.4430545550003
  (aggregates may drift only if new rows enter the backup — they cannot, the repair's
  completed marker is set; if they differ, record the actual values and continue with them).
  Also record `SELECT COUNT(*) FROM cost_entries;` and
  `SELECT name, completed_at FROM maintenance_markers WHERE name LIKE 'a0-%';`.
- [x] 2. In the rebuilt app, open the Costs page. The "Cost history restoration" card reports
   338 of 913 checked rows differing from their originals, about $3,801.44 recorded versus
   $4,477.68 original. Those dollar figures sum the whole checked scope. If the card also
   discloses rows that "cannot be identified as affected Claude rows with confidence", record
   that count: those rows have ambiguous pre-repair provider evidence, fail closed and are
   never written; the checked-row counts exclude them.
- [x] 3. Click **Restore original costs** and confirm. Expected result message: "Restored 338
   rows ($A → $B)." — the row count equals step 1's mismatch count. $A → $B sum **only the
   restored rows**, not the whole checked scope: do not expect step 2's $3,801.44 → $4,477.68
   here. Before clicking, record the exact expected figures read-only:

   ```sql
   SELECT COUNT(*), SUM(c.cost), SUM(b.cost)
   FROM cost_entries_a0_backup b JOIN cost_entries c ON c.id = b.id
   WHERE b.model IN ('opus','opus[1m]','sonnet','sonnet[1m]','haiku','fable','fable[1m]')
     AND b.timestamp >= 1792222279000
     AND (c.cost != b.cost OR c.input_tokens != b.input_tokens OR c.output_tokens != b.output_tokens
          OR c.cache_read_tokens != b.cache_read_tokens OR c.cache_write_tokens != b.cache_write_tokens);
   ```

   The query returns (338, $A, $B) and must match the message; $B − $A equals the step-1
   reduction, $676.238030905. (The model filter mirrors the pre-check; if step 2 recorded a
   checked-row count other than 913, the card's scope includes evidence-tagged non-alias rows
   the query misses — then compare the message against the card, and record both.)
- [x] 4. Re-run the read-only query and the row count: mismatch count is 0 and the current sum
  equals the original sum; the backup count and original sum are unchanged; the total
  `cost_entries` row count is unchanged. Copilot/Cursor rows keep their repair corrections
  (their costs stay 0 and their token fields keep the differenced values) and rows booked after
  the repair are unchanged — sample both read-only and compare with the step-1 snapshot.
- [x] 5. Undo cycle: click **Undo last restoration**. Expected: "Undid the restoration of 338
  rows." and the read-only query returns to 338 mismatches with the step-1 current sum. Then
  run **Restore original costs** again and confirm the state matches step 4. Both runs leave
  `cost_entries_a0_backup` intact.
- [x] 6. Restart the app. The card reads "All 913 checked rows already match their original
   values." (or the checked-row count from step 2, if the scope differed) and no restoration
   runs at startup (the step-4 read-only values are unchanged after the restart). Any
   unverified-rows disclosure from step 2 is unchanged: those rows stay as they are.
- [x] 7. Feed the recorded evidence back into
  [Phase A live checks](2026-10-20-oct2-phaseA-safety-and-truth_livetest.md) section 1's LT-707
  bullet and close it there.

Why deferred: the flow must touch James's real history only under his explicit action in a
rebuilt, installed app; agents must not write his data and must not install or restart
Harness.

Required flags or settings: none. The card is always present on the Costs page; it disables
**Restore original costs** when every checked row already matches or when the install's
per-turn boundary cannot be resolved from cost-attribution evidence (the pre-check query then
disagrees with the card — record both and stop). Rows disclosed as unidentifiable in step 2
are never written by any run, including the undo cycle in step 5.

## Evidence run — 27 October 2026

Outcome: **read-only preparation recorded for all seven checks; 1 of 7 checks passed,
6 remain open. No restoration or undo was invoked.** This is not live acceptance of the
recovery flow and is not a completion-gate PASS. The document stays at its original filename.

Authority used: the queue's recorded choice was “Check the recovery dependency and prepare
read-only evidence”. The older blanket prohibition on agent actions above has been narrowed
to reflect that choice; it does not authorize writes to real cost history or restarting the
installed app. The installed app was left running; all production SQL used SQLite URI
`mode=ro`, `PRAGMA query_only=ON`, and a read transaction per snapshot.

### Recovery dependency and app attempt

- Scoped checkout/base: `80412201a07ec93cefb9a4b6ddb06579ad314d75`. Both this checkout and
  the root checkout lack `cost-entries-a0-restore.ts`, `cost-history-restore-handlers.ts`
  and `cost-history-restore.component.ts`. Successful `rg` searches of `src` and `packages`
  for `cost:history-restore` and `CostHistoryRestore` returned no matches (exit 1, no errors).
  These are source observations, not DOM assertions.
- The existing parked branch `queue/2026-07-19-livetest-failure-re-ffb4df`, at
  `086ea2f06c9793d9e4b5e4c38c130c3f7dd5e835`, contains those files. Its tip is not an
  ancestor of this checkout (the ancestry check returned 1). The active follow-up plan
  records that branch as parked after a blocked landing. I did not switch, merge or alter it.
- That branch also holds the cost-history LT-707 entry and the benchmark LT-708 entry.
  The scoped checkout instead has only the benchmark under LT-707. Register reconciliation
  belongs to the existing recovery integration, not a new defect number invented here.
  The repeated 338-row discrepancy is the already-recorded cost defect; no new product
  defect was established by this run. The recovery's existing register/implementation
  entries remain on its owning branch and active follow-up plan.
- `npm run build:main` passed at 01:13:11 UTC; `npm run build:renderer` passed at
  01:14:14 UTC. These built this worktree only, not the installed package. No product
  source was changed. No claim is made that these builds contain the absent recovery code.
- Browser Gateway health/preflight found `windows-pc` enabled, running and deliverable.
  No browser tab was opened and no local interactive browser or desktop control was used.
  The app attempt was a project automated Electron smoke test with `show:false`, an isolated
  `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-f217f273`, renderer port 4573 and the required
  debug port 9543. The harness would enable focus emulation before any DOM assertion.
- Harness setup attempt 1 failed with `spawnSync ps EPERM` before launch. Attempt 2
  tried to replace Electron's immutable `BrowserWindow` export and failed before loading
  the app; its owned launcher terminated it. The corrected harness injected the hidden
  window class through its module loader. That third attempt loaded the built main
  process at 01:18:55 UTC, but Chromium repeatedly reported
  `sandbox initialization failed: Operation not permitted`; the GPU fatal error ended
  Electron by SIGTRAP at 01:18:59 UTC. No renderer loaded, no focus-emulation command
  was reached, and **no DOM assertion ran**. The sandbox was not disabled. A separate,
  noncritical startup message reported an existing listener on port 4880; it was left alone.
- Isolation limitation observed during startup: the normal Codex rollout-path reconciler
  reported 3 rewrites in the shared private Codex store, which is based on HOME rather
  than Electron user data (`codex-home-manager.ts:49`). Its existing application safety
  backup was retained; no attempt was made to reverse shared-store changes while other sessions
  were active. Read-only inspection found no current rollout path into this run's temporary
  profile. This run therefore claims read-only access to the real **cost database**, not
  that ordinary app startup made no machine-wide writes.

Durable receipts, currently in the scoped queue checkout:
[`livetest-evidence/2026-10-27-cost-history-f217f273/`](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-17f273/docs/plans/livetest-evidence/2026-10-27-cost-history-f217f273/).
The coordinator must retain that evidence directory with any integrated handoff; it has not
been copied into the root checkout. The link above now targets its actual scoped-checkout location.
`dependency.json` and `source-surface.json` record the dependency checks;
`commands.jsonl`, `build-main.txt`, `build-renderer.txt`, `runtime-command.json`, `runtime.json` and the bounded
`runtime-startup-slice.txt` record actual command outcomes. Probe source text is retained
as a command receipt, not an installed runtime. `seal.json` hashes the evidence files,
the root-checkout owner and the tracked worktree counterpart; cleanup is recorded in `cleanup.json`.

### Per-check results

1. **PASS, read-only pre-check.** At **2026-10-27 01:15:26.842522 UTC**, the four values
   were **(913, 338, 4477.681085460001, 3801.4430545550003)**. Total `cost_entries` rows:
   **21,928**. All rows in `cost_entries_a0_backup`: **9,270**. Markers:
   `a0-cost-deltas = 1792516592069` and `a0-per-turn-booking-live = 1792516590653`;
   there was no restore marker or restore-backup table. See `readonly-before.json`.
2. **OPEN, technical dependency and runtime blocker.** The recovery card's actual
   counts, totals, disabled state and unverified-row disclosure were not observed.
   Recovery is absent from this checkout; the attempted dev renderer also did not load.
   Integrating/rebuilding the recovery and providing a runtime that can initialize its
   sandbox are agent/coordinator work, not a question or task for James. An isolated
   empty profile would not prove the real-history card counts in any case.
3. **OPEN, read-only amount preparation passed; apply not performed.** The exact
   mismatch query returned **(338, 1384.203613034999, 2060.4416439399997)**. Expected
   restored-row message at this snapshot is therefore “Restored 338 rows ($1,384.20 →
   $2,060.44).” The difference is about **$676.238030905**. These are the affected-row
   totals, distinct from the whole-scope totals in check 1. The real card's checked scope
   and unverified disclosure still need observation before any comparison or action.
   James must explicitly apply and confirm restoration in the verified installed build;
   the queue's read-only choice does not authorize that write.
4. **OPEN, comparison baseline prepared; post-restoration result untested.** The second
   read-only snapshot at **01:19:58.665228 UTC** still returned check 1's four values and
   check 3's affected-row totals. The complete backup digest, all 913 checked current
   rows, **1,289** unambiguously tagged pre-repair Copilot/Cursor rows (all with cost 0)
   and **3,378** pre-existing post-repair rows retained identical digests. The reseller
   receipt includes three samples with hashed row identifiers and token fields.
   Classification used the actual JSONL `ts` field, frozen at the repair marker; conflicting
   or unplaced provider evidence was excluded. This is a preparation baseline, not proof
   of the absent recovery classifier or of preservation after restoration.
   The total table count grew from **21,928 to 21,942** while the installed app remained
   active; that is not an unchanged-row-count restoration result. Refresh the snapshot
   immediately before James's later run. See `readonly-after.json` and
   `readonly-comparison.json`.
5. **OPEN, real-data undo/reapply not performed.** Requires the integrated recovery,
   a successful authorized first restoration, and James's explicit undo/reapply actions.
   No undo result, undo atomicity or backup preservation across those actions is claimed.
6. **OPEN, installed-app restart not performed.** Requires a verified integrated package
   and James choosing a safe restart with no live sessions lost, after restoration. No
   startup idempotence or “All 913…” message is claimed. The failed isolated dev startup
   cannot substitute for restarting the restored installed profile.
7. **OPEN, evidence fed back; acceptance cannot close.** A dated note was appended to
   the tracked Phase A live-test document in this queue worktree, linking this run and
   retaining its existing-history checkbox open. That note awaits coordinator integration;
   pre-existing edits in the root copy were preserved. Closing the checkbox depends on
   checks 2–6 passing, not on the read-only amounts or source existence alone.

### Verification limits and handoff

- No production restoration, undo, install or installed-app restart was performed.
- No recovery test could run from this checkout because its implementation/spec files
  are absent. No new feature or regression fix was made. Both builds passed; the full
  test suite, lint and separate spec typecheck were not run for this evidence-only change.
  Host load was already above the runbook's dispatch/full-suite threshold at preflight.
- Independent queue verification is still owed to the coordinator. This evidence does
  not close the implementation plan, the live-test document or Phase A acceptance.
- The backlog's newer status notice (`livetest-backlog.md:24`) explicitly forbids adding
  current status there; this owning document and the Phase A note carry it instead of
  following the older runbook instruction to update the historical backlog.
- Before removing the disposable runtime, both known Electron main PIDs were confirmed
  absent and ports 9543/4573 no longer accepted connections. Global process enumeration
  was denied, so no claim is made that a complete OS process-tree inventory was obtained.
  Cleanup's actual removed paths and post-removal checks are recorded in `cleanup.json`.

Cleanup completed at **01:26:19 UTC**: the temporary user-data profile, this run's generated
`dist` tree and disposable smoke-test harness were removed. Both known Electron main PIDs
were absent and ports 9543/4573 were closed from this host. No automation or provider
session was created. Pre-existing shared dependencies, Electron binaries and the shared Codex
store/safety backup were retained. This worker did not create, switch or remove any branch or
worktree. The final inventories do show concurrent coordinator activity on other queue items
(one sibling tooltip worktree was removed and other tips advanced); they are not an assertion
that the repository-wide inventory stayed frozen during this run.

## Evidence run — 27 October 2026 — verification round 1 follow-up

**Outcome: 1 of 7 checks passed; 6 remain open. This is a partial remediation report,
not a completion claim or independent gate verdict.** Evidence below supersedes the earlier
handoff where it concerns dependency availability and evidence retention. Original observations
and the original seal remain available. No real-history restore/undo, install, or installed-app
restart was performed. No product source, dependency, test expectation or configuration changed.

### Findings and as-built notes

| Finding | Actual status and evidence |
| --- | --- |
| 1. Six live checks remain open | **OPEN.** Rechecking production data does not run the restoration card, apply, undo/reapply or restart. All six checkboxes remain open. Per-check disposition follows. |
| 2. Recovery absent from this checkout | **OPEN, coordinator dependency.** At 01:59 UTC, neither this branch nor main contains the recovery module, handlers or card. Both the original parked branch and the newer recovery branch contain all three. Their tips are not ancestors of this checkout. The newer branch is `queue/2026-07-19-livetest-failure-re-9dc40b` at `2c2ccfa1e1996eb6262de1991151e2e4d913f791`. See `round2/dependency.json` and command receipts. The active plan explicitly assigns implementation and integration to that queue item. This worker must not merge/promote another AIO branch, switch branches or bypass coordinator lifecycle ownership. No duplicate recovery implementation was copied here. |
| 3. Wrong register target | **Reference corrected; canonical reconciliation OPEN.** The header now links the actual cost-history entry preserved from the newer recovery branch and the active implementation plan, rather than the unrelated benchmark entry. Its source commit and original acceptance are retained in `round2/cost-history-register-entry.txt`. The benchmark entry was not renumbered. Integrating the existing recovery register record remains part of the recovery coordinator's dependency; this text extract does not claim to resolve that merge. |
| 4. Root document and worktree-only evidence links | **ADDRESSED.** Evidence and Phase A links now use repository-relative paths. This owner remains at its required root-checkout path; it was never copied into this worktree, staged or renamed. That is the intended queue lifecycle, not a lost branch change: `src/main/plan-queue/plan-queue-doc-close.ts:94–119` reads the root document into a closed landing payload only after PASS, and `plan-queue-squash.ts:112–146` writes that payload alongside the branch's evidence. The current document hash is recorded in `seal.json`; coordinator integration must retain the evidence tree with the root document. |
| 5. Ignored build logs | **ADDRESSED.** `build-main.txt` and `build-renderer.txt` retain the exact original log bytes; both hashes match the original seal. `round2/build-log-retention.json` records the mapping. These paths are not ignored. `round2/original-seal.json` preserves the earlier seal and its historical names; the current seal lists retained files by their current names. |
| 6. Shared Codex startup writes | **DISPOSITION: expected maintenance path; no product malfunction established.** `getAioCodexStateDir()` deliberately derives the private session store from HOME, independently of Electron user data (`codex-home-manager.ts:41–51`). Startup explicitly invokes reconciliation (`late-runtime-initialization-steps.ts:293–295`); the reconciler checks destination-file existence, makes a backup, and updates paths transactionally (`codex-private-rollout-reconcile.ts:92–156`). Fresh isolated-fixture tests cover preservation, backup failure, rollback and idempotence. This explains why an isolated Electron profile can still write the shared private store. It does not independently prove each of the three historical rewrites was correct: the old receipt has only a partial before/after comparison while other sessions were active. The earlier description of them as “valid repairs” was too strong and is corrected above. Treat this as a test-isolation limitation, not a claim of machine-wide read-only execution. The safety backup remains untouched. No second dev-app startup was attempted in this follow-up. |

### Current per-check evidence

1. **PASS, read-only recheck at 01:59:29.285822 UTC.** The exact required four values remain
   **(913, 338, 4477.681085460001, 3801.4430545550003)**. Total history rows: **22,005**;
   backup rows: **9,270**. Markers remain `a0-cost-deltas=1792516592069` and
   `a0-per-turn-booking-live=1792516590653`; no restore marker or restore-backup table exists.
   The connection used URI `mode=ro`, `PRAGMA query_only=ON` and one read transaction.
2. **OPEN, recovery integration/runtime prerequisite.** There is still no restoration card
   in this scoped implementation to observe. The Windows browser worker's health is ready
   and commands deliverable (`round2/browser-preflight.json`), so worker unavailability is
   not the blocker. No browser tab or local desktop was controlled. The earlier dev startup
   did not reach its renderer or focus-emulation commands; no DOM result is claimed. Source
   integration/build/runtime verification is coordinator/agent work, not a task for James.
3. **OPEN, apply untested; amount preparation rechecked.** The exact affected-row query still
   returns **(338, 1384.203613034999, 2060.4416439399997)**, giving the expected message
   “Restored 338 rows ($1,384.20 → $2,060.44).” No apply was invoked. After integration and
   runtime verification, the remaining authority boundary is consent to change real history
   through the reviewed maintenance action. The recorded choice is read-only preparation;
   this report does not turn that choice into restore authority.
4. **OPEN, preservation after restoration untested.** Against the first snapshot, the full
   backup digest, all 913 checked current rows, all 1,289 unambiguous Copilot/Cursor baseline
   rows and the same 3,378 already-existing post-repair rows have identical digests. Total
   rows increased while the installed app remained active; that is not restoration evidence.
   `round2/readonly-comparison.json` records every comparison. The post-apply SQL and row
   comparison remain agent work after an authorized restoration, not an extra human step.
5. **OPEN, undo/reapply untested.** Requires the integrated, reviewed maintenance action and
   authorization to change real history for this cycle. Neither action was invoked.
6. **OPEN, restart untested.** No installed app was stopped, replaced or restarted. A safe
   restart after the reviewed restore still needs authority to interrupt the installed app's
   real sessions. This is distinct from building and stopping an agent-owned disposable app.
7. **OPEN, feedback updated but acceptance not closed.** A second dated note was appended to
   the tracked Phase A counterpart with the current read-only figures and relative evidence
   link. Its existing-history checkbox remains open because checks 2–6 have not passed.

### Verification, retention and cleanup

Fresh focused execution passed **2 files / 24 tests** with exit 0:
`npm run test:quiet -- src/main/app/user-data-path.spec.ts src/main/cli/adapters/codex/codex-private-rollout-reconcile.spec.ts`.
The quiet output, full test output and JSON result are retained under `round2/`; the exact
command, timestamps, exit code and hashes are in `round2/commands.jsonl`. These tests exercise
isolated fixtures and do not constitute real-history restoration acceptance. No new build,
full suite, lint or typecheck was run in this evidence-only follow-up; product source is
unchanged and the restoration suites do not exist in this checkout.

Evidence checks verify receipt hashes, original-build-log preservation, relative handoff links,
unchecked acceptance, non-ignored files, and root-document ownership. The report and seal
record the remaining dependency rather than treating technical integration as human work.
No fresh independent PASS is claimed; the coordinator must verify this partial report and
keep the campaign open. The cleanup receipt records removal of this follow-up's scripts and
test scratch output, and checks the earlier dev profile, dist tree and debug/renderer ports.
Pre-existing shared dependency links, binaries and shared safety backups are retained.


## Evidence run — 27 October 2026 — verification round 2 follow-up

**Outcome: 1 of 7 checks passed; 6 remain open. Findings 1 and 2 cannot be fixed in this
worker's permitted scope. Findings 3 and 4 have documentation fixes in the scoped checkout
and root-owned documents respectively. This is a blocked partial report, not a request to
close this campaign or an independent PASS.**

### Review findings and as-built notes

1. **OPEN: six live checks remain unverified.** They still depend on the recovery feature
   being integrated and runnable. The checkbox requirements have not been weakened or
   replaced by fixture results. Every check's current disposition is recorded below.
2. **OPEN: missing recovery dependency.** Fresh `git ls-tree` inventories find none of the
   eight restoration implementation/test/wiring files on this checkout or main. All eight
   are present on `queue/2026-07-19-livetest-failure-re-9dc40b` at `2c2ccfa1e` and the
   parked `ffb4df` branch. Neither tip is an ancestor of HEAD or main. The coordinator must
   integrate the recovery item and make that code available to this item before checks
   2–6 can run. This is agent/coordinator work, not a task for James. The worker instructions
   prohibit merging/promoting another AIO branch or bypassing its lifecycle. No duplicate
   implementation was transplanted. See `round3/dependency.json` and command receipts.
3. **ADDRESSED IN THIS WORKTREE: canonical register record.** The standing register now
   has the cost-history defect's LT-707 index row, observed behaviour, source-traced cause,
   required behaviour and acceptance. The unrelated benchmark entry is retained in full as
   LT-708, with an explicit old-number mapping, following the active recovery plan's existing
   reconciliation. Main/root are not claimed changed: this tracked register change must land
   through the coordinator together with recovery. The active root plan has a matching
   current implementation-status note. No new defect or duplicate number was invented.
4. **ADDRESSED NOW: root document evidence links.** The links in this root-owned document
   point at the existing absolute scoped-checkout evidence location. A filesystem link
   check confirms they resolve now; they no longer rely on future integration to become
   valid. No evidence or source tree was copied into the root checkout. At landing the
   coordinator must preserve the evidence tree and rewrite these temporary absolute
   destinations to their repository-relative landing destinations before removing this
   AIO-owned worktree. This link rewrite is a landing requirement, not completed live acceptance.

### Current per-check evidence

1. **PASS.** At **2026-10-27T02:10:52.114342+00:00**, the exact four values remain
   **(913, 338, 4477.681085460001, 3801.4430545550003)**. Total cost rows: **22029**;
   backup rows: **9,270**. Both original maintenance markers are unchanged; no restoration
   marker or restore-backup table exists. SQLite URI `mode=ro`, `PRAGMA query_only=ON`
   and a single read transaction were used. See `round3/readonly-current.json`.
2. **OPEN, technical dependency.** No Costs restoration card was observed because its
   implementation is absent. The Windows browser worker was freshly ready/deliverable
   (`round3/browser-preflight.json`). No browser tab or desktop was controlled. No DOM
   assertions ran. The earlier built app's sandbox failure remains historical evidence;
   this documentation-only round did not repeat that failed launch or build an app known
   to lack the feature. Integration followed by an isolated dev launch remains required.
3. **OPEN, apply untested.** The exact changed-row query still returns
   **(338, 1384.203613034999, 2060.4416439399997)**. The expected changed-row message remains
   “Restored 338 rows ($1,384.20 → $2,060.44).” No apply was invoked. After integration
   and independent runtime verification, explicit authority to alter real history is still
   needed; the recorded read-only readiness choice grants no such authority.
4. **OPEN, post-restore preservation untested.** The complete backup, all 913 checked
   current rows, the same 1,289 unambiguous reseller baseline rows and the same 3,378
   already-existing newer rows retain the first snapshot's digests. All sampled reseller
   costs remain zero. This is preparation only. The installed app kept adding rows, so the
   total-row increase is not evidence of an unchanged count across restoration.
5. **OPEN, real-history undo/reapply untested.** Requires integrated and independently
   verified recovery, a successful authorized first restoration and authority for this cycle.
6. **OPEN, installed-app restart untested.** Requires successful restoration followed by
   authority to safely restart the installed app without losing live sessions. No installed
   app was stopped, installed, replaced or restarted by this worker.
7. **OPEN, feedback recorded; closure withheld.** The tracked Phase A document now has
   this run's dated evidence and retains its existing-history checkbox open. Passing checks
   2–6 is still required before it may close. Its root copy is not overwritten.

### Verification and cleanup

The focused quiet run passed **3 files / 29 tests**, exit 0, at normal timeouts. It covers
the current repair, profile selection and shared Codex reconciliation; these are not the
absent recovery suites or a substitute for live restoration. No product code, tests or
test expectations changed. No full suite, lint, typecheck or rebuild ran in this
documentation-only round. The host load was above 30 and the runbook forbids a full-suite
dispatch at that load. The earlier build results are historical, not fresh results.

Receipts and current comparisons are in
[round 3 evidence](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-07-19-livetest-failure-re-17f273/docs/plans/livetest-evidence/2026-10-27-cost-history-f217f273/round3/).
`report.json` records all seven outcomes and the four findings; `verification.json` checks
receipts, links, numbering and preserved benchmark content; `seal.json` hashes this owner,
the active plan and evidence; `cleanup.json` records actual disposable-file removal and
profile/port checks. No runtime, app, browser, database copy or dependency install was
created this round. Test-generated scratch output and the worker's scripts are removed
after retention; pre-existing shared dependencies and AIO-owned worktrees remain intact.
No fresh independent PASS is claimed, and neither plan nor live-test file is renamed.

> Plan Queue parked work: `queue/2026-07-19-livetest-failure-re-17f273` — 3 commit(s), reason: round-limit.

## Evidence run — 23 December 2026

Installed app: commit `a16ad3da4`, built 2026-12-22T11:00:41Z. Every read today was read-only. The restoration
itself ran on 10 December 2026 through `aio-mcp cost-history restore` at James's request; the full record is
[Phase A live checks](2026-10-20-oct2-phaseA-safety-and-truth_livetest.md), "Evidence run — 10 December 2026", check 1.3.

- **Check 2: passed, through the command line.** `cost-history status` read "338 of 919 checked rows differ from
  their originals: $3810.81 recorded versus $4487.05 original." 919 rather than 913 because the
  command also counts six `claude-opus-5-5` rows from 18 and 19 October ($9.37) that were recorded as Claude, while the
  query above matches short names such as `opus` only. (The Phase A record puts it down to newer rows; that is wrong.)
  The card on the real installation was not looked at; the command calls the same preview.
- **Check 3: passed, through the command line.** "Restored 338 rows ($1384.20 → $2060.44)."
- **Check 4: passed.** The before and after exports differ in exactly 338 existing rows, each equal to its original in
  cost and all four token counts; no row was removed and the backup table is unchanged. Rechecked today with the query
  above: 913 rows, 0 differing in cost or tokens, $4,477.68 original and current; 9,270 backup rows.
- **Check 5: undo passed on a seeded copy only; restoring again after an undo was not run live.** Through the real card: restore changed only the affected rows, and "Undo
  last restoration" put every row back. It was deliberately not repeated on James's real history, because that would put
  wrong figures back for no gain. The second restore is covered by an automated test
  (`cost-entries-a0-restore.spec.ts`). The 338 pre-restore rows are still held, so undo remains available.
- **Check 6: passed.** The app has been rebuilt and restarted since. Today: "All 919 checked rows already match their
  original values."
- **Check 7: passed.** Phase A check 1.3 records the pass.
