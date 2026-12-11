## Snapshot of capability-77a3288d-2fd1-49fe-b82d-1c98c3d46c5b_history.md

# Round 1 evidence (worker)

Reproduction (source level, no dev app started): `ChildCallerCreateSchema` was strict with no node field, `LivetestChildCallers.create` built the stand-in with no placement, and `createLiveTestQuestionAdapter` threw for any remote placement, so no caller could carry `executionLocation: remote`. The refusal itself is `hardenedChildRefusal` called from `LivetestChildService.startOne` with `caller.executionLocation`. A real queue job on a computer gets no orchestrator MCP config (`getMcpConfig` and the spawn preflight return none for remote), so the refusal is only reachable through a session record placed on a node.

Changes (worktree): `plan-queue-livetest-child-call.ts` (nodeId, forceNodeId, await readyPromise, verify placement, cleanup), `live-test-question-fixtures.ts` + `live-test-question-adapter.ts` (remote placement only for a folder claimed with remoteStandIn), `plan-queue-host.ts` (nodeId on the record's location), preload type, specs. Runbook row updated at the root (`livetest-capability-repair-runbook.md`, untracked).

Checks: `npm run checks` exit 0 (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer; ran on the Windows PC). Targeted: 4 files / 49 tests; wider adapters + plan-queue livetest + handlers: 377 files / 4555 tests passed.

Not done: no runtime probe on a real joined worker (checker's job). Untested risk for the probe: forced placement of an OpenCode stand-in on a real node (readyPromise resolves, node accounting for activeInstances) was only exercised against fakes.
