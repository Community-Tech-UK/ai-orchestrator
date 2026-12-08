# Capability repair 7d41221e: live checks for the isolated Windows worker fixture

Plan: [capability repair plan](capability-7d41221e-2d4e-4edd-83e5-bfbe7cbd0e05_plan.md).
Originating check: LT-SC-7, Windows worker sidechat on windows-pc.

> Reproduced defects belong in `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (reserve with `node scripts/next-lt-id.mjs --reserve`). Read [the campaign runbook](livetest-campaign-runbook.md) first. Keep evidence here.

## Prerequisites

- Use the reviewed checkpoint's `scripts/remote-checks/dev-app.js` from its own checkout. Rebuild is done by `start`; nothing local restarts.
- The PC (`windows-pc`) must be reachable over the remote-check SSH channel. Check from a second vantage point before calling it down (a banner timeout from one source is a rate limit, not an outage).
- Port choices: a free debugging port, and a remote nodes server port that is not 4878.

## Check 1: worker joins an isolated copy on the PC and is removed cleanly

Why deferred: needs a rebuilt copy on the PC (about 5 to 25 minutes) and a live pairing token from that copy.

1. `node scripts/remote-checks/dev-app.js start --pc --port <p> --data /tmp/aio-lt-winworker-<name>`; keep the `AIO_DEV_APP_RECEIPT`.
2. In the copy over CDP, set `remoteNodesServerPort` to a free port (not 4878), host `127.0.0.1`, `remoteNodesEnabled` true; restart the copy so the setting is on at launch; issue `remoteNodeIssuePairing({ label: 'lt-disposable-windows-worker' })`.
3. Pipe the token: `printf '%s\n' "$TOKEN" | node scripts/remote-checks/dev-app.js worker-start --port <p> --coordinator-port <n>`. Never put the token in an argument.
4. Expected: exit 0, an `AIO_DEV_APP_WORKER_RECEIPT` with a node id and a `...\aio-lt-winworker-<p>\work` workspace; the copy's `electronAPI.remoteNodeList()` shows that node connected, platform win32; `windows-pc` (production) is unchanged.
5. Run LT-SC-7 checks 1 and 2 against this node (`forceNodeId` = receipt node id, workspace path from the receipt).
6. `worker-stop --port <p>`; expected exit 0 (it can take up to a minute: it waits for the copy to drop the dead worker's connection), receipt `processGone: true, folderGone: true, nodeRevoked: true`; `remoteNodeList()` no longer lists the node at all (not even as disconnected); no `aio-lt-winworker-<p>` folder in the PC's Windows temp folder.

## Check 2: the worker never outlives its copy, and survives the SSH session that started it

Why deferred: needs a live PC and a running copy.

1. After step 4 above, close the SSH session; from a new one confirm a `node.exe` whose command line holds `aio-lt-winworker-<p>\` is still running and connected.
2. Run `dev-app.js stop --port <p>`; expected output includes `stopped the disposable Windows worker`, no such `node.exe` remains and the folder is gone.
3. Restart-safety: run `worker-start` twice with the same token; the second prints `joined: true` and no second process exists.

## Check 3: an interrupted worker-start removes what it started

Why deferred: needs a live PC and real WSL interop; the tests use a stand-in PowerShell, so they cannot show that ending the Linux side also ends the Windows side.

1. With a running copy on the PC (step 1 above), start `worker-start` as in Check 1 and, while it is starting (before it prints a result), cut it off: press Ctrl-C, or `kill` the local `ssh` process.
2. From a new SSH session wait about 15 seconds, then run `worker-stop --port <p>`; expected: receipt `processGone: true, folderGone: true` with nothing for it to remove (status `stopped`), no `node.exe` holding `aio-lt-winworker-<p>\`, no such folder in the PC's Windows temp folder, and no `winworker` file in the copy's folder on the PC.
   Also expected: if the worker had already signed in, `dev-app.js` says its node was revoked in the copy and `remoteNodeList()` does not list it.
3. Also run with `AIO_WINWORKER_START_SECONDS=2` set on the PC side for one start; expected: the answer says it was cut off and removed again (cleanup confirmed), and the same absence of process and folder.

Round 4 note: checks 1 (steps 3 to 6), the second-start join, the SSH-cut case of check 3 (step 1 to 2) and the survival of the worker after its SSH session ended were run once by the implementer on the real PC; evidence is in the history file. The checker still has to run them from the reviewed checkpoint. The `AIO_WINWORKER_START_SECONDS` bound (step 3) and a start cut by Ctrl-C were not run on real WSL.

## Evidence run: 2026-12-08 (queue livetest worker, reviewed checkpoint, real Windows PC)

Setup: checkpoint tree `11feb28c5d4f819cf98a73dfdb3cac4d9618c892`, copy started with `dev-app.js start --pc --port 9887 --data /tmp/aio-lt-queue-65b08aab` (receipt `computer: windows-pc`, `mode: dev`; started 03:51 UTC, restarted 03:53 and 04:01 with the same data folder). Remote nodes settings written over CDP (`remoteNodesServerPort` 49887, host `127.0.0.1`, enabled) and the copy restarted so they were on at launch. Pairing tokens issued over CDP and piped straight into `worker-start`; none printed or stored. Every start below used `--coordinator-port 49887`. Production `windows-pc` (node `bb62e3ee…`) was read through `list_remote_nodes` before and after: same `workerAgent.startedAt`, same pairing, `activeInstances` 0, never touched.

**Check 1: PASS (all six steps).**
- Steps 1 to 4: `worker-start` took about 21 s (including issuing the token), exit 0, `AIO_DEV_APP_WORKER_RECEIPT` with `joined: false`, a node id, workspace `C:\Users\shutu\AppData\Local\Temp\aio-lt-winworker-9887\work`. The copy's `remoteNodeList()` showed exactly that node: `status connected`, `platform win32`, one working directory (the workspace).
- Step 5, LT-SC-7: created a Claude session in the copy with `forceNodeId` = the receipt node id and the receipt workspace (`executionLocation` remote, same node id). `sideChatCreate` then `sideChatSend` "Which directory are you in? Reply with only the absolute path." at 03:57:55 UTC; the saved chat held the assistant answer `C:\Users\shutu\AppData\Local\Temp\aio-lt-winworker-9887\work` (the parent's Windows directory; the chat's `currentInstanceId` ran on the worker, no local process). This was a real Claude turn on the Windows worker (provider sign-ins are shared with the installed worker by design).
- Step 6, offline send: `worker-stop` took about 40 s, exit 0, receipt `status stopped, processGone true, folderGone true, nodeRevoked true`. Sidechat sends during the drop (+6 s, +16 s) and after it settled each returned `SIDE_CHAT_SEND_FAILED: Forced worker node "<id>" is unavailable (disconnected)` and, once the node was gone, `(not found)`; none ran locally and none used the interrupt/adapter wording of LT-1141. `remoteNodeList()` then returned `[]`. A process check through the PC's Linux space found no `node.exe` with `aio-lt-winworker-9887` in its command line and `Test-Path` of the temp folder was `False`.

**Check 2: PASS.**
- Step 1: the starting ssh session had ended; from a new `dev-app.js shell` session, `node.exe` pid 8572 whose command line held `...\aio-lt-winworker-9887\dist\worker-agent\index.js` was running and the node was `connected`.
- Step 3: `worker-start` run twice with the same token (held in a shell variable, never printed): the second printed `joined: true`, exit 0; one `node.exe` only (count 1) and one connected node.
- Step 2: with a fresh worker running (pid 71672), `dev-app.js stop --port 9887` printed `stopped the disposable Windows worker for the copy on port 9887` then `stopped the Harness copy`. A direct check with the copy stopped (ssh to the PC, not through the copy) found count 0 and the folder gone.

**Check 3: PASS, with one timing note.**
- SSH cut (step 1 to 2): a first attempt cut too late (the start had already finished; ignored) and one pgrep attempt matched my own shell (invalid; ignored). Valid run: local `ssh` child of `worker-start` killed 4 s into the start. Answer: "the worker's start on the Windows PC gave no answer. What it left was removed." and "the worker's node ... was revoked in the copy and is no longer listed." After 15 s `worker-stop` printed `stopped`, `processGone true, folderGone true, nodeRevoked true`; no `node.exe`, no temp folder, no `winworker` mark under the copy's folder on the PC (only the port's empty lock file remains, as before), roster empty of that node.
- Ctrl-C (SIGINT to the local `worker-start` and its `ssh` child, as a terminal sends it) 4 s into a start: `worker-start` printed nothing more. At +15 s the worker process was already gone but the temp folder was still there; it was gone at +23 s (next poll) and stayed gone. So the far side removes everything on its own, but allow about 25 s, not 15, before judging. `worker-stop` afterwards printed `stopped`, `processGone true, folderGone true, nodeRevoked true`. Signalling only the Node process (not its ssh child) leaves the far-side start to finish normally; that is not what Ctrl-C does and is not a defect of this control (`dev-app.js` has no SIGINT handler; the far side reacts to the ssh connection ending).
- `AIO_WINWORKER_START_SECONDS=2` (step 3): set on the PC side by running one start through a throwaway ssh wrapper that prefixed the remote command (deleted afterwards). Answer in 5 s, exit 1: "the worker's start was cut off or ran too long, so it was removed again (cleanup confirmed)". After it: count 0, folder `False`; a plain `worker-stop` then reported `stopped`, `nodeRevoked true`.

Notes, none a defect against these checks:
- Once the build is cached a start takes 1 to 7 s here (18 to 21 s the first time), so an interrupt has to be sent within a second or two to land mid-start.
- Stopping the whole copy with a worker still joined (Check 2 step 2) leaves that node's saved record (`disconnected`) in the copy's data folder; `worker-stop` revokes it, copy `stop` does not. It lives only in the disposable data folder, and I revoked it over CDP.
- The documented 12-times busy retry was not exercised.

Cleanup: copy stopped (`dev-app.js stop --port 9887`), no Windows worker process or folder left on the PC (checked after stop), `dev-app.js status` lists only other sessions' copies, temporary ssh wrapper and scratch scripts removed, no sessions of mine remain (the copy's data folder under `/tmp` stays on the PC as documented). No defects reproduced, so nothing added to the remediation register. The repaired control does not mark the original LT-SC-7 passed; the coordinator reruns that check.

> Closure history: `capability-7d41221e-2d4e-4edd-83e5-bfbe7cbd0e05_livetest_history_2059970d2afe03e27614ea8eedf5a715e68c379cb750426dcfe469b88e3d00ff_completed.md`.
