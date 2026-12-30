import type { IpcRenderer } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

export function createMailWatchDomain(ipc: IpcRenderer, ch: typeof IPC_CHANNELS) {
  return {
    mailWatchOverview: (): Promise<IpcResponse> => ipc.invoke(ch.MAIL_WATCH_OVERVIEW),
    mailWatchFaults: (): Promise<IpcResponse> => ipc.invoke(ch.MAIL_WATCH_FAULTS),
    mailWatchRule: (payload: { watchId: string }): Promise<IpcResponse> => ipc.invoke(ch.MAIL_WATCH_RULE, payload),
    mailWatchPreview: (payload: unknown): Promise<IpcResponse> => ipc.invoke(ch.MAIL_WATCH_PREVIEW, payload),
    mailWatchAct: (payload: unknown): Promise<IpcResponse> => ipc.invoke(ch.MAIL_WATCH_ACT, payload),
    mailWatchSessionWaits: (payload: { instanceId: string }): Promise<IpcResponse> => ipc.invoke(ch.MAIL_WATCH_SESSION_WAITS, payload),
    onMailWatchChanged: (callback: () => void): (() => void) => {
      const handler = () => callback();
      ipc.on(ch.MAIL_WATCH_CHANGED, handler);
      return () => ipc.removeListener(ch.MAIL_WATCH_CHANGED, handler);
    },
  };
}
