/**
 * `keepSessionsGoing` decides what Harness approves on the user's behalf, so the
 * safe settings tool refuses it: an agent that could raise it would be approving
 * its own work. Since 2026-12-04 the privileged `aio-mcp settings` command writes
 * it when James asks (covered in orchestrator-settings-tools.spec.ts).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/types/settings-defaults';
import {
  coerceRendererSettingValue,
  coerceWritableSettingValue,
  getSettingsToolPolicy,
} from './settings-control-policy';

describe('keepSessionsGoing settings control policy', () => {
  it('ships switched off', () => {
    expect(DEFAULT_SETTINGS.keepSessionsGoing).toBe('off');
  });

  it('is read-only tier with an explicit schema', () => {
    const policy = getSettingsToolPolicy('keepSessionsGoing');
    expect(policy.tier).toBe('read-only');
    expect(policy.schema).toBeDefined();
  });

  it('rejects the safe settings tool', () => {
    expect(() => coerceWritableSettingValue('keepSessionsGoing', 'own-suggestions')).toThrow(/read-only/);
  });

  it.each(['off', 'flag-only', 'planned-work', 'clear-choices', 'own-suggestions'])('accepts %s from the Settings screen', (value) => {
    expect(coerceRendererSettingValue('keepSessionsGoing', value)).toEqual({ key: 'keepSessionsGoing', value });
  });

  it.each([true, 'on', 'everything', 3, null])('rejects %j from the Settings screen', (value) => {
    expect(() => coerceRendererSettingValue('keepSessionsGoing', value)).toThrow();
  });
});
