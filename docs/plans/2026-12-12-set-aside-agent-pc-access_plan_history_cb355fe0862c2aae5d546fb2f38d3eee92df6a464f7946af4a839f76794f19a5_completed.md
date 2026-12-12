## Snapshot of 2026-12-12-set-aside-agent-pc-access_history.md

# History: Set aside agent on the worker computers

## Round 1 (12 December 2026)

- Resumed a parked item; the worktree held no earlier work. Base already contained commits ab65e526b and 6ada2b34d (no conflict with this change).
- `run_on_node` child creation (`orchestrator-tools-step.ts`): `createInstance` gets `metadata` with `spawnParentInstanceId` but no `parentId`, so `inheritLinearRunMark` (`instance-create-builder.ts`) gives the child no Linear mark and `assertLinearRunPlacement` (`adapter-factory.ts`, keyed on the instance registry) never fires for it. A test asserts no `parentId` and no mark. A ticket-free agent's local children with a parent link still inherit the mark (deliberately unchanged: they keep no Linear tools but also may not go remote).
- Routes that hand job details to the agent, all covered: `plan_queue_set_aside` (review, per page), `plan_queue_set_aside_clear` (failure text names the job), `plan_queue_status` (single run or overview of 10 runs, which is also what `aio-mcp plan-queue jobs --all` reads).
- Checks: targeted specs (linear-run-session, plan-queue-set-aside, orchestrator-tools-step.spend-purpose, plan-queue-tool-operations) 109+ tests pass; wider run of src/main/app, instance/lifecycle, history, session, shared/utils: 301 files, 5349 tests pass. `npm run checks`: typecheck, typecheck:spec, lint, build:main, build:renderer, check:ui-hints pass; check:ts-max-loc failed once (orchestrator-tools-step.ts 701 lines), fixed by shortening a comment, then passed.
- One existing test expectation changed legitimately: the new-agent metadata now also holds the ticket-free record.

## Post-merge fix (12 Dec 2026)
`linear-not-agent-reachable.spec.ts` bans the name `stopTicket` from `plan-queue-tool-operations.ts` (it guards the spare-time stop). My `stopTicketFree` matched the pattern. Renamed to `clearTicketFreeMark` everywhere (set-aside, tool operations, their specs, the plan). Targeted specs 96/96 pass; typecheck and lint of the two files clean; full `npm run test:quiet`: 4298 files, 57664 tests, exit 0.
