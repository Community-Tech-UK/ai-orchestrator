import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SETTINGS_METADATA } from '../../../shared/types/settings.types';
import { ADVANCED_SECTION_DEFINITIONS } from '../../../renderer/app/features/settings/advanced-settings-sections';
import { SETTING_SURFACING } from '../../../shared/types/settings-surfacing';
import { isPortableSettingKey } from './settings-export';
import {
  assertPrivilegedSettingsCliWritable,
  coerceRendererSettingValue,
  coerceWritableSettingValue,
} from './settings-control-policy';

const KEY = 'agentAdminActionsEnabled';

describe('agent administrator actions', () => {
  it('stays off until James turns it on; an agent can switch it only through the settings command', () => {
    expect(DEFAULT_SETTINGS.agentAdminActionsEnabled).toBe(false);
    expect(() => coerceWritableSettingValue(KEY, true)).toThrow(/read-only/);
    expect(() => assertPrivilegedSettingsCliWritable(KEY)).not.toThrow();
    expect(coerceRendererSettingValue(KEY, true)).toEqual({ key: KEY, value: true });
    expect(isPortableSettingKey(KEY)).toBe(false);
  });

  it('shows the choice in Settings, plainly worded, in the Security group', () => {
    expect(SETTINGS_METADATA.find(entry => entry.key === KEY)).toMatchObject({
      type: 'boolean', category: 'advanced',
    });
    expect(ADVANCED_SECTION_DEFINITIONS.find(section => section.keys.includes(KEY))).toMatchObject({ group: 'security', dangerous: true });
    expect(SETTING_SURFACING[KEY]).toBe('tab');
  });
});
