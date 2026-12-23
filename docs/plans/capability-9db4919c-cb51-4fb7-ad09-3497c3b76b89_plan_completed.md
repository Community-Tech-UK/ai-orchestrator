# Capability repair 9db4919c-cb51-4fb7-ad09-3497c3b76b89

## Status

On main: yes (this landing commit)
Built, awaiting independent verification (uncommitted in the job folder, base ab861464c).

- Done: the live-test fixture start takes `maxRounds` (1-10) and start/list report the limit the run holds. See
  Design below. Reproduced the refusal first, then probed the new field in an owned copy on the test Mac.
- Next (checker): full gates, then the capability probe on the reviewed checkpoint. How to start a copy from
  inside the command sandbox is in `capability-9db4919c-cb51-4fb7-ad09-3497c3b76b89_plan_history_aab65dd77d23bc9cc14cde402580b69e6af2d1101843273df061e98a6136d8d6_completed.md`.
- Decisions: reuse the run config's bounds; no new stop behaviour; scripted checker, guard and removal unchanged.
- Open: the originating check also needs the same-finding stop on. `PARK_ON_REPEATED_FINDING` is false in this
  tree, so this control alone cannot make that check pass. With it on, the current order in
  `plan-queue-item-flow.ts` would also set aside the three-round job before any step-up. Both belong to the
  originating job, not this repair.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "scripted-queue-fixture-round-limit",
  "check": "Same-finding stop through the real queue",
  "requiredAction": "Start a disposable Plan Queue fixture with a scripted checker, no step-up worker, and a four-round limit.",
  "platform": "any",
  "provider": "harness",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Start a dev copy of the reviewed tree using dev-app.js and try the four-round scripted fixture",
      "observedAt": 1797971679515,
      "result": "The test Mac copy started. planQueueLiveTestFixtureStart rejected maxRounds as an unrecognized key and listed zero created fixtures."
    },
    {
      "operation": "Check the fixture schema, ordinary Plan Queue start tool and copy settings for a supported round-limit control",
      "observedAt": 1797971679515,
      "result": "The fixture supplies no maxRounds override and the plan default is three. Ordinary plan_queue_start exposes max_rounds but no scripted checker and does not create the owned fixture."
    }
  ],
  "alternative": "The coordinator spec can drive the four-round case with simulated sessions. A three-round disposable fixture can test the default limit, but does not exercise the specified early stop with one round still available.",
  "expectedResult": "An owned fixture reports a four-round limit and the real queue sets the job aside for the same finding after round three. A separate three-round fixture hands over to the step-up worker first.",
  "implementation": "Let the live-test-only fixture accept a bounded maxRounds using the existing Plan Queue schema and forward it to the coordinator. Keep the existing default, profile guard and scripted checker ownership. Cover forwarding and invalid input."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Design

The missing action is one optional field on the existing live-test-only fixture start. The queue already takes
`config.maxRounds` in `startRun` and enforces it; only the fixture's strict schema stops a test from setting it.

Files:

- `src/main/plan-queue/plan-queue-livetest-fixture.ts`: the start schema takes optional `maxRounds`, reusing the run
  config's own bounds (whole number, 1 to 10); `start` forwards it in the run config; the start and list results carry
  `maxRounds` read from the run itself (null when the run is gone), so a check sees the limit in force, not the request.
- `src/preload/domains/plan-queue.preload.ts`: the field in the typed payload.
- `src/main/plan-queue/plan-queue-livetest-fixture.spec.ts`: forwarding, default, list after restart, invalid values.
- `docs/plans/livetest-capability-repair-runbook.md`: the new field and what it does not prove.

Unchanged: live-test copy guard, fixture limit, ownership record, removal and cancellation, scripted checker,
`keepOnThisMac`, run config defaults, and every stop rule.

Acceptance checks:

1. In an owned live-test copy, a start with `maxRounds: 4` succeeds and both start and list report 4.
2. A start without it reports the plan default, 3.
3. `0`, `11`, `2.5`, a string and `max_rounds` are refused and nothing is made.
4. Removal of both fixtures leaves the list empty.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Same-finding stop through the real queue",
  "expectedResult": "An owned fixture reports a four-round limit and the real queue sets the job aside for the same finding after round three. A separate three-round fixture hands over to the step-up worker first."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
