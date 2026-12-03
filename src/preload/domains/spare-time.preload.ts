import type { IpcRenderer, IpcRendererEvent } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

export function createSpareTimeDomain(ipc: IpcRenderer, ch: typeof IPC_CHANNELS) {
  return {
    spareTimeList: (): Promise<IpcResponse> => ipc.invoke(ch.SPARE_TIME_LIST, {}),
    spareTimeRefresh: (): Promise<IpcResponse> => ipc.invoke(ch.SPARE_TIME_REFRESH, {}),
    spareTimeShow: (payload: { linearId: string }): Promise<IpcResponse> => ipc.invoke(ch.SPARE_TIME_SHOW, payload),
    spareTimeConfirm: (payload: { token: string }): Promise<IpcResponse> => ipc.invoke(ch.SPARE_TIME_CONFIRM, payload),
    spareTimeUnconfirm: (payload: { linearId: string }): Promise<IpcResponse> => ipc.invoke(ch.SPARE_TIME_UNCONFIRM, payload),
    spareTimeStop: (payload: { linearId: string }): Promise<IpcResponse> => ipc.invoke(ch.SPARE_TIME_STOP, payload),
    spareTimeAccounts: (): Promise<IpcResponse> => ipc.invoke(ch.SPARE_TIME_ACCOUNTS, {}),
    onSpareTimeChanged: (callback: (payload: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: unknown) => callback(payload);
      ipc.on(ch.SPARE_TIME_CHANGED, handler);
      return () => ipc.removeListener(ch.SPARE_TIME_CHANGED, handler);
    },
  };
}
