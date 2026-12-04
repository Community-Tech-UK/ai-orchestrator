/**
 * 2026-10-16: the macOS session signal fence switch.
 *
 * `providerSignalFenceEnabled` lets sessions signal programs outside their own
 * sandbox. An agent that could flip it could kill sibling sessions, so the safe
 * `set_setting` surface refuses it. Since 2026-12-04 the privileged repair command
 * can write it when James asks (covered in orchestrator-settings-tools.spec.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  coerceRendererSettingValue,
  coerceWritableSettingValue,
  getSettingsToolPolicy,
} from './settings-control-policy';
import { SETTINGS_METADATA } from '../../../shared/types/settings.types';
import { tabForSetting } from '../../../shared/types/settings-search-catalog';

const KEY = 'providerSignalFenceEnabled';

describe('provider signal fence setting policy', () => {
  it('keeps the key read-only on the safe set_setting surface', () => {
    expect(getSettingsToolPolicy(KEY).tier).toBe('read-only');
    expect(() => coerceWritableSettingValue(KEY, false)).toThrow(/read-only/);
    expect(() => coerceWritableSettingValue(KEY, true)).toThrow(/read-only/);
  });

  it('surfaces on the Advanced settings tab so search can land on the row', () => {
    const meta = SETTINGS_METADATA.find((entry) => entry.key === KEY);
    expect(meta).toMatchObject({ type: 'boolean', category: 'advanced' });
    expect(meta?.hidden).not.toBe(true);
    expect(tabForSetting(meta!)).toBe('advanced');
  });

  it('accepts a trusted-renderer boolean write', () => {
    expect(coerceRendererSettingValue(KEY, false)).toEqual({ key: KEY, value: false });
    expect(coerceRendererSettingValue(KEY, true)).toEqual({ key: KEY, value: true });
    expect(() => coerceRendererSettingValue(KEY, 'off')).toThrow();
  });
});
