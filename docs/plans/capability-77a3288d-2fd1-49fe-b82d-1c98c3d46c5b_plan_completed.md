# Capability repair 77a3288d-2fd1-49fe-b82d-1c98c3d46c5b

## Status

On main: yes (this landing commit)
Built, awaiting independent review and the runtime probe. `planQueueLiveTestChildCallerCreate` now takes an optional `nodeId`: the stand-in caller's session is placed on that worker computer of the test copy (the app's own placement, checked afterwards), so `start` returns the plain remote refusal and makes no child. Nothing runs on the worker; the scripted agent stays on the copy's computer. Gates passed (checks, 7 of 7; related specs 4555 tests). Open: checker probe on a real worker (plan acceptance item 5), then the coordinator reruns the original check. Probe steps and risks: see Refined implementation. Round evidence: `_history.md` beside this plan.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "remote-livetest-child-caller",
  "check": "Check 2 case 2: a worker whose run is on another computer (the Windows PC) is refused with \"not supported for remote instances\" and creates no child.",
  "requiredAction": "Create an owned disposable Plan Queue worker caller on a paired remote Windows node, then invoke plan_queue_livetest_child_start as that caller.",
  "platform": "windows",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Audited the current test-owned caller control and its live-check evidence",
      "observedAt": 1796940782083,
      "result": "The 2026-12-10 run used the caller control for all local refusal cases, but no caller can run on a node; source documents that a stand-in cannot run on a worker computer and the live document records the remote case as not run."
    }
  ],
  "alternative": "The focused unit test proves the source guard, but it does not exercise a real remote worker request through the running application.",
  "expectedResult": "A remote worker caller receives the plain remote-instance refusal and no hardened child is created.",
  "implementation": "Extend the live-test-only caller fixture with a paired remote-worker stand-in that carries the fixture run and role through the normal authenticated worker route. Keep production callers, capability secrets and real sessions inaccessible; add cleanup and a focused integration test."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined implementation (worker round 1)

Reproduction, from the real call path: `plan_queue_livetest_child_start` refuses a remote caller in `LivetestChildService.startOne` via `hardenedChildRefusal(..., {executionLocation: caller.executionLocation})`. `LivetestChildCallers.create` can only make a caller whose record says `local`: `ChildCallerCreateSchema` is strict with no node field, and `createLiveTestQuestionAdapter` throws for any remote placement. A real queue job on a computer gets no orchestrator tools (`getMcpConfig` and the preflight return no MCP config for a remote session), so the only way to reach the refusal through the app is a caller whose session record is placed on a node.

Design (smallest bounded change, all inside the live-test copy):
1. `src/main/plan-queue/plan-queue-livetest-child-call.ts`: `ChildCallerCreateSchema` gains optional `nodeId` (1 to 200 chars). `create` passes it as `forceNodeId`, so the app's own placement (`resolveExecutionLocation`) accepts only a node in this copy's roster that is connected or degraded. After the session exists it checks `executionLocation` is `remote` on that node and otherwise removes it and refuses. `ChildCallerSummary` reports `nodeId`. The stand-in still runs in-process here: nothing runs, is written or is read on the computer.
2. `src/main/cli/adapters/live-test-question-fixtures.ts` + `live-test-question-adapter.ts`: a second in-memory set marks folders claimed as remote stand-ins; only those may be given a remote placement by `createLiveTestQuestionAdapter`. Any other question folder with a remote placement is still refused.
3. Preload `live-test-question.preload.ts`: `nodeId?` on `planQueueLiveTestChildCallerCreate`.
4. Runbook row (`livetest-capability-repair-runbook.md`) and campaign text updated.
Out of scope kept refused: a node not in this copy's roster or not connected, a non-fixture run, a production session, more than 4 callers, capability secrets (none read).

Acceptance checks (unit): remote create gives a caller whose record is remote; `start` as it returns the plain "not supported for remote instances" refusal and creates no child (no `createInstance` for a child); unknown or disconnected node refused with nothing left (folder, claim); remote folder claim released on remove and on failed create; a remote placement on an ordinary question folder is still refused; cleanup removes a remote caller; a node that drops (caller ended) can still be removed; limits unchanged. Runtime probe (checker): `dev-app.js start --pc`, join a disposable worker, make a livetests fixture, `planQueueLiveTestChildCallerCreate({fixtureId, role:'worker', nodeId})`, `planQueueLiveTestChildCall(start)` and expect the remote refusal, then remove the caller.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 2 case 2: a worker whose run is on another computer (the Windows PC) is refused with \"not supported for remote instances\" and creates no child.",
  "expectedResult": "A remote worker caller receives the plain remote-instance refusal and no hardened child is created."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-77a3288d-2fd1-49fe-b82d-1c98c3d46c5b_plan_history_62d7257b3ed43809b7362a7b8ce11b9721a50bc4913ed388c4319dfb3c0a30c7_completed.md`.
