# Capability repair 8a561d26-243f-4647-890b-15674305be42

## Status

On main: yes (this landing commit). Closed on 29 December 2026.
Active. The overlapping-builds finding is fixed; awaiting the checker's review and its runtime probe.

Done: queue sessions on a Mac can run `ps` (signal fence rule, on `main` through job ade24a9b). A full run that stays on the computer builds `dist/main` first when no finished build is there. That build step is now the one job 8952d59d landed on `main`, taken unchanged: each build compiles and bundles in its own folder, then copies into `dist` one build at a time under a system lock. This branch's own mark (`dist/build-complete`), which the finding was about, is gone. Specs for these scripts and all seven static checks pass. The full suite was not run (the checker's).

Left in this branch beyond `main`: Vitest's own parser decides if a run names files, so `--maxWorkers 2` is a full run and builds first; its specs, a spec for the overlap in the finding, and one sentence in `docs/testing.md`. A trial merge with `main` is clean.

Known, on `main` already: a finished but out-of-date build is reused; a `dist` part built by the scripts from before 29 December carries no mark, so it is reused too; a checkout that borrows its parent's `node_modules` cannot build.

Next: checker probe (section "Probe for the checker"), landing, rebuild and worker update, then [the live check](capability-8a561d26-243f-4647-890b-15674305be42_plan_livetest.md). The originating check is not marked passed.

Decisions: "Refined proposal". Evidence: [history](capability-8a561d26-243f-4647-890b-15674305be42_plan_history_ffd932295c4de5779ecc3a2ab1909af91156f077e1037106e84c2353a4e0f908_completed.md), latest round 6.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "job-process-listing",
  "check": "npm run test:quiet",
  "requiredAction": "Let queue jobs on ct-test-mac run ps for their own processes, or send their full test runs to the PC.",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Run ps -p on the job's own shell",
      "observedAt": 1798211806000,
      "result": "operation not permitted: ps"
    },
    {
      "operation": "Full test run in the job folder",
      "observedAt": 1798209700000,
      "result": "opencode-fixture, disposable-worker and dev-app specs had failures; those three tools or specs call ps."
    }
  ],
  "alternative": "Ran only the test files that depend on the changed files, none of which needed ps.",
  "expectedResult": "ps -o command= -p works for processes the job started, and the full suite can pass in a queue job on ct-test-mac.",
  "implementation": "Allow ps in the queue worker's sandbox on the test Mac, or route a job's full suite to a computer where it works, and check this when the job starts.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined proposal (26 December 2026)

Cause: Mac queue workers run under the signal fence (`src/main/sandbox/signal-fence.ts`, allow by default, only signals limited). macOS starts no setuid program from inside any sandbox, so `/bin/ps` is refused and specs whose scripts use it fail.

Two other jobs built this control and neither has landed: 8952d59d and bf002c21 (the same change plus a wiring test, on current `main`). bf002c21's diff is reused unchanged, so the three branches merge without conflicts and no second route appears.

| File | Change | Acceptance |
| --- | --- | --- |
| `src/main/sandbox/signal-fence.ts` | Let `/bin/ps`, that exact path only, start outside the fence | A fenced process runs `ps -o command= -p` for a child it started; without the rule it is refused; signalling outside the fence and `/usr/bin/top` stay refused; hardened sessions unchanged |
| `src/main/sandbox/signal-fence.spec.ts` | Real tests for the above | Pass on a Mac outside any sandbox |
| `scripts/run-tests-quiet.js` and specs | A full run that stays on the computer builds first when no finished build is there (`scripts/compile-main.js`, landed by job 8952d59d and used unchanged); Vitest's parser says whether arguments name files | Unit and wiring tests |
| `src/main/cli/adapters/claude-env-pack.spec.ts` | Clear inherited limit variables per test | Passes inside a queue session |
| Comments, tool description, `docs/testing.md`, capability runbook | Say what can now run `ps` | No statement left claiming every session is refused |

Not built: a check at job start (the rule ships in the same policy that fences the job, so there is no separate setup to check), and sending a test-Mac job's full run to the PC (needs a new key on the test Mac, which this plan does not grant).

Stale ownership, cancellation and recovery do not apply: the control holds no resource or state.

Scope note: `ps` becomes available to every fenced session on a Mac, not only test runs. It only reads. It is setuid, so macOS ignores library injection variables for it, and a fenced session can already see other processes through `pgrep` and `lsof`.

## Probe for the checker

On a test-Mac copy started with `--mac --checked-tree`, each through `dev-app.js shell --port <p> '...'` (10 minute limit per command). Start each with `export NO_COLOR=1; mkdir -p _scratch; P="$(node -p "require(\"./dist/main/sandbox/signal-fence.js\").SIGNAL_FENCE_POLICY")"`.

1. `/usr/bin/sandbox-exec -p "$P" -- /bin/sh -c '/bin/sleep 20 & c=$!; ps -o command= -p $c; kill $c'` prints `/bin/sleep 20`. With `OLD="$(printf "%s\n" "$P" | grep -v /bin/ps)"` in place of `$P`, `ps` is refused.
2. `npx vitest run src/main/sandbox/signal-fence.spec.ts` (13 pass, none skipped).
3. `/usr/bin/sandbox-exec -p "$P" -- node node_modules/vitest/vitest.mjs run scripts/remote-checks/disposable-worker.spec.ts src/main/plugins/plugin-provider-compiled.spec.ts src/main/cli/adapters/claude-env-pack.spec.ts` (all pass).
4. `/usr/bin/sandbox-exec -p "$P" -- node node_modules/vitest/vitest.mjs run scripts/remote-checks/dev-app.spec.ts scripts/remote-checks/opencode-fixture.spec.ts` (all pass, one skip).

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "npm run test:quiet",
  "expectedResult": "ps -o command= -p works for processes the job started, and the full suite can pass in a queue job on ct-test-mac."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
