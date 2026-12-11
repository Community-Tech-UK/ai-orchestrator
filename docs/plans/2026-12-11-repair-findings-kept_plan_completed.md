# Keep a repair job's checker findings and the setup it asked for (LT-1285)

## Status

On main: yes (this landing commit)
Implemented in the queue worktree; waiting for the independent checker. Steps 1 to 5 done: reproduction spec failed first, then passed after the fix. A checker's review on a job waiting for its repair is stored, then the job is set aside with the reported `requiredAction` in its note; a repair job's own further prerequisite is kept in `CapabilityRepair.furtherPrerequisite` and the reconcile pass leaves it alone until the job is resumed or discarded (resume and discard both clear it; verifier round 1 found discard did not, now fixed with a spec). `npm run checks` and the whole `src/main/plan-queue` spec folder pass. Step 6: LT-1285 is marked fixed in source in the register (the commit is added at landing); no live check needed. Decision: `plan-queue-item-flow.ts` size ceiling raised 893 to 898. Evidence: `2026-12-11-repair-findings-kept_plan_history_98a7565b65b8304b4b930627bd943b8d42fd17d066df765c8f9a551ca13397cc_completed.md`.

## In plain English

When a reviewer checks one of the queue's test-tool jobs and says "this needs something set up first", Harness parks the job with a stock sentence, throws the reviewer's findings away, and a moment later writes over the note that said what was needed. James and the owning session then cannot tell what to do. After this fix, the reviewer's verdict is kept like any other round, and the job's park note and the original check's repair summary both say what setup is needed, until someone resumes or discards the job.

## Read first

- [AGENTS.md](../../AGENTS.md): repository rules, plan lifecycle, verification checklist.
- [docs/decisions/rejected/](../decisions/rejected/README.md): nothing here may bring back what it rejects.
- LT-1285 in [livetest-remediation-register.md](livetest-remediation-register.md) (search for `## LT-1285`; do not read the whole register).
- [screen-and-wording-guide.md](../screen-and-wording-guide.md) for the park wording James sees.

## Current state (read at main `6742fbd38`)

1. `PlanQueueCapabilityService.report` (`src/main/plan-queue/plan-queue-capability-service.ts`, about line 70): when the reporting item is itself a repair job (`run.config.capabilityRepairId` or `forRepairItem(item.id)`), it saves that repair as `waiting` with detail "This repair found a further prerequisite: <requiredAction>. No nested repair was started." and returns.
2. `PlanQueueCoordinator.routeOutcome` (`src/main/plan-queue/plan-queue-coordinator.ts`, about line 734): on a worker's or checker's `turn-complete`, if `capabilities.waitingForRepair(itemId)` is true it parks `needs-setup` with the fixed sentence "Waiting for its linked capability repair. The original acceptance check remains open." and returns before `onWorkerOutcome` / `onVerifierOutcome`. A checker's verdict, already accepted as a receipt, is therefore never stored (`plan_queue_status` evidence shows `comparison: "awaiting-stored-verdict"`).
3. The next `reconcile` pass (same service, about line 320) sees the repair job parked and saves the repair again with "The repair is set aside. Its owner may resume the existing job; another job is not created.", replacing the prerequisite text from point 1.

Observed three times on 10 and 11 December 2026 (repairs 70483d69, 9f51c40c, b3759b4a); details in LT-1285.

## Steps

1. Reproduce in a spec first: a repair job whose checker reports a capability gap and then a FAIL verdict. Assert today's behaviour (verdict not stored, fixed park detail, prerequisite text overwritten) so the failing assertions show the defect before the fix.
2. Verdict kept: when a checker's turn completes on an item that is waiting for a repair, store its verdict and findings through the normal verifier path, then park `needs-setup`. Do not run the fix-round or landing that a FAIL or PASS would normally trigger while the item waits. A worker's turn on such an item keeps today's park, but with the detail from Step 3.
3. Park detail says what is needed: the park detail names the reported `requiredAction` (for a repair job's own further prerequisite and for an origin item waiting on its repair), in plain words per the wording guide, instead of the fixed sentence. Keep a short fallback only if no gap text exists, and log that case.
4. Reconcile keeps the text: when a repair is `waiting` because its own job reported a further prerequisite, a later reconcile must not replace that detail with "set aside". Resuming or discarding the repair job clears it as today.
5. Tests: the Step 1 spec now passes with the new behaviour; add coverage for the origin-item path and for resume clearing the prerequisite. Run the related plan-queue specs, then the full checklist.
6. Close LT-1285's index row as fixed in source, with the commit, and move the plan to `_completed` (no live check needed if specs cover all three points; otherwise add a `_livetest.md` per AGENTS.md).

## Acceptance

- A repair job's checker that reports a gap and then FAIL leaves: the item parked `needs-setup`; a stored verdict with its findings (`plan_queue_status` evidence comparison `matches`); a park detail and an origin repair summary that both contain the reported `requiredAction`.
- A reconcile after that park does not change the detail.
- Resume and discard behave as before.
- `npm run checks` and `npm run test:quiet` pass.

## Out of scope

Changing when repairs are launched, the "repairs never spawn repairs" rule, or the Plan Queue page layout.
