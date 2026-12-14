/**
 * Settings the app no longer has. The settings file keeps whatever was once saved, so a removed setting's old value
 * stays in it and the Settings Doctor lists it as "not declared". `SettingsManager` deletes these at startup, after
 * the migrations, which may read one first (`autoAnswerContinueQuestions` feeds `keepSessionsGoing`).
 *
 * When a setting is removed, add its key here. A key must never be both here and in `DEFAULT_SETTINGS`: its saved
 * value would be deleted at every start.
 */
export const RETIRED_SETTING_KEYS: readonly string[] = [
  'defaultCopilotModel', // January 2026
  'contextSpendRecoveryMinOccupancyPercent', // September 2026
  'contextSpendRecoveryBackstopMultiple', // September 2026
  'remoteNodesAutoOffloadGpu', // November 2026
  'autoAnswerContinueQuestions', // November 2026, replaced by keepSessionsGoing
  'residentClaudeSession', // November 2026
  'agentSettingProposalsEnabled', // December 2026
  'enableSpawnWorkerOffload', // December 2026, with the Gemini CLI provider
];
