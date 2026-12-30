/**
 * A live-test copy started with `dev-app.js start --codex-pin`, seen from every place that starts Codex: each runs the
 * pinned launcher, and nothing else looks at the pin, so a lost one stops Codex and no other command.
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeHarnessLiveTest, LIVE_TEST_OVERRIDES_DIR } from '../app/live-test-context';
import { CodexQuotaProbe } from '../core/system/provider-quota/codex-quota-probe';
import { checkCodexCliAuthentication } from '../providers/codex-cli-auth';
import { ProviderDoctor } from '../providers/provider-doctor';
import { buildAccountProfileLoginCommand, buildCodexLoginCommand, launchProviderLogin } from '../providers/provider-login-launcher';
import { buildIsolatedAppServerSpawn } from './adapters/codex/codex-app-server-spawn-policy';
import { CodexCliAdapter } from './adapters/codex-cli-adapter';
import { CliDetectionService } from './cli-detection';
import { buildCliPath, getCliAdditionalPaths } from './cli-environment';
import { CliUpdateService } from './cli-update-service';

// Answers any command with the pinned version and what it was asked, so a caller's output shows which executable it ran.
const ISSUED = '#!/bin/sh\necho "codex-cli 0.177.4 pinned:$*"\n';
const ENV = { HOME: '/home/x', PATH: '/inherited/bin' };

const dirs: string[] = [];
const notLive = () => initializeHarnessLiveTest({ env: {}, appDataPath: '/unused', isPackaged: false, execPath: process.execPath });

/** A development copy pinned to 0.177.4 whose launcher is `launcher`, already running. */
function pinnedCopy(launcher = ISSUED) {
  const root = realpathSync(mkdtempSync('/tmp/aio-lt-codex-use-'));
  dirs.push(root);
  const data = join(root, 'profile');
  mkdirSync(data, { mode: 0o700 });
  const folder = join(data, LIVE_TEST_OVERRIDES_DIR, 'codex-pin');
  mkdirSync(folder, { mode: 0o700, recursive: true });
  const file = join(folder, 'codex');
  writeFileSync(file, launcher);
  chmodSync(file, 0o700);
  const ownerFile = join(root, 'livetest-owner.json');
  writeFileSync(ownerFile, JSON.stringify({
    schemaVersion: 1, mode: 'dev', tree: 'a'.repeat(40), dataPath: data, executablePath: realpathSync(process.execPath), port: 9877,
    codexPin: '0.177.4', codexPinLauncher: createHash('sha256').update(launcher).digest('hex'),
  }), { mode: 0o600 });
  writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: data }), { mode: 0o600 });
  initializeHarnessLiveTest({
    appDataPath: join(root, 'normal'), isPackaged: false, execPath: process.execPath,
    env: { AIO_LIVETEST: '1', AIO_LIVETEST_USER_DATA_PATH: data, AIO_LIVETEST_OWNER_FILE: ownerFile },
  });
  return { folder, file };
}

const detection = () => CliDetectionService.getInstance();
const doctorInstalledProbe = () => ProviderDoctor.getInstance()['probes'].find(probe => probe.name === 'cli_installed')!;

beforeEach(() => {
  CliDetectionService._resetForTesting();
  ProviderDoctor._resetForTesting();
});

afterEach(() => {
  notLive();
  vi.restoreAllMocks();
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});

describe('a pinned copy starting Codex', () => {
  it('runs the pinned launcher for the app-server, the adapter, sign-in status, usage and diagnostics', async () => {
    const { file } = pinnedCopy();

    const server = buildIsolatedAppServerSpawn(true, { signalFence: false });
    expect(server.command).toBe(file);

    const adapter = new CodexCliAdapter();
    const started = vi.spyOn(adapter, 'setSpawnCommand');
    // `codex --version` through the adapter's own spawn, and the `app-server --help` probe beside it
    await expect(adapter.checkStatus()).resolves.toMatchObject({ available: true, version: '0.177.4', metadata: { appServerAvailable: true } });
    expect(started).toHaveBeenCalledWith(file);

    await expect(checkCodexCliAuthentication()).resolves.toMatchObject({ metadata: { rawOutput: 'codex-cli 0.177.4 pinned:login status' } });
    await expect(new CodexQuotaProbe().probe({ signal: new AbortController().signal }))
      .resolves.toMatchObject({ error: expect.stringContaining('pinned:login status') });
    await expect(doctorInstalledProbe().run('codex-cli')).resolves.toMatchObject({ status: 'pass' });
  });

  it('signs in with the pinned launcher, from Doctor and for the default account', () => {
    const { file } = pinnedCopy();
    expect(buildCodexLoginCommand('darwin')).toEqual({ provider: 'codex', command: `'${file}' login` });
    expect(buildAccountProfileLoginCommand({ provider: 'codex', profileId: 'legacy' }, 'darwin').command).toBe(`'${file}' login`);
  });

  it('detects and lists only the pinned Codex, and never offers to update it', async () => {
    const { file } = pinnedCopy();
    await expect(detection().detectOne('codex')).resolves.toMatchObject({ installed: true, version: '0.177.4', path: file, command: 'codex' });
    await expect(detection().scanAllCliInstalls('codex', { forceRefresh: true })).resolves.toMatchObject([{ path: file, version: '0.177.4' }]);
    await expect(new CliUpdateService().getUpdatePlan('codex'))
      .resolves.toMatchObject({ supported: false, reason: expect.stringContaining('pinned to one') });
  });

  it('leaves the command folders and PATH exactly as they are without a pin', () => {
    notLive();
    const folders = getCliAdditionalPaths(ENV, 'linux');
    const path = buildCliPath(ENV, 'linux');
    pinnedCopy();
    expect(getCliAdditionalPaths(ENV, 'linux')).toEqual(folders);
    expect(buildCliPath(ENV, 'linux')).toBe(path);
  });

  it.each([
    ['is gone', (file: string) => rmSync(file), /pinned launcher is gone/],
    ['was replaced', (file: string) => writeFileSync(file, '#!/bin/sh\necho "codex-cli 0.178.0"\n'), /not the one issued/],
    ['is writable by others', (file: string) => chmodSync(file, 0o777), /not writable by others/],
  ])('stops Codex, and only Codex, once its launcher %s', async (_name, spoil, reason) => {
    const { file } = pinnedCopy();
    const path = buildCliPath(ENV, 'linux');
    spoil(file);

    expect(() => buildIsolatedAppServerSpawn(true, { signalFence: false })).toThrow(reason);
    await expect(new CodexCliAdapter().checkStatus()).rejects.toThrow(reason);
    await expect(checkCodexCliAuthentication()).resolves.toMatchObject({ authenticated: false });
    await expect(new CodexQuotaProbe().probe({ signal: new AbortController().signal })).resolves.toMatchObject({ ok: false });
    await expect(doctorInstalledProbe().run('codex-cli')).resolves.toMatchObject({ status: 'fail' });

    const found = await detection().detectOne('codex');
    expect(found).toMatchObject({ installed: false, error: expect.stringMatching(reason) });
    expect(found.path).toBeUndefined();
    await expect(detection().scanAllCliInstalls('codex', { forceRefresh: true })).resolves.toEqual([]);
    // signing in refuses too, before any terminal opens, rather than run the computer's own Codex
    expect(() => buildCodexLoginCommand('darwin')).toThrow(reason);
    expect(() => buildAccountProfileLoginCommand({ provider: 'codex', profileId: 'legacy' }, 'darwin')).toThrow(reason);
    await expect(launchProviderLogin('codex-cli')).rejects.toThrow(reason);

    // every other command is still found and started as before
    expect(buildCliPath(ENV, 'linux')).toBe(path);
  });

  it.each([
    ['answers as another version', '#!/bin/sh\necho "codex-cli 0.178.0"\n', /pinned to .*0\.177\.4, but its command answered as 0\.178\.0/],
    ['answers with no version', '#!/bin/sh\necho hello\n', /answered as no version/],
  ])('neither detects nor lists the pin when its issued launcher %s', async (_name, launcher, error) => {
    pinnedCopy(launcher);
    await expect(detection().detectOne('codex')).resolves.toMatchObject({ installed: false, error: expect.stringMatching(error) });
    await expect(detection().scanAllCliInstalls('codex', { forceRefresh: true })).resolves.toEqual([]);
  });

  it.each([
    ['fails without a word', '#!/bin/sh\nexit 1\n'],
    // codex-pin.js held refuses this too: the right version printed is not an answer when the command then fails
    ['prints the pin and then fails', '#!/bin/sh\necho "codex-cli 0.177.4"\nexit 1\n'],
  ])('neither detects nor lists a pinned Codex that %s, though its launcher is on disk', async (_name, launcher) => {
    const { file } = pinnedCopy(launcher);
    const found = await detection().detectOne('codex');
    expect(found).toMatchObject({ installed: false });
    expect(found.path).toBeUndefined();
    await expect(detection().scanAllCliInstalls('codex', { forceRefresh: true })).resolves.toEqual([]);
    expect(existsSync(file)).toBe(true);
  });

  it('still counts an unpinned command that prints its version and exits non-zero, as before', async () => {
    notLive();
    const root = realpathSync(mkdtempSync('/tmp/aio-codex-unpinned-'));
    dirs.push(root);
    const file = join(root, 'codex');
    writeFileSync(file, '#!/bin/sh\necho "codex-cli 0.180.0"\nexit 1\n');
    chmodSync(file, 0o700);
    const probe = (command: string) => detection()['checkCommand'](command, { name: 'codex', command: 'codex', displayName: 'Codex', versionFlag: '--version', versionPattern: /codex-cli (\d+\.\d+\.\d+)/, capabilities: [] } as never);
    await expect(probe(file)).resolves.toMatchObject({ installed: true, version: '0.180.0' });
  });

  it('asks for plain `codex`, and signs in with it, without a pin', () => {
    notLive();
    expect(buildIsolatedAppServerSpawn(true, { signalFence: false }).command).toBe('codex');
    expect(buildCodexLoginCommand('darwin')).toEqual({ provider: 'codex', command: 'codex login' });
  });
});
