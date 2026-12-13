## Snapshot of 2026-12-11-repair-findings-kept_history.md

# Round evidence: repair findings kept (LT-1285)

## Round 1 (11 December 2026, queue worker)

- Reproduction first: `plan-queue-capability-repair-findings.spec.ts` on unchanged code: 3 of 4 failed. The repair job's park detail was "Waiting for its linked capability repair...", the later reconcile replaced the repair's text with "The repair is set aside", and the original job's detail never named the missing control.
- Fix: `plan-queue-repair-wait.ts` (new), `plan-queue-coordinator.ts` routing, `plan-queue-item-flow.ts` (`onVerifierOutcome(..., waitingFor)` stores the review then parks), `plan-queue-capability-service.ts` (`waitingDetail`, shared `waitingStatus`, `furtherPrerequisite`, reconcile keeps it), `plan-queue-capability-store.ts` (field), `plan-queue-capability-control.ts` (resume clears it).
- Existing spec updated for the one legitimate wording change: `plan-queue-capability-service.spec.ts` "writes one status for a job waiting on two repairs" (technical repair's line now starts "Needs: <missing control>.").
- `npm run test:quiet -- src/main/plan-queue`: 225 files, 4072 tests passed. `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed. Both ran on the Windows PC.
- Size ratchet: `plan-queue-item-flow.ts` ceiling 893 to 898 (`scripts/check-ts-max-loc.ts`); `plan-queue-coordinator.ts` did not grow.
- Register: LT-1285 index row and section marked fixed in source in the root `livetest-remediation-register.md` (the worktree copy has no LT-1285 rows because they are uncommitted in the root).
- Not run: the full test suite (the verifier does that); no live run (specs cover all three points).

## Round 2 (11 December 2026, verifier finding 1)

- Finding: discarding a repair job left `furtherPrerequisite` set. Fix: coordinator `discard-item` now calls `noteCapabilityControl`, which for `discard-item` only clears `furtherPrerequisite` (the discard is restorable, so state is not cancelled); reconcile's cancelled save also clears it.
- New spec in `plan-queue-capability-repair-findings.spec.ts` drives `coordinator.control({action:'discard-item'})`, then reconcile.
- `npm run test:quiet -- src/main/plan-queue`: 225 files, 4073 tests passed. `npm run checks`: all 7 passed.
