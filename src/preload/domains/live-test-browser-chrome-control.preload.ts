import type { IpcRenderer } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

/**
 * Live-test app only. A normal app registers no handler for this channel, so the call fails there; the capability
 * repair runbook explains its use.
 */
export function createLiveTestBrowserChromeControlDomain(
  ipc: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string },
) {
  return {
    /**
     * In a disposable worker's own test browser: close one loopback fixture tab inside Chrome
     * (`{action: 'close-tab', profileId, targetId}`), or stop the extension's service worker
     * (`{action: 'stop-service-worker', nodeId}`; it restarts by itself within about 30 seconds), or type a fixed
     * non-secret stand-in into one field of a loopback fixture tab as a protected write
     * (`{action: 'stand-in-fill', profileId, targetId, selector}`), or drive a browser access recovery of a protected
     * fixture tab: `{action: 'recovery-request', profileId, targetId}` asks for one as the session holding the tab,
     * `{action: 'recovery-poll', profileId, targetId, requestId}` reads its outcome (also after Stop), and
     * `{action: 'sample-read', profileId, targetId}` tries one fixed deep read (console messages) and reports only readable or refused.
     * Never decides a request and never returns page content.
     */
    liveTestBrowserChromeControl: (
      payload:
        | { action: 'close-tab'; profileId: string; targetId: string }
        | { action: 'stop-service-worker'; nodeId: string }
        | { action: 'stand-in-fill'; profileId: string; targetId: string; selector: string }
        | { action: 'recovery-request'; profileId: string; targetId: string }
        | { action: 'recovery-poll'; profileId: string; targetId: string; requestId: string }
        | { action: 'sample-read'; profileId: string; targetId: string },
    ): Promise<IpcResponse> => ipc.invoke(ch.LIVE_TEST_BROWSER_CHROME_CONTROL, withAuth({ ...payload })),
  };
}
