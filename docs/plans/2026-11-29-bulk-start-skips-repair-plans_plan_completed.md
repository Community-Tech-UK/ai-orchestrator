## Status

On main: yes (this landing commit)
Implemented 29 Nov 2026 in the queue worktree; awaiting the independent check. Done: `managedRepairPlanNote` in
`plan-queue-markdown-source.ts` (called from `leftOutNote`, bulk starts only, plans runs, whole-plan jobs) and four-plus
specs in `plan-queue-run-start.spec.ts`. Focused specs and `npm run checks` pass; the full suite is left to the verifier.
Decision: a plan is "managed" when its repair record's `planPath` is this exact file and the record is not a
cross-repository repair, so the copied plan in the owner's repository and the source-side original of a cross-repository
repair both keep today's behaviour. Evidence: `2026-11-29-bulk-start-skips-repair-plans_plan_history_73ed81b4902e5d0cf92f7ada7a3733c635ed8cfd1c8bbb1f942da70e614f8618_completed.md`.

# Bulk Plan Queue starts leave out automatic repair plans

## Problem (observed 26-28 Nov 2026)

A plans run started without a glob (or with a wildcard glob) discovered every `docs/plans/capability-<repair id>_plan.md`
file and queued each as an ordinary job. Those files are automatic capability-repair plans that the capability service
runs in its own repair runs (`plan-queue-capability-service.ts`, `plan-queue-capability-store.ts`). In run
`9e3bbe1e-682c-48db-a222-1b721dbf0056` five such ordinary jobs did real work and then parked `needs-setup`, because
`plan_queue_report_capability_probe` only accepts a probe from the repair's own linked item. The work sat on branches,
a worker and a checker were wasted per plan, and James saw five confusing stopped jobs.

Exception that must keep working: a repair whose `repairRepository` is a different repository is run by that
repository's owner, who queues the copied `capability-<id>_plan.md` in their own run; `adoptOwnerRun` then links that
item (see the comment above `adoptOwnerRun` in `plan-queue-capability-service.ts`).

## Required behaviour

1. A bulk start (no glob, or a glob with `*` or `?`) leaves out a `capability-<id>_plan.md` whose repair record in this
   store is managed by the capability service for this same repository, with a plain left-out note such as
   "Left out: this is an automatic repair plan; the queue runs it itself as a repair." It appears in the start result's
   item list as `skipped`, like the other left-out notes.
2. A capability plan copied into another repository for its owner (the cross-repository case) is still discovered and
   queued by a bulk start there, so `adoptOwnerRun` can link it.
3. Picking a capability plan by exact name (`glob` with no wildcard) still starts it, as today for other left-out notes.
4. A capability plan file with no repair record at all is treated as an ordinary plan (nothing to defer to).

## Step 1. Leave managed repair plans out of bulk starts

- [x] Read `plan-queue-run-start.ts`, `plan-queue-markdown-source.ts` (`leftOutNote`, `oversizedNote`),
  `plan-queue-work-source.ts`, `plan-queue-capability-store.ts` and `plan-queue-capability-service.ts`
  (`adoptOwnerRun`) and their specs. Reproduce first: a spec where a bulk start in a repository holding a managed
  `capability-<id>_plan.md` queues it today.
- [x] Implement the left-out rule in the markdown work source's `leftOutNote` (or the closest existing seam that already
  sees the store and the run), using the capability store's record for the plan path, so only bulk starts are affected
  and the cross-repository owner case and exact-name picks keep today's behaviour.
- [x] Specs: managed same-repository plan left out with the note; cross-repository copied plan still queued; exact-name
  pick still queued; plan file with no record queued as ordinary.
- [x] Run the focused specs, then `npm run checks` and `npm run test:quiet`.

Done when: all four behaviours above are covered by passing specs and the canonical checks pass.
