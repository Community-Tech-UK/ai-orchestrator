# Capability repair aaff79b8-05b8-4c56-98d0-c69dc2c0af60

## Status

On main: yes (this landing commit)
Active. Built in the worktree: `list_remote_nodes` returns optional `openCodeMajor` (1 or 2, omitted when the worker has not reported it) per node.

Done: implementation, targeted specs, and all of `npm run checks` on the merged tree (13 Dec). A worker rehearsal on the test Mac had a session in a test copy call the tool and get `openCodeMajor: 2`.

Also fixed: the size check failed on `browser-existing-tab-operations.ts` (over the limit on `main` too); one predicate moved to `browser-extension-command-failures.ts`, behaviour unchanged.

Remaining: the independent checker's review and its own probe with a launch receipt (the rehearsal is not that receipt); then the coordinator reruns check 4.1.

Probe steps that worked: "Round 2" in the history file beside this plan; later round evidence follows it.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "roster-opencode-major",
  "check": "4.1 After normal worker deployment and restart, check its capability report contains the selected OpenCode major. A 1.x or unknown worker must reject a 2-only fork/extra-folder operation before work is sent.",
  "requiredAction": "Let an agent read each connected worker's reported OpenCode major.",
  "platform": "any",
  "provider": "opencode",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Called list_remote_nodes for windows-pc and ct-test-mac (both build 83d5025, supportedClis includes opencode)",
      "observedAt": 1796627000000,
      "result": "Entries have no OpenCode major or capabilities field; RemoteNodeToolInfo in src/main/mcp/orchestrator-tools.ts has no such property."
    },
    {
      "operation": "Searched source for openCodeMajor",
      "observedAt": 1796627100000,
      "result": "Worker capability reporter sets capabilities.openCodeMajor (src/worker-agent/capability-reporter.ts) and the registry uses it, but the roster tool does not expose it."
    }
  ],
  "alternative": "Settings remote-node screen in the production app, which agent sessions cannot read; a dev-app copy has no paired windows-pc.",
  "expectedResult": "list_remote_nodes returns openCodeMajor (1, 2 or absent) per node, so the deployed value can be read and compared.",
  "implementation": "Add optional openCodeMajor: 1 | 2 to RemoteNodeToolInfo and populate it from node.capabilities.openCodeMajor where the roster entries are built in src/main/mcp/orchestrator-tools.ts; add a unit test in the orchestrator-tools spec. Then 4.1 can read the deployed value; the pre-send refusal for a 1.x or unknown worker is already covered by remote-cli-adapter and execution-location-resolver code paths.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined implementation (as built)

- `src/main/mcp/orchestrator-tools.ts`: `RemoteNodeToolInfo.openCodeMajor?: 1 | 2`.
- `src/main/app/orchestrator-tools-step.ts`: roster builder adds `openCodeMajor` from `capabilities.openCodeMajor` only when set (read-only; no new permission, no spawn path).
- `src/main/mcp/orchestrator-tool-copy.ts`: tool description names the field.
- `src/main/app/orchestrator-tools-step.spec.ts`: v2, v1 and unreported nodes.
- The pre-send refusal for 1.x or unknown workers is existing code (`execution-location-resolver`, `remote-cli-adapter`) and is not changed.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "4.1 After normal worker deployment and restart, check its capability report contains the selected OpenCode major. A 1.x or unknown worker must reject a 2-only fork/extra-folder operation before work is sent.",
  "expectedResult": "list_remote_nodes returns openCodeMajor (1, 2 or absent) per node, so the deployed value can be read and compared."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-aaff79b8-05b8-4c56-98d0-c69dc2c0af60_plan_history_93ccd184ed388d3dc138404f47bd887127b60aab17a8ebbba14256f48f082c35_completed.md`.
