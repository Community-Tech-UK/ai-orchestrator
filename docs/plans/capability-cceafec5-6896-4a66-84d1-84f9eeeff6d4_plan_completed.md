# Capability repair cceafec5-6896-4a66-84d1-84f9eeeff6d4

## Status

On main: yes (this landing commit)
Active. Built in the queue worktree, ready for independent review; the runtime probe is still to do.
Done: design (below); `planQueueLiveTestChildOrphan` (make, restore, status, clear), a stand-in child whose owner names no session, live-test copy only; 23 new tests; `npm run checks` (typecheck, spec typecheck, lint, LOC, UI hints, both builds) green; runbook row added; after the base merge the stand-in is tagged `spendPurpose: 'plan-queue'` and both spend/queue call-site guards list it. Round 2 fix: ending a session deletes it, so `status` can never read `terminated`; the control now reports a stand-in it made that is gone as `removed`, and the reaper logs `Live-test child ended` (reason) so the app log shows the termination.
Next: checker probes it on the test Mac or PC; steps in `_plan_livetest.md`. Then the coordinator reruns Check 3's second half.
Decision: Harness keeps no real child across a restart, so `restore` re-makes the stand-in from a stored identity; the stand-in has no provider, so a real Codex child being reaped is not shown.
Evidence: `capability-cceafec5-6896-4a66-84d1-84f9eeeff6d4_plan_history_4670bfda65651798cc6e981565d6841bfc989e5890cc37bce4d6cae02600b880_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "restart-orphan-livetest-fixture",
  "check": "Check 3 second half: after the app restarts while a live child exists, the next start removes that orphan.",
  "requiredAction": "Create a disposable live-test fixture in which the child remains live while its owner is ended across a controlled app restart, then invoke the next start.",
  "platform": "macos",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Reviewed the two controlled restart attempts and the current orphan cleanup path",
      "observedAt": 1796940815102,
      "result": "A normal stop ends the child; a hard restart archives the child, caller and fixture workers before the next start. The current test control therefore cannot create an orphan for the live path, although reapOrphans is unit-tested."
    }
  ],
  "alternative": "The focused unit test covers the in-memory orphan branch, but it cannot demonstrate the restart sequence through the running application.",
  "expectedResult": "A live orphan is present after the controlled restart, and the next start terminates it without affecting valid sessions.",
  "implementation": "Add a live-test-only restart fixture that preserves a marked disposable child but retires its disposable owner across the controlled restart. Restrict it to the copy profile, remove all fixture resources afterward, and add integration coverage for the preservation and cleanup boundaries."
}
</capability_evidence>

## Refined design (concrete files)

Reproduction by call path (read, not guessed): `LivetestChildService.reapOrphans()` (`plan-queue-livetest-child.ts`) runs at the top of every `start`, after the caller/run check and before any provider refusal, and ends each live child whose `livetestChildOwnerId` names no instance or an ended one. In a running app no such child can exist: `plan-queue-bootstrap.ts` ends a child's children on the owner's `instance:removed` and on its `terminated` status, so retiring an owner always reaps its child first; and a restart keeps no session alive (the stop ends them, and the next boot only files autosaves into History: `session-recovery-initialization.ts`, "Startup autosave archive finished"). The earlier probe (`capability-c1c9b893` livetest) saw exactly that. So the only reachable orphan state is "a live marked child whose owner id names nothing", which the copy has no way to create.

Control (live-test copy only; handlers are not registered in a normal app): `electronAPI.planQueueLiveTestChildOrphan({action})`.
- `make`: makes a provider-free stand-in child (opencode stand-in in its own folder under the copy's profile, claimed like a caller's) whose owner mark names a fresh retired owner id (`retired-owner-<uuid>`) that no session has, marks it as this control's own (`livetestChildOrphanFixture`) and records `{ownerId, folder}` in `child-callers/orphans.json` so it can outlive a restart. At most 2.
- `restore`: after a stop and start of the copy with the same `--data`: re-makes the child of each record that has no live child (the restart itself ends them). Refuses a record whose owner id names a live session (stale ownership), a malformed record, and anything beyond the limit.
- `status`: records, plus each marked child's id, owner id, status, and whether its owner exists.
- `clear`: ends the marked children, deletes only the plain folders it made inside the caller folder, releases the claims and deletes the record file.
- The next `plan_queue_livetest_child_start` by any caller (even one the real tool refuses for its provider) then ends the orphan; a valid caller's own session and children are untouched. That is the check.
Files: `src/main/plan-queue/plan-queue-livetest-child-orphan.ts` (+ spec), `plan-queue-livetest-child-call.ts` (export the folder name and a shared plain-folder removal), `src/main/ipc/handlers/live-test-child-call-handlers.ts` (+ spec), `packages/contracts/src/channels/instance.channels.ts` (+ `npm run generate:ipc`), `src/preload/domains/live-test-question.preload.ts`, `docs/plans/livetest-capability-repair-runbook.md` (new row), generated inventory.
Limits: Harness still keeps no real session alive across a restart; the record file carries only the orphan's identity, and `restore` recreates the stand-in. A real Codex child under a valid owner is optional for the probe (the refused-provider `start` reaps first).
Acceptance: unit tests for outside-a-copy refusal, make/limit, restore after restart (fresh process state), stale-owner refusal, tampered records, reap by a real `LivetestChildService.start` (orphan ended, valid caller and its child untouched, refused start still reaps), clear containment (symlink, outside folder); typecheck, lint, builds, LOC check; runtime probe on the reviewed build.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 3 second half: after the app restarts while a live child exists, the next start removes that orphan.",
  "expectedResult": "A live orphan is present after the controlled restart, and the next start terminates it without affecting valid sessions."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
