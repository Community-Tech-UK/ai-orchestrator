import { describe, expect, it } from 'vitest';
import { coerceRendererSettingValue, coerceWritableSettingValue, getSettingsToolPolicy } from './settings-control-policy';

const GRAPH_KEYS = [
  'graphClientId',
  'graphAuthority',
  'graphScopesJson',
  'graphAgentWritableAccountsJson',
  'graphAlwaysAllowedChanges',
] as const;

describe('Microsoft Graph settings control policy', () => {
  it.each(GRAPH_KEYS)('keeps %s closed to the safe settings tool', (key) => {
    expect(getSettingsToolPolicy(key).tier).toBe('read-only');
    expect(() => coerceWritableSettingValue(key, key === 'graphAlwaysAllowedChanges' ? {} : 'x')).toThrow(/read-only/);
  });

  it('writes the "Always allow" map through a real schema, so the command can set and clear it', () => {
    const value = { 'james@example.test': ['graph_mail_send'] };
    expect(coerceRendererSettingValue('graphAlwaysAllowedChanges', value)).toEqual({ key: 'graphAlwaysAllowedChanges', value });
    expect(coerceRendererSettingValue('graphAlwaysAllowedChanges', {})).toEqual({ key: 'graphAlwaysAllowedChanges', value: {} });
  });

  it.each([null, [], 'x', { a: 'graph_mail_send' }, { a: [1] }])('refuses %j for the "Always allow" map', (value) => {
    expect(() => coerceRendererSettingValue('graphAlwaysAllowedChanges', value)).toThrow();
  });
});
