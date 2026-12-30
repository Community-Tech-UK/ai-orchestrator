import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { isOwnedProfilePath, prepareOwner, readRuntime, packagedBuildArgs, materializePackageDependencies } = require('./live-test-copy.js');
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));
const longAgo = () => new Date(Date.now() - 60 * 60_000);
function fixture() {
  const root = realpathSync(mkdtempSync('/tmp/aio-lt-runner-'));
  dirs.push(root);
  const data = join(root, 'profile');
  const executablePath = join(root, 'repo/release/Harness.app/Contents/MacOS/Harness');
  mkdirSync(join(executablePath, '..'), { recursive: true });
  writeFileSync(executablePath, 'fixture');
  return { root, data, executablePath, port: 9877, tree: 'a'.repeat(40), mode: 'packaged' };
}

describe('isolated live-test copy', () => {
  it('gives npm a real dependency root so nested package metadata reaches the signed package', () => {
    const f = fixture();
    const cache = join(f.root, 'install/node_modules');
    const repo = join(f.root, 'repo');
    for (const name of ['fixture-parent', 'fixture-child']) {
      mkdirSync(join(cache, name), { recursive: true });
      writeFileSync(join(cache, name, 'package.json'), JSON.stringify({ name, version: '1.0.0',
        ...(name === 'fixture-parent' ? { dependencies: { 'fixture-child': '1.0.0' } } : {}) }));
    }
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'fixture-project', version: '1.0.0', dependencies: { 'fixture-parent': '1.0.0' } }));
    symlinkSync(cache, join(repo, 'node_modules'));
    const inspect = () => {
      const result = spawnSync('npm', ['list', '-a', '--include', 'prod', '--include', 'optional', '--omit', 'dev', '--json', '--long', '--silent', '--loglevel=error'], { cwd: repo, encoding: 'utf8' });
      return JSON.parse(result.stdout).dependencies['fixture-parent'].dependencies['fixture-child'];
    };
    expect(inspect().version).toBeUndefined();
    materializePackageDependencies(f.root);
    expect(lstatSync(join(repo, 'node_modules')).isSymbolicLink()).toBe(false);
    expect(inspect()).toMatchObject({ version: '1.0.0', path: join(repo, 'node_modules/fixture-child') });
    writeFileSync(join(repo, 'node_modules/fixture-child/package.json'), 'owned change');
    expect(JSON.parse(readFileSync(join(cache, 'fixture-child/package.json'), 'utf8')).version).toBe('1.0.0');
  });
  it('removes a stand-in provider left in a reused profile, keeping the rest of its data', () => {
    const f = fixture();
    prepareOwner(f);
    mkdirSync(join(f.data, 'live-test-overrides'));
    writeFileSync(join(f.data, 'live-test-overrides/claude'), 'stand-in');
    writeFileSync(join(f.data, 'kept'), 'saved pause');
    prepareOwner(f);
    expect(existsSync(join(f.data, 'live-test-overrides'))).toBe(false);
    expect(readFileSync(join(f.data, 'kept'), 'utf8')).toBe('saved pause');
  });
  it('refuses to start again while a test-owned CLI install there is being updated, leaving the install and its receipts', () => {
    const f = fixture();
    prepareOwner(f);
    const install = join(f.data, 'live-test-overrides/cli-updater/claude');
    mkdirSync(install, { recursive: true, mode: 0o700 });
    writeFileSync(join(install, 'receipts.jsonl'), '{"event":"started"}\n', { mode: 0o600 });
    // The last copy has stopped, but the update it started (a process group of its own) still runs.
    const stopped = spawnSync('true').pid;
    const update = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    const lock = join(install, `update.lock.${stopped}.0123456789ab`);
    writeFileSync(lock, JSON.stringify({ pid: stopped, holder: 'app', group: update.pid, at: '2026-12-18T10:00:00.000Z' }), { mode: 0o600 });
    // Taken longer ago than any update the copy runs itself: once the copy has gone, nothing bounds what it started.
    utimesSync(lock, longAgo(), longAgo());
    try {
      expect(() => prepareOwner(f)).toThrow(/still in use: an update whose processes .* still run after process \d+ stopped holds its update lock/);
      expect(readFileSync(join(install, 'receipts.jsonl'), 'utf8')).toContain('started');
    } finally {
      process.kill(-update.pid!, 'SIGKILL');
    }
    // Once that update has ended (its lock released), the copy starts and clears the overrides as before.
    rmSync(lock);
    prepareOwner(f);
    expect(existsSync(join(f.data, 'live-test-overrides'))).toBe(false);
  });
  it('refuses to start again while the npm of a killed install still works in its half-made install', () => {
    const f = fixture();
    prepareOwner(f);
    // The `install` that made the folder was killed outright; the npm it started (a process group of its own) still runs.
    const killed = spawnSync('true').pid;
    const npm = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    const building = join(f.data, `live-test-overrides/cli-updater/.building-claude-${killed}-0123456789ab`);
    mkdirSync(join(building, 'install'), { recursive: true, mode: 0o700 });
    writeFileSync(join(building, `group.${npm.pid}`), '', { mode: 0o600 });
    // Started longer ago than any install runs itself: once the install has gone, nothing bounds its npm.
    utimesSync(building, longAgo(), longAgo());
    try {
      expect(() => prepareOwner(f)).toThrow(/still in use: the npm install that process \d+ started \(process group \d+\) still runs/);
      expect(existsSync(join(building, 'install'))).toBe(true);
    } finally {
      process.kill(-npm.pid!, 'SIGKILL');
    }
  });
  it('refuses the same way when remote-run.sh runs it as a command, without loading half of either script', () => {
    const f = fixture();
    prepareOwner(f);
    const install = join(f.data, 'live-test-overrides/cli-updater/claude');
    mkdirSync(install, { recursive: true, mode: 0o700 });
    writeFileSync(join(install, `update.lock.${process.pid}.0123456789ab`), JSON.stringify({ pid: process.pid, holder: 'app' }), { mode: 0o600 });
    const result = spawnSync(process.execPath, [join(__dirname, 'live-test-copy.js'), 'prepare', f.root, f.data, f.executablePath, f.mode, f.tree, String(f.port)], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(new RegExp(`^Live-test profile is still in use: process ${process.pid} holds its update lock`));
    expect(result.stderr).not.toMatch(/circular/);
    expect(existsSync(install)).toBe(true);
  });
  it('creates its own profile and can relaunch that profile without replacing its data', () => {
    const f = fixture();
    prepareOwner(f);
    writeFileSync(join(f.data, 'kept'), 'saved pause');
    prepareOwner(f);
    expect(readFileSync(join(f.data, 'kept'), 'utf8')).toBe('saved pause');
    expect(() => prepareOwner({ ...f, mode: 'dev' })).toThrow(/profile/);
  });

  it('keeps two copies on distinct profiles and owner receipts, and will not adopt one profile into another copy', () => {
    const first = fixture();
    const second = fixture();
    prepareOwner(first);
    prepareOwner(second);
    writeFileSync(join(first.data, 'kept'), 'first copy state');
    expect(existsSync(join(second.data, 'kept'))).toBe(false);
    expect(first.data).not.toBe(second.data);
    expect(JSON.parse(readFileSync(join(first.root, 'livetest-owner.json'), 'utf8')).dataPath).toBe(first.data);
    expect(JSON.parse(readFileSync(join(second.root, 'livetest-owner.json'), 'utf8')).dataPath).toBe(second.data);
    // A profile folder moved or copied under another copy's name keeps a marker for its old place, so it is refused.
    rmSync(second.data, { recursive: true });
    cpSync(first.data, second.data, { recursive: true });
    expect(() => prepareOwner(second)).toThrow(/different mode or directory/);
    expect(readFileSync(join(first.data, 'kept'), 'utf8')).toBe('first copy state');
  });

  it('clears the previous runtime receipt on every start, so a relaunch cannot pass on the last run\'s readiness', () => {
    const f = fixture();
    prepareOwner(f);
    writeFileSync(join(f.root, 'runtime.json'), JSON.stringify({ ready: true, pid: process.pid }));
    prepareOwner(f);
    expect(existsSync(join(f.root, 'runtime.json'))).toBe(false);
    expect(() => readRuntime(f.root)).toThrow();
  });

  it('refuses a package outside its owned copy and a profile outside /tmp/aio-lt-', () => {
    const f = fixture();
    expect(() => prepareOwner({ ...f, executablePath: process.execPath })).toThrow(/owned copy/);
    for (const data of ['/tmp/not-a-test-profile', '/Users/someone/Library/Application Support/harness', '/tmp/aio-other/aio-lt-x']) {
      expect(() => prepareOwner({ ...f, data })).toThrow(/aio-lt-/);
      expect(existsSync(data)).toBe(false);
    }
    expect(() => prepareOwner({ ...f, data: 'relative-profile' })).toThrow();
  });

  it('refuses an existing unowned profile or a symlink instead of claiming it', () => {
    const f = fixture();
    mkdirSync(f.data);
    expect(() => prepareOwner(f)).toThrow(/owned/);
    expect(existsSync(join(f.data, '.aio-livetest-profile.json'))).toBe(false);
    rmSync(f.data, { recursive: true });
    symlinkSync(join(f.root, 'repo'), f.data);
    expect(() => prepareOwner(f)).toThrow(/canonical/);
  });

  it('requires matching runtime identity, real packaged mode and readiness', () => {
    const f = fixture();
    prepareOwner(f);
    const runtime = { schemaVersion: 1, dataPath: f.data, executablePath: f.executablePath, tree: f.tree,
      mode: f.mode, port: f.port, isPackaged: true, ready: true, pid: process.pid, version: 'test' };
    const file = join(f.root, 'runtime.json');
    writeFileSync(file, JSON.stringify(runtime));
    expect(readRuntime(f.root)).toMatchObject({ ready: true, isPackaged: true });
    for (const change of [{ dataPath: '/tmp/aio-lt-other' }, { tree: 'b'.repeat(40) }, { isPackaged: false }, { ready: false }, { executablePath: '/Applications/Harness.app/Contents/MacOS/Harness' }]) {
      writeFileSync(file, JSON.stringify({ ...runtime, ...change }));
      expect(() => readRuntime(f.root)).toThrow();
    }
  });

  it('records a Codex pin and its issued launcher in the ownership receipt, and holds the runtime to both', () => {
    const f = { ...fixture(), mode: 'dev' };
    mkdirSync(join(f.root, 'codex-pin', 'bin'), { recursive: true });
    writeFileSync(join(f.root, 'codex-pin', 'bin', 'codex'), 'the issued launcher\n');
    // sha256 of the launcher above
    const codexPinLauncher = createHash('sha256').update('the issued launcher\n').digest('hex');
    const recorded = { codexPin: '0.177.4', codexPinLauncher };
    expect(prepareOwner({ ...f, codexPin: '0.177.4' })).toMatchObject(recorded);
    const runtime = { schemaVersion: 1, dataPath: f.data, executablePath: f.executablePath, tree: f.tree,
      mode: f.mode, port: f.port, isPackaged: false, ready: true, pid: process.pid, version: 'test' };
    writeFileSync(join(f.root, 'runtime.json'), JSON.stringify({ ...runtime, ...recorded }));
    expect(readRuntime(f.root)).toMatchObject(recorded);
    for (const other of [runtime, { ...runtime, ...recorded, codexPin: '0.178.0' }, { ...runtime, ...recorded, codexPinLauncher: 'b'.repeat(64) }]) {
      writeFileSync(join(f.root, 'runtime.json'), JSON.stringify(other));
      expect(() => readRuntime(f.root)).toThrow(/codexPin/);
    }
    expect(prepareOwner(f)).not.toHaveProperty('codexPin');
  });

  it('refuses a Codex pin that is not three plain numbers, or on a packaged copy', () => {
    const f = fixture();
    expect(() => prepareOwner({ ...f, mode: 'dev', codexPin: 'latest' })).toThrow(/Invalid live-test ownership/);
    expect(() => prepareOwner({ ...f, codexPin: '0.177.4' })).toThrow(/Invalid live-test ownership/);
    expect(existsSync(f.data)).toBe(false);
  });

  it('on Windows owns only the data folder remote-run.sh makes for copies, whatever the letter case', () => {
    const home = 'C:\\Users\\tester';
    const owned = (data: string) => isOwnedProfilePath(data, 'win32', home);
    expect(owned('C:\\Users\\tester\\.aio-devapps\\data\\aio-lt-run1')).toBe(true);
    expect(owned('c:\\users\\TESTER\\.aio-devapps\\data\\aio-lt-run1')).toBe(true);
    for (const data of ['C:\\Users\\tester\\AppData\\Roaming\\harness', 'C:\\Users\\tester\\.aio-devapps\\data\\other',
      'C:\\Users\\tester\\.aio-devapps\\data\\..\\..\\AppData\\aio-lt-x', 'C:\\Users\\other\\.aio-devapps\\data\\aio-lt-run1',
      '.aio-devapps\\data\\aio-lt-run1', '/tmp/aio-lt-run1']) expect(owned(data)).toBe(false);
    expect(isOwnedProfilePath('/tmp/aio-lt-run1', 'linux')).toBe(true);
    expect(isOwnedProfilePath('/home/me/aio-lt-run1', 'linux')).toBe(false);
  });

  it('keeps the signed normal packaging hooks and never installs or publishes', () => {
    const args = packagedBuildArgs('/tmp/aio-lt-package/output', 'fixture-signing-identity');
    expect(args).toContain('--dir');
    expect(args).not.toContain('dmg');
    expect(args).toContain('--publish=never');
    expect(args).toContain('--config.forceCodeSigning=true');
    expect(args).toContain('--config.mac.sign=scripts/sign-local-macos.js');
    expect(args).toContain('--config.afterPack=scripts/localbuild-after-pack.js');
    expect(args).toContain('--config.mac.identity=fixture-signing-identity');
  });
});
