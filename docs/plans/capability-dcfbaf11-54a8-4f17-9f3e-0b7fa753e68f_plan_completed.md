# Capability repair dcfbaf11-54a8-4f17-9f3e-0b7fa753e68f

## Status

On main: yes (this landing commit)
Built in worktree, awaiting independent review and runtime probe. `send_node_input` now accepts an owned `hibernated` instance and forwards it to `InstanceManager.sendInput`, whose existing wake-on-send restores it. Ownership checks unchanged and still run first. Targeted tests and `npm run checks` pass. Open: fresh-eyes gate, then the checker's probe on the Windows PC or test Mac (needs a coordinator build containing this change), then the coordinator reruns Check 2. A repaired control never marks Check 2 passed. Evidence: history file beside this plan.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "wake-owned-remote-codex-session",
  "check": "Check 2 — An idle session survives a worker restart",
  "requiredAction": "Send the ordinary follow-up prompt to a sleeping Codex session created by this live-test agent on the installed Windows worker and read the reply after it wakes.",
  "platform": "windows",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Discover and exercise the owned remote message path",
      "observedAt": 1797511982861,
      "result": "The installed coordinator and reviewed source share the same send_node_input gate. A controlled action with an owned hibernated session returned 'not accepting input (hibernated)' before invoking InstanceManager.sendInput. Ownership matched."
    },
    {
      "operation": "Check connected Windows worker and the live-test child route",
      "observedAt": 1797511982861,
      "result": "The installed Windows worker was connected and idle on December 17. The live-test child control only supports Claude on Windows. The disposable Claude session started but its one harmless prompt returned the provider-ended-with-error notice; the owned child was removed successfully."
    },
    {
      "operation": "Check the operational runbook and coordinator build",
      "observedAt": 1797511982861,
      "result": "A disposable dev copy exercises a different coordinator and worker. The installed coordinator reports a build that predates LT-1392. It still needs a safe upgrade after the source fix, independently of the missing Codex message control."
    }
  ],
  "alternative": "An authorised operator can send in the installed Harness composer. A disposable copy can check the wake implementation separately but does not prove recovery on the installed Windows worker.",
  "expectedResult": "An ordinary follow-up to the same owned sleeping Codex session reaches InstanceManager.sendInput, wakes the session on the same Windows worker, and returns the remembered word. Sessions the caller does not own are still refused.",
  "implementation": "Extend the existing ownership-checked send_node_input path to forward hibernated sessions to the normal InstanceManager wake-on-send flow. Preserve lineage checks, start timeout, input serialization and cleanup. Cover the sleeping and unowned cases with tests, then rerun the original Check 2 on the rebuilt installed coordinator."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined implementation (as built)

- `src/main/app/send-node-input.ts`: `ACCEPTING_STATUSES` gains `hibernated`. The ownership test (remote, `spawnDepth`, `spawnParentInstanceId === caller`) runs before the status test, so only the caller's own sleeping instance is woken. `InstanceManager.sendInput` -> `sendAdmittedInput` -> `awaitInputReady` -> `awaitInstanceInputReady` wakes it (`instance-input-ready.ts:37`); the dispatch guard, 15 s start wait and listener cleanup are unchanged. `waking` and `hibernating` still refuse.
- `src/main/mcp/orchestrator-node-input-tools.ts`: tool description says a sleeping instance is woken.
- `src/main/app/send-node-input.spec.ts`: sleeping instance forwarded and reply status reported; wake slower than the start wait (`started: false`, second send refused until it settles); failed wake surfaces and frees the instance; hibernated but unowned, other owner, stale/no owner and local are refused without calling `sendInput`; `waking`/`hibernating` refused.
- `docs/plans/livetest-capability-repair-runbook.md`: new row for the control.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 2 — An idle session survives a worker restart",
  "expectedResult": "An ordinary follow-up to the same owned sleeping Codex session reaches InstanceManager.sendInput, wakes the session on the same Windows worker, and returns the remembered word. Sessions the caller does not own are still refused."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-dcfbaf11-54a8-4f17-9f3e-0b7fa753e68f_plan_history_42c6bf68e770f49bfb2ec13b95161c82ad1b77c519d1cc39e41d5007a156352f_completed.md`.
