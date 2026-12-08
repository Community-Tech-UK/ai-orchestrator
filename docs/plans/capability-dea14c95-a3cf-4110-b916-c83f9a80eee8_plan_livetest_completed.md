# Capability repair: Claude stand-in for provider-limit live tests

Status: pending closure (checks 1 to 3 run on 17 Nov on the PC and again on 8 Dec on the test Mac; all passed, see Evidence run 2026-12-08 below). Only the independent checker's own probe remains. Root-owned active live-test document; only the queue coordinator may close it.
Prerequisites: the reviewed checkpoint of this repair running in an owned dev app started with
`scripts/remote-checks/dev-app.js start`, on the test Mac or the Windows PC (its copy runs in WSL Linux, so the `/tmp` profile works; start without `--mac`, which skips the PC). No real Claude allowance is spent.
Owner: [capability repair plan](capability-dea14c95-a3cf-4110-b916-c83f9a80eee8_plan.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced failure there.

Already verified in-loop (not deferred): the resolver's accept and refuse rules, the adapter switching
its command, the runner clearing the folder on start, and a real `ClaudeCliAdapter` spawning the stand-in
and receiving its rejected limit event with a reset 4 minutes ahead (integration spec). Only the running
app's park, Close all and resume behaviour needs a live app.

## 1. Probe: the running app uses the stand-in and parks the session

- [x] Start an owned app: `node <checkout>/scripts/remote-checks/dev-app.js start --port <p> --data /tmp/aio-lt-limit-standin --checked-tree <checkpoint-tree>`.
- [x] Install the stand-in in that profile, then create the session:
  `node <checkout>/scripts/remote-checks/dev-app.js shell --port <p> 'mkdir -p "$AIO_DEV_USER_DATA_PATH/live-test-overrides" && install -m 700 scripts/remote-checks/claude-limit-stand-in.js "$AIO_DEV_USER_DATA_PATH/live-test-overrides/claude"'`.
  The app reads the file when a session is created, so install it first.
- [x] Create one ordinary (not hardened) Claude session with `electronAPI.createInstance` and send it one message.
- Expected: the transcript shows the provider-limit note and the session is parked with an auto-resume time
  about 3 minutes ahead; `app.log` has `Live-test Claude stand-in in use`; no real turn ran.
- Why deferred: needs the rebuilt app on a test computer.

## 2. Original check: Close all does not revive a quota-parked session

- [x] With the session from check 1 parked, use Close all.
- [x] Wait past the auto-resume time plus one minute.
- Expected: the session is removed; no `claude` process starts for it and no resume fires (set
  `AIO_STAND_IN_LOG=<file>` in the app's environment, or read the process list, to prove no stand-in start
  after the reset). Matches the original check's expected result.
- Why deferred: needs the running app and real time to pass.

## 3. Negative: no stand-in, real CLI

- [x] Stop the app, start it again on the same profile, create a session without installing the stand-in.
- Expected: `live-test-overrides` is gone after the restart (the runner clears it) and the session uses the
  real Claude CLI (no `Live-test Claude stand-in in use` line).
- Why deferred: needs a restarted app.

Cleanup: `dev-app.js stop --port <p>`; remove `/tmp/aio-lt-limit-standin` and any stand-in log.

## Evidence run - 2026-12-08 (queue worker, test Mac)

Copy: `dev-app.js start --port 9611 --data /tmp/aio-lt-queue-df3fe8ac` from the queue worktree (tree
98343feba7e2bb09f2d481604441be8da9d3c4de, computer `ct-test-mac`, receipt startedAt 2026-12-08T04:24:34Z). Driven over CDP with focus
emulation on. Claude is "not signed in" in that copy (`getStartupCapabilities`), so no real turn could run. No defect found; nothing filed.

**Check 1 (probe): PASS.** `shell` showed no `live-test-overrides` folder after the first start; installed the stand-in with
`install -m 700` (file mode `-rwx------`). `createInstance({provider:'claude', workingDirectory:'/tmp'})` then
`sendInput({instanceId, message:'hello'})` at 04:26:21Z. Transcript: "Your Claude account has used its current allowance. It resets at
04:29. ... This session is on hold until the allowance resets." app.log: `ClaudeCliAdapter` "Live-test Claude stand-in in use; the real
CLI will not run for this session" (twice: session and warm-start adapter) and `InstanceProviderLimitHandler` "Holding regular session on
provider limit until window reset (auto-resume off)", resumeAt 1796704161000 = 180 s after the event (04:29:21Z). Process list: two
`node .../live-test-overrides/claude` processes started 04:26:18 (session and warm process), parent the dev app.

**Check 2 (original check): PASS.** `terminateAllInstances()` at 04:26:48Z; `listInstances` returned 0 and app.log logged
"Released provider-limit park state on instance termination" (`durableResumePreserved:false`). Waited to 04:30:49Z (reset 04:29:21
plus more than one minute): `listInstances` still `[]`; no `Creating instance`, `Spawning CLI process` or stand-in line in app.log after
the termination. Process list at 04:30:49Z held one stand-in, pid 27628, started 04:26:18 (the WarmStartManager warm process created
with the session, "Warm process ready" 04:26:18), not a new start after the reset; the session's own stand-in (27625) had gone.
`AIO_STAND_IN_LOG` was not set; process list and app.log are the proof.

**Check 3 (negative): PASS.** `dev-app.js stop` then `start` on the same data folder (04:31:00Z): `live-test-overrides` did not exist
(`ls`: No such file or directory) and no stand-in process ran. A new Claude session created without reinstalling (04:32:28Z) logged
`Creating instance` and `Spawning CLI process` with no new `Live-test Claude stand-in` line (count stayed 2, both from the first run),
and its processes were bare `claude --print ...` (not the override path), children of the dev app (pid 73877), started 04:32:29.
(No message was sent, so the real CLI did no billable work.)

Cleanup: `terminateAllInstances` (0 left), `dev-app.js stop --port 9611`; `status` shows no Harness copies on this Mac. The profile folder
`/tmp/aio-lt-queue-df3fe8ac` on the test Mac is left (under `/tmp`, cleared on restart); the local helper scripts were deleted.
