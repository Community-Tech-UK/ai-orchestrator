import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../../../shared/types/settings.types';
import { isCheckedChannelOnlySettingKey } from './settings-privileged-keys';
import {
  assertWritableSetting,
  coerceRendererSettingValue,
  coerceWritableSettingValue,
  getSettingsToolPolicy,
} from './settings-control-policy';

/**
 * 2026-12-04: James asked for "any settings" to be changeable through the privileged `aio-mcp settings` command, then
 * for "all of them" (the 21 that had stayed closed). All 34 keys stay closed to the safe `set_setting` / `reset_setting`
 * tools; the command writes and resets each of them and logs it (see orchestrator-settings-tools.spec.ts).
 */
const OPENED = [
  'providerAccountProfiles',
  'providerAccountPools',
  'planQueueRouting',
  'planQueueAccountRules',
  'planQueueFolderChecklists',
  'planQueueLinearConnection',
  'planQueueLinearTeams',
  'planQueueLinearFolderLinks',
  'codexBackupKeepThree',
  'contextEvidenceModeByProvider',
  'localAiGuardDefaultFallbackPolicy',
  'localAiGuardDailyFallbackBudgetUsd',
  'localAiGuardConfirmAboveInputTokens',
] as const satisfies readonly (keyof AppSettings)[];

/** The 21 keys opened on 2026-12-04, after the 13 above. */
const OPENED_LATER = [
  // Control of this Mac's desktop.
  'computerUseEnabled',
  'computerUseAllowedAppsJson',
  'computerUseDeniedAppsJson',
  'computerUseRequireApprovalForInput',
  'computerUseStoreScreenshotsForEscalations',
  'computerUseAutonomyLevel',
  // Sign-in, and which calendars and changes go out without asking.
  'graphClientId',
  'graphAuthority',
  'graphScopesJson',
  'graphAgentWritableAccountsJson',
  'graphAlwaysAllowedChanges',
  // Secrets and credential fills.
  'workspaceSecretsEnabled',
  'workspaceSecretsAllowAgentRequests',
  'browserSecretObservationProtectionEnabled',
  // This Mac's own Chrome, which James's browser rule keeps agents off.
  'browserLocalComputerEnabled',
  // Publishing outside Harness.
  'allowPrCreation',
  // The work-only Copilot licence.
  'providersExcludedFromAutomation',
  'copilotAccountProfiles',
  'copilotAccountRoutingRules',
  // An agent approving its own work, and stopping other sessions.
  'keepSessionsGoing',
  'providerSignalFenceEnabled',
] as const satisfies readonly (keyof AppSettings)[];

describe.each([...OPENED, ...OPENED_LATER])('%s (changeable through the privileged settings command)', (key) => {
  it('stays closed to the safe set_setting and reset_setting tools', () => {
    const policy = getSettingsToolPolicy(key);
    expect(policy.tier).toBe('read-only');
    expect(() => assertWritableSetting(key, policy)).toThrow('read-only');
    expect(() => coerceWritableSettingValue(key, DEFAULT_SETTINGS[key])).toThrow(/read-only/);
  });

  it('still checks every written value against its own schema', () => {
    // A value of the wrong kind for the key: a number where the key holds text, a bare word anywhere else.
    expect(() => coerceRendererSettingValue(key, typeof DEFAULT_SETTINGS[key] === 'string' ? 42 : 'not-a-valid-value')).toThrow();
  });
});

describe('the keys opened on 2026-12-04', () => {
  it('are 13 and 21, with no key in both lists', () => {
    expect(OPENED).toHaveLength(13);
    expect(OPENED_LATER).toHaveLength(21);
    for (const key of OPENED_LATER) expect((OPENED as readonly string[]).includes(key)).toBe(false);
  });
});

describe('the three Linear settings saved only through their checks', () => {
  const CHECKED = ['planQueueLinearConnection', 'planQueueLinearTeams', 'planQueueLinearFolderLinks'] as const;

  it('are the only keys the general write refuses for that reason', () => {
    for (const key of OPENED) expect(isCheckedChannelOnlySettingKey(key), key).toBe(CHECKED.some((checked) => checked === key));
    for (const key of CHECKED) expect(() => coerceRendererSettingValue(key, DEFAULT_SETTINGS[key])).toThrow(/only through its own checked channel/);
  });

  it('reset to an empty list or no connection, which no check would refuse, so a reset cannot store anything unchecked', () => {
    expect(DEFAULT_SETTINGS.planQueueLinearConnection).toBeNull();
    expect(DEFAULT_SETTINGS.planQueueLinearTeams).toEqual([]);
    expect(DEFAULT_SETTINGS.planQueueLinearFolderLinks).toEqual([]);
  });
});
