/**
 * Archive IPC Service - Session archive operations
 *
 * Calls the typed preload methods directly. Their arguments are positional and
 * each builds its own channel payload, so routing a ready-made payload object
 * through the generic channel invoke wrapped it twice and every call failed
 * validation (the Archive page listed nothing, LT-1359).
 */
import { Injectable, inject } from '@angular/core';
import { ElectronIpcService, IpcResponse } from './electron-ipc.service';

const NOT_IN_ELECTRON: IpcResponse = { success: false, error: { message: 'Not in Electron' } };

@Injectable({ providedIn: 'root' })
export class ArchiveIpcService {
  private base = inject(ElectronIpcService);

  private get api() {
    return this.base.getApi();
  }

  /**
   * List archives with optional filters
   */
  async archiveList(filter?: {
    tags?: string[];
    startDate?: number;
    endDate?: number;
  }): Promise<IpcResponse> {
    return this.api ? this.api.archiveList(filter) : NOT_IN_ELECTRON;
  }

  /**
   * Delete an archive entry
   */
  async archiveDelete(archiveId: string): Promise<IpcResponse> {
    return this.api ? this.api.archiveDelete(archiveId) : NOT_IN_ELECTRON;
  }

  /**
   * Replace an archive entry's tags
   */
  async archiveUpdateTags(archiveId: string, tags: string[]): Promise<IpcResponse> {
    return this.api ? this.api.archiveUpdateTags(archiveId, tags) : NOT_IN_ELECTRON;
  }
}
