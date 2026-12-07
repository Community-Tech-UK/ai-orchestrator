# Live test: capability aae73017 (windows-pc-reachable)

Plan: [capability-aae73017-f8d4-4d00-b0ef-cb10151b09d4_plan.md](capability-aae73017-f8d4-4d00-b0ef-cb10151b09d4_plan.md)
Remediation flow: reproduced defects go to `livetest-remediation-register.md`; see `livetest-capability-repair-runbook.md`.
Prerequisite: windows-pc connected as a worker node (met on 29 and 30 Nov 2026; recheck before running).

## Finish the originating run: driver cleanup and local-first readback

Status 30 Nov 2026: close 27b (exit 0), the ten B cells and close 35b (exit 0, helper at ctx 229376 parallel 2) are DONE; see `_history.md` round 3. What remains, in order, once the other worker (2026-10-14 local-model plan, branch `queue/2026-10-14-local-model-plan-ex-7dbbde`) has run C1 12ST-04 on the 27B and closed that window:

Steps: 1. `node C:\Users\shutu\.orchestrator\_scratch\aio-transfers\round9-driver.js cleanup` (via a node agent on windows-pc); expect it to list only logs and receipts in `C:\Users\shutu\plan-ex-ab-r9`. 2. `lms ps --json` shows `qwen/qwen3.6-35b-a3b` at contextLength 229376, parallel 2. 3. `get_setting auxiliaryLlmRoutingMode` reads `local-first`.
Expected: cleanup exits 0 with no `server.key` or `config-*.json` left, the helper is as in step 2, routing is `local-first`. Scope of "left": the files this run's driver creates, i.e. `C:\Users\shutu\plan-ex-ab-r9` and driver-owned files directly in `aio-transfers` (`round9-driver.js`, `server.key`, `serving-window.json`, driver `config-*.json`). Other projects' evidence folders under `aio-transfers` (for example `work-finder-network-20261021\...\config-discovery.json`, written 21 Oct 2026) are not this run's residue and must not be deleted by it.
Why deferred: `cleanup` deletes the server key copy and configs that the other worker still needs for 12ST-04, and routing has to stay `off` while its window is open. Routing was `local-first` when this worker handed over; the other worker sets it `off` for its window and back afterwards.

## Evidence 7 Dec 2026 (resumed after provider usage wait; 09:30 to 09:35 UTC)

- Peer plan state: the peer's livetest document (`2026-10-14-local-model-plan-execute-ab_plan_livetest.md`, evidence run 30 Nov 2026) records C1 12ST-04 as run, "Cleanup: DONE (key, configs and uploaded driver removed from the PC; helper 229376/2; routing `local-first`)". That is the peer's claim; I have not confirmed steps 1 and 2 myself.
- Step 3 (routing): `get_setting auxiliaryLlmRoutingMode` returned `local-first` at 09:30 UTC. PASS, read by me.
- Steps 1 and 2 (driver `cleanup` listing, `lms ps --json`): NOT verified. `list_remote_nodes` showed `windows-pc` connected at about 09:29 UTC, then disconnected by 09:31 UTC (last authentication 1796635763950, a few minutes earlier). `run_on_node` refused twice (09:31 and 09:33 UTC): "no worker nodes are currently connected". `exec_on_node` cannot run `lms` or list files (only literal PowerShell output is allowed), so there was no read-only route. The Mac's `tailscale` CLI is not usable from this session (admin group only), so I could not check reachability from a second vantage point; the cause of the disconnect is not established.
- Nothing was changed on the PC and no runtime was created, so there is nothing to clean up. The cleanup command was deliberately not re-run blind: it deletes files, and the readback is the point of this check.
- Remaining: with windows-pc connected, run a read-only readback (`lms ps --json` shows `qwen/qwen3.6-35b-a3b` at contextLength 229376 and parallel 2; no `server.key`, `config-*.json` or `serving-window.json` under `C:\Users\shutu\plan-ex-ab-r9` or `aio-transfers`; nothing listening on port 1235). If any residue is listed, run `round9-driver.js cleanup` then.

## Evidence 7 Dec 2026 (verifier round 1 fix; readback at about 09:46 to 09:47 UTC, windows-pc connected)

Verifier finding: a `config-discovery.json` under `aio-transfers` fails the "no `config-*.json`" wording. Investigation: the file is `aio-transfers\work-finder-network-20261021\ssh-evidence-<id>\config-discovery.json` (365 bytes, modified 21 Oct 2026 10:40 UTC). That is a different project's SSH evidence, written about a month before this run's driver existed (driver files date from late Nov). It is not residue of `round9-driver.js`, so I did not delete it (deleting another project's evidence is outside this check's authority). I clarified the scope of "left" in the Expected line above instead.

Read-only readback by a node agent on windows-pc (nothing changed; agent terminated afterwards):
- `lms ps --json`: one model, `qwen/qwen3.6-35b-a3b`, contextLength 229376, parallel 2. PASS (step 2).
- `C:\Users\shutu\plan-ex-ab-r9`: 19 top-level files, all logs, CSV samplers, `receipt-start.json`, `receipt-stop.json`, `sampler*.ps1` and `serving-window.js` (a script, not `serving-window.json`). No `server.key`, no config files. Matches the cleanup expectation of "only logs and receipts".
- Recursive search of `aio-transfers` for `server.key`, `serving-window.json`, `round9-driver.js`, `config-*.json`: only the unrelated `config-discovery.json` above. No `server.key`, no `round9-driver.js` (the driver is gone, consistent with the peer's cleanup claim), no `serving-window.json`.
- Port 1235: 0 listeners.
- Step 3 (routing `local-first`) read earlier today by me: PASS.
- Step 1 (running `cleanup`): not needed. The driver script is already absent and no driver-owned residue remains, so there is nothing for it to delete; running it would fail on a missing file.

Result: all three steps pass within the clarified scope.

> Closure history: `capability-aae73017-f8d4-4d00-b0ef-cb10151b09d4_plan_livetest_history_6d1d64ffa7332b15cfee642471336a78d432934e102673ce9e8434fee7b20821_completed.md`.
