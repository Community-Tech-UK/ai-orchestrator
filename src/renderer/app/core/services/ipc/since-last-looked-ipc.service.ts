import { Injectable, inject } from '@angular/core';
import type { NeedsYouMirrorEntry, SinceLastLookedSummary } from '../../../../../shared/types/since-last-looked.types';
import { ElectronIpcService, type IpcResponse } from './electron-ipc.service';

function notInElectron<T>(): IpcResponse<T> {
  return { success: false, error: { message: 'Not in Electron' } };
}

/** Thin renderer IPC wrapper over `src/preload/domains/since-last-looked.preload.ts`. */
@Injectable({ providedIn: 'root' })
export class SinceLastLookedIpcService {
  private base = inject(ElectronIpcService);
  private get api() { return this.base.getApi(); }

  async get(): Promise<IpcResponse<SinceLastLookedSummary>> {
    if (!this.api) return notInElectron();
    return (await this.api.sinceLastLookedGet()) as IpcResponse<SinceLastLookedSummary>;
  }

  /** Moves the time James last looked forward to `at`. */
  async mark(at: number): Promise<IpcResponse> {
    if (!this.api) return notInElectron();
    return this.api.sinceLastLookedMark(at);
  }

  /** Hands main its copy of the window's Needs you list. */
  async setNeedsYou(entries: NeedsYouMirrorEntry[]): Promise<IpcResponse> {
    if (!this.api) return notInElectron();
    return this.api.sinceLastLookedSetNeedsYou(entries);
  }
}
