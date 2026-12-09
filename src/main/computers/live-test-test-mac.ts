/**
 * Live-test copies only: a test Mac of the copy's own, so a check can watch where a scheduled job made by the
 * Automations form goes. A copy otherwise reads its computer's real test machine file (`remoteChecksDir`), which on
 * the developer's Mac is the real one and on the test Mac is empty, so neither can stage "a test Mac is set up".
 *
 * Arming writes a one-machine file inside the copy's owned profile and points `remoteChecksDir` at it; from then on
 * the real file is neither read nor written by this app. The state is in memory, so quitting the copy disarms it, and
 * the folder is made afresh on every `set`.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harnessLiveTestDataPath } from '../app/live-test-context';

const FOLDER = 'live-test-remote-checks';
/** Never a real host, so nothing that reads this file can reach a computer by it. */
const STAND_IN_HOST = 'live-test-stand-in';

let armedDir: string | null = null;

/** The folder standing in for the real test machine file, or null when this app has none armed (always, outside a live-test copy). */
export function liveTestRemoteChecksDir(): string | null {
  return armedDir;
}

function ownedDir(): string {
  const dataPath = harnessLiveTestDataPath();
  if (!dataPath) throw new Error('The test Mac stand-in is only available in a live-test copy of Harness.');
  return join(dataPath, FOLDER);
}

/** Replaces any earlier stand-in with one test Mac whose worker is called `nodeName`, and returns its folder. */
export function armLiveTestTestMac(nodeName: string): string {
  const dir = ownedDir();
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { mode: 0o700 });
  const machine = { host: STAND_IN_HOST, label: 'the test Mac (live-test stand-in)', platform: 'darwin', nodeName, useThisMac: false };
  writeFileSync(join(dir, 'config.json'), `${JSON.stringify(machine, null, 2)}\n`, { mode: 0o600 });
  armedDir = dir;
  return dir;
}

/** Removes the stand-in and goes back to the real file. Safe when nothing is armed. */
export function disarmLiveTestTestMac(): void {
  armedDir = null;
  rmSync(ownedDir(), { recursive: true, force: true });
}

export function _resetLiveTestTestMacForTesting(): void {
  armedDir = null;
}
