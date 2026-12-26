import type { IpcRenderer } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

/**
 * Live-test app only. A normal app registers no handler for this channel, so the call
 * fails there; the capability repair runbook explains its use.
 */
export function createLiveTestMultiVerifyDomain(
  ipc: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string },
) {
  return {
    /**
     * Start (`{action: 'start', instanceId, prompt, agents?, timeoutMs?}`), read (`{action: 'result', verificationId}`)
     * or cancel (`{action: 'cancel', verificationId}`) one merge-synthesis verification panel. `start` resolves to
     * `{verificationId}`; the synthesis step writes the `multi-verify-synthesis` cost-attribution row.
     */
    liveTestMultiVerify: (
      payload:
        | { action: 'start'; instanceId: string; prompt: string; agents?: number; timeoutMs?: number }
        | { action: 'result'; verificationId: string }
        | { action: 'cancel'; verificationId: string },
    ): Promise<IpcResponse> => ipc.invoke(ch.LIVE_TEST_MULTI_VERIFY, withAuth({ ...payload })),
  };
}
