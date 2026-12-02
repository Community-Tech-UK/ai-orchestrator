import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  copilotDeviceLoginSpawnOptions, discoverCopilotLoginExecutable, prepareCopilotDeviceLoginHome,
  probeCopilotDeviceLoginIdentity, spawnCopilotDeviceLogin,
} from './copilot-device-login-native';

const roots = vi.hoisted(() => ({ current: '' }));
vi.mock('node:child_process', async (load) => ({ ...await load<typeof import('node:child_process')>(), spawn: vi.fn() }));
vi.mock('../../cli/adapters/adapter-spawn-helpers', async (load) => ({
  ...await load<typeof import('../../cli/adapters/adapter-spawn-helpers')>(), getProviderStateRoot: () => roots.current,
}));

const made: string[] = [];
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'copilot-native-')));
  made.push(dir);
  return dir;
}
afterEach(() => { made.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); vi.resetAllMocks(); });
const signal = () => new AbortController().signal;

describe('Copilot discovery and start', () => {
  it.skipIf(process.platform === 'win32')('finds an executable file without running it, and passes over a missing one or a script shim', () => {
    const dir = temp();
    const real = join(dir, 'copilot');
    writeFileSync(real, '#!/usr/bin/env node\nDO_NOT_RUN', { mode: 0o700 });
    chmodSync(real, 0o700);
    expect(discoverCopilotLoginExecutable([join(dir, 'missing'), join(dir, 'copilot.cmd'), join(dir, 'index.js'), real])).toBe(real);
    expect(() => discoverCopilotLoginExecutable([join(dir, 'missing'), 'relative/copilot'])).toThrow('native_executable_unavailable');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses a launcher that is a shell or script shim, and spawns the login directly with the account home', () => {
    const child = Object.assign(new EventEmitter(), { stdout: {}, stderr: {}, kill: vi.fn() });
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
    expect(() => spawnCopilotDeviceLogin('/bin/copilot.cmd', '/h')).toThrow('native_executable_required');
    expect(() => spawnCopilotDeviceLogin('copilot', '/h')).toThrow('native_executable_required');
    spawnCopilotDeviceLogin('/bin/copilot', '/owned/home');
    const [executable, args, options] = vi.mocked(spawn).mock.calls[0]!;
    expect(executable).toBe('/bin/copilot');
    expect(args).toEqual(['login', '--device-code', '--config-dir', '/owned/home']);
    expect(options).toMatchObject({ shell: false, cwd: '/owned/home' });
  });

  it('gives the login only the home and basic variables, never a token or host override', () => {
    vi.stubEnv('COPILOT_GITHUB_TOKEN', 'PLACEHOLDER'); vi.stubEnv('GH_TOKEN', 'PLACEHOLDER'); vi.stubEnv('GH_HOST', 'example.invalid');
    const env = copilotDeviceLoginSpawnOptions('/owned/home').env!;
    expect(env['COPILOT_HOME']).toBe('/owned/home');
    expect(Object.keys(env).filter(key => /TOKEN|HOST|KEY/i.test(key))).toEqual([]);
    vi.unstubAllEnvs();
  });
});

describe('Copilot fresh home', () => {
  it('creates a new private home once and never adopts an existing one', () => {
    roots.current = temp();
    const home = prepareCopilotDeviceLoginHome('work-1a2b');
    expect(home).toBe(join(roots.current, 'copilot-cli-profiles', 'work-1a2b'));
    expect(existsSync(home)).toBe(true);
    expect(() => prepareCopilotDeviceLoginHome('work-1a2b')).toThrow('fresh_profile_required');
  });

  it.each(['legacy', 'UPPER', '../escape', 'with_underscore'])('refuses profile %s', profileId => {
    roots.current = temp();
    expect(() => prepareCopilotDeviceLoginHome(profileId)).toThrow('fresh_profile_required');
    expect(existsSync(join(roots.current, 'copilot-cli-profiles'))).toBe(false);
  });
});

describe('Copilot identity probe', () => {
  function homeWith(config: string | null): string {
    const home = temp();
    if (config !== null) writeFileSync(join(home, 'config.json'), config);
    return home;
  }
  const user = (login: string, host = 'github.com') => ({ host, login });

  it('returns the one signed-in GitHub login, reading past the comment lines Copilot writes', async () => {
    const config = `// User settings\n${JSON.stringify({ loggedInUsers: [user('octo-account')], lastLoggedInUser: user('octo-account') })}`;
    await expect(probeCopilotDeviceLoginIdentity(homeWith(config), signal())).resolves.toBe('octo-account');
    // The real file holds the host as a full origin.
    const withScheme = JSON.stringify({ loggedInUsers: [user('octo-account', 'https://github.com')] });
    await expect(probeCopilotDeviceLoginIdentity(homeWith(withScheme), signal())).resolves.toBe('octo-account');
  });

  it.each([
    ['no config yet', null],
    ['nobody signed in', JSON.stringify({ loggedInUsers: [] })],
    ['two people signed in', JSON.stringify({ loggedInUsers: [user('a'), user('b')] })],
    ['another host', JSON.stringify({ loggedInUsers: [user('a', 'ghe.example.invalid')] })],
    ['a login that is not text', JSON.stringify({ loggedInUsers: [{ host: 'github.com', login: 7 }] })],
  ])('answers "unknown" for %s', async (_name, config) => {
    await expect(probeCopilotDeviceLoginIdentity(homeWith(config), signal())).resolves.toBeNull();
  });

  it('fails, without echoing the file, when the config is not readable JSON or is oversized, or the probe was aborted', async () => {
    await expect(probeCopilotDeviceLoginIdentity(homeWith('{ not json PRIVATE_PLACEHOLDER'), signal())).rejects.toThrow('identity_probe_failed');
    await expect(probeCopilotDeviceLoginIdentity(homeWith(' '.repeat(70_000)), signal())).rejects.toThrow('identity_probe_failed');
    const aborted = new AbortController(); aborted.abort();
    await expect(probeCopilotDeviceLoginIdentity(homeWith('{}'), aborted.signal)).rejects.toThrow('identity_probe_failed');
  });
});
