import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLI_REGISTRY } from '../../src/main/cli/cli-registry';
import { CLI_UPDATE_SPECS, NPM_REGISTRY_URL } from '../../src/main/cli/cli-update-specs';
import { compareSemverVersions } from '../../src/main/cli/semver';
import { LIVE_TEST_ENV_PASSTHROUGH, LIVE_TEST_NPM_REGISTRY_ENV, LIVE_TEST_UPDATE_LOCK, LIVE_TEST_UPDATER_CLIS } from '../../src/main/cli/live-test-cli-updater';

const require = createRequire(import.meta.url);

type Run = (file: string, args: string[], options?: { env?: Record<string, string | undefined>; cwd?: string }) => Promise<{ code: number; stdout: string; stderr: string; failed?: boolean }>;
interface Deps { run?: Run; searchDirs?: string[]; alive?: (pid: number) => boolean; groupAlive?: (group: number) => boolean }
const fixture = require('./cli-updater-fixture.js') as {
  parse(argv: string[]): { action: string; cli: string; version: string | null };
  ownedPaths(data: string | undefined): { data: string; overrides: string; updater: string };
  main(argv: string[], env: Record<string, string | undefined>, write: (text: string) => void, deps?: Deps): Promise<number>;
  installsInUse(updater: string, deps?: Deps): { folder: string; reason: string }[];
  compare(left: string, right: string): number;
  CLIS: Record<string, { npmPackage: string; command: string; versionPattern: RegExp }>;
  CLI_ENV_PASSTHROUGH: string[];
  NPM_REGISTRY_ENV: Record<string, string>;
  UPDATE_LOCK: { prefix: string; staleMs: number };
};

const launcher = require('./live-test-copy.js') as {
  prepareOwner(owner: { root: string; data: string; executablePath: string; mode: string; tree: string; port: number }): unknown;
  overridesBeingCleared(dataPath: string, alive?: (pid: number) => boolean): number | null;
  CLEARING_OVERRIDES: { prefix: string; staleMs: number };
};

const folders: string[] = [];
afterEach(() => { vi.restoreAllMocks(); folders.splice(0).forEach(folder => rmSync(folder, { recursive: true, force: true })); });

/** A copy's data folder, made as a running copy has it. */
function freshData(): string {
  const data = `/tmp/aio-lt-cu-${randomBytes(5).toString('hex')}`;
  folders.push(data);
  mkdirSync(data, { mode: 0o700 });
  writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: realpathSync(data) }), { mode: 0o600 });
  return data;
}

/** The record `install` writes for `cli`, as it writes it (before anything else) into `folder`. */
function writeRecord(folder: string, cli: 'claude' | 'codex' | 'copilot'): void {
  const record = { schemaVersion: 2, cli, npmPackage: fixture.CLIS[cli]!.npmPackage, installedVersion: '1.5.0', installId: randomBytes(8).toString('hex') };
  writeFileSync(join(folder, 'fixture.json'), JSON.stringify(record), { mode: 0o600 });
}

/** The computer: its own `claude` reports `shared` (null: none), the registry's latest is `latest`, and npm installs what it is asked for. */
function fakeRun(options: { shared?: string | null; latest?: string; npmFails?: boolean; installs?: string }) {
  const calls: string[][] = [];
  const envs: (Record<string, string | undefined> | undefined)[] = [];
  // The computer's folders: one with a `claude` in it when the computer has one.
  const bin = mkdtempSync(join(tmpdir(), 'cu-bin-'));
  folders.push(bin);
  if (options.shared) writeFileSync(join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o700 });
  const run: Run = async (file, args, runOptions) => {
    calls.push([file, ...args]);
    envs.push(runOptions?.env);
    if (file === 'npm' && args[0] === 'view') return { code: 0, stdout: `${options.latest ?? '2.0.0'}\n`, stderr: '' };
    if (file === 'npm' && args[0] === 'install') {
      if (options.npmFails) return { code: 1, stdout: '', stderr: 'E404 not found' };
      const prefix = args[args.indexOf('--prefix') + 1]!;
      const spec = args[args.length - 1]!;
      const at = spec.lastIndexOf('@');
      const pkg = spec.slice(0, at);
      mkdirSync(join(prefix, 'node_modules', pkg), { recursive: true });
      writeFileSync(join(prefix, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, version: options.installs ?? spec.slice(at + 1) }));
      // As npm lays it out: the command is a link to the package's own script, which prints the version built into it.
      writeFileSync(join(prefix, 'node_modules', pkg, 'cli.js'), `#!/bin/sh\necho "${options.installs ?? spec.slice(at + 1)} (Claude Code)"\n`, { mode: 0o700 });
      mkdirSync(join(prefix, 'node_modules', '.bin'), { recursive: true });
      const command = Object.values(fixture.CLIS).find(cli => cli.npmPackage === pkg)?.command ?? 'claude';
      symlinkSync(join('..', pkg, 'cli.js'), join(prefix, 'node_modules', '.bin', command));
      return { code: 0, stdout: '', stderr: '' };
    }
    // The test-owned install's own executable (status runs it as the copy would) really runs, so a missing or failing one
    // fails here as it would for the copy.
    if (args[0] === '--version' && file.includes('/cli-updater/')) {
      // As the script's own run: a program that could not start resolves `failed`, its reason (naming the path) as stderr.
      const result = spawnSync(file, args, { env: runOptions?.env, cwd: runOptions?.cwd, encoding: 'utf8' });
      if (result.error) return { code: 1, stdout: '', stderr: `spawn ${file} ${(result.error as NodeJS.ErrnoException).code}`, failed: true };
      return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    }
    if (args[0] === '--version') {
      return options.shared ? { code: 0, stdout: `${options.shared} (Claude Code)\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'not found' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  return { run, calls, envs, deps: { run, searchDirs: [bin] } as Deps };
}

async function run(argv: string[], data: string | undefined, deps: Deps = {}, env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const code = await fixture.main(argv, { AIO_DEV_USER_DATA_PATH: data, ...env }, text => out.push(text), deps);
  return { code, text: out.join('') };
}

const json = (text: string) => JSON.parse(text) as Record<string, unknown>;
/** The update lock files in an install's folder. */
const locks = (folder: string) => readdirSync(folder).filter(name => name.startsWith('update.lock.'));

describe('cli-updater-fixture.js arguments', () => {
  it('names the CLIs, packages and commands the app expects', () => {
    for (const [cli, spec] of Object.entries(fixture.CLIS)) {
      expect(spec.npmPackage, cli).toBe(CLI_UPDATE_SPECS[cli as keyof typeof CLI_UPDATE_SPECS]?.npmPackage);
      expect(spec.command, cli).toBe(CLI_REGISTRY[cli as keyof typeof CLI_REGISTRY]?.command);
      expect(spec.versionPattern.source, cli).toBe(CLI_REGISTRY[cli as keyof typeof CLI_REGISTRY]?.versionPattern.source);
      expect(spec.versionPattern.flags, cli).toBe(CLI_REGISTRY[cli as keyof typeof CLI_REGISTRY]?.versionPattern.flags);
    }
  });

  it('orders versions as the app does', () => {
    const versions = ['0.100.0', '0.100.0-beta.1', '0.100.0-beta.2', '0.100.0-beta.10', '0.100.0-alpha', '0.100.0-alpha.1', '0.100.0-1',
      '0.99.9', '1.0.0', 'v1.0.0', '1.0', '1.0.0+build.5', '1.0.0-beta-2', '1.2.3-beta-x', '1.2.3-beta.1', '1.0.0-Beta', '2.10.0', '2.9.0', 'not-a-version', '1.0.0.0', ' 1.0.1 ',
      '1.2.10+build', '1.2.9', '1.2.3+build-1', '1.2.3-rc.1+b.2'];
    for (const left of versions) {
      for (const right of versions) {
        expect(Math.sign(fixture.compare(left, right)), `${left} vs ${right}`).toBe(Math.sign(compareSemverVersions(left, right)));
      }
    }
    // npm's order: `beta-x` is one identifier, after `beta`, so the beta-x install is the newer and no update is offered.
    expect(Math.sign(fixture.compare('1.2.3-beta-x', '1.2.3-beta.1'))).toBe(1);
    // npm's order too: build metadata plays no part, so 1.2.10+build is newer than 1.2.9, not before it as text.
    expect(Math.sign(fixture.compare('1.2.10+build', '1.2.9'))).toBe(1);
    expect(fixture.compare('1.2.3+build-1', '1.2.3')).toBe(0);
  });

  it('supports the CLIs the app supports, and keeps npm’s environment list equal to the app’s', () => {
    expect(Object.keys(fixture.CLIS).sort()).toEqual([...LIVE_TEST_UPDATER_CLIS].sort());
    expect(fixture.CLI_ENV_PASSTHROUGH).toEqual([...LIVE_TEST_ENV_PASSTHROUGH]);
    expect(fixture.NPM_REGISTRY_ENV).toEqual({ ...LIVE_TEST_NPM_REGISTRY_ENV });
    // The plain registry and the scope of every package the fixture holds, all the update pill's.
    expect(Object.keys(fixture.NPM_REGISTRY_ENV).sort()).toEqual(['npm_config_@anthropic-ai:registry', 'npm_config_@github:registry', 'npm_config_@openai:registry', 'npm_config_registry']);
    expect(new Set(Object.values(fixture.NPM_REGISTRY_ENV))).toEqual(new Set([NPM_REGISTRY_URL]));
    expect(fixture.UPDATE_LOCK).toEqual({ ...LIVE_TEST_UPDATE_LOCK });
  });

  it('accepts the three actions and refuses anything else', () => {
    expect(fixture.parse(['install', '--cli', 'claude', '--version', '1.2.3'])).toMatchObject({ action: 'install', cli: 'claude', version: '1.2.3' });
    expect(fixture.parse(['status', '--cli', 'codex'])).toMatchObject({ action: 'status', cli: 'codex' });
    for (const argv of [[], ['start'], ['install'], ['install', '--cli', 'opencode'], ['install', '--cli', 'grok'], ['install', '--cli', 'claude', '--version', 'latest'],
      ['install', '--cli', 'claude', '--version', '1.2'], ['status', '--cli', 'claude', '--version', '1.2.3'], ['remove', '--cli'], ['install', '--cli', 'claude', '--global', 'yes']]) {
      expect(() => fixture.parse(argv), argv.join(' ')).toThrow();
    }
  });
});

describe('cli-updater-fixture.js ownership', () => {
  it('refuses anything but an owned copy’s profile and touches nothing', async () => {
    const npm = fakeRun({});
    for (const data of [undefined, '/Users/someone/Library/Application Support/Harness', '/tmp/aio-lt-x/../../etc', '/tmp/not-owned']) {
      expect((await run(['install', '--cli', 'claude'], data, npm)).code, String(data)).toBe(2);
    }
    const missing = `/tmp/aio-lt-cu-${randomBytes(5).toString('hex')}`;
    expect((await run(['install', '--cli', 'claude'], missing, npm)).code).toBe(2);
    expect(existsSync(missing)).toBe(false);
  });

  it('refuses a folder with no profile marker', async () => {
    const data = `/tmp/aio-lt-cu-${randomBytes(5).toString('hex')}`;
    folders.push(data);
    mkdirSync(data, { mode: 0o700 });
    expect((await run(['install', '--cli', 'claude'], data, fakeRun({}).deps)).code).toBe(2);
    expect(readdirSync(data)).toEqual([]);
  });

  it('refuses an overrides folder that is a link', async () => {
    const data = freshData();
    const outside = `${data}-outside`;
    folders.push(outside);
    mkdirSync(outside, { mode: 0o700 });
    symlinkSync(outside, join(data, 'live-test-overrides'));
    expect((await run(['install', '--cli', 'claude'], data, fakeRun({}).deps)).code).toBe(2);
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe('cli-updater-fixture.js install', () => {
  it('installs the version the computer runs, into the copy’s own folder, and says what the registry’s latest is', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    const result = await run(['install', '--cli', 'claude'], data, computer.deps);
    expect(result.code).toBe(0);
    const folder = join(realpathSync(data), 'live-test-overrides', 'cli-updater', 'claude');
    expect(json(result.text)).toMatchObject({ installed: true, installedVersion: '1.4.0', computerVersion: '1.4.0', registryLatest: '1.5.0', folder: expect.stringContaining('/cli-updater/claude') });
    expect(JSON.parse(readFileSync(join(folder, 'fixture.json'), 'utf8'))).toEqual({ schemaVersion: 2, cli: 'claude', npmPackage: '@anthropic-ai/claude-code', installedVersion: '1.4.0', installId: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(existsSync(join(folder, 'install', 'node_modules', '.bin', 'claude'))).toBe(true);
    const npmInstall = computer.calls.find(call => call[1] === 'install')!;
    expect(npmInstall.slice(1, 3)).toEqual(['install', '--prefix']);
    expect(npmInstall[3]).toContain('/live-test-overrides/cli-updater/.building-claude-');
    expect(npmInstall.at(-1)).toBe('@anthropic-ai/claude-code@1.4.0');
    expect(readdirSync(dirname(folder))).toEqual(['claude']);
  });

  it('installs the latest when the computer already runs it', async () => {
    const result = await run(['install', '--cli', 'claude'], freshData(), fakeRun({ shared: '1.5.0', latest: '1.5.0' }).deps);
    expect(json(result.text)).toMatchObject({ installedVersion: '1.5.0', registryLatest: '1.5.0' });
  });

  it('installs the registry’s latest when the computer has none', async () => {
    const result = await run(['install', '--cli', 'claude'], freshData(), fakeRun({ shared: null, latest: '1.5.0' }).deps);
    expect(json(result.text)).toMatchObject({ installedVersion: '1.5.0', computerVersion: null });
  });

  it('refuses a downgrade made to create a test, and a version that does not exist yet', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    const older = await run(['install', '--cli', 'claude', '--version', '1.3.9'], data, computer.deps);
    expect(older.code).toBe(2);
    expect(older.text).toMatch(/downgrade/);
    const newer = await run(['install', '--cli', 'claude', '--version', '1.5.1'], data, computer.deps);
    expect(newer.code).toBe(2);
    expect(newer.text).toMatch(/newer than the registry/);
    expect(computer.calls.some(call => call[1] === 'install')).toBe(false);
    expect(existsSync(join(data, 'live-test-overrides'))).toBe(false);
  });

  it('runs npm with a private home and none of the computer’s variables, so an install script cannot reach its installs', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    const env = { PATH: '/usr/bin:/bin', HOME: '/Users/someone', GROK_HOME: '/Users/someone/.grok', CLAUDE_CONFIG_DIR: '/Users/someone/.claude', OPENAI_API_KEY: 'x', HTTPS_PROXY: 'http://proxy:3128' };
    expect((await run(['install', '--cli', 'claude'], data, computer.deps, env)).code).toBe(0);
    const npmEnv = computer.envs[computer.calls.findIndex(call => call[1] === 'install')]!;
    const home = npmEnv['HOME']!;
    expect(home).toContain('/live-test-overrides/cli-updater/.building-claude-');
    expect(npmEnv).toMatchObject({ PATH: '/usr/bin:/bin', HTTPS_PROXY: 'http://proxy:3128', npm_config_cache: `${home}/.npm`, XDG_CONFIG_HOME: `${home}/.config` });
    for (const key of ['GROK_HOME', 'CLAUDE_CONFIG_DIR', 'OPENAI_API_KEY', 'AIO_DEV_USER_DATA_PATH']) expect(npmEnv, key).not.toHaveProperty(key);
    // The private home goes with the install, so the app's update uses the same one.
    expect(existsSync(join(data, 'live-test-overrides', 'cli-updater', 'claude', 'home'))).toBe(true);
  });

  it('looks up the registry and the computer’s version with a private home inside the profile, and deletes it afterwards', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    // The shell names a mirror the copy's update pill never reads: no npm here may use it.
    const env = { PATH: '/usr/bin:/bin', HOME: '/Users/someone', OPENAI_API_KEY: 'x', npm_config_cache: '/Users/someone/.npm',
      npm_config_registry: 'http://127.0.0.1:9/', NPM_CONFIG_REGISTRY: 'http://127.0.0.1:9/', 'npm_config_@anthropic-ai:registry': 'http://127.0.0.1:9/' };
    expect((await run(['install', '--cli', 'claude'], data, computer.deps, env)).code).toBe(0);
    expect((await run(['status', '--cli', 'claude'], data, computer.deps, env)).code).toBe(0);
    const owned = (call: string[]) => call[0]!.includes('/cli-updater/');
    const lookups = computer.calls.flatMap((call, index) => ((call[1] === 'view' || call[1] === '--version') && !owned(call) ? [computer.envs[index]!] : []));
    expect(lookups).toHaveLength(3);
    // The install's own executable runs with the install's own private home, as the copy runs it.
    const ownHome = join(data, 'live-test-overrides', 'cli-updater', 'claude', 'home');
    expect(computer.envs[computer.calls.findIndex(owned)]).toMatchObject({ HOME: ownHome, PATH: '/usr/bin:/bin', npm_config_cache: `${ownHome}/.npm` });
    expect(computer.envs[computer.calls.findIndex(owned)]).not.toHaveProperty('OPENAI_API_KEY');
    for (const lookupEnv of lookups) {
      const home = lookupEnv['HOME']!;
      expect(home.startsWith(`${data}/.cli-updater-home-`)).toBe(true);
      expect(lookupEnv).toMatchObject({ PATH: '/usr/bin:/bin', npm_config_cache: `${home}/.npm` });
      expect(lookupEnv).not.toHaveProperty('OPENAI_API_KEY');
    }
    for (const npmEnv of computer.envs.filter((_env, index) => computer.calls[index]![0] === 'npm')) {
      expect(npmEnv).toMatchObject({ npm_config_registry: NPM_REGISTRY_URL, 'npm_config_@anthropic-ai:registry': NPM_REGISTRY_URL });
      expect(npmEnv).not.toHaveProperty('NPM_CONFIG_REGISTRY');
    }
    expect(computer.calls.filter(call => call[0] === 'npm').map(call => call[1])).toEqual(expect.arrayContaining(['view', 'install']));
    expect(readdirSync(data).filter(name => name.startsWith('.cli-updater-home-'))).toEqual([]);
  });

  it('writes nothing to the computer’s npm folders when a real npm looks up the registry', async () => {
    const data = freshData();
    const bin = mkdtempSync(join(tmpdir(), 'cu-npm-'));
    const outsideHome = mkdtempSync(join(tmpdir(), 'cu-home-'));
    folders.push(bin, outsideHome);
    // An npm that, like the real one, writes its logs and update check under $HOME (or its cache) on every lookup.
    writeFileSync(join(bin, 'npm'), '#!/bin/sh\nmkdir -p "${npm_config_cache:-$HOME/.npm}/_logs" && touch "${npm_config_cache:-$HOME/.npm}/_logs/debug.log" "$HOME/.npm-update-check"\nif [ "$1" = view ]; then echo 1.5.0; exit 0; fi\nexit 1\n', { mode: 0o700 });
    await run(['install', '--cli', 'claude'], data, fakeRun({ shared: '1.4.0', latest: '1.5.0' }).deps);
    const result = spawnSync(process.execPath, [join(__dirname, 'cli-updater-fixture.js'), 'status', '--cli', 'claude'], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: outsideHome, AIO_DEV_USER_DATA_PATH: data }, encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(json(result.stdout)).toMatchObject({ registryLatest: '1.5.0' });
    expect(readdirSync(outsideHome)).toEqual([]);
    expect(readdirSync(data).filter(name => name.startsWith('.cli-updater-home-'))).toEqual([]);
  });

  it('finds the computer’s install in the usual user folders when the shell’s PATH misses it, and refuses a downgrade from it', async () => {
    const data = freshData();
    const home = mkdtempSync(join(tmpdir(), 'cu-home-'));
    folders.push(home);
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    writeFileSync(join(home, '.local', 'bin', 'claude'), '#!/bin/sh\n', { mode: 0o700 });
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    const deps = { run: computer.run };
    const older = await run(['install', '--cli', 'claude', '--version', '1.3.9'], data, deps, { HOME: home, PATH: '' });
    expect(older.code).toBe(2);
    expect(older.text).toMatch(/downgrade/);
    expect(computer.calls.some(call => call[1] === 'install')).toBe(false);
    expect(json((await run(['install', '--cli', 'claude'], data, deps, { HOME: home, PATH: '' })).text)).toMatchObject({ installedVersion: '1.4.0', computerVersion: '1.4.0' });
  });

  it('uses the highest version of the computer’s copies as the floor', async () => {
    const bins = [mkdtempSync(join(tmpdir(), 'cu-bin-')), mkdtempSync(join(tmpdir(), 'cu-bin-'))];
    folders.push(...bins);
    for (const bin of bins) writeFileSync(join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o700 });
    const versions = new Map([[join(bins[0]!, 'claude'), '1.3.0'], [join(bins[1]!, 'claude'), '1.4.0']]);
    const computer = fakeRun({ latest: '1.5.0' });
    const deps: Deps = { searchDirs: bins, run: async (file, args, options) => args[0] === '--version' ? { code: 0, stdout: `${versions.get(file)} (Claude Code)\n`, stderr: '' } : computer.run(file, args, options) };
    const result = await run(['install', '--cli', 'claude', '--version', '1.3.5'], freshData(), deps);
    expect(result.code).toBe(2);
    expect(result.text).toMatch(/older than the 1\.4\.0/);
  });

  it('refuses to install anything while the registry’s latest is a prerelease and the computer’s version cannot be read', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: null, latest: '0.101.0-alpha.1' });
    for (const argv of [['install', '--cli', 'codex'], ['install', '--cli', 'codex', '--version', '0.100.0']]) {
      const result = await run(argv, data, computer.deps);
      expect(result.code, argv.join(' ')).toBe(2);
      expect(result.text).toMatch(/latest \(0\.101\.0-alpha\.1\) is a prerelease.*Wait for a release/);
    }
    expect(computer.calls.some(call => call[0] === 'npm' && call[1] === 'install')).toBe(false);
    // With the computer's version known, that version is installed and the prerelease is only the upper bound.
    const known = fakeRun({ shared: '1.4.0', latest: '1.5.0-beta.1' });
    const installed = await run(['install', '--cli', 'claude'], data, known.deps);
    expect(installed.code).toBe(0);
    expect(json(installed.text)).toMatchObject({ installedVersion: '1.4.0', registryLatest: '1.5.0-beta.1' });
  });

  it('refuses a chosen version it cannot compare with the computer’s, unless it is the latest', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: null, latest: '1.5.0' });
    const chosen = await run(['install', '--cli', 'claude', '--version', '1.2.0'], data, computer.deps);
    expect(chosen.code).toBe(2);
    expect(chosen.text).toMatch(/could not read the claude version/);
    expect(computer.calls.some(call => call[1] === 'install')).toBe(false);
    expect(json((await run(['install', '--cli', 'claude', '--version', '1.5.0'], data, computer.deps)).text)).toMatchObject({ installedVersion: '1.5.0' });
  });

  it('refuses a second install of the same CLI until the first is removed', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    expect((await run(['install', '--cli', 'claude'], data, computer.deps)).code).toBe(0);
    const again = await run(['install', '--cli', 'claude'], data, computer.deps);
    expect(again.code).toBe(2);
    expect(again.text).toMatch(/remove it first/);
  });

  it('leaves nothing behind when npm fails or installs another version', async () => {
    for (const computer of [fakeRun({ shared: '1.4.0', latest: '1.5.0', npmFails: true }), fakeRun({ shared: '1.4.0', latest: '1.5.0', installs: '1.4.1' })]) {
      const data = freshData();
      const result = await run(['install', '--cli', 'claude'], data, computer.deps);
      expect(result.code).toBe(1);
      expect(existsSync(join(data, 'live-test-overrides', 'cli-updater'))).toBe(false);
    }
  });
});

describe('cli-updater-fixture.js status and remove', () => {
  it('reads the installed version back from the install and lists the copy’s receipts', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    expect((await run(['status', '--cli', 'claude'], data, computer.deps)).code).toBe(1);
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const folder = join(data, 'live-test-overrides', 'cli-updater', 'claude');
    writeFileSync(join(folder, 'receipts.jsonl'), `${JSON.stringify({ event: 'started', beforeVersion: '1.4.0' })}\n${JSON.stringify({ event: 'finished', afterVersion: '1.5.0' })}\n`, { mode: 0o600 });
    // The copy's update moved the install on: its package record and its executable.
    writeFileSync(join(folder, 'install', 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), JSON.stringify({ version: '1.5.0' }));
    writeFileSync(join(folder, 'install', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'), '#!/bin/sh\necho "1.5.0 (Claude Code)"\n', { mode: 0o700 });
    const status = await run(['status', '--cli', 'claude'], data, computer.deps);
    expect(status.code).toBe(0);
    expect(json(status.text)).toMatchObject({ installed: true, installedVersion: '1.5.0', executableVersion: '1.5.0', registryLatest: '1.5.0' });
    expect((json(status.text)['receipts'] as { event: string }[]).map(line => line.event)).toEqual(['started', 'finished']);
  });

  it.each(['hard link', 'symlink'] as const)('never reads receipts through a %s to a file outside the profile', async kind => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const outside = join(dirname(data), `${basename(data)}-outside.jsonl`);
    folders.push(outside);
    writeFileSync(outside, `${JSON.stringify({ secret: 'outside' })}\n`, { mode: 0o600 });
    (kind === 'hard link' ? linkSync : symlinkSync)(outside, join(data, 'live-test-overrides', 'cli-updater', 'claude', 'receipts.jsonl'));
    const status = await run(['status', '--cli', 'claude'], data, computer.deps);
    expect(status.code).toBe(2);
    expect(status.text).toMatch(/receipts\.jsonl is not a plain file of this user's with no other name/);
    expect(status.text).not.toContain('outside"');
  });

  it('does not take an install whose install or home folder is a link to a folder outside the profile as its own', async () => {
    for (const entry of ['install', 'home']) {
      const data = freshData();
      const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
      await run(['install', '--cli', 'claude'], data, computer.deps);
      const outside = mkdtempSync(join(tmpdir(), 'cu-outside-'));
      folders.push(outside);
      mkdirSync(join(outside, 'node_modules', '@anthropic-ai', 'claude-code'), { recursive: true });
      writeFileSync(join(outside, 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), JSON.stringify({ version: '9.8.7' }));
      const target = join(data, 'live-test-overrides', 'cli-updater', 'claude', entry);
      rmSync(target, { recursive: true, force: true });
      symlinkSync(outside, target);
      const status = await run(['status', '--cli', 'claude'], data, computer.deps);
      expect(status.code, entry).toBe(2);
      expect(status.text).toMatch(new RegExp(`has ${entry} that is not a real folder of this user's`));
      expect(status.text).not.toContain('9.8.7');
      expect((await run(['remove', '--cli', 'claude'], data)).code).toBe(2);
      expect(existsSync(join(outside, 'node_modules'))).toBe(true);
    }
  });

  it.each(['package folder link', 'package record symlink', 'package record hard link'] as const)(
    'never reports a version read through a %s to a file outside the profile, nor runs an executable outside it',
    async kind => {
      const data = freshData();
      const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
      await run(['install', '--cli', 'claude'], data, computer.deps);
      const pkg = join(data, 'live-test-overrides', 'cli-updater', 'claude', 'install', 'node_modules', '@anthropic-ai', 'claude-code');
      const outside = mkdtempSync(join(tmpdir(), 'cu-outside-'));
      folders.push(outside);
      writeFileSync(join(outside, 'package.json'), JSON.stringify({ version: '1.0.0' }), { mode: 0o600 });
      writeFileSync(join(outside, 'cli.js'), '#!/bin/sh\necho "1.0.0 (Claude Code)"\n', { mode: 0o700 });
      if (kind === 'package folder link') {
        rmSync(pkg, { recursive: true });
        symlinkSync(outside, pkg);
      } else {
        rmSync(join(pkg, 'package.json'));
        (kind === 'package record symlink' ? symlinkSync : linkSync)(join(outside, 'package.json'), join(pkg, 'package.json'));
      }
      const status = await run(['status', '--cli', 'claude'], data, computer.deps);
      expect(status.code).toBe(0);
      expect(status.text).not.toContain('1.0.0');
      if (kind === 'package folder link') {
        // The executable now leads outside the install: the copy plans no update for it, and it is never run.
        expect(json(status.text)).toMatchObject({ installed: true, installedVersion: null, executableVersion: null, unusable: expect.stringMatching(/leads outside the install/) });
      } else {
        // The executable is still the install's own, so it is run; the package record is not read.
        expect(json(status.text)).toMatchObject({ installed: true, installedVersion: null, executableVersion: '1.4.0', registryLatest: '1.5.0' });
        expect(json(status.text)).not.toHaveProperty('unusable');
      }
    },
  );

  it('reads the version from a package record others may write, as npm leaves it under a loose umask', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    chmodSync(join(data, 'live-test-overrides', 'cli-updater', 'claude', 'install', 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), 0o664);
    const status = await run(['status', '--cli', 'claude'], data, computer.deps);
    expect(json(status.text)).toMatchObject({ installedVersion: '1.4.0' });
  });

  it.each(['missing', 'not answering --version', 'leading outside the install'] as const)(
    'reports as unusable an install whose executable is %s, which the copy cannot update',
    async kind => {
      const data = freshData();
      const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
      await run(['install', '--cli', 'claude'], data, computer.deps);
      const bin = join(data, 'live-test-overrides', 'cli-updater', 'claude', 'install', 'node_modules', '.bin', 'claude');
      expect(json((await run(['status', '--cli', 'claude'], data, computer.deps)).text)).toMatchObject({ executableVersion: '1.4.0' });
      rmSync(bin);
      if (kind === 'not answering --version') {
        // There, but it prints nothing and fails, as a damaged install would.
        writeFileSync(bin, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
      }
      if (kind === 'leading outside the install') {
        const outside = mkdtempSync(join(tmpdir(), 'cu-outside-'));
        folders.push(outside);
        writeFileSync(join(outside, 'claude'), '#!/bin/sh\n', { mode: 0o700 });
        symlinkSync(join(outside, 'claude'), bin);
      }
      const status = await run(['status', '--cli', 'claude'], data, computer.deps);
      expect(status.code).toBe(0);
      expect(json(status.text)).toMatchObject({ installed: true, executableVersion: null, unusable: expect.stringMatching(/so the copy cannot update it/) });
    },
  );

  it('reports the package record and what the executable says separately when they differ', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const install = join(data, 'live-test-overrides', 'cli-updater', 'claude', 'install');
    // npm moved the record on to the latest, but the executable still prints the old version.
    writeFileSync(join(install, 'node_modules', '.bin', 'claude'), '#!/bin/sh\necho "1.4.0 (Claude Code)"\n', { mode: 0o700 });
    writeFileSync(join(install, 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), JSON.stringify({ version: '1.5.0' }));
    expect(json((await run(['status', '--cli', 'claude'], data, computer.deps)).text)).toMatchObject({ installedVersion: '1.5.0', executableVersion: '1.4.0' });
    // An executable that answers but prints no version: the copy takes it as installed with no version.
    writeFileSync(join(install, 'node_modules', '.bin', 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const status = json((await run(['status', '--cli', 'claude'], data, computer.deps)).text);
    expect(status).toMatchObject({ executableVersion: null });
    expect(status).not.toHaveProperty('unusable');
  });

  it('keeps a Codex prerelease’s tag in what its executable says, as the app reads it', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: null, latest: '0.100.0' });
    expect((await run(['install', '--cli', 'codex'], data, computer.deps)).code).toBe(0);
    const pkg = join(data, 'live-test-overrides', 'cli-updater', 'codex', 'install', 'node_modules', '@openai', 'codex');
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version: '0.100.0-beta.1' }));
    writeFileSync(join(pkg, 'cli.js'), '#!/bin/sh\necho "codex-cli 0.100.0-beta.1"\n', { mode: 0o700 });
    expect(json((await run(['status', '--cli', 'codex'], data, computer.deps)).text))
      .toMatchObject({ installedVersion: '0.100.0-beta.1', executableVersion: '0.100.0-beta.1', registryLatest: '0.100.0' });
  });

  it('reads the install and its receipts after the registry answers, so an update that finishes meanwhile shows in both', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const folder = join(data, 'live-test-overrides', 'cli-updater', 'claude');
    const pkg = join(folder, 'install', 'node_modules', '@anthropic-ai', 'claude-code');
    // The copy's update to 1.5.0 finishes while the registry lookup is still waiting.
    const deps: Deps = {
      ...computer.deps,
      run: async (file, args, options) => {
        if (file === 'npm' && args[0] === 'view') {
          writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version: '1.5.0' }));
          writeFileSync(join(pkg, 'cli.js'), '#!/bin/sh\necho "1.5.0 (Claude Code)"\n', { mode: 0o700 });
          writeFileSync(join(folder, 'receipts.jsonl'), `${JSON.stringify({ event: 'finished', beforeVersion: '1.4.0', targetVersion: '1.5.0', afterVersion: '1.5.0' })}\n`, { mode: 0o600 });
        }
        return computer.run(file, args, options);
      },
    };
    const status = json((await run(['status', '--cli', 'claude'], data, deps)).text);
    expect(status).toMatchObject({ registryLatest: '1.5.0', installedVersion: '1.5.0', executableVersion: '1.5.0', receipts: [{ event: 'finished', afterVersion: '1.5.0' }] });
  });

  it('never takes a version in the reason a program could not start for one the executable printed', async () => {
    // A profile whose name holds a release number, and an executable a failed update left without its executable bit.
    const data = `/tmp/aio-lt-cu-2.1.0-${randomBytes(5).toString('hex')}`;
    folders.push(data);
    mkdirSync(data, { mode: 0o700 });
    writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: realpathSync(data) }), { mode: 0o600 });
    const computer = fakeRun({ shared: '1.4.0', latest: '3.0.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    chmodSync(join(data, 'live-test-overrides', 'cli-updater', 'claude', 'install', 'node_modules', '.bin', 'claude'), 0o600);
    expect(json((await run(['status', '--cli', 'claude'], data, computer.deps)).text))
      .toMatchObject({ executableVersion: null, unusable: expect.stringMatching(/could not be run: .*EACCES/) });
  });

  it.each(['cli-updater', 'claude', 'home'] as const)('reports as unusable an install whose %s folder may be written by others, as the copy refuses it', async name => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const folder = join(data, 'live-test-overrides', 'cli-updater', 'claude');
    chmodSync(name === 'cli-updater' ? dirname(folder) : name === 'claude' ? folder : join(folder, 'home'), 0o777);
    expect(json((await run(['status', '--cli', 'claude'], data, computer.deps)).text))
      .toMatchObject({ unusable: expect.stringMatching(/may be written by others, so the copy cannot update it/) });
  });

  it('says an update is running, rather than to reinstall, while an update holds the install’s lock', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const folder = join(data, 'live-test-overrides', 'cli-updater', 'claude');
    writeFileSync(join(folder, `update.lock.${process.pid}.0123456789ab`), `${JSON.stringify({ pid: process.pid, holder: 'app', at: '2026-12-18T10:00:00.000Z' })}\n`, { mode: 0o600 });
    expect(json((await run(['status', '--cli', 'claude'], data, computer.deps)).text))
      .toMatchObject({ executableVersion: '1.4.0', updateRunning: expect.stringMatching(/the copy is updating it/) });
    // Mid-update npm has taken the executable away.
    rmSync(join(folder, 'install', 'node_modules', '.bin', 'claude'));
    expect(json((await run(['status', '--cli', 'claude'], data, computer.deps)).text))
      .toMatchObject({ unusable: expect.stringMatching(/run status again once its finished or failed receipt is listed/) });
  });

  it('says when to ask again, never to wait for a receipt that cannot come, when a stopped copy’s update or a remove holds the lock', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const folder = join(data, 'live-test-overrides', 'cli-updater', 'claude');
    rmSync(join(folder, 'install', 'node_modules', '.bin', 'claude'));
    const lock = join(folder, 'update.lock.4321.0123456789ab');
    // The copy (process 4321) has stopped, but what its update started (process group 4242) still runs.
    writeFileSync(lock, `${JSON.stringify({ pid: 4321, holder: 'app', group: 4242, at: '2026-12-18T10:00:00.000Z' })}\n`, { mode: 0o600 });
    const stopped = { ...computer.deps, alive: () => false, groupAlive: (group: number) => group === 4242 };
    expect(json((await run(['status', '--cli', 'claude'], data, stopped)).text)).toMatchObject({
      updateRunning: expect.stringMatching(/the copy stopped during an update, and what that update started \(process group 4242\) still runs/),
      unusable: expect.stringMatching(/run status again once that has ended$/),
    });
    writeFileSync(lock, `${JSON.stringify({ pid: 4321, holder: 'remove', at: '2026-12-18T10:00:00.000Z' })}\n`, { mode: 0o600 });
    expect(json((await run(['status', '--cli', 'claude'], data, { ...computer.deps, alive: (pid: number) => pid === 4321 })).text)).toMatchObject({
      updateRunning: expect.stringMatching(/process 4321 is removing it/),
      unusable: expect.stringMatching(/run status again once that remove has finished/),
    });
  });

  it('lists a receipt line cut short as damaged, with the receipts around it', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    writeFileSync(join(data, 'live-test-overrides', 'cli-updater', 'claude', 'receipts.jsonl'), `${JSON.stringify({ event: 'started' })}\n{"event":"fin`, { mode: 0o600 });
    const status = await run(['status', '--cli', 'claude'], data, computer.deps);
    expect(status.code).toBe(0);
    expect(json(status.text)['receipts']).toEqual([{ event: 'started' }, { damaged: '{"event":"fin' }]);
  });

  it('never waits on a pipe in place of the receipts', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    expect(spawnSync('mkfifo', [join(data, 'live-test-overrides', 'cli-updater', 'claude', 'receipts.jsonl')]).status).toBe(0);
    const status = await run(['status', '--cli', 'claude'], data, computer.deps);
    expect(status.code).toBe(2);
    expect(status.text).toMatch(/receipts\.jsonl is not a plain file/);
  });

  it('does not take an install whose record others can write as its own (the copy refuses it too)', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    chmodSync(join(data, 'live-test-overrides', 'cli-updater', 'claude', 'fixture.json'), 0o620);
    const status = await run(['status', '--cli', 'claude'], data, computer.deps);
    expect(status.code).toBe(2);
    expect(status.text).toMatch(/has no fixture\.json that is a plain file of this user's with no other name, not writable by others/);
  });

  it.each(['hard link', 'symlink'] as const)('does not take an install whose record is a %s to a file outside the profile as its own', async kind => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const record = join(data, 'live-test-overrides', 'cli-updater', 'claude', 'fixture.json');
    const outside = join(dirname(data), `${basename(data)}-outside.json`);
    folders.push(outside);
    renameSync(record, outside);
    (kind === 'hard link' ? linkSync : symlinkSync)(outside, record);
    const status = await run(['status', '--cli', 'claude'], data, computer.deps);
    expect(status.code).toBe(2);
    expect(status.text).toMatch(/has no fixture\.json that is a plain file of this user's with no other name/);
    expect((await run(['remove', '--cli', 'claude'], data)).code).toBe(2);
    expect(readFileSync(outside, 'utf8')).toContain('"installId"');
  });

  it('removes the install, and the cli-updater folder with the last one (a copy started afterwards is an ordinary one)', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const removed = await run(['remove', '--cli', 'claude'], data);
    expect(json(removed.text)).toMatchObject({ removed: true, updaterFolderRemoved: true });
    expect(existsSync(join(data, 'live-test-overrides', 'cli-updater'))).toBe(false);
    expect(json((await run(['remove', '--cli', 'claude'], data)).text)).toMatchObject({ removed: false });
  });

  it('keeps the cli-updater folder while another install remains', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    await run(['install', '--cli', 'claude'], data, computer.deps);
    mkdirSync(join(data, 'live-test-overrides', 'cli-updater', 'codex'), { mode: 0o700 });
    writeFileSync(join(data, 'live-test-overrides', 'cli-updater', 'codex', 'fixture.json'), '{}');
    expect(json((await run(['remove', '--cli', 'claude'], data)).text)).toMatchObject({ removed: true, updaterFolderRemoved: false });
    expect(existsSync(join(data, 'live-test-overrides', 'cli-updater', 'codex'))).toBe(true);
  });

  describe('while the copy is updating the install', () => {
    const deadPid = () => spawnSync('true').pid!;
    /** The install with the copy's update in progress: its lock and the `started` receipt it writes first. */
    async function updating(pid: number) {
      const data = freshData();
      await run(['install', '--cli', 'claude'], data, fakeRun({ shared: '1.4.0', latest: '1.5.0' }).deps);
      const folder = join(data, 'live-test-overrides', 'cli-updater', 'claude');
      const lock = join(folder, `update.lock.${pid}.0123456789ab`);
      writeFileSync(lock, `${JSON.stringify({ pid, holder: 'app', at: '2026-12-18T10:00:00.000Z' })}\n`, { mode: 0o600 });
      writeFileSync(join(folder, 'receipts.jsonl'), `${JSON.stringify({ event: 'started', beforeVersion: '1.4.0' })}\n`, { mode: 0o600 });
      return { data, folder, lock };
    }

    it('leaves the install, its receipts and the lock alone, and exits 75 so the clean-up can try again', async () => {
      const { data, folder, lock } = await updating(process.pid);
      const removed = await run(['remove', '--cli', 'claude'], data);
      expect(removed.code).toBe(75);
      expect(removed.text).toMatch(/the copy is updating it .*Run remove again/);
      expect(readFileSync(join(folder, 'receipts.jsonl'), 'utf8')).toContain('"started"');
      expect(existsSync(join(folder, 'fixture.json'))).toBe(true);
      // Only the copy's lock is left: the refused remove deleted its own.
      expect(locks(folder)).toEqual([`update.lock.${process.pid}.0123456789ab`]);
      expect(json(readFileSync(lock, 'utf8'))).toMatchObject({ pid: process.pid, holder: 'app' });
      // Once the copy's update has written its last receipt and released the lock, the same command removes it.
      writeFileSync(join(folder, 'receipts.jsonl'), `${JSON.stringify({ event: 'finished' })}\n`, { flag: 'a' });
      rmSync(lock);
      expect(json((await run(['remove', '--cli', 'claude'], data)).text)).toMatchObject({ removed: true, updaterFolderRemoved: true });
    });

    it('removes the install under a lock whose copy has stopped, or one older than any update can run', async () => {
      const stopped = await updating(deadPid());
      expect(json((await run(['remove', '--cli', 'claude'], stopped.data)).text)).toMatchObject({ removed: true });
      expect(existsSync(stopped.folder)).toBe(false);

      const old = await updating(process.pid);
      const longAgo = new Date(Date.now() - 60 * 60_000);
      utimesSync(old.lock, longAgo, longAgo);
      expect(json((await run(['remove', '--cli', 'claude'], old.data)).text)).toMatchObject({ removed: true });
      expect(existsSync(old.folder)).toBe(false);
    });

    it('publishes its lock whole: written under a temporary name and renamed, never written in place', async () => {
      const { data, folder, lock } = await updating(process.pid);
      const fs = require('fs') as typeof import('node:fs');
      const write = vi.spyOn(fs, 'writeFileSync');
      const rename = vi.spyOn(fs, 'renameSync');
      let writes: string[] = [];
      let renames: string[][] = [];
      try {
        expect((await run(['remove', '--cli', 'claude'], data)).code).toBe(75);
        writes = write.mock.calls.map(call => basename(String(call[0])));
        renames = rename.mock.calls.map(call => [basename(String(call[0])), basename(String(call[1]))]);
      } finally {
        write.mockRestore();
        rename.mockRestore();
      }
      expect(writes).toEqual([expect.stringMatching(/^\.update\.lock\.\d+\.[0-9a-f]{12}\.tmp$/)]);
      expect(renames).toEqual([[writes[0], writes[0]!.slice(1, -'.tmp'.length)]]);
      // Refused, it deleted its own lock and its temporary file: only the copy's is left.
      expect(readdirSync(folder).filter(name => name.includes('update.lock'))).toEqual([basename(lock)]);
    });

    it('clears a half-deleted install whose remove was cut short, and leaves one still being deleted', async () => {
      const data = freshData();
      const updater = join(data, 'live-test-overrides', 'cli-updater');
      const cutShort = join(updater, `.removing-claude-${deadPid()}-abcdef012345`);
      const emptied = join(updater, `.removing-copilot-${deadPid()}-abcdef012345`);
      const deleting = join(updater, `.removing-codex-${process.pid}-abcdef012345`);
      for (const folder of [cutShort, emptied, deleting]) mkdirSync(folder, { recursive: true, mode: 0o700 });
      // Cut short before its record went (deleteInstallFolder deletes it last), or once only the empty folder was left.
      mkdirSync(join(cutShort, 'install', 'node_modules'), { recursive: true, mode: 0o700 });
      writeRecord(cutShort, 'claude');
      expect(json((await run(['remove', '--cli', 'claude'], data)).text)).toMatchObject({ removed: false, clearedHalfMade: 2 });
      expect(existsSync(cutShort)).toBe(false);
      expect(existsSync(emptied)).toBe(false);
      expect(existsSync(deleting)).toBe(true);
    });

    it('never clears a folder named like a half-deleted install that does not hold this script’s record for that CLI', async () => {
      const data = freshData();
      const updater = join(data, 'live-test-overrides', 'cli-updater');
      const unrecorded = join(updater, '.removing-claude-2147483647-abcdef012345');
      const otherCli = join(updater, `.removing-claude-${deadPid()}-0123456789ab`);
      const forged = join(updater, `.building-codex-${deadPid()}-0123456789ab`);
      for (const folder of [unrecorded, otherCli, forged]) {
        mkdirSync(join(folder, 'install'), { recursive: true, mode: 0o700 });
        writeFileSync(join(folder, 'install', 'unrelated.txt'), 'kept');
      }
      writeRecord(otherCli, 'codex');
      writeFileSync(join(forged, 'fixture.json'), '{"note":"not an install record"}', { mode: 0o600 });
      const longAgo = new Date(Date.now() - 60 * 60_000);
      for (const folder of [unrecorded, otherCli, forged]) utimesSync(folder, longAgo, longAgo);
      expect(json((await run(['remove', '--cli', 'claude'], data)).text)).toMatchObject({ removed: false, clearedHalfMade: 0 });
      for (const folder of [unrecorded, otherCli, forged]) expect(readFileSync(join(folder, 'install', 'unrelated.txt'), 'utf8')).toBe('kept');
    });

    it('deletes an install with its record last, so a remove cut short can still be cleared', async () => {
      const data = freshData();
      const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
      await run(['install', '--cli', 'claude'], data, computer.deps);
      const fs = require('fs') as typeof import('node:fs');
      const original = fs.rmSync;
      const removed: string[] = [];
      const rm = vi.spyOn(fs, 'rmSync').mockImplementation(((target: string, options?: import('node:fs').RmOptions) => {
        removed.push(basename(String(target)));
        original(target, options);
      }) as typeof fs.rmSync);
      try {
        expect(json((await run(['remove', '--cli', 'claude'], data)).text)).toMatchObject({ removed: true });
      } finally {
        rm.mockRestore();
      }
      const own = removed.filter(name => ['install', 'home', 'fixture.json'].includes(name));
      expect(own.at(-1)).toBe('fixture.json');
      expect(own).toContain('install');
    });
  });

  describe('half-made installs', () => {
    /** What a stopped `install` leaves: its record (written first) and a partial npm prefix. */
    const half = (data: string, pid: number) => {
      const folder = join(data, 'live-test-overrides', 'cli-updater', `.building-claude-${pid}-abcdef012345`);
      mkdirSync(join(folder, 'install'), { recursive: true, mode: 0o700 });
      writeFileSync(join(folder, 'install', 'partial'), 'x');
      writeRecord(folder, 'claude');
      return folder;
    };
    const deadPid = () => spawnSync('true').pid!;

    it('leaves one whose install is still running, and the folder around it, when another CLI is removed', async () => {
      const data = freshData();
      const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
      await run(['install', '--cli', 'claude'], data, computer.deps);
      const running = half(data, process.pid);
      const removed = await run(['remove', '--cli', 'claude'], data);
      expect(json(removed.text)).toMatchObject({ removed: true, updaterFolderRemoved: false });
      expect(existsSync(join(running, 'install', 'partial'))).toBe(true);
    });

    it('clears one whose install has stopped, and ends the restriction when nothing else is left, even though the CLI itself was never installed', async () => {
      const data = freshData();
      const stopped = half(data, deadPid());
      const removed = await run(['remove', '--cli', 'claude'], data);
      expect(json(removed.text)).toMatchObject({ removed: false, clearedHalfMade: 1 });
      expect(existsSync(stopped)).toBe(false);
      expect(existsSync(join(data, 'live-test-overrides', 'cli-updater'))).toBe(false);
    });

    it('clears one older than an install can run, whatever process it names', async () => {
      const data = freshData();
      const old = half(data, process.pid);
      const longAgo = new Date(Date.now() - 60 * 60_000);
      utimesSync(old, longAgo, longAgo);
      await run(['remove', '--cli', 'claude'], data);
      expect(existsSync(old)).toBe(false);
    });

    it('is cleared by a later install, which leaves a running one alone', async () => {
      const data = freshData();
      const stopped = half(data, deadPid());
      const running = half(data, process.pid);
      const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
      expect(existsSync(stopped)).toBe(true);
      expect((await run(['install', '--cli', 'claude'], data, computer.deps)).code).toBe(0);
      expect(existsSync(stopped)).toBe(false);
      expect(existsSync(running)).toBe(true);
    });

    it('leaves a folder this script did not make, however old: another name, anything an install does not hold, or no record', async () => {
      const data = freshData();
      const updater = join(data, 'live-test-overrides', 'cli-updater');
      const foreignContents = half(data, deadPid());
      writeFileSync(join(foreignContents, 'notes.txt'), 'kept');
      const unrecorded = join(updater, `.building-claude-${deadPid()}-0123456789ab`);
      mkdirSync(join(unrecorded, 'install'), { recursive: true, mode: 0o700 });
      writeFileSync(join(unrecorded, 'install', 'notes.txt'), 'kept');
      const foreignName = join(updater, `.building-someone-${deadPid()}-abcdef012345`);
      const shortId = join(updater, `.removing-claude-${deadPid()}-abc`);
      for (const folder of [foreignName, shortId]) mkdirSync(folder, { recursive: true, mode: 0o700 });
      const longAgo = new Date(Date.now() - 60 * 60_000);
      for (const folder of [foreignContents, unrecorded, foreignName, shortId]) utimesSync(folder, longAgo, longAgo);
      expect(json((await run(['remove', '--cli', 'claude'], data)).text)).toMatchObject({ removed: false, clearedHalfMade: 0 });
      for (const folder of [foreignContents, unrecorded, foreignName, shortId]) expect(existsSync(folder)).toBe(true);
      expect(existsSync(join(foreignContents, 'notes.txt'))).toBe(true);
      expect(existsSync(join(unrecorded, 'install', 'notes.txt'))).toBe(true);
    });
  });

  describe('a running install that is cancelled', () => {
    const ready = 'echo $$ > "$SCRIPT_PID.tmp" && mv "$SCRIPT_PID.tmp" "$SCRIPT_PID"';
    const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
    /**
     * Starts an install whose npm, like the real one, runs the package's install script as a process of its own and waits for
     * it (`script` is that process's shell code, which writes its process number to $SCRIPT_PID once it is ready: see `ready`),
     * cancels it once both run, and returns both processes and the exit code.
     */
    async function cancelInstall(script: string, signal: NodeJS.Signals = 'SIGTERM') {
      const data = freshData();
      const bin = mkdtempSync(join(tmpdir(), 'cu-npm-'));
      folders.push(bin);
      const npmPidFile = join(bin, 'npm.pid');
      const scriptPidFile = join(bin, 'script.pid');
      writeFileSync(join(bin, 'npm'), `#!/bin/sh\nif [ "$1" = view ]; then echo 9.9.9; exit 0; fi\nSCRIPT_PID='${scriptPidFile}' sh -c '${script}' &\necho $$ > '${npmPidFile}'\nwait\n`, { mode: 0o700 });
      const child = spawn(process.execPath, [join(__dirname, 'cli-updater-fixture.js'), 'install', '--cli', 'claude', '--version', '9.9.9'], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: bin, AIO_DEV_USER_DATA_PATH: data }, stdio: 'ignore',
      });
      const closed = new Promise<number | null>(resolve => child.once('close', code => resolve(code)));
      for (let waited = 0; !(existsSync(npmPidFile) && existsSync(scriptPidFile)) && waited < 10_000; waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
      const npmPid = Number(readFileSync(npmPidFile, 'utf8'));
      const scriptPid = Number(readFileSync(scriptPidFile, 'utf8'));
      expect(readdirSync(join(data, 'live-test-overrides', 'cli-updater')).some(name => name.startsWith('.building-claude-'))).toBe(true);
      child.kill(signal);
      const code = await closed;
      // Read as the script exits: it must not leave either running behind it.
      const left = { npm: !gone(npmPid), script: !gone(scriptPid), updater: existsSync(join(data, 'live-test-overrides', 'cli-updater')) };
      // A failing run must not leave them running either (npm leads its own group, which holds everything the script started).
      for (const pid of [-npmPid, npmPid, scriptPid]) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
      return { code, left };
    }

    it('stops npm and the install script it started before it deletes the half-made install, and leaves nothing behind', async () => {
      const { code, left } = await cancelInstall(`${ready}; exec sleep 20`);
      expect(code).toBe(143);
      expect(left).toEqual({ npm: false, script: false, updater: false });
    });

    it('does the same when its terminal closes (SIGHUP), which no longer reaches npm in its own group', async () => {
      const { code, left } = await cancelInstall(`${ready}; exec sleep 20`, 'SIGHUP');
      expect(code).toBe(129);
      expect(left).toEqual({ npm: false, script: false, updater: false });
    });

    it('kills an install script that ignores the request to stop', async () => {
      const { code, left } = await cancelInstall(`trap "" TERM; ${ready}; sleep 20`);
      expect(code).toBe(143);
      expect(left).toEqual({ npm: false, script: false, updater: false });
    }, 15_000);
  });

  describe('a finished install whose npm left a process running in its group', () => {
    const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
    /**
     * Installs with an npm that makes the install, starts a helper in its group (`redirect` is the helper's output: closed, or
     * left open on npm's), waits until it runs, and exits 0. Returns the exit code, whether the helper was still running when
     * the install returned, and how long it took.
     */
    async function installLeavingHelper(redirect: string, options: { helperPrelude?: string; cancelAfterNpm?: NodeJS.Signals } = {}) {
      const data = freshData();
      const bin = mkdtempSync(join(tmpdir(), 'cu-npm-'));
      folders.push(bin);
      const helperPidFile = join(bin, 'helper.pid');
      const npmDoneFile = join(bin, 'npm.done');
      const npm = [
        '#!/bin/sh',
        'if [ "$1" = view ]; then echo 9.9.9; exit 0; fi',
        'pkg="$3/node_modules/@anthropic-ai/claude-code"',
        'mkdir -p "$pkg" "$3/node_modules/.bin"',
        'echo \'{"version":"9.9.9"}\' > "$pkg/package.json"',
        'printf "#!/bin/sh\\n" > "$3/node_modules/.bin/claude" && chmod 700 "$3/node_modules/.bin/claude"',
        `SCRIPT_PID='${helperPidFile}' sh -c '${options.helperPrelude ?? ''}echo $$ > "$SCRIPT_PID.tmp" && mv "$SCRIPT_PID.tmp" "$SCRIPT_PID"; exec sleep 60' ${redirect} &`,
        `while [ ! -f '${helperPidFile}' ]; do sleep 0.05; done`,
        `touch '${npmDoneFile}'`,
        'exit 0',
      ].join('\n');
      writeFileSync(join(bin, 'npm'), `${npm}\n`, { mode: 0o700 });
      const started = Date.now();
      const child = spawn(process.execPath, [join(__dirname, 'cli-updater-fixture.js'), 'install', '--cli', 'claude', '--version', '9.9.9'], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: bin, AIO_DEV_USER_DATA_PATH: data }, stdio: 'ignore',
      });
      const closed = new Promise<number | null>(resolve => child.once('close', resolve));
      if (options.cancelAfterNpm) {
        for (let waited = 0; !existsSync(npmDoneFile) && waited < 20_000; waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
        await new Promise(resolve => setTimeout(resolve, 500));
        child.kill(options.cancelAfterNpm);
      }
      const code = await closed;
      const helperPid = Number(readFileSync(helperPidFile, 'utf8'));
      const helperLeft = !gone(helperPid);
      try { process.kill(helperPid, 'SIGKILL'); } catch { /* already gone */ }
      return { data, code, helperLeft, took: Date.now() - started };
    }

    it('stops it before it publishes the install and reports success, so remove cannot delete the install under it', async () => {
      const { data, code, helperLeft } = await installLeavingHelper('>/dev/null 2>&1');
      expect(code).toBe(0);
      expect(helperLeft).toBe(false);
      expect(existsSync(join(data, 'live-test-overrides', 'cli-updater', 'claude', 'fixture.json'))).toBe(true);
    }, 30_000);

    it('publishes nothing when cancelled while it is still stopping what npm left, even though npm itself succeeded', async () => {
      // The helper ignores SIGTERM, so stopping it takes the 3-second grace; the run is cancelled half a second into it.
      const { data, code, helperLeft } = await installLeavingHelper('>/dev/null 2>&1', { helperPrelude: 'trap "" TERM; ', cancelAfterNpm: 'SIGINT' });
      expect(code).toBe(130);
      expect(helperLeft).toBe(false);
      expect(existsSync(join(data, 'live-test-overrides', 'cli-updater'))).toBe(false);
    }, 30_000);

    it('stops one that keeps npm’s output open as soon as npm exits, rather than at the time limit', async () => {
      const { code, helperLeft, took } = await installLeavingHelper('');
      expect(code).toBe(0);
      expect(helperLeft).toBe(false);
      expect(took).toBeLessThan(30_000);
    }, 60_000);
  });

  describe('what a copy started again on the same profile must leave alone', () => {
    const deadPid = () => spawnSync('true').pid!;
    const updaterOf = (data: string) => join(data, 'live-test-overrides', 'cli-updater');
    async function installed(data: string) {
      await run(['install', '--cli', 'claude'], data, fakeRun({ shared: '1.4.0', latest: '1.5.0' }).deps);
      return join(updaterOf(data), 'claude');
    }
    const lock = (folder: string, body: Record<string, unknown>) =>
      writeFileSync(join(folder, `update.lock.${String(body['pid'])}.0123456789ab`), `${JSON.stringify(body)}\n`, { mode: 0o600 });

    it('names an install whose update is running, and one whose stopped copy left its update’s processes running', async () => {
      const data = freshData();
      const folder = await installed(data);
      lock(folder, { pid: process.pid, holder: 'app', at: '2026-12-18T10:00:00.000Z' });
      expect(fixture.installsInUse(updaterOf(data))).toEqual([{ folder, reason: `process ${process.pid} holds its update lock (taken 2026-12-18T10:00:00.000Z)` }]);

      const orphaned = freshData();
      const orphanedFolder = await installed(orphaned);
      const stopped = deadPid();
      lock(orphanedFolder, { pid: stopped, holder: 'app', group: 4242, at: '2026-12-18T10:00:00.000Z' });
      expect(fixture.installsInUse(updaterOf(orphaned), { groupAlive: group => group === 4242 })).toEqual([
        { folder: orphanedFolder, reason: `an update whose processes (group 4242) still run after process ${stopped} stopped holds its update lock (taken 2026-12-18T10:00:00.000Z)` },
      ]);
    });

    it('names one whose stopped copy left its update’s or its install’s processes running, however long ago they started', async () => {
      // Nothing bounds those processes' time once the copy or the install that started them has gone.
      const longAgo = new Date(Date.now() - 60 * 60_000);
      const data = freshData();
      const folder = await installed(data);
      const stopped = deadPid();
      lock(folder, { pid: stopped, holder: 'app', group: 4242, at: '2026-12-18T10:00:00.000Z' });
      utimesSync(join(folder, `update.lock.${stopped}.0123456789ab`), longAgo, longAgo);
      const killed = deadPid();
      const building = join(updaterOf(data), `.building-codex-${killed}-abcdef012345`);
      mkdirSync(building, { mode: 0o700 });
      writeFileSync(join(building, 'group.4343'), '', { mode: 0o600 });
      utimesSync(building, longAgo, longAgo);
      expect(fixture.installsInUse(updaterOf(data), { groupAlive: group => group === 4242 || group === 4343 })).toEqual([
        { folder: building, reason: `the npm install that process ${killed} started (process group 4343) still runs after that process stopped` },
        { folder, reason: `an update whose processes (group 4242) still run after process ${stopped} stopped holds its update lock (taken 2026-12-18T10:00:00.000Z)` },
      ]);
      expect(fixture.installsInUse(updaterOf(data), { groupAlive: () => false })).toEqual([]);
    });

    it('names a half-made install whose install still runs, and nothing that has stopped or lapsed', async () => {
      const data = freshData();
      const folder = await installed(data);
      lock(folder, { pid: deadPid(), holder: 'app', group: 4242, at: '2026-12-18T10:00:00.000Z' });
      const lapsed = join(folder, `update.lock.${process.pid}.abcdef012345`);
      writeFileSync(lapsed, `${JSON.stringify({ pid: process.pid, holder: 'app' })}\n`);
      const longAgo = new Date(Date.now() - 60 * 60_000);
      utimesSync(lapsed, longAgo, longAgo);
      const stoppedBuild = join(updaterOf(data), `.building-codex-${deadPid()}-abcdef012345`);
      mkdirSync(stoppedBuild, { mode: 0o700 });
      expect(fixture.installsInUse(updaterOf(data), { groupAlive: () => false })).toEqual([]);

      const building = join(updaterOf(data), `.building-copilot-${process.pid}-abcdef012345`);
      mkdirSync(building, { mode: 0o700 });
      expect(fixture.installsInUse(updaterOf(data), { groupAlive: () => false })).toEqual([{ folder: building, reason: `process ${process.pid} is still installing it` }]);
    });

    /** What `dev-app.js start` hands live-test-copy.js prepare for a development copy of the profile `data`. */
    function startOf(data: string) {
      const root = realpathSync(mkdtempSync('/tmp/aio-lt-runner-'));
      folders.push(root);
      return { root, data, executablePath: process.execPath, mode: 'dev', tree: 'a'.repeat(40), port: 9877 };
    }
    const clearingFiles = (data: string) => readdirSync(data).filter(name => name.startsWith(launcher.CLEARING_OVERRIDES.prefix));

    it('refuses to start a copy while an install that began first is still running, and the install then finishes', async () => {
      const data = freshData();
      const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let reached!: () => void;
      const atNpm = new Promise<void>(resolve => { reached = resolve; });
      // npm is held at its start, its half-made install already published, while the copy is started again.
      const paused: Run = async (file, args, options) => {
        if (file === 'npm' && args[0] === 'install') { reached(); await gate; }
        return computer.run(file, args, options);
      };
      const installing = run(['install', '--cli', 'claude'], data, { ...computer.deps, run: paused });
      await atNpm;
      expect(() => launcher.prepareOwner(startOf(data))).toThrow(new RegExp(`still in use: process ${process.pid} is still installing it`));
      expect(clearingFiles(data)).toEqual([]);
      release();
      expect((await installing).code).toBe(0);
      expect(existsSync(join(updaterOf(data), 'claude', 'install', 'node_modules', '.bin', 'claude'))).toBe(true);
      // With the install finished and nothing locking it, the copy starts and clears it as any stand-in.
      launcher.prepareOwner(startOf(data));
      expect(existsSync(join(data, 'live-test-overrides'))).toBe(false);
      expect(clearingFiles(data)).toEqual([]);
    });

    it('announces a start before it checks, so an install that begins once the check is done refuses before npm runs', async () => {
      const data = freshData();
      await installed(data);
      // Between the start's check and its deletion: the start is announced, by a process that is running.
      let announced: number | null = null;
      const check = fixture.installsInUse;
      vi.spyOn(fixture, 'installsInUse').mockImplementation((updater, deps) => {
        announced = launcher.overridesBeingCleared(data);
        return check(updater, deps);
      });
      launcher.prepareOwner(startOf(data));
      expect(announced).toBe(process.pid);
      expect(clearingFiles(data)).toEqual([]);

      // An install that starts in that window (the announcement is there, its process running) leaves nothing and runs no npm.
      writeFileSync(join(data, `${launcher.CLEARING_OVERRIDES.prefix}${process.pid}.0123456789ab`), '', { mode: 0o600 });
      const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
      const refused = await run(['install', '--cli', 'claude'], data, computer.deps);
      expect(refused.code).toBe(75);
      expect(refused.text).toMatch(new RegExp(`a copy is being started on this profile \\(process ${process.pid}\\).*nothing was installed`));
      expect(computer.calls.some(call => call[1] === 'install')).toBe(false);
      expect(existsSync(updaterOf(data))).toBe(false);

      // An announcement whose start has ended (its process gone), or that is older than any start takes, is not one.
      rmSync(join(data, `${launcher.CLEARING_OVERRIDES.prefix}${process.pid}.0123456789ab`));
      writeFileSync(join(data, `${launcher.CLEARING_OVERRIDES.prefix}${deadPid()}.0123456789ab`), '', { mode: 0o600 });
      const lapsed = join(data, `${launcher.CLEARING_OVERRIDES.prefix}${process.pid}.abcdef012345`);
      writeFileSync(lapsed, '', { mode: 0o600 });
      const longAgo = new Date(Date.now() - launcher.CLEARING_OVERRIDES.staleMs - 60_000);
      utimesSync(lapsed, longAgo, longAgo);
      expect((await run(['install', '--cli', 'claude'], data, computer.deps)).code).toBe(0);
    });

    it('says a copy was started meanwhile when its half-made install is deleted from under it', async () => {
      const data = freshData();
      const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
      // The start cleared the profile once the install had checked: npm finds its folder gone and fails.
      const cleared: Run = async (file, args, options) => {
        if (file === 'npm' && args[0] === 'install') {
          rmSync(join(data, 'live-test-overrides'), { recursive: true, force: true });
          return { code: 1, stdout: '', stderr: 'ENOENT: no such file or directory' };
        }
        return computer.run(file, args, options);
      };
      const result = await run(['install', '--cli', 'claude'], data, { ...computer.deps, run: cleared });
      expect(result.code).toBe(75);
      expect(result.text).toMatch(/a copy was started on this profile meanwhile.*nothing was installed/);
      expect(existsSync(updaterOf(data))).toBe(false);
    });

    it('names, and never clears, a half-made install whose install was killed outright while its npm still runs', async () => {
      const data = freshData();
      const bin = mkdtempSync(join(tmpdir(), 'cu-npm-'));
      folders.push(bin);
      const npmPidFile = join(bin, 'npm.pid');
      // An npm that holds its install folder open as its own working folder and runs on, as a real one mid-install does.
      writeFileSync(join(bin, 'npm'), `#!/bin/sh\nif [ "$1" = view ]; then echo 9.9.9; exit 0; fi\ncd "$3"\necho $$ > '${npmPidFile}.tmp' && mv '${npmPidFile}.tmp' '${npmPidFile}'\nexec sleep 30\n`, { mode: 0o700 });
      const child = spawn(process.execPath, [join(__dirname, 'cli-updater-fixture.js'), 'install', '--cli', 'claude', '--version', '9.9.9'], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: bin, AIO_DEV_USER_DATA_PATH: data }, stdio: 'ignore',
      });
      const closed = new Promise(resolve => child.once('close', resolve));
      for (let waited = 0; !existsSync(npmPidFile) && waited < 10_000; waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
      const npmPid = Number(readFileSync(npmPidFile, 'utf8'));
      try {
        child.kill('SIGKILL');
        await closed;
        expect(() => process.kill(npmPid, 0)).not.toThrow();
        const building = readdirSync(updaterOf(data)).filter(name => name.startsWith('.building-claude-'));
        expect(building).toHaveLength(1);
        const folder = join(updaterOf(data), building[0]!);
        expect(readdirSync(folder)).toContain(`group.${npmPid}`);
        expect(fixture.installsInUse(updaterOf(data))).toEqual([
          { folder, reason: `the npm install that process ${child.pid} started (process group ${npmPid}) still runs after that process stopped` },
        ]);
        // A remove (which clears half-made installs the way a later install does) leaves it under npm.
        expect((await run(['remove', '--cli', 'claude'], data)).code).toBe(0);
        expect(existsSync(join(folder, 'install'))).toBe(true);
      } finally {
        try { process.kill(-npmPid, 'SIGKILL'); } catch { /* already gone */ }
      }
      for (let waited = 0; fixture.installsInUse(updaterOf(data)).length && waited < 5_000; waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
      expect(fixture.installsInUse(updaterOf(data))).toEqual([]);
      expect((await run(['remove', '--cli', 'claude'], data)).code).toBe(0);
      expect(existsSync(updaterOf(data))).toBe(false);
    }, 30_000);
  });

  it('leaves alone an install folder whose record is not the one install writes, or that holds anything else', async () => {
    const data = freshData();
    const computer = fakeRun({ shared: '1.4.0', latest: '1.5.0' });
    const folder = join(data, 'live-test-overrides', 'cli-updater', 'claude');
    await run(['install', '--cli', 'claude'], data, computer.deps);
    const record = readFileSync(join(folder, 'fixture.json'), 'utf8');
    const valid = JSON.parse(record) as Record<string, unknown>;
    for (const forged of ['{}', 'not json', JSON.stringify({ ...valid, cli: 'codex' }), JSON.stringify({ ...valid, npmPackage: '@openai/codex' }),
      JSON.stringify({ ...valid, schemaVersion: 1 }), JSON.stringify({ ...valid, installId: 'x' }), JSON.stringify({ ...valid, installedVersion: 'latest' })]) {
      writeFileSync(join(folder, 'fixture.json'), forged);
      writeFileSync(join(folder, 'note'), 'unrelated');
      for (const action of ['remove', 'status']) {
        const result = await run([action, '--cli', 'claude'], data, computer.deps);
        expect(result.code, `${action} ${forged}`).toBe(2);
        expect(result.text).toMatch(/not this script's install/);
      }
      expect(readFileSync(join(folder, 'note'), 'utf8')).toBe('unrelated');
    }
    // The genuine record, but something else in the folder beside the install: still left alone, the record named in the refusal.
    writeFileSync(join(folder, 'fixture.json'), record);
    const extra = await run(['remove', '--cli', 'claude'], data);
    expect(extra.code).toBe(2);
    expect(extra.text).toMatch(/also holds note/);
    expect(existsSync(join(folder, 'note'))).toBe(true);
    // A record that is a link is not a plain file.
    rmSync(join(folder, 'note'));
    const elsewhere = `${data}-record`;
    folders.push(elsewhere);
    writeFileSync(elsewhere, record);
    rmSync(join(folder, 'fixture.json'));
    symlinkSync(elsewhere, join(folder, 'fixture.json'));
    expect((await run(['remove', '--cli', 'claude'], data)).code).toBe(2);
    expect(existsSync(join(folder, 'install'))).toBe(true);
    // Its own record back, with the receipts and a lock the copy writes, it is removed.
    rmSync(join(folder, 'fixture.json'));
    writeFileSync(join(folder, 'fixture.json'), record, { mode: 0o600 });
    writeFileSync(join(folder, 'receipts.jsonl'), `${JSON.stringify({ event: 'finished' })}\n`, { mode: 0o600 });
    writeFileSync(join(folder, `update.lock.${spawnSync('true').pid}.0123456789ab`), '{}', { mode: 0o600 });
    expect(json((await run(['remove', '--cli', 'claude'], data)).text)).toMatchObject({ removed: true });
  });

  it('leaves alone a folder that is not this script’s install, and a link', async () => {
    const data = freshData();
    const updater = join(data, 'live-test-overrides', 'cli-updater');
    mkdirSync(join(updater, 'claude'), { recursive: true, mode: 0o700 });
    writeFileSync(join(updater, 'claude', 'precious'), 'x');
    expect((await run(['remove', '--cli', 'claude'], data)).code).toBe(2);
    expect(existsSync(join(updater, 'claude', 'precious'))).toBe(true);

    const outside = `${data}-outside`;
    folders.push(outside);
    mkdirSync(outside, { mode: 0o700 });
    writeFileSync(join(outside, 'fixture.json'), '{}');
    rmSync(join(updater, 'claude'), { recursive: true });
    symlinkSync(outside, join(updater, 'claude'));
    chmodSync(updater, 0o700);
    expect((await run(['remove', '--cli', 'claude'], data)).code).toBe(2);
    expect(existsSync(join(outside, 'fixture.json'))).toBe(true);
  });
});
