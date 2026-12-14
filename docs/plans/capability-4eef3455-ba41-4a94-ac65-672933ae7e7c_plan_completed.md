# Capability repair 4eef3455-ba41-4a94-ac65-672933ae7e7c

## Status

On main: yes (this landing commit)
Built in the worktree: `electronAPI.liveTestQuotaSnapshot` (`set` / `status` / `clear`), live-test copies only, pinning a Claude usage snapshot in `ProviderQuotaService`. Round 9 fixed verifier round 2: (1) the "cleared" marker is now published while the pin is still held, and the expired-login notification in `quota-handlers.ts` skips provider-level events while a pin is held (`isLiveTestPinned`), so setting and clearing the fixture no longer ends an expired-login episode and re-announces the same expiry; (2) the architecture inventory was regenerated from a staging copy matching the working files and `verify:architecture` passes. Earlier fixes (no alerts from pinned figures, duplicate-allowance refusal, pin checked at every refresh wait and retry, unknown spent-window reset) stand. Targeted tests and `npm run checks` pass. Next: independent review, then the runtime probe on the test Mac or Windows PC (steps in `..._plan_history.md`; rounds 4 to 9 in `..._history.md`), then the LT-1282 rerun by the coordinator. A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "claude-per-model-weekly-window-seam",
  "check": "LT-1282: one model's spent weekly allowance stops only that model.",
  "requiredAction": "Make a Claude quota snapshot show Weekly (all models) below 100% and one model's weekly window at 100% in a live-test copy",
  "platform": "macos",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Read the copy's Claude quota snapshot",
      "observedAt": 1797254312584,
      "result": "Weekly (all models) 16%, Weekly (Fable) 0%; no spent model window."
    },
    {
      "operation": "Fed seven_day 68% and seven_day_opus 100% (allowed_warning) rate_limit_events through a scripted stand-in claude session, then read quotaGetAll for 6 s",
      "observedAt": 1797254410123,
      "result": "Snapshot unchanged: the telemetry bridge only attaches when the session has an account-pool route, and the copy has no signed-in pool account."
    },
    {
      "operation": "Looked for a way to redirect the usage probe",
      "observedAt": 1797254410123,
      "result": "claude-usage-endpoint-probe.ts uses a fixed https://api.anthropic.com URL with no override."
    }
  ],
  "alternative": "Unit tests cover the 10 December figures; a real account with one spent model window would also do.",
  "expectedResult": "A job on another Claude model starts at once; a job on the spent model waits with Waiting for usage until that window resets.",
  "implementation": "Add a live-test-only way to ingest a Claude quota snapshot in a verified live-test copy (for example a live-test IPC beside planQueueLiveTestFixtureStart that calls the quota service's ingestFromAdapter), refused outside live-test-context, with a test that it refuses elsewhere and is cleared on stop.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Refined design (reproduced 14 Dec 2026, read from source)

Reproduction: the Plan Queue reads `getProviderQuotaService().getSnapshot(provider)` (`plan-queue-route-usage.ts:218-219`). Only `ingestFromAdapter` and the real probe write it; the adapter bridge needs an account-pool route and `claude-usage-endpoint-probe.ts` has a fixed URL, so a copy without a signed-in pool account cannot show "Weekly (all models) below 100%, one model at 100%". A plain write would also be overwritten by the next poll (the copy's legacy probe still runs), so the control must pin the snapshot.

Control: `electronAPI.liveTestQuotaSnapshot(payload)` on channel `live-test:quota-snapshot`, registered only when `isHarnessLiveTest()` (same gate as `live-test-test-mac-handlers.ts`).
- `{action:'set', usage:{five_hour?, seven_day?, seven_day_sonnet?, seven_day_opus?, limits?}}`: the real `oauth/usage` reply shape (`utilization` 0-100, `resets_at` ISO, `weekly_scoped` limits with a model display name). Strict; no `extra_usage`, no account id. `resets_at` must lie in the next 8 days. Provider is always `claude`, provider-level (legacy) snapshot only. The handler builds the snapshot with the probe's own `parseUsagePayload` and `claudeUsageAccess`, so it is shaped exactly like a real one, then calls the quota service's new `pinLiveTestSnapshot`.
- `{action:'status'}`: `{pinned, windows}` (ids, labels, percent, resetsAt; nothing else). `{action:'clear'}`: unpins and drops the injected figures, then forces a real refresh.
- Pin: while pinned, `refresh`, `ingestFromAdapter` and every other write to the provider-level claude snapshot are ignored, so a poll or session telemetry cannot overwrite it. Pool-account snapshots are untouched. Pin is in memory only: a stop or restart of the copy clears it; `_resetForTesting` clears it.
Files: `packages/contracts/src/channels/communication.channels.ts`, `schemas/quota.schemas.ts`, `src/main/core/system/provider-quota-service.ts`, `provider-quota/claude-usage-endpoint-probe.ts` (export `UsagePayload`), new `src/main/ipc/handlers/live-test-quota-snapshot-handlers.ts`, `ipc-main-handler.ts`, `handlers/index.ts`, `communication.preload.ts`, generated channels and inventory, runbook row.
Acceptance (unit): refused with no handler outside a live-test copy; refused payloads (other provider, extra fields, percent out of range, past or far-future reset, credits, too many limits); pinned snapshot survives refresh and adapter ingest; clear restores normal writes; snapshot with all-models 68% and one model 100% gives no provider veto but the spent model's route unusable with the window's reset time (route-usage test). Runtime probe: on a live-test copy set the figures, read `quotaGetAll`, see them survive a refresh, clear.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "LT-1282: one model's spent weekly allowance stops only that model.",
  "expectedResult": "A job on another Claude model starts at once; a job on the spent model waits with Waiting for usage until that window resets."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-4eef3455-ba41-4a94-ac65-672933ae7e7c_plan_history_956c64e678d1b23bf60e0d04b9354743f33a76dd3ea7d03a77bde4d422c100b1_completed.md`.
