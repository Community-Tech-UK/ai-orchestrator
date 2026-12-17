import type { LoopCoordinator } from './loop-coordinator';
import type { LoopStore } from './loop-store';
import { restoreInFlight } from './loop-resume';

/** Close persisted recovery metadata only after live cancellation has declined. */
export async function cancelLoopOrCloseStoredRun(
  loopRunId: string,
  coordinator: Pick<LoopCoordinator, 'cancelLoop' | 'getLoop'>,
  store: Pick<LoopStore, 'closeStoredRun'>,
): Promise<boolean> {
  if (await coordinator.cancelLoop(loopRunId)) return true;
  const restoring = restoreInFlight(coordinator, loopRunId);
  if (restoring) {
    // A read is putting the saved run back, and would register it as paused after the row was closed. Cancel it live.
    // A restore that fails leaves nothing to cancel, and its own caller reports the error.
    await restoring.catch(() => undefined);
    if (await coordinator.cancelLoop(loopRunId)) return true;
  }
  if (coordinator.getLoop(loopRunId)) return false;
  return store.closeStoredRun(loopRunId);
}
