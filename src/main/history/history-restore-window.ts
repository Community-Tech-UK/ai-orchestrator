import { getLogger } from '../logging/logger';
import { getMainProcessStallProfiler } from '../runtime/main-process-stall-profiler';

// The coordinator's name: it logs the matching "History restore complete".
const logger = getLogger('HistoryRestoreCoordinator');

/**
 * Runs one restore with a main-process profile recording, and logs when it
 * starts and if it fails. Restores and the restored chats' first turns are where
 * start-up freezes show up, and a profile must already be running to see one.
 * The started, failed and complete lines bound the restore live check's window
 * (LT-1415).
 */
export async function runInRestoreWindow<T>(entryId: string, restore: () => Promise<T>): Promise<T> {
  logger.info('History restore started', { entryId });
  const stallProfiler = getMainProcessStallProfiler();
  void stallProfiler?.noteHistoryRestoreStarted();
  try {
    return await restore();
  } catch (error) {
    logger.info('History restore failed', {
      entryId,
      code: (error as { code?: unknown } | null)?.code,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    void stallProfiler?.noteHistoryRestoreFinished();
  }
}
