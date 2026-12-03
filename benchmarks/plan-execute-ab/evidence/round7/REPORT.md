# Round 7, 27 November 2026: amended prompts, seven cells re-run

**Status: whole experiment still INCOMPLETE.** This round applied the 27 Nov decision (name the
required names in the prompts, rescore, keep old rows as history). Everything needing the Windows
PC's model serving, and the thirty-task run, is still open. No model ran locally.

## What changed in the code

- `types.ts`: `TaskDefinition.promptAmendment` (version, originalPrompt, reason, decidedAt);
  `ScoreBundle.contract.promptAmendmentVersion`.
- `task-bank.ts`: validation requires a fully recorded amendment and that the new prompt only
  *adds* text to `originalPrompt`. `scorer.ts` stamps the amendment version on new score records.
- `tasks/task-bank.json`: version 3. AIO-05, 12ST-03, 12ST-04 amended (`*-names-v1`; 12ST-03 also `-v2`).
  Old rows carry no `promptAmendmentVersion`, so they stay historical and are never read as amended.
- Specs: `task-bank.spec.ts` (+1) and `task-export.spec.ts`. Benchmark suite: 24 files, 321 tests pass.

## Correction to the round 6 report

12ST-04 was not a missing *module*: its failure was a missing API (`SaveFeedbackService.showSaving`,
and a `pending` source state). The prompt now names both. The "seven filename cells" were really
"seven cells that fail on a name the prompt never gives".

## Results under the amended prompts (one run per cell; old rows unchanged)

| Task | A (Opus) | D (Sonnet) | G (Codex) | What the hidden checks said |
| --- | --- | --- | --- | --- |
| AIO-05 | fail 5 of 8 | fail 4 of 8 | fail 5 of 8 | Module now found; real behaviour failures |
| 12ST-04 | fail | fail | fail | Now compiles; behaviour failures (e.g. "Saved" shown for skipped writes) |
| 12ST-03 (v1) | fail | fail | fail | Compile errors: `closed` signal missing; `url: null` not accepted |
| 12ST-03 (v2) | fail | fail | fail | `closed` and test IDs named; all three still stop on `Type 'null' is not assignable to type 'string'` (the spec passes `url: null`) |

Zero of nine solved. AIO-05 and 12ST-04 are now honest capability results. **12ST-03 is not**: its
specs pin many unstated details (nullable `url`, `data-testid` values, exact `navigate()` arguments,
focus behaviour), so each round reveals another. Stopped after one extra amendment; recommend
replacing 12ST-03 in the thirty-task bank rather than adding more names. Its rows must not be read
as capability. In round b, arm A's 12ST-03 run was quarantined (scoring dependency receipt missing, an
infrastructure fault, not a model failure) and re-run in round c.

## Spend (metered, from CLI totals)

Round a about $26.85 (A $13.82, D $1.47, planners $3.85, Claude judging $7.71); round b about $1.94
plus the quarantined A run (not itemised, at most a few dollars); round c $1.97. About $33 to $36 in
all, taking the logged pilot total from $66.28 to roughly $99 to $102 of the $170 ceiling. Codex
runs and judging draw on the ChatGPT plan.

## Windows PC (not done)

`windows-pc` is connected. Probed with a Codex node task: a `llama-server` process is running
(pid 32992) and the GPU shows 29,903 of 32,607 MiB used, so the helper models are loaded and the
serving proof needs the planned unload first. A Claude node task on the same machine returned no
reply (no assistant message). No serving, speed, tool or cache check was run.

## Cleanup

`/tmp/plan-ex-ab-work` and the temporary config were removed. Session folders stay in the
gitignored `_scratch/plan-execute-ab/`; reports, run rows and patches are copied here.
