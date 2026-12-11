import type { IpcRenderer } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

/**
 * Live-test app only. A normal app registers no handler for this channel, so the
 * call fails there; the live-test copy's runbook explains its use.
 */
export function createLiveTestBrowserDomain(
  ipc: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string },
) {
  return {
    /**
     * Cut a test-owned worker relay while the next browser.press_key on one fixture tab is in flight.
     * `arm` ({profileId, targetId, delayMs?}) sets a one-shot plan, `status` reads it, `disarm` cancels it.
     */
    liveTestBrowserPressInterruption: (
      payload: { action: 'arm'; profileId: string; targetId: string; delayMs?: number }
        | { action: 'status' | 'disarm' },
    ): Promise<IpcResponse> => ipc.invoke(ch.BROWSER_LIVE_TEST_PRESS_INTERRUPTION, withAuth(payload)),
  };
}
