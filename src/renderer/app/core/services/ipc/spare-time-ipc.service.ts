import { Injectable, inject } from '@angular/core';
import type {
  SpareTimeAccounts,
  SpareTimeConfirmResult,
  SpareTimeList,
  SpareTimeShowResult,
  SpareTimeStopResult,
  SpareTimeUnconfirmResult,
} from '@contracts/schemas/spare-time';
import { ElectronIpcService, type IpcResponse } from './electron-ipc.service';

function notInElectron<T>(): IpcResponse<T> {
  return { success: false, error: { message: 'Not in Electron' } };
}

/**
 * Thin renderer IPC wrapper for the "Spare time" section of the Plan Queue page. Every call goes through the typed
 * preload API in `src/preload/domains/spare-time.preload.ts`; the main process has already parsed each result against
 * `@contracts/schemas/spare-time`, so the types here are the shapes it checked.
 */
@Injectable({ providedIn: 'root' })
export class SpareTimeIpcService {
  private base = inject(ElectronIpcService);
  private get api() { return this.base.getApi(); }
  private get zone() { return this.base.getNgZone(); }

  /** The list from the last read of Linear when it is under 15 minutes old, otherwise from a new read. */
  async list(): Promise<IpcResponse<SpareTimeList>> {
    if (!this.api) return notInElectron();
    return (await this.api.spareTimeList()) as IpcResponse<SpareTimeList>;
  }

  /** The list from a new read of Linear. */
  async refresh(): Promise<IpcResponse<SpareTimeList>> {
    if (!this.api) return notInElectron();
    return (await this.api.spareTimeRefresh()) as IpcResponse<SpareTimeList>;
  }

  /** Reads one ticket and returns the exact text an AI would be given, with the token that confirms exactly that. */
  async show(linearId: string): Promise<IpcResponse<SpareTimeShowResult>> {
    if (!this.api) return notInElectron();
    return (await this.api.spareTimeShow({ linearId })) as IpcResponse<SpareTimeShowResult>;
  }

  async confirm(token: string): Promise<IpcResponse<SpareTimeConfirmResult>> {
    if (!this.api) return notInElectron();
    return (await this.api.spareTimeConfirm({ token })) as IpcResponse<SpareTimeConfirmResult>;
  }

  async unconfirm(linearId: string): Promise<IpcResponse<SpareTimeUnconfirmResult>> {
    if (!this.api) return notInElectron();
    return (await this.api.spareTimeUnconfirm({ linearId })) as IpcResponse<SpareTimeUnconfirmResult>;
  }

  async stop(linearId: string): Promise<IpcResponse<SpareTimeStopResult>> {
    if (!this.api) return notInElectron();
    return (await this.api.spareTimeStop({ linearId })) as IpcResponse<SpareTimeStopResult>;
  }

  /** What each account's "Use what's left before the weekly reset" switch is doing, for the Accounts page. */
  async accounts(): Promise<IpcResponse<SpareTimeAccounts>> {
    if (!this.api) return notInElectron();
    return (await this.api.spareTimeAccounts()) as IpcResponse<SpareTimeAccounts>;
  }

  /** Something in the list may have changed; the caller asks again. The event carries no ticket text. */
  onChanged(cb: () => void): () => void {
    if (!this.api) return () => { /* noop */ };
    return this.api.onSpareTimeChanged(() => {
      this.zone.run(() => cb());
    });
  }
}
