import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/types/settings.types';
import { AGENT_POWER_SWITCH_KEYS, PRIVILEGED_CLI_OPERATOR_ONLY_KEYS } from './settings-privileged-keys';
import {
  assertPrivilegedSettingsCliWritable,
  assertWritableSetting,
  getSettingsToolPolicy,
  isPrivilegedSettingsCliWritable,
} from './settings-control-policy';

/**
 * 2026-12-02: James asked for the six agent-power switches to be writable through the privileged `aio-mcp settings`
 * command, like `browserPreApproveAgentFolderLogins` (2026-11-18). They stay closed to the safe `set_setting` tool and
 * stay off the proposal cards.
 */
const KEYS = [
  'agentSafeRestartEnabled',
  'agentSettingProposalsEnabled',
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
  it('can be changed through the privileged settings command', () => {
    expect(PRIVILEGED_CLI_OPERATOR_ONLY_KEYS.has(key)).toBe(false);
    expect(isPrivilegedSettingsCliWritable(key)).toBe(true);
    expect(() => assertPrivilegedSettingsCliWritable(key)).not.toThrow();
  });
  it('cannot be the subject of a setting proposal', () => { expect(AGENT_POWER_SWITCH_KEYS.has(key)).toBe(true); });
});

describe('agent power switches', () => {
  it('are exactly the six switches, none of them operator-only', () => {
    expect([...AGENT_POWER_SWITCH_KEYS].sort()).toEqual([...KEYS].sort());
    for (const key of AGENT_POWER_SWITCH_KEYS) expect(PRIVILEGED_CLI_OPERATOR_ONLY_KEYS.has(key)).toBe(false);
  });
});
