import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

interface Process { pid: number; name: string; exe: string; commandLine: string }
interface Holder { name: string; pid: number }
interface Result {
  status: string; reason?: string; processGone?: boolean; folderGone?: boolean; flagRestored?: boolean | null; lines?: string[]; total?: number;
  withheld?: number; running?: boolean; pid?: number; windowInFront?: boolean; heldBy?: string[]; leftUntilCopyStops?: boolean; folder?: string;
}
interface LaunchOptions { cwd: string; env: Record<string, string>; out: string; console?: boolean }
interface Deps {
  pin: { version: string; url: string; sha256: string; bytes: number };
  readyLimitMs: number; stopLimitMs: number; installLimitMs: number; quitLimitMs: number; deleteLimitMs: number;
  download(url: string, maxBytes: number): Promise<Buffer>;
  runToEnd(file: string, args: string[], options: { cwd: string; env: Record<string, string>; log: string; limitMs: number }): Promise<number | null>;
  launch(file: string, args: string[], options: LaunchOptions): number;
  listProcesses(): Process[];
  killTree(pid: number): void;
  isRunning(pid: number): boolean;
  sleep(ms: number): Promise<void>;
  getScreenReaderFlag(): boolean;
  setScreenReaderFlag(on: boolean): void;
  activate(pid: number): boolean;
  holders(folder: string): Holder[];
  readRuntime(): { pid: number };
  readCopyRecord(): { electron: number } | null;
}
const sr = require('./screen-reader.js') as {
  PIN: { version: string; url: string; sha256: string; bytes: number };
  foregroundChanges(text: string): { at: number; pid: number }[];
  isInside(file: string, folder: string): boolean;
  ownedFolder(copy: string): string;
  redact(text: string): string;
  speechEntries(log: string): { time: string; text: string }[];
  speechFromWindow(entries: { time: string; text: string }[], changes: { at: number; pid: number }[], pids: number[]): { kept: { time: string; text: string }[]; withheld: number };
  start(copy: string, deps?: Deps): Promise<Result>;
  focus(copy: string, deps?: Deps): Promise<Result>;
  log(copy: string, after?: number, deps?: Deps): Promise<Result>;
  stop(copy: string, deps?: Deps): Promise<Result>;
};

const temps: string[] = [];
const locked: string[] = [];
const realHome = process.env['HOME'];
afterEach(() => {
  process.env['HOME'] = realHome;
  for (const dir of locked.splice(0)) {
    try { chmodSync(dir, 0o755); } catch { /* already gone */ }
  }
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A copy folder shaped as remote-run.sh makes them: <home>/.aio-devapps/apps/<port>. */
function makeCopy(port = 9531) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'screen-reader-')));
  temps.push(home);
  process.env['HOME'] = home; // the account's profile folder, which os.homedir() reads on this platform
  const copy = join(home, '.aio-devapps', 'apps', String(port));
  mkdirSync(copy, { recursive: true });
  return { home, copy, folder: join(copy, 'nvda') };
}

/** The one run folder a start made under <copy>/nvda. */
const runOf = (folder: string) => {
  const runs = readdirSync(folder).filter(name => /^r[0-9a-z]{10}$/.test(name));
  expect(runs).toHaveLength(1);
  return join(folder, runs[0]);
};

const INSTALLER = Buffer.from('not really an installer');
const HARNESS_PID = 4242;
const LOCKED_NAME = 'IAccessible2Proxy.dll';

/** The speech log NVDA would have written, in its own format, at 10:00:0x. */
const NVDA_LOG = `INFO - core.main (10:00:00.100) - MainThread (100):
NVDA initialized
IO - inputCore.InputManager.executeGesture (10:00:01.000) - MainThread (100):
Input: kb(desktop):tab
IO - speech.speech.speak (10:00:01.250) - MainThread (100):
Speaking [LangChangeCommand ('en_GB'), 'Steer', 'button', EndUtteranceCommand()]
IO - speech.speech.speak (10:00:02.500) - MainThread (100):
Speaking [LangChangeCommand ('en_GB'), "Send now, don't wait", CharacterModeCommand(True), 'C:\\\\Users\\\\jane\\\\notes.txt', 'jane@example.org']
IO - speech.speech.speak (10:00:03.000) - MainThread (100):
Speaking [EndUtteranceCommand()]
IO - speech.speech.speak (10:00:06.000) - MainThread (100):
Speaking [LangChangeCommand ('en_GB'), 'A private page in another window']
`;
/** Harness (4242) in front from 10:00:00.500 to 10:00:05, another program (777) before and after. */
const FOREGROUND_LOG = '10:00:00.000 777\n10:00:00.500 4242\n10:00:05.000 777\n';

interface WorldOptions {
  body?: Buffer; installerExit?: number | null; nvdaStarts?: boolean; nvdaLive?: boolean; others?: Process[];
  quitWorks?: boolean; holdersOf?: (folder: string) => Holder[]; activates?: boolean;
}

/** Stands in for the PC: every outside action is recorded, and what NVDA would make is made by hand. */
function fakeWorld(copy: string, { body = INSTALLER, installerExit = 0, nvdaStarts = true, nvdaLive = true, others = [], quitWorks = true, holdersOf = () => [], activates = true }: WorldOptions = {}) {
  const procs: Process[] = [...others];
  const calls = {
    downloads: [] as string[], installs: [] as string[][], launches: [] as { file: string; args: string[]; options: LaunchOptions }[],
    killed: [] as number[], quits: [] as string[][], envs: [] as Record<string, string>[], activations: [] as number[], order: [] as string[],
  };
  let flag = false;
  const deps: Deps = {
    pin: { version: '9.9', url: 'https://download.invalid/nvda.exe', sha256: createHash('sha256').update(INSTALLER).digest('hex'), bytes: 1024 },
    readyLimitMs: 150, stopLimitMs: 150, installLimitMs: 1000, quitLimitMs: 150, deleteLimitMs: 150,
    download: async (url) => { calls.downloads.push(url); return body; },
    runToEnd: async (file, args, options) => {
      if (args[0] === '-q') {
        calls.quits.push([file, ...args]);
        if (quitWorks) {
          const at = procs.findIndex(row => /nvda/i.test(row.name));
          if (at >= 0) procs.splice(at, 1);
          flag = false;
        }
        return 0;
      }
      calls.installs.push([file, ...args]);
      calls.envs.push(options.env);
      if (installerExit === 0) {
        const portable = args.find(arg => arg.startsWith('--portable-path='))!.slice('--portable-path='.length);
        writeFileSync(join(portable, 'nvda.exe'), 'portable');
      }
      return installerExit;
    },
    launch: (file, args, options) => {
      calls.launches.push({ file, args, options });
      calls.order.push(`launch ${file.endsWith('nvda.exe') ? 'nvda' : file}`);
      calls.envs.push(options.env);
      if (file === 'powershell.exe') {
        procs.push({ pid: 9002, name: 'powershell.exe', exe: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', commandLine: `powershell.exe ${args.join(' ')}` });
        return 9002;
      }
      if (nvdaStarts) {
        writeFileSync(args[args.indexOf('-f') + 1], NVDA_LOG.split('IO - inputCore')[0]);
        procs.push({ pid: 9001, name: 'nvda.exe', exe: file, commandLine: file });
        flag = true;
      }
      return 9001;
    },
    listProcesses: () => procs.slice(),
    killTree: (pid) => { calls.killed.push(pid); const at = procs.findIndex(row => row.pid === pid); if (at >= 0) procs.splice(at, 1); },
    isRunning: pid => pid === HARNESS_PID || (nvdaLive && procs.some(row => row.pid === pid)),
    sleep: async () => { await new Promise(resolve => setTimeout(resolve, 5)); },
    getScreenReaderFlag: () => flag,
    setScreenReaderFlag: (on) => { flag = on; },
    activate: (pid) => { calls.activations.push(pid); calls.order.push('activate'); return activates; },
    holders: holdersOf,
    readRuntime: () => ({ pid: HARNESS_PID }),
    readCopyRecord: () => ({ electron: HARNESS_PID }),
  };
  return { deps, procs, calls, flag: () => flag, copy };
}

/** Makes `file` impossible to delete the way another program holding it open would, until the test ends. */
function lock(file: string) {
  const dir = dirname(file);
  chmodSync(dir, 0o555);
  locked.push(dir);
}

describe('screen-reader pin', () => {
  it('names one https build from NV Access, with a SHA-256 and a size', () => {
    expect(new URL(sr.PIN.url).protocol).toBe('https:');
    expect(new URL(sr.PIN.url).hostname).toBe('download.nvaccess.org');
    expect(sr.PIN.url).toContain(`/releases/${sr.PIN.version}/nvda_${sr.PIN.version}.exe`);
    expect(sr.PIN.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sr.PIN.bytes).toBeGreaterThan(1_000_000);
  });
});

describe('screen-reader folder ownership', () => {
  it('works only in <copy>/nvda of a folder shaped .aio-devapps/apps/<port>', () => {
    const { copy, folder } = makeCopy();
    expect(sr.ownedFolder(copy)).toBe(folder);
  });

  const elsewhere = (...parts: string[]) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'screen-reader-')));
    temps.push(home);
    mkdirSync(join(home, ...parts), { recursive: true });
    return join(home, ...parts);
  };
  it.each([
    ['a relative path', () => 'apps/9531'],
    ['a folder that is not under .aio-devapps/apps', () => elsewhere('other', '9531')],
    ['a folder whose name is not a port', () => elsewhere('.aio-devapps', 'apps', 'data')],
    ['a folder shaped like a copy but in another account\'s profile', () => { makeCopy(); return elsewhere('.aio-devapps', 'apps', '9531'); }],
    ['the apps folder itself', () => join(makeCopy().home, '.aio-devapps', 'apps')],
    ['a copy that does not exist', () => join(makeCopy().home, '.aio-devapps', 'apps', '9999')],
  ])('refuses %s', async (_name, make) => {
    const path = make();
    expect(() => sr.ownedFolder(path)).toThrow();
    for (const action of [() => sr.start(path), () => sr.stop(path), () => sr.log(path), () => sr.focus(path)]) {
      await expect(action()).resolves.toMatchObject({ status: 'refused' });
    }
  });

  it('refuses a copy folder reached through a link, and an nvda folder that is a link, deleting nothing', async () => {
    const { home, copy } = makeCopy();
    const real = join(home, 'real-target');
    mkdirSync(real);
    writeFileSync(join(real, 'keep.txt'), 'keep');
    const linkedCopy = join(home, '.aio-devapps', 'apps', '9600');
    symlinkSync(copy, linkedCopy, 'junction');
    await expect(sr.stop(linkedCopy)).resolves.toMatchObject({ status: 'refused', reason: expect.stringMatching(/through a link/) });
    symlinkSync(real, join(copy, 'nvda'), 'junction');
    await expect(sr.stop(copy)).resolves.toMatchObject({ status: 'refused', reason: expect.stringMatching(/not a plain folder/) });
    expect(readFileSync(join(real, 'keep.txt'), 'utf8')).toBe('keep');
  });

  it('treats only files inside the folder as its own', () => {
    expect(sr.isInside(join('/a', 'copy', 'nvda', 'portable', 'nvda.exe'), join('/a', 'copy', 'nvda'))).toBe(true);
    expect(sr.isInside(join('/a', 'copy', 'nvda-other', 'nvda.exe'), join('/a', 'copy', 'nvda'))).toBe(false);
    expect(sr.isInside(join('/a', 'copy', 'nvda'), join('/a', 'copy', 'nvda'))).toBe(false);
    expect(sr.isInside('', join('/a', 'copy', 'nvda'))).toBe(false);
  });
});

describe('screen-reader start refusals', () => {
  it.each(['start', 'focus'] as const)('refuses a copy that has not reported itself ready as the owned live-test copy, touching nothing: %s', async (action) => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy);
    world.deps.readRuntime = () => { throw new Error('Live-test runtime ... is not ready'); };
    expect(await sr[action](copy, world.deps)).toMatchObject({ status: 'refused', reason: expect.stringMatching(/has not reported itself ready as the owned live-test copy/) });
    expect(world.calls.downloads).toEqual([]);
    expect(world.calls.activations).toEqual([]);
    expect(existsSync(folder)).toBe(false);
  });

  it('refuses a stale record: the copy\'s Harness is no longer running', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy);
    world.deps.readCopyRecord = () => ({ electron: 2_000_000_000 });
    expect(await sr.start(copy, world.deps)).toMatchObject({ status: 'refused', reason: expect.stringMatching(/not running/) });
    world.deps.readCopyRecord = () => null;
    expect(await sr.start(copy, world.deps)).toMatchObject({ status: 'refused' });
    expect(await sr.focus(copy, world.deps)).toMatchObject({ status: 'refused' });
    expect(world.calls.downloads).toEqual([]);
    expect(world.calls.activations).toEqual([]);
    expect(existsSync(folder)).toBe(false);
  });

  it('leaves an NVDA that is somebody else\'s alone, and starts nothing: a second one would make it quit', async () => {
    const { copy, folder } = makeCopy();
    const theirs = { pid: 777, name: 'nvda.exe', exe: 'C:\\Program Files (x86)\\NVDA\\nvda.exe', commandLine: '' };
    const world = fakeWorld(copy, { others: [theirs] });
    expect(await sr.start(copy, world.deps)).toMatchObject({ status: 'refused', reason: expect.stringMatching(/already running.*left alone/) });
    expect(world.calls.killed).toEqual([]);
    expect(world.calls.quits).toEqual([]);
    expect(world.calls.downloads).toEqual([]);
    expect(world.procs).toEqual([theirs]);
    expect(existsSync(folder)).toBe(false);
  });
});

describe('screen-reader start', () => {
  it('fetches the pinned build once, makes a portable copy in a run folder, and runs it logging speech', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy);
    const result = await sr.start(copy, world.deps);
    const run = runOf(folder);
    expect(result).toMatchObject({ status: 'ready', version: '9.9', pid: 9001, folder: run, windowInFront: true });
    expect(world.calls.downloads).toEqual(['https://download.invalid/nvda.exe']);
    const [installer, ...installArgs] = world.calls.installs[0];
    expect(installer).toBe(join(run, 'download', 'nvda-installer.exe'));
    expect(installArgs).toEqual(['--create-portable-silent', `--portable-path=${join(run, 'portable')}`]);
    const nvda = world.calls.launches.find(call => call.file !== 'powershell.exe')!;
    expect(nvda.file).toBe(join(run, 'portable', 'nvda.exe'));
    expect(nvda.args).toEqual(['--minimal', '--disable-addons', '-c', join(run, 'config'), '-f', join(run, 'nvda.log'), '-l', '12']);
    // Everything NVDA and its installer make goes inside the run folder, not the user's own temp folder.
    for (const env of world.calls.envs) expect([env['TEMP'], env['TMP']]).toEqual([join(run, 'tmp'), join(run, 'tmp')]);
    const ini = readFileSync(join(run, 'config', 'nvda.ini'), 'utf8');
    expect(ini).toMatch(/autoCheck = False[\s\S]*allowUsageStats = False[\s\S]*autoSayAllOnPageLoad = False[\s\S]*synth = espeak/);
    // The installer is not kept once it has made the portable copy.
    expect(existsSync(join(run, 'download'))).toBe(false);
    expect(JSON.parse(readFileSync(join(run, 'screen-reader.json'), 'utf8'))).toMatchObject({ pid: 9001, flagWasOn: false, sha256: world.deps.pin.sha256, copyPids: [HARNESS_PID] });
    // Nothing outside the copy's own folder was made.
    expect(readdirSync(copy)).toEqual(['nvda']);
  });

  it('brings the copy\'s window to the front before NVDA starts, notes what is in front, and says whether it is', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy);
    await sr.start(copy, world.deps);
    expect(world.calls.order).toEqual(['activate', 'launch powershell.exe', 'launch nvda', 'activate']);
    expect(world.calls.activations).toEqual([HARNESS_PID, HARNESS_PID]);
    const recorder = world.calls.launches.find(call => call.file === 'powershell.exe')!;
    const run = runOf(folder);
    expect(recorder.args).toEqual(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-File', join(run, 'foreground.ps1'), run]);
    expect(recorder.options.console).toBe(true);
    expect(readFileSync(join(run, 'foreground.ps1'), 'utf8')).toMatch(/GetForegroundWindow[\s\S]*foreground\.log/);
    const behind = fakeWorld(makeCopy(9532).copy, { activates: false });
    expect(await sr.start(behind.copy, behind.deps)).toMatchObject({ status: 'ready', windowInFront: false });
  });

  it('brings the window to the front again on request, and says whether it is', async () => {
    const { copy } = makeCopy();
    const world = fakeWorld(copy);
    expect(await sr.focus(copy, world.deps)).toEqual({ status: 'focused', windowInFront: true });
    world.deps.activate = () => false;
    expect(await sr.focus(copy, world.deps)).toEqual({ status: 'focused', windowInFront: false });
  });
});

describe('screen-reader log', () => {
  async function started() {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy);
    await sr.start(copy, world.deps);
    const run = runOf(folder);
    writeFileSync(join(run, 'nvda.log'), NVDA_LOG);
    writeFileSync(join(run, 'foreground.log'), FOREGROUND_LOG);
    return { copy, folder, run, world };
  }

  it('reads back what was spoken as text, redacted, and only what is new after the lines already read', async () => {
    const { copy, world } = await started();
    const all = await sr.log(copy, 0, world.deps);
    expect(all).toMatchObject({ status: 'log', total: 2, running: true });
    expect(all.lines).toEqual([
      '10:00:01.250 Steer button',
      '10:00:02.500 Send now, don\'t wait C:\\Users\\<user>\\notes.txt <email>',
    ]);
    const next = await sr.log(copy, 1, world.deps);
    expect(next.lines).toEqual(['10:00:02.500 Send now, don\'t wait C:\\Users\\<user>\\notes.txt <email>']);
    expect(next.total).toBe(2);
    expect((await sr.log(copy, 5, world.deps)).lines).toEqual([]);
  });

  it('withholds, and only counts, what was spoken while another window was in front', async () => {
    const { copy, world } = await started();
    const result = await sr.log(copy, 0, world.deps);
    expect(result.withheld).toBe(1);
    expect(JSON.stringify(result)).not.toContain('private page');
  });

  it('withholds everything when nothing is known about what was in front', async () => {
    const { copy, run, world } = await started();
    rmSync(join(run, 'foreground.log'));
    expect(await sr.log(copy, 0, world.deps)).toMatchObject({ total: 0, withheld: 3, lines: [] });
  });

  it('says so when no screen reader has been started for the copy', async () => {
    const { copy } = makeCopy();
    expect(await sr.log(copy, 0, fakeWorld(copy).deps)).toMatchObject({ status: 'none' });
  });

  it('reads the latest start, not an earlier one left beside it', async () => {
    const { copy, folder, run, world } = await started();
    writeFileSync(join(run, 'nvda.log'), '');
    const earlier = join(folder, 'r0000000001');
    mkdirSync(earlier);
    writeFileSync(join(earlier, 'screen-reader.json'), JSON.stringify({ copyPids: [HARNESS_PID] }));
    writeFileSync(join(earlier, 'nvda.log'), NVDA_LOG);
    writeFileSync(join(earlier, 'foreground.log'), FOREGROUND_LOG);
    // The latest run (made now) has no speech yet, so nothing is read from the earlier one.
    expect(await sr.log(copy, 0, world.deps)).toMatchObject({ total: 0 });
  });
});

describe('screen-reader speech by window', () => {
  const entry = (time: string) => ({ time, text: 'spoken' });
  const changes = sr.foregroundChanges(FOREGROUND_LOG);

  it('reads the changes of the program in front', () => {
    expect(changes).toEqual([{ at: 0, pid: 777 }, { at: 500, pid: 4242 }, { at: 5000, pid: 777 }].map(change => ({ ...change, at: change.at + 36_000_000 })));
    expect(sr.foregroundChanges('garbage\n10:00:01 12\n')).toEqual([]);
  });

  it('keeps a line only when the copy was in front both then and a moment before', () => {
    const { kept, withheld } = sr.speechFromWindow([
      entry('10:00:00.300'), // another program in front
      entry('10:00:00.600'), // the copy came to the front only 100 ms before: that speech is about the program before
      entry('10:00:01.000'), // inside
      entry('10:00:04.900'), // inside
      entry('10:00:05.100'), // the copy lost the front 100 ms before
      entry('10:00:09.000'), // another program
    ], changes, [4242]);
    expect(kept.map(line => line.time)).toEqual(['10:00:01.000', '10:00:04.900']);
    expect(withheld).toBe(4);
  });

  it('counts every one of the copy\'s own processes as the copy', () => {
    expect(sr.speechFromWindow([entry('10:00:01.000')], changes, [5, 4242]).kept).toHaveLength(1);
    expect(sr.speechFromWindow([entry('10:00:01.000')], changes, [5]).kept).toHaveLength(0);
  });

  it('keeps nothing before any change was seen', () => {
    expect(sr.speechFromWindow([entry('10:00:01.000')], [], [4242])).toEqual({ kept: [], withheld: 1 });
  });
});

describe('screen-reader stop', () => {
  it('quits NVDA the normal way, stops what else runs from its folder only, puts the flag back and leaves nothing behind', async () => {
    const { copy, folder } = makeCopy();
    const stranger = { pid: 555, name: 'notepad.exe', exe: 'C:\\Windows\\notepad.exe', commandLine: 'notepad.exe' };
    const world = fakeWorld(copy, { others: [stranger] });
    await sr.start(copy, world.deps);
    expect(world.flag()).toBe(true);
    const run = runOf(folder);
    const stopped = await sr.stop(copy, world.deps);
    expect(stopped).toEqual({ status: 'stopped', processGone: true, folderGone: true, flagRestored: true });
    expect(world.calls.quits).toEqual([[join(run, 'portable', 'nvda.exe'), '-q', '-c', join(run, 'config')]]);
    // The recorder is the only thing killed: NVDA left by itself, and nothing outside the folder was touched.
    expect(world.calls.killed).toEqual([9002]);
    expect(world.procs).toEqual([stranger]);
    expect(world.flag()).toBe(false);
    expect(existsSync(folder)).toBe(false);
    expect(readdirSync(copy)).toEqual([]);
  });

  it('never stops a PowerShell that only names the folder or runs something else from it: only the recorder it launched', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy);
    await sr.start(copy, world.deps);
    const run = runOf(folder);
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const strangers = [
      { pid: 601, name: 'powershell.exe', exe: ps, commandLine: `powershell.exe -NoProfile -Command Get-ChildItem ${join(run, 'foreground.log')}` },
      { pid: 602, name: 'powershell.exe', exe: ps, commandLine: `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -File ${join(run, 'other.ps1')} ${run}` },
      { pid: 603, name: 'powershell.exe', exe: ps, commandLine: `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -File ${join(run, 'foreground.ps1')} ${run} -Extra` },
      { pid: 604, name: 'powershell.exe', exe: ps, commandLine: `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -File ${join(folder, 'rzzzzzzzzzz', 'foreground.ps1')} ${run}` },
    ];
    world.procs.push(...strangers);
    const stopped = await sr.stop(copy, world.deps);
    expect(stopped).toMatchObject({ status: 'stopped', processGone: true, folderGone: true });
    expect(world.calls.killed).toEqual([9002]);
    expect(world.procs).toEqual(strangers);
  });

  it('kills NVDA when it does not quit', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy, { quitWorks: false });
    await sr.start(copy, world.deps);
    expect(await sr.stop(copy, world.deps)).toMatchObject({ status: 'stopped', processGone: true, folderGone: true, flagRestored: true });
    expect(world.calls.killed).toContain(9001);
    expect(existsSync(folder)).toBe(false);
  });

  it('never asks NVDA to quit when another NVDA is running too, as it quits whichever it finds', async () => {
    const { copy } = makeCopy();
    const world = fakeWorld(copy);
    await sr.start(copy, world.deps);
    world.procs.push({ pid: 777, name: 'nvda.exe', exe: 'C:\\Program Files (x86)\\NVDA\\nvda.exe', commandLine: '' });
    await sr.stop(copy, world.deps);
    expect(world.calls.quits).toEqual([]);
    expect(world.calls.killed).toContain(9001);
    expect(world.calls.killed).not.toContain(777);
    expect(world.procs.map(row => row.pid)).toEqual([777]);
  });

  it('leaves the flag alone when it was already on before the start', async () => {
    const { copy } = makeCopy();
    const world = fakeWorld(copy);
    world.deps.setScreenReaderFlag(true);
    await sr.start(copy, world.deps);
    expect(await sr.stop(copy, world.deps)).toMatchObject({ status: 'stopped', flagRestored: null });
  });

  it('succeeds, saying there was nothing, when there is nothing to stop', async () => {
    const { copy } = makeCopy();
    const world = fakeWorld(copy);
    expect(await sr.stop(copy, world.deps)).toMatchObject({ status: 'none', processGone: true, folderGone: true });
    expect(world.calls.killed).toEqual([]);
  });

  it('recovers a folder an interrupted run left, with no process, by deleting it', async () => {
    const { copy, folder } = makeCopy();
    mkdirSync(join(folder, 'r0000000001', 'portable'), { recursive: true });
    writeFileSync(join(folder, 'r0000000001', 'screen-reader.json'), JSON.stringify({ flagWasOn: true }));
    expect(await sr.stop(copy, fakeWorld(copy).deps)).toMatchObject({ status: 'stopped', processGone: true, folderGone: true });
    expect(existsSync(folder)).toBe(false);
  });

  it('never deletes the folder while something still runs from it, and says so', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy, { quitWorks: false });
    await sr.start(copy, world.deps);
    world.deps.killTree = () => { /* cannot be killed */ };
    const stopped = await sr.stop(copy, world.deps);
    expect(stopped).toMatchObject({ status: 'stopped', processGone: false, folderGone: false });
    expect(existsSync(join(runOf(folder), 'portable', 'nvda.exe'))).toBe(true);
  });

  describe('when a program still has NVDA\'s helper files loaded', () => {
    /** Leaves one such file where it can't be deleted, as the copy's window or another program would. */
    async function startedWithHeldFile(holders: Holder[]) {
      const { copy, folder } = makeCopy();
      const world = fakeWorld(copy, { holdersOf: () => holders });
      await sr.start(copy, world.deps);
      const run = runOf(folder);
      mkdirSync(join(run, 'portable', 'lib64'), { recursive: true });
      const held = join(run, 'portable', 'lib64', LOCKED_NAME);
      writeFileSync(held, 'proxy');
      lock(held);
      writeFileSync(join(run, 'nvda.log'), NVDA_LOG);
      writeFileSync(join(run, 'foreground.log'), FOREGROUND_LOG);
      return { copy, folder, run, held, world };
    }

    it('deletes everything it was told, what NVDA heard first, and reports the copy\'s own window as the holder without waiting for it', async () => {
      const { copy, folder, run, held, world } = await startedWithHeldFile([{ name: 'electron', pid: HARNESS_PID }]);
      world.deps.deleteLimitMs = 20_000;
      const began = Date.now();
      const stopped = await sr.stop(copy, world.deps);
      expect(Date.now() - began).toBeLessThan(5_000);
      expect(stopped).toMatchObject({ status: 'stopped', processGone: true, folderGone: false, heldBy: [`electron (${HARNESS_PID})`], leftUntilCopyStops: true });
      expect(existsSync(join(run, 'nvda.log'))).toBe(false);
      expect(existsSync(join(run, 'foreground.log'))).toBe(false);
      expect(existsSync(held)).toBe(true);
    });

    it('waits, then names another program that holds them, which is not the copy\'s to wait for', async () => {
      const { copy, world } = await startedWithHeldFile([{ name: 'chrome', pid: 61820 }]);
      const began = Date.now();
      const stopped = await sr.stop(copy, world.deps);
      expect(Date.now() - began).toBeGreaterThanOrEqual(100);
      expect(stopped).toMatchObject({ processGone: true, folderGone: false, heldBy: ['chrome (61820)'], leftUntilCopyStops: false });
    });

    it('starts again beside what the copy\'s own window holds, in a run folder of its own', async () => {
      const { copy, folder, run, held, world } = await startedWithHeldFile([{ name: 'electron', pid: HARNESS_PID }]);
      const again = await sr.start(copy, world.deps);
      expect(again.status).toBe('ready');
      expect(again.folder).not.toBe(run);
      expect(readdirSync(folder).filter(name => name.startsWith('r'))).toHaveLength(2);
      expect(existsSync(held)).toBe(true);
      expect(await sr.log(copy, 0, world.deps)).toMatchObject({ status: 'log', total: 0 });
    });

    it('refuses to start while another program holds them, as it cannot be made to let go', async () => {
      const { copy, world } = await startedWithHeldFile([{ name: 'chrome', pid: 61820 }]);
      expect(await sr.start(copy, world.deps)).toMatchObject({ status: 'refused', reason: expect.stringMatching(/earlier screen reader of this copy could not be removed/) });
    });
  });
});

describe('screen-reader failures clean up after themselves', () => {
  const nothingLeft = (copy: string, folder: string, result: Result) => {
    expect(result).toMatchObject({ status: 'failed', processGone: true, folderGone: true });
    expect(existsSync(folder)).toBe(false);
    expect(readdirSync(copy)).toEqual([]);
  };

  it('refuses a download whose SHA-256 differs, deleting it unrun', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy, { body: Buffer.from('something else entirely') });
    const result = await sr.start(copy, world.deps);
    expect(result.reason).toMatch(/SHA-256 is [a-f0-9]{64}, not the pinned/);
    expect(world.calls.installs).toEqual([]);
    expect(world.calls.launches).toEqual([]);
    nothingLeft(copy, folder, result);
  });

  it('stops when the download fails, as when it is cancelled', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy);
    world.deps.download = async () => { throw new Error('the download answered 503'); };
    const result = await sr.start(copy, world.deps);
    expect(result.reason).toMatch(/download failed \(the download answered 503\)/);
    nothingLeft(copy, folder, result);
  });

  it.each([[1, /failed \(exit 1\)/], [null, /took over 3 minutes/]])('stops when making the portable copy ends with %s', async (installerExit, reason) => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy, { installerExit });
    const result = await sr.start(copy, world.deps);
    expect(result.reason).toMatch(reason);
    expect(world.calls.launches).toEqual([]);
    nothingLeft(copy, folder, result);
  });

  it('says so when NVDA stopped on the liblouis.dll Windows keeps in System32', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy, { installerExit: 0 });
    const install = world.deps.runToEnd;
    world.deps.runToEnd = async (file, args, options) => {
      const code = await install(file, args, options);
      rmSync(join(args.find(arg => arg.startsWith('--portable-path='))!.slice('--portable-path='.length), 'nvda.exe'));
      writeFileSync(join(options.env['TEMP'], 'nvda.log'), 'AttributeError: function \'lou_freeTableFile\' not found');
      return code;
    };
    const result = await sr.start(copy, world.deps);
    expect(result.reason).toMatch(/liblouis\.dll Windows keeps in System32: pin an NVDA that starts/);
    nothingLeft(copy, folder, result);
  });

  it('stops, killing it, when NVDA never reports itself ready', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy, { nvdaStarts: false, quitWorks: false });
    const launch = world.deps.launch;
    world.deps.launch = (file, args, options) => {
      const pid = launch(file, args, options);
      if (file !== 'powershell.exe') world.procs.push({ pid: 9001, name: 'nvda.exe', exe: file, commandLine: file });
      return pid;
    };
    const result = await sr.start(copy, world.deps);
    expect(result.reason).toMatch(/did not report itself ready/);
    expect(world.calls.killed).toContain(9001);
    nothingLeft(copy, folder, result);
  });

  it('stops when NVDA exits while starting', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy, { nvdaStarts: false, nvdaLive: false });
    const result = await sr.start(copy, world.deps);
    expect(result.reason).toMatch(/exited while starting/);
    expect(world.calls.killed).toEqual([9002]);
    nothingLeft(copy, folder, result);
  });

  it('stops when the recorder of what is in front cannot be launched, starting no NVDA', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy);
    world.deps.launch = (file) => { throw new Error(`${file} could not be started`); };
    const result = await sr.start(copy, world.deps);
    expect(result.reason).toMatch(/stopped unexpectedly \(powershell\.exe could not be started\)/);
    expect(world.calls.launches).toEqual([]);
    nothingLeft(copy, folder, result);
  });

  it('stops the recorder it launched when NVDA itself cannot be launched', async () => {
    const { copy, folder } = makeCopy();
    const world = fakeWorld(copy);
    const launch = world.deps.launch;
    world.deps.launch = (file, args, options) => {
      if (file !== 'powershell.exe') throw new Error('nvda.exe could not be started');
      return launch(file, args, options);
    };
    const result = await sr.start(copy, world.deps);
    expect(result.reason).toMatch(/stopped unexpectedly \(nvda\.exe could not be started\)/);
    expect(world.calls.killed).toEqual([9002]);
    expect(world.procs).toEqual([]);
    nothingLeft(copy, folder, result);
  });
});

describe('speech log reading', () => {
  it('keeps what is spoken, drops commands and everything else NVDA logs', () => {
    expect(sr.speechEntries(NVDA_LOG)).toEqual([
      { time: '10:00:01.250', text: 'Steer button' },
      { time: '10:00:02.500', text: 'Send now, don\'t wait C:\\Users\\jane\\notes.txt jane@example.org' },
      { time: '10:00:06.000', text: 'A private page in another window' },
    ]);
    expect(sr.speechEntries('')).toEqual([]);
  });

  it('reads an utterance that runs over several lines, Windows line endings, and drops object placeholders', () => {
    const log = 'IO - speech.speech.speak (09:00:00.001) - MainThread (1):\r\nSpeaking [\'Name: Steer\\ufffc\',\r\n \'Description: Send this message now\\n\']\r\n';
    expect(sr.speechEntries(log)).toEqual([{ time: '09:00:00.001', text: 'Name: Steer Description: Send this message now' }]);
    const placeholder = 'IO - speech.speech.speak (09:00:00.002) - MainThread (1):\nSpeaking [\'clickable\', \'\uFFFC\', \'banner landmark\']\n';
    expect(sr.speechEntries(placeholder)).toEqual([{ time: '09:00:00.002', text: 'clickable banner landmark' }]);
  });

  it('blanks a profile name, an email address and a long token-like string', () => {
    expect(sr.redact('open C:\\Users\\jane\\file and D:/Users/bob/x')).toBe('open C:\\Users\\<user>\\file and C:\\Users\\<user>/x');
    expect(sr.redact('mail jane.doe+x@example.co.uk now')).toBe('mail <email> now');
    expect(sr.redact(`key ${'a1B2c3D4'.repeat(6)} end`)).toBe('key <redacted> end');
    expect(sr.redact('Steer button')).toBe('Steer button');
  });
});
