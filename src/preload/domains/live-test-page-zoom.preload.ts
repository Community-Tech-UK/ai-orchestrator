import type { IpcRenderer } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

/**
 * Live-test app only. A normal app registers no handler for this channel, so the call
 * fails there; the capability repair runbook explains its use.
 */
export function createLiveTestPageZoomDomain(
  ipc: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string },
) {
  return {
    /**
     * Set (`{action: 'set', factor}`, 0.25 to 5), read (`{action: 'get'}`) or restore to 100%
     * (`{action: 'reset'}`) the main window's real page zoom. Resolves to `{zoomFactor, zoomLevel}`.
     */
    liveTestPageZoom: (payload: { action: 'set'; factor: number } | { action: 'get' } | { action: 'reset' }): Promise<IpcResponse> =>
      ipc.invoke(ch.LIVE_TEST_PAGE_ZOOM, withAuth({ ...payload })),
  };
}
