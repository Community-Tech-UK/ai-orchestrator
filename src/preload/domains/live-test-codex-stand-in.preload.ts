import type { IpcRenderer } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

/**
 * Live-test app only. A normal app registers no handler for this channel, so the call
 * fails there; the capability repair runbook explains its use.
 */
export function createLiveTestCodexStandInDomain(
  ipc: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string },
) {
  return {
    /**
     * Start (`{action: 'start', dropStreams?}`, 0 to 10, default 1), read (`{action: 'status', instanceId}`) or remove
     * (`{action: 'remove', instanceId}`) a disposable Codex session whose model provider is a loopback stand-in that cuts
     * the first `dropStreams` response streams so Codex retries natively. `start` resolves to `{instanceId, port}`,
     * `status` to `{port, requests, dropped, completed, refusalArmed, sendAttempts, refused, sessionPresent}`.
     * `refuseFirstSend: true` also makes the session turn its first typed send away once, before Codex accepts it, with a
     * refusal Harness knows is safe to replay; the renderer's retry of that same message is then accepted natively.
     * `todoList: true` makes Codex record a fixed three-step to-do list (step 2 active) in the first answered turn.
     */
    liveTestCodexStandIn: (
      payload:
        | { action: 'start'; dropStreams?: number; refuseFirstSend?: boolean; todoList?: boolean }
        | { action: 'status'; instanceId: string }
        | { action: 'remove'; instanceId: string },
    ): Promise<IpcResponse> => ipc.invoke(ch.LIVE_TEST_CODEX_STAND_IN, withAuth({ ...payload })),
  };
}
