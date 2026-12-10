## Snapshot of capability-bb30c7f6-3e06-43d3-a42b-f06351b0744d_history.md

# History: capability repair bb30c7f6 (livetest child tools as an owned caller)

## Round 1 (worker)

Reproduction by reading the call path: `createPlanQueueToolDefinitions` offers the four tools only when `coordinator.isQueueInstance(caller)`; `LivetestChildService.requireCaller` checks `planQueueRole` (worker/verifier) and, for start/message, a running `livetests` run or capability repair. The fixture (`plan-queue-livetest-fixture.ts`) made only `plans` runs, and no test route could choose a caller. I did not drive a live copy in this round (that is the checker's probe).

Built (worktree queue/capability-bb30c7f6-...):
- `plan-queue-livetest-child-call.ts`: `LivetestChildCallers` (create / call / remove), owner mark `livetestChildCallerFixtureId` on the stand-in's own metadata, cap 4, folder under `<profile>/child-callers`, containment check before delete.
- `live-test-child-call-handlers.ts`: registered from `instance-handlers.ts` only when `isHarnessLiveTest()`.
- channels `LIVE_TEST_CHILD_CALLER_CREATE`, `LIVE_TEST_CHILD_CALL`, `LIVE_TEST_CHILD_CALLER_REMOVE`; preload `planQueueLiveTestChildCallerCreate/Call/Remove`.
- fixture `kind: 'plans' | 'livetests'` (`queue-fixture_livetest.md`).
- spend-purpose guard row for the new createInstance site.

Checks: `npm run checks` exit 0 (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) on the Windows PC. Targeted vitest: child-call spec 17, handler spec 5, fixture spec 18, child spec, plan-queue-tools spec, spend-purpose guard, preload contract, src/main/ipc (116 files, 1383 tests) all pass.

Risks for the probe: a stand-in restored after an app restart is an ordinary opencode session (question-fixture folders are memory only), so confirm the restart half does not try to start a real opencode; a livetests fixture run must still be `running` (no signed-in provider may park it), else `start` is refused with the run-state reason.
Not covered: a caller placed on a worker node.

## Merge of main (round after worker session ended)

Conflicts in the fixture module, its spec and the preload were resolved by keeping both sides: main's `failing-test` workload and `routeCutOnce` option, and this plan's `kind: 'livetests'`. The start schema now carries workload, kind and routeCutOnce; the record and summary carry kind and routeCut. Main's new route spec now passes `kind: 'plans'` (the parsed shape). Regenerated IPC channels and the architecture inventory. Checks after the merge: targeted tests (14 files, 79 tests) pass; `npm run checks` all seven green on the Windows PC.

## Resume after the second main merge (10 Dec 2026)

HEAD `97d81439d` ("Plan queue: merge main") already had the generated-file conflicts resolved: no conflict markers, clean tree. Reran `npm run generate:ipc` and `npm run generate:architecture`: no diff, so generated files are current and carry the three LIVE_TEST_CHILD_* channels. Merge base with main is main's tip. `npm run checks` all seven green on the Windows PC; targeted specs (child-call, handlers, fixture, fixture-route) 4 files, 49 tests pass. Runtime probe still belongs to the independent checker.
