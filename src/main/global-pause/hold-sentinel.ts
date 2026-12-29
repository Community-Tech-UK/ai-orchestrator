import { existsSync, watch } from 'node:fs';
import { join } from 'node:path';
import { getFileWatchRevival } from '../util/file-watch-revival';

const SENTINEL_NAME = 'hold-new-work';

/** Runs `hold` whenever the data folder holds a `hold-new-work` file, now or later. Returns a function that stops it. */
export function watchHoldSentinel(dataFolder: string, hold: () => void): () => void {
  const engage = (): void => { if (existsSync(join(dataFolder, SENTINEL_NAME))) hold(); };
  engage();
  const watcher = watch(dataFolder, (_event, filename) => { if (filename?.toString() === SENTINEL_NAME) engage(); });
  watcher.unref();
  // A file added while folder watches were quiet was never announced.
  const stopRevivalCheck = getFileWatchRevival().onRevived(engage);
  return () => { watcher.close(); stopRevivalCheck(); };
}
