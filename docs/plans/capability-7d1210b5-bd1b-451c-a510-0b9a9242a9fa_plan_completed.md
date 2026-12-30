# Capability repair 7d1210b5-bd1b-451c-a510-0b9a9242a9fa

## Status

On main: yes (this landing commit). Closed on 30 December 2026.
Active. Code done; the last code finding was fixed in round 14. Rounds are in the history file.

Round 15: the one full-suite failure (a loop test's 5 s wait on a busy test Mac, unrelated to this change) is covered by main's 15 s wait, already merged into the branch. That spec and every spec this branch changes pass (2,270 tests), and `npm run checks` passes. No code change; ready for review.

Open: only the checker's runtime probe of create, status and remove. James answered (yes) that the checker may tick the Codex "every account here is one I personally pay for" confirmation for him, in throwaway test copies only, never his real one. In such a copy: `electronAPI.acknowledgeProviderAccountOwnership('codex')` from the page over CDP, then `create`, `status`, `remove` from a live-test worker, and `status` again. No sign-in is needed or approved. A repaired control never marks its originating check passed.

Probe route: nothing needs building. The live-test worker comes from `planQueueLiveTestFixtureStart` with `kind: 'livetests'` (capability runbook row "Start a disposable Plan Queue run"). Start the copy with `dev-app.js start --mac --remote-only --needs claude,antigravity` and leave it waiting: only the test Mac has both tools, and a busy test Mac is not a missing setup. If the command is cut off, run it again. The copy's queue starts no worker while that Mac's load is over 30, so allow time after the start too.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "installed-campaign-codex-profile",
  "check": "With the prerequisites above, after `submitted` close only the campaign tab (or let the Windows worker reconnect) and keep reading.",
  "requiredAction": "Safely provision and read back a named Codex profile owned by this live-test item, with the campaign's approved expected identity, on the running installed coordinator.",
  "platform": "macos",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Discover installed-app account controls and read profile inventory",
      "observedAt": 1797626396765,
      "result": "get_setting providerAccountProfiles returned zero named Codex profiles and writable=false. Tool discovery found account_trial, which requires an existing profile and cannot create it. The renderer preload supports provider-account:create in a test app."
    },
    {
      "operation": "Check deployed browser workers and the existing browser route",
      "observedAt": 1797626396765,
      "result": "Both workers connected and relayed extension 0.2.70. Windows preflight succeeded with no existing matching device tab; refresh/list returned open shared tabs. No provider operation was started."
    },
    {
      "operation": "Compare supported test-copy route with the current acceptance procedure",
      "observedAt": 1797626396765,
      "result": "The runbook offers owned-copy profile creation and encrypted disposable workers. This document requires the installed coordinator and its existing Windows browser session for checks 2, 4 and 6, and explicitly withdrew the separate-browser campaign."
    }
  ],
  "alternative": "Use a separately approved operator-supplied campaign profile if it can be created with the exact identity. An owned app copy can exercise the account creation control but does not supply this installed-app fixture. The existing sign-in and personal profiles are out of scope.",
  "expectedResult": "The installed app returns an owned named profile eligible for the documented device-login operation, with read-back of the approved identity and cleanup limited to that fixture. This also enables the Codex portions of checks 4, 5, 6, 20 and 21. Real sign-in approvals and encrypted worker-link checks still apply.",
  "implementation": "Provide a protected, item-scoped account fixture operation using the existing provider account service. Limit it to the explicitly approved expected identity, make ownership and cleanup verifiable from the item, and refuse existing, legacy or unrelated profiles. Preserve all normal sign-in consent and TLS checks. Add no general settings write or production-account control."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives. (See Reproduction.)
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. (See Design.)
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Reproduction (code-path reading, round 2)

`providerAccountProfiles` is closed to agent settings writes (`get_setting` shows writable=false). `account_trial` only changes the automation policy of an existing profile and states it never creates one. The only profile creator is `ProviderAccountStore.createProfile`, reached from the `provider-account:create` IPC, which an agent session cannot call on the installed coordinator. So no agent route creates the campaign's named Codex profile with an expected identity. The device-login route that follows needs that profile to exist.

## Design

New orchestrator tool `codex_test_profile`, in the full toolset and withheld from leaf sessions like `account_trial`. Actions:
- Every action, `remove` included, is limited to a Plan Queue worker or checker of a running live-test run or capability repair (`src/main/plan-queue/plan-queue-livetest-scope.ts`); any other session is refused.
- `create {label?, ttlMinutes?}`: creates one Codex profile through the existing store with `expectedIdentity` taken from a fixed allow-list in `src/shared/types/codex-test-profile.types.ts` (the one identity the device-login plan approves; the caller cannot supply another), label `lt-codex-<date>-<suffix>`, `automationPolicy: allow-routed` and enabled (the device-login route refuses any other state), no sign-in approval, no sign-in started, and marked `liveTestFixture` (new optional stored field, Codex only). If the store makes it disabled (the pool's ownership confirmation is missing) the profile is taken back and the call fails with that reason; the tool never gives the confirmation. If taking it back fails, the record is kept and made due for the sweep, and the error says the profile is still there. Records ownership (fixture id, queue item and run, owner session, profile id, label, identity, created/expiry) in `codex-test-profiles.json` in the user-data folder before the profile is written. Caps: 2 live fixtures, TTL default 24 h, max 72 h. Returns a read-back of the stored profile.
- Ordinary work ignores a marked profile (`hasPooledAccount` and the selector): never chosen automatically, not a pool by itself, not the account that must stay enabled, not a spare-usage fallback, refused as a Plan Queue account choice (greyed in its editor). The pre-pools route serves only a request naming no account or the existing sign-in, so a removed named account is refused. Account pickers still list a fixture, which is how a person names it; an older build would refuse to save accounts while a fixture exists (strict schema). A session that names it gets a fresh process.
- `status {}`: the caller's queue item's fixtures (including ones whose owner ended: `ownedByYou`, `ownerGone`) with a fresh read-back (profile present, still the same label and identity, enabled, policy, sign-in approval, home has a sign-in file: existence only) plus a count of other items' fixtures.
- `claim {fixtureId}`: re-owns a fixture of the caller's own item whose owner session has ended (stale ownership); refused when the owner is live or the fixture belongs to another item. A claim that cannot be saved leaves the old owner.
- `remove {fixtureId}`: only the owner, while its run is still running; refused when the profile no longer matches the record, or a live session uses it; removes the profile, drops the coordinator-side derived home folder, invalidates the binding cache, deletes the record.
One sweep, run at start and on a timer, ends expired fixtures and records whose profile vanished, and settles half-made records (made due, so a failed removal is retried). A folder that cannot be looked at or deleted keeps the record; a read-back says the sign-in file state is unknown. Records and profiles are matched by id, label, identity and the marker, so a hand-edited or legacy profile is never removed.
Files: `src/shared/types/codex-test-profile.types.ts`, `src/main/providers/account-pool/codex-test-profile-service.ts` (+spec), `src/main/mcp/orchestrator-codex-test-profile-tools.ts` (+spec), `startCodexTestProfile` in `src/main/app/account-trial-wiring.ts` (kept there so `orchestrator-tools-step.ts` stays under its 700-line cap), wiring in `orchestrator-tools-rpc-server.ts`, `orchestrator-tools-step.ts`, `orchestrator-tools.ts`, the forwarder, specs for the tool lists and the schema-size budget, and the runbook row.
Acceptance: unit tests for create, identity refusal, caps, read-back, remove ownership, stale-owner claim, expiry sweep, startup recovery, in-use refusal, profile-drift refusal; tool/RPC/forwarder tests; `npm run checks` and targeted tests; independent probe on a remote copy.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "With the prerequisites above, after `submitted` close only the campaign tab (or let the Windows worker reconnect) and keep reading.",
  "expectedResult": "The installed app returns an owned named profile eligible for the documented device-login operation, with read-back of the approved identity and cleanup limited to that fixture. This also enables the Codex portions of checks 4, 5, 6, 20 and 21. Real sign-in approvals and encrypted worker-link checks still apply."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-7d1210b5-bd1b-451c-a510-0b9a9242a9fa_plan_history_318f60511b04380111c52c7598e4f2b12e8d20d56a49ddd125719e7aa09d1d65_completed.md`.
