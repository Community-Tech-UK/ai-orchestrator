/**
 * The test machines' choices, in `~/.ai-orchestrator/remote-checks/config.json`. Test runs, checks and pushes read it
 * through `scripts/remote-checks/route.js` with Harness closed, so it is the one record. This reads it for Harness,
 * and changes only the fields the Computers page owns, keeping everything else in the file as it was. The first machine
 * is the file's top level, where copies of the scripts and of Harness from before there were several still read it; the
 * rest follow in `moreMachines`, in the order to try them.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TestMachineView, WorkToday } from '../../shared/types/computers.types';
import { harnessLiveTestDataPath } from '../app/live-test-context';
import { ComputersTestMachineChangeSchema, type ValidatedTestMachineChange } from '@contracts/schemas/remote-node';
import { liveTestRemoteChecksDir } from './live-test-test-mac';

export const DEFAULT_SLOTS = 3;
export const MAX_SLOTS = 8;
const DEFAULT_LABEL = 'the test machine';
const MAX_LABEL_CHARS = 100;

export type TestMachine = TestMachineView;

export type TestMachineChange = ValidatedTestMachineChange;

/**
 * Where the file is: `AIO_REMOTE_CHECKS_DIR` when set, else the computer's own folder under the home. A live-test copy
 * keeps its own folder in its own profile, so its Computers page and a test that names a stand-in worker as the test
 * machine can never read or change the real file on the computer the copy runs on.
 */
export function remoteChecksDir(): string {
  // A live-test copy that armed its own test Mac reads and writes that, never the real file.
  const armed = liveTestRemoteChecksDir();
  if (armed) return armed;
  const ownProfile = harnessLiveTestDataPath();
  return process.env['AIO_REMOTE_CHECKS_DIR']
    || (ownProfile ? join(ownProfile, 'remote-checks') : join(homedir(), '.ai-orchestrator', 'remote-checks'));
}

function configPath(dir: string): string {
  return join(dir, 'config.json');
}

/**
 * Names the file to fix and never repeats what is in it: the parser's own message quotes the text it choked on, and
 * the reason reaches the Computers page and the `list_remote_nodes` tool.
 */
function unreadable(dir: string, reason: string): Error {
  return new Error(`The test machine settings file ${configPath(dir)} can't be read: ${reason}.`);
}

/** The file as written, or null when there is none. Throws when it can't be read as a config. */
function readRaw(dir: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = readFileSync(configPath(dir), 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    // Node's own message for some of these, such as EISDIR, leaves out the path.
    throw unreadable(dir, code ? `it could not be opened (${code})` : String(error));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw unreadable(dir, 'it is not valid JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw unreadable(dir, 'it is not a JSON object');
  return raw as Record<string, unknown>;
}

/** The machine entries as written: the file's top level, then each of `moreMachines`. */
function entries(raw: Record<string, unknown>, dir: string): Record<string, unknown>[] {
  const more = Array.isArray(raw['moreMachines']) ? raw['moreMachines'] as unknown[] : [];
  return [raw, ...more.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw unreadable(dir, 'it has a machine that is not a JSON object');
    return entry as Record<string, unknown>;
  })];
}

/** The same reading `route.js` makes, so Harness shows what the scripts will do. */
function describe(raw: Record<string, unknown>, dir: string): TestMachine {
  if (typeof raw['host'] !== 'string' || !raw['host']) throw unreadable(dir, 'it has a machine with no host');
  const label = typeof raw['label'] === 'string' && raw['label'] ? raw['label'].slice(0, MAX_LABEL_CHARS) : DEFAULT_LABEL;
  const slots = raw['slots'];
  return {
    host: raw['host'],
    platform: raw['platform'] === 'darwin' ? 'darwin' : 'linux',
    label,
    nodeName: typeof raw['nodeName'] === 'string' && raw['nodeName'] ? raw['nodeName'] : null,
    paused: raw['paused'] === true,
    testRuns: raw['testRuns'] !== false,
    checks: raw['checks'] !== false,
    slots: typeof slots === 'number' && Number.isInteger(slots) && slots >= 1 && slots <= MAX_SLOTS ? slots : DEFAULT_SLOTS,
  };
}

/** The test machines in the order the scripts try them; none when none is set up. Throws when the file is broken. */
export function readTestMachines(dir = remoteChecksDir()): TestMachine[] {
  const raw = readRaw(dir);
  return raw ? entries(raw, dir).map(entry => describe(entry, dir)) : [];
}

/**
 * Applies `change` to the machine called `host` and returns it as it now is, leaving each machine where it was in the
 * file. The new file replaces the old in one step, so a test run starting at the same moment reads one or the other,
 * never half of each. Throws when there is no such machine.
 */
export function changeTestMachine(host: string, change: TestMachineChange, dir = remoteChecksDir()): TestMachine {
  const valid = ComputersTestMachineChangeSchema.parse(change);
  const raw = readRaw(dir);
  if (!raw) throw new Error('No test machine is set up on this Mac.');
  const machines = entries(raw, dir);
  const at = machines.findIndex(entry => entry['host'] === host);
  if (at < 0) throw new Error(`No test machine called ${host} is set up.`);
  const changed = { ...machines[at], ...valid };
  const next = at === 0
    ? changed
    : { ...raw, moreMachines: machines.slice(1).map((entry, index) => (index === at - 1 ? changed : entry)) };
  const result = describe(changed, dir);
  writeAtomically(next, dir);
  return result;
}

/**
 * Whether this Mac takes work when the test machines are busy or away. A file without the field means yes, as it did
 * before there was a switch. `route.js` reads the same top-level field.
 */
export function readUseThisMac(dir = remoteChecksDir()): boolean {
  const value = readRaw(dir)?.['useThisMac'];
  if (value === undefined) return true;
  if (typeof value !== 'boolean') throw new Error('Check the backup switch in Settings, Computers.');
  return value;
}

/** Whether the test machines take the Plan Queue's own checks, as `queueCheckRoute` in `route.js` decides it. */
export function readQueueChecksElsewhere(dir = remoteChecksDir()): boolean {
  const raw = readRaw(dir);
  return raw !== null && (raw['queueChecks'] === true || !readUseThisMac(dir));
}

/** Turns this Mac's backup role on or off, keeping everything else in the file. Throws when no test machine is set up. */
export function setUseThisMac(useThisMac: boolean, dir = remoteChecksDir()): boolean {
  const raw = readRaw(dir);
  if (!raw) throw new Error('No test machine is set up on this Mac.');
  entries(raw, dir).forEach(entry => describe(entry, dir));
  writeAtomically({ ...raw, useThisMac }, dir);
  return useThisMac;
}

/**
 * What ssh needs in front of a command to reach the test machine paired as `nodeName` (or, for a machine with no
 * paired name, called `nodeName` in the file): `-F <file>` when the machine has its own ssh settings, then its host.
 * Null when no such machine is set up.
 */
export function findTestMachineSshTarget(nodeName: string, dir = remoteChecksDir()): string[] | null {
  const raw = readRaw(dir);
  const entry = raw && entries(raw, dir).find(candidate => candidate['nodeName'] === nodeName || candidate['host'] === nodeName);
  if (!entry || typeof entry['host'] !== 'string' || !entry['host']) return null;
  return [...(typeof entry['sshConfig'] === 'string' && entry['sshConfig'] ? ['-F', entry['sshConfig']] : []), entry['host']];
}

function writeAtomically(next: Record<string, unknown>, dir: string): void {
  const temporary = `${configPath(dir)}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, configPath(dir));
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** One line of the run log, as `scripts/remote-checks/` writes it. */
export interface RunLine {
  at: string;
  kind?: string;
  ranOn: string;
  fellBackBecause?: string | null;
  notRunBecause?: string | null;
}

/** Both log files, the older first: the scripts start a new one past about a megabyte. Half-written lines are skipped. */
export function readRunLog(dir = remoteChecksDir()): RunLine[] {
  const text = ['runs.old.jsonl', 'runs.jsonl'].map((name) => {
    try {
      return readFileSync(join(dir, name), 'utf8');
    } catch {
      return '';
    }
  }).join('\n');
  return text.split('\n').flatMap((line) => {
    try {
      const run = JSON.parse(line) as RunLine;
      return typeof run.at === 'string' && typeof run.ranOn === 'string' ? [run] : [];
    } catch {
      return [];
    }
  });
}


const MAC = 'mac';

/** Today in this Mac's own time zone. */
export function summariseWorkToday(runs: readonly RunLine[], now: number): WorkToday {
  const today = new Date(now).toDateString();
  const summary: WorkToday = {
    testRuns: { there: 0, here: 0 }, checks: { there: 0, here: 0 }, iphone: { there: 0, here: 0 }, shortRunsHere: 0, hereBecause: [],
  };
  const reasons = new Map<string, number>();
  for (const run of runs) {
    if (new Date(run.at).toDateString() !== today) continue;
    // Not run at all: neither here nor there.
    if (run.ranOn === 'none') continue;
    if (run.kind === 'local') {
      summary.shortRunsHere += 1;
      continue;
    }
    const counts = run.kind === 'checks' ? summary.checks : run.kind === 'ios' ? summary.iphone : summary.testRuns;
    if (run.ranOn === MAC) {
      counts.here += 1;
      if (run.fellBackBecause) reasons.set(run.fellBackBecause, (reasons.get(run.fellBackBecause) ?? 0) + 1);
    } else {
      counts.there += 1;
    }
  }
  summary.hereBecause = [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
  return summary;
}
