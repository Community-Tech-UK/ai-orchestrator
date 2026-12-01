# Capability repair c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c

## Status

On main: yes (this landing commit)
Built, awaiting independent review and runtime probe (round 1). Added four tools (`plan_queue_livetest_child_start|read|message|remove`) so a queue live-test worker or checker can create, watch, message and remove its own disposable hardened child in one turn; role policy unchanged. Child is parentless, hardened, never yolo, routed as automation, max 2, removed with its owner. Refused with a plain reason off-Mac, on a worker computer, for `auto` or an untested or excluded provider. `npm run checks`, `check:dead` and plan-queue/mcp specs pass. Round 3 (1 Dec): merged main; one conflict (tool-schema budget spec) resolved, full-surface ceiling now 94,208 (measured 93,550); checks, mcp and plan-queue specs green. Round 2 (resumed 1 Dec): no code change; targeted specs and typecheck re-run green. Probe ran on ct-test-mac but could not be recorded: Plan Queue has no capability-repair record for this item (`capabilityRepairs` lacks it), which only the coordinator can create. Open: checker's probe on the test Mac or PC; live check in `capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_livetest.md` (rebuilt app, signed-in Codex). Evidence: `capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_plan_history_a2ce769224b8c7e4677cc0bb1dfbf4186d9c9b533eb9179877f121feeb5d19c7_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "queue-worker-hardened-child-control",
  "check": "Create a fresh local Codex session with hardened mode enabled and observe the progress prompt and failed-command prompt in the installed app",
  "requiredAction": "From a Plan Queue worker, create a disposable hardened Codex child through the installed app, send it the two prompts, read its output while busy and after, then remove it",
  "platform": "macos",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Direct Seatbelt probe from the worker shell: sandbox-exec -p '(version 1)(allow default)' /usr/bin/true",
      "observedAt": 1795118742000,
      "result": "sandbox_apply: Operation not permitted, exit 71 (nested sandbox refused, same as 11 November)."
    },
    {
      "operation": "Sent a refusal-case spawn_child (provider gemini, hardened true) as a command block and waited about 45 s across two tool calls",
      "observedAt": 1795118700000,
      "result": "No reply arrived and app.log has no line for it."
    },
    {
      "operation": "Read role-capability-policy.ts: inferRoleFromContext and the worker profile",
      "observedAt": 1795118742000,
      "result": "A parented instance is role worker; worker has canSpawnChildren false, canMessageChildren false, canTerminateChildren false, so spawn_child is denied by policy."
    },
    {
      "operation": "Checked installed app package and start time",
      "observedAt": 1795118742000,
      "result": "app.asar (18 Nov 23:17) contains hardened-child-gate; last app start 18 Nov 23:32Z is later, so the installed route exists. Other hardened sessions spawn normally in it."
    }
  ],
  "alternative": "A root (parentless) session in the installed app can use spawn_child hardened:true directly, or James can run the two prompts in a hardened Codex session started outside a Harness session.",
  "expectedResult": "A worker-created disposable hardened Codex child shows the opening text and command activity while busy, chronological output, a failed command distinguishable from a crash, idle only after completion, and the hardened mode-selection log line; the child is then removed.",
  "implementation": "Expose a bounded, test-owned hardened-child control to Plan Queue livetest workers (for example synchronous orchestrator tools for spawn_child with hardened true, get_children, get_child_output, message_child and terminate_child, limited to children the worker created, local macOS, tested providers only), reusing hardenedChildRefusal for refusals. Add a role-capability exception or a separate tool path for livetest workers, return results in the same turn rather than on the next, and test ownership and cleanup of the child."
}
</capability_evidence>

## Reproduction (code path, round 1)

A queue worker is a parented instance, so `inferRoleFromContext` gives it role `worker` and `evaluateOrchestrationCapability` (`role-capability-policy.ts:141`) denies `spawn_child` (and `message_child`, `terminate_child`) before the spawn handler or `hardenedChildRefusal` runs. Even if that were relaxed, `spawn_child` is a command block answered on a later turn, and nested orchestration/child-count limits apply. Routes that exist: the root-session `spawn_child` (runbook row 25) and `electronAPI.createInstance` in an owned dev app. Neither is reachable by a queue worker. Reproduced as a unit test (`plan-queue-livetest-child.spec.ts`, "the worker role still cannot spawn_child in band").

## Refined design (round 1)

Separate tool path; the role policy is not loosened.

- `src/main/plan-queue/plan-queue-livetest-child.ts`: `LivetestChildService`. Four calls, each answered in the same turn: `start`, `read`, `message`, `remove`.
  - Caller must be a queue **worker or verifier** (`planQueueRole` metadata) whose run is a `livetests` run or a capability repair (`config.capabilityRepairId`) and is `running`. Triage, parents, ordinary sessions and other runs are refused.
  - `start` needs a named provider (never `auto`); refusals come from `hardenedChildRefusal` (remote computer, non-Mac, untested provider) with the caller's provider/location. The child is always hardened, never yolo, runs in the caller's working directory, is created without a parent (no completion messages into the worker) and is marked `livetestChildOwnerId`. At most 2 live children per owner.
  - `read/message/remove` act only on an instance whose `livetestChildOwnerId` is the caller. Anything else (the caller itself, a user session, another worker's child) is refused with the same plain reason. `read` returns status, `hardened`, and the last N visible output lines (tool-outcome records excluded, each line capped). `message` does not wait for the turn to end.
  - Cleanup: children whose owner is gone or ended are removed on owner removal (`instance:removed`) and again at the next `start` (covers a restart).
- `src/main/mcp/plan-queue-livetest-child-tools.ts`: specs for `plan_queue_livetest_child_start|read|message|remove`, spread into `PLAN_QUEUE_TOOL_SPECS`; handlers and the `livetestChild` operations slot in `plan-queue-tools.ts`; shown only to queue-spawned callers.
- `plan-queue-tool-operations.ts` takes the service; `orchestrator-tools-step.ts` builds it from the real instance manager (the coordinator's own port forces queue routing, so it is not used).
- Tests: service spec (eligibility, refusals, ownership, cap, cleanup, stale owner), tools spec, forwarder tool list.
- Runtime probe (checker): dev-app copy of the reviewed tree; create a disposable livetest-run worker session in it is not possible without a provider, so the probe drives the service through the copy's orchestrator RPC as a seeded queue worker, or records the exact boundary. Deferred live check goes in the `_livetest.md`.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Create a fresh local Codex session with hardened mode enabled and observe the progress prompt and failed-command prompt in the installed app",
  "expectedResult": "A worker-created disposable hardened Codex child shows the opening text and command activity while busy, chronological output, a failed command distinguishable from a crash, idle only after completion, and the hardened mode-selection log line; the child is then removed."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
