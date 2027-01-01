import { isAbsolute, join } from 'node:path';
import { initializeHarnessLiveTest, writeHarnessLiveTestReceipt } from './live-test-context';

interface HarnessUserDataPathOptions {
  appDataPath: string;
  isPackaged: boolean;
  env: Record<string, string | undefined>;
}

let isolatedProfile = false;

function everydayUserDataPath(options: HarnessUserDataPathOptions): string {
  return join(options.appDataPath, options.isPackaged ? 'harness' : 'harness-dev');
}

export function resolveHarnessUserDataPath(options: HarnessUserDataPathOptions): string {
  const liveTest = initializeHarnessLiveTest({ ...options, execPath: process.execPath });
  if (liveTest) return liveTest.dataPath;
  const smokePath = options.env['AIO_STARTUP_SMOKE_USER_DATA_PATH'];
  if (options.isPackaged && options.env['AIO_STARTUP_SMOKE'] === '1' && smokePath) {
    if (!isAbsolute(smokePath)) {
      throw new Error('AIO_STARTUP_SMOKE_USER_DATA_PATH must be absolute');
    }
    return smokePath;
  }

  // Dev-only isolation escape hatch: without this, every unpackaged launch
  // collapses onto the same `<appData>/harness-dev` profile and fights over
  // the single-instance lock — passing Electron's own `--user-data-dir` CLI
  // switch does NOT help, because it is unconditionally overwritten below.
  // This lets concurrent dev-app instances (e.g. parallel livetest runners)
  // each get a real, isolated profile instead of silently colliding.
  const devOverride = options.env['AIO_DEV_USER_DATA_PATH'];
  if (!options.isPackaged && devOverride) {
    if (!isAbsolute(devOverride)) {
      throw new Error('AIO_DEV_USER_DATA_PATH must be absolute');
    }
    return devOverride;
  }

  return everydayUserDataPath(options);
}

/**
 * Whether this launch runs on a throwaway profile folder (a live-test copy, a startup smoke run or `AIO_DEV_USER_DATA_PATH`)
 * instead of the everyday one. Folders found through `HOME` still belong to the everyday app, so start-up housekeeping must
 * leave them alone. Main process only: false in worker threads and child processes, which never choose a profile.
 */
export function isIsolatedHarnessProfile(): boolean { return isolatedProfile; }

/** Set this before importing the app: imported services can create loggers immediately. */
export function initializeHarnessUserDataPath(app: {
  isPackaged: boolean;
  getPath(name: 'appData'): string;
  setPath(name: 'userData', value: string): void;
  getVersion(): string;
}): void {
  const options = { appDataPath: app.getPath('appData'), isPackaged: app.isPackaged, env: process.env };
  const userDataPath = resolveHarnessUserDataPath(options);
  isolatedProfile = userDataPath !== everydayUserDataPath(options);
  app.setPath('userData', userDataPath);
  writeHarnessLiveTestReceipt({ pid: process.pid, isPackaged: app.isPackaged, version: app.getVersion(), ready: false });
}
