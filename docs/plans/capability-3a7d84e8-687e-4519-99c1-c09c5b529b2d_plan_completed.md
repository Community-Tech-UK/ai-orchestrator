# Capability repair 3a7d84e8-687e-4519-99c1-c09c5b529b2d

## Status

On main: yes (this landing commit)
Active. The work is on main: capability repair 96284332 landed this plan's `scripts/remote-checks/disposable-worker.js` (with tests and runbook recipe) on 11 December and added a test-browser option, so this branch has no changes of its own. Rechecked 13 December on main's version: 224 targeted tests pass; a real run on the test Mac joined a worker over verified TLS, refused the out-of-scope cases and cleaned up after a killed worker. `npm run checks`: six pass; `check:ts-max-loc` fails on main itself (unrelated browser-gateway file, 702 of 700 lines). Remaining: the checker's review and probe ([live-test doc](capability-3a7d84e8-687e-4519-99c1-c09c5b529b2d_plan_livetest.md)), then the rerun of the originating check, which still needs a real Codex sign-in on the worker (James allowed their personal account on 11 December, approved on a card). Claude has no such route. Evidence: [history](capability-3a7d84e8-687e-4519-99c1-c09c5b529b2d_plan_history_546e0275097f7354b63aff51208c79451800dd2b282afa2487375e48ddae404b_completed.md).

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "worker-provider-signin-for-pause-remote",
  "check": "Start a disposable session on `windows-pc` using the normal remote-session path. Pause, quit/relaunch the coordinator and Resume. Expect remote interruption/note/revival over the worker connection.",
  "requiredAction": "Run a real provider session on a disposable worker connected to an owned dev copy, then pause, quit/relaunch and resume it",
  "platform": "any",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Read startup capabilities of the owned test-Mac copy and decide whether a real provider session could run on a disposable worker",
      "observedAt": 1796657700976,
      "result": "Claude and Copilot not signed in on the test Mac; a fresh-home worker finds only gh and no sign-ins; the PC copy has no AI tool signed in. Only a scripted stand-in could answer, which is not a provider note."
    }
  ],
  "alternative": "A scripted stand-in provider only exercises the transport, not an agent-written note, so it cannot satisfy the check.",
  "expectedResult": "A real session on a disposable worker is interrupted, a note is written over the worker connection, the coordinator is relaunched and Resume revives the session once.",
  "implementation": "Give a test-owned disposable worker a provider sign-in path that does not copy a real login (for example a scoped test credential or an owned signed-in worker home), with cleanup that revokes it; test ownership and removal."
}
</capability_evidence>

## Refined scope (as built)

Files: `scripts/remote-checks/disposable-worker.js` (new), `scripts/remote-checks/disposable-worker.spec.ts` (new), `docs/plans/livetest-campaign-runbook.md` (recipe). It drives the copy through the `cdpEvaluate` that `scripts/remote-checks/dev-app.js` already exports. No credential is created, copied or stored: the proposal's "scoped test credential or owned signed-in home" needs account authority this plan lacks, so the repair supplies the prerequisite every such route shares (verified TLS to a disposable worker) and stops there. Acceptance: the copy's server answers TLS only the disposable certificate verifies; the worker connects over `wss`, in its own home, with the pairing token only in its environment; stop kills only a process whose command line names its own config, revokes the node, and removes the worker folder and certificates; out-of-scope data folders, a second start or prepare, and bad identities are refused.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Start a disposable session on `windows-pc` using the normal remote-session path. Pause, quit/relaunch the coordinator and Resume. Expect remote interruption/note/revival over the worker connection.",
  "expectedResult": "A real session on a disposable worker is interrupted, a note is written over the worker connection, the coordinator is relaunched and Resume revives the session once."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
