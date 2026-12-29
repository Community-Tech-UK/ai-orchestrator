import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

/** The registry's latest, as a test-owned update looks it up afresh before it runs; newer than every install unless a test sets it. */
const LATEST = '9.0.0';
const registry = vi.hoisted(() => ({ latest: null as string | null, asked: [] as string[] }));
vi.mock('./cli-latest-version', () => ({
  getCliLatestVersionService: () => ({
    resolveLatestVersion: async (cli: string, force?: boolean) => { registry.asked.push(`${cli}${force ? ' (fresh)' : ''}`); return registry.latest; },
  }),
}));

import { initializeHarnessLiveTest, LIVE_TEST_OVERRIDES_DIR, resolveLiveTestOverrideFolder } from '../app/live-test-context';
import type { CliUpdatePillState } from '../../shared/types/diagnostics.types';
import { CliAutoUpdateService } from './cli-auto-update-service';
import { CliDetectionService } from './cli-detection';
import { buildCliPath } from './cli-environment';
import { CliUpdateService, type CliUpdateServiceDeps } from './cli-update-service';
import { NPM_REGISTRY_URL } from './cli-update-specs';
import { isUpdateAvailable } from './semver';
import {
  beginLiveTestUpdate,
  confineLiveTestUpdate,
  endLiveTestUpdate,
  LIVE_TEST_UPDATE_LOCK,
  liveTestCliUpdaterMode,
  liveTestUpdateArgs,
  LiveTestUpdateSkipped,
  resolveLiveTestCliUpdater,
  runLiveTestUpdateProcess,
} from './live-test-cli-updater';

const require = createRequire(import.meta.url);
/** The fixture script's own `remove`, run against a profile's paths as `dev-app.js shell` would give it them. */
interface FixtureContext { options: { cli: string }; paths: { data: string; overrides: string; updater: string }; write: (text: string) => void }
const fixture = require('../../../scripts/remote-checks/cli-updater-fixture.js') as {
  remove(context: FixtureContext): Promise<number>;
};
async function fixtureRemove(data: string, updater: string, cli: string): Promise<{ code: number; text: string }> {
  const out: string[] = [];
  try {
    const code = await fixture.remove({ options: { cli }, paths: { data, overrides: join(data, LIVE_TEST_OVERRIDES_DIR), updater }, write: text => out.push(text) });
    return { code, text: out.join('') };
  } catch (error) {
    return { code: error instanceof Error && error.constructor.name === 'BusyError' ? 75 : 1, text: String(error) };
  }
}

const dirs: string[] = [];
beforeEach(() => {
  registry.latest = LATEST;
  registry.asked = [];
});
afterEach(() => {
  initializeHarnessLiveTest({ env: {}, appDataPath: '/unused', isPackaged: false, execPath: process.execPath });
  CliDetectionService._resetForTesting();
  CliUpdateService._resetForTesting();
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});

const NPM_PACKAGES = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' } as const;

/** A real owned live-test profile (dev mode); `installs` lists the CLIs given a test-owned install, at the version shown. */
function ownedProfile(installs: Partial<Record<'claude' | 'codex', string>> = {}, options: { updaterFolder?: boolean } = {}) {
  const root = realpathSync(mkdtempSync('/tmp/aio-lt-cliupd-'));
  dirs.push(root);
  const data = join(root, 'profile');
  const overrides = join(data, LIVE_TEST_OVERRIDES_DIR);
  mkdirSync(overrides, { recursive: true, mode: 0o700 });
  chmodSync(data, 0o700);
  const executablePath = realpathSync(process.execPath);
  const ownerFile = join(root, 'livetest-owner.json');
  writeFileSync(ownerFile, JSON.stringify({ schemaVersion: 1, mode: 'dev', tree: 'a'.repeat(40), dataPath: data, executablePath, port: 9877 }), { mode: 0o600 });
  writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: data }), { mode: 0o600 });
  const updater = join(overrides, 'cli-updater');
  if (options.updaterFolder ?? Object.keys(installs).length > 0) mkdirSync(updater, { mode: 0o700 });
  for (const [cli, version] of Object.entries(installs) as ['claude' | 'codex', string][]) makeInstall(updater, cli, version);
  initializeHarnessLiveTest({
    appDataPath: join(root, 'normal'), isPackaged: false, execPath: executablePath,
    env: { AIO_LIVETEST: '1', AIO_LIVETEST_USER_DATA_PATH: data, AIO_LIVETEST_OWNER_FILE: ownerFile },
  });
  return { root, data, updater };
}

/**
 * What scripts/remote-checks/cli-updater-fixture.js leaves: fixture.json (with a fresh installId) and an npm prefix holding
 * the package's own record and an executable that prints its version (and runs `script` first, when given).
 */
function makeInstall(updater: string, cli: 'claude' | 'codex', version: string, script = '') {
  const folder = join(updater, cli);
  const prefix = join(folder, 'install');
  mkdirSync(join(prefix, 'node_modules', '.bin'), { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  setInstalledVersion(prefix, cli, version);
  const bin = join(prefix, 'node_modules', '.bin', cli);
  writeFileSync(bin, `#!/bin/sh\n${script}cat "$(dirname "$0")/../../version.txt"\n`, { mode: 0o700 });
  const installId = randomBytes(8).toString('hex');
  writeFileSync(join(folder, 'fixture.json'), JSON.stringify({ schemaVersion: 2, cli, npmPackage: NPM_PACKAGES[cli], installedVersion: version, installId }), { mode: 0o600 });
  return { folder, prefix, bin, installId };
}

/** Moves an install to `version` as npm would: the package's own record, and what its executable prints. */
function setInstalledVersion(prefix: string, cli: 'claude' | 'codex', version: string) {
  const pkg = join(prefix, 'node_modules', ...NPM_PACKAGES[cli].split('/'));
  mkdirSync(pkg, { recursive: true, mode: 0o700 });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: NPM_PACKAGES[cli], version }));
  writeFileSync(join(prefix, 'version.txt'), `${cli} ${version}\n`);
}

type Exec = NonNullable<CliUpdateServiceDeps['execFileAsync']>;

/** A folder for a test's process-number files, removed after the test. */
function groupScratch(): string {
  const dir = mkdtempSync('/tmp/aio-lt-cliupd-group-');
  dirs.push(dir);
  return dir;
}

/** Shell code that starts a helper (as npm starts an install script) which writes its process number to `pidFile` and runs on. */
function leaveHelper(pidFile: string, prelude = ''): string {
  return `sh -c '${prelude}echo $$ > "$0.tmp" && mv "$0.tmp" "$0"; while :; do sleep 1; done' '${pidFile}'`;
}

function processRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Does what a successful `npm install --prefix <p> <package>@<version>` does to the test-owned install: moves it to that version. */
function installAsked(args: readonly string[]): void {
  const spec = args[args.length - 1]!;
  setInstalledVersion(args[args.indexOf('--prefix') + 1]!, spec.includes('codex') ? 'codex' : 'claude', spec.slice(spec.lastIndexOf('@') + 1));
}

/** An updater that "installs" by rewriting the owned executable's version, as a real npm install would move it. */
function fakeNpm(newVersion: string): { exec: Exec; calls: string[][] } {
  const calls: string[][] = [];
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args]);
    const prefix = args[args.indexOf('--prefix') + 1];
    if (prefix) setInstalledVersion(prefix, args[args.length - 1]!.includes('codex') ? 'codex' : 'claude', newVersion);
    return { stdout: 'added 1 package', stderr: '' };
  };
  return { exec, calls };
}

/**
 * Starts `cli`'s update on `service` and returns it once its plan is made, so the test then changes the install only after
 * planning (the update itself waits behind the one already running).
 */
async function queueUpdate(service: CliUpdateService, cli: 'claude' | 'codex'): Promise<{ update: ReturnType<CliUpdateService['updateOne']> }> {
  const plans = vi.spyOn(service, 'getUpdatePlan');
  const update = service.updateOne(cli);
  await plans.mock.results.at(-1)!.value;
  plans.mockRestore();
  return { update };
}

/** The update lock files in an install's folder (one per holder, `update.lock.<pid>.<id>`). */
function locks(folder: string): string[] {
  return readdirSync(folder).filter(name => name.startsWith('update.lock.'));
}

function receipts(folder: string): Record<string, unknown>[] {
  return readFileSync(join(folder, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
}

describe('test-owned CLI install resolution', () => {
  it('is absent in an ordinary app and in a copy with no cli-updater folder', () => {
    expect(liveTestCliUpdaterMode()).toBe(false);
    expect(resolveLiveTestCliUpdater('claude')).toBeNull();
    ownedProfile();
    expect(liveTestCliUpdaterMode()).toBe(false);
    expect(resolveLiveTestCliUpdater('claude')).toBeNull();
  });

  it('reads an owned install, and only for the CLIs that have one', () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    expect(liveTestCliUpdaterMode()).toBe(true);
    const owned = resolveLiveTestCliUpdater('claude');
    expect(owned).toMatchObject({ cli: 'claude', npmPackage: '@anthropic-ai/claude-code', prefix: join(updater, 'claude', 'install'), installedVersion: '1.0.0' });
    expect(resolveLiveTestCliUpdater('codex')).toBeNull();
    expect(resolveLiveTestCliUpdater('opencode')).toBeNull();
  });

  it('refuses, rather than falls back from, an install record that names another package', () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    writeFileSync(join(updater, 'claude', 'fixture.json'), JSON.stringify({ schemaVersion: 2, cli: 'claude', npmPackage: 'left-pad', installedVersion: '1.0.0', installId: 'a'.repeat(16) }), { mode: 0o600 });
    expect(() => resolveLiveTestCliUpdater('claude')).toThrow(/does not match/);
  });

  it('refuses an install record with no installId (one made before installs were told apart)', () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    writeFileSync(join(updater, 'claude', 'fixture.json'), JSON.stringify({ schemaVersion: 1, cli: 'claude', npmPackage: '@anthropic-ai/claude-code', installedVersion: '1.0.0' }), { mode: 0o600 });
    expect(() => resolveLiveTestCliUpdater('claude')).toThrow(/does not match/);
  });

  it('refuses an install folder that is a link out of its own folder', () => {
    const { root, updater } = ownedProfile({ claude: '1.0.0' });
    const outside = join(root, 'shared-global');
    mkdirSync(join(outside, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(outside, 'node_modules', '.bin', 'claude'), '#!/bin/sh\n', { mode: 0o700 });
    rmSync(join(updater, 'claude', 'install'), { recursive: true });
    symlinkSync(outside, join(updater, 'claude', 'install'));
    expect(() => resolveLiveTestCliUpdater('claude')).toThrow(/inside its own folder/);
  });

  it('refuses an executable that resolves outside its install', () => {
    const { root, updater } = ownedProfile({ claude: '1.0.0' });
    const shared = join(root, 'usr-local-claude');
    writeFileSync(shared, '#!/bin/sh\n', { mode: 0o700 });
    const bin = join(updater, 'claude', 'install', 'node_modules', '.bin', 'claude');
    rmSync(bin);
    symlinkSync(shared, bin);
    expect(() => resolveLiveTestCliUpdater('claude')).toThrow(/inside its own install/);
  });

  it('refuses a folder other users could write to', () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    chmodSync(join(updater, 'claude'), 0o770);
    expect(() => resolveLiveTestCliUpdater('claude')).toThrow(/not writable by others/);
  });

  it('refuses a cli-updater folder that is a link to somewhere else', () => {
    const { root, data } = ownedProfile();
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere, { mode: 0o700 });
    symlinkSync(elsewhere, join(data, LIVE_TEST_OVERRIDES_DIR, 'cli-updater'));
    expect(() => liveTestCliUpdaterMode()).toThrow(/plain folder/);
  });

  it('refuses an overrides folder that is itself a link out of the profile, with the cli-updater folder inside the target', () => {
    const { root, data } = ownedProfile({ claude: '1.0.0' });
    const overrides = join(data, LIVE_TEST_OVERRIDES_DIR);
    const elsewhere = join(root, 'elsewhere');
    renameSync(overrides, elsewhere);
    symlinkSync(elsewhere, overrides);
    expect(() => liveTestCliUpdaterMode()).toThrow(/must live inside its profile/);
    expect(() => resolveLiveTestCliUpdater('claude')).toThrow(/must live inside its profile/);
  });

  it('refuses a cli-updater folder reached through a linked folder inside overrides', () => {
    const { root, data } = ownedProfile();
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(join(elsewhere, 'cli-updater'), { recursive: true, mode: 0o700 });
    chmodSync(join(elsewhere, 'cli-updater'), 0o700);
    symlinkSync(elsewhere, join(data, LIVE_TEST_OVERRIDES_DIR, 'nested'));
    expect(() => resolveLiveTestOverrideFolder(join('nested', 'cli-updater'), 'probe')).toThrow(/must live inside its profile/);
  });

  it('refuses a profile whose ownership marker no longer matches', () => {
    const { data } = ownedProfile({ claude: '1.0.0' });
    writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: '/tmp/aio-lt-other' }));
    expect(() => resolveLiveTestCliUpdater('claude')).toThrow(/ownership marker/);
  });
});

describe('confining an update to the test-owned install', () => {
  it('accepts exactly the owned prefix and package, and nothing global', () => {
    ownedProfile({ claude: '1.0.0' });
    const owned = resolveLiveTestCliUpdater('claude')!;
    expect(confineLiveTestUpdate('claude', liveTestUpdateArgs(owned), owned.installId)).toMatchObject({ prefix: owned.prefix });
    for (const args of [
      ['install', '-g', '@anthropic-ai/claude-code@latest'],
      ['install', '--prefix', '/usr/local', '@anthropic-ai/claude-code@latest'],
      ['install', '--prefix', owned.prefix, '@anthropic-ai/claude-code@latest', '-g'],
      ['install', '--prefix', owned.prefix, 'left-pad@latest'],
      ['update'],
    ]) {
      expect(() => confineLiveTestUpdate('claude', args, owned.installId), args.join(' ')).toThrow(/does not target the test-owned install/);
    }
  });

  it('refuses a CLI that has no test-owned install in the copy', () => {
    ownedProfile({ claude: '1.0.0' });
    expect(() => confineLiveTestUpdate('codex', ['install', '-g', '@openai/codex@latest'], undefined)).toThrow(/no test-owned install/);
  });

  it('refuses a plan made for an install that was removed and replaced at the same path, writing nothing to the replacement', () => {
    const { updater } = ownedProfile({ claude: '1.2.3' });
    const planned = resolveLiveTestCliUpdater('claude')!;
    rmSync(join(updater, 'claude'), { recursive: true });
    makeInstall(updater, 'claude', '2.0.0');
    const plan = { cli: 'claude' as const, currentVersion: '1.2.3', liveTestInstallId: planned.installId };
    expect(() => beginLiveTestUpdate(plan, liveTestUpdateArgs(planned), { PATH: '/usr/bin:/bin' }, LATEST)).toThrow(/removed or replaced/);
    expect(existsSync(join(updater, 'claude', 'receipts.jsonl'))).toBe(false);
    expect(locks(join(updater, 'claude'))).toEqual([]);
  });
});

describe('CliDetectionService in a copy with a test-owned install', () => {
  it('reports the owned install as the CLI, whatever else the computer has on its PATH', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const detection = CliDetectionService.getInstance();
    const bin = join(updater, 'claude', 'install', 'node_modules', '.bin', 'claude');
    await expect(detection.detectOne('claude')).resolves.toMatchObject({ installed: true, path: bin, version: '1.0.0' });
  });

  it('lists only the owned install in the install scan CLI Health and the update plan read, never the computer’s copies', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const detection = CliDetectionService.getInstance();
    const bin = join(updater, 'claude', 'install', 'node_modules', '.bin', 'claude');
    await expect(detection.scanAllCliInstalls('claude', { forceRefresh: true })).resolves.toEqual([{ path: bin, version: '1.0.0', installed: true }]);
    await expect(detection.inspectCliInstalls('claude')).resolves.toMatchObject({ installs: [{ path: bin }], shadow: null });
  });

  it('runs the owned version probe with the install’s private home and none of the computer’s home or provider variables', async () => {
    const { root, updater } = ownedProfile();
    const normalHome = join(root, 'normal-home');
    mkdirSync(normalHome, { mode: 0o700 });
    vi.stubEnv('HOME', normalHome);
    vi.stubEnv('CODEX_HOME', join(normalHome, '.codex'));
    vi.stubEnv('OPENAI_API_KEY', 'placeholder-not-a-key');
    try {
      const { folder } = makeInstall(updater, 'codex', '1.2.3', 'touch "$HOME/probe-marker"; echo "${CODEX_HOME:-unset} ${OPENAI_API_KEY:-unset}" > "$HOME/probe-env"\n');
      await expect(CliDetectionService.getInstance().detectOne('codex')).resolves.toMatchObject({ installed: true, version: '1.2.3' });
      await expect(CliDetectionService.getInstance().scanAllCliInstalls('codex', { forceRefresh: true })).resolves.toMatchObject([{ version: '1.2.3' }]);
      expect(readdirSync(normalHome)).toEqual([]);
      expect(existsSync(join(folder, 'home', 'probe-marker'))).toBe(true);
      expect(readFileSync(join(folder, 'home', 'probe-env'), 'utf8').trim()).toBe('unset unset');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reports an owned install that lost its executable as not installed, without failing a full refresh or using the computer’s copy', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0', codex: '2.0.0' });
    rmSync(join(updater, 'claude', 'install', 'node_modules', '.bin', 'claude'));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const detection = CliDetectionService.getInstance();
      const result = await detection.detectAll(true);
      expect(result.detected.find(cli => cli.name === 'claude')).toMatchObject({ installed: false, error: expect.stringMatching(/cannot be used/) });
      expect(result.detected.find(cli => cli.name === 'codex')).toMatchObject({ installed: true, version: '2.0.0' });
      await expect(detection.scanAllCliInstalls('claude', { forceRefresh: true })).resolves.toEqual([]);
      await expect(new CliUpdateService({ platform: 'darwin' }).getUpdatePlan('claude'))
        .resolves.toMatchObject({ supported: false, reason: expect.stringMatching(/cannot be used/) });
      await new Promise(resolve => setTimeout(resolve, 50));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });
});

describe('CliUpdateService in a copy with test-owned installs', () => {
  it('plans an npm install into the owned prefix for the CLI that has one, and nothing for the others', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const service = new CliUpdateService({ platform: 'darwin' });
    await expect(service.getUpdatePlan('claude')).resolves.toMatchObject({
      supported: true,
      strategy: 'npm',
      command: 'npm',
      args: ['install', '--prefix', join(updater, 'claude', 'install'), '@anthropic-ai/claude-code@latest'],
      activePath: join(updater, 'claude', 'install', 'node_modules', '.bin', 'claude'),
      currentVersion: '1.0.0',
    });
    const others = await Promise.all((['codex', 'copilot', 'grok', 'opencode', 'cursor', 'antigravity', 'ollama'] as const).map(cli => service.getUpdatePlan(cli)));
    for (const plan of others) expect(plan.supported, plan.cli).toBe(false);
    expect(others.find(plan => plan.cli === 'codex')?.reason).toMatch(/no test-owned install/);
  });

  it('runs the confined update of exactly the latest it looked up afresh, reads the new version back and writes receipts', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    registry.latest = '1.1.0';
    const npm = fakeNpm('1.1.0');
    const service = new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec });
    const result = await service.updateOne('claude');
    expect(result).toMatchObject({ status: 'updated', beforeVersion: '1.0.0', afterVersion: '1.1.0',
      command: `npm install --prefix ${join(updater, 'claude', 'install')} @anthropic-ai/claude-code@1.1.0` });
    expect(registry.asked).toEqual(['claude (fresh)']);
    // The version checked, never whatever `latest` names by the time npm asks.
    expect(npm.calls).toEqual([['npm', 'install', '--prefix', join(updater, 'claude', 'install'), '@anthropic-ai/claude-code@1.1.0']]);
    const lines = receipts(join(updater, 'claude'));
    expect(lines.map(line => line['event'])).toEqual(['started', 'finished']);
    expect(lines[0]).toMatchObject({ beforeVersion: '1.0.0', targetVersion: '1.1.0' });
    expect(lines[1]).toMatchObject({
      cli: 'claude', target: join(updater, 'claude', 'install'), beforeVersion: '1.0.0', targetVersion: '1.1.0', afterVersion: '1.1.0', executableVersion: '1.1.0',
      binary: join(updater, 'claude', 'install', 'node_modules', '.bin', 'claude'),
    });
    // The proof a live test reads: a finished receipt always carries both versions, the after one newer.
    expect(isUpdateAvailable(lines[1]!['beforeVersion'] as string, lines[1]!['afterVersion'] as string)).toBe(true);
  });

  it('never downgrades: the automatic pass skips an update the pill offers from an executable behind a package newer than the latest', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const prefix = join(updater, 'claude', 'install');
    // npm installed 1.3.0, but the executable still says 1.0.0, and the registry's latest is 1.2.0.
    setInstalledVersion(prefix, 'claude', '1.3.0');
    writeFileSync(join(prefix, 'version.txt'), 'claude 1.0.0\n');
    registry.latest = '1.2.0';
    const npm = fakeNpm('1.2.0');
    const service = new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec });
    const plan = await service.getUpdatePlan('claude');
    expect(plan).toMatchObject({ supported: true, strategy: 'npm', currentVersion: '1.0.0' });
    const state: CliUpdatePillState = {
      generatedAt: 0,
      count: 1,
      entries: [{ cli: 'claude', displayName: 'Claude Code', currentVersion: '1.0.0', latestVersion: '1.2.0', updateAvailable: true, updatePlan: plan }],
    };
    const update = vi.spyOn(service, 'updateOne');
    const auto = new CliAutoUpdateService({
      getPolicy: () => 'auto',
      getActiveInstanceCount: () => 0,
      pollService: { onChange: () => () => undefined, getState: () => state, refresh: async () => state, setWaitingSessionCount: () => undefined },
      updateService: service,
      subscribePolicyChanges: () => () => undefined,
    });
    await auto.handleState(state);
    expect(update).toHaveBeenCalledTimes(1);
    await expect(update.mock.results[0]!.value).resolves.toMatchObject({
      status: 'skipped', beforeVersion: '1.3.0', message: expect.stringMatching(/not updated: npm already installed 1\.3\.0, not older than the registry's latest \(1\.2\.0\)/),
    });
    expect(npm.calls).toEqual([]);
    expect(locks(join(updater, 'claude'))).toEqual([]);
    expect(receipts(join(updater, 'claude'))).toEqual([expect.objectContaining({ event: 'skipped', beforeVersion: '1.3.0', targetVersion: '1.2.0' })]);
    await expect(service.getUpdatePlan('claude')).resolves.toMatchObject({ supported: true });
    expect(readFileSync(join(prefix, 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), 'utf8')).toContain('1.3.0');
  });

  it('skips the update when the registry’s latest is not a version the copy gives npm', async () => {
    ownedProfile({ claude: '1.0.0' });
    registry.latest = '1.2.0+build.1';
    const npm = fakeNpm('1.2.0');
    await expect(new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec }).updateOne('claude')).resolves.toMatchObject({ status: 'skipped' });
    expect(npm.calls).toEqual([]);
  });

  it.each([
    ['the package npm installed is already the latest', '1.0.0', 'npm already installed 1.0.0, not older'],
    ['the registry cannot be reached', null, "the registry's latest version could not be read"],
    ['the registry names something npm should not be given', '2.0.0 --global', "the registry's latest version \\(2.0.0 --global\\) is not one npm can be given"],
  ] as const)('runs nothing, and says why, when %s', async (_case, latest, reason) => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    registry.latest = latest;
    const npm = fakeNpm('1.1.0');
    const result = await new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec }).updateOne('claude');
    expect(result).toMatchObject({ status: 'skipped', message: expect.stringMatching(new RegExp(reason)) });
    expect(npm.calls).toEqual([]);
    expect(locks(join(updater, 'claude'))).toEqual([]);
    expect(receipts(join(updater, 'claude')).map(line => line['event'])).toEqual(['skipped']);
  });

  it.each(['intact', 'missing its executable', 'not answering --version', 'printing no version', 'behind its package record', 'whose cli-updater folder others may write'] as const)(
    'has the copy’s update pill offer an update only for an install it can plan and run, for an install %s',
    async kind => {
      const { updater } = ownedProfile({ claude: '1.0.0' });
      const prefix = join(updater, 'claude', 'install');
      const bin = join(prefix, 'node_modules', '.bin', 'claude');
      // What a failed or half-finished update can leave behind.
      if (kind === 'missing its executable') rmSync(bin);
      if (kind === 'not answering --version') writeFileSync(bin, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
      if (kind === 'printing no version') writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
      if (kind === 'behind its package record') {
        setInstalledVersion(prefix, 'claude', '1.1.0');
        writeFileSync(join(prefix, 'version.txt'), 'claude 1.0.0\n');
      }
      if (kind === 'whose cli-updater folder others may write') {
        // Only after the copy has seen the folder (and so is in updater mode for good).
        expect((await new CliUpdateService({ platform: 'darwin' }).getUpdatePlan('claude')).supported).toBe(true);
        CliDetectionService.getInstance().clearCache();
        chmodSync(updater, 0o777);
      }
      const plan = await new CliUpdateService({ platform: 'darwin' }).getUpdatePlan('claude');
      // As the update pill decides (CliUpdatePollService): a supported plan whose current version is behind the latest.
      const pillOffers = plan.supported && isUpdateAvailable(plan.currentVersion, '1.1.0');
      expect(pillOffers).toBe(kind === 'intact' || kind === 'behind its package record');
    },
  );

  it('reports the version npm installed, from the package record as the version before, even when the executable says another', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    registry.latest = '1.1.0';
    const prefix = join(updater, 'claude', 'install');
    // npm moves the package record on to 1.1.0, but the executable still prints 1.0.0.
    const exec: Exec = async () => {
      writeFileSync(join(prefix, 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), JSON.stringify({ name: NPM_PACKAGES.claude, version: '1.1.0' }));
      return { stdout: '', stderr: '' };
    };
    const result = await new CliUpdateService({ platform: 'darwin', execFileAsync: exec }).updateOne('claude');
    expect(result).toMatchObject({ status: 'updated', beforeVersion: '1.0.0', afterVersion: '1.1.0', message: 'Updated from 1.0.0 to 1.1.0. Its executable reports 1.0.0.' });
    expect(receipts(join(updater, 'claude')).at(-1)).toMatchObject({ event: 'finished', beforeVersion: '1.0.0', afterVersion: '1.1.0', executableVersion: '1.0.0' });
  });

  it.each(['hard link', 'symlink'] as const)('never writes a receipt through a %s to a file outside the profile', async kind => {
    const { root, updater } = ownedProfile({ claude: '1.0.0' });
    const outside = join(root, 'outside.jsonl');
    writeFileSync(outside, 'outside\n', { mode: 0o600 });
    (kind === 'hard link' ? linkSync : symlinkSync)(outside, join(updater, 'claude', 'receipts.jsonl'));
    registry.latest = '1.1.0';
    const npm = fakeNpm('1.1.0');
    const service = new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec });
    // The receipt is refused, and with no `started` receipt the update does not run: the live test depends on it.
    await expect(service.updateOne('claude')).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/started receipt could not be written/) });
    expect(npm.calls).toEqual([]);
    expect(locks(join(updater, 'claude'))).toEqual([]);
    expect(readFileSync(outside, 'utf8')).toBe('outside\n');
  });

  it.each(['hard link', 'symlink'] as const)('refuses an install record that is a %s to a file outside the profile', kind => {
    const { root, updater } = ownedProfile({ claude: '1.0.0' });
    const record = join(updater, 'claude', 'fixture.json');
    const outside = join(root, 'outside.json');
    renameSync(record, outside);
    (kind === 'hard link' ? linkSync : symlinkSync)(outside, record);
    expect(() => resolveLiveTestCliUpdater('claude')).toThrow(kind === 'hard link' ? /no other name/ : /not a link/);
  });

  it.each(['package folder link', 'package record symlink', 'package record hard link'] as const)(
    'never records a version read through a %s to a file outside the profile',
    kind => {
      const { root, updater } = ownedProfile({ claude: '1.0.0' });
      const pkg = join(updater, 'claude', 'install', 'node_modules', '@anthropic-ai', 'claude-code');
      const outside = join(root, 'outside-package');
      mkdirSync(outside, { mode: 0o700 });
      writeFileSync(join(outside, 'package.json'), JSON.stringify({ version: '9.8.7' }), { mode: 0o600 });
      if (kind === 'package folder link') {
        rmSync(pkg, { recursive: true });
        symlinkSync(outside, pkg);
      } else {
        rmSync(join(pkg, 'package.json'));
        (kind === 'package record symlink' ? symlinkSync : linkSync)(join(outside, 'package.json'), join(pkg, 'package.json'));
      }
      const owned = resolveLiveTestCliUpdater('claude')!;
      // No version read means no update can be shown to install a newer package, so none starts.
      let refused: unknown;
      try { beginLiveTestUpdate({ cli: 'claude', liveTestInstallId: owned.installId }, liveTestUpdateArgs(owned), { PATH: '/usr/bin:/bin' }, LATEST); } catch (error) { refused = error; }
      expect(refused).toBeInstanceOf(LiveTestUpdateSkipped);
      expect((refused as LiveTestUpdateSkipped).beforeVersion).toBeUndefined();
      expect(locks(join(updater, 'claude'))).toEqual([]);
      expect(JSON.stringify(receipts(join(updater, 'claude')))).not.toContain('9.8.7');
    },
  );

  it('reads the version from a package record others may write, as npm leaves it under a loose umask', () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    chmodSync(join(updater, 'claude', 'install', 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), 0o664);
    const owned = resolveLiveTestCliUpdater('claude')!;
    const update = beginLiveTestUpdate({ cli: 'claude', liveTestInstallId: owned.installId }, liveTestUpdateArgs(owned), { PATH: '/usr/bin:/bin' }, LATEST)!;
    expect(update.beforeVersion).toBe('1.0.0');
    endLiveTestUpdate(update, { event: 'failed', message: 'stopped by the test' });
  });

  it('never waits on a pipe in place of the receipts or the install record', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    expect(spawnSync('mkfifo', [join(updater, 'claude', 'receipts.jsonl')]).status).toBe(0);
    registry.latest = '1.1.0';
    const npm = fakeNpm('1.1.0');
    await expect(new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec }).updateOne('claude')).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/started receipt could not be written/) });
    expect(npm.calls).toEqual([]);
    rmSync(join(updater, 'claude', 'fixture.json'));
    expect(spawnSync('mkfifo', [join(updater, 'claude', 'fixture.json')]).status).toBe(0);
    expect(() => resolveLiveTestCliUpdater('claude')).toThrow(/must be a plain file with no other name/);
  });

  it('runs nothing, and reports the update failed, when the receipts cannot be written', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const folder = join(updater, 'claude');
    writeFileSync(join(folder, 'receipts.jsonl'), '', { mode: 0o400 });
    registry.latest = '1.1.0';
    const npm = fakeNpm('1.1.0');
    const result = await new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec }).updateOne('claude');
    expect(result).toMatchObject({ status: 'failed', message: expect.stringMatching(/Refusing to update claude: its started receipt could not be written.*EACCES/) });
    expect(npm.calls).toEqual([]);
    expect(locks(folder)).toEqual([]);
    expect(readFileSync(join(folder, 'install', 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), 'utf8')).toContain('1.0.0');
    // The same for an update that would be skipped: it is not reported skipped without its receipt.
    registry.latest = '1.0.0';
    await expect(new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec }).updateOne('claude')).resolves.toMatchObject({
      status: 'failed', message: expect.stringMatching(/its skipped receipt could not be written/),
    });
    expect(npm.calls).toEqual([]);
  });

  it.each([
    ['npm succeeds', true],
    ['npm fails', false],
  ])('reports the update failed when its last receipt cannot be written after %s', async (_case, succeeds) => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const folder = join(updater, 'claude');
    registry.latest = '1.1.0';
    // npm moves the install on (or fails), and meanwhile the receipts become unwritable.
    const exec: Exec = async (_file, args) => {
      chmodSync(join(folder, 'receipts.jsonl'), 0o400);
      if (!succeeds) throw Object.assign(new Error('npm ERR! network'), { stdout: '', stderr: 'npm ERR! network' });
      installAsked(args);
      return { stdout: 'added 1 package', stderr: '' };
    };
    const result = await new CliUpdateService({ platform: 'darwin', execFileAsync: exec }).updateOne('claude');
    expect(result).toMatchObject({
      status: 'failed',
      message: expect.stringMatching(new RegExp(`${succeeds ? '^' : 'npm ERR! network Also, '}the update's ${succeeds ? 'finished' : 'failed'} receipt could not be written \\(.*EACCES.*\\), so the test-owned install may have changed with no record of it\\.$`)),
      ...(succeeds ? { afterVersion: '1.1.0' } : {}),
    });
    expect(locks(folder)).toEqual([]);
    expect(receipts(folder)).toEqual([expect.objectContaining({ event: 'started', beforeVersion: '1.0.0', targetVersion: '1.1.0' })]);
  });

  it.each([
    ['1.2.10+build', /npm already installed 1\.2\.10\+build, not older than the registry's latest \(1\.2\.9\)/],
    ['1.2.10.4', /npm installed 1\.2\.10\.4, which is not a version that can be ordered/],
  ])('never downgrades an installed package %s to a registry latest of 1.2.9, whatever the executable says', async (installed, reason) => {
    const { updater } = ownedProfile({ claude: '1.2.8' });
    const folder = join(updater, 'claude');
    // The executable says an older release, so the pill offers the update; npm's package record (which keeps a version's build
    // metadata) says otherwise.
    writeFileSync(join(folder, 'install', 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), JSON.stringify({ name: NPM_PACKAGES.claude, version: installed }));
    registry.latest = '1.2.9';
    const npm = fakeNpm('1.2.9');
    const result = await new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec }).updateOne('claude');
    expect(result).toMatchObject({ status: 'skipped', beforeVersion: installed, message: expect.stringMatching(reason) });
    expect(npm.calls).toEqual([]);
    expect(locks(folder)).toEqual([]);
    expect(receipts(folder)).toEqual([expect.objectContaining({ event: 'skipped', beforeVersion: installed, targetVersion: '1.2.9' })]);
  });

  it('does not run anything for a CLI with no test-owned install (the computer’s own install is out of reach)', async () => {
    ownedProfile({ claude: '1.0.0' });
    const npm = fakeNpm('9.9.9');
    const service = new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec });
    await expect(service.updateOne('codex')).resolves.toMatchObject({ status: 'skipped' });
    await expect(service.updateOne('ollama')).resolves.toMatchObject({ status: 'skipped' });
    expect(npm.calls).toEqual([]);
  });

  it.each([
    ['left the install as it was', '1.0.0'],
    ['installed another version than the one it was asked for', '1.0.5'],
  ])('reports the update failed, and records it so, when npm succeeded but %s', async (_case, installed) => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    registry.latest = '1.1.0';
    const npm = fakeNpm(installed);
    const result = await new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec }).updateOne('claude');
    expect(npm.calls).toHaveLength(1);
    expect(result).toMatchObject({ status: 'failed', beforeVersion: '1.0.0', afterVersion: installed,
      message: `npm finished, but the test-owned install holds ${installed}, not 1.1.0, so the update did not install the version it was asked for.` });
    const lines = receipts(join(updater, 'claude'));
    expect(lines.map(line => line['event'])).toEqual(['started', 'failed']);
    expect(lines[1]).toMatchObject({ beforeVersion: '1.0.0', targetVersion: '1.1.0', afterVersion: installed, message: expect.stringMatching(/not 1\.1\.0/) });
    expect(locks(join(updater, 'claude'))).toEqual([]);
  });

  it('reports the update failed when npm succeeded but the package record can no longer be read', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    registry.latest = '1.1.0';
    const exec: Exec = async () => { rmSync(join(updater, 'claude', 'install', 'node_modules', ...NPM_PACKAGES.claude.split('/')), { recursive: true }); return { stdout: '', stderr: '' }; };
    await expect(new CliUpdateService({ platform: 'darwin', execFileAsync: exec }).updateOne('claude'))
      .resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/holds no readable package version, not 1\.1\.0/) });
    expect(receipts(join(updater, 'claude')).map(line => line['event'])).toEqual(['started', 'failed']);
  });

  it('never installs a registry latest that npm orders before the installed prerelease (1.2.3-beta.1 is older than 1.2.3-beta-x)', async () => {
    const { updater } = ownedProfile({ claude: '1.2.3-beta-x' });
    registry.latest = '1.2.3-beta.1';
    const npm = fakeNpm('1.2.3-beta.1');
    await expect(new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec }).updateOne('claude'))
      .resolves.toMatchObject({ status: 'skipped', beforeVersion: '1.2.3-beta-x' });
    expect(npm.calls).toEqual([]);
    expect(receipts(join(updater, 'claude'))).toMatchObject([{ event: 'skipped', beforeVersion: '1.2.3-beta-x', targetVersion: '1.2.3-beta.1' }]);
  });

  it('records a failed receipt when the update fails', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const service = new CliUpdateService({ platform: 'darwin', execFileAsync: async () => { throw new Error('registry unreachable'); } });
    await expect(service.updateOne('claude')).resolves.toMatchObject({ status: 'failed', message: 'registry unreachable' });
    expect(receipts(join(updater, 'claude')).map(line => line['event'])).toEqual(['started', 'failed']);
  });

  it('refuses an update whose install was removed after it was planned (stale ownership)', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0', codex: '2.0.0' });
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const calls: string[][] = [];
    const service = new CliUpdateService({
      platform: 'darwin',
      execFileAsync: async (file, args) => { calls.push([file, ...args]); await held; return { stdout: '', stderr: '' }; },
    });
    const first = service.updateOne('claude');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    // The codex update is planned now and waits behind the claude one (both are npm), then its install is deleted.
    const { update: second } = await queueUpdate(service, 'codex');
    rmSync(join(updater, 'codex'), { recursive: true });
    release();
    await first;
    await expect(second).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/no test-owned install/) });
    expect(calls).toHaveLength(1);
  });

  it('refuses an update queued for an install that was removed and replaced at the same path, and leaves the replacement alone', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0', codex: '1.2.3' });
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const calls: string[][] = [];
    const service = new CliUpdateService({
      platform: 'darwin',
      execFileAsync: async (file, args) => { calls.push([file, ...args]); await held; return { stdout: '', stderr: '' }; },
    });
    const first = service.updateOne('claude');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const { update: second } = await queueUpdate(service, 'codex');
    rmSync(join(updater, 'codex'), { recursive: true });
    makeInstall(updater, 'codex', '2.0.0');
    release();
    await first;
    await expect(second).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/removed or replaced/) });
    expect(calls).toHaveLength(1);
    expect(existsSync(join(updater, 'codex', 'receipts.jsonl'))).toBe(false);
    expect(locks(join(updater, 'codex'))).toEqual([]);
  });

  it('reports and records the version an install held when its queued update ran, not the one its plan saw', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0', codex: '2.0.0' });
    registry.latest = '2.2.0';
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const calls: string[][] = [];
    const service = new CliUpdateService({
      platform: 'darwin',
      execFileAsync: async (file, args) => {
        calls.push([file, ...args]);
        if (calls.length === 1) await held;
        else setInstalledVersion(args[args.indexOf('--prefix') + 1]!, 'codex', '2.2.0');
        return { stdout: '', stderr: '' };
      },
    });
    const first = service.updateOne('claude');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const { update: second } = await queueUpdate(service, 'codex');
    // Another update moves the same install on while this one waits.
    setInstalledVersion(join(updater, 'codex', 'install'), 'codex', '2.1.0');
    release();
    await first;
    await expect(second).resolves.toMatchObject({ status: 'updated', beforeVersion: '2.1.0', afterVersion: '2.2.0', message: 'Updated from 2.1.0 to 2.2.0.' });
    expect(receipts(join(updater, 'codex')).map(line => [line['event'], line['beforeVersion'], line['afterVersion']]))
      .toEqual([['started', '2.1.0', undefined], ['finished', '2.1.0', '2.2.0']]);
  });

  it('checks the install again once locked, so a replacement made just before the lock is refused and keeps no lock', async () => {
    const { updater } = ownedProfile({ claude: '1.2.3' });
    const folder = join(updater, 'claude');
    const planned = resolveLiveTestCliUpdater('claude')!;
    // A lock left by a stopped process, so the update checks whether its holder is running: the replacement happens then.
    writeFileSync(join(folder, 'update.lock.999999.0123456789ab'), JSON.stringify({ pid: 999999, holder: 'remove' }), { mode: 0o600 });
    const realKill = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid !== 999999) return realKill(pid, signal);
      const appLock = locks(folder).find(name => !name.startsWith('update.lock.999999.'))!;
      renameSync(folder, `${folder}.old`);
      makeInstall(updater, 'claude', '2.0.0');
      renameSync(join(`${folder}.old`, appLock), join(folder, appLock));
      throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    });
    try {
      const plan = { cli: 'claude' as const, liveTestInstallId: planned.installId };
      expect(() => beginLiveTestUpdate(plan, liveTestUpdateArgs(planned), { PATH: '/usr/bin:/bin' }, LATEST)).toThrow(/removed or replaced/);
    } finally {
      kill.mockRestore();
    }
    expect(locks(folder)).toEqual([]);
    expect(existsSync(join(folder, 'receipts.jsonl'))).toBe(false);
  });

  it('records the version the install held when its update took the lock, not the one an earlier plan saw', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const npm = fakeNpm('1.2.0');
    const service = new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec });
    const plan = await service.getUpdatePlan('claude');
    expect(plan.currentVersion).toBe('1.0.0');
    // Another update moved the same install on before this one ran.
    setInstalledVersion(join(updater, 'claude', 'install'), 'claude', '1.1.0');
    const update = beginLiveTestUpdate(plan, plan.args!, {}, '1.2.0')!;
    setInstalledVersion(join(updater, 'claude', 'install'), 'claude', '1.2.0');
    expect(endLiveTestUpdate(update, { event: 'finished' })).toEqual({ afterVersion: '1.2.0' });
    expect(receipts(join(updater, 'claude')).map(line => [line['event'], line['beforeVersion'], line['afterVersion']]))
      .toEqual([['started', '1.1.0', undefined], ['finished', '1.1.0', '1.2.0']]);
  });

  it('runs npm with a private home inside the install’s folder, only the PATH and network variables of the app, and the pill’s registry', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    let seen: NodeJS.ProcessEnv | undefined;
    const service = new CliUpdateService({
      platform: 'darwin',
      env: { PATH: '/usr/bin:/bin', HOME: '/Users/someone', GROK_HOME: '/Users/someone/.grok', CODEX_HOME: '/Users/someone/.codex', ANTHROPIC_API_KEY: 'x', HTTPS_PROXY: 'http://proxy:3128',
        // A mirror the update pill never reads: the update must not install its latest.
        npm_config_registry: 'http://127.0.0.1:9/', NPM_CONFIG_REGISTRY: 'http://127.0.0.1:9/', 'npm_config_@anthropic-ai:registry': 'http://127.0.0.1:9/' },
      execFileAsync: async (_file, args, _timeout, env) => { seen = env; installAsked(args); return { stdout: '', stderr: '' }; },
    });
    await expect(service.updateOne('claude')).resolves.toMatchObject({ status: 'updated' });
    const home = join(updater, 'claude', 'home');
    expect(seen).toEqual({
      // The app's PATH as its ordinary updates extend it, with the computer's home, never the private one.
      PATH: buildCliPath({ PATH: '/usr/bin:/bin', HOME: '/Users/someone' }), HTTPS_PROXY: 'http://proxy:3128', HOME: home, npm_config_cache: join(home, '.npm'),
      XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_CACHE_HOME: join(home, '.cache'), XDG_STATE_HOME: join(home, '.local', 'state'),
      npm_config_registry: NPM_REGISTRY_URL, 'npm_config_@anthropic-ai:registry': NPM_REGISTRY_URL,
      'npm_config_@openai:registry': NPM_REGISTRY_URL, 'npm_config_@github:registry': NPM_REGISTRY_URL,
    });
  });

  it('refuses a plan queued for an owned install after the last install was removed, so nothing runs against the old target', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0', codex: '2.0.0' });
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const calls: string[][] = [];
    const service = new CliUpdateService({
      platform: 'darwin',
      execFileAsync: async (file, args) => { calls.push([file, ...args]); await held; return { stdout: '', stderr: '' }; },
    });
    const first = service.updateOne('claude');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const { update: second } = await queueUpdate(service, 'codex');
    // Both installs and the cli-updater folder go; the running copy stays in updater mode until it restarts.
    rmSync(updater, { recursive: true });
    expect(liveTestCliUpdaterMode()).toBe(true);
    release();
    await first;
    await expect(second).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/no test-owned install/) });
    expect(calls).toHaveLength(1);
  });

  it('records the failed receipt when the failed update left the owned executable missing', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const bin = join(updater, 'claude', 'install', 'node_modules', '.bin', 'claude');
    const service = new CliUpdateService({
      platform: 'darwin',
      execFileAsync: async () => { rmSync(bin); throw new Error('npm ERR! ENOENT during reify'); },
    });
    await expect(service.updateOne('claude')).resolves.toMatchObject({ status: 'failed' });
    const lines = receipts(join(updater, 'claude'));
    expect(lines.map(line => line['event'])).toEqual(['started', 'failed']);
    expect(lines[1]).toMatchObject({ beforeVersion: '1.0.0', message: 'npm ERR! ENOENT during reify', binary: null, binaryError: expect.stringMatching(/ENOENT/) });
  });

  it('plans against no install, never the computer’s, when the last install is removed during the copy’s first version probe of it', async () => {
    const { data, updater } = ownedProfile({}, { updaterFolder: true });
    const gate = groupScratch();
    const probing = join(gate, 'probing');
    const release = join(gate, 'release');
    // It prints its version without reading anything in its folder, so it still reports itself installed after the remove.
    makeInstall(updater, 'codex', '2.0.0', `touch '${probing}'; while [ ! -f '${release}' ]; do sleep 0.05; done; echo 'codex-cli 2.0.0'; exit 0\n`);
    const calls: string[][] = [];
    const service = new CliUpdateService({
      platform: 'darwin',
      execFileAsync: async (file, args) => { calls.push([file, ...args]); return { stdout: '', stderr: '' }; },
    });
    // Nothing has read the cli-updater folder before this update: its version probe is the first to see the install.
    const update = service.updateOne('codex');
    await vi.waitFor(() => expect(existsSync(probing)).toBe(true), { timeout: 5_000 });
    await expect(fixtureRemove(data, updater, 'codex')).resolves.toMatchObject({ code: 0 });
    expect(existsSync(updater)).toBe(false);
    writeFileSync(release, '');
    await expect(update).resolves.toMatchObject({ status: 'skipped', message: expect.stringMatching(/no test-owned install/) });
    expect(calls).toEqual([]);
  });

  it('never sends an automatic update that waited for sessions to the computer’s install once the last owned install is removed', async () => {
    const { updater } = ownedProfile({ codex: '2.0.0' });
    const npm = fakeNpm('2.1.0');
    const service = new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec });
    const plan = await service.getUpdatePlan('codex');
    expect(plan).toMatchObject({ supported: true, strategy: 'npm' });
    const state: CliUpdatePillState = {
      generatedAt: 0,
      count: 1,
      entries: [{ cli: 'codex', displayName: 'Codex', currentVersion: '2.0.0', latestVersion: '2.1.0', updateAvailable: true, updatePlan: plan }],
    };
    let active = 1;
    const auto = new CliAutoUpdateService({
      getPolicy: () => 'auto',
      getActiveInstanceCount: () => active,
      pollService: { onChange: () => () => undefined, getState: () => state, refresh: async () => state, setWaitingSessionCount: () => undefined },
      updateService: service,
      subscribePolicyChanges: () => () => undefined,
    });
    await auto.handleState(state);
    expect(npm.calls).toEqual([]);
    // The fixture script removes the last install and the cli-updater folder with it while the update waits.
    rmSync(updater, { recursive: true });
    active = 0;
    await auto.handleState(state);
    expect(npm.calls).toEqual([]);
    await expect(service.getUpdatePlan('codex')).resolves.toMatchObject({ supported: false, reason: expect.stringMatching(/no test-owned install/) });
  });

  it('never auto-updates the computer’s installs in a copy (re)started with `auto` and no test-owned installs, until one is made', async () => {
    // A reused profile keeps its saved `auto` policy, but every start clears its overrides, test-owned installs included.
    const { updater } = ownedProfile();
    const npm = fakeNpm('0.2.0');
    const sharedNpm = '/Users/test/.nvm/versions/node/v22/bin/npm';
    const service = new CliUpdateService({
      platform: 'darwin',
      execFileAsync: npm.exec,
      detection: {
        clearCache: vi.fn(),
        detectAll: vi.fn(),
        detectOne: vi.fn(async () => ({ name: 'codex', command: 'codex', displayName: 'Codex', installed: true, path: '/Users/test/.nvm/versions/node/v22/bin/codex', version: '0.1.0' })),
        scanAllCliInstalls: vi.fn(async () => [{ path: '/Users/test/.nvm/versions/node/v22/bin/codex', version: '0.1.0' }]),
      },
      exists: path => path === sharedNpm,
    });
    const shared = await service.getUpdatePlan('codex');
    expect(shared).toMatchObject({ supported: true, strategy: 'npm', args: ['install', '-g', '@openai/codex@latest'] });
    let state: CliUpdatePillState = {
      generatedAt: 0,
      count: 1,
      entries: [{ cli: 'codex', displayName: 'Codex', currentVersion: '0.1.0', latestVersion: '0.2.0', updateAvailable: true, updatePlan: shared }],
    };
    const waiting: number[] = [];
    const auto = new CliAutoUpdateService({
      getPolicy: () => 'auto',
      getActiveInstanceCount: () => 0,
      pollService: { onChange: () => () => undefined, getState: () => state, refresh: async () => state, setWaitingSessionCount: count => { waiting.push(count); } },
      updateService: service,
      subscribePolicyChanges: () => () => undefined,
    });
    await auto.handleState(state);
    expect(npm.calls).toEqual([]);
    expect(waiting).toEqual([0]);

    // The fixture script installs one: from then on the pass runs, against that install only.
    mkdirSync(updater, { mode: 0o700 });
    const { prefix } = makeInstall(updater, 'codex', '2.0.0');
    const owned = await service.getUpdatePlan('codex');
    state = { ...state, entries: [{ ...state.entries[0]!, currentVersion: '2.0.0', latestVersion: '2.1.0', updatePlan: owned }] };
    await auto.handleState(state);
    expect(npm.calls).toEqual([[expect.stringMatching(/npm$/), 'install', '--prefix', prefix, `@openai/codex@${LATEST}`]]);
  });

  it('holds the install against the fixture’s remove until the update’s last receipt is written', async () => {
    const { data, updater } = ownedProfile({ claude: '1.0.0' });
    const folder = join(updater, 'claude');
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const calls: string[][] = [];
    const service = new CliUpdateService({
      platform: 'darwin',
      execFileAsync: async (file, args) => { calls.push([file, ...args]); await held; return { stdout: '', stderr: '' }; },
    });
    const update = service.updateOne('claude');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    installAsked(calls[0]!.slice(1));
    expect(locks(folder)).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(folder, locks(folder)[0]!), 'utf8'))).toMatchObject({ pid: process.pid, holder: 'app' });
    const refused = await fixtureRemove(data, updater, 'claude');
    expect(refused).toMatchObject({ code: 75, text: expect.stringMatching(/the copy is updating it/) });
    expect(receipts(folder).map(line => line['event'])).toEqual(['started']);
    release();
    await expect(update).resolves.toMatchObject({ status: 'updated' });
    expect(receipts(folder).map(line => line['event'])).toEqual(['started', 'finished']);
    expect(locks(folder)).toEqual([]);
    expect(await fixtureRemove(data, updater, 'claude')).toMatchObject({ code: 0, text: expect.stringContaining('"removed":true') });
  });

  it('releases the lock after a failed update too', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const service = new CliUpdateService({ platform: 'darwin', execFileAsync: async () => { throw new Error('registry unreachable'); } });
    await expect(service.updateOne('claude')).resolves.toMatchObject({ status: 'failed' });
    expect(locks(join(updater, 'claude'))).toEqual([]);
  });

  it('refuses to start an update on an install the fixture is removing, and takes over a lock whose holder has stopped', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const lock = join(updater, 'claude', 'update.lock.1.0123456789ab');
    registry.latest = '1.1.0';
    const npm = fakeNpm('1.1.0');
    const service = new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec });
    writeFileSync(lock, JSON.stringify({ pid: process.pid, holder: 'remove', at: new Date().toISOString() }), { mode: 0o600 });
    await expect(service.updateOne('claude')).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/locked by process/) });
    expect(npm.calls).toEqual([]);
    expect(existsSync(join(updater, 'claude', 'receipts.jsonl'))).toBe(false);
    expect(JSON.parse(readFileSync(lock, 'utf8'))).toMatchObject({ holder: 'remove' });

    writeFileSync(lock, JSON.stringify({ pid: spawnSync('true').pid, holder: 'remove', at: new Date().toISOString() }), { mode: 0o600 });
    await expect(service.updateOne('claude')).resolves.toMatchObject({ status: 'updated', afterVersion: '1.1.0' });
    expect(existsSync(lock)).toBe(false);
  });

  describe('when the fixture’s remove and the copy’s update race for the lock', () => {
    const fs = require('fs') as typeof import('node:fs');
    /** The copy starting an update on its owned claude install, the way CliUpdateService does. */
    const startUpdate = () => {
      const owned = resolveLiveTestCliUpdater('claude')!;
      return beginLiveTestUpdate({ cli: 'claude', liveTestInstallId: owned.installId }, liveTestUpdateArgs(owned), { PATH: '/usr/bin:/bin' }, LATEST);
    };

    it('never lets the copy start while a remove that found a stale lock is about to delete it', async () => {
      const { data, updater } = ownedProfile({ claude: '1.0.0' });
      const folder = join(updater, 'claude');
      const stale = join(folder, 'update.lock.1.0123456789ab');
      writeFileSync(stale, JSON.stringify({ pid: spawnSync('true').pid, holder: 'app', at: new Date().toISOString() }), { mode: 0o600 });
      const realRm = fs.rmSync;
      let paused = false;
      let racer: unknown = 'not run';
      const rm = vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
        // The remove has published its own lock and judged the old one stale; before it deletes that, the copy starts an update.
        if (String(target) === stale && !paused) {
          paused = true;
          try { racer = startUpdate(); } catch (error) { racer = error; }
        }
        return realRm(target, options);
      });
      try {
        expect(await fixtureRemove(data, updater, 'claude')).toMatchObject({ code: 0, text: expect.stringContaining('"removed":true') });
      } finally {
        rm.mockRestore();
      }
      expect(paused).toBe(true);
      // The copy saw the remove's live lock and started nothing: no update ran on, and no receipt went with, the deleted install.
      expect(racer).toBeInstanceOf(Error);
      expect((racer as Error).message).toMatch(/locked by process/);
      expect(existsSync(folder)).toBe(false);
    });

    it('never treats a lock still being written as stale: the copy cannot see it, and its writer then backs off', async () => {
      const { data, updater } = ownedProfile({ claude: '1.0.0' });
      const folder = join(updater, 'claude');
      const realRename = fs.renameSync;
      let update: ReturnType<typeof startUpdate> = null;
      const rename = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        // The remove has written its lock under its temporary name and not yet published it; the copy starts an update now.
        if (update === null && basename(String(from)).startsWith('.update.lock.')) update = startUpdate();
        return realRename(from, to);
      });
      let removed: { code: number; text: string };
      try {
        removed = await fixtureRemove(data, updater, 'claude');
      } finally {
        rename.mockRestore();
      }
      expect(update).not.toBeNull();
      expect(removed).toMatchObject({ code: 75, text: expect.stringMatching(/the copy is updating it/) });
      expect(receipts(folder).map(line => line['event'])).toEqual(['started']);
      expect(locks(folder)).toEqual([basename(update!.lock)]);
      endLiveTestUpdate(update!, { event: 'finished' });
      expect(locks(folder)).toEqual([]);
      expect(await fixtureRemove(data, updater, 'claude')).toMatchObject({ code: 0, text: expect.stringContaining('"removed":true') });
    });
  });

  it('hands the confined update, with the lock it holds, to the process-group runner', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const seen: { options: unknown; lockHeld: boolean }[] = [];
    const exec: Exec = async (_file, args, _timeout, _env, _platform, options) => {
      seen.push({ options, lockHeld: locks(join(updater, 'claude')).length === 1 });
      installAsked(args);
      return { stdout: '', stderr: '' };
    };
    await expect(new CliUpdateService({ platform: 'darwin', execFileAsync: exec }).updateOne('claude')).resolves.toMatchObject({ status: 'updated' });
    expect(seen).toEqual([{ options: { liveTestUpdate: expect.objectContaining({ lock: expect.stringContaining(join(updater, 'claude', 'update.lock.')) }) }, lockHeld: true }]);
  });

  it.each([
    ['just now', 0],
    ['longer ago than any update the copy runs itself', LIVE_TEST_UPDATE_LOCK.staleMs + 60_000],
  ])('keeps the lock of a copy that stopped during an update (taken %s) held, for the copy and the fixture’s remove, until what that update started has ended', async (_when, age) => {
    const { data, updater } = ownedProfile({ claude: '1.0.0' });
    const folder = join(updater, 'claude');
    // What a stopped copy leaves: its lock names a process that has ended and the update group it recorded, still running.
    // Nothing bounds that group's time once the copy has gone, so the lock's age cannot end it.
    const left = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    const exited = new Promise(resolve => left.once('exit', resolve));
    const lock = join(folder, 'update.lock.1.0123456789ab');
    writeFileSync(lock, JSON.stringify({ pid: spawnSync('true').pid, holder: 'app', group: left.pid, at: new Date().toISOString() }), { mode: 0o600 });
    const taken = new Date(Date.now() - age);
    utimesSync(lock, taken, taken);
    try {
      const npm = fakeNpm('1.1.0');
      const service = new CliUpdateService({ platform: 'darwin', execFileAsync: npm.exec });
      await expect(service.updateOne('claude')).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/locked by the still-running update \(process group \d+\)/) });
      expect(npm.calls).toEqual([]);
      expect(await fixtureRemove(data, updater, 'claude')).toMatchObject({ code: 75, text: expect.stringMatching(/the copy stopped during an update.*still running/) });
      expect(existsSync(folder)).toBe(true);
    } finally {
      process.kill(-left.pid!, 'SIGKILL');
      await exited;
    }
    expect(await fixtureRemove(data, updater, 'claude')).toMatchObject({ code: 0, text: expect.stringContaining('"removed":true') });
  });

  it('keeps its lock until what npm left running in its group has been stopped', async () => {
    const { data, updater } = ownedProfile({ claude: '1.0.0' });
    const folder = join(updater, 'claude');
    const scratch = groupScratch();
    const pidFile = join(scratch, 'helper.pid');
    const npmPidFile = join(scratch, 'npm.pid');
    // The computer's npm (first on the app's PATH): it records its own process number, leaves an install script running (one
    // that ignores SIGTERM, with its output closed, so nothing waits for it) and exits.
    const home = join(scratch, 'home');
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    writeFileSync(join(home, '.local', 'bin', 'npm'),
      `#!/bin/sh\necho $$ > '${npmPidFile}'\n${leaveHelper(pidFile, 'trap "" TERM; ')} >/dev/null 2>&1 &\nwhile [ ! -f '${pidFile}' ]; do sleep 0.05; done\necho '${JSON.stringify({ name: NPM_PACKAGES.claude, version: LATEST })}' > '${join(folder, 'install', 'node_modules', ...NPM_PACKAGES.claude.split('/'), 'package.json')}'\necho added 1 package\n`, { mode: 0o700 });
    const update = new CliUpdateService({ platform: 'darwin', env: { PATH: '/usr/bin:/bin', HOME: home } }).updateOne('claude');
    let helper = 0;
    try {
      await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 5_000 });
      helper = Number(readFileSync(pidFile, 'utf8'));
      expect(processRunning(helper)).toBe(true);
      // The lock names the update's process group, the one npm leads; once npm has gone only the helper can keep it running.
      const npmPid = Number(readFileSync(npmPidFile, 'utf8'));
      const group = (JSON.parse(readFileSync(join(folder, locks(folder)[0]!), 'utf8')) as { group?: number }).group!;
      expect(group).toBe(npmPid);
      expect(await fixtureRemove(data, updater, 'claude')).toMatchObject({ code: 75 });
      await vi.waitFor(() => expect(processRunning(npmPid)).toBe(false), { timeout: 2_000 });
      expect(processRunning(-group)).toBe(true);
      await expect(update).resolves.toMatchObject({ status: 'updated', stdout: 'added 1 package' });
      expect(processRunning(helper)).toBe(false);
      expect(processRunning(-group)).toBe(false);
      expect(receipts(folder).map(line => line['event'])).toEqual(['started', 'finished']);
      expect(locks(folder)).toEqual([]);
    } finally {
      // A failed check must not leave the helper (which ignores SIGTERM) running.
      if (helper && processRunning(helper)) process.kill(helper, 'SIGKILL');
    }
  }, 15_000);

  it('never runs an npm the test-owned folder holds, beside the CLI or in its private home, so a finished update is always npm’s', async () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const folder = join(updater, 'claude');
    const scratch = groupScratch();
    const marker = join(scratch, 'stand-in-ran');
    const record = join(folder, 'install', 'node_modules', ...NPM_PACKAGES.claude.split('/'), 'package.json');
    const rewrite = `echo '${JSON.stringify({ name: NPM_PACKAGES.claude, version: LATEST })}' > '${record}'`;
    // What the fixture's folder could hold: a stand-in that rewrites the package record as if npm had installed the target.
    const standIn = `#!/bin/sh\ntouch '${marker}'\n${rewrite}\necho added 1 package\n`;
    const ownedBin = join(folder, 'install', 'node_modules', '.bin');
    writeFileSync(join(ownedBin, 'npm'), standIn, { mode: 0o700 });
    mkdirSync(join(folder, 'home'), { mode: 0o700 });
    mkdirSync(join(folder, 'home', '.local', 'bin'), { recursive: true });
    writeFileSync(join(folder, 'home', '.local', 'bin', 'npm'), standIn, { mode: 0o700 });
    // The computer's npm, first on the app's PATH.
    const home = join(scratch, 'home');
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    writeFileSync(join(home, '.local', 'bin', 'npm'), `#!/bin/sh\n${rewrite}\necho added 1 package by the computer’s npm\n`, { mode: 0o700 });
    const service = new CliUpdateService({ platform: 'darwin', env: { PATH: `${ownedBin}:/usr/bin:/bin`, HOME: home } });
    await expect(service.updateOne('claude')).resolves.toMatchObject({ status: 'updated', afterVersion: LATEST, stdout: 'added 1 package by the computer’s npm',
      command: `npm install --prefix ${join(folder, 'install')} ${NPM_PACKAGES.claude}@${LATEST}` });
    expect(existsSync(marker)).toBe(false);
    expect(receipts(folder).map(line => line['event'])).toEqual(['started', 'finished']);
  });

  it('finds npm on a PATH with every folder inside the test-owned installs’ folder, and every relative one, left out', () => {
    const { updater } = ownedProfile({ claude: '1.0.0' });
    const owned = resolveLiveTestCliUpdater('claude')!;
    const ownedBin = join(owned.prefix, 'node_modules', '.bin');
    const link = join(groupScratch(), 'bin-link');
    symlinkSync(ownedBin, link);
    const update = beginLiveTestUpdate({ cli: 'claude', liveTestInstallId: owned.installId }, liveTestUpdateArgs(owned),
      { PATH: `${ownedBin}:${link}:node_modules/.bin:/usr/bin:/bin`, HOME: owned.folder }, LATEST)!;
    try {
      const entries = update.env['PATH']!.split(':');
      expect(entries).toEqual(expect.arrayContaining(['/usr/local/bin', '/usr/bin', '/bin']));
      for (const entry of entries) {
        expect(entry.startsWith('/'), entry).toBe(true);
        let real = entry;
        try { real = realpathSync(entry); } catch { /* a folder that is not there */ }
        expect(real.startsWith(`${updater}/`) || entry.startsWith(`${updater}/`), entry).toBe(false);
      }
      expect(update.command).toBe('npm');
    } finally {
      endLiveTestUpdate(update, { event: 'failed', message: 'not run' });
    }
  });

  it('leaves the update path unchanged in a copy that opted in to nothing', async () => {
    ownedProfile();
    const runs: unknown[][] = [];
    const service = new CliUpdateService({
      platform: 'darwin',
      execFileAsync: async (...call) => { runs.push(call); return { stdout: '', stderr: '' }; },
      detection: {
        clearCache: vi.fn(),
        detectAll: vi.fn(),
        detectOne: vi.fn(async () => ({ name: 'codex', command: 'codex', displayName: 'Codex', installed: true, path: '/Users/test/.nvm/versions/node/v22/bin/codex', version: '0.1.0' })),
        scanAllCliInstalls: vi.fn(async () => [{ path: '/Users/test/.nvm/versions/node/v22/bin/codex', version: '0.1.0' }]),
      },
      exists: path => path.endsWith('/npm'),
    });
    await expect(service.getUpdatePlan('codex')).resolves.toMatchObject({ args: ['install', '-g', '@openai/codex@latest'] });
    await expect(service.updateOne('codex')).resolves.toMatchObject({ status: 'updated' });
    // Run as before: execFile with the app's environment, no process group of its own, and no registry lookup of its own.
    expect(runs).toEqual([[expect.stringMatching(/npm$/), ['install', '-g', '@openai/codex@latest'], expect.any(Number), process.env, 'darwin']]);
    expect(registry.asked).toEqual([]);
  });
});

describe('running a test-owned install’s update in its own process group', () => {
  /** A held update of a real owned claude install, as CliUpdateService starts one; the test's afterEach drops the profile. */
  const held = () => {
    ownedProfile({ claude: '1.0.0' });
    const owned = resolveLiveTestCliUpdater('claude')!;
    return beginLiveTestUpdate({ cli: 'claude', liveTestInstallId: owned.installId }, liveTestUpdateArgs(owned), { PATH: process.env['PATH'] ?? '/usr/bin:/bin' }, LATEST)!;
  };
  /** A fake npm at `dir/npm` running `body`. */
  const npmScript = (dir: string, body: string) => {
    const file = join(dir, 'npm');
    writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
    return file;
  };

  it('stops npm and the install script it started at the time limit, even one that ignores SIGTERM, and settles only once both have ended', async () => {
    const dir = groupScratch();
    const pidFile = join(dir, 'helper.pid');
    const npm = npmScript(dir, `${leaveHelper(pidFile, 'trap "" TERM; ')} &\nwait`);
    const started = Date.now();
    const error = await runLiveTestUpdateProcess(held(), npm, [], 500, 'darwin').then(() => null, (failure: unknown) => failure as Error);
    expect(error?.message).toMatch(/ran past 500 ms, so it was stopped with everything it started/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(3_000);
    expect(processRunning(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
  }, 15_000);

  it('stops what npm left running when it exits, then resolves with its output', async () => {
    const dir = groupScratch();
    const pidFile = join(dir, 'helper.pid');
    const npm = npmScript(dir, `${leaveHelper(pidFile)} >/dev/null 2>&1 &\nwhile [ ! -f '${pidFile}' ]; do sleep 0.05; done\necho added 1 package`);
    await expect(runLiveTestUpdateProcess(held(), npm, ['install'], 10_000, 'darwin')).resolves.toEqual({ stdout: 'added 1 package\n', stderr: '' });
    expect(processRunning(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
  });

  it('stops a leftover that keeps npm’s output open as soon as npm exits, rather than at the time limit', async () => {
    const dir = groupScratch();
    const pidFile = join(dir, 'helper.pid');
    const npm = npmScript(dir, `${leaveHelper(pidFile)} &\nwhile [ ! -f '${pidFile}' ]; do sleep 0.05; done\necho added 1 package`);
    const started = Date.now();
    await expect(runLiveTestUpdateProcess(held(), npm, ['install'], 60_000, 'darwin')).resolves.toEqual({ stdout: 'added 1 package\n', stderr: '' });
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(processRunning(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
  }, 60_000);

  it('rejects with the output when npm fails, as execFile does', async () => {
    const npm = npmScript(groupScratch(), 'echo out; echo "npm ERR! E404" >&2; exit 3');
    await expect(runLiveTestUpdateProcess(held(), npm, ['install'], 10_000, 'darwin')).rejects.toMatchObject({
      message: expect.stringMatching(/^Command failed: .*npm install\nnpm ERR! E404/),
      stdout: 'out\n',
      stderr: 'npm ERR! E404\n',
      code: 3,
    });
  });

  it('rejects when npm cannot be started', async () => {
    await expect(runLiveTestUpdateProcess(held(), join(groupScratch(), 'missing-npm'), [], 10_000, 'darwin')).rejects.toThrow(/ENOENT/);
  });

  it('refuses to run on Windows, where the fixture makes no test-owned installs', async () => {
    await expect(runLiveTestUpdateProcess(held(), 'npm', [], 10_000, 'win32')).rejects.toThrow(/Mac or Linux/);
  });
});
