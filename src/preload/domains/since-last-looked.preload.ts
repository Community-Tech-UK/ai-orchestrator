import type { IpcRenderer } from 'electron';
import type { NeedsYouMirrorEntry } from '../../shared/types/since-last-looked.types';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

export function createSinceLastLookedDomain(ipcRenderer: IpcRenderer, ch: typeof IPC_CHANNELS) {
  return {
    sinceLastLookedGet: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.SINCE_LAST_LOOKED_GET),
    sinceLastLookedMark: (at: number): Promise<IpcResponse> => ipcRenderer.invoke(ch.SINCE_LAST_LOOKED_MARK, { at }),
    sinceLastLookedSetNeedsYou: (entries: NeedsYouMirrorEntry[]): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.SINCE_LAST_LOOKED_SET_NEEDS_YOU, { entries }),
  };
}
