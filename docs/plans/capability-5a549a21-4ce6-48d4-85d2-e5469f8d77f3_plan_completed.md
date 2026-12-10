# Capability repair 5a549a21-4ce6-48d4-85d2-e5469f8d77f3

## Status

On main: yes (this landing commit)
Done (round 2, 9 Dec 2026): the verifier's failure was a real product defect (LT-1139), not a setup gap. Reproduced on ct-test-mac: approving the held `account_trial` card sent the session to `error` after 5.8 s. Fixed in `deferred-permission-handler.ts`: an alive-but-unconfirmed resume no longer fails (only `unrecoverable` does), and one adapter-level line starts the replay, because Claude CLI 2.1.339 stays silent until it reads a line. Live on a fresh test Mac copy: one approval, call ran, empty lease list, session `idle`; Bash control also passes. Specs, `npm run checks` and lifecycle tests pass. Next: independent checker probes the approval path on the rebuilt copy. Not covered: the Plan Queue loop (borrowed request) path, still strict. Evidence: the history file beside this plan.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "signed-in-claude-test-copy",
  "check": "0. Approval path in an ordinary session: from an ask-first live Claude session in the copy, call account_trial status and approve its waiting card once",
  "requiredAction": "A disposable dev copy with a signed-in Claude session that can raise and have approved one permission card",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Started dev copy on ct-test-mac with --needs claude and read getStartupCapabilities provider.claude",
      "observedAt": 1796703425694,
      "result": "status disabled/degraded: Claude isn't signed in (problem not-signed-in); read again after two restarts with the same result"
    },
    {
      "operation": "Considered a Codex ask-first session or a scripted stand-in claude as a substitute",
      "observedAt": 1796703700000,
      "result": "Rejected: the fix is in the Claude deferred-permission replay path, which neither exercises"
    }
  ],
  "alternative": "A copy on this Mac with a signed-in Claude was not used: unattended run, and the browser/desktop rule forbids a local window without James's yes.",
  "expectedResult": "Call runs after one approval and returns an empty lease list, with no unknown orchestrator-tools instance error.",
  "implementation": "No code repair is likely needed: sign Claude in on the test Mac's CLI profile (human credential step) or run the copy with --mac after James agrees, then rerun check 0 in the livetest doc."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "0. Approval path in an ordinary session: from an ask-first live Claude session in the copy, call account_trial status and approve its waiting card once",
  "expectedResult": "Call runs after one approval and returns an empty lease list, with no unknown orchestrator-tools instance error."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-5a549a21-4ce6-48d4-85d2-e5469f8d77f3_plan_history_2fb9a4ba0705a1fddedb01af2ce97b816df158a9131c939f67cc15c019090b69_completed.md`.
