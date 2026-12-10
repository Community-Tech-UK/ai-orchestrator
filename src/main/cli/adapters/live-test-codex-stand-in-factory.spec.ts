import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const liveTest = vi.hoisted(() => ({ on: false }));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.on,
  harnessLiveTestDataPath: () => null,
}));
// A signed-in pool exists: an ordinary Codex spawn without a route must be refused, a stand-in one must not need one.
vi.mock('../../providers/account-pool/provider-account-store', () => ({
  isAccountPoolActive: () => true,
  getProviderAccountStore: () => ({ hasNonLegacyProfiles: () => true, getPoolPolicy: () => ({ continuation: 'replay' }), listProfiles: () => [] }),
}));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

import { createCliAdapter } from './adapter-factory';
import { CodexAppServerAdapter } from './codex-app-server-adapter';
import { CODEX_STRIPPED_AUTH_ENV_VARS } from './adapter-spawn-helpers';
import { _resetLiveTestCodexStandInFoldersForTesting, claimLiveTestCodexStandInFolder } from './live-test-codex-stand-in';

const FOLDER = '/tmp/aio-lt-codex-stand-in-factory-spec/codex-stand-in-a';
const configOf = (adapter: unknown) => (adapter as { cliConfig: { configOverrides?: string[]; authSourceDir?: string; envRemove?: string[] } }).cliConfig;

describe('createCliAdapter for a live-test Codex stand-in session', () => {
  beforeEach(() => {
    _resetLiveTestCodexStandInFoldersForTesting();
    liveTest.on = true;
    claimLiveTestCodexStandInFolder(FOLDER, 45678);
  });
  afterEach(() => {
    liveTest.on = false;
    _resetLiveTestCodexStandInFoldersForTesting();
  });

  it('points Codex at the loopback provider on every spawn, with no account and no sign-in', () => {
    for (let spawn = 0; spawn < 2; spawn++) {
      // No account route is attached, though the pool is active.
      const adapter = createCliAdapter('codex', { workingDirectory: FOLDER, instanceId: 'inst-1' });
      expect(adapter).toBeInstanceOf(CodexAppServerAdapter);
      const config = configOf(adapter);
      expect(config.configOverrides?.join('\n')).toContain('base_url="http://127.0.0.1:45678/v1"');
      expect(config.authSourceDir).toBe(`${FOLDER}/.no-sign-in`);
      expect(config.envRemove).toEqual([...CODEX_STRIPPED_AUTH_ENV_VARS]);
    }
  });

  it('refuses any other provider or a remote placement rather than starting a real session', () => {
    const options = { workingDirectory: FOLDER, instanceId: 'inst-1' };
    expect(() => createCliAdapter('claude', options)).toThrow('runs locally as a Codex session');
    expect(() => createCliAdapter('opencode', options)).toThrow('runs locally as a Codex session');
    expect(() => createCliAdapter('codex', options, { type: 'remote', nodeId: 'node-1' })).toThrow('runs locally as a Codex session');
  });

  it('is not used in an app that is not a live-test copy, even for a claimed folder', () => {
    liveTest.on = false;
    // An ordinary spawn on an active pool is refused for lack of a route: the stand-in did not bypass it.
    expect(() => createCliAdapter('codex', { workingDirectory: FOLDER, instanceId: 'inst-1' })).toThrow('without a resolved account profile');
  });

  it('is not used for a folder that was never claimed', () => {
    expect(() => createCliAdapter('codex', { workingDirectory: '/tmp/somewhere-else', instanceId: 'inst-2' })).toThrow('without a resolved account profile');
  });
});
