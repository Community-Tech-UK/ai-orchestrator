import type { AppSettings } from '../../../shared/types/settings.types';

export const PRIVILEGED_CLI_OPERATOR_ONLY_KEYS = new Set<keyof AppSettings>([
  // 2026-12-04 DELIBERATE WIDENING, at the operator's request ("Any settings, you should be able to change via the CLI
  // please"). Thirteen keys left this set and are now writable through the privileged `aio-mcp settings` CLI:
  // `providerAccountProfiles`, `providerAccountPools`, `planQueueRouting`, `planQueueAccountRules`,
  // `planQueueFolderChecklists`, `planQueueLinearConnection`, `planQueueLinearTeams`, `planQueueLinearFolderLinks`,
  // `codexBackupKeepThree`, `contextEvidenceModeByProvider`, `localAiGuardDefaultFallbackPolicy`,
  // `localAiGuardDailyFallbackBudgetUsd` and `localAiGuardConfirmAboveInputTokens`. They are configuration with no reason
  // beyond "James decides", and he decides through the command. They stay closed to `set_setting` and `reset_setting`
  // (their policy tier is unchanged), they are not on proposal cards (a proposal is only for a key that is still in this
  // set), and every write logs `privileged_set` / `privileged_reset`. `planQueueLinearTeams` and
  // `planQueueLinearFolderLinks` are still written only after the checks the Plan Queue page makes (see
  // CHECKED_CHANNEL_ONLY_SETTING_KEYS at the end of this file).
  //
  // The 21 keys below stay closed, each for a real boundary (listed here once, in one line each):
  // - Computer Use (6 keys): control of this Mac's desktop.
  // - Microsoft Graph (5 keys): sign-in, and which calendars and changes go out without anyone being asked.
  // - `workspaceSecretsEnabled`, `workspaceSecretsAllowAgentRequests`: secrets.
  // - `browserSecretObservationProtectionEnabled`: credential fills.
  // - `browserLocalComputerEnabled`: this Mac's own Chrome, which James's browser rule keeps agents off.
  // - `allowPrCreation`: publishing outside Harness.
  // - `providersExcludedFromAutomation`, `copilotAccountProfiles`, `copilotAccountRoutingRules`: the work-only Copilot
  //   licence.
  // - `keepSessionsGoing`: an agent approving its own work.
  // - `providerSignalFenceEnabled`: an agent that could turn it off could stop other sessions.
  //
  // 2026-08-29 DELIBERATE WIDENING, authorised by the operator in session.
  //
  // `browserVaultMasterPasswordFile`, `browserVaultAutoUnlock` and
  // `browserAllowSharedTabCredentialFill` were removed from this set and are
  // now writable through the privileged `aio-mcp settings` CLI. They were the
  // whole of what stood between an agent and an unattended portal login: every
  // stalled task in this class was an authentication step, never an approval
  // step.
  //
  // NOT widened: the safe `set_setting` MCP tool (all three stay closed-tier
  // below); approval to send anything a human contact sees; the other anchors.
  //
  // Writes emit a `privileged_set` / `privileged_reset` record via
  // `logSettingMutation`. That is a `logger.info` line, not a tamper-evident
  // audit trail: enough for "what changed and when", not for "did something try
  // to hide this". The compensating visible control is the standing warning on
  // the Browser screen's vault card, fed by `sharedTabCredentialFillEnabled` on
  // `BrowserVaultStatus`.
  // WS-B1 phase 1 (2026-07-31 fresh-eyes CRITICAL fix): PR creation authority
  // is a human/GUI-only decision — the privileged repair CLI's agent-facing
  // `settings set` path must not be able to grant it either.
  'allowPrCreation',
  // 2026-08-19 fresh-eyes finding: a licence guardrail (e.g. keeping a
  // work-only Copilot seat out of automatic selection) is worthless if the
  // very agents it restricts can clear it through the privileged repair CLI.
  // `readOnly()` alone only blocks the safe `set_setting` MCP tool, not this
  // surface — same reasoning as `allowPrCreation` above.
  'providersExcludedFromAutomation',
  // The session watcher's level decides what Harness approves on the user's behalf (2026-11-15).
  'keepSessionsGoing',
  // Copilot account routing (2026-08-25). Same class of authority as the
  // exclusion list above, one step further: these decide WHICH GitHub identity
  // services a repository. An agent that could add a profile, move the default,
  // weaken a protected scope, or relax an automation policy could route
  // enterprise code through a personal seat — the exact mistake the feature
  // exists to prevent. Human/GUI-only, on both the safe tool and repair-CLI
  // surfaces.
  'copilotAccountProfiles',
  'copilotAccountRoutingRules',
  // `planQueueFolders` left this set on 2026-11-14 at the operator's request, so a session he asks can add a folder
  // via this CLI; it stays closed to `set_setting`. Controls: the `privileged_set` log and the Plan Queue page list.
  'computerUseEnabled',
  'computerUseAllowedAppsJson',
  'computerUseDeniedAppsJson',
  'workspaceSecretsEnabled',
  'workspaceSecretsAllowAgentRequests',
  'browserSecretObservationProtectionEnabled', 'browserLocalComputerEnabled',
  // `agentDeviceSignInGithubAccount`, `agentAdminActionsEnabled`, `agentSafeRestartEnabled`,
  // `agentSettingProposalsEnabled`, `homeBasePairingEnabled` and `homeBaseOperatorEnabled` (the agent powers added
  // 2026-12-01) left this set on 2026-12-02 at the operator's request ("on my macbook, you should be able to change
  // those settings via the CLI"), like `browserPreApproveAgentFolderLogins` below: they stay closed to `set_setting`
  // and `reset_setting`, stay in AGENT_POWER_SWITCH_KEYS (so an agent still cannot put one on a proposal card), and
  // every write logs `privileged_set` / `privileged_reset`.
  // `browserPreApproveAgentFolderLogins` left this set on 2026-11-18 at the operator's request ("use the CLI to change
  // it"), like `browserAllowSharedTabCredentialFill`: it stays closed to `set_setting`; writes log `privileged_set`.
  'providerSignalFenceEnabled',
  'computerUseRequireApprovalForInput',
  'computerUseStoreScreenshotsForEscalations',
  'computerUseAutonomyLevel',
  'graphClientId',
  'graphAuthority',
  'graphScopesJson',
  'graphAgentWritableAccountsJson',
  // Standing "Always allow" answers for Microsoft 365 changes. An agent that
  // could add one could send mail as James without anyone being asked.
  'graphAlwaysAllowedChanges',
]);

/**
 * The switches that turn on an agent power. An agent may propose a change to the operator-only settings, but never to
 * these: a power is switched on by James in Settings, or by a session he asks to use the privileged `aio-mcp settings`
 * command (2026-12-02), not by a card an agent put in front of him. They are no longer operator-only.
 */
export const AGENT_POWER_SWITCH_KEYS = new Set<keyof AppSettings>([
  'agentAdminActionsEnabled',
  'agentSafeRestartEnabled',
  'agentSettingProposalsEnabled',
  'agentDeviceSignInGithubAccount',
  'homeBasePairingEnabled',
  'homeBaseOperatorEnabled',
]);

/**
 * Settings whose value depends on a check the schema cannot make, so only the service that makes the check may write
 * them: the folder links (each folder must be a real Git project on disk) and the team rules (each status must exist in
 * Linear). The renderer's general write would store an unchecked entry; the privileged command writes them through the
 * same checks (`privilegedSetCheckedSetting`).
 */
const CHECKED_CHANNEL_ONLY_SETTING_KEYS: ReadonlySet<string> = new Set<keyof AppSettings>(['planQueueLinearFolderLinks', 'planQueueLinearTeams']);

export const isCheckedChannelOnlySettingKey = (key: string): boolean => CHECKED_CHANNEL_ONLY_SETTING_KEYS.has(key);
