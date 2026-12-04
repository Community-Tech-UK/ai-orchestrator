import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../../../shared/types/settings.types';
import { PRIVILEGED_CLI_OPERATOR_ONLY_KEYS } from './settings-privileged-keys';
import {
  assertPrivilegedSettingsCliWritable,
  assertWritableSetting,
  coerceRendererSettingValue,
  coerceWritableSettingValue,
  getSettingsToolPolicy,
  isCheckedChannelOnlySettingKey,
  isPrivilegedSettingsCliWritable,
} from './settings-control-policy';

/**
 * 2026-12-04: James asked for "any settings" to be changeable through the privileged `aio-mcp settings` command. Thirteen
 * keys with no reason beyond "James decides" were opened; the 21 whose reason is a real boundary stay closed. The opened
 * keys stay closed to the safe `set_setting` / `reset_setting` tools, and every write is logged (see
 * orchestrator-settings-tools.spec.ts).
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

const STILL_CLOSED = [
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

describe.each(OPENED)('%s (opened to the settings command on 2026-12-04)', (key) => {
  it('can be changed through the privileged settings command', () => {
    expect(PRIVILEGED_CLI_OPERATOR_ONLY_KEYS.has(key)).toBe(false);
    expect(isPrivilegedSettingsCliWritable(key)).toBe(true);
    expect(() => assertPrivilegedSettingsCliWritable(key)).not.toThrow();
  });

  it('stays closed to the safe set_setting and reset_setting tools', () => {
    const policy = getSettingsToolPolicy(key);
    expect(policy.tier).toBe('read-only');
    expect(() => assertWritableSetting(key, policy)).toThrow('read-only');
    expect(() => coerceWritableSettingValue(key, DEFAULT_SETTINGS[key])).toThrow(/read-only/);
  });

  it('still checks every written value against its own schema', () => {
    // A value of the wrong kind for the key: a bare word where the key holds a list, object, flag or number.
    expect(() => coerceRendererSettingValue(key, 'not-a-valid-value')).toThrow();
  });
});

describe('the settings still closed to the privileged settings command', () => {
  it.each(STILL_CLOSED)('%s is refused with the operator-only message', (key) => {
    expect(PRIVILEGED_CLI_OPERATOR_ONLY_KEYS.has(key)).toBe(true);
    expect(isPrivilegedSettingsCliWritable(key)).toBe(false);
    expect(() => assertPrivilegedSettingsCliWritable(key)).toThrow(/operator-only/);
  });

  it('are exactly these 21, and none of the 13 opened keys is among them', () => {
    expect(STILL_CLOSED).toHaveLength(21);
    expect([...PRIVILEGED_CLI_OPERATOR_ONLY_KEYS].sort()).toEqual([...STILL_CLOSED].sort());
    for (const key of OPENED) expect(PRIVILEGED_CLI_OPERATOR_ONLY_KEYS.has(key)).toBe(false);
  });
});

describe('the two Linear lists saved only through their checks', () => {
  const CHECKED = ['planQueueLinearTeams', 'planQueueLinearFolderLinks'] as const;

  it('are the only keys the general write refuses for that reason', () => {
    for (const key of OPENED) expect(isCheckedChannelOnlySettingKey(key), key).toBe(CHECKED.some((checked) => checked === key));
    for (const key of CHECKED) expect(() => coerceRendererSettingValue(key, [])).toThrow(/only through its own checked channel/);
  });

  it('reset to an empty list, which no check would refuse, so a reset cannot store anything unchecked', () => {
    for (const key of CHECKED) expect(DEFAULT_SETTINGS[key]).toEqual([]);
  });
});
