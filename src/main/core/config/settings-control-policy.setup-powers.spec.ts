import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/types/settings.types';
import { assertWritableSetting, getSettingsToolPolicy } from './settings-control-policy';

/**
 * 2026-12-02: James asked for the agent-power switches to be writable through the privileged `aio-mcp settings`
 * command. They stay closed to the safe `set_setting` tool. (The `agentSettingProposalsEnabled` switch was removed on
 * 2026-12-04 with setting proposals.)
 */
const KEYS = [
  'agentSafeRestartEnabled',
  'agentAdminActionsEnabled',
  'agentDeviceSignInGithubAccount',
  'homeBasePairingEnabled',
  'homeBaseOperatorEnabled',
] as const;

describe.each(KEYS)('%s', (key) => {
  it('is off by default', () => { expect(DEFAULT_SETTINGS[key]).toBe(typeof DEFAULT_SETTINGS[key] === 'string' ? '' : false); });
  it('cannot be switched on through the safe settings tool', () => {
    expect(() => assertWritableSetting(key, getSettingsToolPolicy(key))).toThrow('read-only');
  });
});
