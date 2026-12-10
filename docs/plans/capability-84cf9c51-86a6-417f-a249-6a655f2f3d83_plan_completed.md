# Capability repair 84cf9c51-86a6-417f-a249-6a655f2f3d83

## Status

On main: yes (this landing commit)
Active. Built and checked in the worktree: a live-test-only `scriptedChecker` option on the disposable Plan Queue run (design under "Refined design"). `npm run checks` (7 gates) and 370 targeted tests pass. A run on a test Mac copy (10 Dec) showed a scripted PASS with one low finding landing with the finding kept, and a scripted mixed FAIL sending only the high finding to the next fix prompt while the saved verdict and park note kept both (evidence in `_history.md`, Round 1). Left: independent review, then the checker's runtime probe on the reviewed checkpoint (steps in `capability-84cf9c51-86a6-417f-a249-6a655f2f3d83_plan_livetest.md`); then the coordinator reruns check 4.1. This repair never marks 4.1 passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "verifier-verdict-fixture",
  "check": "4.1 Run a disposable plan queue item whose verifier returns PASS with a low-severity suggestion",
  "requiredAction": "Make a disposable Plan Queue item's verifier return a chosen verdict (PASS with a low finding; FAIL with high and low findings)",
  "platform": "any",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Read the Plan Queue live-test fixture (plan-queue-livetest-fixture.ts) and its routes for a way to script the checker's verdict",
      "observedAt": 1796889400000,
      "result": "The fixture creates disposable items but has no control over the verifier's verdict or findings; the verdict comes from a real checker model."
    }
  ],
  "alternative": "Running a real queue item and hoping the checker returns a low-severity suggestion is not repeatable, and real queue runs are outside test authority.",
  "expectedResult": "The item proceeds on PASS and shows the suggestion in its optional details; on a mixed FAIL only the high finding reaches the next fix prompt while the saved report keeps both.",
  "implementation": "Add a test-owned scripted checker to the Plan Queue live-test fixture that returns a supplied verdict JSON for disposable fixture items only, with tests that it cannot be used for non-fixture items."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined design

Call path found: the fixture's start schema is strict and has no verdict field; `spawnQueueChecker` makes the checker session through `spawnQueueInstance` with the run's routing, and the verdict only ever arrives as a real model's `plan_queue_report_verdict` call (`coordinator.reportVerdict`, which checks the caller is the item's current checker, then `recordVerdict`; the turn end then runs `finishVerification`). Reproduced by reading that path (not run before the change). Rejected alternatives: a hand-made `planQueueStart` (real model, no control), calling the verdict tool as a stand-in caller (the child-caller control offers only the four child tools and a stand-in is not the item's current checker), unit tests only (do not run the real job).

Built (worktree, branch `queue/capability-84cf9c51-86a6-417f-b0b8cb`):
- `planQueueLiveTestFixtureStart` takes `scriptedChecker`: `plan_queue_report_verdict`'s arguments without `item_id`, strict, `not_checked` defaulting to empty. A verdict the queue would refuse is refused at start with nothing made. The verdict is stored in the fixture's own record (`registry.json`), and `list` shows only `{verdict, findings: count}`.
- `scriptedCheckerForRun(run)` (fixture module) answers only for the run its record names, only on the repository the fixture made, only in a live-test copy; the stored verdict is re-parsed, a damaged record throws.
- `spawnQueueInstance`: for a verifier of such a run, `startScriptedChecker` replaces the real session (no provider, route, usage or account is chosen or checked; the checker is still selected and admitted as usual before this). The stand-in is the live-test question session (real ACP adapter, in-process peer, local, OpenCode provider name only, never YOLO) in `<fixture>/scripted-checker`, claimed through the existing question-folder limit. Its one prompt calls the real verdict tool as that session (`coordinator.reportVerdict`) and ends its turn after a 25 ms pause. The post-create pause/stop fence is shared with the ordinary path.
- Removing the fixture releases the claim and deletes the folder. The same verdict is reported in every round; nothing from outside can change it.
- Not changed: the verdict tool, the queue's rules for verdicts, any non-fixture run, the MCP tool list, the IPC channel list (no new channel), or any approval or permission rule.

Acceptance and probe for the checker: in a live-test copy, `planQueueLiveTestFixtureStart({..., scriptedChecker: {verdict: 'PASS', findings: [{severity: 'low', summary: '...', confidence: 60}]}})` with a worker and a different-provider checker named; the job ends `landed` with that finding in its saved verdict and no checker model run; the same with a FAIL (high and low finding) shows the high finding only in the worker's next prompt. Refusals and cleanup are in the livetest file.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "4.1 Run a disposable plan queue item whose verifier returns PASS with a low-severity suggestion",
  "expectedResult": "The item proceeds on PASS and shows the suggestion in its optional details; on a mixed FAIL only the high finding reaches the next fix prompt while the saved report keeps both."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
