import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileWatchRevival } from './file-watch-revival';

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, default: { ...original, execFile }, execFile };
});

describe('FileWatchRevival', () => {
  let directory: string;
  let opened: ((filename: string | null) => void)[];
  let servicePid: string | null | undefined;
  let openFails: boolean;
  let revival: FileWatchRevival;
  const quiet = vi.fn();
  const revived = vi.fn();
  const checkFile = `check-${process.pid}`;
  const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1_000);

  function create(platform: NodeJS.Platform = 'darwin'): FileWatchRevival {
    const created = new FileWatchRevival({
      platform,
      directory,
      watchDirectory: (_directory, deliver) => {
        if (openFails) throw new Error('EMFILE: too many open files');
        opened.push(deliver);
      },
      readServicePid: async () => servicePid,
    });
    created.onQuiet(quiet);
    created.onRevived(revived);
    return created;
  }

  /** One regular check: a minute's wait, then ten seconds for the answer. */
  async function check(answered: boolean): Promise<void> {
    await seconds(60);
    if (answered) opened[opened.length - 1](checkFile);
    await seconds(10);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    quiet.mockClear();
    revived.mockClear();
    directory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'watch-revival-')), 'checks');
    opened = [];
    servicePid = '100';
    openFails = false;
    revival = create();
  });

  afterEach(() => {
    revival.stop();
    vi.useRealTimers();
    fs.rmSync(path.dirname(directory), { recursive: true, force: true });
  });

  it('leaves everything alone while changes arrive', async () => {
    revival.start();
    for (let minute = 0; minute < 5; minute++) await check(true);
    expect(fs.existsSync(path.join(directory, checkFile))).toBe(true);
    expect(opened).toHaveLength(1);
    expect(quiet).not.toHaveBeenCalled();
  });

  it('reopens watches after the service restarts, and reports it as soon as a change arrives', async () => {
    revival.start();
    await check(true);
    servicePid = '200';
    await check(false);
    expect(quiet).toHaveBeenCalledOnce();
    expect(opened).toHaveLength(2);
    expect(revived).not.toHaveBeenCalled();

    await seconds(1);
    opened[1](checkFile);
    await seconds(10);
    expect(revived).toHaveBeenCalledOnce();

    await check(true);
    expect(opened).toHaveLength(2);
    expect(quiet).toHaveBeenCalledOnce();
    expect(revived).toHaveBeenCalledOnce();
  });

  it('reports missed changes when another watch brought everything back before the check', async () => {
    revival.start();
    await check(true);
    servicePid = '200';
    await check(true);
    expect(opened).toHaveLength(1);
    expect(quiet).toHaveBeenCalledOnce();
    expect(revived).toHaveBeenCalledOnce();

    await check(true);
    expect(quiet).toHaveBeenCalledOnce();
    expect(revived).toHaveBeenCalledOnce();
  });

  it.each([['could not be looked up', undefined], ['was not running', null]])('reports possibly missed changes when the service %s at the start', async (_case, atStart) => {
    servicePid = atStart;
    revival.start();
    await seconds(0);
    servicePid = '200';
    await check(true);
    expect(opened).toHaveLength(1);
    expect(quiet).toHaveBeenCalledOnce();
    expect(revived).toHaveBeenCalledOnce();

    await check(true);
    expect(quiet).toHaveBeenCalledOnce();
  });

  it('still reopens when the service restarts just after answering a check', async () => {
    revival.start();
    await seconds(60);
    opened[0](checkFile);
    servicePid = '200';
    await seconds(10);
    expect(quiet).not.toHaveBeenCalled();

    await check(false);
    expect(quiet).toHaveBeenCalledOnce();
    expect(opened).toHaveLength(2);
  });

  it('keeps trying to reopen when opening the watch fails', async () => {
    revival.start();
    await check(true);
    servicePid = '200';
    openFails = true;
    await check(false);
    await check(false);
    expect(opened).toHaveLength(1);
    openFails = false;
    await check(false);
    expect(opened).toHaveLength(2);
    await seconds(1);
    opened[1](checkFile);
    await seconds(10);
    expect(revived).toHaveBeenCalledOnce();
  });

  it('opens its watch later when the first try fails', async () => {
    openFails = true;
    revival.start();
    await check(false);
    expect(opened).toHaveLength(0);
    openFails = false;
    await check(false);
    expect(opened).toHaveLength(1);
  });

  it('reopens when the service restarts while the first watch is being opened', async () => {
    const pids = ['100'];
    revival = new FileWatchRevival({
      platform: 'darwin',
      directory,
      watchDirectory: (_directory, deliver) => { opened.push(deliver); },
      // The service is a new process by every look after the first.
      readServicePid: async () => pids.shift() ?? '200',
    });
    revival.start();
    await check(false);
    expect(opened).toHaveLength(2);
  });

  it('tries again when the service was still starting', async () => {
    revival.start();
    servicePid = null;
    await check(false);
    servicePid = '200';
    await seconds(11);
    expect(opened).toHaveLength(3);
    await seconds(1);
    opened[2](checkFile);
    await seconds(10);
    expect(revived).toHaveBeenCalledOnce();
  });

  it('does not take a failed look at the service for a restart', async () => {
    revival.start();
    servicePid = undefined;
    await check(false);
    servicePid = '100';
    await check(false);
    expect(opened).toHaveLength(1);
  });

  it('goes on checking when looking up the service throws', async () => {
    execFile.mockImplementation(() => { throw new Error('spawn EBADF'); });
    revival = new FileWatchRevival({ platform: 'darwin', directory, watchDirectory: (_directory, deliver) => { opened.push(deliver); } });
    revival.onQuiet(quiet);
    revival.start();
    await check(true);
    expect(quiet).not.toHaveBeenCalled();
    await check(false);
    await check(false);
    expect(quiet).toHaveBeenCalledOnce();
    expect(opened).toHaveLength(1);

    execFile.mockImplementation((_file, _args, _options, done) => { done(null, '200\n'); });
    await check(false);
    expect(opened).toHaveLength(2);
  });

  it('opens nothing for a service that is only silent, and reports the silence once', async () => {
    revival.start();
    for (let minute = 0; minute < 60; minute++) await check(false);
    expect(opened).toHaveLength(1);
    expect(quiet).toHaveBeenCalledOnce();

    servicePid = '200';
    await check(false);
    expect(opened).toHaveLength(2);
  });

  it('does not trust a service that answers only some checks until it has answered five in a row', async () => {
    revival.start();
    for (let minute = 0; minute < 60; minute++) await check(minute % 2 === 1);
    expect(opened).toHaveLength(1);
    expect(quiet).toHaveBeenCalledOnce();
    expect(revived).not.toHaveBeenCalled();

    // The loop ended on an answered check, so four more make five.
    for (let minute = 0; minute < 3; minute++) await check(true);
    expect(revived).not.toHaveBeenCalled();
    await check(true);
    expect(revived).toHaveBeenCalledOnce();
  });

  it("does not take another process's check for its own", async () => {
    revival.start();
    await seconds(60);
    opened[0]('check-1');
    await seconds(10);
    expect(quiet).toHaveBeenCalledOnce();
  });

  it('does not call watches quiet when it could not write its file', async () => {
    revival.start();
    await seconds(0);
    fs.rmSync(directory, { recursive: true });
    fs.writeFileSync(directory, 'in the way');
    await check(false);
    expect(quiet).not.toHaveBeenCalled();
    fs.rmSync(directory);
    await check(false);
    expect(quiet).toHaveBeenCalledOnce();
  });

  it('removes its file and checks no more after stop', async () => {
    revival.start();
    await seconds(60);
    revival.stop();
    expect(fs.existsSync(path.join(directory, checkFile))).toBe(false);
    servicePid = '200';
    await seconds(3_600);
    expect(opened).toHaveLength(1);
    expect(quiet).not.toHaveBeenCalled();
  });

  it('does nothing on other systems', async () => {
    revival = create('win32');
    revival.start();
    await seconds(3_600);
    expect(opened).toHaveLength(0);
  });
});
