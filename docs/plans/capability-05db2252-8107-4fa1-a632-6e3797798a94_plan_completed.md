# Capability repair 05db2252-8107-4fa1-a632-6e3797798a94

## Status

On main: yes (this landing commit)
Implemented in the queue worktree, awaiting independent review and the runtime probe. Done: `plan_queue_livetest_child_start` takes `node` (Claude only); the worker advertises `claudeLinearRun: 1`, builds its own Linear denials and clears them on end (terminate, failed spawn and the adapter's own exit); all seven `npm run checks` gates pass, plus the plan-queue, mcp, worker-agent, adapter, remote-node, instance and shared specs. Next: independent checker probes it on the Windows PC or test Mac with the worker rebuilt from the same build (steps in the `_livetest.md` beside this plan). Evidence: the `_history.md` beside this plan. A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "livetest-remote-claude-session",
  "check": "Windows PC: one Claude session there starts normally; Step 16b item 5: remote Claude stays on restart-with-summary",
  "requiredAction": "Start one disposable Claude session on a connected worker computer from a live-test job",
  "platform": "windows",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "run_on_node with provider claude on windows-pc and a reply-only prompt",
      "observedAt": 1797126993436,
      "result": "Refused: this session works on a Linear ticket, so it can only run on this Mac, where Harness can take Linear's tools away from it."
    },
    {
      "operation": "Searched the retained production app logs for a Claude session started on windows-pc",
      "observedAt": 1797127100000,
      "result": "Only Codex and Antigravity sessions were found."
    },
    {
      "operation": "Checked plan_queue_livetest_child_start",
      "observedAt": 1797127200000,
      "result": "Starts sessions on this Mac only and is refused on a worker computer."
    }
  ],
  "alternative": "A person, or a chat not tied to a Linear ticket, starts one Claude chat on the Windows PC from Harness. A test copy running on the PC would not exercise the remote route.",
  "expectedResult": "The remote session replies and can be removed; Compact now on it restarts from a summary.",
  "implementation": "Let a live-test job start one disposable remote session on a worker computer with Linear's tools removed there too, owned by the job and removed when it ends."
}
</capability_evidence>

## Reproduction and design

Reproduced from the evidence above and the source (read, not re-run: this session is a plan-queue worker with no remote-node tools).

- `run_on_node` refuses at `orchestrator-tools-step.ts` (`mayHoldLinearTicketText` -> `LINEAR_RUN_REMOTE_REFUSAL`); `createCliAdapter` refuses any remote session for a Linear run session (`assertLinearRunPlacement`).
- `plan_queue_livetest_child_start` is hardened-only, and `hardenedChildRefusal` refuses a remote caller or node. So no existing route starts a disposable remote Claude session from a live-test job.
- Why remote is refused: the coordinator cannot read the worker's Claude configuration, so it cannot build the Linear deny rules. The worker already builds its own `createClaudeAdapter`, which does that from its own home and profile when `isInstanceLinearRun(instanceId)` is set in the worker process.

Design (smallest bounded interface, modelled on `queuePushGuard`):

1. `plan_queue_livetest_child_start` takes optional `node` (worker name or id). With `node`: provider must be `claude`; not hardened; caller must be on this Mac; the node must be connected, advertise `claudeLinearRun: 1` and have a working folder. The child is yolo-off, has `Bash`/write/web tools denied, is marked a Linear run session (so Linear's tools are removed), carries the owner mark, counts toward the limit of 2, and is removed with its owner. Read, message and remove already act only on the owner's child.
2. New worker capability `claudeLinearRun: 1` (`worker-node.types.ts`, `rpc-schemas.ts`, `capability-reporter.ts`).
3. New spawn field `linearRun: true` in `RemoteSpawnMetadataSchema`, set by `createCliAdapter` for a remote Linear run session (so every start, respawn and model change carries it). `remote-linear-run.ts` refuses it for any provider but Claude or a node without the capability, at adapter creation and again at spawn (`remote-cli-adapter.ts`).
4. Worker (`local-instance-manager.ts`): `linearRun` sets `setInstanceLinearRun` before the adapter is built, so `createClaudeAdapter` adds `claudeLinearDenyRules` from the worker's own files; cleared on terminate and on failed spawn; refused for non-Claude or a missing owner id.
5. `assertLinearRunPlacement` allows remote only for Claude; the remote branch enforces the capability. `run_on_node` stays refused for Linear sessions.

Acceptance checks: new specs for each file above covering rejected out-of-scope use (other provider, node without the capability, disconnected or unknown node, remote caller, hardened, limit of 2), stale ownership (another caller's child, owner gone), cleanup (owner removal, worker terminate and failed spawn clear the Linear mark), and respawn carrying `linearRun`. Then `npm run checks`, targeted specs, `docs/plans/livetest-capability-repair-runbook.md` row added, and a runtime probe (deferred, see `_livetest.md`).

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Windows PC: one Claude session there starts normally; Step 16b item 5: remote Claude stays on restart-with-summary",
  "expectedResult": "The remote session replies and can be removed; Compact now on it restarts from a summary."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-05db2252-8107-4fa1-a632-6e3797798a94_plan_history_9d49f8b52411d9193b0cf62b850f964f82cf79749dd096cbe217b320b1d871aa_completed.md`.
