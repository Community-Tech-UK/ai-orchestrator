# Capability repair ee6ddcfc-ff96-4eb9-92ac-76823bb09b94

## Status

On main: yes (this landing commit)
Active. Reproduced: the missing tool is a stale running build, not a code defect. `account_trial` is on main (landed 27 Nov, commit 274978688) and builds; the app that runs queue workers has `dist/main` from 24 Nov, so its tool list lacks it, while its other orchestrator tools (run_on_node, plan_queue_*) are present. No code change made. Checks pass (see history). 28 Nov: the resumed worker session now lists `account_trial`, and `status` returned an empty lease list (the originating expected result), so the running app has since been rebuilt. Next: the independent checker probes it on the PC or test Mac and reports the receipt. Round evidence: [history](capability-ee6ddcfc-ff96-4eb9-92ac-76823bb09b94_plan_history_e45d195060f0101a9acf0a612e9c744d020d0d1d04736023de89870dbd245bda_completed.md).

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "account-trial-tool-in-running-app",
  "check": "Reserve three accounts and start per-arm chat sessions via account_trial",
  "requiredAction": "Rebuild or restart a Harness copy that includes account_trial and run its livetest, in a way that does not restart Harness while sessions are live.",
  "platform": "any",
  "provider": "harness",
  "classification": "setup",
  "attempts": [
    {
      "operation": "ToolSearch for account_trial in this worker session",
      "observedAt": 1795781100000,
      "result": "No matching tool. The code exists on main in src/main/providers/account-pool/account-trial-lease-service.ts but is not exposed here."
    }
  ],
  "alternative": "James reserves the three profiles and starts the arm sessions by hand.",
  "expectedResult": "account_trial status returns an empty lease list from an ordinary session.",
  "implementation": "Run the pending capability-cd33bb0f livetest on a rebuilt app copy, then make the tool available to queue workers."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions. (Refined: no new interface; the existing `account_trial` control from cd33bb0f already restricts to leased, test-owned profiles. Acceptance is the cd33bb0f livetest run against a rebuilt copy.)
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant. (Nothing new to implement: the control, its 92 focused tests covering out-of-lease refusal, stale hand edits, owner exit, expiry and startup recovery already exist on main. The gap is only the running build.)
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Reserve three accounts and start per-arm chat sessions via account_trial",
  "expectedResult": "account_trial status returns an empty lease list from an ordinary session."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
