## Snapshot of capability-ee6ddcfc-ff96-4eb9-92ac-76823bb09b94_history.md

# History: capability repair ee6ddcfc (account_trial not in running app)

## Round 1 (27 Nov 2026, queue worker)

Reproduction: ToolSearch for `account_trial` in this worker session returned nothing, while `run_on_node`, `exec_on_node` and
the `plan_queue_*` tools are listed, so the session has the full orchestrator toolset (not the leaf one that hides
`account_trial`, `orchestrator-tools-rpc-server.ts:117-119`). Root checkout `dist/main` was built 24 Nov 2026 and has no
`account-trial` file under `providers/account-pool` and no `account_trial` string under `dist/main/mcp`; main's landing
commit for the tool is 274978688 (27 Nov). Conclusion: the source path is wired; the running app is an older build.

No code changed. Source is on main and unchanged in this worktree (empty diff vs HEAD).

Checks (test machine, Windows PC): `npm run test:quiet` on lease service, account-trial tools, wiring, MCP forwarder and
schema-budget specs: 5 files, 92 tests passed. `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc,
check:ui-hints, build:main, build:renderer): all exit 0.

Not done: the runtime probe (checker's job, per the cd33bb0f livetest on a rebuilt copy) and rebuilding or restarting
the running Harness, which needs James and must not happen with live sessions.

## Round 2 (28 Nov 2026, resumed after park)

The resumed worker session lists `account_trial` (ToolSearch resolved it). A read-only `account_trial {action: "status"}`
call from this ordinary worker session returned `{"leases":[],"otherActiveLeases":0}`, which is the originating expectedResult
(empty lease list). So the running app that served this session now has the tool; the round 1 gap was the stale build and
has cleared. Nothing reserved or started (no accounts touched). Worktree still has an empty diff vs HEAD; no code changed,
so no new checks were needed beyond round 1. The formal runtime probe on the PC or test Mac remains the checker's job.
