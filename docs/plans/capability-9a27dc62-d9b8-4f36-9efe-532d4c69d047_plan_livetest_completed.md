# Live checks: form-made job placement control (capability 9a27dc62)

Plan: [capability-9a27dc62-d9b8-4f36-9efe-532d4c69d047_plan.md](capability-9a27dc62-d9b8-4f36-9efe-532d4c69d047_plan.md). Prerequisite: a copy built from the reviewed checkpoint, started with `dev-app.js start --mac` (or `--pc`) on the test Mac or PC, never on James's Mac. Defects go through [the remediation register](livetest-remediation-register.md) as described in AGENTS.md.

## Stand-in test Mac is staged and read back

> Passed (2026-12-22)

Steps: start the copy; from its page over CDP call `electronAPI.liveTestTestMac({action:'set', nodeName:'live-test-worker'})`, then `{action:'status'}`; save a job in a scratch folder with `electronAPI.automationCreate` (a one-off in the future, provider claude, no execution authority); call `{action:'status', automationId}`; call `{action:'clear'}` and `status` again.
Expected: `set` returns `armed: true`, one machine `live-test-stand-in` on `darwin` named `live-test-worker`, `useThisMac: false`, `workerConnected: false`. The job's `placement` is `prefersOtherComputer: true`, `executionAuthority: false`, `rule.onlyNodeIds: []` with no `stayHere` (it would wait). After `clear`, `status` returns `armed: false`, and the computer's real `remote-checks/config.json` is byte-for-byte unchanged throughout.
Why deferred: needs a rebuilt app on the test Mac or PC, which the worker cannot start from its own session.

## Rejected and absent in the wrong places

> Passed (2026-12-22)

Steps: call `liveTestTestMac` with `{action:'set', nodeName:'../x'}`, `{action:'set', nodeName:'a', host:'b'}` and `{action:'status', automationId:'x'}` before any `set`. In a normal (not live-test) Harness, check the method returns "No handler registered".
Expected: `VALIDATION_FAILED`, `VALIDATION_FAILED`, `LIVE_TEST_TEST_MAC_NOT_ARMED`; no handler in a normal app.
Why deferred: needs the running copy; the normal-app half must not be run against James's installed app, so it is read from source (handler registers only when `isHarnessLiveTest()`).

## A form-made job runs on a connected worker (B1a), waits when it is away (B1b), stays in a Git repository (B1c)

> Passed (2026-12-22)

Steps: join a worker named as in `set` to the copy (campaign runbook worker rows) with Claude signed in; save the job with `automationCreate`; run it; read the session's location. Then stop the worker and save another (waits with the stated reason); then use a folder inside a Git repository (stays here with the "Running on this Mac" line). Stop the worker and the copy.
Expected: the first session runs on the worker, the second stays waiting with "Waiting for the test Mac", the third runs here with the stated line.
Why deferred: needs a signed-in Claude worker and provider turns; this is the originating LT-B1a to LT-B1c check, which the coordinator reruns after landing.

## Evidence run — 2026-12-22

Build: queue worktree at `301d79a94` (contains the landed `7ff0565a3`), tree `634f258d27c6f443cd4576928ab9ed206636f160`, unchanged. Disposable copy on the test Mac (`dev-app.js start --mac`, port 9515, data `/tmp/aio-lt-queue-4665367f`), driven over CDP with focus emulation. Claude was ready in the copy.

### Stand-in test Mac (passed)

- `set {nodeName:'live-test-worker'}` returned `armed: true`, one machine `live-test-stand-in`, `darwin`, `nodeName` `live-test-worker`, `useThisMac: false`, `workerConnected: false`; `status` returned the same.
- `automationCreate` (one-off a day ahead, provider claude, no authority) in a non-repository scratch folder; `status {automationId}` gave `placement: {prefersOtherComputer: true, rule: {onlyNodeIds: []}, executionAuthority: false}`, no `stayHere`.
- `clear` returned `armed: false`, so did the following `status`, and `<profile>/live-test-remote-checks` was gone.
- The test Mac's real `~/.ai-orchestrator/remote-checks/config.json` was absent before, while armed and after. This Mac's file had the same SHA-256 before the run and after it.

### Rejected and absent (passed; normal-app half read from source, as the check says)

- Before any `set`: `{action:'set', nodeName:'../x'}` gave `VALIDATION_FAILED` (name pattern), `{action:'set', nodeName:'a', host:'b'}` gave `VALIDATION_FAILED` (unrecognised key `host`), `{action:'status', automationId:'x'}` gave `LIVE_TEST_TEST_MAC_NOT_ARMED`. `status` stayed `armed: false` and no stand-in folder was made.
- Normal app: `live-test-test-mac-handlers.ts:28` returns before `ipcMain.handle` unless `isHarnessLiveTest()` (`live-test-context.ts:133`, true only for a validated live-test launch), and it is wired at `ipc-main-handler.ts:588`. Its unit specs and the stand-in's passed (16 tests), including "registers nothing in an ordinary app". The installed app was not touched.

### Form-made job placement, B1a to B1c (passed)

Worker: a disposable one on the test Mac named `live-test-worker`, own home and config under `/tmp`, `isolatedProviderState`, workspace `/tmp/aio-lt-queue-4665367f-work`, joined to the copy over loopback. **Its Claude was the scripted stand-in (`claude-limit-stand-in.js`, `work` mode), signed in as `stand-in@example.invalid`: no real login, no provider turn on the worker.** James's own worker on the test Mac was not used or changed. The stand-in folder had to be first on the worker's `PATH` (as the runbook says) before the worker reported Claude.

- **B1a.** With the worker connected, the job's rule named only that node. `automationRunNow`: run `c7aaecef` succeeded in session `cyh0ahi7f`, `executionLocation: {type:'remote', nodeId:'4c85b6bf-…'}`, reply "Stand-in worked and changed nothing."
- **B1b.** Worker stopped and shown `disconnected`. Run `1b685453` returned `queued`, stayed `pending` with no session after 45 s, and its stored note and `app.log` read "Waiting for the test Mac: no other computer is connected". After the worker was restarted the same run went to it and succeeded (`ckwq5l6gp`, remote). In between, one log line gave "Harness can't tell yet whether Claude is signed in on the other computers" until the worker's sign-in report arrived.
- **B1c.** Worker connected and signed in, folder a fresh `git init` repository inside its workspace. Rule `stayHere`. Run `4524bcf8` succeeded in session `cseqqf6st`, `executionLocation: local`, first line "Running on this Mac: it works in a Git repository, and a scheduled job can't take one to another computer yet." Here "this Mac" is the copy's computer (the test Mac), and the reply "OK" was a real Claude (haiku) turn.

Not covered: a real provider turn on the worker, and the originating LT-B1a to LT-B1c rerun in the installed app, which stays with the coordinator.

### Cleanup

Three jobs and three sessions removed, stand-in cleared, worker stopped by its recorded pid and revoked (no longer listed), its folders and scripts removed, copy stopped, its profile removed from the test Mac, port 9515 free.

## Evidence run — 2026-12-23: B1a and B1b with a real Claude sign-in on the worker (passed)

This replaces the 22 December B1a and B1b results, which used a scripted Claude stand-in on the worker.

**Build.** Queue worktree at `9a1ae631a`, tree `1af65623a2b5fd6fb536e13cca3dac2a52b687d0`, no uncommitted source.
Disposable copy on the test Mac (`dev-app.js start --mac --remote-only`, port 9515, data `/tmp/aio-lt-b1-signin`), driven
over CDP with focus emulation. Reopened once with `dev-app.js reopen` so the remote-node server started.

**Setup.**

- Copy: one Claude account entry, `claudeadapt-3-e85e` (ClaudeAdapt-3, no expected email), and remote nodes on loopback
  port 4991. Stand-in test Mac set with `liveTestTestMac({action:'set', nodeName:'live-test-worker'})`.
- Worker: disposable, named `live-test-worker`, its own config under `/tmp` with `isolatedProviderState`, updates off, and
  `claudeAccountHomes` pointing that account at the ClaudeAdapt-3 folder the test Mac's own Harness holds. No login was
  copied or linked. It kept the real home folder (a changed one cannot reach the keychain), had its log moved under
  `/tmp` with a `.aio-worker-home` file in the copy's checkout, and was started by a one-off LaunchAgent in the logged-in
  desktop session. No stand-in `claude`.
- The worker reported the ClaudeAdapt-3 sign-in as signed in.

**B1a (passed).** Job saved with `automationCreate` (one-off a day ahead, provider claude, model haiku, no authority) in
a non-repository folder. `status` gave `prefersOtherComputer: true`, `executionAuthority: false`, `onlyNodeIds` naming
only this worker. `automationRunNow`: run `3a328ca5` succeeded in session `cclm6b0af`,
`executionLocation: {type:'remote', nodeId:'1f64706e-…'}`, account `claudeadapt-3-e85e`. Asked for 4817 × 263 and
"heron" backwards, it replied `1266871 noreh`, which is correct.

**B1b (passed).** Worker stopped and shown `disconnected`. A second job's rule named no node (`onlyNodeIds: []`). Run
`8512400c` returned `queued` and, about 50 seconds later, was still `pending` with no session and the note "Waiting for
the test Mac: no other computer is connected". After the same worker was started again, that run went to it and
succeeded (session `c6lrqhz71`, remote): 3719 × 448 and "walrus" backwards gave `1666112 surlaw`, which is correct.

**Proof the turns were real.** The test Mac's Claude session records for both replies show model `claude-haiku-5-5`,
token usage (for example 177 and 276 output tokens) and a provider request id, with the job's scratch folder as `cwd`.
The worker's log shows the account's sign-in checked as `authenticated` on the worker before each start.

**B1c** was not rerun: it passed on 22 December with a real turn. `default-computer-placement.ts`,
`automation-computer-preference.ts` and `src/main/computers` are unchanged since that build.

**Found on the way.** The throwaway worker also reported the test Mac's default Claude sign-in, which its isolation
setting is meant to hide. Neither run used it. Filed as LT-1474.

**Not covered:** the rerun in the installed app, which stays with the coordinator.

**Cleanup.** Both jobs and sessions removed, stand-in cleared, worker stopped and revoked (node list empty), its folders,
LaunchAgent, log marker and the two test transcripts removed, copy stopped, its data folder removed, nothing listening on
9515 or 4991. The test Mac's real worker was not changed or restarted.
