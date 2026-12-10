# Capability repair bb30c7f6-3e06-43d3-a42b-f06351b0744d

## Status

On main: yes (this landing commit)
Active. Built in the queue worktree and ready for independent review; the runtime probe is still to do.
Done: design (below), stand-in caller control + three live-test-copy-only IPC calls, fixture `kind: 'livetests'`, 24 new tests, runbook row (docs/plans/livetest-capability-repair-runbook.md), `npm run checks` all green on the Windows PC.
Next: checker probes it on the test Mac or PC (create a livetests fixture, make worker/verifier/triage callers, call start/read/message/remove, foreign message/remove, restart orphan), then the coordinator reruns Check 2 and Check 3.
Decisions: callers are provider-free stand-ins the copy makes itself (no capability secret read); a caller on a joined worker node is NOT supported, so the remote-worker refusal stays proven by unit tests only (the check's "remote worker" part stays open unless that is accepted).
Evidence: `_history.md` beside this plan.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "livetest-child-call-as-owned-session",
  "check": "Check 2 (remote worker, ordinary plans run and triage refusals; message/remove with a real foreign child id) and Check 3 restart-orphan half",
  "requiredAction": "Call plan_queue_livetest_child_start/read/message/remove as a chosen worker, checker, triage or remote-node session owned by a disposable test copy",
  "platform": "any",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Start a disposable dev copy on the Windows PC (start --pc) and read its capabilities",
      "observedAt": 1796704817406,
      "result": "Copy runs; no AI tool installed or signed in on it; hardened mode off on Windows."
    },
    {
      "operation": "Turn remote nodes on at launch, issue a pairing token, worker-start, read remoteNodeList",
      "observedAt": 1796704962000,
      "result": "Disposable Windows worker connected (win32) and was stopped cleanly with worker-stop; but no worker-role session exists on it and nothing lets me create one with a scripted prompt."
    },
    {
      "operation": "Look for a way to call the child tools as a queue worker from the test copy",
      "observedAt": 1796705000000,
      "result": "The tools are only offered to queue-created worker/checker sessions that carry a per-session capability secret; planQueueLiveTestFixtureStart runs a fixed sample plan with no scripted prompt. Using another session's secret would be spoofing, so not done."
    }
  ],
  "alternative": "Unit tests with a fake instance manager prove the refusals; the production worker already proved start, read, message, remove, auto/gemini refusal, the two-child limit and owner-ends cleanup.",
  "expectedResult": "Each refusal returns its plain error and creates no child; foreign message/remove leave the other worker's child untouched; the next start after an app restart removes an orphan child.",
  "implementation": "In a live-test copy only (refused elsewhere, as the fixture is), add an electronAPI control, e.g. planQueueLiveTestChildCall({ callerInstanceId, tool, args }), that routes to the same LivetestChildService with a caller chosen from sessions the copy's own fixture or test-session creator made, including a session placed on a joined test worker node and one in an ordinary plans run or triage role. Bound it to sessions that copy created, never to production sessions, never exposing capability secrets. Test refusal outside a live-test copy, for a caller the copy did not create, and cleanup. Source: src/main/plan-queue/plan-queue-livetest-fixture.ts and src/main/plan-queue/plan-queue-livetest-child.ts."
}
</capability_evidence>

## Refined design

Reproduction (call path read, not guessed): the four tools reach `LivetestChildService` only via `createPlanQueueToolDefinitions` for a session where `coordinator.isQueueInstance` is true; the service then checks `metadata.planQueueRole` (worker/verifier) and, for start/message, that the run named by `metadata.planQueueRunId` is `running` and is a `livetests` run or a capability repair. The disposable-copy fixture (`plan-queue-livetest-fixture.ts`) makes only `plans` runs, and nothing lets a test choose a caller, so refusals and foreign-child checks cannot be exercised from a test copy.

Control (live-test copy only; handlers are not registered in a normal app, same as `createLiveTestQuestionSession`):
- `electronAPI.planQueueLiveTestChildCallerCreate({fixtureId, role: 'worker'|'verifier'|'triage'})`: makes a provider-free stand-in session (opencode question stand-in, in a folder under the copy's profile) carrying `planQueueRole`, `planQueueRunId` of that fixture's run, and an owner mark `livetestChildCallerFixtureId`. At most 4 at once. Refuses an unknown fixture or one with no run.
- `electronAPI.planQueueLiveTestChildCall({callerInstanceId, tool: 'start'|'read'|'message'|'remove', args})`: runs the real MCP tool definition (`plan_queue_livetest_child_*`) for that caller, so refusal wording and tool filtering are the real ones. Refuses a caller without the owner mark (production sessions, fixture-run workers, anything the copy did not make through this control) and never exposes secrets.
- `electronAPI.planQueueLiveTestChildCallerRemove({callerInstanceId})`: refuses unmarked sessions; terminates the stand-in (which removes its children through the existing owner-ended listeners) and deletes its folder only if it is inside the control's own folder.
- Fixture gains `kind: 'plans' | 'livetests'` (default plans) so a `livetests` run exists to start children under; livetests fixture plan is `queue-fixture_livetest.md`.
Files: packages/contracts/src/channels/plan-queue.channels.ts (+ npm run generate:ipc), src/main/plan-queue/plan-queue-livetest-child-call.ts (+ spec), src/main/plan-queue/plan-queue-livetest-fixture.ts (+ spec), src/main/ipc/handlers/live-test-child-call-handlers.ts, src/main/ipc/handlers/instance-handlers.ts, src/preload/domains/plan-queue.preload.ts, docs/plans/livetest-capability-repair-runbook.md (new row), generated inventory.
Limits: a caller placed on a joined worker node is not supported (a stand-in cannot be made to run remotely, and fixtures keep jobs on this Mac); the remote refusal stays proven only by unit tests (`hardenedChildRefusal`, existing child spec). Restart: caller ownership lives in the session's own metadata, so after a restart a new caller's first start reaps the orphan child (Check 3 half).
Acceptance: unit tests for each refusal (not copy, unmarked caller, ordinary plans run, triage role, foreign message/remove, cap, cleanup incl. folder containment); typecheck, lint, build gates; runtime probe on the reviewed build.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 2 (remote worker, ordinary plans run and triage refusals; message/remove with a real foreign child id) and Check 3 restart-orphan half",
  "expectedResult": "Each refusal returns its plain error and creates no child; foreign message/remove leave the other worker's child untouched; the next start after an app restart removes an orphan child."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-bb30c7f6-3e06-43d3-a42b-f06351b0744d_plan_history_e110ac5f3dba186ed2b7c8dfda8c0743e7871add4c193ebf468c10ca4e09a5c6_completed.md`.
