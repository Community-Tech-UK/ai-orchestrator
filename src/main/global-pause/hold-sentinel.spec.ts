import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getFileWatchRevival } from '../util/file-watch-revival';
import { watchHoldSentinel } from './hold-sentinel';

describe('watchHoldSentinel', () => {
  let folder: string;
  let revived: () => void;
  const stopRevivalCheck = vi.fn();

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'hold-sentinel-'));
    stopRevivalCheck.mockClear();
    vi.spyOn(getFileWatchRevival(), 'onRevived').mockImplementation((listener) => {
      revived = listener;
      return stopRevivalCheck;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true, force: true });
  });

  it('holds straight away when the file is already there', () => {
    writeFileSync(join(folder, 'hold-new-work'), '');
    const hold = vi.fn();
    watchHoldSentinel(folder, hold)();
    expect(hold).toHaveBeenCalledOnce();
  });

  it('notices a file that was added while folder watches were quiet', () => {
    const hold = vi.fn();
    const stop = watchHoldSentinel(folder, hold);
    revived();
    expect(hold).not.toHaveBeenCalled();
    writeFileSync(join(folder, 'hold-new-work'), '');
    // Synchronous, so the folder watch itself cannot have reported the file yet.
    revived();
    expect(hold).toHaveBeenCalledOnce();
    stop();
    expect(stopRevivalCheck).toHaveBeenCalledOnce();
  });
});
