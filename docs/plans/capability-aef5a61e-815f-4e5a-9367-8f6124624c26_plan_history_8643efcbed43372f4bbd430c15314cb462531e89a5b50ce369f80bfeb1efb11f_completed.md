## Snapshot of capability-aef5a61e-815f-4e5a-9367-8f6124624c26_history.md

# History: capability repair aef5a61e (restart support for the stand-in Linear)

## Round 1, 30 December 2026

Cause. `LiveTestLinearStandIn` held tickets, port and accepted address in memory only. After Quit the connector record,
its token and the saved connection stayed, so `start` was refused and the address was judged not Linear's. Supported
actions were start, status, edit and clear; no other restart route was found in the runbook or repair plans.

Change (branch `queue/capability-aef5a61e-815f-4e5a-8acf0a`): new `linear/linear-live-test-stand-in-state.ts`;
`restore()` and `keepAcrossRestart` in `linear-live-test-stand-in.ts`; singleton, IPC handler and contracts wiring; an
awaited `Live-test Linear stand-in` start-up step before `IPC handlers`; runbook row; tests.
`linear-not-agent-reachable.spec.ts` lists `initialization-steps.ts` as an allowed importer on purpose. No MCP,
`aio-mcp` or RPC route was added.

Test note. The unit tests fake a quit inside one process, so the test's HTTP client keeps a dead pooled connection
(first run: two ECONNRESET failures). The helper now yields one event-loop turn after closing the server. A real quit
ends the client too.

Commands (from the worktree):
- `npm run checks`: exit 0, ran on the Windows PC (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main,
  build:renderer).
- `npm run test:quiet -- src/main/plan-queue/linear <stand-in handler spec> <initialization specs> src/preload`:
  exit 0, 36 files, 472 tests, Windows PC.

Runtime, test Mac (ct-test-mac), dev-app port 9717, data /tmp/aio-lt-aef5-restart, checked tree
68042d384a039cb31d119901f4ca1f23500681ce, driven over CDP from the page:
1. Without the option: start 3 tickets, identify, confirm (state ready), ORC-1 to In Progress, `dev-app.js reopen`,
   menu-click Harness (Dev) > Quit Harness (Dev). After reopening: running false, tickets [], connectorSaved true,
   connectionSaved true, check state `connector-changed` (not-linear), start refused "already saved".
2. Clear, then start with `keepAcrossRestart: true` (address http://127.0.0.1:61262/mcp), confirm, ORC-1 to In
   Progress, ORC-2 to Todo. Record: -rw------- suas, 1 link, no "token" or "bearer" in it. Quit and reopen. After:
   running true, restored true, restoreProblem null, same address, tickets and history identical, connection saved,
   check state ready, calls {}. app.log order: Live-test Linear stand-in initialised (restored, 3 tickets), then IPC
   handlers, then Plan queue coordinator.
3. Clear: running false, connector and connection gone, no record file. Copy stopped; `dev-app.js status` no longer
   lists port 9717.

Not done: no Harness-written comment in the runtime run (covered by unit tests through the real `postLinearComment`);
full test suite (verifier); originating check 8.

## Round 2, 30 December 2026

Verification round 1 failed on two findings. Both reproduced as tests first (9 new refusal cases, all restored the
record and failed): duplicate ticket numbers and a non-time history date loaded; a switched-off connector and a replaced
bearer token restored.

Fix. The record schema now requires real times and what the stand-in itself always writes (tickets numbered 1.. in
order, each stay ending where the next starts with only the last open and on the ticket's status, comments numbered in
order), so duplicates and edited histories are "damaged". `restore` refuses `autoConnect: false`, and the record keeps a
SHA-256 of the token so a replacement under the same address is refused (the connector store binds a token to address
and sign-in type only, so it cannot tell). The record format was never landed, so no migration.

Commands (from the worktree):
- stand-in spec before the fix: exit 1, 9 failed / 38 passed; after: 47 passed.
- `npm run test:quiet -- src/main/plan-queue/linear <stand-in handler spec> initialization-steps.spec.ts src/preload`:
  exit 0, 33 files, 470 tests, Windows PC; the other three `initialization*.spec.ts`: exit 0, 11 tests, Windows PC.
- `npm run checks`: exit 0, test Mac (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main,
  build:renderer).

Runtime, test Mac, dev-app port 9719, data /tmp/aio-lt-aef5-round2, checked tree
ab2405adb86e19fb6297169a7f657b1878c6356a, driven over CDP from the page, each reopen by `dev-app.js reopen` then the
menu's Quit Harness (Dev), with the app's real connector store:
1. Keep-across-restart start, confirm, ORC-1 to In Progress, ORC-2 to Todo. Reopen: restored true, same address,
   tickets and history identical, check state ready. Record -rw-------, holds tokenHash, no "bearer".
2. Connector switched off (`mcpOrchestratorUpsert`), reopen: running false, "The saved connector is switched off.".
   Switched on, reopen: restored again, 3 tickets.
3. Token replaced (`mcpConnectorAuth set-bearer`, placeholder), reopen: running false, "token is not the one". Clear:
   connector, connection and record gone. Copy stopped; its data folders (both rounds) deleted.

## Round 3, 30 December 2026

The post-merge `npm run check:ts-max-loc` failed: `src/main/cli/cli-update-service.ts` was 711 lines against a limit
of 700. The base branch commit 8de2ba9cd added the eleven lines that took it over; this job had not touched the file.
Those lines stay where they are. `trimOutput`, `lockKeyFor` and `formatDisplayCommand` (pure, private, no outside
callers) moved unchanged to the new `src/main/cli/cli-update-text.ts`; the service is now 674 lines.

Commands (from the worktree):
- five updater spec files before the move: exit 0, 148 tests, Windows PC.
- `npm run test:quiet -- <those five> src/main/app/initialization-steps.spec.ts src/main/plan-queue/linear
  <stand-in handler spec>`: exit 0, 26 files, 569 tests, Windows PC.
- `npm run checks`: exit 0, test Mac (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main,
  build:renderer).
- `node scripts/generate-architecture-inventory.js --check`: exit 0.

## Round 3 merge, 30 December 2026

Merging main conflicted in `src/main/cli/cli-update-service.ts`: aa0d53427 (a direct commit) had fixed the same
file-length failure by moving the command runner to `cli-update-exec.ts`. Took main's updater files as they are and
deleted this job's `cli-update-text.ts`, so the job no longer changes the updater.

Commands (from the worktree, merge in progress):
- `npm run test:quiet -- <updater, live-test updater, initialization, plan-queue/linear and stand-in handler specs>`:
  exit 0, 31 files, 588 tests, Windows PC.
- `npm run checks` in one call exceeded the 10-minute tool limit during build:main, so it ran in two named batches:
  typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints: exit 0, test Mac; build:main, build:renderer:
  exit 0, Windows PC.
- `node scripts/generate-architecture-inventory.js --check`: exit 0.

## Round 4, 30 December 2026

Verification findings: a status that ends before it starts was served; a 0644 record was served; Clear and Start could
not remove a folder at the record's path. All reproduced as tests first (13 of 87 failed), then fixed in
`linear-live-test-stand-in-state.ts`. Same cause on the writing side: with the clock put back the stand-in wrote a
backwards history itself, so writes now use the ticket's latest time when that is later than now.

A fresh reviewer ran three passes. Pass 1: altered titles, a first status other than Ready, staggered starts and empty
comments still loaded, and two tests did not isolate their rule; fixed (`newStandInTicket` shared by `start` and the
check; both tests fail with their rule removed). Pass 2: an empty history gave a raw TypeError instead of "damaged";
fixed. Pass 3: PASS (about 36,000 altered records, only the store's own two messages).

Commands (from the worktree, final files):
- `npm run test:quiet -- src/main/plan-queue/linear <stand-in handler spec>`: exit 0, 20 files, 463 tests, Windows PC.
- `npm run test:quiet -- src/main/app/initialization*.spec.ts`: exit 0, 4 files, 25 tests, Windows PC.
- `npm run checks`, in three named batches: typecheck, typecheck:spec: exit 0, Windows PC; lint, check:ts-max-loc,
  check:ui-hints: exit 0, test Mac; build:main, build:renderer: exit 0, Windows PC.
- `node scripts/generate-architecture-inventory.js --check`: exit 0.
- An earlier static batch was cut off by the 10-minute tool limit while both test machines were full; the runs above
  replace it.

Runtime, test Mac, dev-app port 9721, data /tmp/aio-lt-aef5-round4, checked tree
1a6ee03d4e11c503dbaf1f4389ece8dd66e838af, over CDP from the page, each reopen by `dev-app.js reopen` and the menu's Quit:
1. Three tickets, confirmed, ORC-1 In Progress, ORC-2 Todo. Reopen: restored, same address, same tickets and histories,
   connection check ready.
2. `chmod 644`, reopen: running false, "damaged or is not a plain private file", nothing served, file still 0644.
3. `chmod 600` and a valid comment added to the record by hand, reopen: restored, comment present.
4. First stays moved to start after ORC-1's ended, reopen: refused, nothing served.
5. Empty folder at the record's path, reopen: refused. Clear: success, nothing left. Folder again, then Start: success,
   a 0600 file in its place. Clear: nothing left.
Copy stopped and its data folder deleted.

## Round 5, 30 December 2026

Verification findings: restore said it succeeded after the saved connector gained an `Accept: text/plain` header, which
Harness then sent and could not read a reply; and a saved comment larger than any request was served. Restore now
refuses a connector with any request header (`start` sets none). `isStandInCommentBody` (1 to `LINEAR_COMMENT_MAX_CHARS`
characters, the length Harness reads) is used by both `save_comment` and the record check.

A first version worked out the shortest possible `save_comment` request against the 512 KB limit. It was replaced: it
named a Linear write tool in the record file, which `linear-not-agent-reachable.spec.ts` rightly refused (that spec is
unchanged this round), and it still restored comments of 50,001 characters that Harness cannot read.

Two fresh reviewers: the first passed the first version with that 50,001 case as a low note; the second reviewed the
final code: PASS, nothing to change.

Commands (from the worktree, final files):
- `npm run test:quiet -- src/main/plan-queue/linear <stand-in handler spec> src/main/app/initialization-steps.spec.ts`:
  exit 0, 21 files, 483 tests, Windows PC. (First version: exit 1, one failure, the guard above.)
- `npm run checks`, in two named batches: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints: exit 0;
  build:main, build:renderer: exit 0; both Windows PC. (First version: typecheck:spec exit 1, a type in the new test.)
- `node scripts/generate-architecture-inventory.js --check`: exit 0.

Runtime, test Mac, dev-app port 9723, data /tmp/aio-lt-aef5-round5, checked tree
56ba34e18326f679ce11beb3525bc217b7910ab0, over CDP from the page, each reopen by `dev-app.js reopen` and the menu's Quit:
1. Two tickets, connection confirmed, ORC-1 In Progress, a 50,000-character comment added to the record by hand. Reopen:
   restored, same address, comment present, connection check ready.
2. The comment made 524,289 characters, reopen: running false, "damaged or is not a plain private file", nothing served.
3. A good comment again, then `mcpOrchestratorUpsert` with `Accept: text/plain`, reopen: running false, "The saved
   connector has request headers the stand-in did not give it.", connection not usable.
4. Clear, then a new start with one ticket, reopen: restored. Clear: no record, connector or connection left.
Copy stopped and its data folder deleted.

## Round 6, 30 December 2026

Verification findings: a ticket with 251 comments, or with 501 history entries, was accepted and restored, but Harness's
readers refuse a page of more than 250 comments and a history of more than 500 entries. Reproduced as tests first (4 of
115 failed), then fixed: `STAND_IN_MAX_COMMENTS` and `STAND_IN_MAX_STAYS` are the reader's own constants
(`LINEAR_PAGE_MAX_ITEMS`, `LINEAR_STATE_HISTORY_MAX_ITEMS`, now exported) and are used both when writing and when loading.
Limits were chosen over paging: a page of 250 comments of 50,000 fully escaped characters read back in 0.65 seconds.

A fresh reviewer: PASS. It removed each limit in turn and the matching test failed, and restored 5 tickets with 249
such comments each, posted the 250th on ORC-1 and read them all (slowest step 1.8 s, limit 30 s). Its three optional
wording notes were taken afterwards (runbook row, one refusal message, this plan's Design); the checks below ran after that.

Commands (from the worktree, final files):
- `npm run test:quiet -- src/main/plan-queue/linear <stand-in handler spec> src/main/app/initialization-steps.spec.ts`:
  exit 0, 21 files, 489 tests, Windows PC.
- `npm run checks`: exit 0, all seven, test Mac.
- `node scripts/generate-architecture-inventory.js --check`: exit 0 (run before the wording edits).

Not done: no run in a real copy this round; full test suite (verifier); capability probe; originating check 8.

## Round 7, 31 December 2026

Verification finding: restore served the stand-in after its saved connector was given to AI sessions. Cause: the
singleton passed `restore` only the connector record, and the access list is saved beside it. `getConnector` now returns
the repository's `{ record, injectInto }`, and `restoreServer` refuses a non-empty list ("AI sessions have been given
access to the saved connector."); the record stays. Settings `start` gives and restore compares, all in that one place:
address, kind, transport, sign-in type, on/off, headers, access (then the token). Name and description are not compared.

Tests: a "Claude sessions were given the connector" case in the existing spec (refused with record kept; clear and a new
start still work), and `linear-live-test-stand-in-singleton.spec.ts`, which uses the real singleton, connector repository
and credential service: unchanged connector restores, access given refuses, access removed restores again. With the new
check removed in memory, one test in each spec fails (1 of 117; 1 of 2) and nothing else does.

Two fresh reviewers: the first passed the fix before the wiring spec existed; the second passed the final code. Nothing to
change from either.

Commands (from the worktree, final files unless noted):
- `npm run test:quiet -- src/main/plan-queue/linear <stand-in handler spec> src/main/app/initialization-steps.spec.ts`:
  exit 0, 22 files, 493 tests, Windows PC.
- `npm run checks` for typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints: exit 0, Windows PC.
- `npm run checks` for build:main, build:renderer: exit 0, test Mac. Run before the new spec file was added; no
  non-test source changed after it.
- `node scripts/generate-architecture-inventory.js --check`: exit 0.

Not done: no run in a real copy. `dev-app.js start --mac --remote-only` on port 9723 waited about an hour in total for
the test Mac (5-minute load 16 to 62 on 10 processors) and was then stopped; no copy was made. Full test suite (verifier),
capability probe and originating check 8 are also still to run.

## Round 8, 31 December 2026

Verification finding: the running stand-in's connector could be given to AI sessions through Settings; the access list was
only checked at restore. Cause: `OrchestratorMcpRepository.setInjectionTargets` and `upsert` accepted it, and
`OrchestratorInjectionReader` and `connector-rpc` then honoured it. Both writers now refuse a non-empty list for the
stand-in's id. Chosen over refusing requests in the stand-in itself: a session granted access keeps its grant after the
list is emptied again. The id moved to `src/shared/utils/linear-reach.ts`, so `src/main/mcp` imports nothing from the
Linear folder.

Tests: in `linear-live-test-stand-in-singleton.spec.ts`, every AI tool is refused through both writers while it runs, the
real injection reader grants nothing, the real connector RPC refuses, and the stand-in still runs and is still accepted by
Harness's address rule. The restore case now writes access straight to the database.

Fresh reviewer: PASS, no code findings; its one note (this plan's stale "Open" line) is taken.

Commands (from the worktree, final files):
- `npm run test:quiet -- src/main/plan-queue/linear <stand-in handler spec> src/main/app/initialization-steps.spec.ts
  src/main/mcp src/shared/utils`: exit 0, 171 files, 2373 tests, Windows PC.
- `npm run checks`: exit 0, all seven, Windows PC.
- `node scripts/generate-architecture-inventory.js --check`: exit 0.

Runtime, Windows PC desktop copy, port 9731, checked tree 1474aabbedff44f6110ca1a4b50733ed7c86a63b, over CDP from the page:
start with two tickets and keepAcrossRestart; `mcpOrchestratorSetInjectionTargets` for Claude and `mcpOrchestratorUpsert`
with Claude both refused ("AI sessions can't be given the stand-in Linear. Only Harness itself uses it."); access empty
before and after; still running with two tickets; an empty list still accepted; clear removed connector and tickets.
No AI session was started. An earlier start on the same port came up and was stopped before use (exit 1), probably by the
clean-up of the start before it, which had been cut short; the next start was clean.

Not done: Quit and reopen in a real copy (test Mac load 35 to 104 over about 9 minutes), full test suite (verifier),
capability probe, originating check 8.
