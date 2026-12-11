## Snapshot of capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_history.md

# History: capability repair c1c9b893 (queue-worker-hardened-child-control)

Plan: [capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_plan.md](capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_plan.md)

## Round 1 (worker, 26 Nov 2026)

### Reproduction (code path; no remote probe run by the worker)

- A queue worker is parented, so `inferRoleFromContext` gives it `worker`; `evaluateOrchestrationCapability` denies `spawn_child` with "worker cannot spawn child instances" (`role-capability-policy.ts:141`) before `hardenedChildRefusal` can run. Same for `message_child` / `terminate_child`. Reproduced as a unit test in `plan-queue-livetest-child.spec.ts` ("the worker role still cannot spawn_child in band").
- Existing routes checked: root-session `spawn_child hardened:true` (runbook row 25, from the earlier repair 9b9514ca; parents only) and `electronAPI.createInstance` in an owned dev app. Neither is reachable from a worker.
- Findings that shaped the design: a parented child is ended by the generic child-completion handler after each turn (memory: queue-workers-killed-by-child-completion), which would hide "idle only after completion", so the child is parentless. Giving the child `planQueueRunId` would make `adoptOrphans` nest it under the run parent, so it carries only `spendPurpose: 'plan-queue'`. The coordinator's own instance port forces queue routing, so the raw instance manager is used.

### Built

- `src/main/plan-queue/plan-queue-livetest-child.ts`: `LivetestChildService` (start/read/message/remove, owner mark `livetestChildOwnerId`, max 2 per owner, starts serialised per owner, removal with owner, orphan reap at next start) plus a singleton initialised in `plan-queue-bootstrap.ts`. Caller must be a queue worker/checker in a running `livetests` run or capability repair. Child is hardened, never yolo, routed as automation (never-auto-pick lists apply, repair's own exclusions apply), refusals from `hardenedChildRefusal`.
- `src/main/mcp/plan-queue-livetest-child-tools.ts`: four tool specs and strict schemas (no hardened/yolo argument); spread into `PLAN_QUEUE_TOOL_SPECS`; handlers and ops in `plan-queue-tools.ts` / `plan-queue-tool-operations.ts`; shown only to queue-spawned callers. A live-test child itself counts as queue-spawned, so it is offered no queue controls.
- `plan-queue-host.ts`: `hardened` and `executionLocation` on the instance record. Role policy not changed.
- Test guards updated deliberately: tool-schema byte ceiling 89,088 to 91,136 (+2,505 bytes measured, comment added); machine-session call-site guard gets the one new createInstance entry with the reason; forwarder tool-name list.

### Checks (all in the worktree; the queue runs them on the test Windows PC)

- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed (exit 0). Before moving the wiring out of `plan-queue-coordinator.ts` the line-count ratchet failed (918 > 913); fixed by wiring in the bootstrap instead.
- `npm run check:dead`: exit 0 (warnings are other files' baseline candidates).
- `npm run test:quiet -- src/main/plan-queue src/main/mcp`: 277 files, 4,274 tests passed. Earlier wider run (plan-queue, mcp, orchestration, instance, work-admission): 906 files, 12,960 tests passed.
- New: `plan-queue-livetest-child.spec.ts` (eligibility, refusals incl. non-Mac/remote/auto/untested/excluded, ownership, cap and concurrency, cleanup, stale owner, output filtering), tool tests in `plan-queue-tools.spec.ts`, tool-operations tests in `plan-queue-tool-operations.spec.ts`.
- `generate:architecture` and `generate:ipc`: no diff (no IPC channel added).

### Not done / open

- Runtime probe by the independent checker, and the live check in `capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_livetest.md` (needs a rebuilt app, signed-in Codex on a Mac, a live queue worker). Not run here.
- Known boundary: the child is a normal (parentless) session, so it can use the same MCP tools as the worker's own session minus queue controls; it has no orchestration role limit. It is jailed and never auto-approved.

## Post-merge test fix (round 1)

Full `npm run test:quiet` after merging main: 5 of 52199 failed. One was real: `spend-purpose.create-instance-guard.spec.ts` did not list the new `plan-queue/plan-queue-livetest-child.ts` call site (it tags `spendPurpose: 'plan-queue'`). Added it to `MACHINE_SITES`. The other four (claude-cost-audit-report, local-ai-fallback-store, rlm-schema startup lock, session-continuity-completeness) are timing failures under full-suite load, unrelated to this change; all five files pass together when re-run (43 tests, exit 0).

## Round 2 (worker, 1 Dec 2026, resumed after park)

- Parked reason: checker's probe succeeded on ct-test-mac, but `plan_queue_report_capability_probe` was refused with "This item does not own a capability repair." `plan_queue_status` for run 9e3bbe1e still lists `capabilityRepairs` with only the earlier 7eb07634 repair (resolved); item 970cef49 has no record. The record is read by `capabilities.forRepairItem(item.id)` in `plan-queue-capability-service.ts` and is created only by the coordinator, so a worker cannot fix it.
- Note: `assertCanPass` only demands a probe receipt when such a record exists, so with no record the checker's review alone decides.
- No code change. Re-ran `npm run test:quiet -- src/main/plan-queue/plan-queue-livetest-child.spec.ts src/main/mcp/plan-queue-tools.spec.ts` (47 passed) and `npm run typecheck` (exit 0).

## Round 3 (1 Dec 2026): merge of main
Conflict only in src/main/mcp/tool-schema-budgets.spec.ts: kept main's account_trial byte notes and this branch's livetest_child note; orchestratorFull ceiling raised 91,136 -> 94,208 (measured 93,550). Regenerated IPC channels and architecture inventory (no diff). npm run checks all 7 green; src/main/mcp + src/main/plan-queue 4333 tests passed; check:dead exit 0.
