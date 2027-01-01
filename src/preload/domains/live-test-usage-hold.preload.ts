import type { IpcRenderer } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

/**
 * Live-test app only. A normal app registers no handler for this channel, so the call
 * fails there; the capability repair runbook explains its use.
 */
export function createLiveTestUsageHoldDomain(
  ipc: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string },
) {
  return {
    /**
     * Arm (`{action: 'arm', instanceId, timeoutMs?}`) a hold on an owned Claude session's next successful turn, read
     * it (`{action: 'status', holdId}`), book it once the session's effort has changed (`{action: 'release', holdId}`)
     * or give up (`{action: 'cancel', holdId}`). Each resolves to the hold's state, times, and the effort and
     * provider session captured for the held turn.
     */
    liveTestUsageHold: (
      payload:
        | { action: 'arm'; instanceId: string; timeoutMs?: number }
        | { action: 'status' | 'release' | 'cancel'; holdId: string },
    ): Promise<IpcResponse> => ipc.invoke(ch.LIVE_TEST_USAGE_HOLD, withAuth({ ...payload })),
  };
}
