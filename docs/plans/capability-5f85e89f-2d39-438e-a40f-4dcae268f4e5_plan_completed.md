# Capability repair 5f85e89f-2d39-438e-a40f-4dcae268f4e5

## Status

On main: yes (this landing commit). Closed on 25 December 2026.
Implemented in the worktree; verifier round 1 of 3 findings fixed (25 Dec 2026); gates pass; waiting for independent review and the runtime probe. Done: `electronAPI.liveTestPooledAccount` (`create`, `set-usage`, `status`, `remove`), only in a live-test copy; per-account quota pins; runbook row; unit tests. Latest fixes: the control acts only on accounts listed in its own record in the copy's profile (`live-test-stand-in-record.ts`), so an account with the stand-in mark saved by a settings write is refused; `status` reports an unsafe stand-in as `standInProblem` instead of failing, so a saved removal is never answered as failed. Decisions: the ID start `livetest-stand-in--` marks a stand-in and alone decides that the real CLI never runs for it; the record decides only what the control may change. Removed by any route, its figures are forgotten and `accountRemoved` is pushed (keep that field in the strict `ProviderQuotaSnapshotEventSchema`). 3-account cap, 5-minute re-stamp. Pool controls: `acknowledgeProviderAccountOwnership`, `updateProviderAccount`, `setProviderAccountPriorityOrder`. Next: independent checker runs the runtime probe on the test Mac (install stand-in, make two accounts, enable and order them, first message through the composer, read `spareTimeAccounts` for 30 minutes). Evidence: `capability-5f85e89f-2d39-438e-a40f-4dcae268f4e5_plan_history_6d3e5a831c28511dcab95f8f43b571ad767953a8699e3a89178753a27470c3b2_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "spare-time-pooled-test-profile",
  "check": "11. The first message of a new session holds the account it was routed to",
  "requiredAction": "With a ready ticket and an allowed pooled account inside 36 hours, open a session with one prompt and no account choice. Verify the assigned account label and compare all account holds for 30 minutes.",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Read Linear list and refresh, pool and original sign-ins in the owned copy after native quit and reopen",
      "observedAt": 1797657195777,
      "result": "Zero Linear connectors, not-set-up, no ready teams or tickets. Original profiles only. The message and startup holds both expired on time with a test Claude reading."
    },
    {
      "operation": "Read installed claims and usage history by account and verify Linear status history for the two disposable tickets",
      "observedAt": 1797657255000,
      "result": "One cancelled pooled attempt, zero landed jobs. No matching end-of-job reading before reset. Neither original account inside 36 hours. Two in-window pool accounts had stale full readings."
    }
  ],
  "alternative": "The copy routed to its only Claude account, the original. No eligible pooled profile in the copy. Both installed in-window pool readings were stale and last showed 100% used.",
  "expectedResult": "Only the selected pooled account waits for 30 minutes after the initial prompt.",
  "implementation": "Use a test profile provisioned with an approved Linear connector, private scratch project and eligible sign-ins. Recheck the original live behaviour. A normal queue fixture cannot stand in for a Linear claim. Do not copy credentials or change production policies."
}
</capability_evidence>

## Refined design (reproduced 19 Dec 2026, read from source)

Reproduction (call path, no new app started): a spare-time decision for a pooled account needs (a) a non-legacy Claude profile that is enabled and `allow-routed`, (b) a per-account usage reading in `ProviderQuotaService.accountSnapshots` (`spare-usage-service.ts` `reading()` -> `quota.getSnapshot(provider, id)`), and (c) for the pool to route a new session to it, a binding of `authenticated` (`provider-account-selector.ts` `accountVetoFor`; `provider-account-binding-service.ts` `checkClaude` runs the real `claude auth status --json` with the profile's derived home, which sits inside the copy's own profile and holds no sign-in). The existing `liveTestQuotaSnapshot` pins the provider-level (original sign-in) snapshot only and states it never touches a pool account. So a copy can put the original sign-in in its window but cannot own an in-window pooled account: the binding check fails (`unauthenticated`), the usage probe reads no credentials, and `replaceAccountProbes` would overwrite any figure. Check 11 needs both an in-window pooled account and an unaffected original to compare, which is what the 19 Dec run could not show.

Control: `electronAPI.liveTestPooledAccount(payload)` on channel `live-test:pooled-account`, registered only when `isHarnessLiveTest()`. It manages at most 3 stand-in pooled Claude accounts that it created itself:
- `{action:'create', label}`: refused unless the Claude stand-in is installed in the copy (`resolveLiveTestClaudeStandIn()`), so no real CLI can ever run for it. Creates a non-legacy Claude profile through `ProviderAccountStore.createProfile` (`allow-routed`) with the reserved ID start `livetest-stand-in--`, which no label can produce. That ID marks it as a stand-in (the never-the-real-CLI rule below). What this control made is listed in `live-test-stand-in-accounts.json` in the copy's profile (`live-test-stand-in-record.ts`), written only by the control; an account is owned only when its ID is in that record and in the pool, so an account with the mark saved by another route (a whole-list settings write can save any ID) is refused. A missing record owns nothing; a damaged, linked or others-writable one throws. A lost record only takes accounts out of the control's reach: what may run is the ID rule alone. The pool's own rules still apply: a second enabled account needs the existing `electronAPI.acknowledgeProviderAccountOwnership('claude')` (then `updateProviderAccount({provider, profileId, enabled: true})`), and routing order is the existing `setProviderAccountPriorityOrder('claude', profileIds)`; this control adds neither.
- `{action:'set-usage', profileId, usage}`: only for an owned id. `usage` is the existing `LiveTestClaudeUsageSchema` (real `oauth/usage` shape, resets in the next 8 days). Builds the snapshot with `liveTestClaudeSnapshot`, pins it for that account in the quota service (`pinLiveTestSnapshot(provider, snapshot, accountProfileId)`), and re-stamps it every 5 minutes so the held reading stays "fresh" (15-minute rule) for a 30-minute watch.
- `{action:'status'}`: `{standIn, standInProblem?, accounts}`, owned accounts `{profileId, label, enabled, pinned, windows}`; it never fails over the stand-in (it reports why one was not accepted), so a change already saved is never answered as failed; also drops the figures of accounts removed with the pool's own control. `{action:'remove', profileId}`: owned only; removes the profile (existing store refusal if a session is using it), unpins and drops its quota record.
- The real CLI is never run for an owned id (`live-test-stand-in-accounts.ts`, a pure rule on the ID):
  - Session start: it starts only as the stand-in on this computer. The path is looked up once and passed to the adapter; it is refused when the stand-in is gone or the session is for another computer.
  - Binding: `checkClaude` runs the stand-in's `auth status --json`, or reads "not signed in" without running anything; every other profile, including the original, is unchanged.
  - Sign in: `buildClaudeProfileLoginCommand` refuses it (copied command and opened terminal), and `ClaudeTokenService.mintFor` mints no one-year token for it.
- Quota service: pins become keyed by `providerQuotaKey` (provider or `provider:profileId`); `refresh`, `storeSnapshot` and probe re-registration honour an account pin exactly as they honour the provider pin; `quota-handlers.ts` expired-login skip becomes account-aware. In memory only: restart ends pins, the accounts survive so `set-usage` or `remove` still work.
- Refused with `LIVE_TEST_POOLED_ACCOUNT_REFUSED` and a reason: id not owned (a real or original account, or one with the mark that it did not make), provider other than Claude, no stand-in, a fourth account, a reset outside 8 days, extra fields. No handler outside a live-test copy.

Files: `packages/contracts/src/channels/communication.channels.ts`, `schemas/quota.schemas.ts`, `src/main/core/system/provider-quota-service.ts`, `src/main/ipc/handlers/quota-handlers.ts`, new `src/main/providers/account-pool/live-test-pooled-accounts.ts`, `provider-account-binding-service.ts`, new `live-test-stand-in-accounts.ts`, new `live-test-stand-in-record.ts`, `provider-account-store.ts`, `provider-login-launcher.ts`, `claude-token-service.ts`, `account-adapter-guards.ts`, `adapter-factory.ts`, `claude-cli-adapter.ts`, `claude-cli-provider.ts`, new `src/main/ipc/handlers/live-test-pooled-account-handlers.ts`, `handlers/index.ts`, `ipc-main-handler.ts`, `src/preload/domains/communication.preload.ts`, generated channels and inventory, runbook row in `livetest-capability-repair-runbook.md`.

Acceptance (unit): no handler outside a live-test copy; each refusal above; account pin survives refresh, adapter ingest and probe re-registration while the provider pin and other accounts are untouched; release restores normal writes; owned id's binding reads authenticated through the stand-in while an unowned id still runs the real runner; ownership survives a new registry instance and a removed profile loses its figures; the spare-usage decision shows `mayStart` for the pinned in-window pooled account, `in-use` for it alone after a first message routed to it, and the original unaffected. Runtime probe (independent checker, test Mac): install the stand-in, create two stand-in accounts and a first message through the real composer routed by the pool, read `spareTimeAccounts` for 30 minutes.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "11. The first message of a new session holds the account it was routed to",
  "expectedResult": "Only the selected pooled account waits for 30 minutes after the initial prompt."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
