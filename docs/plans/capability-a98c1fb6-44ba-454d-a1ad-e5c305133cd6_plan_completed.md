# Capability repair a98c1fb6-44ba-454d-a1ad-e5c305133cd6

## Status

On main: yes (this landing commit). Closed on 29 December 2026.
Active. Fence rule implemented (on `main`); awaiting independent review and the checker's runtime probe.

Done: fenced Mac sessions can run `ps` (repair ade24a9b). Check 2 passed. On the test Mac the three spec files passed inside that fence (405 tests; `top` still refused). Round 4 fixed the last review's two findings on this job's branch: stopping every code index watcher now stops them all at once, and the Set aside journey spec fails when a late stand-in turn fails. Both reproduced first. Related tests (336) and all seven standard checks pass.

Open: the checker's probe (section "Probe for the checker"). The test Mac is reachable but often too loaded to start a copy (29 December, load 54 to 134 against a limit of 15), so start it first, in the background, with `--remote-only`. Then check 1 from a session Harness itself starts there, see [the live check](capability-a98c1fb6-44ba-454d-a1ad-e5c305133cd6_plan_livetest.md). The originating check is not marked passed. Full suite not run (the checker's).

Next: independent review and probe, then the live check.

Evidence: [history](capability-a98c1fb6-44ba-454d-a1ad-e5c305133cd6_plan_history_213acf40cbafc92dc1887e66ad932193ed9553feb54a312745507ad45588fc6c_completed.md).

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "queue-session-process-listing",
  "check": "npm run test:quiet",
  "requiredAction": "Let a queue job's test run read the command line of the processes it started",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Run /bin/ps on the job's own shell",
      "observedAt": 1798204296486,
      "result": "operation not permitted; 89 tests in three helper-script specs failed in the full run."
    }
  ],
  "alternative": "The three spec files and their scripts match merged main and are outside this step.",
  "expectedResult": "The three spec files can run to a real result inside a queue job.",
  "implementation": "Run a queue job's test command where ps is permitted, such as the remote test runner, keeping the session sandbox as it is."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined proposal

Cause: `scripts/remote-checks/route.js` sends a run to a test computer only when the computer has `~/.ai-orchestrator/remote-checks/config.json`. The coordinating Mac has one with this Mac switched off, so even a named-file run goes to a test computer. The test Mac has none, so a job there runs locally inside the signal fence (`src/main/sandbox/signal-fence.ts`), where macOS refuses the setuid `/bin/ps`.

| Option | Outcome |
| --- | --- |
| Allow `/bin/ps` in the signal fence | Chosen. On `main`, landed by repair ade24a9b (8952d59d and bf002c21 built the same rule). Specs: `src/main/sandbox/signal-fence.spec.ts`. This job adds no file |
| Give the test Mac a route to the Windows PC | Needs a new key on the test Mac, which this plan does not grant |
| Change the three scripts to stop using `ps` | Rewrites how they decide which processes to stop, to work around a rule the fence change already fixes. Not chosen |

### Acceptance checks

With the fence rule in the installed app and test Mac worker:

1. In a queue job on the test Mac, `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts scripts/remote-checks/disposable-worker.spec.ts scripts/remote-checks/opencode-fixture.spec.ts` reaches a real result with no `/bin/ps: Operation not permitted`. Deferred to [the live check](capability-a98c1fb6-44ba-454d-a1ad-e5c305133cd6_plan_livetest.md).
2. The same command from a queue job on the coordinating Mac still runs on a test computer and passes. Passed.

### Probe for the checker

The rule only matters on macOS, so probe on the test Mac with a disposable copy of the reviewed checkpoint. No agent session is needed.

1. From the job checkout: `node scripts/remote-checks/dev-app.js start --mac --remote-only --port <p> --data /tmp/aio-lt-<name>`. Run it in the background before reviewing and leave it running: it waits until the test Mac has room (checked 29 December 2026: reachable, loaded by other jobs' test runs). A busy test Mac is not a missing setup; if the command is cut off, run it again.
2. With `dev-app.js shell --port <p> '<commands>'`, set `POLICY=$(node -p 'require("./dist/main/sandbox/signal-fence.js").SIGNAL_FENCE_POLICY')`.
3. Run `/usr/bin/sandbox-exec -p "$POLICY" -- /bin/bash -c '/bin/ps -p $$ -o pid=; echo "ps $?"; /usr/bin/top -l 1 -n 0 >/dev/null; echo "top $?"'`. Expected: `ps 0`, and `top` refused.
4. Optionally run the three spec files the same way (about 6 minutes; the shell stops a command after 10).
5. `dev-app.js stop --port <p>`, then remove the data folder with `ssh ct-test-mac`.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "npm run test:quiet",
  "expectedResult": "The three spec files can run to a real result inside a queue job."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
