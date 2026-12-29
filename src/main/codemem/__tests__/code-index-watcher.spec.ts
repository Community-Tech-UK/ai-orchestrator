import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodeIndexWatcher, type CodeIndexWatcherOptions } from '../code-index-watcher';

const HASH = 'workspace';

/** Holds a call until the test lets it go. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe('CodeIndexWatcher stop', () => {
  let workDir: string;
  let files: string[];

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'code-index-watcher-'));
    files = [join(workDir, 'a.ts'), join(workDir, 'b.ts')];
    for (const file of files) await writeFile(file, 'export const value = 1;\n');
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  /** A polling watcher, so that the test decides when a scan sees the files. */
  function watcherWith(
    options: Pick<CodeIndexWatcherOptions, 'walkFiles' | 'applyFileChange' | 'emitChanged'>
      & Partial<Pick<CodeIndexWatcherOptions, 'maxWatchedWorkspaces'>>,
  ): CodeIndexWatcher {
    return new CodeIndexWatcher({
      debounceMs: 1,
      maxNativeWatchFiles: 0,
      maxWatchedWorkspaces: 1,
      pollingIntervalMs: 5,
      loadIgnoreRules: async () => ({ ignores: () => false }),
      toRelativePath: (_workspacePath, absolutePath) => absolutePath,
      ...options,
    });
  }

  it.each([['that folder', HASH], ['every folder', undefined]])(
    'of %s waits for the file being applied, and leaves the rest of its batch',
    async (_name, stopped) => {
      const applying = gate();
      const applyFileChange = vi.fn(async (_hash: string, file: string) => { await applying.wait; return file; });
      const emitChanged = vi.fn();
      // Empty at the start, so the first scan finds both files new.
      const walkFiles = vi.fn(async () => files).mockResolvedValueOnce([]);
      const watcher = watcherWith({ walkFiles, applyFileChange, emitChanged });
      await watcher.start(workDir, HASH);
      await vi.waitFor(() => expect(applyFileChange).toHaveBeenCalled());

      let done = false;
      const stop = watcher.stop(stopped).then(() => { done = true; });
      await pause();
      expect(done).toBe(false);

      applying.open();
      await stop;
      expect(applyFileChange).toHaveBeenCalledTimes(1);
      expect(emitChanged).toHaveBeenCalledWith({ workspaceHash: HASH, paths: [files[0]] });
    },
  );

  it('of every folder starts nothing more in one while another is still applying a file', async () => {
    const other = join(workDir, 'other');
    await mkdir(other);
    const otherFiles = [join(other, 'a.ts'), join(other, 'b.ts')];
    for (const file of otherFiles) await writeFile(file, 'export const value = 1;\n');
    const first = gate(), second = gate();
    const applyFileChange = vi.fn(async (hash: string, file: string) => {
      await (hash === HASH ? first : second).wait;
      return file;
    });
    let scanned = false;
    // Empty when each watcher starts, so their first scans find their files new.
    const walkFiles = vi.fn(async (root: string) => (scanned ? (root === workDir ? files : otherFiles) : []));
    const watcher = watcherWith({ walkFiles, applyFileChange, emitChanged: vi.fn(), maxWatchedWorkspaces: 2 });
    await watcher.start(workDir, HASH);
    await watcher.start(other, 'other');
    scanned = true;
    await vi.waitFor(() => expect(applyFileChange).toHaveBeenCalledTimes(2));

    const stop = watcher.stop();
    second.open();
    await pause();
    expect(applyFileChange).toHaveBeenCalledTimes(2);

    first.open();
    await stop;
    expect(applyFileChange).toHaveBeenCalledTimes(2);
  });

  it('applies nothing that a scan still running at the stop goes on to find', async () => {
    const scanning = gate();
    const applyFileChange = vi.fn(async (_hash: string, file: string) => file);
    const walkFiles = vi.fn(async () => { await scanning.wait; return files; }).mockResolvedValueOnce([]);
    const watcher = watcherWith({ walkFiles, applyFileChange, emitChanged: vi.fn() });
    await watcher.start(workDir, HASH);
    await vi.waitFor(() => expect(walkFiles).toHaveBeenCalledTimes(2));

    await watcher.stop(HASH);
    scanning.open();
    await pause();

    expect(applyFileChange).not.toHaveBeenCalled();
  });
});
