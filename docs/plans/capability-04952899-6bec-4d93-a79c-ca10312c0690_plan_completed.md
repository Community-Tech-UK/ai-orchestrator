# Capability repair 04952899-6bec-4d93-a79c-ca10312c0690

## Status

On main: yes (this landing commit)
Implemented in the queue worktree; waiting for independent review and the runtime probe. Done: the `failing-test` live-test fixture workload (a repository whose one test fails on main, checks run through a stand-in test route), the `routeCutOnce` switch (the first comparison with main runs on another machine, once), specs including the real gate runner fed the stand-in's output, the runbook row, and the livetest doc [capability-04952899-6bec-4d93-a79c-ca10312c0690_plan_livetest.md](capability-04952899-6bec-4d93-a79c-ca10312c0690_plan_livetest.md). Decision: the stand-in prints the machine line itself because the real runner and the PC's allow-list accept only named repositories and a cut on the shared PC would stop other jobs; widening either needs James. Next: the checker probes `planQueueLiveTestFixtureStart` with `workload: 'failing-test'` on the PC or test Mac and reports it; then the originating check is rerun. Evidence: capability-04952899-6bec-4d93-a79c-ca10312c0690_plan_history_13ebab2a00a62a10a3261ef2301dbe42c5fe4b3629a051f2c5125232c00ba864_completed.md.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "queue-check-failure-fixture",
  "check": "3. A failure on a real job is compared on the same machine",
  "requiredAction": "Start a disposable queue job whose test fails on main too, run its checks on a test machine, and make the route to that machine fail for one run only.",
  "platform": "macos",
  "provider": "harness",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Call plan_queue_start from the queue worker with a nonexistent workspace",
      "observedAt": 1796676713000,
      "result": "plan_queue_start tool unavailable"
    },
    {
      "operation": "Read the built-in livetest fixture (plan-queue-livetest-fixture.ts)",
      "observedAt": 1796676713000,
      "result": "Repository has only a README and a plan; no test, no package.json; starts with keepOnThisMac true, so checks stay on the Mac."
    },
    {
      "operation": "Read remote check routing (route.js isQueueCheck) and remote-checks config",
      "observedAt": 1796676713000,
      "result": "Queue checks route to a test machine only for .worktrees/queue/ folders with queueChecks true (it is); no per-run way to cut the route."
    }
  ],
  "alternative": "Running from this repository would use the real backlog and land on main; cutting the shared PC route would interrupt other jobs. Unit specs cover compareWithBase only with test doubles.",
  "expectedResult": "First job's receipt says the Windows PC and also-failing-on-base; the second returns to waiting with 'different machine' in its tail and uses no round.",
  "implementation": "Add a 'failing-test' workload to the livetest fixture: a tiny repo with package.json, a test script that routes through the remote check runner, and one failing test committed on main. Allow its checks to go to a test machine while jobs stay local. Add a per-run switch (a stand-in ssh on that run's own path, as used on 8 November) that makes the route fail between the job's check and the comparison with main. Test: spec for the workload, and a live run showing both receipts. Remove the fixture afterwards.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Refined design (written before editing code)

Reproduced 9 December 2026 from the queue worktree: `PlanQueueLiveTestFixtureStartSchema.safeParse` refuses `workload: 'failing-test'` and `routeCutOnce` (schema is `.strict()` with `workload: z.enum(['small','long'])`), and `start` always passes `config: { keepOnThisMac: true }` with no check list, so a fixture job has no checks at all. `plan_queue_start` is not callable by a worker (only the owning parent), so no queue was started.

Why not send the fixture to the real PC: `scripts/remote-checks/projects.js` and `remote-run.sh` refuse any repository not on their allow-list ("adding a repository needs James to name it"), and a route cut on the shared PC would hit other jobs. Widening either is new authority, so this plan does not. Instead the fixture carries its own **stand-in test route**: a runner inside the fixture repo that prints the same `Ran on <machine> in <n>s.` line the real runner prints, which is the only thing `compareWithBase` reads (`ranOn` plus the failure keys). It tests Harness's receipt comparison on a real queue job, worktree and base copy; it does not test the ssh route itself (that has its own specs in `scripts/remote-checks/`). The livetest doc says so.

Changes (all under `src/main/plan-queue/` unless noted):
1. `plan-queue-livetest-fixture-route.ts` (new): the fixture's files as text: `package.json` (scripts only, so no install), `scripts/fixture-test-route.js`, `test/fixture.test.js` (one assertion that always fails), and the plan text.
2. `plan-queue-livetest-fixture.ts`: workload `failing-test`; optional `routeCutOnce` (refused with any other workload); the failing test is committed on `main`; the run gets `verifierGates: ['npm run test:quiet']` and still `keepOnThisMac: true`; `route.json` written beside `repo/` in the fixture folder; `list()` reports `routeCut` (`armed`, `used` or null). Removal is unchanged: it deletes only the folder derived from the id.
3. `src/preload/domains/plan-queue.preload.ts`: payload type gains `'failing-test'` and `routeCutOnce`.
4. Stand-in runner: reads `route.json` through git's common dir; a job check prints `Ran on the Windows PC`; a main comparison copy (branch or folder named `base-gate-checks-`) prints the same, except once when `routeCutOnce` is armed, where it prints `Ran on the Mac`, then disarms (the route "heals", so the retry matches). Always exits 1 with a vitest-style `FAIL` line.
5. Specs: workload files and main commit; refusals; runner output; and the real `PlanQueueGateRunner.compareWithBase` fed the runner's real output (`also-failing-on-base` with the route up; "different machine" tail, `timedOut` and no round when cut; healed retry).
6. Docs: a row in `docs/plans/livetest-capability-repair-runbook.md`; `_livetest.md` beside this plan with the two live runs.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "3. A failure on a real job is compared on the same machine",
  "expectedResult": "First job's receipt says the Windows PC and also-failing-on-base; the second returns to waiting with 'different machine' in its tail and uses no round."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
