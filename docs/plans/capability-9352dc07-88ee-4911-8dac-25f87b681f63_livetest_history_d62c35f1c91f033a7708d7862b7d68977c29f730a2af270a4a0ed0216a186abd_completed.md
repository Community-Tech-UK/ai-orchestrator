## Snapshot of capability-9352dc07-88ee-4911-8dac-25f87b681f63_history.md

# History: capability repair 9352dc07 (per-run thinking level)

Plan: [capability-9352dc07-88ee-4911-8dac-25f87b681f63_plan.md](capability-9352dc07-88ee-4911-8dac-25f87b681f63_plan.md)

## Round 1 (worker)

Reproduction. The gap evidence said main had no `reasoningEffort` in plan-queue.schemas.ts or plan-queue-tools.ts. That is false now:
- `git merge-base --is-ancestor 339d21c9c HEAD` is true. 339d21c9c ("Landed by Plan Queue", 21 Nov) added the contract field, the MCP `effort` argument, spawn wiring and `plan-queue-effort.spec.ts`.
- Tool schemas loaded in this running session (via tool search) show `effort` (enum none..workflow, or null) on `plan_queue_start` workers/verifiers/step_up and on `plan_queue_control` set-routing workers/verifiers/step_up. So the installed build has it. I did not call start (a worker may not start another queue).

Call path read end to end:
- MCP args `effort` -> `routeChoiceFromArgs` (plan-queue-routing.ts:128) -> `reasoningEffort` (schema plan-queue.schemas.ts:262; `null` = provider default, unset = app default).
- Start: `resolveRunRouting` uses James's saved list when one exists (saved wins; reported in `routingSetAside`). set-routing (`changeRunRouting`) replaces the saved list for that run only, so a per-run level can be set after start even when saved workers exist. This is how the A/B arms can differ.
- Spawn: `routeQueueSpawn` (routing.ts:459) sets `routed.reasoningEffort = worker?.reasoningEffort`; step-up takes the run's step-up choice via `queueWorkerChoices`; checker spawn/triage pass `choice.reasoningEffort`; `resolveSpawnReasoningEffort` maps unset -> app default, null -> none.
- Validation: `assertRouteChoice` refuses a level the provider lacks (`PLAN_QUEUE_PROVIDER_EFFORTS`; claude: low..max, workflow).
- Read back: `runSummary` (plan-queue-tool-operations.ts:60) returns `describeRouting`, which prints "(thinking: low)".

Change: tests only.
- plan-queue-run-routing-change.spec.ts: levels saved per run and described to the parent; null stays distinct from unset; unsupported worker/step-up level refused without saving.
- plan-queue-tool-operations.spec.ts: `effort` maps to `reasoningEffort` for start and set-routing; run summary reads back "claude / sonnet (thinking: low)" and "claude / claude-opus-5-5 (thinking: high)".

Checks (worktree):
- `npm run test:quiet -- plan-queue-effort.spec.ts src/renderer/app/features/plan-queue`: 26 files, 450 tests passed.
- `npm run test:quiet -- plan-queue-run-routing-change.spec.ts plan-queue-tool-operations.spec.ts`: 2 files, 46 tests passed.
- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed.
- No generators affected (no IPC/alias changes).

Not done: a live two-run A/B (needs signed-in Claude accounts; the isolated dev app only has the excluded login). Recorded in the livetest. Full suite left to the verifier.
