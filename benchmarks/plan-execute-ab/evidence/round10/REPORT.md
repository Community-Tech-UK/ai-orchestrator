# Round 10, 30 November 2026: B matrix, last C1 cell and 27B Edit smoke run; local matrices now complete

**Status: whole experiment still INCOMPLETE** (judges, bigger-window decision, replacement for 12ST-03, 30-task run and the
subscription recommendation are open). All three local arms now have ten of ten cells at the frozen 65,536 window.
Authority: the coordinator's 29 Nov note in the repair plan (run the trial's local arms, pause/restore the helper, GPU
only after 02:00 UK). No model file was downloaded, replaced or deleted. No cloud spend this round.

## What ran (all PC steps through `run_on_node`/codex because `exec_on_node` refuses node scripts)

1. `close 27b` found a leftover window (server pid 3676) and stopped it: exit 0, helper restored at 229376 / parallel 2.
2. First `open 35b` **failed** ("server exited while loading", helper `lms ps` then showed context 8192 / parallel 4, TTL 1 h).
   With `auxiliaryLlmRoutingMode` = `local-first`, LM Studio brought the helper back at its defaults behind the driver
   (on-demand load), so the 35B server had no room, and the driver's restore then called the 8192/4 copy "already loaded"
   and failed on context/parallel. Recovery: `lms unload`, routing set to `off`, helper reloaded at 229376/2, `open 35b`
   again: 401 / 401 / 200 from the Mac, sole listener on the Tailscale address.
3. **A parallel worker (capability repair aae73017, same B matrix) was started at the same time.** It ran B on the window I
   had opened, I stood down by message (my own first B attempt died at the proxy port with no cell written), and it
   returned ten B rows (its report: `_scratch/b-matrix-aae73017/`, root checkout). I copied those rows and patches into this
   session unchanged: [runs-B.jsonl](runs-B.jsonl), [patches](patches/).
4. `open 27b` (routing `off`): 401 / 401 / 200. **C1 12ST-04** ran with the frozen plan: ended "Prompt is too long ·
   automatic compaction failed ... exceeded the 32000 output token maximum" ([row](runs-C1-12ST-04.jsonl), [log](c1-12st04.log)).
5. **27B Edit smoke (A4 closed):** same fixture as round 9 with the instruction "use the Edit tool (do not use Write)":
   tools Read, Edit, Bash; exit 0, no turn cap, zero tool errors; `answer.txt` = 42 ([agent log](smoke-27b-edit-agent.log)).
   Native log tail: follow-up requests evaluated 21 to 359 new tokens on an 18-19k context (prompt eval 107 to 207 ms),
   so the cache served them.
6. Closed the window: `close 27b` exit 0, helper readback 27,245 MiB against 27,245 before, `lms ps` 229376 / 2 / idle.
   Then driver `cleanup` (key copy, configs and transferred scripts removed; the uploaded driver deleted separately),
   no listener on 1235, routing back to `local-first` (read back).

## Results, one run per cell, hidden tests plus damage checks, bank v3

| Task | B 35B | C1 27B | C2 Flash-Next | A / G (strict) | D (strict) |
| --- | --- | --- | --- | --- | --- |
| AIO-01 | fail | fail (out of context) | solved | solved | solved |
| AIO-02 | solved | solved | solved | solved | solved |
| AIO-03 | fail | fail (out of context) | fail (out of context) | fail | fail |
| AIO-04 | fail (out of context) | fail (out of context) | fail (out of context) | fail | not eligible |
| AIO-05 | fail (out of context) | fail (output-size error) | fail | fail | fail |
| AIO-06 | fail (out of context) | fail (out of context) | fail (out of context) | fail | fail |
| 12ST-01 | fail | fail | fail | fail | fail |
| 12ST-02 | fail | solved | solved (web search for the quotation) | solved | solved |
| 12ST-03 | fail (out of context, looped, damage check failed) | fail (out of context) | fail (out of context) | fail | fail |
| 12ST-04 | fail | fail (out of context) | fail (out of context) | fail | fail |
| **Solved** | **1 of 10** | **2 of 10** | **3 of 10** | **3 of 10** | **3 of 9** |

Wilson 95% ranges over tasks: B 10% (2 to 40), C1 20% (6 to 51), C2 30% (11 to 60), A 30%, D 33%, G 30%.
"Prompt is too long" appears in 16 of the 30 local cells (B 4 by the agent logs, C1 and C2 12 of 20 by the run records
and logs), so the frozen window, not only the model, limits what these cells can show.
B's wall time was short (about 5.7 min average) because it gave up early in 3 cells and ran out of context in 4.

## Pre-agreed rules, evaluated by hand

The generated report cannot evaluate them: A/D/G rows for AIO-01 to AIO-03 came from `/tmp` rescore files deleted at the
end of round 9, and no retained score file exists for them (the round 9 table is the record). Not reconstructed.
- Speed gate (C2): PASS in round 9 (740 prompt / 26.3 write against 300 / 15).
- Stop rule (better of C1/C2 more than 25 points behind A on hidden tests): best local arm C2 3 of 10, A 3 of 10, gap 0,
  **not triggered**.
- C1 vs C2 (keep C2 only if it beats C1 by 20 points or two tasks): C2 3, C1 2, one task and 10 points,
  **C2 does not beat C1 clearly, so by the rule C2 is not kept for the full run.** That reading is inside the noise and is
  confounded by the context ceiling; do not treat it as a verdict on Flash-Next.

Regenerated report: [pilot-r10-report.md](pilot-r10-report.md) / [json](pilot-r10-report.json) (A/D/G rows only where score
files survive: 7 / 6 / 7; their time, token and cost columns are zeros, not data).

## Defect fixed this round

`scripts/remote-checks/serving-window.js` `restoreHelpers` treated a helper loaded at the wrong context/parallel as
"already loaded", so `close` failed and left the wrong copy in place (seen by both workers). It now unloads and reloads an
**idle** wrongly-loaded helper with the recorded settings, and refuses to replace a busy one. Two new specs (32 pass).
`npm run checks` (typecheck, spec typecheck, lint, LOC, UI hints, both builds): all pass.

## Not done, and why

- Judges: not run. They need A/D/G patches paired with B/C1/C2 patches per task and a spend decision; with 16 of 30 local
  cells cut off by the window the pairs would mostly compare a truncated attempt. Left pending.
- Re-running the cut-off cells with a larger window (Flash-Next first; the 27B probably cannot): a new serving setup, James's
  decision. B1 to B4, the replacement for 12ST-03, the twenty extra tasks, the 30-task run and the subscription
  recommendation are unchanged.
- Root cause of LM Studio reloading the helper at its defaults while routing is `local-first` is still not named; routing
  `off` avoided it for both windows.
- Two earlier D candidates remain excluded as before.

## Left on the PC

`gpu-sampler*.csv`, receipts, older server logs and `serving-window.js` in `C:\Users\shutu\plan-ex-ab-r9\` (driver `cleanup`
keeps logs); one old `serving-window-6b907c58.js` in the transfer folder. No key, config or listener remains.
