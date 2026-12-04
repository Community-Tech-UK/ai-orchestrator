# History: settings command changes every setting

Round 1 (queue worker, 4 Dec 2026). Worktree `queue/2026-12-04-settings-cli-open-a-23721d`.

## Per-key finding (decision 4)

How each of the 21 keys is changed on the Settings page, which rule it applies beyond the schema, and what the command
now does. The page paths were traced by reading the code (a read-only subagent read the renderer and main paths; its
claims about the Copilot and Microsoft 365 paths were re-read by the worker before use).

| Key | Page path | Rule beyond the schema | Command |
| --- | --- | --- | --- |
| `computerUseEnabled` | Computer Use tab, generic `SETTINGS_SET` | none | schema only, same as the page |
| `computerUseAllowedAppsJson`, `computerUseDeniedAppsJson` | same | none (any string passes; a malformed list reads as empty, on the page too) | schema only |
| `computerUseRequireApprovalForInput`, `computerUseStoreScreenshotsForEscalations` | same | none | schema only |
| `computerUseAutonomyLevel` | same | enum schema | schema only |
| `graphClientId`, `graphAuthority`, `graphScopesJson` | Advanced, MCP rows, generic | none; read once when the connector starts, so a restart applies (policy already says `restartRequired`) | schema only |
| `graphAgentWritableAccountsJson` | generic row, plus the Connectors "agents may write" toggle (`GraphConnectorService.setWritable`) | the toggle needs a connected account and stores the email trimmed; the row has none. A whole-list write has no account to resolve | schema only (same as the row); hook added so the Connectors page refreshes |
| `graphAlwaysAllowedChanges` | "Always allow" card (`allowAlways`) and "Ask every time" (`forgetAlwaysAllowed`) | tool must be a Microsoft 365 change; key is the trimmed lower-case email; account must be connected. The key had **no schema**, so neither the page's general write nor the command could write it at all | **rule found and applied**: real schema (`z.record(string, string[])`), tool must be one of the six change tools, key must be trimmed lower-case. The "connected" refusal is about finding the account behind a card or button and has no meaning for a map keyed by email, so it is not applied. Connectors page refresh hook added |
| `workspaceSecretsEnabled`, `workspaceSecretsAllowAgentRequests` | Advanced tab, generic | none; read fresh each request/spawn | schema only |
| `browserSecretObservationProtectionEnabled` | Advanced tab, generic | none; listens for `setting-changed` | schema only |
| `browserLocalComputerEnabled` | Advanced tab, generic | none; read at startup, restart applies | schema only |
| `allowPrCreation` | Source Control repo toggle, generic (renderer merges into the map) | record schema only | schema only |
| `providersExcludedFromAutomation` | Review tab, generic | enum-array schema only; read fresh | schema only |
| `copilotAccountProfiles`, `copilotAccountRoutingRules` | Copilot accounts tab, `COPILOT_ACCOUNT_*` IPC, `CopilotAccountStore` | account in use by a running session cannot be removed (handler check; the store's own `profilesInUse` is never wired in production); a rule cannot name a missing account (`assertCopilotRoutingConsistency`); host normalised on read; removing an account also removes its rules; confirmation to move a protected rule; routing and binding caches invalidated after every change | **rules found and applied** (`copilot-account-list-rules.ts`): in-use removal and orphan rules refused in the page's words, nothing stored, reset included. Cascade applied after verifier round 3 (removing an account removes its rules; see that section). Not applied: the protected-rule confirmation (the page deletes a rule with no confirmation, so the result is open anyway). Cache invalidation hook added (`notifyCopilotAccountsChanged`) |
| `keepSessionsGoing` | Orchestration tab, generic | enum schema; read fresh | schema only |
| `providerSignalFenceEnabled` | Advanced tab, generic | none; read at spawn | schema only |

Hooks (decision 5): `SettingsManager.set` / `resetOne` emit `setting-changed` and `setting:<key>`, and the command's
broadcast calls the same `broadcastSettingsChanged` the page uses, so consumers that listen or read fresh are covered.
Consumers that only an IPC handler told are now told by the command's hook in `orchestrator-tools-step.ts`: Copilot
routing and binding caches (15 s and 30 s), and the Connectors page state for the two Microsoft 365 lists.

## Other decisions

- Operator-only set removed with `assertPrivilegedSettingsCliWritable`, `isPrivilegedSettingsCliWritable`, `cliWritable`
  and the `CLI-Write` column; every caller changed in the same change (no shim).
- Proposals removed: `propose` subcommand, `orchestrator_tools.settings.propose`, the proposal module and its spec,
  `AGENT_POWER_SWITCH_KEYS`, `settings_change_proposal` in the phone approval handler and the renderer banner rules,
  `agentSettingProposalsEnabled` (type, default, policy, export list, metadata, surfacing, Settings row, and the
  "Restarts and protected settings" heading, now "Restarts").
- Removed-key precedent: none found (`electron-store` is created with defaults and no schema, so unknown keys persist and
  are ignored; `listSettingsForTools` iterates the defaults). A test in `settings-manager.spec.ts` proves a file holding
  the stale key loads and takes other writes.
- Wording: descriptions that promised "agents cannot change this" / "only you can change this" now say an agent can change
  it only through the repair command-line tool when asked, and each change is logged (same phrase the other keys use).
- Not changed: the `set_setting` / `reset_setting` tiers, secret-tier unreadability, the checked Plan Queue saves.
- A direct change on the base (c4036d7fd, account list rules) was kept and generalised: `assertAccountRulesKept` became
  `assertSettingRulesKept`, which still calls `accountListRefusals` with unchanged wording and the same
  "could not be checked" refusal.
- Behaviour to note: clearing `copilotAccountProfiles` (when no session or rule needs them) now returns Copilot routing to
  its single-account legacy state, as it always did from the Settings page. The routing-service comment that said an agent
  cannot reach that state was corrected.

## Evidence

All on the worktree, run through the project's remote runner (Windows PC) unless noted.

- `npm run checks`: exit 0. typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed.
- `npm run test:quiet -- src/shared src/main/core src/main/mcp src/renderer/app/features/settings src/main/providers/copilot src/main/app src/main/graph src/main/mobile-gateway src/renderer/app/core/state scripts`: 724 files, 11,411 tests passed.
- New tests: all 21 keys written, reset and logged and refused by the safe tools (`orchestrator-settings-tools.spec.ts`);
  Copilot in-use, orphan-rule, accepted edits and "could not be checked" (same file, `copilot-account-list-rules.spec.ts`,
  `orchestrator-tools-rpc-settings.spec.ts`); Microsoft 365 map rules (`graph-settings-rules.spec.ts` and the tools spec);
  stale `agentSettingProposalsEnabled` loads (`settings-manager.spec.ts`); `propose` unknown and help text
  (`settings-cli.spec.ts`).
- `npm run generate:ipc`, `generate:aliases`, `generate:architecture`: only `docs/generated/architecture-inventory.json` changed.

## Not checked

The hook in `orchestrator-tools-step.ts` (Copilot cache invalidation and Connectors refresh) has no unit test, because it
sits inside the app's wiring function; it is covered only by the rebuilt-app check 4 in the livetest document. The
rebuilt-app checks 1 to 4 were not run (they need a rebuilt and restarted app).

## Verifier round 1 fix: Microsoft 365 "Always allow" for an unconnected account

Finding: the command accepted `graphAlwaysAllowedChanges` entries for accounts that are not connected, whereas the page
(`GraphConnectorService.allowAlways`) throws "This Microsoft 365 account is not connected". Fixed:
- `alwaysAllowedChangesRefusals(changes, current, connectedEmails)` (`graph-settings-rules.ts`) now refuses any tool newly
  added for an email that is not a connected account (compared trimmed, lower case). Approvals the map already holds are
  not refused when their account has since been removed, so the rest of the map stays editable (the page can still clear them).
- New context hook `connectedGraphAccountEmails` (`orchestrator-settings-tools.ts`, `orchestrator-tools-rpc-server.ts`),
  wired in `orchestrator-tools-step.ts` to the new `GraphConnectorService.connectedAccountEmails()`. Without the hook the
  write is refused ("could not be checked"), like the Copilot and provider account checks.
- Tests: `graph-settings-rules.spec.ts` (unconnected refused, case match, kept stale approval) and
  `orchestrator-settings-tools.spec.ts` (unconnected refused; hook missing refused; existing cases now give the hook).
  Docs `AIO_MCP_CLI.md` and `llm/AIO_MCP_CLI_REFERENCE.md` updated.
- `npm run checks`: exit 0 (all seven). `npm run test:quiet -- src/main/graph src/main/mcp src/main/core/config src/main/app`:
  196 files, 3,479 tests passed.
- Not checked: the step wiring of the new hook has no unit test (same as the other hooks there); typecheck proves it
  matches the context type. The livetest document's check for the "Always allow" map is unchanged.

## Verifier round 2

Finding: stale wording. Fixed (wording only, no behaviour):
- `docs/architecture.md` (Checks for each folder): dropped the mention of the deleted `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS`.
- `src/shared/types/settings.types.ts` (`docReviewResumeOnSubmit`, the saved-login auto-approve switch) and
  `src/shared/types/mobile-gateway-settings.types.ts` (`homeBasePairingEnabled`, `homeBaseOperatorEnabled`): removed
  "Operator-only" from the comments.
- Grepped `src` and non-archived docs for `operator-only`, `PRIVILEGED_CLI_OPERATOR_ONLY`, `cliWritable`, `settings propose`:
  what is left is the deliberate "removed" notes, tests that assert absence, a comment in `desktop-gateway-service.ts` about a
  non-settings method never exposed as an MCP tool, and completed historical plans.
- `npm run typecheck` exit 0; `npm run lint` exit 0; `npm run test:quiet -- src/main/core/config src/main/mcp/settings-cli.spec.ts`:
  46 files, 429 tests passed.

## Verifier round 3 fix (resumed worker): Copilot account removal takes its rules with it

Finding 1: the command refused removing (or resetting) an unused Copilot account that had routing rules, while the page's
Remove (`CopilotAccountStore.removeProfile`) removes the account and its rules together. Fixed:
- `copilotRulesAfterAccountsWrite(current, profiles)` (`copilot-account-list-rules.ts`) returns the stored rules minus
  those of every account the write removes. Rules of kept accounts are untouched, so a rule that already named a missing
  account is still refused.
- `orchestrator-settings-tools.ts`: the Copilot check for a `copilotAccountProfiles` write validates against those
  follow-on rules; `writeFollowOnSettings` stores the reduced rules before the account list (no step leaves an orphan
  rule), announces it (so the step hook invalidates the Copilot caches) and logs it as `privileged_set` of
  `copilotAccountRoutingRules`. Used by both `privilegedSetSetting` and `privilegedResetSetting`. The in-use refusal is
  unchanged and stores neither list.
- Tests: the old test asserting the refusal was replaced by tests for removal with rules (order of writes, broadcasts,
  log), reset clearing both, rules untouched when every account is kept, in-use refusal storing neither list, and a
  pre-existing orphan rule still refused (`orchestrator-settings-tools.spec.ts`), plus helper tests in
  `copilot-account-list-rules.spec.ts`.
- Docs: `AIO_MCP_CLI.md` and `llm/AIO_MCP_CLI_REFERENCE.md` describe the cascade instead of "order the two writes".
  Live-test check 3 now also expects the rule to go with the removed account.

Finding 2: the four rebuilt-app checks were missing from the worker's report. They are now reported as deferred checks
with the same titles as the live-test document. They remain not run.

Evidence (worktree, run on the Windows PC by the project's runners):
- `npm run test:quiet -- src/main/mcp/orchestrator-settings-tools.spec.ts src/main/providers/copilot/copilot-account-list-rules.spec.ts`: exit 0, 76 tests.
- `npm run test:quiet -- src/main/mcp src/main/providers/copilot src/main/core/config`: exit 0, 145 files, 1,642 tests.
- `npm run checks`: exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer).
- `npm run generate:architecture`: exit 0; only line counts in `docs/generated/architecture-inventory.json` changed.

## Round 2, 4 December 2026: fresh-gate follow-ups (coordinator session)

The fresh gate on f960dc999 found no code defect; follow-up rounds fixed wording that still described the old boundary
and two small gaps:

- Docs: `graphAgentWritableAccountsJson` is read on every Microsoft 365 call (a malformed value lets no mailbox be
  changed); only the client id, authority and scopes need a restart. "Five" power switches. The sign-in approval and a
  Codex profile's expected identity can be set through `settings set providerAccountProfiles` when James asks.
- `graphAgentWritableAccountsJson` now reports no restart (`readOnly()`), with a test.
- `graphAgentWritableAccountsJson` and `graphAlwaysAllowedChanges` are kept out of settings export and import, with a
  test (the new schema for the approvals map had made it portable).
- Stale comments and descriptions fixed in settings-control-policy.ts, provider-account.types.ts,
  settings-metadata-review-network.ts, browser-unattended-services.ts, the account_trial tool description, the
  cross-session messaging tab, copilot-account-cli.ts, orchestrator-tools-rpc-microsoft365.ts and needjamesfor.md.

Evidence: `npm run checks` all 7 passed; `npm run test:quiet` 4154 files, 54893 tests passed. Six fresh-gate rounds;
the last returned PASS.
