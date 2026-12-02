/**
 * 2026-12-01: which GitHub account an agent may sign in as is closed to the safe `set_setting` surface.
 *
 * `agentDeviceSignInGithubAccount` switches on Harness entering a GitHub device code in his signed-in browser. It was
 * also closed on the privileged repair CLI until 2026-12-02, when James asked for the agent-power switches to be
 * writable there (every write is logged `privileged_set`). It ships empty, which is off.
 */
import { describe, expect, it } from 'vitest';
import {
  assertPrivilegedSettingsCliWritable,
  coerceRendererSettingValue,
  coerceWritableSettingValue,
  getSettingsToolPolicy,
  isPrivilegedSettingsCliWritable,
} from './settings-control-policy';
import { DEFAULT_SETTINGS, SETTINGS_METADATA } from '../../../shared/types/settings.types';
import { tabForSetting } from '../../../shared/types/settings-search-catalog';

const KEY = 'agentDeviceSignInGithubAccount';

describe('device sign-in account setting policy', () => {
  it('ships empty, which is off', () => {
    expect(DEFAULT_SETTINGS[KEY]).toBe('');
  });

  it('is read-only for agents on the safe set_setting surface', () => {
    expect(getSettingsToolPolicy(KEY).tier).toBe('read-only');
    expect(() => coerceWritableSettingValue(KEY, 'octo-user')).toThrow(/read-only/);
  });

  it('is writable through the privileged settings CLI when James asks a session to set it', () => {
    expect(isPrivilegedSettingsCliWritable(KEY)).toBe(true);
    expect(() => assertPrivilegedSettingsCliWritable(KEY)).not.toThrow();
  });

  it('is a plain text setting on the Advanced tab', () => {
    const meta = SETTINGS_METADATA.find((entry) => entry.key === KEY);
    expect(meta).toMatchObject({ type: 'string', category: 'advanced' });
    expect(meta?.hidden).not.toBe(true);
    expect(tabForSetting(meta!)).toBe('advanced');
  });

  it('lets James save a GitHub login name or clear it, and nothing else', () => {
    for (const value of ['', 'octo-user', 'A1', 'a'.repeat(39)]) {
      expect(coerceRendererSettingValue(KEY, value)).toEqual({ key: KEY, value });
    }
    for (const value of ['-leading', 'trailing-', 'has space', 'semi;colon', 'a'.repeat(40), 'https://github.com/x', 42, null]) {
      expect(() => coerceRendererSettingValue(KEY, value)).toThrow();
    }
  });
});
