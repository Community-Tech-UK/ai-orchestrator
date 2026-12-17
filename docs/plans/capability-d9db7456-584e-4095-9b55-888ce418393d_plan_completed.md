# Capability repair d9db7456-584e-4095-9b55-888ce418393d

## Status

On main: yes (this landing commit)
Active, built, awaiting independent review and the checker's runtime probe (last item open). Control: `{"mode":"effort-mismatch"}` in the existing Claude stand-in (`scripts/remote-checks/claude-limit-stand-in.js`). Reproduced and exercised once on the test Mac by the worker: session pid 75237 to 81528, effort high to low, restart-from-summary notice, no in-place notice. Gates green (`npm run checks`, 6 targeted files). Verifier round 1 fixed in the runbook row only: the recipe's `changeModel` call now passes the session's current model (the schema refuses it without one), and cleanup says to delete only `claude-stand-in.json` to get the usage-limit stand-in back (deleting the `claude` file too runs the real CLI). Recipe: runbook row "Make a disposable Claude session acknowledge an effort switch". Evidence: `_history.md`. A repaired control never marks the originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "claude-effort-mismatch-fixture",
  "check": "Effort switch mismatch fallback (split out 28 Nov 2026)",
  "requiredAction": "Exercise an effort request that acknowledges a change while applied.effort stays unchanged, in an owned running app.",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Inspect the dated 17 Dec retained attempt and runtime reconciler tests",
      "observedAt": 1797464478062,
      "result": "The tested Claude CLI applies the requested effort. The documented PreModelSwitch hook does not run on effort changes. runtime-reconciler.runtime-change.spec.ts drives a mismatched applied effort in-unit only."
    }
  ],
  "alternative": "The successful in-place real CLI switch is retained, and unit tests cover mismatch. Neither observes the running app's fallback branch.",
  "expectedResult": "The running app shows the restart-with-summary result with no in-place-success notice, with before and after applied effort and process identity.",
  "implementation": "Use a pinned, disposable CLI version which exhibits the known mismatch, or add a test-owned protocol fixture that returns the mismatch, without altering real Claude settings or hooks."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined proposal and as-built

Reproduction: the existing routes could not do it. The real CLI applies the effort, the `PreModelSwitch` hook does not run on effort changes, and `runtime-reconciler.runtime-change.spec.ts` only mocks the mismatch. The call path is `changeModel` to the reconciler, `tryLiveClaudeSwitch` (`runtime-live-switch.ts`), `ClaudeCliAdapter.applyLiveRuntime`, `applyClaudeLiveRuntime` (`claude-live-runtime.ts`: `apply_flag_settings`, then `get_settings`, then compare `applied.effort`), and on a mismatch the replay path restarts from a summary.

Chosen interface (the test-owned protocol fixture, smallest): a third mode of the stand-in `claude` that a live-test copy already runs from its own `live-test-overrides/claude` (`resolveLiveTestClaudeStandIn`, owned profile only, never in a normal app). `claude-stand-in.json` of `{"mode":"effort-mismatch"}` makes it a resident session that acknowledges `apply_flag_settings` and `get_settings` reports the effort it started with. It changes no Claude setting or hook, contacts no provider, refuses other control requests and an unknown mode (exit 2), and ends with its session. It logs `start`, `effort-requested`, `settings-read`, `exit` (pid, session id, effort) to `claude-stand-in.log` beside itself.

Files: `scripts/remote-checks/claude-limit-stand-in.js`, its spec, `src/main/cli/adapters/claude-cli-adapter.live-test-stand-in.integration.spec.ts` (real adapter and real `tryLiveClaudeSwitch`), and the runbook row. Not for `--windows` copies. Acceptance for the checker: on a `--mac` copy, follow the runbook row; expect a new pid and session id, `startedEffort` high then low, the restart notice, no "in place" notice, and `Live model switch refused; falling back to replay` in `app.log`.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Effort switch mismatch fallback (split out 28 Nov 2026)",
  "expectedResult": "The running app shows the restart-with-summary result with no in-place-success notice, with before and after applied effort and process identity."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-d9db7456-584e-4095-9b55-888ce418393d_plan_history_46dc5a65bbe782aed4dd74c557fd35a7dbdb92465c24aef838e31a90e13a18d2_completed.md`.
