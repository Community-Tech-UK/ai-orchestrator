# Let the settings command change every setting (James's request)

## Status

On main: yes (this landing commit)
Built in the queue worktree; awaiting the independent verifier. Done: operator-only set, `cliWritable` / `CLI-Write`,
`settings propose`, its RPC route, card, `settings_change_proposal` and `agentSettingProposalsEnabled` removed; the
command writes and resets all 21 keys; page rules applied for the Copilot accounts and rules and the Microsoft 365
"Always allow" map, with hooks for the Copilot caches and the Connectors page; docs, wording and comments updated.
After verifier round 3 (resumed): removing an unused Copilot account through the command now removes its routing rules
with it, as the page's Remove does (rules stored first, announced and logged as their own `privileged_set`), instead of
being refused; reset of the accounts does the same. Checks after round 3: `npm run checks` green; 1,642 tests green in
`src/main/mcp`, `src/main/providers/copilot`, `src/main/core/config`. Per-key findings and evidence:
`2026-12-04-settings-cli-open-all-keys_plan_history_4f00a1e93ae4e83daf881a7a40160b331ba75aecca060a6508b7dc8f1b0eecf5_completed.md`. Four rebuilt-app checks are deferred (not run) in
`2026-12-04-settings-cli-open-all-keys_plan_livetest.md`. Decision: no precedent for a removed key existed, so a test
proves a stale `agentSettingProposalsEnabled` loads.

## Why

On 4 December 2026 James was asked whether the 21 settings still closed to `$AIO_MCP settings set/reset` should open too.
He answered: "All of them via the CLI". He decides these through the command from now on, as he does the other settings.

The 21: the six Computer Use keys (`computerUseEnabled`, `computerUseAllowedAppsJson`, `computerUseDeniedAppsJson`,
`computerUseRequireApprovalForInput`, `computerUseStoreScreenshotsForEscalations`, `computerUseAutonomyLevel`), the five
Microsoft Graph keys (`graphClientId`, `graphAuthority`, `graphScopesJson`, `graphAgentWritableAccountsJson`,
`graphAlwaysAllowedChanges`), `workspaceSecretsEnabled`, `workspaceSecretsAllowAgentRequests`,
`browserSecretObservationProtectionEnabled`, `browserLocalComputerEnabled`, `allowPrCreation`,
`providersExcludedFromAutomation`, `copilotAccountProfiles`, `copilotAccountRoutingRules`, `keepSessionsGoing`,
`providerSignalFenceEnabled`.

## Decisions

1. **The operator-only set goes, not just empties.** With no key left in `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS`
   (`src/main/core/config/settings-privileged-keys.ts`), remove it and everything that exists only to serve it:
   `assertPrivilegedSettingsCliWritable`, `isPrivilegedSettingsCliWritable`, the `cliWritable` field on privileged
   list/get results and the CLI's `CLI-Write` column, and the anchor-count tests. Update every caller in the same change
   (no shim). The CLI and the app ship together, so there is no cross-version wire to keep.
2. **Setting proposals go too.** `settings propose` and its approval card exist only for a key `settings set` refuses
   (`orchestrator-tools-rpc-settings-proposal.ts` refuses anything else). With none left they are dead: remove the
   `propose` subcommand, the `orchestrator_tools.settings.propose` RPC route, the proposal module,
   `AGENT_POWER_SWITCH_KEYS` (used only there), the `settings_change_proposal` permission action wherever the renderer
   or main process handles it, and the `agentSettingProposalsEnabled` setting (its metadata, default, policy entry,
   Settings row and surfacing entry). A stored `agentSettingProposalsEnabled` value in a user's settings file must not
   break loading: follow how this repo already treats a removed key (find the existing precedent; if there is none, the
   settings loader must ignore the unknown key, proved by a test).
3. **The safe `set_setting` / `reset_setting` MCP tools do not change.** Policy tiers stay as they are; this widens only
   the privileged command. Secret-tier keys stay unreadable by `settings get` as today.
4. **A command write fails no worse than the Settings page's write of the same key.** For each of the 21, find the path
   the Settings page uses to change it (IPC handler, store, service) and list any rule it applies beyond the schema.
   Where there is one, apply it to the command's write and reset of that key, refusing in the page's own words with
   nothing stored, the way `provider-account-list-rules.ts` does for the Claude/Codex/MiMo account lists (commit
   c4036d7fd). Known case: `copilotAccountProfiles` / `copilotAccountRoutingRules` go through
   `src/main/providers/copilot/copilot-account-store.ts`, which refuses, for example, removing a profile a live session
   uses (`profilesInUse`) and rules that name a missing profile. Record each key's finding (rule found and applied, or
   "schema only, same as the page") in the history file.
5. **Every write is still logged** as `privileged_set` / `privileged_reset`, and the app's settings-change hooks still
   run for these keys (check each key's live consumers pick up a command write, as the step hook does for the accounts).

## Steps

1. Remove the operator-only set, its checks and the `cliWritable` / `CLI-Write` reporting (decision 1); remove setting
   proposals (decision 2). Update tests: replace "refused as operator-only" tests with tests that the command writes
   and resets each of the 21 and logs it, and that the safe tools still refuse them.
2. Apply the Settings page's extra rules to the command's writes (decision 4), with a test per rule that a breaking
   write is refused and nothing is stored, and a test that a page-equivalent edit is accepted.
3. Docs: `docs/AIO_MCP_CLI.md` and `docs/llm/AIO_MCP_CLI_REFERENCE.md` say every setting can be changed with
   `settings set/reset` when James asks, name the rules from step 2, and drop the operator-only, `CLI-Write` and
   `propose` text. Fix code comments that describe the old boundary (search for "operator-only", "anchor",
   "PRIVILEGED_CLI_OPERATOR_ONLY_KEYS", "propose"). Settings descriptions a user sees must not promise that agents
   cannot change these (read `docs/screen-and-wording-guide.md` first).
4. Run `npm run generate:ipc` if channels change, `npm run generate:architecture` after staging, then
   `npm run checks` and `npm run test:quiet`.

## Acceptance

- `$AIO_MCP settings set <key> <value>` and `settings reset <key>` work for all 21 keys; nothing in the privileged path
  refuses a key for being operator-only.
- `settings propose`, its RPC route, its card and `agentSettingProposalsEnabled` are gone, and a settings file that
  still holds `agentSettingProposalsEnabled` loads without error.
- `set_setting` / `reset_setting` refuse the same keys as before.
- Each Settings-page rule found in step 2 refuses the same change through the command, with nothing stored.
- Docs and comments match the code. `npm run checks` and `npm run test:quiet` pass.

## Live checks

Deferred to `2026-12-04-settings-cli-open-all-keys_plan_livetest.md` (they need the rebuilt app).

## Notes for workers

- Read `AGENTS.md`, `docs/screen-and-wording-guide.md` and `docs/prompt-engineering-house-style.md` if touching text.
- Keep evidence out of this plan; write it in the history file in the root checkout.
