import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initializeHarnessLiveTest, isHarnessLiveTest } from './live-test-context';
import { initializeHarnessUserDataPath, isIsolatedHarnessProfile, resolveHarnessUserDataPath } from './user-data-path';

describe('resolveHarnessUserDataPath', () => {
  it('keeps packaged and development state separate by default', () => {
    expect(resolveHarnessUserDataPath({
      appDataPath: '/home/james/app-data',
      isPackaged: true,
      env: {},
    })).toBe('/home/james/app-data/harness');
    expect(resolveHarnessUserDataPath({
      appDataPath: '/home/james/app-data',
      isPackaged: false,
      env: {},
    })).toBe('/home/james/app-data/harness-dev');
  });

  it('uses an absolute isolated directory for packaged startup smoke tests', () => {
    expect(resolveHarnessUserDataPath({
      appDataPath: '/home/james/app-data',
      isPackaged: true,
      env: {
        AIO_STARTUP_SMOKE: '1',
        AIO_STARTUP_SMOKE_USER_DATA_PATH: '/tmp/harness-smoke',
      },
    })).toBe('/tmp/harness-smoke');
  });

  it('ignores the override unless packaged startup smoke is explicitly enabled', () => {
    expect(resolveHarnessUserDataPath({
      appDataPath: '/home/james/app-data',
      isPackaged: true,
      env: { AIO_STARTUP_SMOKE_USER_DATA_PATH: '/tmp/harness-smoke' },
    })).toBe('/home/james/app-data/harness');
  });

  it('rejects a relative startup-smoke directory', () => {
    expect(() => resolveHarnessUserDataPath({
      appDataPath: '/home/james/app-data',
      isPackaged: true,
      env: {
        AIO_STARTUP_SMOKE: '1',
        AIO_STARTUP_SMOKE_USER_DATA_PATH: '../shared-state',
      },
    })).toThrow('AIO_STARTUP_SMOKE_USER_DATA_PATH must be absolute');
  });

  it('honors an explicit dev user-data override for unpackaged launches', () => {
    expect(resolveHarnessUserDataPath({
      appDataPath: '/home/james/app-data',
      isPackaged: false,
      env: { AIO_DEV_USER_DATA_PATH: '/tmp/aio-lt-batchE' },
    })).toBe('/tmp/aio-lt-batchE');
  });

  it('ignores the dev override when packaged', () => {
    expect(resolveHarnessUserDataPath({
      appDataPath: '/home/james/app-data',
      isPackaged: true,
      env: { AIO_DEV_USER_DATA_PATH: '/tmp/aio-lt-batchE' },
    })).toBe('/home/james/app-data/harness');
  });

  it('rejects a relative dev user-data override', () => {
    expect(() => resolveHarnessUserDataPath({
      appDataPath: '/home/james/app-data',
      isPackaged: false,
      env: { AIO_DEV_USER_DATA_PATH: 'relative-dir' },
    })).toThrow('AIO_DEV_USER_DATA_PATH must be absolute');
  });
});

describe('owned live-test profile routing', () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    initializeHarnessLiveTest({ env: {}, appDataPath: '/unused', isPackaged: false, execPath: process.execPath });
    dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
  });

  /** An owned copy in the shape the runner prepares. Development mode, so this test's own Node binary can be its executable. */
  function ownedCopy() {
    const root = realpathSync(mkdtempSync('/tmp/aio-lt-route-'));
    dirs.push(root);
    const data = join(root, 'profile');
    mkdirSync(data, { mode: 0o700 });
    const ownerFile = join(root, 'livetest-owner.json');
    writeFileSync(ownerFile, JSON.stringify({
      schemaVersion: 1, mode: 'dev', tree: 'a'.repeat(40), dataPath: data, executablePath: realpathSync(process.execPath), port: 9877,
    }), { mode: 0o600 });
    writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: data }), { mode: 0o600 });
    const env = { AIO_LIVETEST: '1', AIO_LIVETEST_USER_DATA_PATH: data, AIO_LIVETEST_OWNER_FILE: ownerFile };
    return { root, data, ownerFile, env, appData: join(root, 'everyday-app-data') };
  }

  it('gives a validated copy its own profile, ignoring the shared development override', () => {
    const copy = ownedCopy();
    expect(resolveHarnessUserDataPath({
      appDataPath: copy.appData, isPackaged: false, env: { ...copy.env, AIO_DEV_USER_DATA_PATH: '/tmp/aio-lt-somewhere-else' },
    })).toBe(copy.data);
    expect(isHarnessLiveTest()).toBe(true);
  });

  it('never returns an everyday profile for a copy that fails validation: it stops the launch', () => {
    const copy = ownedCopy();
    expect(() => resolveHarnessUserDataPath({
      appDataPath: copy.appData, isPackaged: false, env: { ...copy.env, AIO_LIVETEST_USER_DATA_PATH: copy.appData },
    })).toThrow();
    expect(() => resolveHarnessUserDataPath({
      appDataPath: copy.appData, isPackaged: false, env: { AIO_LIVETEST: '1', AIO_DEV_USER_DATA_PATH: copy.data },
    })).toThrow(/explicit profile/);
    expect(isHarnessLiveTest()).toBe(false);
  });

  it('keeps two copies on different profiles, so each has its own single-instance lock', () => {
    const first = ownedCopy();
    const second = ownedCopy();
    const resolve = (copy: ReturnType<typeof ownedCopy>) => resolveHarnessUserDataPath({ appDataPath: copy.appData, isPackaged: false, env: copy.env });
    const paths = [resolve(first), resolve(second)];
    expect(paths[0]).not.toBe(paths[1]);
    for (const path of paths) {
      expect(path).not.toBe(join(first.appData, 'harness-dev'));
      expect(path).not.toBe(join(first.appData, 'harness'));
    }
  });

  it('sets the profile first, then publishes a not-ready runtime receipt for a copy only', () => {
    const copy = ownedCopy();
    const order: string[] = [];
    const app = {
      isPackaged: false,
      getPath: () => copy.appData,
      setPath: (_name: 'userData', value: string) => order.push(`userData:${value}`),
      getVersion: () => '9.9.9',
    };
    for (const [key, value] of Object.entries(copy.env)) vi.stubEnv(key, value);
    initializeHarnessUserDataPath(app);
    expect(order).toEqual([`userData:${copy.data}`]);
    expect(isIsolatedHarnessProfile()).toBe(true);
    const receipt = JSON.parse(readFileSync(join(copy.root, 'runtime.json'), 'utf8'));
    expect(receipt).toMatchObject({ pid: process.pid, ready: false, isPackaged: false, version: '9.9.9', dataPath: copy.data });
  });

  it('leaves the everyday profile in place and writes no receipt without the explicit copy settings', () => {
    const copy = ownedCopy();
    const setPath = vi.fn();
    vi.stubEnv('AIO_LIVETEST', '');
    vi.stubEnv('AIO_LIVETEST_USER_DATA_PATH', '');
    vi.stubEnv('AIO_LIVETEST_OWNER_FILE', '');
    initializeHarnessUserDataPath({ isPackaged: true, getPath: () => copy.appData, setPath, getVersion: () => '9.9.9' });
    expect(setPath).toHaveBeenCalledWith('userData', join(copy.appData, 'harness'));
    expect(isIsolatedHarnessProfile()).toBe(false);
    expect(existsSync(join(copy.root, 'runtime.json'))).toBe(false);
  });
});
