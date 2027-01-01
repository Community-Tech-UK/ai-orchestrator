# Round 13, night of 3 to 4 December 2026: 27B (C1) re-run at a larger window

Unattended overnight run, started 02:10 UK, PC window closed 06:41 UK. Local only: no planner, judge or other paid call (spend stays $66.28 of $170, from the earlier logs).

## What was found before starting
`evidence/round12/` (committed 3 Dec) already holds larger-window re-runs from 2 Dec that the live-test document did not mention: B at 131,072 (clean, 4 cells: AIO-04/05/06, 12ST-03) and C2 at 262,144 (5 cells: AIO-03/04/06, 12ST-03/04). Only C1 (27B) had none, so this night re-ran C1 only. B and C2 were not repeated. (Round 12 has no REPORT; I did not read its scores.)

## Setup
Frozen backend 2.60.0, parallel 1, batch/ubatch 4096, 12 threads, Tailscale-only listener, key by file only; 401/401/200 and sole listener 100.113.93.104:1235 proved at each start. Routing read `off` at the start (not `local-first`; restored to `local-first` at the end). Frozen Opus plans from `round9/pilot-r9/plans`. Runs used `--local-only`, turn cap 75, wall 60 min, translator on 8900.

## Window 1: 131,072 tokens (INVALID for scoring)
The 27B loaded (32,097 of 32,607 MiB) but the card was full and generation ran at **1.12 tok/s** (PC server log, task 2621). AIO-01 timed out after 60 min with 11 turns. Row kept in `c1-131072-invalid/`; it measures memory spill, not the model. Conclusion: the 27B does not fit at 131,072 on the 5090 without spilling.

## Window 2: 98,304 tokens (valid): native probe 57 tok/s write, no spill
| Task | Result at 98,304 | At 65,536 (round 9/10) | Time / turns |
| --- | --- | --- | --- |
| AIO-01 | **solved** (hidden tests pass, damage ok) | fail (out of context) | 18 min, 68 |
| AIO-03 | fail: "Prompt is too long", compaction failed | fail (out of context) | 39 min, 77 |
| AIO-04 | fail: timed out at 60 min, gave up | fail (out of context) | 60 min, 96 |
| AIO-05 | fail (no context error; hidden tests fail) | fail (output-size error) | 23 min, 49 |
| AIO-06 | fail: "Prompt is too long" | fail (out of context) | 26 min, 62 |
| 12ST-03 | fail: "Prompt is too long", damage check failed | fail (out of context) | 19 min, 57 |
| 12ST-04 | **not run** (stopped: a 60-minute cell could not finish before the 07:30 deadline) | fail (out of context) | |

C1 at 98,304: 1 of 6 run solved (was 0 of those 6 at 65,536). Three of six still ran out of context.
Rows: `c1-98304/runs.jsonl`, patches and gzipped agent logs beside it, run logs `c1-98k.log`, `c1-aio01.log`.

## Not done
- C1 12ST-04 at the larger window.
- Judges (step 4): not run. Step 2 is incomplete (12ST-04), the 27B could not use the intended 131,072 window, and B/C2 larger-window rows are unreviewed, so judging now would pair unmatched sets. No pilot report regenerated with both windows for the same reason.
- Window for B/C2 was not re-opened; round 12 already has them.

## Restore (all read back)
`close` exit 0, helper `qwen/qwen3.6-35b-a3b` idle at 229,376 / parallel 2, no listener on 1235, key file removed from the PC, driver and serving-window copies deleted (the delete was accepted), target set back to `enrolled`, routing set to `local-first`, functional recheck healthy (worker, endpoint, model, canary ok). Left on the PC: logs and receipts in `C:\Users\shutu\plan-ex-ab-r13` (no secrets).
