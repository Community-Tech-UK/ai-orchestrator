# Capability repair 8952d59d-6ee2-4ede-84e3-3aed178f05a3

## Status

On main: yes (this landing commit). Closed on 29 December 2026.
Active. Implemented, including a new fix for the verifier's round 1 finding (overlapping builds could leave an empty compiled file); awaiting independent review and the checker's runtime probe.

Done: queue sessions on a Mac can run `ps` (signal fence rule, already on main since b938162a1 landed the same rule from another capability plan, so it is not in this branch's diff); the two other environment-only failures are fixed; on the test Mac the previously failing spec files pass inside the new fence. Each build now compiles and bundles in a folder of its own, then copies into `dist` one build at a time. Its specs, all seven static checks and builds, a real overlapping build and a fresh review pass. The last full suite pass (Windows PC, not inside the Mac fence) predates the build step fixes of rounds 3 to 5.

Next: checker probe (section "Probe for the checker"), landing, then rebuild and worker update, then the live check in [the livetest file](capability-8952d59d-6ee2-4ede-84e3-3aed178f05a3_plan_livetest.md).

Decisions: see "Refined proposal". The originating check is not marked passed.

Evidence: [history](capability-8952d59d-6ee2-4ede-84e3-3aed178f05a3_plan_history_2d9dde281ad6efe553975b65be4735743721ce547e2e6c0adb25e87d0dd59d15_completed.md), latest round 5.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "queue-worker-full-test-suite",
  "check": "npm run test:quiet",
  "requiredAction": "Give a queue worker on ct-test-mac a way to run the full suite where it can pass, either on the configured test machine or with process listing allowed in an owned test run",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Run the full suite in the job folder",
      "observedAt": 1798201886793,
      "result": "95 of 59879 failed in 5 spec files; 'ps' is refused with 'operation not permitted'."
    },
    {
      "operation": "Look for remote test machine configuration",
      "observedAt": 1798201886793,
      "result": "No remote-checks config.json on this computer, so the run cannot be sent to the Windows PC."
    }
  ],
  "alternative": "Re-ran the two environment-only spec files and the Step 1 specs with inherited settings unset after build:main; 168 tests passed. This does not replace the full run.",
  "expectedResult": "npm run test:quiet exits 0 on the merged tree.",
  "implementation": "Provide the queue worker with the remote-checks route used by the coordinator, or an owned test runner that may list its own processes; verify with a full run."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined proposal (25 December 2026)

Cause: Mac queue workers run under the signal fence (`src/main/sandbox/signal-fence.ts`, allow by default, only signals limited). macOS refuses to start a setuid program from inside any sandbox, so `/bin/ps` fails. 89 of the 95 failures are three spec files whose scripts identify processes with `ps`. The other 6 are not sandbox faults: `claude-env-pack.spec.ts` reads the session's own `CLAUDE_CODE_*` limits, and `plugin-provider-compiled.spec.ts` needs `dist/main`, which a fresh job folder lacks.

Not chosen: sending a test-Mac job's run to the Windows PC needs a new key on the test Mac, which this plan does not grant.

| File | Change | Acceptance |
| --- | --- | --- |
| `src/main/sandbox/signal-fence.ts` | Let `/bin/ps`, that exact path only, start outside the fence | A fenced process lists processes; signalling a program outside the fence is still refused; `/usr/bin/top` is still refused. Hardened (deny by default) sessions unchanged |
| `src/main/sandbox/signal-fence.spec.ts` | Real tests for the above | Fail on the test Mac before the rule, pass after |
| `src/main/cli/adapters/claude-env-pack.spec.ts` | Clear the inherited limit variables before each test | Passes with a queue session's variables set |
| `scripts/run-tests-quiet.js`, `scripts/compile-main.js`, `scripts/sync-dist.js`, `build-preload.ts`, `package.json` (`build:main`) and their specs | A full run that stays on this computer builds `dist` first when `dist/main` is missing or `dist/sync-unfinished` is there. Each build compiles and bundles the preload in its own `dist-compiling.<process id>.*` folder, then copies it into `dist` under a lock; the mark is there from before the first copy until the last check passes | Unit tests: compiles when missing, leaves a finished one, stops with the compiler output on failure, compiles again after a layout that failed part way; another build's opened but unwritten file is never shipped; a second build waits for the first; `dist/preload` only ever holds the bundle; a killed layout leaves its mark; a dead run's folder is removed, a live one's kept |
| `docs/testing.md`, the capability runbook, `host-process-inspector.ts`, `orchestrator-host-process-tools.ts` | Say what can now run `ps` | No statement left claiming every session is refused |

Scope note: `ps` becomes available to every fenced session on a Mac, not only test runs. `ps` cannot signal or change anything, and a fenced session can already read the process list through `pgrep` and `lsof`. A narrower per-queue-session rule would be a second fence policy, which macOS will not nest inside the first.

Runtime effect: the running app and the test Mac's worker keep the old fence until they are rebuilt and restarted or updated.

## Probe for the checker

On a test-Mac copy started with `--mac --checked-tree`, each through `dev-app.js shell --port <p> '...'` (each command has a 10 minute limit and anything left running is killed). This runs the real fence rule outside any other sandbox:

1. `mkdir -p _scratch && npx vitest run src/main/sandbox/signal-fence.spec.ts` (13 tests, none skipped).
2. `mkdir -p _scratch && /usr/bin/sandbox-exec -p "$(node -p "require(\"./dist/main/sandbox/signal-fence.js\").SIGNAL_FENCE_POLICY")" -- node node_modules/vitest/vitest.mjs run scripts/remote-checks/disposable-worker.spec.ts src/main/plugins/plugin-provider-compiled.spec.ts` (all pass).
3. The same command with `scripts/remote-checks/dev-app.spec.ts scripts/remote-checks/opencode-fixture.spec.ts` (all pass, one platform skip).

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "npm run test:quiet",
  "expectedResult": "npm run test:quiet exits 0 on the merged tree."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
