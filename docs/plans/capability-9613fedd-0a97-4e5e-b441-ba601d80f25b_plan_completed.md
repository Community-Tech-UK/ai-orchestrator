# Capability repair 9613fedd-0a97-4e5e-b441-ba601d80f25b

## Status

On main: yes (this landing commit)
Round 6 checked, awaiting independent review and the runtime probe. Verifier round 2 said fresh tokens piped to `worker-start --claude-stand-in` were refused as "Invalid or expired pairing token". Its copy's log shows both refused within 30 s of issue, never used and not expired, so the worker was sent text that was not the issued token (most likely the token in JSON quotes). The same steps on the same tree with the bare token worked (Claude signed in as `stand-in@example.invalid`). Fix: a stand-in start now checks with the copy, by the token's hash and before the PC is asked anything, that the copy holds the piped token unused with at least 120 s left, and exits 1 saying why if not (live: quoted token refused at once, bare token worked end to end). Help, runbook and live-test step 1 say to pipe the bare token. `npm run checks` and the touched specs pass on the Windows PC. Next: checker probe per [the live-test doc](capability-9613fedd-0a97-4e5e-b441-ba601d80f25b_plan_livetest.md), then `plan_queue_report_capability_probe`. Evidence: the history file.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "test-owned-queue-coordinator-with-test-mac",
  "check": "LT-B2a to LT-B2c: Plan Queue jobs wait for the test Mac, keep waiting when it drops, and do not overfill it",
  "requiredAction": "Disconnect a test-Mac worker, hold it past ten minutes, and set its job limit to 1, without touching James's real queue",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "list_remote_nodes on the real coordinator",
      "observedAt": 1796678450000,
      "result": "ct-test-mac and windows-pc are the only connected workers, both in real use by the queue; disconnecting or lowering limits would stall real jobs and this worker's own run."
    },
    {
      "operation": "Checked the runbook's disposable worker recipe",
      "observedAt": 1796678800000,
      "result": "A fresh-HOME worker has no Claude sign-in; placement requires a signed-in computer, so it cannot stand in for the test Mac without a scripted stand-in and a way to report sign-in."
    }
  ],
  "alternative": "The unit specs for plan-queue-remote-placement and the pump pass (41 tests with the automation specs), but they are not a live run.",
  "expectedResult": "A one-job run stays queued with the stated reason while the only computer is away and starts on reconnect; a drop longer than ten minutes keeps the job held; with a limit of 1, three jobs run one at a time on the computer and none here.",
  "implementation": "Extend the owned dev-app route so a copy can run a Plan Queue against a disposable worker that reports Claude as signed in (scripted stand-in), with its own remote-checks config naming that worker as the test Mac; add a worker start/stop/limit control to dev-app.js. Test the three scenarios against that copy, then remove the worker and its node."
}
</capability_evidence>

## Reproduction and refined design (worker, round 1)

Reproduced from source and the live computers' state, not by running the checks on James's queue:

- Every coordinator-side control B2a to B2c need already exists and is reachable from a live-test copy over CDP: `computersChangeQueueJobs` (takes jobs, jobs at once), `computersCheckQueueProject`, `computersSetUseThisMac`, the Plan Queue fixture. Placement (`plan-queue-remote-placement.ts`) needs four facts about a computer: it takes jobs, it passed the project check, a connected node reports a usable Claude sign-in, and its name is in the test-machine file (so "this Mac is switched off" and the label "the test Mac" apply).
- Missing 1: a worker that reports Claude signed in. The base's `dev-app.js worker-start` builds a Windows worker with no AI tool, so `capabilities.signIns` is empty and placement refuses it ("isn't signed in to Claude").
- Missing 2: a worker that can drop and come back as the same computer. `worker-stop` deletes the folder and revokes the node, so a returning worker is a new node that has lost "takes jobs", its limit and its project check.
- Missing 3: a copy-owned test-machine file. The copy reads `~/.ai-orchestrator/remote-checks/config.json` on its own computer (the real test machine file on the Mac); its Computers page would change that real file. A copy must have its own.

Design (smallest interface, nothing new in IPC, no production permission change):

1. `src/main/computers/test-machine-file.ts`: `remoteChecksDir()` returns `<profile>/remote-checks` inside a live-test copy (`harnessLiveTestDataPath()`); `AIO_REMOTE_CHECKS_DIR` still wins; a normal app is unchanged. Spec: copy uses its own dir, never the home one; env override; normal app.
2. `scripts/remote-checks/claude-limit-stand-in.js`: also answers `auth status [--json]` as signed in with a placeholder identity, and with `AIO_STAND_IN_MODE=work` answers a turn with success after `AIO_STAND_IN_WORK_SECONDS` (default 30) instead of the limit error. Default behaviour untouched. Spec added beside the existing stand-in spec.
3. `remote-run.sh` / `dev-app.js`: `worker-start --claude-stand-in` sends the stand-in file (read from this checkout, one base64 line after the token) to the PC, which writes `claude.cmd`, the script and its settings file into the worker's own `home\bin`; the isolated worker searches that folder before every installed CLI (round 4: PATH alone lost to the PC's installed Claude). The receipt says `claudeStandIn: true`. Refused without the flag leaves today's behaviour.
4. `worker-hold --port` and `worker-resume --port` (new far actions `hold`, `resume`): hold ends only the worker's processes and keeps its folder and node record; resume starts the same config again, which reconnects as the same node with its saved token. `worker-stop` still removes everything and revokes the node. Held state survives only until the copy stops or the 4 hour limit, as before.
5. Recipe in the repair runbook for B2a to B2c: start the copy with remote nodes on, `worker-start --claude-stand-in`, write the copy's own test-machine file naming `lt-disposable-windows-worker` with `useThisMac: false` through `dev-app.js shell`, then drive the existing controls.

Out-of-scope refused: the stand-in and hold only ever act on the fixture folder named for the owned port (existing guard); the installed coordinator port 4878 stays refused; no Claude sign-in is copied; the stand-in's identity is a placeholder at `example.invalid`.

Acceptance for the code: the specs named above plus `dev-app.spec.ts` and `remote-run.linux.spec.ts` cases for the new flag and actions (argument checking, stdin lines, receipts, refusals), then `npm run checks` and the quiet tests of the touched files.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "LT-B2a to LT-B2c: Plan Queue jobs wait for the test Mac, keep waiting when it drops, and do not overfill it",
  "expectedResult": "A one-job run stays queued with the stated reason while the only computer is away and starts on reconnect; a drop longer than ten minutes keeps the job held; with a limit of 1, three jobs run one at a time on the computer and none here."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-9613fedd-0a97-4e5e-b441-ba601d80f25b_plan_history_c88a37f4796649311493ff3333afe8f3ebf8f4b539bb623137862f312c4fe1e7_completed.md`.
