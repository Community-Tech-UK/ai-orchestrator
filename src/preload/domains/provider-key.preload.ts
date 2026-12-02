import { IpcRenderer } from 'electron';
import { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';
import type { ProviderKeyTool } from '../../shared/types/provider-key.types';

/**
 * Renderer bridge for the long-lived Copilot and Cursor keys.
 *
 * `saveProviderKey` is the one signature that carries a key, and it only ever goes one way: nothing here returns it.
 */
export function createProviderKeyDomain(
  ipcRenderer: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string } = (p = {}) => p,
) {
  return {
    /** Check and save a pasted key. The reply is a result, never the key. */
    saveProviderKey: (tool: ProviderKeyTool, accountId: string, key: string): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PROVIDER_KEY_SAVE, withAuth({ tool, accountId, key })),

    /** Whether a key is saved for this tool and account, and when. */
    getProviderKeyStatus: (tool: ProviderKeyTool, accountId: string): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PROVIDER_KEY_STATUS, withAuth({ tool, accountId })),
  };
}
