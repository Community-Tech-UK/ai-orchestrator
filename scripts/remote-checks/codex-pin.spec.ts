import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as liveTestContext from '../../src/main/app/live-test-context';

const require = createRequire(import.meta.url);

interface RunResult { status: number | null; stdout: string; stderr: string; error?: Error }
type Run = (command: string, args: string[], options?: Record<string, unknown>) => RunResult;
const pin = require('./codex-pin.js') as {
  READBACK_PREFIX: string;
  assertVersion(version: unknown): string;
  assertPinFolder(folder: unknown, options?: { version?: string; job?: string }): string;
  install(version: string, folder: string, deps?: { run?: Run; node?: string; job?: string }): { version: string; cli: string };
  readback(folder: string, checkout: string, deps?: { run?: Run; tsx?: string; job?: string }): { result: Record<string, unknown>; detail: string };
  place(folder: string, data: string, deps?: { job?: string }): { target: string };
  held(folder: string, data: string, checkout: string, deps: { run?: Run; app: typeof liveTestContext; job?: string }): { version: string; cli: string };
  main(argv: string[], write: (text: string) => void): number;
  launcherPath(folder: string): string;
};

const { prepareOwner } = require('./live-test-copy.js') as { prepareOwner(options: Record<string, unknown>): unknown };

const folders: string[] = [];
afterEach(() => {
  liveTestContext.initializeHarnessLiveTest({ env: {}, appDataPath: '/unused', isPackaged: false, execPath: process.execPath });
  folders.splice(0).forEach(folder => rmSync(folder, { recursive: true, force: true }));
});

/** A copy's job folder as remote-run.sh leaves it for the job (`devapps/apps/<port>` and its records), and the pin folder in it. */
function copyFolder(records: Record<string, string | null> = {}, path = 'devapps/apps/9877') {
  const base = realpathSync(mkdtempSync('/tmp/aio-codex-pin-'));
  folders.push(base);
  const job = join(base, path);
  mkdirSync(job, { recursive: true, mode: 0o700 });
  const all = { data: '/tmp/aio-lt-spec', tree: 'a'.repeat(40), mode: 'dev', 'codex-pin-version': '0.177.4', ...records };
  for (const [name, value] of Object.entries(all)) if (value !== null) writeFileSync(join(job, name), `${value}\n`);
  return { base, job, folder: join(job, 'codex-pin') };
}

/** What npm would leave behind for @openai/codex@<version>, and a `--version` that answers for the launcher. */
function fakeRun(options: { installed?: string; cli?: string; npmStatus?: number; regenerate?: number; calls?: string[] } = {}): Run {
  return (command, args, runOptions) => {
    options.calls?.push([command, ...args].join(' '));
    if (command === 'npm') {
      if (options.npmStatus) return { status: options.npmStatus, stdout: '', stderr: 'network down' };
      const prefix = args[args.indexOf('--prefix') + 1]!;
      const root = join(prefix, 'node_modules', '@openai', 'codex');
      mkdirSync(join(root, 'bin'), { recursive: true });
      writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@openai/codex', version: options.installed ?? '0.177.4', bin: { codex: 'bin/codex.js' } }));
      writeFileSync(join(root, 'bin', 'codex.js'), '// fixture\n');
      const cache = args[args.indexOf('--cache') + 1]!;
      mkdirSync(cache, { recursive: true });
      writeFileSync(join(cache, 'blob'), 'cached');
      return { status: 0, stdout: '', stderr: '' };
    }
    if (command.endsWith('/codex')) return { status: 0, stdout: options.cli ?? 'codex-cli 0.177.4', stderr: '' };
    // the protocol regeneration check, run with the pin first on PATH
    expect((runOptions?.['env'] as Record<string, string>)['PATH']).toMatch(/^(?:\/private)?\/tmp\/aio-codex-pin-[^:]*\/codex-pin\/bin:/);
    return { status: options.regenerate ?? 0, stdout: '', stderr: 'Codex protocol manifest is stale' };
  };
}

function installed(deps: Parameters<typeof fakeRun>[0] = {}, version = '0.177.4') {
  const { job, folder } = copyFolder();
  pin.install(version, folder, { job: dirname(folder), run: fakeRun(deps), node: process.execPath });
  return { job, folder };
}

function checkout(stamp = 'codex-cli 0.177.4') {
  const root = realpathSync(mkdtempSync('/tmp/aio-codex-pin-checkout-'));
  folders.push(root);
  const dir = join(root, 'dist/main/cli/adapters/codex/generated');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'app-server-protocol.gen.js'), `exports.CODEX_APP_SERVER_PROTOCOL_VERSION = "${stamp}";\n`);
  return root;
}

/** A live-test profile with its marker; given a job folder, also the one that job's ownership record names, with its pin. */
function ownedData(job?: string, record: Record<string, unknown> = {}) {
  const data = realpathSync(mkdtempSync('/tmp/aio-lt-codex-pin-'));
  folders.push(data);
  writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: data }));
  if (job) writeFileSync(join(job, 'livetest-owner.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: data, codexPin: '0.177.4', ...record }));
  return data;
}

describe('codex-pin version and folder rules', () => {
  it.each(['0.177.4', '1.0.0', '10.20.30'])('accepts %s', (version) => {
    expect(pin.assertVersion(version)).toBe(version);
  });

  it.each(['', 'latest', '0.177', '0.177.4-beta.1', '0.177.4 ', '^0.177.4', '0.177.4; rm -rf /', '../0.177.4', undefined, 5])('refuses %j', (version) => {
    expect(() => pin.assertVersion(version)).toThrow(/three plain numbers/);
  });

  it('refuses a folder that is not codex-pin inside a copy\'s own job folder', () => {
    const { job, folder } = copyFolder();
    expect(pin.assertPinFolder(folder, { job })).toBe(folder);
    expect(() => pin.assertPinFolder(join(job, 'other'), { job })).toThrow(/ending in \/codex-pin/);
    expect(() => pin.assertPinFolder(`${job}/../codex-pin`, { job })).toThrow(/ending in \/codex-pin/);
    expect(() => pin.assertPinFolder('codex-pin', { job })).toThrow(/absolute plain path/);
    expect(() => pin.assertPinFolder('/tmp/codex-pin', { job: '/tmp' })).toThrow(/job folder of a live-test copy/);
    expect(() => pin.assertPinFolder(join(job, 'has space', 'codex-pin'), { job })).toThrow(/absolute plain path/);
  });

  it('works only in the job folder whose checkout holds the script, however well another job folder is formed', () => {
    const mine = copyFolder();
    const other = copyFolder({}, 'devapps/apps/9878');
    expect(() => pin.assertPinFolder(other.folder, { job: mine.job })).toThrow(/checked out for/);
    // run for real, the script's own job is the folder above this checkout, never a well-formed folder elsewhere
    expect(() => pin.assertPinFolder(mine.folder)).toThrow(/checked out for/);
    const calls: string[] = [];
    expect(() => pin.install('0.177.4', other.folder, { run: fakeRun({ calls }), node: process.execPath, job: mine.job })).toThrow(/checked out for/);
    expect(calls).toEqual([]);
    expect(existsSync(other.folder)).toBe(false);
  });

  it.each([
    ['is an ordinary folder holding data and tree files', {}, 'project'],
    ['is not named by a port', {}, 'devapps/apps/latest'],
    ['is not under devapps/apps', {}, 'devapps/other/9877'],
    ['records no pin', { 'codex-pin-version': null }, undefined],
    ['records that there is no pin', { 'codex-pin-version': 'none' }, undefined],
    ['records a packaged copy', { mode: 'packaged' }, undefined],
    ['records no mode', { mode: null }, undefined],
    ['records a profile outside /tmp/aio-lt-', { data: '/tmp/elsewhere' }, undefined],
    ['records no files', { tree: 'not-a-tree' }, undefined],
  ])('refuses a job folder that %s, and deletes nothing in it', (_name, records, path) => {
    const { folder } = copyFolder(records, path);
    mkdirSync(folder, { mode: 0o700 });
    writeFileSync(join(folder, 'keep'), 'mine');
    const calls: string[] = [];
    expect(() => pin.install('0.177.4', folder, { job: dirname(folder), run: fakeRun({ calls }), node: process.execPath })).toThrow(/job folder of a live-test copy/);
    expect(readFileSync(join(folder, 'keep'), 'utf8')).toBe('mine');
    expect(calls).toEqual([]);
  });

  it('refuses a job folder others can get into', () => {
    const { job, folder } = copyFolder();
    chmodSync(job, 0o750);
    expect(() => pin.assertPinFolder(folder, { job })).toThrow(/job folder of a live-test copy/);
  });

  it('installs only the version the job was started with', () => {
    const { folder } = copyFolder();
    const calls: string[] = [];
    expect(() => pin.install('0.178.0', folder, { job: dirname(folder), run: fakeRun({ calls }) })).toThrow(/started with Codex 0\.177\.4, not 0\.178\.0/);
    expect(calls).toEqual([]);
    expect(existsSync(folder)).toBe(false);
  });

  it.each([
    ['a folder of someone else\'s', (folder: string) => { mkdirSync(folder, { mode: 0o700 }); writeFileSync(join(folder, 'keep'), 'mine'); }],
    ['a folder with an install marker in it', (folder: string) => {
      mkdirSync(folder, { mode: 0o700 });
      writeFileSync(join(folder, '.aio-codex-pin'), '0.177.4\n');
      writeFileSync(join(folder, 'keep'), 'mine');
    }],
  ])('installs over nothing already there, even %s in a real job folder, and deletes none of it', (_name, make) => {
    const { folder } = copyFolder();
    make(folder);
    const calls: string[] = [];
    expect(() => pin.install('0.177.4', folder, { job: dirname(folder), run: fakeRun({ calls }), node: process.execPath })).toThrow(/already exists/);
    expect(readFileSync(join(folder, 'keep'), 'utf8')).toBe('mine');
    expect(calls).toEqual([]);
  });

  it('refuses a pin folder that is a link, or a copy folder that is itself a link', () => {
    const { job, folder } = copyFolder();
    const elsewhere = realpathSync(mkdtempSync('/tmp/aio-codex-pin-target-'));
    folders.push(elsewhere);
    symlinkSync(elsewhere, folder);
    expect(() => pin.assertPinFolder(folder, { job })).toThrow(/must not be a link/);
    expect(() => pin.install('0.177.4', folder, { job, run: fakeRun(), node: process.execPath })).toThrow(/must not be a link/);
    expect(readdirSync(elsewhere)).toEqual([]);
    const aliased = copyFolder();
    const alias = join(aliased.base, 'devapps/apps/9878');
    symlinkSync(aliased.job, alias);
    expect(() => pin.assertPinFolder(join(alias, 'codex-pin'), { job: alias })).toThrow(/job folder of a live-test copy/);
    const linkedBase = `${aliased.base}-alias`;
    symlinkSync(aliased.base, linkedBase);
    folders.push(linkedBase);
    expect(() => pin.assertPinFolder(join(linkedBase, 'devapps/apps/9877/codex-pin'), { job: join(linkedBase, 'devapps/apps/9877') })).toThrow(/reached through a link/);
  });
});

describe('codex-pin install', () => {
  it('installs only the one package with scripts off and a private cache, then removes the cache', () => {
    const calls: string[] = [];
    const { folder } = installed({ calls });
    expect(calls[0]).toContain('npm install --prefix');
    expect(calls[0]).toContain('--ignore-scripts');
    expect(calls[0]).toContain(`--cache ${join(folder, 'npm-cache')}`);
    expect(calls[0]).toMatch(/@openai\/codex@0\.177\.4$/);
    expect(existsSync(join(folder, 'npm-cache'))).toBe(false);
    // the Node a join runs `held` with
    expect(readFileSync(join(folder, 'node-path'), 'utf8')).toBe(`${process.execPath}\n`);
  });

  it('writes a plain private launcher that runs the installed entry with the given Node, and records the read-back', () => {
    const { folder } = installed();
    const launcher = pin.launcherPath(folder);
    expect(readFileSync(launcher, 'utf8')).toBe(`#!/bin/sh\nexec '${process.execPath}' '${join(folder, 'node_modules/@openai/codex/bin/codex.js')}' "$@"\n`);
    expect(statSync(launcher).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(join(folder, 'pin.json'), 'utf8'))).toMatchObject({ version: '0.177.4', cli: 'codex-cli 0.177.4' });
  });

  it('refuses, and leaves nothing behind, when npm fails, installs another version, or the command reads back wrong', () => {
    for (const deps of [{ npmStatus: 1 }, { installed: '0.178.0' }, { cli: 'codex-cli 0.179.0' }]) {
      const { folder } = copyFolder();
      expect(() => pin.install('0.177.4', folder, { job: dirname(folder), run: fakeRun(deps), node: process.execPath })).toThrow(/could not install|not 0\.177\.4|reads back as/);
      expect(existsSync(folder)).toBe(false);
    }
  });

  it('refuses a version or folder out of bounds before running anything', () => {
    const calls: string[] = [];
    const { job } = copyFolder();
    expect(() => pin.install('latest', join(job, 'codex-pin'), { job: dirname(join(job, 'codex-pin')), run: fakeRun({ calls }) })).toThrow(/three plain numbers/);
    expect(() => pin.install('0.177.4', join(job, 'elsewhere'), { job: dirname(join(job, 'elsewhere')), run: fakeRun({ calls }) })).toThrow(/codex-pin/);
    expect(() => pin.install('0.177.4', '/tmp/codex-pin', { job: dirname('/tmp/codex-pin'), run: fakeRun({ calls }) })).toThrow(/job folder of a live-test copy/);
    expect(calls).toEqual([]);
  });

  it('never installs over an earlier install, which remote-run.sh removes before every start', () => {
    const { folder } = installed();
    writeFileSync(join(folder, 'stale'), 'old');
    expect(() => pin.install('0.177.4', folder, { job: dirname(folder), run: fakeRun(), node: process.execPath })).toThrow(/already exists/);
    expect(readFileSync(join(folder, 'stale'), 'utf8')).toBe('old');
  });

  it('refuses a Node whose path a launcher could not hold', () => {
    const { folder } = copyFolder();
    expect(() => pin.install('0.177.4', folder, { job: dirname(folder), run: fakeRun(), node: "/tmp/it's/node" })).toThrow(/launcher cannot hold/);
  });
});

describe('codex-pin readback', () => {
  it('reports the executable, the built protocol and a current regeneration when all are the pin', () => {
    const { folder } = installed();
    const { result } = pin.readback(folder, checkout(), { job: dirname(folder), run: fakeRun(), tsx: '/unused/tsx-cli.mjs' });
    expect(result).toEqual({ requested: '0.177.4', cli: 'codex-cli 0.177.4', protocolStamp: 'codex-cli 0.177.4', protocolCheck: 'current', matches: true });
  });

  it('does not match when the built protocol is another version (the stamp a newer computer CLI would have left)', () => {
    const { folder } = installed();
    const { result } = pin.readback(folder, checkout('codex-cli 0.178.0'), { job: dirname(folder), run: fakeRun(), tsx: '/unused/tsx-cli.mjs' });
    expect(result).toMatchObject({ protocolStamp: 'codex-cli 0.178.0', matches: false });
  });

  it('does not match when the same executable regenerates a different protocol', () => {
    const { folder } = installed();
    const { result, detail } = pin.readback(folder, checkout(), { job: dirname(folder), run: fakeRun({ regenerate: 1 }), tsx: '/unused/tsx-cli.mjs' });
    expect(result).toMatchObject({ protocolCheck: 'stale', matches: false });
    expect(detail).toContain('stale');
  });

  it('does not match when the executable reads back as another version', () => {
    const { folder } = installed();
    const run = fakeRun({ cli: 'codex-cli 0.179.0' });
    expect(pin.readback(folder, checkout(), { job: dirname(folder), run, tsx: '/unused/tsx-cli.mjs' }).result).toMatchObject({ cli: 'codex-cli 0.179.0', matches: false });
  });

  it('fails clearly when the copy was not built', () => {
    const { folder } = installed();
    const empty = realpathSync(mkdtempSync('/tmp/aio-codex-pin-checkout-'));
    folders.push(empty);
    expect(() => pin.readback(folder, empty, { job: dirname(folder), run: fakeRun(), tsx: '/unused/tsx-cli.mjs' })).toThrow(/no built protocol file/);
  });
});

describe('codex-pin place', () => {
  it('copies the launcher into the owned profile as a plain private file with one name', () => {
    const { job, folder } = installed();
    const data = ownedData(job);
    const { target } = pin.place(folder, data, { job: dirname(folder) });
    expect(target).toBe(join(data, 'live-test-overrides', 'codex-pin', 'codex'));
    const stat = lstatSync(target);
    expect(stat.isFile() && stat.nlink === 1 && (stat.mode & 0o777) === 0o700).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe(readFileSync(pin.launcherPath(folder), 'utf8'));
    // placing again replaces it
    expect(pin.place(folder, data, { job: dirname(folder) }).target).toBe(target);
  });

  it('refuses a data folder that is not an owned live-test profile', () => {
    const { folder } = installed();
    expect(() => pin.place(folder, '/tmp', { job: dirname(folder) })).toThrow(/own \/tmp\/aio-lt- folder/);
    const bare = realpathSync(mkdtempSync('/tmp/aio-lt-codex-pin-'));
    folders.push(bare);
    expect(() => pin.place(folder, bare, { job: dirname(folder) })).toThrow(/ownership marker/);
    const wrongMode = ownedData();
    writeFileSync(join(wrongMode, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'packaged', dataPath: wrongMode }));
    expect(() => pin.place(folder, wrongMode, { job: dirname(folder) })).toThrow(/ownership marker/);
    expect(existsSync(join(bare, 'live-test-overrides'))).toBe(false);
  });

  it('refuses another job\'s valid profile, and writes nothing in it', () => {
    const mine = installed();
    ownedData(mine.job);
    const other = installed();
    const theirs = ownedData(other.job);
    expect(() => pin.place(mine.folder, theirs, { job: dirname(mine.folder) })).toThrow(/not the profile this job owns/);
    expect(existsSync(join(theirs, 'live-test-overrides'))).toBe(false);
  });

  it.each([
    ['has no ownership record', null],
    ['was prepared without a pin', { codexPin: undefined }],
    ['was prepared for another pin', { codexPin: '0.178.0' }],
    ['was prepared as a packaged copy', { mode: 'packaged' }],
  ])('refuses a job that %s', (_name, record) => {
    const { job, folder } = installed();
    const data = record ? ownedData(job, record) : ownedData();
    expect(() => pin.place(folder, data, { job: dirname(folder) })).toThrow(/not the profile this job owns|not prepared for Codex/);
    expect(existsSync(join(data, 'live-test-overrides'))).toBe(false);
  });

  it.each(['live-test-overrides', 'live-test-overrides/codex-pin'])('refuses a link at %s, before writing through it', (linked) => {
    const { job, folder } = installed();
    const data = ownedData(job);
    const elsewhere = realpathSync(mkdtempSync('/tmp/aio-codex-pin-target-'));
    folders.push(elsewhere);
    if (linked.includes('/')) mkdirSync(join(data, 'live-test-overrides'), { mode: 0o700 });
    symlinkSync(elsewhere, join(data, linked));
    expect(() => pin.place(folder, data, { job: dirname(folder) })).toThrow(/real folder/);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('replaces a link left under the launcher\'s name instead of writing through it', () => {
    const { job, folder } = installed();
    const data = ownedData(job);
    const outside = join(job, 'outside');
    writeFileSync(outside, 'untouched');
    const dir = join(data, 'live-test-overrides', 'codex-pin');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    symlinkSync(outside, join(dir, 'codex'));
    const { target } = pin.place(folder, data, { job: dirname(folder) });
    expect(lstatSync(target).isFile()).toBe(true);
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
  });
});

describe('codex-pin held', () => {
  /** A copy as its job leaves it: the ownership record issued for the pin, and the launcher placed in the profile. */
  function preparedCopy() {
    const { job, folder } = installed();
    const data = ownedData();
    prepareOwner({ root: job, data, executablePath: realpathSync(process.execPath), mode: 'dev', tree: 'a'.repeat(40), port: 9877, codexPin: '0.177.4' });
    return { job, folder, data, placed: pin.place(folder, data, { job: dirname(folder) }).target };
  }
  const held = (copy: { folder: string; data: string }, run = fakeRun()) => pin.held(copy.folder, copy.data, '/unused', { run, app: liveTestContext, job: dirname(copy.folder) });

  it('accepts the issued launcher that answers as the pin', () => {
    expect(held(preparedCopy())).toEqual({ version: '0.177.4', cli: 'codex-cli 0.177.4' });
  });

  it.each([
    ['is writable by its group', (placed: string) => chmodSync(placed, 0o770), /not writable by others/],
    ['is writable by everyone', (placed: string) => chmodSync(placed, 0o702), /not writable by others/],
    ['is not executable', (placed: string) => chmodSync(placed, 0o600), /EACCES|permission denied/],
    ['has a second name', (placed: string) => linkSync(placed, `${placed}-again`), /no other name/],
    ['is a link', (placed: string) => { rmSync(placed); symlinkSync('/bin/sh', placed); }, /plain file/],
    ['is gone', (placed: string) => rmSync(placed), /pinned launcher is gone/],
    ['was changed', (placed: string) => writeFileSync(placed, '#!/bin/sh\n'), /not the one issued/],
  ])('refuses, as the app does, a launcher that %s', (_name, spoil, reason) => {
    const copy = preparedCopy();
    spoil(copy.placed);
    expect(() => held(copy)).toThrow(reason);
  });

  it('refuses a launcher changed together with the job\'s own, so matching the job\'s file is not enough', () => {
    const copy = preparedCopy();
    for (const launcher of [copy.placed, pin.launcherPath(copy.folder)]) writeFileSync(launcher, '#!/bin/sh\n');
    expect(() => held(copy)).toThrow(/not the one issued/);
  });

  it('refuses a changed profile marker, another pin in the record, and an issued launcher that answers otherwise', () => {
    const copy = preparedCopy();
    expect(() => held(copy, fakeRun({ cli: 'codex-cli 0.178.0' }))).toThrow(/reads back as "codex-cli 0\.178\.0"/);
    const ownerFile = join(copy.job, 'livetest-owner.json');
    const owner = readFileSync(ownerFile, 'utf8');
    writeFileSync(ownerFile, JSON.stringify({ ...JSON.parse(owner), codexPin: '0.178.0' }));
    expect(() => held(copy)).toThrow(/not prepared for Codex 0\.177\.4/);
    writeFileSync(ownerFile, owner);
    writeFileSync(join(copy.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: '/tmp/aio-lt-elsewhere' }));
    expect(() => held(copy)).toThrow(/no matching ownership marker/);
  });
});

describe('codex-pin command line', () => {
  it('prints one machine-readable read-back line and exits 0 only when it matches', () => {
    const lines: string[] = [];
    expect(pin.main(['install', 'latest', '/tmp/x/codex-pin'], text => lines.push(text))).toBe(1);
    expect(lines.join('')).toMatch(/three plain numbers/);
    expect(pin.main(['nonsense'], text => lines.push(text))).toBe(2);
    expect(pin.READBACK_PREFIX).toBe('AIO_CODEX_PIN_READBACK ');
  });
});
