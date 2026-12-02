import { describe, expect, it, vi } from 'vitest';
import { HOME_BASE_CLI_METHODS, defaultHarnessDataDir, runHomeBaseCli } from './home-base-cli';

function run(argv: string[], result: unknown = {}) {
  const out: string[] = [];
  const call = vi.fn(async () => result);
  const requestCode = vi.fn(async () => ({ baseUrl: 'http://100.64.0.9:4879', pairingToken: 'one-time-code', expiresAt: 1_900_000_000_000 }));
  const promise = runHomeBaseCli(argv, { client: { call }, stdout: (text) => out.push(text), requestCode, env: { AIO_USER_DATA_PATH: '/data/harness' } });
  return { promise, out, call, requestCode };
}

describe('aio-mcp home-base', () => {
  it('prints help', async () => {
    const { promise, out } = run(['--help']);
    await promise;
    expect(out.join('')).toContain('pair --name');
  });

  it('sends pair with the name, address and code, and never prints the code back', async () => {
    const { promise, out, call } = run(['pair', '--name', 'test-mac', '--url', 'https://h:4879', '--code', 'one-time-code'], { name: 'test-mac' });
    await promise;
    expect(call).toHaveBeenCalledWith(HOME_BASE_CLI_METHODS.pair, { name: 'test-mac', baseUrl: 'https://h:4879', code: 'one-time-code' });
    expect(out.join('')).toBe('Paired with test-mac.\n');
  });

  it('starts a session with optional provider, model and prompt', async () => {
    const { promise, call } = run(['start', '--name', 'test-mac', '--dir', '/Users/x/work', '--provider', 'claude', '--prompt', 'Run settings'], { homeBase: 'test-mac', session: { instanceId: 's1' } });
    await promise;
    expect(call).toHaveBeenCalledWith(HOME_BASE_CLI_METHODS.start, { name: 'test-mac', workingDirectory: '/Users/x/work', provider: 'claude', initialPrompt: 'Run settings' });
  });

  it('reads status, revokes and invites, with --json passing the result through', async () => {
    const status = run(['status', '--name', 'test-mac', '--instance', 's1', '--json'], { homeBase: 'test-mac', sessions: [] });
    await status.promise;
    expect(status.call).toHaveBeenCalledWith(HOME_BASE_CLI_METHODS.status, { name: 'test-mac', instanceId: 's1' });
    expect(JSON.parse(status.out.join(''))).toEqual({ homeBase: 'test-mac', sessions: [] });
    const revoke = run(['revoke', '--name', 'test-mac'], { homeBase: 'test-mac', revokedOnHomeBase: false });
    await revoke.promise;
    expect(revoke.out.join('')).toContain('could not be reached');
    const invite = run(['invite-phone', '--name', 'test-mac'], { homeBase: 'test-mac', invitationId: 'i', expiresAt: 1 });
    await invite.promise;
    expect(invite.call).toHaveBeenCalledWith(HOME_BASE_CLI_METHODS.invitePhone, { name: 'test-mac' });
  });

  it('prints the home base address and one-time code from the local channel, with no session needed', async () => {
    const { promise, out, call, requestCode } = run(['code']);
    await promise;
    expect(requestCode).toHaveBeenCalledWith('/data/harness');
    expect(call).not.toHaveBeenCalled();
    expect(out.join('')).toContain('Home base address: http://100.64.0.9:4879');
    expect(out.join('')).toContain('One-time code: one-time-code');
    const custom = run(['code', '--data', '/other']);
    await custom.promise;
    expect(custom.requestCode).toHaveBeenCalledWith('/other');
  });

  it('refuses unknown commands, unknown options and missing values', async () => {
    await expect(run(['frobnicate']).promise).rejects.toThrow(/Unknown home-base command/);
    await expect(run(['list', '--bogus']).promise).rejects.toThrow(/Unknown option/);
    await expect(run(['pair', '--name', 'x', '--url', 'u']).promise).rejects.toThrow(/--code is required/);
    await expect(run(['status', '--name']).promise).rejects.toThrow(/needs a value/);
  });

  it('finds the data folder from the environment or the platform default', () => {
    expect(defaultHarnessDataDir({ AIO_USER_DATA_PATH: '/x' })).toBe('/x');
    expect(defaultHarnessDataDir({}, 'darwin')).toMatch(/Library\/Application Support\/harness$/);
    expect(() => defaultHarnessDataDir({}, 'win32')).toThrow(/--data/);
  });
});
