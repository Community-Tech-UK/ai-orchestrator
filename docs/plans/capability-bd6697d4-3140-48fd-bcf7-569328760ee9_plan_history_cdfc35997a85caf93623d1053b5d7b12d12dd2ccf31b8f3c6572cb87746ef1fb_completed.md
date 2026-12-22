## Snapshot of capability-bd6697d4-3140-48fd-bcf7-569328760ee9_history.md

# History: capability repair bd6697d4

## Round 2 (resume after usage wait)

- Found round 1's work committed: stand-in server (`linear-live-test-stand-in.ts` + spec), singleton, exact-address allowance in `linear-connector-address.ts`, IPC handler, contracts channel and schema, preload method, generated channels.
- Added: `live-test-linear-stand-in-handlers.spec.ts` (registers nothing outside a live-test copy; each action passes through; refusal code; strict payloads; untrusted sender), runbook row, regenerated `docs/generated/architecture-inventory.json` (1262 channels; diff is the new channel plus line-number shifts).
- Fixed the stand-in spec: the client keeps the short ticket name in `identifier` (`id` is the uuid); also a header-typing error under `typecheck:spec`.
- `linear-not-agent-reachable.spec.ts` failed twice because it lists every importer of the Linear folder and every file naming the write tools. Added the stand-in's handler and the stand-in server on purpose, with comments (the server answers the write tools from invented tickets and calls nothing).
- Checks: `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) all pass after the spec fix; targeted `test:quiet` over the new specs, `src/main/plan-queue/linear`, `src/main/ipc`, `src/preload`: 153 files, 1865 tests pass. Full suite left to the verifier.
- Not done here: the runtime probe (by the independent checker on a test computer) and the originating check.

## Verification round 1 fix

- Finding: `clear` only forgot the saved Linear connection when the connector record still existed, so removing the record first left Plan Queue pointing at the deleted stand-in.
- Fix (`linear-live-test-stand-in.ts`): the saved connection is forgotten whenever it names `live-test-linear`; the record is deleted separately when present. New spec case: record removed first, then `clear` forgets the connection (`connectionSaved` false).
- Checks: `test:quiet -- src/main/plan-queue/linear` 19 files, 359 tests pass; `npm run checks -- typecheck, typecheck:spec, lint` pass.

## Round 3 (resume after park)

- Reproduced both verifier findings as failing specs first (3 of 15 failed): two overlapping starts both succeeded; a clear asked for during a start left the server running; an OAuth record at the stand-in address was accepted.
- Fix: `LiveTestLinearStandIn` start and clear take turns (the `serial` idiom of `plan-queue-livetest-fixture.ts`; a failed start cleans up without re-queuing). The address exception now needs id `live-test-linear`, kind `remote`, transport `http`, auth `bearer`; the id constant moved to `linear-connector-address.ts`.
- Checks: `test:quiet -- src/main/plan-queue/linear <handler spec>` 20 files, 374 tests pass; `npm run checks` all 7 pass; `generate:ipc`, `generate:aliases`, `generate:architecture` leave no diff.
- Worker smoke (dev-app, tree fb581515421d8549d117ad5f9dfb42029863dfbd, before the runbook edit), probe script over CDP:
  - PC (Linux space) copy: every `start` refused `SAFESTORAGE_UNAVAILABLE` (MCP secret storage needs OS encryption), nothing left behind. Not a fault of this control; no `--windows` copy was tried.
  - Test Mac copy: overlapping starts gave one success and one "already running"; start with clear right behind ended with nothing running or saved; identify and confirm returned `ready`; `planQueueLinearProjects` listed team ORC and its project; clear removed server, record and connection. Both copies stopped.
- Still for the checker: the durable capability probe. The originating check is not run.

## Round 4 (verification round 1 finding)

- Finding: no test sent an otherwise valid `save_issue`/`save_comment` with an extra field, so the stand-in's two extra-field guards were uncovered (`moveLinearTicket`/`postLinearComment` cannot send one).
- Fix (spec only, `linear-live-test-stand-in.spec.ts`): new case sends both writes with one extra field through `callLinearWriteTool` and the real client, asserts each refusal and no change, then shows the same writes without the field are accepted. The older case's title no longer claims extra fields.
- Mutation check: with `extra.length > 0 ||` removed from `saveIssue`, and separately from `saveComment`, the new case fails (1 of 16); source restored byte-for-byte.
- Checks: `test:quiet -- src/main/plan-queue/linear <handler spec>` 20 files, 375 tests pass; `npm run checks` all 7 pass (Windows PC).

## Round 5 (verification round 2 finding)

- Finding: `serve()` appended the whole request body before the token and method checks, with no limit.
- Reproduced first: two new specs (unfinished body without a token; over-limit body, declared and chunked) timed out, 2 of 19 failed. A third spec posts the largest comment Harness can post, every character escaped, so the limit cannot be set too low.
- Fix (`linear-live-test-stand-in.ts`): token and method are checked before anything is read; the manual read loop is gone and the SDK transport reads the body with `maxRequestBodySize` = `LIVE_TEST_LINEAR_MAX_REQUEST_BYTES` (512 KiB), answering 413.
- Checks: `test:quiet -- src/main/plan-queue/linear <handler spec>` 20 files, 378 tests pass; `npm run checks` all 7 pass (Windows PC).
- Worker smoke, test Mac copy (tree 800d5aebe75c9f1e6fc8e94da1d6fab5a9fb90d3): start, identify, confirm (`ready`), projects listed ORC, unsigned request with a huge declared length answered 401 at once, clear removed server, record and connection. Copy stopped and its data folder deleted.
