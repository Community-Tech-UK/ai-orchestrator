import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileWatchRevival } from './file-watch-revival';

describe('FileWatchRevival', () => {
  let directory: string;
  let opened: { deliver: (filename: string | null) => void; close: ReturnType<typeof vi.fn> }[];
  let revival: FileWatchRevival;
  const checkFile = `check-${process.pid}`;
  const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1_000);

  function create(platform: NodeJS.Platform = 'darwin'): FileWatchRevival {
    return new FileWatchRevival({
      platform,
      directory,
      watchDirectory: (_directory, deliver) => {
        const watch = { deliver, close: vi.fn() };
        opened.push(watch);
        return watch;
      },
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    directory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'watch-revival-')), 'checks');
    opened = [];
    revival = create();
  });

  afterEach(() => {
    revival.stop();
    vi.useRealTimers();
    fs.rmSync(path.dirname(directory), { recursive: true, force: true });
  });

  it('leaves the watch alone while changes arrive', async () => {
    revival.start();
    for (let minute = 0; minute < 5; minute++) {
      await seconds(60);
      expect(fs.existsSync(path.join(directory, checkFile))).toBe(true);
      opened[0].deliver(checkFile);
      await seconds(10);
    }
    expect(opened).toHaveLength(1);
    expect(opened[0].close).not.toHaveBeenCalled();
  });

  it('reopens the watch when a change does not arrive, and reports once when watching works again', async () => {
    const revived = vi.fn();
    revival.onRevived(revived);
    revival.start();
    await seconds(70);
    expect(opened[0].close).toHaveBeenCalledOnce();
    expect(opened).toHaveLength(2);
    expect(revived).not.toHaveBeenCalled();

    await seconds(1);
    opened[1].deliver(checkFile);
    await seconds(10);
    expect(revived).toHaveBeenCalledOnce();

    await seconds(60);
    opened[1].deliver(checkFile);
    await seconds(10);
    expect(revived).toHaveBeenCalledOnce();
    expect(opened).toHaveLength(2);
  });

  it("does not take another process's check for its own", async () => {
    revival.start();
    await seconds(60);
    opened[0].deliver('check-1');
    await seconds(10);
    expect(opened).toHaveLength(2);
  });

  it('reopens less and less often while the service stays silent', async () => {
    revival.start();
    await seconds(24 * 3_600);
    expect(opened.length).toBeGreaterThan(5);
    expect(opened.length).toBeLessThan(110);
    expect(opened.slice(0, -1).every(watch => watch.close.mock.calls.length === 1)).toBe(true);
  });

  it('closes the watch, removes its file and checks no more after stop', async () => {
    revival.start();
    await seconds(60);
    revival.stop();
    expect(opened[0].close).toHaveBeenCalledOnce();
    expect(fs.existsSync(path.join(directory, checkFile))).toBe(false);
    await seconds(3_600);
    expect(opened).toHaveLength(1);
  });

  it('does nothing on other systems', async () => {
    revival = create('win32');
    revival.start();
    await seconds(3_600);
    expect(opened).toHaveLength(0);
  });
});
