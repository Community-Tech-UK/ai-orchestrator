## Snapshot of 2026-12-18-close-stored-loop-command_history.md

# Close a stored loop from the command line: round 1 evidence

Worker round, 18 December 2026, in the queue worktree.

## Built
- `src/main/mcp/loop-cli-contracts.ts`: `close` method, payload (one `loopRunId`, strict), result schema, `close` on `LoopCliOperations`.
- `src/main/mcp/orchestrator-tools-rpc-loop.ts`: dispatch for `close`; deliberately not a "mutation" method for the spawn-depth guard.
- `src/main/mcp/loop-cli.ts`: `close` command, shared one-id argument parser for `resume`/`close`, output (start date, goal, "can no longer be resumed"), help.
- `src/main/orchestration/default-loop-cli-operations.ts`: `close` operation. Checks (all synchronous, so no restore can start between check and write): `coordinator.getLoop` (refuse), `restoreInFlight` (refuse), `getRunSummary` (unknown id), `isParkedLoopRuntimeState` (already ended / not parked), then `store.closeStoredRun`. Never calls `cancelLoopOrCloseStoredRun`, so never cancels a live loop.
- `aio-mcp-dispatcher.ts` help line; `docs/AIO_MCP_CLI.md`; `docs/llm/AIO_MCP_CLI_REFERENCE.md`.
- No change needed in `orchestrator-tools-step.ts`: it already wires `createDefaultLoopCliOperations()`, which now includes `close`.

## Plan Queue rule
`resume` has no Plan Queue rule; its only gate is the spawn-depth limit (`enforceLoopMutationEligibility`, `orchestrator-tools-rpc-server.ts`). `close` follows it: no Plan Queue rule, and not behind the spawn-depth limit because it starts no work. Documented in both CLI docs.

## Checks (worktree)
- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed (final re-run of typecheck, typecheck:spec, lint after the last edit also passed).
- `npm run test:quiet` on `src/main/mcp` + the two `default-loop-cli-operations` specs: 102 files, 1288 tests passed. `src/main/orchestration/loop*`: 193 files, 2203 tests passed. Final edit re-run: 4 files, 43 tests passed.
- Generators (`generate:ipc`, `generate:aliases`, `generate:architecture`): no diff.
- New `default-loop-cli-operations.close.spec.ts` uses a real in-memory `LoopStore`: closes paused and provider-limit runs; checkpoint cancelled; `resumeLoopRun` then refuses and `list --all` shows ended; refuses live (status running, status paused in memory), mid-restore, already ended (cancelled, completed, provider-limit with end time), stored "running", unknown id; each left unchanged.
- Full `npm run test:quiet` not run (verifier's job).

## Deferred
Five real closes and ticking the two older livetest documents: `2026-12-18-close-stored-loop-command_plan_livetest.md`.

## Round 2 (verifier round 1 finding)
Finding: live-test list commands used the default limit (50) and plain text, so four of the five target runs were not listed and end times were not shown. Fix: the live-test file (check 1) now uses `loop list --all --limit 200 --json` before and after, and checks `status` `cancelled` and non-null `endedAt` for each target; the plan acceptance line updated to match. `--limit` max is 200 (`LOOP_CLI_MAX_LIST_LIMIT`); `--json` includes `endedAt`. Documentation only; no code change, so no code checks re-run.
