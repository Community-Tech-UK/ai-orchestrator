# Hardened test child from a Plan Queue live-test worker: live check

> **If a defect is reproduced:** read [the campaign runbook](livetest-campaign-runbook.md), reserve an id with `node scripts/next-lt-id.mjs --reserve`, and record a new LT-NNN item in [the remediation register](livetest-remediation-register.md). Keep per-check evidence in this document.

Plan: [capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_plan.md](capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_plan.md)

Originating check: "Create a fresh local Codex session with hardened mode enabled and observe the progress prompt and failed-command prompt in the installed app" ([2026-10-15-codex-exec-progress_livetest.md](2026-10-15-codex-exec-progress_livetest.md)). This document only proves a queue worker can now create, read, message and remove that hardened child itself. The originating document stays open until its own checks are run and recorded there.

## Prerequisites and reason for deferral

- A build containing this change is running: either a dev-app copy started with `dev-app.js start --checked-tree <checkpoint tree>` (on the test Mac, a Mac with Codex signed in), or the installed app rebuilt and restarted from Terminal or Finder (never with live sessions running).
- Codex is signed in on that Mac. The test Mac has no Codex login, so this needs James's own Mac or another signed-in Mac, with the queue run kept on that Mac.
- A Plan Queue `livetests` run (or a running capability repair) whose worker can call the tools: the tools `plan_queue_livetest_child_start`, `_read`, `_message`, `_remove` appear in the worker's tool list only after the app is rebuilt.
- Why deferred: the unit tests prove the service, ownership, refusals, cleanup and tool wiring with a fake instance manager, and the build, lint and type checks pass. They cannot prove a real jailed Codex session starts, shows progress, and is removed. That needs a rebuilt app, a signed-in Codex and a Mac outside the Harness sandbox.

## Check 1: A worker creates, watches and removes a hardened Codex child

1. In the running build, start a `livetests` run on a scratch document whose worker is a signed-in provider on that Mac. Have the worker call `plan_queue_livetest_child_start` with `{"provider":"codex","name":"progress-check","task":"Say “Starting the progress check.”, run rtk proxy node -e 'setTimeout(() => console.log(\"Progress check complete\"), 5000)', then say “Finished the progress check.” Do not edit files or contact any services."}`. Expected: an answer in the same turn with `childId`, `hardened: true`, and the worker's own working folder.
2. While the five-second command runs, call `plan_queue_livetest_child_read` with that id. Expected: `status` busy, `hardened` true, and the opening line and command activity already in `output`.
3. After it finishes, read again. Expected: chronological output, no second combined transcript, `status` idle only after completion.
4. Call `plan_queue_livetest_child_message` asking it to run `rtk proxy node -e 'process.exitCode = 2'`, explain the failure, then run `rtk proxy node -e 'console.log("Recovery check complete")'`. Expected: it answers `queued` at once; a later read shows the failed command as a failed command, not a crash, and the recovery command still ran.
5. Find the child's start-up line in the app's `app.log`. Expected: `Codex adapter using exec mode (hardened mode requires subprocess isolation)`, and no `sandbox_apply` or `Seatbelt probe failed` error.
6. Call `plan_queue_livetest_child_remove`. Expected: `removed`; the session is gone from the session list; a further read says no such child.

Expected overall: the opening text and command activity while busy, chronological output, a failed command distinguishable from a crash, idle only after completion and the hardened mode-selection log line, with no manual UI step. This is the originating check's observation, made by a worker.

## Check 2: Refusals and bounds

Each expects a plain error and no child created:

1. `provider` "auto" (rejected before the service) and `provider` "gemini" (not tested in the jail).
2. A worker whose run is on another computer (the Windows PC): "not supported for remote instances".
3. A worker in an ordinary `plans` run (not a capability repair), and the run's triage agent.
4. A third `start` while two children are live.
5. `read`, `message` or `remove` with the id of another worker's child, of the worker's own session, or of an ordinary session.

## Check 3: Cleanup when the owner ends

1. Start a child, then end the worker's session (the run finishing, or terminating the worker).
2. Expected: within a few seconds the child is removed with it. If the app was restarted while a child existed, the next `start` by any worker removes that orphan.

Why only now: needs the rebuilt app, a signed-in Codex on a Mac, and a live queue worker.

## Evidence run — 2026-12-08 (queue worker, installed app on James's Mac)

Run by the Plan Queue worker for this document, calling the four `plan_queue_livetest_child_*` tools directly from its own session (they were present in the worker's tool list, so the running app contains this change). No dev app was started: the check is about the tools a worker has in the running app, and Codex is signed in on this Mac. Times are from `app.log`, subsystem `PlanQueueLivetestChild` (owner session `cz7gwyeom`).

### Check 1: PARTIAL. Tools work end to end; the command-run observations cannot pass because of LT-1200 (already open)

| Step | Observed | Result |
| --- | --- | --- |
| 1 `start` | Same turn answer: `childId x0i1nfxgq`, `provider codex`, `hardened: true`, `workingDirectory` = the worker's own worktree. | Pass |
| 2 read while busy | Two reads straight after start gave `status: busy`, `hardened: true`, `totalLines: 2` (the task text and the "token limit can't act during a turn" system line). The opening line was not yet there. The five-second command never ran (below), so the busy window was only model start-up time. | Not shown |
| 3 read after finish | After about 20 s: `status: idle`, `hardened: true`, lines in order: task, system note, `Starting the progress check.`, `Finished the progress check.` plus "The command was blocked by the sandbox: `Operation not permitted`". One transcript, chronological, idle only after the turn ended. No command-activity line appears in `output` at all (the failure is only visible in the assistant's words). | Order and idle: pass. Command activity: not shown |
| 4 `message` | Answered `queued: true` at once. The child ran all three commands I named (the two `rtk proxy node` ones and a plain `node -e`) and each printed `sandbox-exec: sandbox_apply: Operation not permitted`, exit 71, before Node started. The "failed command" was therefore the jail refusing every command, not the exit code 2 asked for, and the recovery command did not run. It was reported as a refused command, not a crash. | Fail (LT-1200) |
| 5 `app.log` | Present at 1796702525774: `Codex adapter using exec mode (hardened mode requires subprocess isolation)`, after `Spawning CLI under Seatbelt hardened mode` (8 writable roots, worker worktree first). No `Seatbelt probe failed` line and no `sandbox_apply` line in `app.log` (the error is in the child's command output only). | Pass |
| 6 `remove` | `removed: true`; `app.log` `Live-test hardened child removed` for `x0i1nfxgq`, with the session terminated and its transcript mined; a further `read` says "No live-test child with that id was started by this session (it may already be removed)." I did not look at the app's session list in the UI (no UI step available to a worker). | Pass (UI list not looked at) |

**Defect: this is LT-1200, unchanged.** Every shell command in a hardened, non-YOLO Codex session fails with `sandbox_apply: Operation not permitted` because Codex wraps each command in its own Seatbelt inside Harness's (the exec adapter passes `--sandbox read-only`: `src/main/cli/adapters/adapter-factory.ts` `sandboxMode: options.yoloMode ? 'danger-full-access' : 'read-only'`, `src/main/cli/adapters/codex-exec-adapter.ts` `buildArgs`). I reproduced it through the new worker tools, so it is now reproducible by a worker without any manual step. No new LT item filed: the register's LT-1200 row already owns it ("needs a decision on what a hardened, non-YOLO Codex session may write"). Check 1's "failed command distinguishable from a crash, then a recovery command still ran" stays unproven until LT-1200 is decided and fixed, then this document's step 4 is rerun.

### Check 2: PARTIAL

| Case | Observed | Result |
| --- | --- | --- |
| 1 `provider: "auto"` | Rejected before the service: `Name the provider, for example "codex"; "auto" is refused.` No child. | Pass |
| 1 `provider: "gemini"` | `Cannot start a hardened test child: Hardened mode is not supported for Gemini yet. Start this session without hardened mode, or use Claude.` No child. | Pass |
| 2 worker on another computer | Not run: this worker is on the Mac, and no worker run on the Windows PC was available. | Not run |
| 3 worker in an ordinary `plans` run, and the triage agent | Not run: this worker belongs to a capability repair/livetests run and I cannot make another kind of run. | Not run |
| 4 third `start` with two live | Started `xo3y25f0s` as the second child (fine), then a third: `Cannot start a hardened test child: this session already has 2. Remove one first.` No third child. | Pass |
| 5 ids that are not yours | `read` with my own session id (`cz7gwyeom`), an ordinary session id (`celie2j70`) and an invented id, and `message` and `remove` with an invented id, all returned `No live-test child with that id was started by this session (it may already be removed).` I did not send `message` or `remove` with the ids of my own session or a real ordinary session, since a refusal that failed would have hit a live session; and I had no second worker's child id. | Read refusals pass; message/remove on a real foreign id not run |

### Check 3: PARTIAL (owner-ends half passed; orphan-after-restart half not run)

A worker cannot end its own session and then read the result, so this half was read from `app.log` in a later session (2026-12-08, second round). Second child `xo3y25f0s` was deliberately left running when the first round reported. Times are `app.log` timestamps:

| Time (ms) | Event |
| --- | --- |
| 1796702629163 | `Live-test hardened child started` for `xo3y25f0s`, owner `cz7gwyeom` |
| 1796702683940 | `SupervisorTree` `Unregistered instance` `cz7gwyeom` (the worker ended) |
| 1796702683971 | `HistoryManager` `Archived instance` `xo3y25f0s` (31 ms later) |
| 1796702683972 | `SupervisorTree` `Unregistered instance` `xo3y25f0s` |

Result: the child was ended and unregistered 32 ms after its owner, well inside "a few seconds". Pass. Caveat: there is no `Live-test hardened child removed` line for `xo3y25f0s` (that line is only written by the explicit `remove` tool, as seen for `x0i1nfxgq`), so the cleanup ran through the instance-termination path, not the tool's log line. I did not look at the app's session list in the UI.

Not run: the second half, "if the app was restarted while a child existed, the next `start` by any worker removes that orphan". That needs an app restart with a live child, and restarting Harness with live sessions running is not allowed. It stays open.

### Cleanup

First child removed explicitly; second child ended with its owner (Check 3). No dev app, automations, settings or files were created; nothing outside this document was edited.

## Status after verification round 1 (2026-12-08, second worker session)

On main: yes (this landing commit)
The verifier's two findings are not code problems, so nothing was changed in the worktree and no check was reworked around them:

- **Check 1 (commands never run) stays open and needs a human decision.** LT-1200 owns it: every shell command in a hardened, non-YOLO Codex child dies with `sandbox_apply` exit 71. The only quick way past it, `danger-full-access`, would break the read-only guarantee this feature exists to give, so I did not take it. Needs James to decide what a hardened, non-YOLO Codex session may write; then rerun Check 1 step 4 (exit-2 command, then recovery command).
- **Check 2 stays partial and needs a different environment.** Not exercised: a worker on the Windows PC ("not supported for remote instances"), a worker in an ordinary `plans` run and a triage agent, and `message`/`remove` with a real foreign child's id (needs a second worker's live child). Each needs a live Windows worker, a plans-run worker and a second worker-owned child; this worker has only its own capability-repair/livetests session. The refusals that could be run (auto, gemini, third start, read with foreign ids, message/remove with invented ids) pass, above.
- **Check 3** moved from "not run" to "owner-ends half passed" using the existing log; the restart-orphan half is still open.

## Verification round 2 (2026-12-08, third worker session)

### Finding 1 (Check 1 step 4 stays open): needs James's decision, not worked around

LT-1200 is still `reproduced`, not fixed (register row). Every shell command in a hardened, non-YOLO Codex child dies with `sandbox_apply` exit 71, so the exit-2 command and the recovery command cannot run. The only way past it is `danger-full-access`, which removes the read-only guarantee this feature exists to give, so I did not take it. Needs James to decide what a hardened, non-YOLO Codex session may write; then an LT-1200 repair; then rerun Check 1 step 4.

### Finding 2: the documented Windows-worker route was tried; it cannot reach the remaining refusals

Run on a disposable dev copy (`dev-app.js start --pc`, port 9662, then stopped), 2026-12-08 about 04:37 to 04:45 UTC:

| Step | Observed |
| --- | --- |
| `start --pc` | Copy built and ran on the Windows PC. `getStartupCapabilities()` there: no AI tool installed or signed in (Claude, Codex, Antigravity, Copilot, Cursor all "not installed"), hardened mode "only works on a Mac, so it's off here". |
| Remote nodes on at launch (port 4979, host 127.0.0.1), restart with the same `--data`, pairing token piped to `worker-start` | Worker `lt-disposable-windows-worker` connected (`platform win32`, `supportedClis` listed claude, codex, antigravity, copilot, cursor, opencode). Receipt `nodeRevoked: true`, `processGone: true`, `folderGone: true` after `worker-stop`; copy then stopped; `status` shows no copy of mine left. |
| Calling `plan_queue_livetest_child_*` as a worker, triage agent or ordinary-run worker in that copy | **Not possible.** These tools are offered only to a model session the queue itself created with the worker or checker role, and each call carries that session's own capability secret (`orchestrator-tools-rpc-client.ts`). The test copy's controls start a run (`planQueueLiveTestFixtureStart`, a fixed sample plan) but give no way to hand a worker, triage agent or remote-node session a scripted prompt, or to call the tools as that session. Extracting a session's capability secret to call the tools myself would be spoofing, so I did not. |

Result for the remaining cases: still **Not run**, now with a recorded attempt and a named missing control (reported as a capability gap: a test-copy control that calls the four child tools as a chosen owned session).

### Deferred checks (still open)

- **Check 2 case 2: worker on another computer is refused.** Steps: in an owned test copy with a Windows worker joined (route above), have a worker-role session running on that node call `plan_queue_livetest_child_start` with `{"provider":"codex","task":"x"}`. Expected: "not supported for remote instances", no child. Why deferred: no way to drive a worker-role session on the node (above).
- **Check 2 case 3: ordinary `plans` run worker and triage agent are refused.** Steps: in an owned test copy, from a worker of an ordinary `plans` run (and from the run's triage agent) call `start`. Expected: "Hardened test children are for a running live-test run or capability repair only." (worker) and "Only a Plan Queue live-test worker or checker can use hardened test children." (triage), no child. Why deferred: same missing control.
- **Check 2 case 5: `message` and `remove` with a real foreign child id.** Steps: two worker sessions each own a child; worker A calls `message` and `remove` with worker B's child id and with its own session id. Expected: "No live-test child with that id was started by this session", B's child untouched. Why deferred: needs a second worker's live child; same missing control.
- **Check 3 second half: orphan removed by the next `start` after a restart.** Steps: start a child, restart the app that owns it with the child kept, then call `start` from any worker. Expected: the orphan is removed. Why deferred: needs a hardened Codex on a signed-in Mac, a restart (not allowed with live sessions on James's Mac), and the same missing control.
- **Check 1 step 4 and the busy-window part of step 2.** Blocked by LT-1200 (above).

No code was changed in the worktree this round. Nothing left running: the dev copy and its Windows worker are stopped and removed.

## Verification round 3 (2026-12-10, resumed worker, owned dev copy on the test Mac)

Run on a disposable dev copy: `dev-app.js start --port 9662 --data /tmp/aio-lt-queue-92913690 --mac --needs codex` (it started on `ct-test-mac`, tree `98eb477a2268`, Codex reported ready by `getStartupCapabilities()`), driven over CDP with focus emulation on. The repair listed at [the capability repair runbook](livetest-capability-repair-runbook.md) (row "Call the live-test child tools as a chosen queue session") was present in the copy: `planQueueLiveTestFixtureStart({kind: 'livetests'})`, `planQueueLiveTestChildCallerCreate`, `planQueueLiveTestChildCall`, `planQueueLiveTestChildCallerRemove`. Two fixture runs were made (one `livetests`, one `plans`, worker `claude`, checker `codex`); four stand-in callers on them (worker A, worker B, a worker in the `plans` run, a triage session). Times are from the copy's `app.log` (subsystems `PlanQueueLivetestChildCall`, `PlanQueueLivetestChild`).

### Check 1 step 4 (and the busy window of step 2): still FAIL on a second computer, LT-1200

The hardened Codex child on the test Mac (a different computer from James's Mac, as the earlier finding asked) fails the same way:

- Child `xly588us9` (provider codex, `hardened: true`) answered a plain "Probe" reply, so Codex is signed in and the child runs.
- Message asking for `node -e 'setTimeout(...5000)'`: `status` read `busy` six seconds later with the opening line `Starting the progress check.` already in `output` (this part of step 2 is shown). The command never ran: the assistant said "the command runner was blocked by the workspace sandbox", then `Finished the progress check.`.
- Step 4 message (`node -e 'process.exitCode = 2'`, explain, then `node -e 'console.log("Recovery check complete")'`): `queued: true` at once; the child reported both commands as exit code 71 with `sandbox-exec: sandbox_apply: Operation not permitted`. No exit-2 failure and no recovery output were ever produced, so "a failed command shown as a failed command, then the recovery command still ran" cannot be shown.
- Step 5 on this copy: `Live-test hardened child started` then `Codex adapter using exec mode (hardened mode requires subprocess isolation)` (1796938351657); no `Seatbelt probe failed` line.

So LT-1200 is not specific to James's Mac. No new LT item: LT-1200 already owns it and is still `reproduced, not fixed` and waits on a decision about what a hardened, non-YOLO Codex session may write. Passing `danger-full-access` would remove the read-only guarantee, so it was not tried. Step 4 stays open until LT-1200 is fixed.

### Check 2: refusals (all but the remote-computer case now run)

| Case | Observed | Result |
| --- | --- | --- |
| 1 `provider: "auto"` / `"gemini"` | As before: `Name the provider ... "auto" is refused.` / `Hardened mode is not supported for Gemini yet.` No child. | Pass |
| 2 worker on another computer | Not run. The control makes stand-in callers that run on the copy's own computer only (a stand-in cannot run on a node), so no caller on a Windows worker can be made. The refusal text `not supported for remote instances` is proven only by the unit test `plan-queue-livetest-child.spec.ts:163`. | Not run (no control) |
| 3 worker in an ordinary `plans` run | `Refused: Hardened test children are for a running live-test run or capability repair only.` No child. | Pass |
| 3 triage session | `Refused: Only a Plan Queue live-test worker or checker can use hardened test children.` No child. | Pass |
| 4 third `start` with two live | Second child `xl1jal8qe` started; third: `Cannot start a hardened test child: this session already has 2. Remove one first.` | Pass |
| 5 `read`, `message`, `remove` with another worker's real child id (`xly588us9`, started by worker A; caller worker B) | All three: `No live-test child with that id was started by this session (it may already be removed).` A's child then read `idle` with 3 lines and no trace of B's "hello from the wrong worker" message. | Pass |
| 5 B using worker A's session id, B's own session id, and (as A) the ordinary session `c4vb8exer` and A's own session id, for `read`/`message`/`remove` | Every one refused with the same message; `listInstances` shows `c4vb8exer` and both callers still present and idle afterwards. | Pass |

### Check 3: cleanup when the owner ends

- Owner-ends half: passed in round 1 (child unregistered 32 ms after its owner).
- Restart-orphan half: **not demonstrable, and not shown.** Twice a child was left running under a live caller and the copy was restarted with the same `--data`: (1) a normal `stop` then `start`, the child `xly588us9` was ended by the stop (`Archived instance` 1796938492771); (2) a hard kill of the copy's own process (pid on port 9662 only) then `start`: the next boot's `SessionRecoveryInitialization` "Startup autosave archive finished" archived the child `xfur5o75p`, its caller and the fixture workers (`archived: 3`) and `listInstances` after boot did not contain them. Harness does not keep a child alive across a restart in a test copy, so no orphan (a live child whose owner is gone) can be made to exist, and `reapOrphans()` at the next `start` had nothing to reap. What is verified: no child survives a normal or a hard restart of the copy. What is not verified: the orphan-reaping line itself, which only the unit test `plan-queue-livetest-child.spec.ts:311` covers.

### Cleanup

Both fixtures removed (`planQueueLiveTestFixtureRemove`, `cancelledRun: true`); `listInstances` was empty afterwards; the copy on port 9662 stopped (`dev-app.js stop`, then "no computer has a Harness copy on port 9662"). The copy's data folder `/tmp/aio-lt-queue-92913690` stays on the test Mac under `/tmp` (the copy is stopped so `dev-app.js shell` can no longer reach it). The other copy on port 9742 and its worker belong to another job and were left alone. No setting, account, automation or file outside this document was changed.

### Deferred checks (current)

- **Check 1 step 4: failed command then recovery command.** Steps: hardened Codex child from a `livetests` worker (or the stand-in caller above), `message` it to run `rtk proxy node -e 'process.exitCode = 2'`, explain the failure, then run `rtk proxy node -e 'console.log("Recovery check complete")'`; read after it settles. Expected: a failed command (exit 2) shown as a failed command, not a crash, and `Recovery check complete` printed. Why deferred: LT-1200 (every command in a hardened non-YOLO Codex child exits 71 at `sandbox_apply`, reproduced on James's Mac and on the test Mac), which waits on a decision about what such a session may write.
- **Check 2 case 2: a worker on another computer is refused.** Steps: with a Windows worker joined to a test copy, have a worker-role session running on that node call `plan_queue_livetest_child_start` with `{"provider":"codex","task":"x"}`. Expected: "not supported for remote instances", no child. Why deferred: no control can place a caller on a node (the stand-in runs on the copy's computer and fixtures keep their jobs there); only the unit test covers it.
- **Check 3 second half: an orphan is removed by the next start after a restart.** Steps: start a child, restart its app keeping the child alive but not its owner, then call `start` from any worker. Expected: the orphan is removed. Why deferred: a restart (normal or killed) archives every session in a test copy, so no orphan exists to be reaped; only the unit test covers the reaping.

## Verification round 4 (2026-12-11, resumed worker, owned dev copy on the test Mac)

Run after both repairs named in the park note landed (`capability-77a3288d-…_plan_completed.md`: a stand-in caller can be placed on a worker computer; `capability-cceafec5-…_plan_completed.md`: `planQueueLiveTestChildOrphan`) and after the LT-1200 code (`codexSandboxMode` in `hardened-adapter-config.ts`, used at `adapter-factory.ts:343`) reached `main`. The worktree was level with `main` (`ef9ddfdf7`), so the copy contained all three.

Copy: `dev-app.js start --port 9662 --data /tmp/aio-lt-queue-92913690 --mac --needs codex`, started on `ct-test-mac`, tree `efc29716546dd60b861c18fb6016a17b4f01b3c7`, `getStartupCapabilities()` showed Codex `ready`. Driven over CDP with focus emulation on. Fixtures (`kind: 'livetests'`, worker `claude`, checker `codex`) and stand-in callers made with the controls in the capability repair runbook. Times are the copy's `app.log` epoch milliseconds, subsystems `PlanQueueLivetestChild`, `CodexCliAdapter`, `PlanQueueLivetestChildOrphan`.

### Check 1: PASS (all six steps, on the test Mac)

Caller `ifbuvkg05` (worker stand-in), child `xmonpqh6m`.

| Step | Observed | Result |
| --- | --- | --- |
| 1 `start` | Same call returned `childId xmonpqh6m`, `provider codex`, `hardened: true`, `status initializing`, `workingDirectory` a folder inside the stand-in caller's own folder. | Pass |
| 2 read while busy | Four reads three to four seconds apart, all `status: busy`, `hardened: true`. Read 2 had `[assistant] Starting the progress check.`; read 3 had `[tool_use] Running command: /bin/zsh -lc "rtk proxy node -e 'setTimeout(...)'"` while still busy; read 4 had `[tool_result] Progress check complete` and `Finished the progress check.`. | Pass |
| 3 read after finish | `status: idle`, six lines in order (task, system note, opening line, command, result, closing line), one transcript, no second combined copy. | Pass |
| 4 `message` | `queued: true` at once. Later read (`totalLines: 14`, `idle`): `[tool_use] Running command: ... 'process.exitCode = 2'`, `[tool_result] Exited with status 2`, the assistant explained the failure as exit status 2 (not a crash), then `[tool_use]` the recovery command and `[tool_result] Recovery check complete`. | Pass (this was the LT-1200 failure in rounds 1 to 3; no `sandbox_apply` and no exit 71 now) |
| 5 `app.log` | 1796965701973 `Codex adapter using exec mode (hardened mode requires subprocess isolation)`, directly after `Spawning CLI under Seatbelt hardened mode` (`writableRootCount 7`). No `sandbox_apply` or `Seatbelt probe failed` line for the child. | Pass |
| 6 `remove` | `removed: true`; `listInstances` before had the child, after did not; a further `read` answered `No live-test child with that id was started by this session (it may already be removed).` | Pass (session list read through `listInstances`, not looked at in the UI) |

This is the observation the originating check asks for, made through the worker tools with no manual UI step. I did not rerun the LT-1200 `touch` refusal; that belongs to LT-1200's own acceptance in the Codex exec progress document.

### Check 2: PASS (every case now run)

Cases 1, 3, 4 and 5 passed in round 3 and were not repeated beyond what follows. Case 1 (`gemini`, on the running fixture): `Hardened mode is not supported for Gemini yet. Start this session without hardened mode, or use Claude.`, no child.

**Case 2, worker on another computer: PASS.**
- Joined a disposable Windows worker to the copy: copy on the test Mac with `remoteNodesServerPort 4979`, host the Mac's Tailscale address, enabled, copy restarted with the same `--data`; token issued in the copy and piped (never printed) to `dev-app.js worker-start --port 9662 --coordinator-port 4979`. Receipt: `computer windows-pc`, `copyComputer ct-test-mac`, node `1f157606-38b8-4322-a890-f6688fd6bdbf`, `lt-disposable-windows-worker`.
- `planQueueLiveTestChildCallerCreate({fixtureId, role: 'worker', nodeId})` on the then-running fixture returned the node id; `planQueueLiveTestChildCall({tool: 'start', args: {provider: 'codex', task: 'x'}})` answered `Refused: Cannot start a hardened test child: Hardened mode is not supported for remote instances (Phase A is local macOS only). Start the child on this computer, or without hardened mode.`. No new session appeared in `listInstances` (before and after compared).
- The wording is "not supported for remote instances", as this document expects. Limit stated by the control's own runbook row: the stand-in's scripted agent runs on the copy's computer; only its recorded placement is the worker, and the tool's refusal is judged from that placement. A first attempt on a fixture that had already completed was refused earlier, with "running live-test run or capability repair only", so the case was repeated on a fixture started in the same script.

### Check 3: PASS (both halves)

- Owner-ends half: passed in round 1 (child unregistered 32 ms after its owner); not repeated.
- **Restart-orphan half: PASS with the stand-in the repair provides.**
  1. `planQueueLiveTestChildOrphan({action:'make'})`: child `iv6p5zdnv`, `ownerId retired-owner-2ec0388e-…`, `ownerPresent: false`.
  2. Stopped and restarted the copy with the same `--data`: `status` showed `records: 1, children: []` (the restart ended it: `Archived instance` 1796965794015), the fixture was still listed, `listInstances` empty.
  3. `{action:'restore'}`: child `id493ki6e`, same owner id, `ownerPresent: false`.
  4. A `start` as a caller on a completed run was refused ("running live-test run ... only") and the orphan stayed, because the tool checks the run before it reaps; so a new running fixture and two valid callers (C, D) were made and C called `start` with `provider: 'gemini'`.
  5. That `start` was refused for the provider, and `status` then showed `id493ki6e` as `removed`, `ownerPresent: false`; `listInstances` showed callers C and D and the parent still there. `app.log`: 1796965894261 `Live-test restart orphan made`; 1796965929235 `Archived instance`; 1796965929238 `PlanQueueLivetestChild` `Live-test child ended` with `reason: "owner gone or ended"`.
- What this does not show: a real Codex child being reaped (Harness keeps no real child across a restart, and the stand-in has no provider). It shows the real `start` tool in the running app ending a live child whose owner is gone, before the start is judged, and sparing the valid callers.

### Cleanup

All callers removed, all three fixtures removed (one with a run cancelled), orphan record cleared, the parent session terminated, `listInstances` empty. `worker-stop` receipt: `processGone: true`, `folderGone: true`, `nodeRevoked: true`. The copy stopped (`dev-app.js stop --port 9662`); its scratch folders on the test Mac were deleted. The copy's data folder `/tmp/aio-lt-queue-92913690` (log and databases only) remains under `/tmp` on the test Mac. Settings changed in the copy only (`remoteNodes*`); nothing in James's app, accounts or files outside this document was changed. No new defect, so no register entry; LT-1200's register row is unchanged (it still reads "pending independent verification"; this round is live evidence for it, recorded here only).

### Deferred checks (current)

None. Every step of Checks 1 to 3 has current evidence above.

> Closure history: `capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_livetest_history_64df26ff34604e30c665714d3be4e3edb4287f9e4d72a3eab505415d6de39ce3_completed.md`.
