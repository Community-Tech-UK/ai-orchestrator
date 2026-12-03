# Round 9, 28 November 2026: all three models served and measured, C2 and C1 matrices run

**Status: whole experiment still INCOMPLETE.** The Windows PC dropped off the network at about 08:42 UTC with the
C1 matrix nine cells in. The B matrix (35B, ten cells) and the last C1 cell (12ST-04) are not run, so the
pilot's stop rule cannot be evaluated. No judge ran. Opus planner calls for all ten tasks were paid (see Spend).

## What ran

1. **Helper repair** (`scripts/remote-checks/serving-window.js`, with specs): `stop` now waits up to 15 s for the killed
   server to exit instead of failing at once (round 8: first stop exit 1); after reloading the helper it reads GPU memory
   and, if the helper holds under 75% of what it held before the window, unloads and reloads it once with full GPU
   offload, then fails if it is still low. Specs: 30 pass. **Live proof on the PC:** a failed start rolled back and the
   helper came back at 29,012 MiB against 29,078 before; a later stop found LM Studio had already reloaded the helper
   by itself at 21,666 MiB against 27,495 before (above the 75% line, so accepted, see "Something reloads the helper").
2. **Windows PC, controlled windows** with the new helper, frozen backend 2.60.0, ctx 65536, parallel 1, batch/ubatch
   4096, threads 12, key by file only, Tailscale-only bind. For each of 35B, 27B and Flash-Next (with `--n-cpu-moe 999`)
   start exit 0, 401 / 401 / 200, sole listener `100.113.93.104:1235` owned by the started pid. Driver:
   `round9-window.js.txt` (the committed copy has the key hash redacted). Flash-Next serves the first of its three
   shards: `Qwen3.8-Flash-Next-UD-IQ4_XS-00001-of-00003.gguf`; the 27B is `Qwen3.8-27B-UD-Q6_K_XL.gguf`.
3. **A3, speed on a real 30k prompt, all three models** (`speed-gate.json`, `native-probes.jsonl`). The prompt is the
   AIO-04 task text plus real source files at the parent revision, 128,200 characters, **30,462 to 30,508 tokens**
   (round 8's 29.7k was just under the 30,000 floor; this tokenizer packs about 4.2 characters per token).

   | Model | Prompt tok/s (native, cold) | Write tok/s (native) | Gate-run reading (wall clock) |
   | --- | --- | --- | --- |
   | 35B | 13,300 to 13,700 | 241 to 243 | 11,988 / 283.5 |
   | 27B | 3,279 to 3,562 | 52 to 53 | 3,037 / 59.2 |
   | Flash-Next | 784 to 795 warm (211 on the very first request) | 21.2 to 21.5 | 740 / 26.3 |

   **Gate for C2 (Flash-Next): PASS, keep C2** (300 prompt / 15 write floors; `SPEED GATE PASS`). Honest caveat: the very
   first request after loading read 211 prompt tok/s (the model file is paged in from disk); every request after it was
   at or above 740. The gate was run on the warm model.
4. **PCIe under load (Flash-Next):** gen 5, width 16 of 16 on all 45 samples with GPU utilisation at or above 50%
   (peak 68%); gen 1 at idle. `gpu-sampler-flash.csv` (one line per 2.6 s: PCIe gen, width, utilisation, memory,
   clock, power, dedicated and system-memory use). Dedicated video memory 11.3 GB, system-memory spill 0.93 GB, flat.
   Not repeated for 35B and 27B; the 35B was seen at gen 5 x16 in round 4.
5. **The 2.6 tok/s at 30k tokens was not the context depth.** The same 35B at 30,455 tokens wrote at 242 tok/s three
   times in a row, and again at 283 tok/s through the real gate path. Round 8's slowdown has a likelier cause, see next.
6. **Something reloads the helper during a window.** LM Studio's own server log shows loads of `qwen/qwen3.6-35b-a3b`
   attempted at 02:41 and 02:57 UTC (both aborted: "Model is unloaded") and one that succeeded at 03:09, all while a
   window held the GPU; at the Flash-Next stop the helper was found loaded again (last used 06:47). That load is the
   likely cause of round 8: a 22 GB helper plus a 35B server cannot both fit in 32 GB, so the card spills to system
   memory. **Not proven** (the caller is not named in the log and nothing sampled memory in round 8). Harness routing
   was `off` the whole time, so whatever asks LM Studio for the helper is not controlled by that setting. For the
   cells: Flash-Next's own log shows 308 requests of 30 or more tokens at a median 21.6 tok/s, minimum 4.78 (a few
   short dips, 9 of 308 under 17), so the helper did not slow the matrix noticeably. Not checked for the 27B
   window (its log is still on the PC).
7. **A4, tool smoke for all three** (real Claude Code CLI through the translator, fixture "read answer.txt, set it to 42,
   run npm test"): all passed with zero tool errors and an independent `node --test` pass. Tools: 35B Read, Edit, Bash;
   27B Read, **Write**, Bash (it rewrote the file instead of editing; Edit use is shown in the C1 cells, 17 Edit calls);
   Flash-Next Read, Edit, Bash plus two ToolSearch calls (9 turns). Second-request cache: native logs show the cache
   serving each follow-up request (similarity 0.989 to 0.999, median 72 new tokens on 119 of Flash-Next's 319 requests;
   3 of 9 requests for the 27B and 3 of 15 for the 35B in their short windows).
8. **Frozen Opus plans for all ten tasks** (`pilot-r9/plans/`), written once and shared by C1 and C2.
9. **C2 matrix (Flash-Next, ten of ten)** and **C1 matrix (27B, nine of ten; 12ST-04 interrupted by the PC outage and
   not recorded)**, hidden tests plus damage checks, one run per cell, amended bank v3 prompts:

   | Task | C2 Flash-Next | C1 27B | A / G (strict) | D (strict) |
   | --- | --- | --- | --- | --- |
   | AIO-01 | solved | fail (out of context) | solved | solved |
   | AIO-02 | solved | solved | solved | solved |
   | AIO-03 | fail (out of context) | fail (out of context) | fail | fail |
   | AIO-04 | fail (out of context) | fail (out of context) | fail | not eligible |
   | AIO-05 | fail | fail (output-size error) | fail | fail |
   | AIO-06 | fail (out of context) | fail (out of context) | fail | fail |
   | 12ST-01 | fail | fail | fail | fail |
   | 12ST-02 | solved (used web search for the quotation) | solved | solved | solved |
   | 12ST-03 | fail (out of context) | fail (out of context) | fail | fail |
   | 12ST-04 | fail (out of context) | not run | fail | fail |
   | **Solved** | **3 of 10** | **2 of 9** | **3 of 10** | **3 of 9** |

   Wilson 95% ranges over tasks: C2 30% (11 to 60), C1 22% (6 to 55), A 30%, D 33%, G 30%. Every gap to A is inside the
   noise (C2 0 points, C1 minus 8). The generated report is `pilot-r9-report.md` (A/D/G rows there are strict outcomes
   only; their time, token and cost columns are zeros, not data, see the retained 30 October report for those).
10. **Finding: 11 of the 19 local cells ended "Prompt is too long".** With the frozen 65,536-token window the agent ran
    out of room and Claude Code's automatic summarising failed ("summarization produced empty response", or an output
    size error). So a share of the local failures says the *setup* ran out of context, not that the model could not
    code. This is not an infrastructure fault in the quarantine sense (the setting is the one the plan froze), but it
    must be read before any C1/C2 conclusion. Flash-Next keeps only 11 GB on the card and could take a much larger
    window; the 27B at 30 GB probably cannot. Changing it is a new serving setup and a decision for James.
11. **Stop rule and C1-vs-C2 rule: not evaluable** (C1 has nine of ten cells and there is no B). On what exists the
    stop rule would not fire (best of C1/C2 is level with A) and C2 does not beat C1 clearly (one task).

## Mistake caught and kept out of the record

My first `speed-gate` run ignored the environment variable I used for the config and probed all three arms through one
port, so its "27B" and "Flash-Next" rows were really the 35B. That file is kept as
`speed-gate-DISCARDED-all-arms-hit-35b.json`; every row in `speed-gate.json` came from a run that named its config
(`--config`) and a window loaded with that model.

## Spend

Ten Opus planner runs: about 122k output tokens, 10.2M cache reads, 0.93M cache writes, roughly $14 at list prices
(not an invoice). The logged pilot total moves from about $99 to $102 to roughly $113 to $116 of the $170 ceiling.
No judge ran, no Codex or Sonnet coder ran, local arms cost nothing metered.

## Not done, and why

- **PC offline from about 08:42 UTC.** Tailscale's control server reports `9950x3d` offline ("last seen 2h ago" at
  10:46), so this is not just my connection; the PC's worker also left Harness. Nothing I hold reaches it.
- **B matrix (10 cells), C1 12ST-04, B1/B2/B3/B4, 30-task run, subscription recommendation, judges.**
- **Left on the PC, needing a person or the PC's return:** the 27B window is still open (record
  `C:\Users\shutu\plan-ex-ab-r9\serving-window.json`): the Harness helper is unloaded, the key file `server.key` and
  config files are still in that folder, and the transferred scripts are in the transfer folder. First actions when
  the PC is back are in the livetest document (`close 27b`, then `cleanup`).
- Harness helper routing was set back to `local-first` at the end of this round, with the helper still unloaded.

## Follow-ups found

- Find what asks LM Studio to load the 35B helper while a window is open and stop it for the window's length (routing
  `off` does not). Until then every window can be slowed or can fail to load.
- Decide whether to re-run the 11 out-of-context local cells with a larger window (new serving setup; Flash-Next first).
- The node-agent path blocks prompts containing words like "shared" together with "browser" or "window", and finished
  agents hold slots until terminated (`terminate_node_instance allIdle`), which stopped a start with
  "Worker at capacity (10 instances)".
- 12ST-02 is only "solvable" by looking up a quotation online; C2 did so, A/D/G may also have. Treat it as a
  web-access task, not a coding one, when reading rates.
