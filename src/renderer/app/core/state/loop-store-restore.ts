import type { LoopStatePayload } from '@contracts/schemas/loop';
import type { LoopIpcService } from '../services/ipc/loop-ipc.service';
import { isActiveLoopStatePayload } from './loop-state-status';

/**
 * The newest run of a chat that was saved as paused, as main hands it back.
 * Main puts the run back in the coordinator (still paused) before answering,
 * so the returned state can be shown and controlled. Null when the chat has no
 * paused run or main could not hand it back.
 */
export async function loadPausedLoopState(
  ipc: Pick<LoopIpcService, 'listRunsForChat' | 'getState'>,
  chatId: string,
): Promise<LoopStatePayload | null> {
  const runs = await ipc.listRunsForChat(chatId, 5);
  const paused = runs.success ? runs.data?.runs.find((run) => run.status === 'paused') : undefined;
  if (!paused) return null;
  const state = (await ipc.getState(paused.id)).data?.state;
  return state && isActiveLoopStatePayload(state) ? state : null;
}
