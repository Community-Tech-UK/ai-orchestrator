# Disposable worker sign-in policy: live check

Status: all five steps passed on 8 December 2026 against a live copy and a disposable worker on the Windows PC (see Evidence run below). Code, unit tests and static gates passed earlier (see the [history](capability-fa793918-1483-4e07-85e5-b7d8c6e79805_livetest_history_b04d48ff76fd994d75cafe583a510ec15f9025095aac72cdbb45c3ed3662f724_completed.md)). A completed sign-in is not shown and is out of scope for this check.

Plan: [capability repair fa793918](capability-fa793918-1483-4e07-85e5-b7d8c6e79805_plan.md). Original acceptance: "Real provider session on a disposable worker" in the [existing-blockers live test](2026-11-14-livetest-existing-blockers_livetest.md) (stays open there). Runbooks: [live-test campaign](livetest-campaign-runbook.md), [capability repair](livetest-capability-repair-runbook.md).

> **If a defect is reproduced:** read [the live-test campaign runbook](livetest-campaign-runbook.md), run `node scripts/next-lt-id.mjs --reserve`, record it in [the remediation register](livetest-remediation-register.md) as a new `LT-NNN` item and link an active remediation plan. Never add content to a closed `_completed` plan. Keep per-check evidence here and never record codes, tokens, environment values or credentials.

Never sign anything in during this check, never sign out or revoke, and never copy a login between homes. Use a throwaway email address (for example `probe@example.org`); the check needs no real account.

## Worker-local Codex sign-in policy on a disposable worker

- [x] Prerequisite: the reviewed checkpoint's files running on the PC through `dev-app.js start --pc` with its remote nodes server on a free port (not 4878), and a pairing token issued in that copy.
- [x] Steps: (1) `node scripts/remote-checks/dev-app.js worker-start --port <p> --coordinator-port <n> --codex-login-identity probe@example.org < token`. (2) Read the `AIO_DEV_APP_WORKER_RECEIPT` line. (3) From the copy's page over CDP read `electronAPI.remoteNodeList()` and find the receipt's node id. (4) `worker-stop`, then repeat (1) with no flag and read both again. (5) Try `--codex-login-identity 'a@example.org;id'` and read the refusal.
- Expected: (2) `codexLoginPolicy: true`. (3) The node's capabilities include `codexDeviceLogin: 1`. (4) The stop removes the worker folder and the node leaves the list; the flag-less worker's receipt has `codexLoginPolicy: false` and its capabilities have no `codexDeviceLogin`. (5) A usage refusal naming a plain email address; nothing is sent to the PC.
- Why deferred: needs a rebuilt copy and a worker running on the Windows PC. The Windows script cannot run in a unit test; only its call, environment hand-over and the text it sends are tested.
- What this does not show: a completed sign-in. The worker refuses the device-login route unless the coordinator link is verified TLS, and the real route needs the Browser Gateway approvals for the named account. A plain `ws://` disposable copy stops there; see the history file.

## Evidence run — 8 December 2026

Build: the queue worktree at tree `27185f04af5c8bdc57fde70d3ca0beae6fdf34a6` (branch equal to `main` at `ae5d798e5`, so the change is already landed). Copy started with `dev-app.js start --pc --port 9585 --data /tmp/aio-lt-queue-51021d8c`; it ran on `windows-pc` (needed because `worker-start` runs a Windows worker beside a PC copy). Page driven over CDP with focus emulation on. Remote nodes were saved (port 4979, host `127.0.0.1`, enabled) and the copy restarted with the same data folder so the server started with the setting on (server status read back: running, port 4979). Pairing tokens were issued in the page and piped straight into `worker-start` on stdin; none was printed or stored. No sign-in was attempted, nothing was signed out or revoked, and no login was copied.

| Step | Observed | Result |
| --- | --- | --- |
| 1 and 2: `worker-start ... --codex-login-identity probe@example.org` | Receipt (04:30 UTC): node `5e06b944-...`, name `lt-disposable-windows-worker`, workspace under `%TEMP%\aio-lt-winworker-9585`, `codexLoginPolicy: true` | Pass |
| 3: `remoteNodeList()` in the copy | The node is `connected` and its capabilities include `codexDeviceLogin: 1` (also `codexSpawnMetadata`, `codexHelperPolicy`, `codexThreadCredits`, `codexExecSkillsPolicy`) | Pass |
| 4a: `worker-stop` | Receipt: `processGone: true`, `folderGone: true`, `nodeRevoked: true`; `remoteNodeList()` then returned `[]` | Pass |
| 4b: `worker-start` with no flag (04:31 UTC, new node `26eb5a3e-...`) | Receipt `codexLoginPolicy: false`; the node is `connected` and its capabilities have no `codexDeviceLogin` key (the four other `codex*` capabilities are present, as before) | Pass |
| 4c: second `worker-stop` | Same receipt shape: process, folder gone, node revoked; list empty | Pass |
| 5: `--codex-login-identity 'a@example.org;id'` | `dev-app: --codex-login-identity takes one plain email address, the account the worker's Codex login must end up on`, exit 2 (run with stdin closed, so no token was involved). The node list stayed `[]` and a search of the PC's temp folder found no `aio-lt-winworker` folder, so nothing reached the PC | Pass |

What this does not show (unchanged): a completed sign-in. The route still needs a verified TLS link (this copy's server reports `requireTls: false`, plain `ws://`) and Browser Gateway approvals for the account. The 4c and 5 "nothing on the PC" check reads the PC's temp folder through the copy's Linux shell (`/mnt/c`), and the stop receipts' `folderGone` is the stronger evidence for 4.

Cleanup: copy stopped (`stopped the Harness copy on port 9585`, debugging port no longer answers); both workers stopped and revoked; my helper scripts and logs deleted. The copy's data folder under `/tmp` on the PC and the saved remote-node settings were in that disposable folder only. No defect reproduced, so nothing was added to the remediation register.
