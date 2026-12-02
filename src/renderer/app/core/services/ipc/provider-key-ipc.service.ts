/**
 * Renderer IPC for the long-lived Copilot and Cursor keys. Mirrors the preload domain.
 *
 * `save` is the only call that carries a key, and it keeps none: the key goes to main in the call and nothing here
 * stores it, logs it or returns it.
 */

import { Injectable, inject } from '@angular/core';
import { ElectronIpcService } from './electron-ipc.service';
import type { ProviderKeySaveResult, ProviderKeyTool } from '../../../../../shared/types/provider-key.types';

/** Whether a key is saved and when. `unreadable` is set when the password vault could not be read. */
export interface ProviderKeyStatusView {
  present: boolean;
  /** Epoch ms. Present only when a key is saved. */
  savedAt?: number;
  unreadable?: true;
}

@Injectable({ providedIn: 'root' })
export class ProviderKeyIpcService {
  private base = inject(ElectronIpcService);

  private get api() {
    return this.base.getApi();
  }

  /** Never throws: a failure comes back as a refusal with words James can read. */
  async save(tool: ProviderKeyTool, accountId: string, key: string): Promise<ProviderKeySaveResult> {
    try {
      const response = await this.api?.saveProviderKey(tool, accountId, key);
      if (response?.success && response.data) return response.data as ProviderKeySaveResult;
    } catch {
      // Falls through to the fixed refusal below. The error is not repeated: it could carry the request.
    }
    return { ok: false, problem: 'save_failed', message: 'The key could not be saved. Try again.' };
  }

  /** Null when the answer could not be had at all (not a failed "no key"). */
  async status(tool: ProviderKeyTool, accountId: string): Promise<ProviderKeyStatusView | null> {
    try {
      const response = await this.api?.getProviderKeyStatus(tool, accountId);
      if (!response?.success || !response.data) return null;
      const data = response.data as { present?: boolean; savedAt?: number; problem?: string };
      return {
        present: data.present === true,
        ...(typeof data.savedAt === 'number' ? { savedAt: data.savedAt } : {}),
        ...(data.problem ? { unreadable: true as const } : {}),
      };
    } catch {
      return null;
    }
  }
}
