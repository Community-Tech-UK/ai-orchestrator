import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/types/settings.types';
import { AGENT_POWER_SWITCH_KEYS, PRIVILEGED_CLI_OPERATOR_ONLY_KEYS } from './settings-privileged-keys';
import { assertWritableSetting, getSettingsToolPolicy } from './settings-control-policy';

const KEYS = ['agentSafeRestartEnabled', 'agentSettingProposalsEnabled'] as const;

describe.each(KEYS)('%s', (key) => {
  it('is off by default', () => { expect(DEFAULT_SETTINGS[key]).toBe(false); });
  it('cannot be switched on by an agent through the settings tool or the repair command', () => {
    expect(() => assertWritableSetting(key, getSettingsToolPolicy(key))).toThrow('read-only');
    expect(PRIVILEGED_CLI_OPERATOR_ONLY_KEYS.has(key)).toBe(true);
  });
  it('cannot be the subject of a setting proposal either', () => { expect(AGENT_POWER_SWITCH_KEYS.has(key)).toBe(true); });
});

describe('agent power switches', () => {
  it('are all operator-only', () => {
    for (const key of AGENT_POWER_SWITCH_KEYS) expect(PRIVILEGED_CLI_OPERATOR_ONLY_KEYS.has(key)).toBe(true);
  });
});
