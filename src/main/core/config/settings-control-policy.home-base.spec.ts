import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SETTINGS_METADATA } from '../../../shared/types/settings.types';
import { ADVANCED_SECTION_DEFINITIONS } from '../../../renderer/app/features/settings/advanced-settings-sections';
import { isPortableSettingKey } from './settings-export';
import {
  assertPrivilegedSettingsCliWritable,
  coerceRendererSettingValue,
  coerceWritableSettingValue,
} from './settings-control-policy';

describe.each(['homeBasePairingEnabled', 'homeBaseOperatorEnabled'] as const)('%s', (key) => {
  it('is off until James turns it on, and an agent cannot turn it on itself', () => {
    expect(DEFAULT_SETTINGS[key]).toBe(false);
    expect(() => coerceWritableSettingValue(key, true)).toThrow(/read-only/);
    expect(() => assertPrivilegedSettingsCliWritable(key)).toThrow(/operator-only/);
    expect(coerceRendererSettingValue(key, true)).toEqual({ key, value: true });
    expect(isPortableSettingKey(key)).toBe(false);
  });

  it('is a plainly worded switch in Settings', () => {
    const entry = SETTINGS_METADATA.find((row) => row.key === key);
    expect(entry).toMatchObject({ type: 'boolean', category: 'advanced' });
    expect(entry?.description).toMatch(/Off by default; only you can change this/);
    expect(ADVANCED_SECTION_DEFINITIONS.some((section) => section.keys.includes(key))).toBe(true);
  });
});
