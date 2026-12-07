## Snapshot of capability-aae73017-f8d4-4d00-b0ef-cb10151b09d4_plan_history.md

# History: capability aae73017 (windows-pc-reachable)

## Round 1, 28 Nov 2026

- `list_remote_nodes` (about 11:15 local): `windows-pc` status disconnected, `lastAuthenticatedAt` 1795855040458; `ct-test-mac` is the only connected node.
- `tailscale status`: `9950x3d` (100.113.93.104) "offline, last seen 2h ago". `tailscale ping 9950x3d` timed out at 11:17:36.
- Searched `src/main/plan-queue/*.ts` and `scripts/remote-checks/` for a local-model preflight: none. `serving-window.js` validates Tailscale-only binds and runs on the PC.
- Source check: the originating B matrix steps are in `2026-10-14-local-model-plan-execute-ab_plan_livetest.md` (round 9 recovery, lines about 599-601).
- Decision: no code change. See the plan's "Refined proposal and decision".
- No runtime was created, so there is nothing to clean up.

## Round 2, 29 Nov 2026 (resumed by James)

- `list_remote_nodes`: `windows-pc` connected, address 100.113.93.104, latency 2 ms, workerAgent buildCommit matches ct-test-mac (f84a18e52), GPU RTX 5090, 0 active instances. `tailscale status`: 9950x3d active, direct 192.168.0.2:41641.
- `exec_on_node` accepts only curl or literal PowerShell output, so no shell probe was run; `run_on_node` would start a coding agent on the PC, which is more than a reachability check needs.
- Not run: the B matrix, `close 27b` / `open 35b` / cleanup. It mutates the PC's local-model serving setup and uses the round 9 driver from another worktree, which this plan has no authority over. Left in the livetest doc.
- Worktree has no changes against the branch; nothing to clean up.

## Round 3, 30 Nov 2026 (resumed by James; coordinator's 29 Nov authority note in Status; UK time 02:16 onward)

All PC steps ran through `run_on_node` (codex) because `exec_on_node` refuses node scripts. The driver was already on the PC (`aio-transfers\round9-driver.js`, sha256 023c7d48...231dec, equal to the round 9 copy). No model file was downloaded, replaced or deleted.

1. `close 27b` first call: exit 1. It killed a leftover server (pid 4804) and found LM Studio had reloaded the helper at ctx 8192 / parallel 4. Fix, inside the authority (restore the helper): `lms unload qwen/qwen3.6-35b-a3b`, then `close 27b` again: exit 0, helper reloaded, `lms ps` ctx 229376 parallel 2, GPU 27,236 MiB against 27,402 before.
2. Peer worker (2026-10-14-local-model-plan-ex-7dbbde) told me by message that it had run the same recovery and `open 35b` in parallel (about 02:16 to 02:22 UTC), set routing `off`, then stood down. My own `open 35b` then reported "serving-window.json exists" (its window was already open); read-only checks showed the 35B server pid 60724 sole listener on 100.113.93.104:1235, helper unloaded. I used that window.
3. B matrix, 35B, frozen plans from round 9, bank v3, runner copied from the parked branch HEAD into my scratch (since deleted), translator on 8900, key from Bitwarden into the environment only, workRoot in /tmp (deleted). Runs 02:25 to about 03:45 UTC, no infrastructure errors:

| Task | min | turns | hidden tests | damage ok | tool errors | notes | prompt tok/s | write tok/s | patch sha (12) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| AIO-01 | 13 | 73 | fail | yes | 1 | - | 4405 | - | 308aa2e28ebe |
| AIO-02 | 1 | 18 | solved | yes | 0 | - | 4838 | - | e9b2ac07dcaf |
| AIO-03 | 10 | 76 | fail | yes | 1 | - | 9855 | 506 | 43ec49fc0d41 |
| AIO-04 | 9 | 82 | fail | yes | 4 | - | 8395 | - | 7ffaa67b1102 |
| AIO-05 | 3 | 40 | fail | yes | 0 | gave up, empty patch | 9161 | 1062 | e3b0c44298fc |
| AIO-06 | 5 | 73 | fail | yes | 3 | empty patch | 11173 | 319 | e3b0c44298fc |
| 12ST-01 | 5 | 61 | fail | yes | 4 | - | 9776 | 475 | 36e22104f851 |
| 12ST-02 | 2 | 17 | fail | yes | 0 | - | 9818 | 508 | 06adf1c44011 |
| 12ST-03 | 3 | 92 | fail | NO | 7 | gave up, looped | 10081 | 512 | 2b6745ef5f08 |
| 12ST-04 | 8 | 80 | fail | yes | 2 | gave up | 10091 | 496 | 9fbeea3eabfd |

   B solved 1 of 10. "Prompt is too long" appears in the agent logs of AIO-04 (3), AIO-05 (2), AIO-06 (4) and 12ST-03 (2): the frozen 65,536 window again. The runner's report says arm A is missing (A/D/G live in the parked branch's session), so the stop rule is not evaluated here. Files: `/Users/suas/work/orchestrat0r/ai-orchestrator/_scratch/b-matrix-aae73017/` (runs.jsonl, report.md/json, patches, runner logs, config).
4. `close 35b` (routing was `off`): exit 0. LM Studio had again reloaded the helper under the server (GPU 8,610 MiB against 27,236, below the 75% line), so the driver unloaded and reloaded it once: `lms ps` ctx 229376 parallel 2, GPU 27,244 MiB.
5. `auxiliaryLlmRoutingMode` set `off` to `local-first` by me and read back `local-first`.
6. NOT run: the driver's `cleanup`. It deletes `server.key`, the configs and the transferred scripts, which the peer worker needs for the last C1 cell (12ST-04, 27B). Peer told by message to run it after its last close, and to set routing `off` before `open 27b` and back afterwards.
7. Local runtime removed: scratch runner copy and results, Bitwarden copy, /tmp work folder, proxy (gone). Nothing changed in the repository.

## Round 4 (30 Nov 2026): verifier finding on plan_queue_report_capability_probe

Finding: a valid, checked-tree receipt (sha256 ada01593...) was rejected twice with "Invalid orchestrator-tools RPC request JSON".
Root cause (read, not run against the verifier's receipt, which is gone): `handleLine` in `src/main/mcp/orchestrator-tools-rpc-socket.ts` mapped every `SyntaxError` to that message, including one thrown inside the handler. The handler (`validateCapabilityProbe`, `src/main/plan-queue/plan-queue-capability-plan.ts`) does `JSON.parse` of the receipt file; a receipt that does not parse (most likely a UTF-8 byte-order mark from Windows tooling, which `JSON.parse` refuses) therefore showed as a bad request. The receipt bytes themselves are not recoverable here, so the BOM is the likely, not proven, trigger.
Fix: the socket now labels only a failure to parse the request line as bad request JSON; handler errors keep their own message. The receipt reader drops a leading BOM before parsing (the digest still covers the exact bytes) and a receipt that is not JSON now says "The probe receipt is not valid JSON."
Tests added: socket spec (handler SyntaxError keeps its message) and capability-service spec (BOM+CRLF receipt accepted and retained byte for byte; broken receipt names itself).
Checks: targeted specs (socket, capability service, capability evidence) 77 passed; typecheck, typecheck:spec, lint, check:ts-max-loc all green (run on the Windows PC).
Not done: the runtime probe itself still needs the independent checker on a rebuilt app; the item stays open for it.
