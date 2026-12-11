## Snapshot of capability-cceafec5-6896-4a66-84d1-84f9eeeff6d4_history.md

# Round evidence: capability repair cceafec5 (restart orphan fixture)

Worker round 1. Plan: [capability-cceafec5-6896-4a66-84d1-84f9eeeff6d4_plan.md](capability-cceafec5-6896-4a66-84d1-84f9eeeff6d4_plan.md).

## Reproduction (call path read, not run)
- `LivetestChildService.reapOrphans()` (`plan-queue-livetest-child.ts`) runs at the top of `startOne`, after `requireCaller` and before any provider refusal.
- `plan-queue-bootstrap.ts` ends a child's children on its owner's `instance:removed` and on a `terminated` status change, so an owner can never be retired with its child left behind in a running app.
- A restart keeps no session: `session-recovery-initialization.ts` only files autosaves into History ("Startup autosave archive finished"). The earlier probe in `capability-c1c9b893-..._livetest.md` saw both a normal and a hard restart end the child.
- Conclusion: a live child whose owner names nothing cannot arise, so the test control could not create the reaper's state. No remote app was started in this round; the earlier probe's log lines are the runtime evidence for the reproduction.

## Built (worktree)
- `src/main/plan-queue/plan-queue-livetest-child-orphan.ts` (+ spec, 21 tests incl. restart, tampered records, links, a real `LivetestChildService.start` reaping it).
- `plan-queue-livetest-child-call.ts`: `CALLER_FOLDER` exported; `removePlainFolderInside` shared.
- Channel `LIVE_TEST_CHILD_ORPHAN`, handler in `live-test-child-call-handlers.ts` (+ spec), preload `planQueueLiveTestChildOrphan`, generated channels and inventory.
- Runbook row (root checkout, untracked) and `_plan_livetest.md` with the probe steps.

## Commands
- `npm run test:quiet -- <orphan spec> <child-call spec> <handler spec> <child spec>`: first run 78 of 79 passed; the one failure was the handler spec's expected channel list (3 to 4), then fixed; orphan + handler specs 28 of 28 passed.
- `npm run generate:ipc`, `npm run generate:architecture`: exit 0.
- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed (Windows PC, 4m 17s).
- `npm run verify:ipc`, `check:dead`, `verify:ipc-usage`, `verify:exports`, `check:contracts`, `verify:architecture`: exit 0.

## Not done / limits
- Runtime probe (independent checker, rebuilt copy). Concurrent `make` calls are not serialised (a test control used by one driver).

## Round: post-merge guard fix
- `npm run test:quiet` after merging main failed 2 of 57000: `spend-purpose.create-instance-guard.spec.ts` and `plan-queue-machine-session-guard.spec.ts`. Cause: the stand-in's `createInstance` in `plan-queue-livetest-child-orphan.ts` was a new call site the two guards did not list, and it carried no spend tag (would file under Chat).
- Fix: stand-in metadata now has `spendPurpose: 'plan-queue'` (as the real live-test child has); added its row to both guards; spec asserts the tag.
- Re-run: both guards + orphan + child specs passed; `src/main/plan-queue` + `src/main/core/system` 271 files / 4693 tests passed; `npm run checks` all 7 passed (Windows PC).

## Round: verifier finding 1 (proof of termination)
- Finding: on the test Mac the orphan was reaped, but `status` could not show `terminated` (ending a session deletes it: `instance-termination.ts`) and `reapOrphans` logged nothing on success.
- Fix: `LivetestChildOrphans` remembers owner->child ids it made this process and reports a gone one as `status: 'removed'`; `LivetestChildService.terminateAll` logs `Live-test child ended` (childId, ownerId, reason). Spec mock now deletes on terminate like the real manager; assertions use `removed` and the terminate call. Livetest doc and runbook row updated to expect `removed` plus the log line.
- `npm run test:quiet -- orphan spec + child spec`: 55 of 55 passed (Windows PC).
