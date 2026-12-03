## Snapshot of 2026-10-14-local-model-plan-execute-ab_history.md

# Plan/execute A-B: round history

## Round 9, 28 November 2026 (branch queue/2026-10-14-local-model-plan-ex-7dbbde)

- Fixed the two round-8 helper follow-ups in `scripts/remote-checks/serving-window.js` (stop waits up to 15 s for the killed server; after reloading the helper it checks GPU memory against the pre-window reading and reloads once with full offload, else fails); three new specs, 30 pass. A failed start on the PC proved the rollback live (29,012 MiB back against 29,078).
- Served 35B, 27B and Flash-Next in turn on windows-pc (driver `round9-window.js.txt`; node agent runs only a plain Node driver because the agent shell mangled inline PowerShell). A2 passed for all three. A3: real 30,4xx-token prompt, Flash-Next gate PASS (740 prompt / 26.3 write, warm; 211 on the first cold request), PCIe gen 5 x16 under load. 35B at 30k wrote 242 tok/s, so round 8's 2.6 tok/s was not depth; LM Studio's log shows helper load attempts during windows (02:41, 02:57 aborted; 03:09 succeeded), the likely cause, unproven.
- Own mistake: first `speed-gate` run ignored an env var for the config and probed all arms through one port; the 27B/Flash rows were really the 35B; file kept as DISCARDED, re-run with `--config`.
- Ten Opus plans (about $14). C2 ten of ten: 3 solved (AIO-01, AIO-02, 12ST-02). C1 nine of ten: 2 solved (AIO-02, 12ST-02). 11 of 19 local cells ended "Prompt is too long" at the frozen 65,536 window.
- PC dropped off Tailscale at about 08:42 UTC (control server: offline, 2 h+); C1 12ST-04 runner stopped and nothing recorded for it. B matrix not run. The 27B window, key copy, unloaded helper remain on the PC; routing restored to local-first. Cleanup steps are in the livetest document.
- Evidence: benchmarks/plan-execute-ab/evidence/round9/ (report, driver, probes, sampler, run rows, patches, plans, generated partial pilot report). Key hash redacted in the committed driver.

## Round 8, 27 November 2026 (branch queue/2026-10-14-local-model-plan-ex-7dbbde)

- Resumed after the serving-window helper repair (capability 1a453891) landed on main. Used its `serving-window.js` (sha 6b907c58...) from main on windows-pc via a Codex node agent; benchmark key from Bitwarden through upload_to_node, deleted afterwards. Routing `off` then restored to `local-first`.
- A2 (35B): start exit 0; 401/401/200; sole listener 100.113.93.104:1235; native 2.60.0 flags as frozen. A4 (35B): real CLI Read/Edit/Bash smoke passed through the translator; native log: request 1 18,018 tokens 1,856 ms, request 2 21 new tokens 96.9 ms.
- A3 probe (35B, assembled real-task prompt): 29,675 / 29,671 tokens (under 30k, decision withheld); prompt 3,902 tok/s native; generation 2.60 tok/s native at that depth vs 230+ at 18k. Cause unproven. One idle PCIe read: gen 1, x16/x16.
- Close-down: first `stop` exit 1 (liveness checked right after kill), repeat exit 0. Helper came back at 8.4 GB GPU instead of 29.7 GB; reloaded with full offload (29,428 MiB, idle, ctx 229376, parallel 2). Temp key copies and script deleted on the PC.
- No cloud or judge spend. No source change in this worktree; evidence only in benchmarks/plan-execute-ab/evidence/round8/.
- Follow-ups: stop should wait for exit and reload helpers fully on GPU; explain the 30k-context slowdown before any local matrix.

## Round 7, 27 November 2026 (branch queue/2026-10-14-local-model-plan-ex-7dbbde)

- Applied the 27 Nov decision: `promptAmendment` field (additions only, validated), version stamped on new score rows, bank v3 with AIO-05, 12ST-03, 12ST-04 amended. Benchmark suite 24 files / 321 tests pass; repo typecheck, spec typecheck and lint pass (remote checks).
- Found round 6 mislabelled 12ST-04 (needs `showSaving` and a `pending` source state, not a module). Prompts now name them.
- Re-ran A/D/G on the three tasks with the real runner (system-temp workRoot, paid Claude and Codex runs, both judges). Zero of nine solved. AIO-05 and 12ST-04 fail on behaviour. 12ST-03 failed on `closed` (v1), then on nullable `url` after v2 named `closed` and test IDs. Arm A's 12ST-03 run in the second session was quarantined (scoring dependency receipt missing) and re-run alone.
- Judged (round a): D 0/5/1 and G 3/2/1 win/loss/tie against A across the three tasks; meaningless while no cell is solved.
- Spend about $33 to $36 (logged pilot total roughly $99 to $102 of $170).
- Windows PC: connected. Codex node task saw one llama-server (pid 32992) and 29,903 of 32,607 MiB GPU memory in use. Claude node task returned no reply. `exec_on_node` cannot run inventory commands (only curl https and literal PowerShell), so no serving, speed, tool or cache check ran.
- Cleanup: /tmp/plan-ex-ab-work and the temporary config removed.

## Round 6, 26 November 2026 (branch queue/2026-10-14-local-model-plan-ex-7dbbde)

- Read the plan Decisions (8 Nov): a disposable system-temp export for scoring is authorised.
- Verified `/tmp` writable and npm registry reachable (HTTP 200). Used absolute `workRoot` `/tmp/plan-ex-ab-work` in an untracked config.
- `runner.ts verify-task` for AIO-04, AIO-05, AIO-06, 12ST-01..04: all exit 0, fail-on-parent and pass-on-fixed. Fixed counts: 43, 8, 207, 6, 23, 32, 33 tests; damage checks exit 0.
- Strict rescores via a scratch driver (copy in round6/rescore-driver.ts.txt): 18 cells, patch sha256 / parent / before-after source identity all matched. First attempt mislabelled absent files as 'ABSENT' (receipts use null) and was cut off by a 280 s timeout; both were fixed and all 18 cells were rerun from scratch in three batches. Results: 12ST-02 A/D/G solved; all others failed (7 on a missing new-module import, 11 on assertions or the same compile error).
- Finding: AIO-05, 12ST-03, 12ST-04 hidden specs import module names absent from the prompts.
- Nothing run on windows-pc; no model or paid call; no source/test/config change. README isolation paragraph and evidence README updated; livetest doc gained a 26 Nov evidence run.
- Cleanup: /tmp/plan-ex-ab-work, -hist, -scripts, -tsx removed; untracked scratch tmpcfg removed.

## Merge of main into the queue branch (26 Nov 2026)

- 22 benchmark files conflicted because main holds an earlier snapshot of the same benchmark (landed 7 Nov, plus an 11-11 livetest report). The branch versions are later work (process-group cleanup, execution lifecycle, judge patch digests, runner stop); main's versions contained nothing the branch lacked, so the branch side was kept. Main's extra evidence files were kept as added.
- `src/shared/types/provider.types.ts` and `src/main/rlm/frontier-cost-attribution.ts`: main's direct change (`CLAUDE_PRICING_MODELS`) taken whole; the branch had only the older `CLAUDE_PINNED_MODELS` spelling.
- The plan file: main removed it from git (f4cc70357); accepted the deletion in the worktree. The root copy is unchanged and authoritative.
- Checks: benchmark vitest 319 of 320 passed; the one failure (`scoring-setup.spec.ts`, global module path) needs `node_modules/tsx`, missing from this worktree's stale install, unrelated to the merge. `tsc --noEmit` clean for the root, electron-check and benchmark configs. `frontier-cost-attribution` and provider tests: 76 passed.

## Round 10, 30 Nov 2026 (resume; PC back online, after 02:00 UK)

- Full report: `benchmarks/plan-execute-ab/evidence/round10/REPORT.md` in the queue worktree.
- `close 27b` exit 0 (left-over server stopped). First `open 35b` failed: with routing `local-first`, LM Studio reloaded the helper at 8192/4 and the server died loading. Recovery: unload, routing `off`, helper reloaded at 229376/2, `open 35b` OK (401/401/200).
- Peer worker (capability aae73017, same B matrix) was running at the same time; it ran B on my window, I stood down by message. Its ten B rows copied unchanged into pilot-r9 (root `_scratch/b-matrix-aae73017/`). B 1 of 10.
- `open 27b`, C1 12ST-04 recorded (out of context), 27B Edit smoke passed (Read, Edit, Bash, no tool errors).
- `close 27b` exit 0, helper readback 27,245 vs 27,245 MiB; driver `cleanup`; uploaded driver deleted; routing back to `local-first`; idle node instances terminated.
- Code: `serving-window.js` `restoreHelpers` now replaces an idle helper loaded at the wrong context/parallel (2 new specs, 32 pass). `npm run checks` all 7 pass.
- Judges not run (see report); stop rule not triggered, C2 not clearly better than C1, by hand.

## Round 11, 1 Dec 2026 (resume after the PC-reachability repair was set aside)

- Read Status, the round 10 report and the plan's steps. Everything the repair covered (PC reachable, B matrix, helper restore) was already done in rounds 3 and 10; the worktree had no uncommitted changes.
- Remaining open items all need a decision or spend from James: hosted sharing for arm E (B1), a bigger serving window for the 16 cut-off cells, replacing 12ST-03, the twenty extra tasks and 30-task run (B3), paid judges (they would mostly compare truncated attempts), and the subscription recommendation. None was started; no paid or PC call was made.
- Checks: `npm run test:quiet -- benchmarks/plan-execute-ab scripts/remote-checks` exit 0, 14 files, 437 tests (ran on the Windows PC test runner).
- No source change, no runtime created, nothing to clean up.

## Round 12, 1 Dec 2026, 12:47 UK (resume after James's "Sure" on the larger window and paid judges)

- Read Status, round 10 report, steps 10 to 14, serving-window.js and the runner config. `ctxSize` is already a serving-config value, so the bigger-window re-run needs no code change; it needs the PC GPU, which the plan allows only after 02:00 UK. At 12:47 nothing GPU-side was started, and no PC, paid or model call was made. No source change.
- Choice: judges are held until the 16 cut-off cells are re-run, so one paid pass judges final cells (spend still $66.28 of $170).
- Choice: 12ST-03 keeps its amended prompt for the pilot; replacing it now would discard every existing cell on it and cost new cloud runs. It is replaced when the 20 extra tasks are mined for the 30-task bank.
- Next session (start after 02:00 UK): `open` each model with a larger ctxSize starting 131,072 (helper unloaded, routing `off`), run only the "Prompt is too long" cells (B AIO-04/05/06/12ST-03; C1 and C2 12 of 20 by the run records), record window per model, `close`, restore routing `local-first`; then run both judges, regenerate the report, then mine the extra tasks.

## Round 13, 2 Dec 2026, 18:47 UK (resume after app restart)

- Read Status, git log and history. No uncommitted work in the worktree. The clock read 18:47 GMT, before the 02:00 UK start the plan sets for GPU work, so no PC, GPU, model or paid call was made and no source changed. Spend unchanged at $66.28 of $170.
- Added the night re-run, judging and report steps as the last section of the `_livetest.md` (deferred: needs a session starting after 02:00 UK, which this one cannot be). Rewrote Status in place with the 2 Dec pause rule.
- No runtime created; nothing to clean up.

## Round 14, 3 Dec 2026, 10:15 to 10:25 UK (James resumed the parked item)

- windows-pc showed disconnected (0 of 9 nodes). Cause: the Mac's Tailscale was stopped (`tailscale status`: stopped). `tailscale up` (sandbox off) re-registered it; windows-pc reconnected within about 3 minutes (precedent: the 22 Sep note).
- One read-only Codex inventory on the PC (instance terminated): GPU 29,197 of 32,607 MiB used, 5% busy; `lms ps` shows only the helper `qwen/qwen3.6-35b-a3b` at 229376/2, idle; no listener on 1235; Steam, Teams, Discord, Chrome, Notepad++ and LM Studio open on the desktop; old `plan-ex-ab-r9` folder holds logs, `serving-window.js` and receipts (no key printed or read).
- Choice: did not open a serving window. The 02:00 UK rule is for overnight runs on James's daily machine (rounds 12 and 13 read it the same way); a multi-hour takeover of the 5090 that also drives his screen, with the helper paused, during the morning was not clearly authorised. No paid call; spend stays $66.28 of $170. No source change; no runtime created.
- Next: a session that starts after 02:00 UK runs the livetest's night section. Tailscale on the Mac must be running first (`tailscale up`).

## Round 15, 3 Dec 2026, 10:50 UK (verifier round 1 failed the round-14 report)

- Finding: the report listed only the night re-run, judges and pilot report as deferred; the full 30-task run, final report and recommendation (steps 12 to 14, B3) were missing, so the open plan could not be accepted.
- Fix: added three sections at the end of the `_livetest.md` (full 30-task run and final report with subscription recommendations; arm E hosted sharing proof; cleanup residuals on the Windows PC) and corrected the B3 bullet, which still said "unauthorized" though James approved the run after a sound pilot on 27 Nov. The next report lists all four deferred checks under the same titles.
- No GPU, PC, paid or model call (daytime; the 02:00 UK rule). No source change; no runtime created; nothing to clean up. Spend stays $66.28 of $170.
- Why mining the twenty extra tasks was not started now: it follows a sound pilot (no judges yet) and the plan orders it before the full run; recorded as step 1 of the full-run section.
