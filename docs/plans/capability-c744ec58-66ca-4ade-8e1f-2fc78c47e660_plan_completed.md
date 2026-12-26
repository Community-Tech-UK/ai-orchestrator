# Capability repair c744ec58-66ca-4ade-8e1f-2fc78c47e660

## Status

On main: yes (this landing commit). Closed on 26 December 2026.
Built in the worktree; round 11 merged main (generated files regenerated) and fixed the verifier's round-3 finding: a run whose agents all timed out can now be cancelled while any call is unfinished, each timed-out call is stopped at once, and a call waiting for a consult slot ends the moment it is stopped. Awaiting independent review and the runtime probe. Done: live-test-only `electronAPI.liveTestMultiVerify` (start/result/cancel, merge strategy fixed, session folder inside the copy's profile, 2 runs at once, only ids it started, last 20 kept); `verify:start` itself is NOT exposed. Every agent call and the merge synthesis is a plain Claude completion (no tools, MCP servers, user settings or file reads), never cached. A run counts as running, and can be cancelled, until every provider call has finished; after a cancel, a timeout or the run's end no further provider call starts. Checks green: `npm run checks` (all 7, test Mac); targeted specs 138 + 199. Not run: live probe (the checker's job); the unsharded full suite. Evidence: history file, round 11.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "multi-verify-synthesis-entry",
  "check": "Invoke the standalone multi-verify synthesis helper and read its attribution row",
  "requiredAction": "Start MultiVerifyCoordinator synthesis from a test copy",
  "platform": "any",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Search the preload bridge for a verify:start method",
      "observedAt": 1797453000000,
      "result": "No preload method exposes the verify:start IPC channel; the page cannot call it."
    },
    {
      "operation": "Run CLI verification instead",
      "observedAt": 1797453100000,
      "result": "CLI verification worked but uses a different purpose, not multi-verify-synthesis."
    }
  ],
  "alternative": "Covered only by unit specs; the consensus synthesis path was exercised live instead.",
  "expectedResult": "A multi-verify-synthesis attribution row with model, provider and cost.",
  "implementation": "Expose verify:start through src/preload/preload.ts behind the existing test-copy bridge (generate channels with npm run generate:ipc), with a spec that the bridge method calls the handler."
}
</capability_evidence>

## Refined proposal (decided before coding)

Reproduction (source trace): `verify:start` is registered by `registerVerificationHandlers` (`src/main/ipc/verification-ipc-handler.ts`) but no preload domain has a `VERIFY_*` method, so `electronAPI` cannot reach it. `src/main/orchestration/verification-checking-policy.ts` documents that this unreachability is what makes the panel's `instance?.workingDirectory || process.cwd()` spawn safe, and says wiring the channel up needs the full checker-plan treatment. So the evidence's "expose verify:start in preload" is NOT done: that would hand a production page a workspace-reading panel.

Chosen design (same shape as the other live-test controls, e.g. page zoom): a new channel `orchestration:live-test-multi-verify` (`LIVE_TEST_MULTI_VERIFY`), preload `liveTestMultiVerify(payload)`, handler `src/main/ipc/handlers/live-test-multi-verify-handlers.ts` registered from `registerInstanceHandlers` and only when `isHarnessLiveTest()`. Strict Zod payload (`LiveTestMultiVerifyPayloadSchema` in `packages/contracts/src/schemas/orchestration.schemas.ts`):
- `{action:'start', instanceId, prompt (<=4000), agents? (2..3, default 2; one answer would skip the merge), timeoutMs? (1000..300000, default 120000)}`. Strategy is fixed to `merge` (the only one that reaches `multi-verify-synthesis`); no personalities, context, task type or other config.
- `{action:'result', verificationId}` and `{action:'cancel', verificationId}`.
Bounds: the instance must exist in the copy and its working directory must resolve (realpath) inside the copy's owned profile folder, so the panel never reads another workspace and never falls back to `process.cwd()`; at most 2 runs started by this control at once; `result`/`cancel` only for ids this control started (stale or foreign ids refused).
Acceptance: unit specs for registration only in a live-test copy, validation refusals, out-of-scope/missing instance, concurrency cap, foreign/stale id refusal, cancel, result; a preload spec that the bridge method invokes the channel; `npm run generate:ipc`; runbook row; policy comment updated. Runtime probe by the independent checker: start the copy, create an instance whose folder is the owned profile, call `start`, poll `result`, then read the `multi-verify-synthesis` row in the copy's cost-attribution JSONL.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Invoke the standalone multi-verify synthesis helper and read its attribution row",
  "expectedResult": "A multi-verify-synthesis attribution row with model, provider and cost."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-c744ec58-66ca-4ade-8e1f-2fc78c47e660_plan_history_fd9367f412833d8a16d19d01466696aa11330a71e55c460d191f6c05755f6261_completed.md`.
