# Capability repair eaf424c4-bc96-44d5-9e65-c8c2b6dcfbb4

## Status

On main: yes (this landing commit)
Prerequisite met, no code change needed. James signed Claude in on the test Mac on 8 December 2026. On 9 December 2026 a fresh `dev-app.js start --mac --needs claude` copy there (exit 0) reported `provider.claude` ready ("Claude is ready", healthy) through the app's own startup check; the copy was then stopped. Next: the coordinator reruns the originating check (scratch Claude sessions, checks 1, 5, 9, 10, 12, 23, 27). Evidence: capability-eaf424c4-bc96-44d5-9e65-c8c2b6dcfbb4_plan_history_8d8eb7e274012d3b0c8e4e81fd9c8fd2b47d01c0aa9f8cd11a9f16c54b473691_completed.md. No scratch Claude turn was run here.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "claude-signed-in-dev-copy",
  "check": "Run scratch Claude sessions in a rebuilt dev copy (checks 1, 5, 9, 10, 12, 23, 27)",
  "requiredAction": "A dev-app.js copy on a non-MacBook computer where Claude is signed in so scratch Claude turns can run",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "dev-app.js start --port 9535 --mac (test Mac); getStartupCapabilities",
      "observedAt": 1796623398573,
      "result": "provider.claude status disabled: Claude CLI is not logged in; Codex, Cursor, OpenCode ready."
    },
    {
      "operation": "Created a scratch Claude instance and switched mode",
      "observedAt": 1796623723912,
      "result": "Turn ended with 'Signed out of Claude. What to do: Sign in to continue.'"
    },
    {
      "operation": "Checked James's MacBook default Claude profile with claude auth status",
      "observedAt": 1796624900000,
      "result": "loggedIn true on the MacBook; not used because starting a visible dev app there is outside this unattended run's authority."
    }
  ],
  "alternative": "The MacBook has a working Claude, but agents may not open a dev app there without a yes in the current task.",
  "expectedResult": "A dev copy whose Claude check reports ready, so scratch ask-first sessions, helpers and the mock connector can run and be driven over CDP.",
  "implementation": "Either sign the test Mac's Claude in through the normal secure route (a person step), or add a dev-app.js option that runs a copy on the test Mac using a disposable, separately signed-in Claude profile; do not copy logins between computers."
}
</capability_evidence>

## Implementation and acceptance

- [ ] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [ ] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [ ] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Run scratch Claude sessions in a rebuilt dev copy (checks 1, 5, 9, 10, 12, 23, 27)",
  "expectedResult": "A dev copy whose Claude check reports ready, so scratch ask-first sessions, helpers and the mock connector can run and be driven over CDP."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
