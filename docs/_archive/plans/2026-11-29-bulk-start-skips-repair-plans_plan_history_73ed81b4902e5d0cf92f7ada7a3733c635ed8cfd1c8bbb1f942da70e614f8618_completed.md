## Snapshot of 2026-11-29-bulk-start-skips-repair-plans_history.md

# History: bulk start skips repair plans

## Round 1 (29 Nov 2026)

- Reproduced: with the fix reverted, two of the new specs failed (`discovered` instead of `skipped`) for a managed same-repository `capability-<id>_plan.md`.
- Fix: `managedRepairPlanNote` in `src/main/plan-queue/plan-queue-markdown-source.ts`, used by `leftOutNote` ahead of `oversizedNote`. `claimDocumentsAndCreateItems` only calls `leftOutNote` when not `queueDirectly`, so exact-name picks and the capability service's own repair run (exact glob) are unaffected.
- Specs added to `plan-queue-run-start.spec.ts`: managed plan skipped with the note; record naming this repository as repair target still skipped; exact-name pick queued; copied cross-repository plan discovered; no record means ordinary.
- Checks: `npm run test:quiet` on run-start, markdown-source, capability-service, capability-launch, run-start-memory specs: 106 passed. `npm run checks`: all 7 passed.
