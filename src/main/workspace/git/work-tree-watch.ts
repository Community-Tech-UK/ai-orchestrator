import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../../logging/logger';

const logger = getLogger('GitStatusWatcher');

export interface WorkTreeWatcher {
  close: () => void | Promise<void>;
}

export type WorkTreeWatchFactory = (
  repoPath: string,
  onChange: (changedPath: string) => void,
  /** The watch has stopped for good. */
  onStopped: () => void,
) => WorkTreeWatcher | null;

/** One native recursive watch over a repo's files. Null when it cannot be opened. */
export function createNativeWorkTreeWatcher(
  repoPath: string,
  onChange: (changedPath: string) => void,
  onStopped: () => void,
): WorkTreeWatcher | null {
  try {
    const watcher = fs.watch(
      repoPath,
      { recursive: true, persistent: true },
      (_eventType, filename) => {
        const changedPath = filename
          ? path.resolve(repoPath, filename.toString())
          : repoPath;
        onChange(changedPath);
      },
    );

    watcher.on('error', err => {
      logger.warn('worktree watcher error', { repoPath, error: err instanceof Error ? err.message : String(err) });
      watcher.close();
      onStopped();
    });

    return { close: () => watcher.close() };
  } catch (err) {
    logger.warn('worktree watcher unavailable', {
      repoPath,
      platform: process.platform,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
