# Capability repair ade24a9b-ae32-452e-85c2-74b196d9dcd4

## Status

On main: yes (this landing commit). Closed on 27 December 2026.
Active. Implemented; awaiting independent review and the checker's runtime probe.

Done: queue sessions on a Mac can run `ps` (signal fence rule). On the test Mac the three spec files the originating check named pass inside the new fence. Targeted specs and all seven checks pass. The full suite was not run (the checker's).

Note: jobs 8952d59d and bf002c21 built the same rule. Once any one of the three lands, the rule is on `main`.

Next: checker probe (section "Probe for the checker"), landing, rebuild and worker update, then [the live check](capability-ade24a9b-ae32-452e-85c2-74b196d9dcd4_plan_livetest.md). The originating check is not marked passed.

Decisions: "Refined proposal". Evidence: [history](capability-ade24a9b-ae32-452e-85c2-74b196d9dcd4_plan_history_c34ebada495995ecef4cd318eeb1e803d62102441c1d736e5e81729b4bf6bb53_completed.md).

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "full-suite-test-session",
  "check": "npm run test:quiet",
  "requiredAction": "Let a worker on ct-test-mac run the whole suite: permit ps in its test processes, or set up remote checks so the run goes to a test computer.",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Run ps from the worker shell and run the whole suite in ten parts",
      "observedAt": 1798218870000,
      "result": "ps is refused (operation not permitted). opencode-fixture.spec.ts fails 51, disposable-worker.spec.ts fails 9 and dev-app.spec.ts does not finish."
    },
    {
      "operation": "Look for a route to the Windows PC",
      "observedAt": 1798218870000,
      "result": "No remote-checks config on this computer and no SSH entry for the PC."
    }
  ],
  "alternative": "Every other test file was run here in parts; these three files cannot pass in this sandbox.",
  "expectedResult": "npm run test:quiet runs to completion from a worker on ct-test-mac.",
  "implementation": "Either allow ps in the worker sandbox for test processes or provision the test machine settings on ct-test-mac. Verify by running the three named spec files from a worker session.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined proposal

Cause: Mac queue workers, on this Mac and on `ct-test-mac` (`local-instance-manager.ts` builds the same adapter), run under the signal fence (`src/main/sandbox/signal-fence.ts`). macOS starts no setuid program from inside any sandbox, so `/bin/ps` is refused and specs whose scripts call it fail (`disposable-worker.js`, `dev-app.js`, `opencode-fixture.js`). Queue jobs are not hardened, so the fence is the only sandbox involved.

Two sibling jobs (8952d59d, bf002c21) had built the control on their own branches; neither is on `main`. The fence rule, its tests and the text it overtakes are copied unchanged from bf002c21, so whichever lands second merges cleanly. Its `dist/main` compile and env-pack spec fixes are not copied: this job's evidence shows every other test file passing, and those jobs carry them.

Not chosen: remote-checks settings on `ct-test-mac` need a new key there, which this plan does not grant.

| File | Change | Acceptance |
| --- | --- | --- |
| `src/main/sandbox/signal-fence.ts` | Let `/bin/ps`, that exact path only, start outside the fence | A fenced process lists processes; signalling outside the fence and `/usr/bin/top` stay refused; hardened sessions unchanged |
| `src/main/sandbox/signal-fence.spec.ts` | Real tests for the above | Pass on a Mac outside any sandbox; the listing test fails there without the rule |
| `host-process-inspector.ts`, `orchestrator-host-process-tools.ts`, `orchestrator-tools-step.ts`, capability runbook | Say what can now run `ps` | No statement left claiming every session is refused |

Scope note: `ps` becomes available to every fenced session on a Mac, not only test runs. It cannot signal or change anything.

Runtime effect: the running app and the test Mac's worker keep the old fence until they are rebuilt and restarted or updated.

## Probe for the checker

On a test-Mac copy started with `--mac --checked-tree <tree>`, each through `dev-app.js shell --port <p> '...'` (10 minute limit per command). Start each with `export NO_COLOR=1; mkdir -p _scratch; P="$(node -p "require(\"./dist/main/sandbox/signal-fence.js\").SIGNAL_FENCE_POLICY")"`.

1. `npx vitest run src/main/sandbox/signal-fence.spec.ts` (13 pass, none skipped).
2. `/usr/bin/sandbox-exec -p "$P" -- node node_modules/vitest/vitest.mjs run scripts/remote-checks/disposable-worker.spec.ts scripts/remote-checks/dev-app.spec.ts scripts/remote-checks/opencode-fixture.spec.ts` (the three files the originating check named: all pass, platform skips only).

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "npm run test:quiet",
  "expectedResult": "npm run test:quiet runs to completion from a worker on ct-test-mac."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
