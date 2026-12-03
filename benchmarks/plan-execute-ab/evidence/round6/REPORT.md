# Round 6, 26 November 2026: local scoring unblocked, controls and strict rescores done

**Status: whole experiment still INCOMPLETE.** This round closed the local scoring work
(original item 8's local part). Everything that needs the Windows PC, the paid planner/judges
or the thirty-task run remains open. No source, test, config or scoring-contract file changed.

## Why scoring is unblocked

The plan's Decisions block (James, 8 Nov 2026) authorises a disposable system-temporary export
for scoring controls and rescores, to be removed after use. Exports went to `/tmp/plan-ex-ab-work`
(no ancestor `node_modules`), so the unchanged ancestor-dependency guard passed. Each export
installed its own frozen lockfile (`npm ci` / `pnpm install --frozen-lockfile`). The npm registry
was reachable. Nothing linked current dependencies; the guard was not weakened. Node 24.22.1.

## Controls: ten of ten (was three)

`runner.ts verify-task` (unchanged) for AIO-04, AIO-05, AIO-06, 12ST-01..04. Every one:
parent hidden tests fail, fixed revision hidden tests and damage checks pass (exit 0).
Receipts: `controls/<task>/verification.json`.

| Task | Parent | Fixed |
| --- | --- | --- |
| AIO-04 | 2 of 26 tests fail (+ known missing-module collection failure) | 43 pass, 3 files |
| AIO-05 | collection failure: new module `./automation-run-provider-limit` absent | 8 pass |
| AIO-06 | 8 of 207 fail | 207 pass |
| 12ST-01 | 2 of 6 fail | 6 pass |
| 12ST-02 | 1 of 23 fails | 23 pass |
| 12ST-03 | compile failure: new component absent | 32 pass |
| 12ST-04 | compile failure: new modules absent | 33 pass |

AIO-05, 12ST-03 and 12ST-04 parents fail by a missing new module, not by an assertion. That
is a valid fail-on-parent but it is the "known-import" class; I did not separately prove the
exact import set for those three as was done for AIO-01/AIO-04.

## Strict rescores: eighteen of eighteen (nine already existed)

Driver: `rescore-driver.ts.txt` (inert text; not compiled). Per cell: fresh export of the parent,
frozen install, patch sha256 and parent sha checked against `strict-input-preflight.json`,
before/after source hashes checked (absent files recorded as null), `git apply`, hidden tests
from the fixed commit, unchanged `scoreRun`. Receipts: `rescores/<cell>/score.json`.

| Task | A (Opus) | D (Sonnet) | G (Codex) |
| --- | --- | --- | --- |
| 12ST-01 | fail (2 tests) | fail (2 tests) | fail (2 tests) |
| 12ST-02 | SOLVED | SOLVED | SOLVED |
| 12ST-03 | fail: missing module | ineligible input | fail: missing module |
| 12ST-04 | fail: missing module | ineligible input | fail: missing module |
| AIO-04 | fail (1 of 26) | ineligible input | fail (1 of 26) |
| AIO-05 | fail: missing module | fail: missing module | fail: missing module |
| AIO-06 | fail (7 of 207) | fail (7 of 207) | fail (7 of 207) |

Damage checks: clean on all AIO cells and 12ST-01/02; the 12ST-03/04 cells fail the spec
typecheck only because the hidden spec imports the same missing module.
Three D inputs (AIO-04, 12ST-03, 12ST-04) stay excluded; nothing was relabelled.

## Finding: seven cells measure filename guessing

For AIO-05 (3 cells), 12ST-03 (2) and 12ST-04 (2) the hidden spec imports a new module path the
outcome-only prompt never names, so a correct solution under another filename still fails. That
is a task-design weakness (the AIO-01 additions-only amendment was the same kind of problem).
Changing the bank would alter the scoring contract and invalidate retained rows, so I did not.
Recorded as a follow-up for the plan owner: either name the module in the prompt or add an
accepted-alias amendment before the pilot is reported. Until then these seven failures must not
be read as model capability.

## Not done (needs the Windows PC / paid calls / separate approval)

Local-model matrices (B, ten fresh C1, C2), the C2 real-prompt 30k speed gate, all-model
tool/cache acceptance (A2-A7), paid planner/judge pilot calls and judging, the pilot report and
stop-rule verdict, the thirty-task run (separate approval) and the subscription recommendation.
The Windows temporary-file cleanup rejection from round 4/5 was not retried. No model or paid
call ran this round.

## Cleanup

`/tmp/plan-ex-ab-work` exports are removed by the driver after each cell; `/tmp/plan-ex-ab-hist`
(extracted archive members), `/tmp/plan-ex-ab-scripts` and `/tmp/plan-ex-ab-tsx` are removed at the end.
