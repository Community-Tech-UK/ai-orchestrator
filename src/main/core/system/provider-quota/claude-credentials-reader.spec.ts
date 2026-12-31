import { describe, it, expect, vi } from 'vitest';
import {
  ClaudeCredentialsReader,
  type SecurityExec,
  type CredentialsFileReader,
} from './claude-credentials-reader';

const FUTURE = Date.now() + 60 * 60 * 1000;
const PAST = Date.now() - 60 * 1000;

function payload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    claudeAiOauth: {
      accessToken: 'sk-ant-oat01-test',
      refreshToken: 'sk-ant-ort01-secret',
      expiresAt: FUTURE,
      scopes: ['user:inference'],
      subscriptionType: 'max',
      ...overrides,
    },
  });
}

function keychainExec(result: { stdout?: string; exitCode?: number; throws?: Error }): SecurityExec {
  return async () => {
    if (result.throws) throw result.throws;
    return { stdout: result.stdout ?? '', stderr: '', exitCode: result.exitCode ?? 0 };
  };
}

function readerOpts(overrides: ConstructorParameters<typeof ClaudeCredentialsReader>[0] = {}) {
  return overrides;
}

describe('ClaudeCredentialsReader', () => {
  describe('macOS keychain', () => {
    it('reads and parses a valid keychain credential', async () => {
      const reader = new ClaudeCredentialsReader(readerOpts({
        platform: 'darwin',
        securityExec: keychainExec({ stdout: payload() }),
      }));
      const { credential, reason } = await reader.read();
      expect(reason).toBeUndefined();
      expect(credential).not.toBeNull();
      expect(credential!.accessToken).toBe('sk-ant-oat01-test');
      expect(credential!.subscriptionType).toBe('max');
      expect(credential!.expiresAt).toBe(FUTURE);
    });

    it('passes the read-only find-generic-password args', async () => {
      const calls: string[][] = [];
      const reader = new ClaudeCredentialsReader(readerOpts({
        platform: 'darwin',
        securityExec: async (args) => {
          calls.push(args);
          return { stdout: payload(), stderr: '', exitCode: 0 };
        },
      }));
      await reader.read();
      expect(calls[0]).toEqual([
        'find-generic-password',
        '-s',
        'Claude Code-credentials',
        '-w',
      ]);
    });

    it('falls back to the credentials file on a keychain miss', async () => {
      const reader = new ClaudeCredentialsReader(readerOpts({
        platform: 'darwin',
        homeDir: '/Users/test',
        securityExec: keychainExec({ exitCode: 44 }), // 44 = item not found
        readFile: async (p) => {
          expect(p).toBe('/Users/test/.claude/.credentials.json');
          return payload();
        },
      }));
      const { credential } = await reader.read();
      expect(credential!.accessToken).toBe('sk-ant-oat01-test');
    });
  });

  describe('non-macOS file fallback', () => {
    it('reads the credentials file on linux', async () => {
      const reader = new ClaudeCredentialsReader(readerOpts({
        platform: 'linux',
        homeDir: '/home/test',
        readFile: async (p) => {
          expect(p).toBe('/home/test/.claude/.credentials.json');
          return payload();
        },
      }));
      const { credential } = await reader.read();
      expect(credential!.accessToken).toBe('sk-ant-oat01-test');
    });

    it('returns not-found when the file is absent', async () => {
      const enoent: CredentialsFileReader = async () => {
        throw Object.assign(new Error('no file'), { code: 'ENOENT' });
      };
      const reader = new ClaudeCredentialsReader(readerOpts({ platform: 'linux', readFile: enoent }));
      const { credential, reason } = await reader.read();
      expect(credential).toBeNull();
      expect(reason).toBe('not-found');
    });
  });

  describe('expired credentials', () => {
    it('does not launch a refresh for an expired access token', async () => {
      let reads = 0;
      const reader = new ClaudeCredentialsReader({
        platform: 'darwin',
        securityExec: async () => {
          reads += 1;
          return { stdout: payload({ expiresAt: PAST }), stderr: '', exitCode: 0 };
        },
      });

      const { credential, reason } = await reader.read();

      expect(credential).toBeNull();
      expect(reason).toBe('expired');
      expect(reads).toBe(1);
    });

    it('does not launch a refresh inside the expiry-skew window', async () => {
      const almostExpired = Date.now() + 30_000;
      let reads = 0;
      const reader = new ClaudeCredentialsReader({
        platform: 'darwin',
        securityExec: async () => {
          reads += 1;
          return { stdout: payload({ expiresAt: almostExpired }), stderr: '', exitCode: 0 };
        },
      });

      const { credential, reason } = await reader.read();
      expect(credential).toBeNull();
      expect(reason).toBe('expired');
      expect(reads).toBe(1);
    });

    it('accepts a token with no expiry field', async () => {
      const reader = new ClaudeCredentialsReader(readerOpts({
        platform: 'darwin',
        securityExec: keychainExec({ stdout: payload({ expiresAt: undefined }) }),
      }));
      const { credential } = await reader.read();
      expect(credential!.expiresAt).toBe(0);
    });
  });

  describe('malformed payloads', () => {
    it('returns malformed on invalid JSON', async () => {
      const reader = new ClaudeCredentialsReader(readerOpts({
        platform: 'darwin',
        securityExec: keychainExec({ stdout: 'not json' }),
      }));
      const { credential, reason } = await reader.read();
      expect(credential).toBeNull();
      expect(reason).toBe('malformed');
    });

    it('returns malformed when accessToken is missing', async () => {
      const reader = new ClaudeCredentialsReader(readerOpts({
        platform: 'darwin',
        securityExec: keychainExec({ stdout: JSON.stringify({ claudeAiOauth: {} }) }),
      }));
      const { reason } = await reader.read();
      expect(reason).toBe('malformed');
    });

    it('returns not-found when Claude Code blanked the tokens after a rejected refresh', async () => {
      const reader = new ClaudeCredentialsReader(readerOpts({
        platform: 'darwin',
        securityExec: keychainExec({ stdout: payload({ accessToken: '', refreshToken: '' }) }),
      }));
      const { credential, reason } = await reader.read();
      expect(credential).toBeNull();
      expect(reason).toBe('not-found');
    });
  });

  describe('checkFolder (a live-test copy\'s borrowed sign-in folder)', () => {
    const refused = () => new Error('The Claude sign-in folder is no longer a folder of this user\'s where it was.');

    it('checks right before the Keychain and again before the file, and opens no file once the folder changed meanwhile', async () => {
      let changed = false;
      const checkFolder = vi.fn(() => { if (changed) throw refused(); });
      const readFile = vi.fn(async (_file: string) => payload());
      const reader = new ClaudeCredentialsReader({
        platform: 'darwin',
        configDir: '/profiles/shared',
        checkFolder,
        securityExec: async () => { changed = true; return { stdout: '', stderr: '', exitCode: 44 }; },
        readFile,
      });
      await expect(reader.read()).rejects.toThrow(/no longer a folder/);
      await expect(reader.readStoredLogin()).rejects.toThrow(/no longer a folder/);
      expect(readFile).not.toHaveBeenCalled();
    });

    it('reads the file after a Keychain miss while the folder stays', async () => {
      const checkFolder = vi.fn();
      const readFile = vi.fn(async (_file: string) => payload());
      const reader = new ClaudeCredentialsReader({
        platform: 'darwin', configDir: '/profiles/shared', checkFolder, securityExec: keychainExec({ exitCode: 44 }), readFile,
      });
      expect((await reader.read()).credential?.accessToken).toBe('sk-ant-oat01-test');
      expect(checkFolder).toHaveBeenCalledTimes(2);
      expect(readFile).toHaveBeenCalledWith('/profiles/shared/.credentials.json');
    });

    it('asks nothing of the Keychain once the folder is refused, and checks before the file where there is no Keychain', async () => {
      const securityExec = vi.fn(keychainExec({ stdout: payload() }));
      await expect(new ClaudeCredentialsReader({ platform: 'darwin', configDir: '/profiles/shared', checkFolder: () => { throw refused(); }, securityExec })
        .read()).rejects.toThrow(/no longer a folder/);
      expect(securityExec).not.toHaveBeenCalled();
      const readFile = vi.fn(async (_file: string) => payload());
      await expect(new ClaudeCredentialsReader({ platform: 'linux', configDir: '/profiles/shared', checkFolder: () => { throw refused(); }, readFile })
        .readStoredLogin()).rejects.toThrow(/no longer a folder/);
      expect(readFile).not.toHaveBeenCalled();
    });
  });

  describe('readStoredLogin (hardened hand-in)', () => {
    it('returns the stored login even when expired, without the refresh token itself', async () => {
      const reader = new ClaudeCredentialsReader({
        platform: 'darwin',
        securityExec: keychainExec({ stdout: payload({ expiresAt: PAST, rateLimitTier: 'default_claude_max_20x' }) }),
      });

      const login = await reader.readStoredLogin();

      expect(login).toEqual({
        accessToken: 'sk-ant-oat01-test',
        expiresAt: PAST,
        scopes: ['user:inference'],
        subscriptionType: 'max',
        rateLimitTier: 'default_claude_max_20x',
        hasRefreshToken: true,
      });
      expect(JSON.stringify(login)).not.toContain('sk-ant-ort01-secret');
    });

    it('reads the profile item keyed on the config dir', async () => {
      const calls: string[][] = [];
      const reader = new ClaudeCredentialsReader({
        platform: 'darwin',
        configDir: '/profiles/comtech',
        securityExec: async (args) => {
          calls.push(args);
          return { stdout: payload(), stderr: '', exitCode: 0 };
        },
      });

      await reader.readStoredLogin();

      expect(calls[0]?.[2]).toMatch(/^Claude Code-credentials-[0-9a-f]{8}$/);
    });

    it('returns null for a login Claude Code blanked after a rejected refresh', async () => {
      const reader = new ClaudeCredentialsReader({
        platform: 'darwin',
        securityExec: keychainExec({ stdout: payload({ accessToken: '', refreshToken: '', expiresAt: 0 }) }),
      });

      await expect(reader.readStoredLogin()).resolves.toBeNull();
    });

    it('reports a missing refresh token', async () => {
      const reader = new ClaudeCredentialsReader({
        platform: 'darwin',
        securityExec: keychainExec({ stdout: payload({ refreshToken: null }) }),
      });

      await expect(reader.readStoredLogin()).resolves.toMatchObject({ hasRefreshToken: false });
    });

    it('returns null for unparseable or missing payloads', async () => {
      const garbled = new ClaudeCredentialsReader({ platform: 'darwin', securityExec: keychainExec({ stdout: 'not json' }) });
      const enoent: CredentialsFileReader = async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
      const missing = new ClaudeCredentialsReader({ platform: 'darwin', securityExec: keychainExec({ exitCode: 44 }), readFile: enoent });

      await expect(garbled.readStoredLogin()).resolves.toBeNull();
      await expect(missing.readStoredLogin()).resolves.toBeNull();
    });
  });
});
