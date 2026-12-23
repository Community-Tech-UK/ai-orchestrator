## Snapshot of capability-9db4919c-cb51-4fb7-ad09-3497c3b76b89_history.md

# History: capability repair 9db4919c (scripted fixture round limit)

## Round 1 (23 December 2026, queue worker on ct-test-mac)

The branch held no earlier work when this round started (HEAD ab861464c, clean tree).

### Call path

Page `planQueueLiveTestFixtureStart` -> preload -> `PLAN_QUEUE_LIVETEST_FIXTURE_START` handler in
`src/main/ipc/handlers/plan-queue-handlers.ts` -> strict `PlanQueueLiveTestFixtureStartSchema` ->
`PlanQueueLiveTestFixtures.start` -> `coordinator.startRun` -> `prepareRunConfig` (`{...defaults, ...input.config}`)
-> round limit read at `plan-queue-item-flow.ts` and `plan-queue-verification.ts`.
Only the schema blocked the action. No permission decision is involved beyond the live-test copy guard.
Alternative checked: `plan_queue_start` takes `max_rounds` but has no scripted checker and no owned fixture.

### Reproduction (unchanged code)

`maxRounds: 4` -> `IPC validation failed ... Unrecognized key: "maxRounds"`; fixture list `[]`.

### Probe after the change (same tree plus this diff)

- `0`, `11`, `2.5`, `'4'`, `max_rounds: 4`: each refused by validation; list still empty.
- Scripted FAIL fixture with `maxRounds: 4`: start, list and `planQueueGet` run config all 4.
- Fixture without it: all 3.
- Both removed (`cancelledRun: true`), list empty. Removal came within a second of the start and `app.log` shows no
  worker session created, so no round ran. The round-4 stop itself was not watched at runtime; the limit is
  enforced by existing code with existing coordinator tests.

### Starting a copy here

`dev-app.js` reports no test machines on ct-test-mac, so the copy was started from the job folder: `npm run build:main`,
`ng serve --port 4591`, `live-test-copy.js prepare`, then the Electron binary with the three `AIO_LIVETEST*` variables,
`AIO_DEV_USER_DATA_PATH`, `PORT` and `--remote-debugging-port=9471`. Inside the command sandbox it exits with
"Failed to initialize sandbox" unless `--no-sandbox` is added. Scripts and logs: `_scratch/lt/` in the job folder.
Copy, owner folder, data folder, `dist/`, `.angular/` and the `.aio/` notes the copy wrote were deleted afterwards;
ports 9471 and 4591 no longer answer.

`npm run build:main` rewrites `src/main/cli/adapters/codex/generated/app-server-protocol.gen.ts` for the local
Codex 0.180.0; it was restored after each build.

### Checks

- Fixture specs before the change: 38 passed.
- First run after it: 41 of 42, the route spec's cut test timed out at 20 s with load average about 340.
  Rerun: 42 passed. Final run with the ticket-ask handler spec: 49 passed.
- `typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc`, `build:main`: exit 0. `oxlint` on the touched files:
  exit 0, one warning for an unused import that predates this change (route spec line 2).
- Not run here: full test suite and `build:renderer` (verifier; no renderer source changed).
