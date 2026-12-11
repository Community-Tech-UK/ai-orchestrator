# Capability repair b3759b4a-4b15-4ca6-b2a5-23f2882fd982

## Status

On main: yes (this landing commit)
Built, awaiting independent review and the checker's runtime probe. Design decision: no unsandboxed launch of Electron on this Mac with the real vault, because that would let a hardened session run worktree code outside its fence with the vault open (a permission this plan does not give). Instead a live-test copy can run a test-owned `bw` stand-in (see "Refined implementation"), so the real form, handler, vault and unlock code run against an unlocked fixture vault on the test Mac or PC. Checks green: `npm run checks` (7/7), 275 related spec files. A trial probe on a test Mac copy passed end to end (refusal, move, binding, restore), then was stopped. Resumed 2026-12-11: nothing further to build; the three touched spec files re-ran green (49 tests). Open: independent review and the checker's runtime probe ([livetest](capability-b3759b4a-4b15-4ca6-b2a5-23f2882fd982_livetest.md)). Decision (James, 11 Dec 2026): a stand-in vault with made-up test logins on a test computer is acceptable for the origin check; do not use James's real vault. Round evidence: `_history.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "unlocked-vault-form-livetest",
  "check": "Check 1: enrol an existing login through the rendered form with a real unlocked Bitwarden vault, including the jail refusal, folder move, binding and restoration.",
  "requiredAction": "Run the actual Electron renderer form on a computer that can both start Electron and access the real Bitwarden vault without exposing credentials.",
  "platform": "macos",
  "provider": "harness",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Review the 2026-12-10 evidence run and the current form, IPC and vault wiring.",
      "observedAt": 1796947639088,
      "result": "The real-vault backend path passed, while the required rendered-form submission remains unobserved because Electron cannot start from this hardened queue worker; the test Mac does not hold the real vault."
    }
  ],
  "alternative": "The same backend method was exercised with the real vault and the form-to-IPC path was separately proved against a locked vault, but neither proves one rendered, unlocked real-vault submission.",
  "expectedResult": "The form reports the out-of-folder refusal, then completes an authorised folder move and origin binding, and the test item is restored.",
  "implementation": "Provide a policy-compliant queue execution setup that can launch the existing Electron app with access to the existing vault, without disabling Electron sandboxing or exposing a credential value."
}
</capability_evidence>

## Refined implementation

Reproduced 2026-12-11: from this hardened worker a bare Electron app's main process starts but the renderer fails with `sandbox initialization failed: Operation not permitted`; the old `--no-sandbox` workaround is ruled out by this plan. The test Mac has no real vault, and copying credentials there is out of bounds.

Files: `scripts/remote-checks/bw-stand-in.js` (the stand-in `bw`, fixture, install/inspect/restore), `src/main/app/live-test-context.ts` (`resolveLiveTestBwStandIn`, sharing the Claude stand-in's ownership checks), `src/main/browser-gateway/browser-bw-runner.ts` (uses the stand-in, looked up per command; an unsafe one is an error, never a fall back to real `bw`), specs beside each, and a runbook row.

Acceptance: stand-in refuses commands while locked or with a stale session; answers only the enrol path's commands; rejects an unsafe, linked or foreign-profile file and is ignored outside a live-test copy; the real `CredentialVault` and unlock code give the jail refusal, move, binding (no password column), origin lock and restore against it; the rendered form does the same in a running copy.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 1: enrol an existing login through the rendered form with a real unlocked Bitwarden vault, including the jail refusal, folder move, binding and restoration.",
  "expectedResult": "The form reports the out-of-folder refusal, then completes an authorised folder move and origin binding, and the test item is restored."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-b3759b4a-4b15-4ca6-b2a5-23f2882fd982_plan_history_4b7a71e3e0592c32195a1e01d291988a7402b962b326ee22dccf612e58da0a82_completed.md`.
