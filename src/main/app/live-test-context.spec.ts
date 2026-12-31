import { createHash } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  codexCommand, harnessLiveTestDataPath, initializeHarnessLiveTest, isHarnessLiveTest, isLiveTestSharedSignInFolder, isOwnedProfilePath, LIVE_TEST_OVERRIDES_DIR,
  liveTestFakeKeys, liveTestSharedSignIns, resolveLiveTestAntigravityStandIn, resolveLiveTestBwStandIn, resolveLiveTestClaudeStandIn, resolveLiveTestCodexPin,
  resolveLiveTestCursorStandIn, resolveLiveTestOpenCodeFixture, writeHarnessLiveTestReceipt,
} from './live-test-context';

const dirs: string[] = [];
afterEach(() => {
  initializeHarnessLiveTest({ env: {}, appDataPath: '/unused', isPackaged: false, execPath: process.execPath });
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});

function fixture() {
  const root = realpathSync(mkdtempSync('/tmp/aio-lt-context-'));
  dirs.push(root);
  const data = join(root, 'profile');
  mkdirSync(data, { mode: 0o700 });
  const executable = join(root, 'repo/release/Harness.app/Contents/MacOS/Harness');
  mkdirSync(join(executable, '..'), { recursive: true });
  writeFileSync(executable, 'fixture');
  const ownerFile = join(root, 'livetest-owner.json');
  const owner = { schemaVersion: 1, mode: 'packaged', tree: 'a'.repeat(40), dataPath: data, executablePath: executable, port: 9877 };
  writeFileSync(ownerFile, JSON.stringify(owner), { mode: 0o600 });
  writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'packaged', dataPath: data }), { mode: 0o600 });
  return { root, data, executable, ownerFile, owner,
    options: { appDataPath: join(root, 'normal'), isPackaged: true, execPath: executable,
      env: { AIO_LIVETEST: '1', AIO_LIVETEST_USER_DATA_PATH: data, AIO_LIVETEST_OWNER_FILE: ownerFile } },
  };
}

describe('owned live-test context', () => {
  it('binds a packaged runtime receipt to its real executable, profile and snapshot', () => {
    const f = fixture();
    expect(initializeHarnessLiveTest(f.options)?.dataPath).toBe(f.data);
    expect(isHarnessLiveTest()).toBe(true);
    expect(harnessLiveTestDataPath()).toBe(f.data);
    writeHarnessLiveTestReceipt({ pid: process.pid, isPackaged: true, version: 'test', ready: true });
    expect(JSON.parse(readFileSync(join(f.root, 'runtime.json'), 'utf8'))).toMatchObject({
      pid: process.pid, isPackaged: true, ready: true, tree: f.owner.tree, dataPath: f.data, executablePath: f.executable,
    });
  });

  it('refuses partial enablement, startup-smoke mixing and a wrong executable or mode', () => {
    const f = fixture();
    expect(() => initializeHarnessLiveTest({ ...f.options, env: { AIO_LIVETEST: '1' } })).toThrow();
    expect(() => initializeHarnessLiveTest({ ...f.options, env: { ...f.options.env, AIO_LIVETEST: '' } })).toThrow();
    expect(() => initializeHarnessLiveTest({ ...f.options, env: { ...f.options.env, AIO_STARTUP_SMOKE: '1' } })).toThrow();
    expect(() => initializeHarnessLiveTest({ ...f.options, execPath: process.execPath })).toThrow(/executable/);
    expect(() => initializeHarnessLiveTest({ ...f.options, isPackaged: false })).toThrow(/mode/);
    expect(isHarnessLiveTest()).toBe(false);
    expect(harnessLiveTestDataPath()).toBeNull();
  });

  it('refuses normal-profile overlap and a symlinked profile', () => {
    const f = fixture();
    expect(() => initializeHarnessLiveTest({ ...f.options, appDataPath: f.data })).toThrow(/overlap/);
    const link = join(f.root, 'profile-link');
    symlinkSync(f.data, link);
    expect(() => initializeHarnessLiveTest({ ...f.options, env: { ...f.options.env, AIO_LIVETEST_USER_DATA_PATH: link } })).toThrow(/canonical/);
  });

  it('refuses a missing profile marker, public ownership receipt and a package outside the owned copy', () => {
    const f = fixture();
    rmSync(join(f.data, '.aio-livetest-profile.json'));
    expect(() => initializeHarnessLiveTest(f.options)).toThrow();
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'packaged', dataPath: f.data }));
    chmodSync(f.ownerFile, 0o644);
    expect(() => initializeHarnessLiveTest(f.options)).toThrow(/private/);
    chmodSync(f.ownerFile, 0o600);
    writeFileSync(f.ownerFile, JSON.stringify({ ...f.owner, executablePath: process.execPath }));
    expect(() => initializeHarnessLiveTest({ ...f.options, execPath: process.execPath })).toThrow(/owned copy/);
  });

  it('on Windows owns only the data folder made for test copies, whatever the letter case', () => {
    const home = 'C:\\Users\\tester';
    const owned = (data: string) => isOwnedProfilePath(data, 'win32', home);
    expect(owned('C:\\Users\\tester\\.aio-devapps\\data\\aio-lt-run1')).toBe(true);
    expect(owned('c:\\users\\TESTER\\.aio-devapps\\data\\aio-lt-run1')).toBe(true);
    for (const data of ['C:\\Users\\tester\\AppData\\Roaming\\harness', 'C:\\Users\\tester\\.aio-devapps\\data\\other',
      'C:\\Users\\tester\\.aio-devapps\\data\\..\\..\\AppData\\aio-lt-x', 'C:\\Users\\other\\.aio-devapps\\data\\aio-lt-run1',
      '/tmp/aio-lt-run1']) expect(owned(data)).toBe(false);
  });
});

describe('isolated profile validation', () => {
  it('requires absolute profile and ownership paths before touching either', () => {
    const f = fixture();
    expect(() => initializeHarnessLiveTest({ ...f.options, env: { ...f.options.env, AIO_LIVETEST_USER_DATA_PATH: 'profile' } })).toThrow(/absolute/);
    expect(() => initializeHarnessLiveTest({ ...f.options, env: { ...f.options.env, AIO_LIVETEST_OWNER_FILE: 'livetest-owner.json' } })).toThrow(/absolute/);
    expect(isHarnessLiveTest()).toBe(false);
  });

  it('rejects a profile outside the folder made for test copies, even when it exists and is private', () => {
    const f = fixture();
    const outside = realpathSync(mkdtempSync('/tmp/not-a-test-'));
    dirs.push(outside);
    chmodSync(outside, 0o700);
    const env = { ...f.options.env, AIO_LIVETEST_USER_DATA_PATH: outside };
    expect(() => initializeHarnessLiveTest({ ...f.options, env })).toThrow(/aio-lt-/);
    // The everyday profile locations are not test profiles either.
    for (const normal of ['harness', 'harness-dev']) {
      const production = join(f.root, 'normal', normal);
      mkdirSync(production, { recursive: true, mode: 0o700 });
      expect(() => initializeHarnessLiveTest({ ...f.options, env: { ...f.options.env, AIO_LIVETEST_USER_DATA_PATH: production } })).toThrow(/aio-lt-|overlap/);
    }
    expect(harnessLiveTestDataPath()).toBeNull();
  });

  it('refuses a profile inside, or holding, either everyday profile folder', () => {
    const f = fixture();
    for (const normal of ['harness', 'harness-dev']) {
      // Everyday profile inside the test profile.
      expect(() => initializeHarnessLiveTest({ ...f.options, appDataPath: join(f.data, normal, '..') })).toThrow(/overlap/);
      // Test profile inside the everyday profile: app data is rebuilt so that <appData>/<normal> holds the test root.
      const holder = realpathSync(mkdtempSync('/tmp/aio-lt-holder-'));
      dirs.push(holder);
      mkdirSync(join(holder, normal), { mode: 0o700 });
      const nested = join(holder, normal, 'aio-lt-profile');
      mkdirSync(nested, { mode: 0o700 });
      writeFileSync(join(nested, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'packaged', dataPath: nested }), { mode: 0o600 });
      writeFileSync(f.ownerFile, JSON.stringify({ ...f.owner, dataPath: nested }), { mode: 0o600 });
      expect(() => initializeHarnessLiveTest({ ...f.options, appDataPath: holder, env: { ...f.options.env, AIO_LIVETEST_USER_DATA_PATH: nested } }))
        .toThrow(/aio-lt-|overlap/);
    }
  });

  it('leaves a normal launch alone: no owned profile, no receipt, no matter what sits in /tmp', () => {
    const f = fixture();
    expect(initializeHarnessLiveTest({ ...f.options, env: {} })).toBeNull();
    expect(isHarnessLiveTest()).toBe(false);
    writeHarnessLiveTestReceipt({ pid: process.pid, isPackaged: true, version: 'test', ready: true });
    expect(existsSync(join(f.root, 'runtime.json'))).toBe(false);
  });

  it.each([
    ['port below the unprivileged range', { port: 80 }],
    ['port above the range', { port: 70000 }],
    ['malformed snapshot identity', { tree: 'not-a-tree' }],
    ['unknown schema version', { schemaVersion: 2 }],
    ['profile named by the owner is another folder', { dataPath: '/tmp/aio-lt-someone-else' }],
  ])('refuses an ownership receipt with a %s', (_name, change) => {
    const f = fixture();
    writeFileSync(f.ownerFile, JSON.stringify({ ...f.owner, ...change }), { mode: 0o600 });
    expect(() => initializeHarnessLiveTest(f.options)).toThrow();
    expect(isHarnessLiveTest()).toBe(false);
  });

  it('refuses a profile whose marker was written for another folder or mode', () => {
    const f = fixture();
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'packaged', dataPath: '/tmp/aio-lt-elsewhere' }));
    expect(() => initializeHarnessLiveTest(f.options)).toThrow(/marker/);
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: f.data }));
    expect(() => initializeHarnessLiveTest(f.options)).toThrow(/marker/);
  });

  it('publishes provenance only from the validated process, marking not-ready until the app says so', () => {
    const f = fixture();
    initializeHarnessLiveTest(f.options);
    writeHarnessLiveTestReceipt({ pid: 4242, isPackaged: true, version: '1.2.3', ready: false });
    const receipt = JSON.parse(readFileSync(join(f.root, 'runtime.json'), 'utf8'));
    expect(receipt).toMatchObject({ pid: 4242, ready: false, application: 'Harness', mode: 'packaged', version: '1.2.3', executablePath: f.executable });
    expect(Object.keys(receipt).sort()).toEqual([
      'application', 'dataPath', 'executablePath', 'isPackaged', 'mode', 'observedAt', 'pid', 'port', 'ready', 'root', 'schemaVersion', 'tree', 'version',
    ]);
  });
});

describe('live-test fake keys (dev-app.js start --fake-key)', () => {
  const NONE = { anthropic: false, openai: false };
  const withKeys = (f: ReturnType<typeof fixture>, value: string) => ({ ...f.options, env: { ...f.options.env, AIO_LIVETEST_FAKE_KEYS: value } });
  /** The fixture as a development copy owns it: its owner and profile marker say `dev`, and the app is not packaged. */
  function devFixture() {
    const f = fixture();
    writeFileSync(f.ownerFile, JSON.stringify({ ...f.owner, mode: 'dev' }), { mode: 0o600 });
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: f.data }), { mode: 0o600 });
    return { ...f, options: { ...f.options, isPackaged: false } };
  }

  it('are names read only by a validated live test, and none in every other app', () => {
    const f = devFixture();
    expect(liveTestFakeKeys()).toEqual(NONE);
    initializeHarnessLiveTest(withKeys(f, 'anthropic'));
    expect(liveTestFakeKeys()).toEqual({ anthropic: true, openai: false });
    initializeHarnessLiveTest(withKeys(f, 'openai,anthropic'));
    expect(liveTestFakeKeys()).toEqual({ anthropic: true, openai: true });
    initializeHarnessLiveTest(f.options);
    expect(liveTestFakeKeys()).toEqual(NONE);
  });

  // dev-app.js refuses --fake-key with --packaged; the app itself refuses the variable in a packaged copy as well.
  it('are refused in a packaged copy, however valid its owner and names', () => {
    const f = fixture();
    expect(initializeHarnessLiveTest(f.options)?.mode).toBe('packaged');
    for (const value of ['anthropic', 'openai', 'anthropic,openai', '']) {
      expect(() => initializeHarnessLiveTest(withKeys(f, value)), value).toThrow(/development live-test copies only/);
      expect(isHarnessLiveTest()).toBe(false);
      expect(liveTestFakeKeys()).toEqual(NONE);
    }
  });

  it('refuses anything but the two names, and never makes an ordinary launch a live test on its own', () => {
    const f = devFixture();
    for (const value of ['', 'anthropic,', 'ANTHROPIC_API_KEY=x', 'sk-ant-api03-not-real', 'google']) {
      initializeHarnessLiveTest(withKeys(f, 'anthropic'));
      expect(() => initializeHarnessLiveTest(withKeys(f, value)), value).toThrow(/AIO_LIVETEST_FAKE_KEYS takes/);
      expect(isHarnessLiveTest()).toBe(false);
      expect(liveTestFakeKeys()).toEqual(NONE);
    }
    expect(() => initializeHarnessLiveTest({ ...f.options, env: { AIO_LIVETEST_FAKE_KEYS: 'anthropic' } })).toThrow(/explicit profile/);
    expect(liveTestFakeKeys()).toEqual(NONE);
  });
});

describe('live-test Claude sign-ins of this computer (dev-app.js start --claude-sign-in)', () => {
  /** A development copy on a Mac, beside two sign-in folders of the Harness installed there. */
  function signInFixture() {
    const f = fixture();
    writeFileSync(f.ownerFile, JSON.stringify({ ...f.owner, mode: 'dev' }), { mode: 0o600 });
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: f.data }), { mode: 0o600 });
    const profiles = join(f.root, 'normal', 'harness', 'claude-cli-profiles');
    for (const name of ['work-1a2b', 'home-3c4d']) mkdirSync(join(profiles, name), { recursive: true });
    const options = { ...f.options, isPackaged: false, platform: 'darwin' as const };
    const given = (value: string) => ({ ...options, env: { ...options.env, AIO_LIVETEST_CLAUDE_SIGN_INS: value } });
    return { ...f, profiles, options, given };
  }

  it('are the named folders under this computer\'s own Harness, and none in every other app', () => {
    const f = signInFixture();
    expect(liveTestSharedSignIns()).toEqual([]);
    initializeHarnessLiveTest(f.given('work-1a2b,home-3c4d'));
    expect(liveTestSharedSignIns()).toEqual([
      { folder: 'work-1a2b', home: join(f.profiles, 'work-1a2b') },
      { folder: 'home-3c4d', home: join(f.profiles, 'home-3c4d') },
    ]);
    initializeHarnessLiveTest(f.options);
    expect(liveTestSharedSignIns()).toEqual([]);
  });

  it('are refused in a packaged copy and on any computer but a Mac', () => {
    const f = signInFixture();
    for (const platform of ['win32', 'linux'] as const) {
      expect(() => initializeHarnessLiveTest({ ...f.given('work-1a2b'), platform }), platform).toThrow(/development live-test copies on a Mac only/);
      expect(isHarnessLiveTest()).toBe(false);
    }
    const packaged = fixture();
    const env = { ...packaged.options.env, AIO_LIVETEST_CLAUDE_SIGN_INS: 'work-1a2b' };
    expect(() => initializeHarnessLiveTest({ ...packaged.options, env, platform: 'darwin' })).toThrow(/development live-test copies on a Mac only/);
    expect(liveTestSharedSignIns()).toEqual([]);
  });

  it('takes one or two different folder names, never a path', () => {
    const f = signInFixture();
    mkdirSync(join(f.profiles, 'third-5e6f'));
    for (const value of [
      '', 'work-1a2b,', 'work-1a2b,work-1a2b', 'work-1a2b,home-3c4d,third-5e6f', '../work-1a2b', '..', join(f.profiles, 'work-1a2b'),
      'Work-1a2b', 'me@example.test',
    ]) {
      initializeHarnessLiveTest(f.given('work-1a2b'));
      expect(() => initializeHarnessLiveTest(f.given(value)), value).toThrow(/takes up to 2 different sign-in folder names/);
      expect(liveTestSharedSignIns()).toEqual([]);
    }
  });

  // The launcher turns a wrong name away before it stops anything; a folder gone during the build must not leave the
  // replaced copy stopped and this one unopened, so the copy opens and each use refuses the folder.
  it('opens with a missing folder, a link or a file, which every use refuses, and makes none of them', () => {
    const f = signInFixture();
    symlinkSync(join(f.profiles, 'work-1a2b'), join(f.profiles, 'linked-0000'));
    writeFileSync(join(f.profiles, 'file-0000'), '');
    for (const name of ['gone-0000', 'linked-0000', 'file-0000']) {
      initializeHarnessLiveTest(f.given(`work-1a2b,${name}`));
      expect(isHarnessLiveTest(), name).toBe(true);
      const [work, other] = liveTestSharedSignIns();
      expect(other, name).toEqual({ folder: name, home: join(f.profiles, name) });
      expect(isLiveTestSharedSignInFolder(other!.home), name).toBe(false);
      expect(isLiveTestSharedSignInFolder(work!.home), name).toBe(true);
    }
    expect(existsSync(join(f.profiles, 'gone-0000'))).toBe(false);
  });

  it("accept a folder only while it is this user's own folder, reached through no link, at launch and at every use", () => {
    const f = signInFixture();
    const work = join(f.profiles, 'work-1a2b');
    expect(isLiveTestSharedSignInFolder(work)).toBe(true);
    // Another user's folder. The copy's own ownership checks ask for the user too, so this is checked here, not by a launch.
    vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1);
    try {
      expect(isLiveTestSharedSignInFolder(work)).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
    symlinkSync(work, join(f.profiles, 'linked-0000'));
    writeFileSync(join(f.profiles, 'file-0000'), '');
    for (const name of ['linked-0000', 'file-0000', 'gone-0000', join('file-0000', 'below')]) {
      expect(isLiveTestSharedSignInFolder(join(f.profiles, name)), name).toBe(false);
    }
    // Reached through a link: the path given is not where the folder really is.
    symlinkSync(f.profiles, join(f.root, 'profiles-link'));
    expect(isLiveTestSharedSignInFolder(join(f.root, 'profiles-link', 'work-1a2b'))).toBe(false);
  });

  it.each(['harness', join('harness', 'claude-cli-profiles')])('never uses a folder reached because %s is a link to somewhere else', (linked) => {
    const f = signInFixture();
    const inProfiles = join(f.root, 'normal', linked);
    renameSync(inProfiles, join(f.root, 'elsewhere'));
    symlinkSync(join(f.root, 'elsewhere'), inProfiles);
    initializeHarnessLiveTest(f.given('work-1a2b'));
    // The path stays the one Harness would use; it is not followed to where the link leads.
    expect(liveTestSharedSignIns()).toEqual([{ folder: 'work-1a2b', home: join(f.profiles, 'work-1a2b') }]);
    expect(isLiveTestSharedSignInFolder(join(f.profiles, 'work-1a2b'))).toBe(false);
  });

  it('never make an ordinary launch a live test on their own', () => {
    const f = signInFixture();
    expect(() => initializeHarnessLiveTest({ ...f.options, env: { AIO_LIVETEST_CLAUDE_SIGN_INS: 'work-1a2b' } })).toThrow(/explicit profile/);
    expect(liveTestSharedSignIns()).toEqual([]);
  });
});

describe('live-test Claude stand-in', () => {
  function install(f: ReturnType<typeof fixture>, mode = 0o700) {
    const dir = join(f.data, LIVE_TEST_OVERRIDES_DIR);
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const file = join(dir, 'claude');
    writeFileSync(file, '#!/bin/sh\n', { mode });
    chmodSync(file, mode);
    return { dir, file };
  }

  it('is ignored outside a live test, even when a file sits where it would be', () => {
    const f = fixture();
    install(f);
    expect(isHarnessLiveTest()).toBe(false);
    expect(resolveLiveTestClaudeStandIn()).toBeNull();
  });

  it('returns nothing in a live test that has no stand-in', () => {
    initializeHarnessLiveTest(fixture().options);
    expect(resolveLiveTestClaudeStandIn()).toBeNull();
  });

  it('returns the real path of an owned, private, executable stand-in', () => {
    const f = fixture();
    const { file } = install(f);
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestClaudeStandIn()).toBe(file);
  });

  it('is gone once the profile files are removed, and refuses a stale or replaced profile', () => {
    const f = fixture();
    const { dir } = install(f);
    initializeHarnessLiveTest(f.options);
    rmSync(dir, { recursive: true });
    expect(resolveLiveTestClaudeStandIn()).toBeNull();
    install(f);
    rmSync(join(f.data, '.aio-livetest-profile.json'));
    expect(() => resolveLiveTestClaudeStandIn()).toThrow();
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: f.data }));
    expect(() => resolveLiveTestClaudeStandIn()).toThrow(/no longer matches/);
  });

  it.each([
    ['not executable', 0o600],
    ['writable by others', 0o777],
    ['writable by its group', 0o770],
  ])('refuses a stand-in that is %s', (_name, mode) => {
    const f = fixture();
    install(f, mode);
    initializeHarnessLiveTest(f.options);
    expect(() => resolveLiveTestClaudeStandIn()).toThrow();
  });

  it('refuses a link, even to a file inside the profile, and a link in place of the folder', () => {
    const f = fixture();
    const { dir, file } = install(f);
    initializeHarnessLiveTest(f.options);
    const target = join(f.data, 'elsewhere');
    writeFileSync(target, '#!/bin/sh\n', { mode: 0o700 });
    rmSync(file);
    symlinkSync(target, file);
    expect(() => resolveLiveTestClaudeStandIn()).toThrow(/plain file/);
    rmSync(dir, { recursive: true });
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'claude'), '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(outside, dir);
    expect(() => resolveLiveTestClaudeStandIn()).toThrow(/inside its profile/);
    // A link to a sibling folder in the same profile is also refused: the file must sit in the overrides folder itself.
    rmSync(dir);
    const sibling = join(f.data, 'different-folder');
    mkdirSync(sibling);
    writeFileSync(join(sibling, 'claude'), '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(sibling, dir);
    expect(() => resolveLiveTestClaudeStandIn()).toThrow(/inside its profile/);
  });
});

describe('live-test Bitwarden stand-in', () => {
  function install(f: ReturnType<typeof fixture>, mode = 0o700) {
    const dir = join(f.data, LIVE_TEST_OVERRIDES_DIR);
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const file = join(dir, 'bw');
    writeFileSync(file, '#!/bin/sh\n', { mode });
    chmodSync(file, mode);
    return { dir, file };
  }

  it('is ignored outside a live test, even when a file sits where it would be, so the real bw is used', () => {
    const f = fixture();
    install(f);
    expect(isHarnessLiveTest()).toBe(false);
    expect(resolveLiveTestBwStandIn()).toBeNull();
  });

  it('returns nothing in a live test that has none, and the real path of an owned, private, executable one', () => {
    const f = fixture();
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestBwStandIn()).toBeNull();
    const { file } = install(f);
    expect(resolveLiveTestBwStandIn()).toBe(file);
  });

  it('is not the Claude stand-in: each is found only under its own name', () => {
    const f = fixture();
    install(f);
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestClaudeStandIn()).toBeNull();
  });

  it('refuses one that is not executable or writable by others, a link, and a profile whose marker changed', () => {
    const f = fixture();
    const { file } = install(f, 0o600);
    initializeHarnessLiveTest(f.options);
    expect(() => resolveLiveTestBwStandIn()).toThrow();
    chmodSync(file, 0o777);
    expect(() => resolveLiveTestBwStandIn()).toThrow(/Bitwarden stand-in must be a plain file/);
    rmSync(file);
    const target = join(f.data, 'elsewhere');
    writeFileSync(target, '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(target, file);
    expect(() => resolveLiveTestBwStandIn()).toThrow(/plain file/);
    rmSync(file);
    install(f);
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: '/tmp/aio-lt-elsewhere' }));
    expect(() => resolveLiveTestBwStandIn()).toThrow(/no longer matches.*Bitwarden/);
  });
});

describe('live-test Antigravity stand-in', () => {
  function install(f: ReturnType<typeof fixture>, mode = 0o700) {
    const dir = join(f.data, LIVE_TEST_OVERRIDES_DIR);
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const file = join(dir, 'agy');
    writeFileSync(file, '#!/bin/sh\n', { mode });
    chmodSync(file, mode);
    return { dir, file };
  }

  it('is ignored outside a live test, even when a file sits where it would be, so the real agy is used', () => {
    const f = fixture();
    install(f);
    expect(isHarnessLiveTest()).toBe(false);
    expect(resolveLiveTestAntigravityStandIn()).toBeNull();
  });

  it('returns nothing in a live test that has none, and the real path of an owned, private, executable one', () => {
    const f = fixture();
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestAntigravityStandIn()).toBeNull();
    const { file } = install(f);
    expect(resolveLiveTestAntigravityStandIn()).toBe(file);
  });

  it('is found only under its own name: the Claude and Bitwarden stand-ins do not see it', () => {
    const f = fixture();
    install(f);
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestClaudeStandIn()).toBeNull();
    expect(resolveLiveTestBwStandIn()).toBeNull();
  });

  it('refuses one that is not executable or writable by others, a link, a folder link, and a profile whose marker changed', () => {
    const f = fixture();
    const { dir, file } = install(f, 0o600);
    initializeHarnessLiveTest(f.options);
    expect(() => resolveLiveTestAntigravityStandIn()).toThrow();
    chmodSync(file, 0o777);
    expect(() => resolveLiveTestAntigravityStandIn()).toThrow(/Antigravity stand-in must be a plain file/);
    rmSync(file);
    const target = join(f.data, 'elsewhere');
    writeFileSync(target, '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(target, file);
    expect(() => resolveLiveTestAntigravityStandIn()).toThrow(/plain file/);
    rmSync(dir, { recursive: true });
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'agy'), '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(outside, dir);
    expect(() => resolveLiveTestAntigravityStandIn()).toThrow(/inside its profile/);
    rmSync(dir);
    install(f);
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: '/tmp/aio-lt-elsewhere' }));
    expect(() => resolveLiveTestAntigravityStandIn()).toThrow(/no longer matches.*Antigravity/);
  });
});

describe('live-test Cursor stand-in', () => {
  function install(f: ReturnType<typeof fixture>, mode = 0o700) {
    const dir = join(f.data, LIVE_TEST_OVERRIDES_DIR);
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const file = join(dir, 'cursor-agent');
    writeFileSync(file, '#!/bin/sh\n', { mode });
    chmodSync(file, mode);
    return { dir, file };
  }

  it('is ignored outside a live test, even when a file sits where it would be, so the real cursor-agent is used', () => {
    const f = fixture();
    install(f);
    expect(isHarnessLiveTest()).toBe(false);
    expect(resolveLiveTestCursorStandIn()).toBeNull();
  });

  it('returns nothing in a live test that has none, and the real path of an owned, private, executable one', () => {
    const f = fixture();
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestCursorStandIn()).toBeNull();
    const { file } = install(f);
    expect(resolveLiveTestCursorStandIn()).toBe(file);
  });

  it('is found only under its own name: the other stand-ins do not see it, and it does not see theirs', () => {
    const f = fixture();
    install(f);
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestClaudeStandIn()).toBeNull();
    expect(resolveLiveTestBwStandIn()).toBeNull();
    expect(resolveLiveTestAntigravityStandIn()).toBeNull();
    const other = fixture();
    mkdirSync(join(other.data, LIVE_TEST_OVERRIDES_DIR), { mode: 0o700, recursive: true });
    writeFileSync(join(other.data, LIVE_TEST_OVERRIDES_DIR, 'agy'), '#!/bin/sh\n', { mode: 0o700 });
    initializeHarnessLiveTest(other.options);
    expect(resolveLiveTestCursorStandIn()).toBeNull();
  });

  it('refuses one that is not executable or writable by others, a link, a folder link, and a profile whose marker changed', () => {
    const f = fixture();
    const { dir, file } = install(f, 0o600);
    initializeHarnessLiveTest(f.options);
    expect(() => resolveLiveTestCursorStandIn()).toThrow();
    chmodSync(file, 0o777);
    expect(() => resolveLiveTestCursorStandIn()).toThrow(/Cursor stand-in must be a plain file/);
    rmSync(file);
    const target = join(f.data, 'elsewhere');
    writeFileSync(target, '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(target, file);
    expect(() => resolveLiveTestCursorStandIn()).toThrow(/plain file/);
    rmSync(dir, { recursive: true });
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'cursor-agent'), '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(outside, dir);
    expect(() => resolveLiveTestCursorStandIn()).toThrow(/inside its profile/);
    rmSync(dir);
    install(f);
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: '/tmp/aio-lt-elsewhere' }));
    expect(() => resolveLiveTestCursorStandIn()).toThrow(/no longer matches.*Cursor/);
  });

  it('refuses a second name (hard link) for an executable outside the profile, which no path check can see', () => {
    const f = fixture();
    const dir = join(f.data, LIVE_TEST_OVERRIDES_DIR);
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const outside = join(f.root, 'outside-cursor-agent');
    writeFileSync(outside, '#!/bin/sh\n', { mode: 0o700 });
    linkSync(outside, join(dir, 'cursor-agent'));
    initializeHarnessLiveTest(f.options);
    expect(() => resolveLiveTestCursorStandIn()).toThrow(/Cursor stand-in must be a plain file with no other name/);
    // The same file with its outside name gone is an ordinary one-name stand-in again.
    rmSync(outside);
    expect(resolveLiveTestCursorStandIn()).toBe(join(dir, 'cursor-agent'));
  });
});

describe('live-test OpenCode fixture', () => {
  function install(f: ReturnType<typeof fixture>, mode = 0o700) {
    const dir = join(f.data, LIVE_TEST_OVERRIDES_DIR, 'opencode-fixture');
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const file = join(dir, 'opencode');
    writeFileSync(file, '#!/bin/sh\n', { mode });
    chmodSync(file, mode);
    return { dir, file };
  }

  it('is ignored outside a live test, even when a file sits where it would be', () => {
    const f = fixture();
    install(f);
    expect(isHarnessLiveTest()).toBe(false);
    expect(resolveLiveTestOpenCodeFixture()).toBeNull();
  });

  it('returns nothing in a live test that has none, and the real path of an owned, private, executable launcher', () => {
    const f = fixture();
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestOpenCodeFixture()).toBeNull();
    const { file } = install(f);
    expect(resolveLiveTestOpenCodeFixture()).toBe(file);
  });

  it('is not another stand-in: each is found only under its own name', () => {
    const f = fixture();
    install(f);
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestClaudeStandIn()).toBeNull();
    expect(resolveLiveTestBwStandIn()).toBeNull();
  });

  it.each([
    ['not executable', 0o600],
    ['writable by others', 0o777],
    ['writable by its group', 0o770],
  ])('refuses a launcher that is %s', (_name, mode) => {
    const f = fixture();
    install(f, mode);
    initializeHarnessLiveTest(f.options);
    expect(() => resolveLiveTestOpenCodeFixture()).toThrow();
  });

  it('refuses a link, a link in place of the folder, and a profile whose marker changed', () => {
    const f = fixture();
    const { dir, file } = install(f);
    initializeHarnessLiveTest(f.options);
    const target = join(f.data, 'elsewhere');
    writeFileSync(target, '#!/bin/sh\n', { mode: 0o700 });
    rmSync(file);
    symlinkSync(target, file);
    expect(() => resolveLiveTestOpenCodeFixture()).toThrow(/plain file/);
    rmSync(dir, { recursive: true });
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'opencode'), '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(outside, dir);
    expect(() => resolveLiveTestOpenCodeFixture()).toThrow(/inside its profile/);
    rmSync(dir);
    install(f);
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: '/tmp/aio-lt-elsewhere' }));
    expect(() => resolveLiveTestOpenCodeFixture()).toThrow(/no longer matches.*OpenCode/);
  });
});

describe('live-test Codex pin', () => {
  const issued = '#!/bin/sh\necho "codex-cli 0.177.4"\n';
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');

  /** A development copy whose ownership record names a pin, as dev-app.js `start --codex-pin` prepares it. */
  function pinnedFixture(record: Record<string, unknown> = {}, launcher = issued) {
    const f = fixture();
    writeFileSync(f.ownerFile, JSON.stringify({ ...f.owner, mode: 'dev', codexPin: '0.177.4', codexPinLauncher: digest(launcher), ...record }));
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: f.data }));
    return { ...f, options: { ...f.options, isPackaged: false } };
  }

  function place(f: ReturnType<typeof fixture>, mode = 0o700, launcher = issued) {
    const dir = join(f.data, LIVE_TEST_OVERRIDES_DIR, 'codex-pin');
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const file = join(dir, 'codex');
    writeFileSync(file, launcher, { mode });
    chmodSync(file, mode);
    return { dir, file };
  }

  it('is ignored outside a live test, even when a launcher sits where it would be', () => {
    const f = fixture();
    place(f);
    expect(isHarnessLiveTest()).toBe(false);
    expect(resolveLiveTestCodexPin()).toBeNull();
    expect(codexCommand()).toBe('codex');
  });

  it('returns the real path of an owned, private launcher, and records the pin in the runtime receipt', () => {
    const f = pinnedFixture();
    const { file } = place(f);
    expect(initializeHarnessLiveTest(f.options)?.codexPin).toBe('0.177.4');
    expect(resolveLiveTestCodexPin()).toBe(file);
    expect(codexCommand()).toBe(file);
    writeHarnessLiveTestReceipt({ pid: process.pid, isPackaged: false, version: 'test', ready: true });
    expect(JSON.parse(readFileSync(join(f.root, 'runtime.json'), 'utf8'))).toMatchObject({ codexPin: '0.177.4' });
  });

  it('ignores a launcher in a copy whose ownership record names no pin', () => {
    const f = fixture();
    place(f);
    expect(initializeHarnessLiveTest(f.options)).not.toHaveProperty('codexPin');
    expect(resolveLiveTestCodexPin()).toBeNull();
  });

  it.each([
    ...['latest', '0.177', '', 5, null].map(codexPin => ({ codexPin })),
    ...['', 'abc', 'A'.repeat(64), 5, null].map(codexPinLauncher => ({ codexPinLauncher })),
    // one without the other
    { codexPin: undefined }, { codexPinLauncher: undefined },
  ])('refuses an ownership record whose pin is %j', (record) => {
    const f = pinnedFixture(record);
    expect(() => initializeHarnessLiveTest(f.options)).toThrow(/Codex pin/);
    expect(isHarnessLiveTest()).toBe(false);
  });

  it('refuses a pin on a packaged copy', () => {
    const f = fixture();
    writeFileSync(f.ownerFile, JSON.stringify({ ...f.owner, codexPin: '0.177.4', codexPinLauncher: digest(issued) }));
    expect(() => initializeHarnessLiveTest(f.options)).toThrow(/Codex pin/);
  });

  it.each(['the launcher', 'its folder', 'the whole overrides folder'])('fails closed, never falling back, once %s is gone', (lost) => {
    const f = pinnedFixture();
    const { dir, file } = place(f);
    initializeHarnessLiveTest(f.options);
    expect(codexCommand()).toBe(file);
    rmSync({ 'the launcher': file, 'its folder': dir, 'the whole overrides folder': join(f.data, LIVE_TEST_OVERRIDES_DIR) }[lost]!, { recursive: true });
    expect(() => resolveLiveTestCodexPin()).toThrow(/pinned to .*0\.177\.4, but its pinned launcher is gone/);
    expect(() => codexCommand()).toThrow(/pinned launcher is gone/);
  });

  it('refuses a running copy\'s launcher once it is replaced', () => {
    const f = pinnedFixture();
    const { file } = place(f);
    initializeHarnessLiveTest(f.options);
    writeFileSync(file, '#!/bin/sh\necho "codex-cli 0.178.0"\n');
    expect(() => codexCommand()).toThrow(/pinned to .*0\.177\.4, but its launcher is not the one issued to it/);
  });

  it('is not another stand-in: each is found only under its own name', () => {
    const f = pinnedFixture();
    place(f);
    initializeHarnessLiveTest(f.options);
    expect(resolveLiveTestClaudeStandIn()).toBeNull();
    expect(resolveLiveTestOpenCodeFixture()).toBeNull();
  });

  it.each([
    ['not executable', 0o600],
    ['writable by others', 0o777],
    ['writable by its group', 0o770],
  ])('refuses a launcher that is %s', (_name, mode) => {
    const f = pinnedFixture();
    place(f, mode);
    initializeHarnessLiveTest(f.options);
    expect(() => resolveLiveTestCodexPin()).toThrow();
  });

  it('refuses a link, a hard link, a link in place of the folder, and a profile whose marker changed', () => {
    const f = pinnedFixture();
    const { dir, file } = place(f);
    initializeHarnessLiveTest(f.options);
    const target = join(f.data, 'elsewhere');
    writeFileSync(target, '#!/bin/sh\n', { mode: 0o700 });
    rmSync(file);
    symlinkSync(target, file);
    expect(() => resolveLiveTestCodexPin()).toThrow(/plain file/);
    rmSync(file);
    linkSync(target, file);
    expect(() => resolveLiveTestCodexPin()).toThrow(/plain file with no other name/);
    rmSync(dir, { recursive: true });
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'codex'), '#!/bin/sh\n', { mode: 0o700 });
    symlinkSync(outside, dir);
    expect(() => resolveLiveTestCodexPin()).toThrow(/inside its profile/);
    // A folder link that stays inside the overrides folder is refused too, as codex-pin.js refuses it when placing.
    rmSync(dir);
    const sibling = join(f.data, LIVE_TEST_OVERRIDES_DIR, 'other-folder');
    mkdirSync(sibling);
    writeFileSync(join(sibling, 'codex'), issued, { mode: 0o700 });
    symlinkSync(sibling, dir);
    expect(() => resolveLiveTestCodexPin()).toThrow(/no linked folder on the way/);
    rmSync(dir);
    rmSync(sibling, { recursive: true });
    // And so is a linked overrides folder, wherever it points.
    const overrides = join(f.data, LIVE_TEST_OVERRIDES_DIR);
    const moved = join(f.data, 'moved-overrides');
    place(f);
    renameSync(overrides, moved);
    symlinkSync(moved, overrides);
    expect(() => resolveLiveTestCodexPin()).toThrow(/no linked folder on the way/);
    rmSync(overrides);
    rmSync(moved, { recursive: true });
    place(f);
    writeFileSync(join(f.data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: '/tmp/aio-lt-elsewhere' }));
    expect(() => resolveLiveTestCodexPin()).toThrow(/no longer matches.*Codex/);
  });
});
