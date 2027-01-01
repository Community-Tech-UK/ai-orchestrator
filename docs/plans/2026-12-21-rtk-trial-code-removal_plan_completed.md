# Take the output-compression trial out, and leave compression off

## Status

On main: yes (this landing commit). Closed on 1 January 2027.
All eight boxes in Steps 1 and 2 are done. Acceptance 1 to 3 are met, and `npm run checks` passes, on the merge of main at `dc2c5d009`.
Targeted tests on that merge pass, except one unrelated test that timed out once while this Mac was very busy and passed alone.
The full `npm run test:quiet` last passed on the merge of main at `0f7234707` (Windows PC: 61,836 tests, 15 skipped, none failed). It has not been run on the newer merge; the verifier runs it.
Next: the queue's independent verifier.
Decisions: also removed the loop adapter's remembered RTK config (only the trial's cost rows read it).
No live checks deferred.
Round evidence: [2026-12-21-rtk-trial-code-removal_plan_history_b42a8265cefa08861e3598aca011beb60efc893dd354c4d036b28bbad19938a6_completed.md](2026-12-21-rtk-trial-code-removal_plan_history_b42a8265cefa08861e3598aca011beb60efc893dd354c4d036b28bbad19938a6_completed.md).

## In plain English

The trial that gave half of the auto-approve Claude sessions shorter command output is over, and the answer was to leave it off: shortened commands failed more often, and their output was only slightly shorter. This takes the trial machinery out of Harness. The setting itself stays, so compression can still be turned on by hand.

## Goal

Remove the trial (the `trial` value, the half-and-half assignment, the records it stamped and the panel and report that read them). Keep `off`, `on` and `sessions-only` working exactly as they do now.

## Read first

- `AGENTS.md`, `docs/testing.md`, `docs/screen-and-wording-guide.md` (screen text changes).
- `docs/decisions/rejected/rtk-and-output.md`. Add one short entry there recording this result, so the trial is not proposed again without new evidence.
- `src/main/cli/rtk/rtk-rollout.ts` whole, and every caller of `stampRtkArm` and `rtkTrialKey`.

## What this plan decides

- The stored setting stays. A stored `trial` becomes `off`, through a migration in `src/main/core/config/settings-migrations.ts` (beside the skills-list trial migration, around line 566).
- Cost rows already written keep their `rtk*` fields. Nothing rewrites them; readers must tolerate them.
- **The `sessions-only` and `on` hook paths stay.** The answer was `off`, but both remain choices a person can make.
- **`trialKey` stays.** The Codex and Claude helper-agent trials use the same spawn option. Remove only the RTK fields (`rtkArm`, `rtkTrialEligible`, `rtkTrialKey`, `rtkTrialSurface`).

- **The session key leaves the RTK functions.** It only chose a trial group, so `shouldUseRtkYoloHook`, `resolveRtkSpawnConfig`, `getAutomationRtk`, `getRtkSpawnConfig` and the `getRtkSpawnConfig` dependency in `interrupt-respawn-handler.ts` lose their `key` parameter. The `trialKey` spawn option itself stays.

## Every file the search finds

From `rg -l "rtkArm|rtkTrial|rtk-trial|'trial'" src scripts`, run on 21 December 2026. Re-run it before starting and place any new match in one of these groups.

### Delete the whole file

- `scripts/rtk-trial-report.mjs`
- `scripts/__tests__/rtk-trial-report.spec.ts`
- `scripts/__tests__/rtk-trial-report.effort.integration.spec.ts`
- `scripts/__tests__/rtk-trial-report.unknown-cost.integration.spec.ts`
- `scripts/__tests__/rtk-trial-cost-regression.spec.ts`
- `src/main/ipc/rtk-trial-info.ts`
- `src/main/ipc/rtk-trial-info.spec.ts`
- `src/main/orchestration/rtk-trial-attribution.ts`
- `src/main/instance/__tests__/instance-lifecycle-rtk-key.spec.ts` (only checks the key that is going)
- `src/renderer/app/features/settings/rtk-savings-tab.trial.spec.ts`

### Edit the code: remove the RTK trial part

- `scripts/lib/claude-transcripts.mjs`: the header comment naming the report.
- `src/main/cli/rtk/rtk-rollout.ts`: `'trial'` in the scope type, `RtkArm`, `armForHash` and `rtkArmFor` (nothing else uses them), `stampRtkArm`, the four trial fields, the `'Harm check'` coverage mode.
- `src/main/cli/adapters/claude-cli-adapter.types.ts`: the trial fields.
- `src/main/core/system/cost-attribution.ts`: the trial fields on new rows.
- `src/main/core/system/model-call-recorder.ts`: the same.
- `src/main/instance/communication-completion-cost.ts`: stop reading the trial values from instance metadata.
- `src/main/orchestration/orchestration-call-recording.ts`: the trial fields in the attribution type.
- `src/main/orchestration/default-invokers.ts`: the `oneShotTrialMetadata` import and call; no key to `getAutomationRtk`.
- `src/main/ipc/handlers/rtk-handlers.ts`: the `trial` block in the status reply.
- `src/main/core/config/settings-control-policy.ts`: `'trial'` in the `rtkAutoApproveScope` entry only.
- `src/main/core/config/settings-migrations.ts`: add the `trial` to `off` migration. The skills-list migration already there is another trial and stays.
- `src/shared/types/token-lever-settings.types.ts`: `'trial'` on `rtkAutoApproveScope` only.
- `src/shared/types/settings-metadata-integrations.ts`: the `rtkAutoApproveScope` option and description only.
- `src/shared/types/settings-defaults.ts`: the comment on `rtkAutoApproveScope`.

### Edit the spec: keep the file, drop the trial cases and fields

- `scripts/__tests__/claude-transcripts-line-splitting.spec.ts`: drop the case that imports the report.
- `src/main/cli/rtk/rtk-rollout.spec.ts`: drop arm, stamping and `trial` coverage cases; keep `off`, `on`, `sessions-only`.
- `src/main/cli/rtk/rtk-rollout.default-scope.spec.ts`: `'trial'` in the fake scope type and the header comment; its `off` cases stay.
- `src/main/core/config/settings-control-policy.machine-session.spec.ts`: take `'trial'` out of the RTK scope loop.
- `src/main/core/system/cost-attribution.spec.ts`: drop the trial identity case.
- `src/main/instance/__tests__/instance-lifecycle-rtk-first-spawn-arm.spec.ts`: keep the check that a first spawn gets the RTK config; drop the arm cases. Rename the file to match.
- `src/main/instance/lifecycle/__tests__/interrupt-respawn-handler.rtk-arm.spec.ts`: keep the hand-over, hooked (`on`) and RTK-off cases; drop the control-group and re-stamp cases. Rename the file to match.
- `src/main/instance/lifecycle/runtime-reconciler.runtime-change.spec.ts`: drop the "RTK trial attribution" block.
- `src/main/instance/lifecycle/spawn-config-builder.rtk-scope.spec.ts`: drop the stored-`trial` case and the key helper.
- `src/main/instance/communication-completion-cost.billing-settlement.spec.ts`: take the trial values out of the fixtures and expected rows; the billing cases stay.
- `src/main/instance/instance-communication.partial-usage.spec.ts`: the same.
- `src/main/orchestration/default-invokers.spec.ts`: drop the `rtkArm` assertion.
- `src/main/orchestration/default-invokers.loop.spec.ts`: drop the trial-scope loop cases.
- `src/main/orchestration/default-invokers.trial-key.spec.ts`: keep (it covers the shared `trialKey`); trim its RTK fake.
- `src/main/orchestration/default-loop-invoker-helpers.spec.ts`: RTK config no longer takes the key.
- `src/main/ipc/handlers/__tests__/rtk-handlers.status.spec.ts`: drop the three trial cases ("Harm check" rows, trial counts, no trial block outside `trial`) and the trial fixture; keep the other status cases.
- `src/tests/renderer-integration/rtk-savings-compatibility.spec.ts`: drop the mock of `rtk-trial-info`.

### Leave alone: these belong to other trials

The Codex and Claude helper-agent trials, the ended Codex checker skills-list trial, or a test id that happens to be `trial`.

- `scripts/claude-cost-audit-report.mjs`
- `scripts/__tests__/claude-cost-audit-report.landing-evidence.spec.ts`
- `scripts/__tests__/claude-cost-audit-report.policy-loss.integration.spec.ts`
- `scripts/__tests__/claude-cost-audit-report.subagents.spec.ts`
- `scripts/__tests__/claude-cost-audit-report.usage-completeness.spec.ts`
- `scripts/__tests__/claude-respawn-ownership.spec.ts`
- `scripts/__tests__/codex-helper-torn-cost.integration.spec.ts`
- `scripts/__tests__/queue-coder-outcomes-report.spec.ts`
- `src/main/cli/adapters/claude-cli-adapter.policy-exposure.spec.ts`
- `src/main/cli/adapters/claude-env-pack.ts`
- `src/main/cli/adapters/claude-env-pack.spec.ts`
- `src/main/cli/adapters/claude-policy-exposure.spec.ts`
- `src/main/cli/adapters/claude-subagent-policy.ts`
- `src/main/cli/adapters/claude-subagent-policy.spec.ts`
- `src/main/cli/adapters/codex-app-server-adapter.reopen-policy.spec.ts`
- `src/main/cli/adapters/codex/codex-thread-policy.ts`
- `src/main/cli/adapters/codex/codex-thread-policy.spec.ts`
- `src/main/cli/adapters/codex/codex-thread-policy.trial-arm.spec.ts`
- `src/main/cli/adapters/remote-cli-adapter.codex-helper-policy.spec.ts`
- `src/main/cli/adapters/remote-cli-spawn-params.spec.ts`
- `src/main/core/config/__tests__/settings-migrations.checker-skill-catalog.spec.ts`
- `src/main/core/config/settings-control-policy.keys.spec.ts`
- `src/main/core/system/session-policy-log.ts`
- `src/main/instance/lifecycle/instance-spawn-policy.spec.ts`
- `src/main/plan-queue/plan-queue-run-breaker.spec.ts`
- `src/renderer/app/features/settings/setting-row.component.spec.ts`
- `src/shared/types/settings-metadata-runtime.ts`

### Also edit: the search does not find these

- `scripts/rtk-trial-report.d.mts`: delete.
- `package.json`: the `audit:rtk-trial` script.
- `src/main/instance/instance-lifecycle.ts`, `src/main/instance/lifecycle/agent-mode-change.ts`, `src/main/instance/lifecycle/interrupt-respawn-handler.ts`, `src/main/instance/lifecycle/runtime-reconciler.ts`: the `stampRtkArm` calls and the key argument.
- `src/main/instance/lifecycle/spawn-config-builder.ts`, `src/main/orchestration/default-loop-invoker-helpers.ts`: the key argument.
- `src/renderer/app/core/services/ipc/rtk-ipc.service.ts`: the `trial` field and the `'Harm check'` mode.
- `src/renderer/app/features/settings/rtk-savings-tab.component.ts`: the panel.
- `src/renderer/app/features/settings/rtk-savings-tab.component.spec.ts`: its `'Harm check'` fixture row.
- `src/renderer/app/shared/tooltip/tooltip-copy.ts`, `scripts/ui-hints/wording-ledger.json`: the `rtk.scope` wording.
- `docs/decisions/rejected/rtk-and-output.md`: the result entry.

## Step 1. Setting and spawn (M)

- [x] `trial` removed from `RtkAutoApproveScope`, `token-lever-settings.types.ts`, `settings-control-policy.ts`, `settings-metadata-integrations.ts` (option and description) and the comment in `settings-defaults.ts`; a stored `trial` migrates to `off`, with a spec.
- [x] Arm assignment and stamping removed: `rtkArmFor`, `armForHash`, `stampRtkArm` and its callers (`instance-lifecycle.ts`, `lifecycle/agent-mode-change.ts`, `lifecycle/interrupt-respawn-handler.ts`, `lifecycle/runtime-reconciler.ts`), the `Harm check` rows in `describeRtkCoverage`, and the RTK `key` parameter.
- [x] Trial fields removed from new cost rows: `cost-attribution.ts`, `model-call-recorder.ts`, `communication-completion-cost.ts`, `orchestration-call-recording.ts`, `default-invokers.ts`, `claude-cli-adapter.types.ts`; `orchestration/rtk-trial-attribution.ts` deleted.
- [x] Specs for removed behaviour deleted or rewritten, keeping every `off`, `on` and `sessions-only` case.

## Step 2. Panel, report and words (S)

- [x] `src/main/ipc/rtk-trial-info.ts` (and spec), its use in `ipc/handlers/rtk-handlers.ts`, the `trial` field in `renderer/app/core/services/ipc/rtk-ipc.service.ts`, the panel in `rtk-savings-tab.component.ts` and `rtk-savings-tab.trial.spec.ts` removed.
- [x] `scripts/rtk-trial-report.mjs`, its `.d.mts`, its four specs (`rtk-trial-report*.spec.ts`, `rtk-trial-cost-regression.spec.ts`) and `audit:rtk-trial` in `package.json` removed. `scripts/__tests__/claude-transcripts-line-splitting.spec.ts` loses its one case that imports the report.
- [x] "Harm check" wording removed from the `rtk.scope` entry in `tooltip-copy.ts`, with `scripts/ui-hints/wording-ledger.json` updated to match.
- [x] One entry added to `docs/decisions/rejected/rtk-and-output.md` with the date and the two failing numbers.

## Acceptance criteria

1. No setting, screen, script or new cost row mentions the trial. A profile that stored `trial` reads `off`.
2. With `off`, `on` or `sessions-only`, spawned sessions get exactly the hook and instructions they got before.
3. The other trials that use `trialKey` behave as before.
4. `npm run checks` and `npm run test:quiet` pass.

## Not in this plan

- Changing the value James's app holds, removing the RTK binary, the Savings tab's other figures, or the `defer` hook for sessions that ask for approval.
- Working out why shortened commands fail more often. It only matters if compression is proposed again.

## Verification

- `rg -n "rtkArm|rtkTrial|rtk-trial|'trial'" src scripts`: every remaining `'trial'` belongs to another trial.
- `npm run test:quiet -- src/main/cli/rtk src/main/instance/lifecycle src/main/core/config`, then `npm run checks` and `npm run test:quiet`.

## Rules for each step job

- Read AGENTS.md first. Tick only boxes you finished and keep the Status block rewritten in place.
- Do not rename the plan `_completed`; closing is the queue's.
- Do not commit the plan while it is not `_completed`.
