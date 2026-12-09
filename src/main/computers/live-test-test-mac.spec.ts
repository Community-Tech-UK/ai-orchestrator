import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const liveTest = vi.hoisted(() => ({ dataPath: null as string | null }));
vi.mock('../app/live-test-context', () => ({
  harnessLiveTestDataPath: () => liveTest.dataPath,
  isHarnessLiveTest: () => liveTest.dataPath !== null,
}));

import { _resetLiveTestTestMacForTesting, armLiveTestTestMac, disarmLiveTestTestMac, liveTestRemoteChecksDir } from './live-test-test-mac';
import { readTestMachines, readUseThisMac, remoteChecksDir, setUseThisMac } from './test-machine-file';

describe('the live-test copy’s own test Mac', () => {
  let dataPath: string;
  let realFolder: string;
  const saved = process.env['AIO_REMOTE_CHECKS_DIR'];

  beforeEach(() => {
    _resetLiveTestTestMacForTesting();
    dataPath = realpathSync(mkdtempSync(join(tmpdir(), 'aio-lt-test-mac-spec-')));
    liveTest.dataPath = dataPath;
    // Stands for the computer's real file: it must never be read or changed while a stand-in is armed.
    realFolder = realpathSync(mkdtempSync(join(tmpdir(), 'aio-real-remote-checks-')));
    writeFileSync(join(realFolder, 'config.json'), JSON.stringify({ host: 'real-host', label: 'real', nodeName: 'real-node', useThisMac: true }));
    process.env['AIO_REMOTE_CHECKS_DIR'] = realFolder;
  });
  afterEach(() => {
    liveTest.dataPath = null;
    if (saved === undefined) delete process.env['AIO_REMOTE_CHECKS_DIR'];
    else process.env['AIO_REMOTE_CHECKS_DIR'] = saved;
    rmSync(dataPath, { recursive: true, force: true });
    rmSync(realFolder, { recursive: true, force: true });
  });

  it('reads the real file until a stand-in is armed', () => {
    expect(liveTestRemoteChecksDir()).toBeNull();
    expect(remoteChecksDir()).toBe(realFolder);
    expect(readTestMachines().map(machine => machine.host)).toEqual(['real-host']);
  });

  it('arms one macOS test machine that names the worker, switched off as a backup, inside the owned profile', () => {
    const dir = armLiveTestTestMac('ct-test-mac');

    expect(dir).toBe(join(dataPath, 'live-test-remote-checks'));
    expect(remoteChecksDir()).toBe(dir);
    expect(readTestMachines()).toEqual([{
      host: 'live-test-stand-in', platform: 'darwin', label: 'the test Mac (live-test stand-in)', nodeName: 'ct-test-mac',
      paused: false, testRuns: true, checks: true, slots: 3,
    }]);
    expect(readUseThisMac()).toBe(false);
  });

  it('keeps writes away from the real file', () => {
    armLiveTestTestMac('ct-test-mac');
    setUseThisMac(true);

    expect(readUseThisMac()).toBe(true);
    const real = JSON.parse(readFileSync(join(realFolder, 'config.json'), 'utf8'));
    expect(real).toMatchObject({ host: 'real-host', useThisMac: true });
    expect(Object.keys(real).sort()).toEqual(['host', 'label', 'nodeName', 'useThisMac']);
  });

  it('starts from a fresh folder on every set, so an earlier run’s choices are gone', () => {
    const dir = armLiveTestTestMac('first-worker');
    setUseThisMac(true);
    writeFileSync(join(dir, 'leftover.txt'), 'x');

    armLiveTestTestMac('second-worker');

    expect(existsSync(join(dir, 'leftover.txt'))).toBe(false);
    expect(readUseThisMac()).toBe(false);
    expect(readTestMachines().map(machine => machine.nodeName)).toEqual(['second-worker']);
  });

  it('disarms: back to the real file, stand-in folder removed, and safe to repeat', () => {
    const dir = armLiveTestTestMac('ct-test-mac');
    disarmLiveTestTestMac();

    expect(existsSync(dir)).toBe(false);
    expect(liveTestRemoteChecksDir()).toBeNull();
    expect(remoteChecksDir()).toBe(realFolder);
    expect(() => disarmLiveTestTestMac()).not.toThrow();
  });

  it('refuses outside a live-test copy and leaves the real file in use', () => {
    liveTest.dataPath = null;
    expect(() => armLiveTestTestMac('ct-test-mac')).toThrow(/only available in a live-test copy/);
    expect(() => disarmLiveTestTestMac()).toThrow(/only available in a live-test copy/);
    expect(remoteChecksDir()).toBe(realFolder);
  });
});
