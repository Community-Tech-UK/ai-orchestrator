/**
 * S2.1 — every setting declares HOW it surfaces, so "this key has no UI" is a
 * decision on the record rather than an oversight.
 *
 * The gap this closes, measured: `AppSettings` has 190 keys and
 * `SETTINGS_METADATA` covered 126 of them. The other 64 had no declaration
 * anywhere — not hidden, not internal, just absent, and nothing failed.
 *
 * The `satisfies Record<keyof AppSettings, SettingSurfacing>` below is the
 * load-bearing part: adding a key to `AppSettings` now fails to compile until
 * someone classifies it. That is the difference between a list that happens to
 * be complete today and one that cannot silently rot.
 *
 * The classifications are derived from how each key ACTUALLY surfaces today,
 * not from how anyone thinks it should:
 *  - `tab`      — has metadata and appears in a category-driven tab.
 *  - `bespoke`  — a dedicated tab owns it. That is EITHER a metadata entry
 *                 marked `hidden` (selected by explicit key), OR a hand-coded
 *                 picker that never enters `SETTINGS_METADATA` at all. The
 *                 second case was originally misfiled as `internal`, because the
 *                 spec only cross-checked against `SETTINGS_METADATA` and so
 *                 could not see a bespoke picker — exhaustive, but not true.
 *  - `internal` — no metadata: not user-editable through the settings UI at
 *                 all. Many are legitimately internal (usage counters, learned
 *                 model memory, enrollment tokens, per-provider maps written by
 *                 other surfaces). Some are arguably missing UI. This registry
 *                 does not adjudicate that — it makes the set visible and
 *                 reviewable, which it was not before.
 *  - `hidden`   — reserved for a key deliberately withheld from every surface.
 *                 It keeps "withheld" and "has no UI"
 *                 stay distinguishable.
 */

import type { AppSettings } from './settings.types';

export type SettingSurfacing = 'tab' | 'bespoke' | 'hidden' | 'internal';

export const SETTING_SURFACING = {
  codexBackupKeepThree: 'bespoke', // Storage card
  keepAwakeMode: 'tab',
  defaultYoloMode: 'tab',
  defaultWorkingDirectory: 'tab',
  defaultCli: 'tab',
  defaultModel: 'tab',
  // Written by the general-settings model picker (store.update at :250).
  defaultModelByProvider: 'bespoke',
  // Edited by the general-settings-tab picker, not by a metadata-driven row.
  automationDefaultCli: 'bespoke',
  // Edited by the general-settings-tab picker, not by a metadata-driven row.
  automationDefaultModel: 'bespoke',
  defaultFastMode: 'tab',
  defaultFastModeByProvider: 'internal',
  modelUsageByKey: 'internal',
  modelPickerFavorites: 'internal',
  claudeLivePermissionPrompts: 'internal', // Opt-in for live validation; no settings UI until the channel is proven.
  contextEvidenceModeByProvider: 'internal',
  theme: 'tab',
  workloadLevel: 'bespoke', // Shared slider in the Work panel and Orchestration settings.
  maxChildrenPerParent: 'tab',
  maxTotalInstances: 'tab',
  maxConcurrentWorktrees: 'tab',
  // Edited by hand-coded per-provider boxes in the Orchestration tab.
  concurrencyLimitByProvider: 'bespoke',
  autoTerminateIdleMinutes: 'tab',
  allowNestedOrchestration: 'tab',
  maxSpawnDepth: 'tab',
  docReviewResumeOnSubmit: 'tab',
  defaultMissedRunPolicy: 'tab',
  outputBufferSize: 'tab',
  enableDiskStorage: 'tab',
  maxDiskStorageMB: 'tab',
  scratchRetentionDays: 'tab',
  memoryWarningThresholdMB: 'tab',
  autoTerminateOnMemoryPressure: 'tab',
  leftoverProcessCleanup: 'tab',
  recordProviderEvents: 'tab',
  persistSessionContent: 'tab',
  cumulativeTokenCompactionTrigger: 'hidden',
  ownChatContextCeilingTokens: 'tab',
  machineContextCeilingTokens: 'tab',
  codexHelperAgentsChats: 'tab',
  codexHelperAgentsHarnessWork: 'tab',
  codexContextTuning: 'tab',
  claudeHelperAgentModel: 'tab',
  codexCheckerSkillCatalog: 'tab',
  codexTurnCeilingHarnessWorkWrapUpTokens: 'tab',
  codexTurnCeilingHarnessWorkStopTokens: 'tab',
  codexTurnCeilingChatsWrapUpTokens: 'tab',
  codexTurnCeilingChatsStopTokens: 'tab',
  compactionDecisionLogEnabled: 'tab',
  coldCacheCompactFirst: 'tab',
  outputStyle: 'tab',
  fontSize: 'tab',
  displayDensity: 'tab',
  sidebarStyle: 'tab',
  contextWarningThreshold: 'tab',
  showToolMessages: 'tab',
  showThinking: 'tab',
  thinkingDefaultExpanded: 'tab',
  showWorkingTips: 'tab',
  claudeShowTaskList: 'tab',
  showCost: 'tab',
  maxRecentDirectories: 'tab',
  // Edited by the "Import shortcuts" textarea on the Keyboard tab
  // (`keyboard-settings-tab.component.ts` `onImport`), which writes through
  // `KeybindingService` — so the key name never appears in the settings folder.
  keybindingCustomizations: 'bespoke',
  customModelOverride: 'bespoke',
  customModelsByProvider: 'bespoke',
  modelCatalogRemoteOverrideUrl: 'tab',
  parserBufferMaxKB: 'tab',
  codememEnabled: 'tab',
  loopSurfaceCodemem: 'internal',
  loopSurfaceLessons: 'internal',
  codememIndexingEnabled: 'tab',
  codememLspWorkerEnabled: 'tab',
  codememPrewarmEnabled: 'tab',
  codememPrewarmMaxConcurrent: 'tab',
  codememPrewarmDebounceMs: 'tab',
  codememPrewarmStartupHint: 'tab',
  commandDiagnosticsAvailable: 'tab',
  broadRootFileThreshold: 'tab',
  chromeDevtoolsAttachEnabled: 'tab',
  chromeDevtoolsAttachProfileId: 'tab',
  browserVaultMasterPasswordFile: 'tab',
  browserVaultAutoUnlock: 'tab',
  browserVaultOrganizationId: 'tab',
  browserVaultCollectionId: 'tab',
  browserAuxExtractionEnabled: 'internal',
  browserMcpToolDeferral: 'tab',
  orchestratorMcpToolDeferral: 'tab',
  sessionHandoffStateEnabled: 'tab',
  claudeFallbackModel: 'tab',
  claudeBashOutputMaxChars: 'tab',
  claudeSubprocessEnvScrub: 'tab',
  claudeCliDebugLogging: 'tab',
  memoryInstructionGate: 'tab',
  memoryNotesEveryMessage: 'tab',
  sessionFailoverProviders: 'tab',
  sessionFailoverMaxSwitches: 'tab',
  sessionFailoverOfferAfterMinutes: 'tab',
  instructionTrustGate: 'tab',
  browserAllowSharedTabCredentialFill: 'tab',
  browserSecretObservationProtectionEnabled: 'tab',
  agentDeviceSignInGithubAccount: 'tab',
  browserPreApproveAgentFolderLogins: 'tab',
  browserLocalComputerEnabled: 'tab',
  agentAdminActionsEnabled: 'tab',
  agentSafeRestartEnabled: 'tab',
  agentSettingProposalsEnabled: 'tab',
  homeBasePairingEnabled: 'tab',
  homeBaseOperatorEnabled: 'tab',
  workspaceSecretsEnabled: 'tab',
  workspaceSecretsAllowAgentRequests: 'tab',
  providerSignalFenceEnabled: 'tab',
  observationMemoryEnabled: 'tab',
  codebaseAutoIndexEnabled: 'tab',
  instanceProviderLimitResumeEnabled: 'tab',
  loopAllowProviderOverage: 'tab',
  sessionAllowProviderOverage: 'tab',
  keepSessionsGoing: 'tab',
  quotaPacingWarningEnabled: 'tab',
  quotaPacingUtilizationThresholdPercent: 'tab',
  quotaPacingLatestElapsedPercent: 'tab',
  codebaseAutoIndexMaxFiles: 'tab',
  codebaseAutoIndexMaxBytes: 'tab',
  codebaseAutoIndexConcurrent: 'tab',
  codebaseAutoIndexDebounceMs: 'tab',
  codebaseAutoIndexStartupHint: 'tab',
  projectKnowledgeAutoMirrorEnabled: 'tab',
  projectKnowledgeAutoMirrorDebounceMs: 'tab',
  projectKnowledgeAutoMirrorMaxConcurrent: 'tab',
  projectKnowledgeAutoMirrorSkipWithinMs: 'tab',
  projectKnowledgeAutoMirrorStartupHint: 'tab',
  crossModelReviewEnabled: 'tab',
  crossModelReviewDailyLimit: 'tab',
  crossModelReviewDepth: 'tab',
  crossModelReviewMaxReviewers: 'tab',
  crossModelReviewProviders: 'tab',
  crossModelReviewTimeout: 'tab',
  crossModelReviewTypes: 'tab',
  // Edited by the review-settings-tab picker, not by a metadata-driven row.
  crossModelReviewModelByProvider: 'bespoke',
  // Edited by the orchestration-settings-tab picker, not by a metadata-driven row.
  loopModelByProvider: 'bespoke',
  crossModelReviewLocalEnabled: 'tab',
  crossModelReviewLocalSelectorId: 'tab',
  crossModelReviewLocalTimeout: 'tab',
  crossModelReviewLocalMaxToolRounds: 'tab',
  providersExcludedFromAutomation: 'tab',
  copilotAccountProfiles: 'bespoke',
  copilotAccountRoutingRules: 'bespoke',
  providerAccountProfiles: 'bespoke',
  providerAccountPools: 'bespoke',
  planQueueRouting: 'bespoke', // Plan Queue page panel
  planQueueQuestionsDestination: 'tab',
  planQueueAccountRules: 'bespoke', // Plan Queue page panel
  planQueueFolderChecklists: 'bespoke', // Plan Queue page panel
  planQueueFolders: 'bespoke', // Plan Queue page panel
  planQueueLinearConnection: 'bespoke', // Plan Queue page Linear section (a later step)
  planQueueLinearFolderLinks: 'bespoke', // Plan Queue page Linear section (a later step)
  planQueueLinearTeams: 'bespoke', // Plan Queue page Linear section (a later step)
  pingPongReviewerProvider: 'tab',
  pingPongMaxRounds: 'tab',
  voiceSttRoutingMode: 'bespoke', // voice tab
  voiceLocalSttEnabled: 'bespoke', // voice tab
  voiceLocalSttWorkerNodeId: 'bespoke', // voice tab
  voiceLocalSttModel: 'bespoke', // voice tab
  voiceLocalSttLanguage: 'bespoke', // voice tab
  voiceThisDeviceSttEndpointUrl: 'bespoke', // voice tab
  voiceThisDeviceSttApiKeyEnv: 'bespoke', // voice tab
  voiceLocalSttMaxSegmentMs: 'bespoke', // voice tab
  workerMode: 'bespoke', // remote-nodes tab
  remoteNodesEnabled: 'bespoke', // remote-nodes tab
  remoteNodesServerPort: 'bespoke', // remote-nodes tab
  remoteNodesServerHost: 'bespoke', // remote-nodes tab
  remoteNodesEnrollmentToken: 'bespoke', // remote-nodes tab
  remoteNodesAutoOffloadBrowser: 'bespoke', // remote-nodes tab
  remoteNodesAutoOffloadAndroid: 'bespoke', // remote-nodes tab
  computers: 'bespoke', // computers page
  preferOtherComputers: 'tab',
  remoteNodesNamespace: 'bespoke', // remote-nodes tab
  remoteNodesRequireTls: 'bespoke', // remote-nodes tab
  remoteNodesTlsMode: 'bespoke', // remote-nodes tab
  remoteNodesTlsCertPath: 'internal',
  remoteNodesTlsKeyPath: 'internal',
  remoteNodesRegisteredNodes: 'internal',
  thinClientWsEnabled: 'internal',
  thinClientWsHost: 'internal',
  thinClientWsPort: 'internal',
  mobileGatewayEnabled: 'internal',
  mobileGatewayPort: 'internal',
  mobileGatewayBindInterface: 'internal',
  mobileGatewayDevices: 'internal',
  mobileGatewayProfiles: 'internal',
  mobileGatewayTlsCertPath: 'bespoke', // mobile tab
  mobileGatewayTlsKeyPath: 'bespoke', // mobile tab
  mobileGatewayApnsKeyP8: 'bespoke', // mobile tab
  mobileGatewayApnsKeyId: 'bespoke', // mobile tab
  mobileGatewayApnsTeamId: 'bespoke', // mobile tab
  mobileGatewayApnsBundleId: 'bespoke', // mobile tab
  mobileGatewayApnsProduction: 'bespoke', // mobile tab
  pauseFeatureEnabled: 'tab',
  pauseOnVpnEnabled: 'tab',
  pauseVpnInterfacePattern: 'tab',
  pauseTreatExistingVpnAsActive: 'tab',
  pauseDetectorDiagnostics: 'tab',
  pauseReachabilityProbeHost: 'tab',
  pauseReachabilityProbeMode: 'tab',
  pauseReachabilityProbeIntervalSec: 'tab',
  pauseAllowPrivateRanges: 'tab',
  mcpCleanupBackupsOnQuit: 'tab',
  mcpDisableProviderBackups: 'tab',
  mcpAllowWorldWritableParent: 'tab',
  graphClientId: 'tab',
  graphAuthority: 'tab',
  graphScopesJson: 'tab',
  graphAgentWritableAccountsJson: 'tab',
  graphAlwaysAllowedChanges: 'bespoke', // approval card and the Microsoft 365 connector row
  rtkEnabled: 'tab',
  rtkBundledOnly: 'tab',
  rtkAutoApproveScope: 'tab',
  notifyOnAgentCompletion: 'tab',
  notifyOnLoopTerminal: 'tab',
  notifyOnNodeDisconnect: 'tab',
  notificationSoundMode: 'tab',
  // Written by dismissing a hint, never edited directly.
  dismissedHints: 'internal',
  notificationCooldownSeconds: 'tab',
  notificationQuietHoursEnabled: 'tab',
  notificationQuietHoursStartHour: 'tab',
  notificationQuietHoursEndHour: 'tab',
  channelToolHeartbeat: 'tab',
  cliUpdatePolicy: 'tab',
  injectRepoMap: 'tab',
  repoMapTokenBudget: 'internal',
  detectDegradedAdapterOutput: 'internal',
  // Two real controls: the Overnight profile row (`OVERNIGHT_PROFILE.values`)
  // and the notification-centre "Turn on auto-interrupt" action (N2).
  toolLoopAutoInterrupt: 'bespoke',
  approvalAdjudicationEnabled: 'internal',
  enableSpawnWorkerOffload: 'internal',
  projectPluginTrust: 'internal',
  // A checkbox on the source-control panel, which is not a settings tab —
  // `source-control-repo-actions.component.ts` `onTogglePrCreation`.
  allowPrCreation: 'bespoke',
  auxiliaryLlmEnabled: 'bespoke', // auxiliary-models tab
  auxiliaryLlmRoutingMode: 'bespoke', // auxiliary-models tab
  auxiliaryLlmAllowRemoteWorkerModels: 'internal',
  auxiliaryLlmUseLocalhostOllama: 'bespoke', // auxiliary-models tab
  auxiliaryLlmDailySpendCapUsd: 'bespoke', // auxiliary-models tab
  auxiliaryLlmEndpointsJson: 'internal',
  auxiliaryLlmSlotsJson: 'bespoke', // auxiliary-models tab
  auxiliaryLlmQuickModel: 'bespoke', // auxiliary-models tab
  auxiliaryLlmQualityModel: 'bespoke', // auxiliary-models tab
  auxiliaryLlmRoutingClassificationEnabled: 'bespoke', // auxiliary-models tab
  localAiGuardDefaultFallbackPolicy: 'tab',
  localAiGuardDailyFallbackBudgetUsd: 'tab',
  localAiGuardConfirmAboveInputTokens: 'tab',
  // S4.2: was 'internal' because it had no UI at all. Now rendered by the
  // routing-matrix table on the Orchestration tab, which selects it by name.
  orchestrationRoutingPolicyJson: 'bespoke',
  reactionsEnabled: 'tab',
  reactionsPollIntervalMs: 'tab',
  // Nested settings group with its own dedicated settings-panel section,
  // like `workerMode` — no per-field metadata entries.
  interSessionMessaging: 'bespoke',
  transcriptVirtualization: 'tab',
  progressNoteDisplay: 'tab',

  // Inherited from `DesktopComputerUseSettings` rather than declared in the
  // `AppSettings` body — which is exactly why the first generated version of
  // this file missed them and the `satisfies` check caught it. All six are
  // owned by the dedicated Computer Use tab (S1.5).
  computerUseEnabled: 'bespoke',
  computerUseAllowedAppsJson: 'bespoke',
  computerUseDeniedAppsJson: 'bespoke',
  computerUseRequireApprovalForInput: 'bespoke',
  computerUseStoreScreenshotsForEscalations: 'bespoke',
  computerUseAutonomyLevel: 'bespoke',
} as const satisfies Record<keyof AppSettings, SettingSurfacing>;

/** Keys with no settings-UI presence at all. */
export function internalSettingKeys(): (keyof AppSettings)[] {
  return (Object.keys(SETTING_SURFACING) as (keyof AppSettings)[])
    .filter((key) => SETTING_SURFACING[key] === 'internal');
}
