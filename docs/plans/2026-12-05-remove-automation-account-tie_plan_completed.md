# Remove the automation account tie (spare time stage 1 leftovers)

## Status

Done 5 December 2026, verified, and checked by a fresh reviewer (verdict PASS). Every item under "Remove" is deleted;
the sweep keeps a local `wasTiedToAnAccount` check on the raw stored action. Old data loads: no loader is strict, and
new tests cover a stored automation with `accountProfileId` (`automation-store.spec.ts`), a crash-recovered session
with `accountTied` (`continuity-revival.spec.ts`) and a History revival of one (`session-revival-service.spec.ts`).
The `automation_runner` role stays: it predates the tie. Its only remaining use is its definition (a possible later
clean-up, not part of this plan). `docs/architecture.md` never described the tie. Checks: typecheck, typecheck:spec,
lint, max-loc and build:main passed; 110 related spec files (3,588 tests) passed; the reviewer re-ran the typechecks
and 402 spec files (5,631 tests). Final gate, with the Linear-tools work also in the tree: `npm run checks` (all 7) and
the full suite (4,161 files, 55,088 tests) passed. `generate:architecture` made no change. Follow-up to the spare-time Linear approval
work (2026-12-04): Stage 2 removed the only thing that made a tied automation, so the tie was dead code.

## Goal

Delete every piece of code that exists only for account-tied automations, without changing how any other automation,
session, revival, pause or provider-limit path behaves, and without breaking data saved by an older build.

## What stays

- The one-time sweep that deletes old tied automations (`SpareUsageService` `retireTiedAutomation` and the `automations`
  dependency in `spare-usage-service-singleton.ts`, `listTied`, `remove`, `runsOf`, `stopRun`). It must keep finding an
  old stored automation whose action JSON carries a non-empty `accountProfileId`, even though the field is gone from the
  type. Replace the `isAccountTied` import there with a small local check on the raw stored action (for example
  `typeof (action as { accountProfileId?: unknown }).accountProfileId === 'string' && value !== ''`), with a comment
  saying it reads a key only older builds wrote.
- `AutomationRunner.stopRun` stays, because the sweep uses it. Remove only its tie-specific callers.
- Everything about `accountProfileId` that is not the automation tie: provider accounts, quota, plan-queue account
  rules, spare-time claims (`spare-time.schemas.ts`), instance and session account routing, Copilot and Claude adapters.
  `rg -l accountProfileId` hits about a hundred files; nearly all are this and must not change.

## Remove

Read every file below whole before editing it, plus its callers and specs. Find them again with
`rg -n "accountTied|AccountTied|account-tied|isAccountTied|tiedJob|TIED_JOB|ACCOUNT_TIED" src packages` and
`rg -n "accountProfileId" src/main/automations src/shared/types/automation.types.ts src/main/ipc/handlers/automation-handlers.ts src/main/mobile-gateway src/main/mcp/orchestrator-tools-rpc-server.ts`.

1. `AutomationAction.accountProfileId` in `src/shared/types/automation.types.ts`.
2. `src/main/automations/automation-account-tied.ts` and every import of it: the runner's tied refusals and
   `tiedProviderRefusal`, `automation-runner-refusals.ts` tie text, `automation-computer-preference.ts`,
   `automation-restart-retry.ts` exclusion, `automation-tool-impl.ts` refusals, `automation-handlers.ts` (IPC) refusals,
   `mobile-gateway-automation-handlers.ts` phone-notice exclusion, `global-pause-runtime.ts` tied branches (lines near
   331 and 376 today) and `TIED_JOB_NOT_STARTED_REASON`.
3. `accountTied` on `Instance` and `InstanceCreateConfig` (`src/shared/types/instance.types.ts`,
   `packages/contracts/src/schemas/instance.schemas.ts` if present there), on saved session state
   (`session-continuity.types.ts`, `session-continuity-instance-state.ts`), on history entries (`history.types.ts`,
   `history-manager.ts`, `archive-recoverable-sessions.ts`), and where it is copied (`instance-create-builder.ts`,
   `instance-lifecycle.ts`, `instance-lifecycle.types.ts`, `instance-manager.ts`, `instance-orchestration.ts`,
   `account-route-preflight.ts`).
4. `src/main/session/account-tied-revival-refusal.ts` and its uses in `session-revival-service.ts`,
   `continuity-revival.ts` and `global-pause-runtime.ts`.
5. The provider-limit refusal in `instance-provider-limit-handler.ts` (and the line in `instance-manager.ts` that tells
   it a session is tied).
6. The `automation_runner` role for a tied session: the `accountTied` parameter of `inferRoleFromContext` in
   `role-capability-policy.ts` and its callers in `orchestration-handler.ts` / `orchestration-handler.types.ts`. Do not
   remove the `automation_runner` role itself if anything else uses it; check with `rg -n automation_runner src`.
7. The tools-server refusal and its handed-in `isAccountTiedInstance` check (`orchestrator-tools-rpc-server.ts`,
   `orchestrator-tools-step.ts`).
8. The account-change branch of `linear-session-provider-guard.ts` and `ACCOUNT_TIED_SESSION_FIXED`. Keep the rest of
   that guard (the Linear provider rule) unchanged.
9. Tie-only specs: `automation-account-tied.integration.spec.ts`, `automation-tool-impl.account-tied.spec.ts`,
   `automation-handlers.account-tied.spec.ts`, `orchestrator-tools-rpc-server.account-tied.spec.ts`,
   `orchestration-handler.account-tied.spec.ts`, `global-pause-runtime.tied-run.spec.ts`,
   `instance-manager.provider-limit-account-tied.spec.ts`, and the tie cases inside mixed specs
   (`session-continuity-instance-state.spec.ts`, `session-revival-service.spec.ts`, `continuity-revival.spec.ts`,
   `history-manager.spec.ts`, `archive-recoverable-sessions.spec.ts`, `instance-manager.change-model.spec.ts`,
   `runtime-reconciler.provider-account-swap.spec.ts`, `linear-session-provider-guard.spec.ts`,
   `instance-provider-limit-handler.spec.ts`). Delete only the cases that test the tie; keep every other case.

Remove means delete outright: no deprecated paths, optional parameters left behind, or adapters (repo rule: no
shims inside one repository).

## Saved data from older builds

These must still load after the change, with the old key ignored:

- an automation whose stored action has `accountProfileId` (the sweep then deletes it);
- saved session state with `accountTied: true`;
- a history entry with `accountTied: true`.

Check each loader's schema. If one is `.strict()` or otherwise rejects unknown keys, strip the old key when reading
rather than failing; if it already ignores unknown keys, add only the test. A revived or restored session that was once
tied now revives like any other session (the tie's reason, stage 1 spare jobs, no longer exists).

## Tests

- New: one test per item above under "Saved data from older builds", each in the spec beside its loader.
- The sweep's existing tests in `spare-usage-service.spec.ts` keep passing, using a stored action that carries
  `accountProfileId`.
- Every automation, orchestration, revival, global-pause, history and provider-limit spec passes with the tie cases
  deleted.

## Done when

- `rg -n "accountTied|AccountTied|isAccountTied|TIED_JOB|ACCOUNT_TIED" src packages` finds only the sweep's local
  check and its comment (or nothing, if the local check is named differently), and `docs/generated` after
  `npm run generate:architecture`.
- `npm run generate:ipc`, `npm run generate:architecture` re-run if their inputs changed.
- `npm run checks` and `npm run test:quiet` pass.
- `docs/architecture.md` no longer describes the tie (search it for "tied").
