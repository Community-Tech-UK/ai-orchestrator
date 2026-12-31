import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const logCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({
    info: (...args: unknown[]) => logCalls.push(args),
    warn: (...args: unknown[]) => logCalls.push(args),
    debug: (...args: unknown[]) => logCalls.push(args),
    error: (...args: unknown[]) => logCalls.push(args),
  }),
}));

import { setClaudeTokenSource } from '../../providers/account-pool/claude-token-source';
import {
  CLAUDE_REFRESH_WINDOW_MS,
  _resetClaudeHardenedLoginForTesting,
  buildHandedInLoginEnv,
  prepareHandedInClaudeLoginEnv,
  prepareHardenedClaudeLoginEnv,
  type HardenedLoginDeps,
} from './claude-hardened-login';
import { ClaudeCredentialsReader, type StoredClaudeLogin } from '../../core/system/provider-quota/claude-credentials-reader';

const NOW = 1_800_000_000_000;
const TOKEN = 'test-access-token-placeholder';

function login(overrides: Partial<StoredClaudeLogin> = {}): StoredClaudeLogin {
  return {
    accessToken: TOKEN,
    expiresAt: NOW + 4 * 60 * 60_000,
    scopes: ['user:inference', 'user:profile'],
    subscriptionType: 'max',
    rateLimitTier: 'default_claude_max_20x',
    hasRefreshToken: true,
    ...overrides,
  };
}

/** Stored logins in turn, read as the real reader does: the folder check first, then the read (`reads` counts those). */
function deps(stored: (StoredClaudeLogin | null)[], refresh: Mock<HardenedLoginDeps['refreshOutsideJail']> = vi.fn(async () => undefined)): HardenedLoginDeps & {
  readStoredLogin: Mock<HardenedLoginDeps['readStoredLogin']>;
  refreshOutsideJail: typeof refresh;
  reads: () => number;
} {
  const queue = [...stored];
  let reads = 0;
  return {
    readStoredLogin: vi.fn(async (_configDir: string | undefined, checkFolder: () => void) => {
      checkFolder();
      reads += 1;
      return (queue.length > 1 ? queue.shift() : queue[0]) ?? null;
    }),
    refreshOutsideJail: refresh,
    now: () => NOW,
    reads: () => reads,
  };
}

describe('claude hardened login hand-in', () => {
  beforeEach(() => {
    logCalls.length = 0;
    _resetClaudeHardenedLoginForTesting();
  });

  it('builds Claude Code\'s host-supplied login variables, without a refresh token', () => {
    expect(buildHandedInLoginEnv(login())).toEqual({
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
      CLAUDE_CODE_OAUTH_SCOPES: 'user:inference user:profile',
      CLAUDE_CODE_SUBSCRIPTION_TYPE: 'max',
      CLAUDE_CODE_RATE_LIMIT_TIER: 'default_claude_max_20x',
    });
    expect(buildHandedInLoginEnv(login({ scopes: [], subscriptionType: undefined, rateLimitTier: undefined })))
      .toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
  });

  it('hands in a token with time left without refreshing it', async () => {
    const d = deps([login()]);

    await expect(prepareHardenedClaudeLoginEnv('/profiles/comtech', d)).resolves.toMatchObject({
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
    });

    expect(d.readStoredLogin).toHaveBeenCalledWith('/profiles/comtech', expect.any(Function));
    expect(d.refreshOutsideJail).not.toHaveBeenCalled();
  });

  it('refreshes outside the jail first when the token is inside Claude Code\'s refresh window', async () => {
    const fresh = login({ accessToken: 'fresh-token-placeholder', expiresAt: NOW + 8 * 60 * 60_000 });
    const d = deps([login({ expiresAt: NOW + CLAUDE_REFRESH_WINDOW_MS - 1 }), fresh]);

    const env = await prepareHardenedClaudeLoginEnv(undefined, d);

    expect(d.refreshOutsideJail).toHaveBeenCalledTimes(1);
    expect(d.refreshOutsideJail).toHaveBeenCalledWith(undefined);
    expect(env?.['CLAUDE_CODE_OAUTH_TOKEN']).toBe('fresh-token-placeholder');
  });

  it('refreshes an already expired token too', async () => {
    const d = deps([login({ expiresAt: NOW - 60_000 }), login({ accessToken: 'fresh-token-placeholder' })]);

    const env = await prepareHardenedClaudeLoginEnv(undefined, d);

    expect(d.refreshOutsideJail).toHaveBeenCalledTimes(1);
    expect(env?.['CLAUDE_CODE_OAUTH_TOKEN']).toBe('fresh-token-placeholder');
  });

  it('shares one refresh between hardened sessions starting at once on the same account', async () => {
    let release!: () => void;
    const refresh = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const d = deps([login({ expiresAt: NOW + 1_000 })], refresh);

    const first = prepareHardenedClaudeLoginEnv('/profiles/comtech', d);
    const second = prepareHardenedClaudeLoginEnv('/profiles/comtech', d);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    release();
    await Promise.all([first, second]);

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('still hands in the stored token when the refresh fails, so the jail never refreshes itself', async () => {
    const refresh = vi.fn(async () => { throw new Error('network down'); });
    const d = deps([login({ expiresAt: NOW + 1_000 })], refresh);

    await expect(prepareHardenedClaudeLoginEnv(undefined, d)).resolves.toMatchObject({
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
    });
  });

  it('does not try to refresh a login that has no refresh token', async () => {
    const d = deps([login({ expiresAt: NOW - 1, hasRefreshToken: false })]);

    await prepareHardenedClaudeLoginEnv(undefined, d);

    expect(d.refreshOutsideJail).not.toHaveBeenCalled();
  });

  it('hands in nothing when no login is stored', async () => {
    await expect(prepareHardenedClaudeLoginEnv(undefined, deps([null]))).resolves.toBeNull();
  });

  it('returns null rather than throwing when the store cannot be read', async () => {
    const d = deps([login()]);
    d.readStoredLogin.mockRejectedValueOnce(new Error('security exited 51'));

    await expect(prepareHardenedClaudeLoginEnv(undefined, d)).resolves.toBeNull();
  });

  describe('with a folder check (a live-test copy\'s borrowed sign-in)', () => {
    /** Passes `passes` times, then refuses, as a folder replaced part-way through would. */
    function checkFolder(passes: number) {
      let calls = 0;
      return vi.fn(() => {
        calls += 1;
        if (calls > passes) throw new Error('The Claude sign-in folder is no longer a folder of this user\'s where it was.');
      });
    }
    const expiring = () => login({ expiresAt: NOW + 1_000 });

    it('reads nothing once the folder is refused', async () => {
      const d = deps([login()]);
      await expect(prepareHardenedClaudeLoginEnv('/profiles/shared', d, checkFolder(0))).resolves.toBeNull();
      expect(d.reads()).toBe(0);
    });

    it('starts no refresh and reads nothing more once the folder changes during the first read', async () => {
      const d = deps([expiring(), login()]);
      const check = checkFolder(1);
      await expect(prepareHardenedClaudeLoginEnv('/profiles/shared', d, check)).resolves.toBeNull();
      expect(d.reads()).toBe(1);
      expect(d.refreshOutsideJail).not.toHaveBeenCalled();
      expect(check).toHaveBeenCalledTimes(2);
    });

    it('does not read the refreshed login once the folder changes during the refresh', async () => {
      const d = deps([expiring(), login()]);
      await expect(prepareHardenedClaudeLoginEnv('/profiles/shared', d, checkFolder(2))).resolves.toBeNull();
      expect(d.refreshOutsideJail).toHaveBeenCalledTimes(1);
      expect(d.reads()).toBe(1);
    });

    it('with the real reader, opens no credentials file once the folder changes during a Keychain miss', async () => {
      let changed = false;
      const check = vi.fn(() => {
        if (changed) throw new Error('The Claude sign-in folder is no longer a folder of this user\'s where it was.');
      });
      const readFile = vi.fn(async (_file: string): Promise<string> => JSON.stringify({ claudeAiOauth: { accessToken: TOKEN } }));
      const real: HardenedLoginDeps = {
        ...deps([]),
        readStoredLogin: (configDir, checkFolder) => new ClaudeCredentialsReader({
          platform: 'darwin',
          ...(configDir === undefined ? {} : { configDir }),
          checkFolder,
          // The folder is replaced while the Keychain is asked, and the Keychain has no item.
          securityExec: async () => { changed = true; return { stdout: '', stderr: '', exitCode: 44 }; },
          readFile,
        }).readStoredLogin(),
      };
      await expect(prepareHardenedClaudeLoginEnv('/profiles/shared', real, check)).resolves.toBeNull();
      expect(check).toHaveBeenCalledTimes(2);
      expect(readFile).not.toHaveBeenCalled();
    });

    it('checks before each read and the refresh, and hands in the refreshed login while the folder stays', async () => {
      const fresh = login({ accessToken: 'fresh-token-placeholder', expiresAt: NOW + 8 * 60 * 60_000 });
      const d = deps([expiring(), fresh]);
      const check = checkFolder(3);
      await expect(prepareHardenedClaudeLoginEnv('/profiles/shared', d, check)).resolves.toMatchObject({
        CLAUDE_CODE_OAUTH_TOKEN: 'fresh-token-placeholder',
      });
      expect(check).toHaveBeenCalledTimes(3);
    });

    it('is passed on for a hardened session that keeps its stored login', async () => {
      setClaudeTokenSource(null);
      const check = checkFolder(0);
      await expect(prepareHandedInClaudeLoginEnv({ configDir: '/profiles/shared', profileId: 'ltshared--work', hardened: true, checkFolder: check }))
        .resolves.toBeNull();
      expect(check).toHaveBeenCalledTimes(1);
    });
  });

  it('never writes the token to the log', async () => {
    await prepareHardenedClaudeLoginEnv(undefined, deps([login({ expiresAt: NOW + 1_000 }), login()]));

    expect(logCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(logCalls)).not.toContain(TOKEN);
  });
});

describe('claude one-year token hand-in', () => {
  const ONE_YEAR = 'sk-ant-oat01-placeholderplaceholderplaceholder';

  beforeEach(() => {
    logCalls.length = 0;
    _resetClaudeHardenedLoginForTesting();
    setClaudeTokenSource(null);
  });

  it('hands in only the token for a switched-over account, on any session, and reads no stored login', async () => {
    setClaudeTokenSource(async (profileId) => (profileId === 'max-a-1a2b' ? ONE_YEAR : null));
    for (const hardened of [true, false]) {
      expect(await prepareHandedInClaudeLoginEnv({ configDir: '/profiles/max-a-1a2b', profileId: 'max-a-1a2b', hardened }))
        .toEqual({ CLAUDE_CODE_OAUTH_TOKEN: ONE_YEAR });
    }
    expect(JSON.stringify(logCalls)).not.toContain(ONE_YEAR);
  });

  it('leaves an account that is not switched over to its own login, hardened or not', async () => {
    setClaudeTokenSource(async () => null);
    expect(await prepareHandedInClaudeLoginEnv({ configDir: '/profiles/max-a-1a2b', profileId: 'max-a-1a2b', hardened: false })).toBeNull();
  });

  it('keeps starting when the source fails', async () => {
    setClaudeTokenSource(async () => { throw new Error('vault locked'); });
    expect(await prepareHandedInClaudeLoginEnv({ configDir: undefined, profileId: 'max-a-1a2b', hardened: false })).toBeNull();
  });

  it('ignores a token for a session with no named account', async () => {
    setClaudeTokenSource(async () => ONE_YEAR);
    expect(await prepareHandedInClaudeLoginEnv({ configDir: undefined, profileId: undefined, hardened: false })).toBeNull();
  });
});
