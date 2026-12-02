/**
 * 2026-12-01: which GitHub account an agent may sign in as is James-only.
 *
 * `agentDeviceSignInGithubAccount` switches on Harness entering a GitHub device code in his signed-in browser. An agent
 * that could write it could choose the account, so it is closed on the safe `set_setting` surface and on the
 * privileged repair CLI. It ships empty, which is off.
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

  it('refuses the privileged settings CLI so an agent cannot choose its own account', () => {
    expect(isPrivilegedSettingsCliWritable(KEY)).toBe(false);
    expect(() => assertPrivilegedSettingsCliWritable(KEY)).toThrow(/operator-only/);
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
