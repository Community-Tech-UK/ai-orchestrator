import { Injectable, inject } from '@angular/core';
import type {
  MailAttention, MailPreviewMessage, MailPreviewResult, MailRuleDraft, MailWaitView, MailWatchAction, MailWatchOverview,
} from '../../../../../shared/types/mail-watch.types';
import { presentError } from '../../../../../shared/present-error';
import { ElectronIpcService, type IpcResponse } from './electron-ipc.service';

/** How often what is on screen is read again. Some problems appear only because time has passed, so no event announces them. */
const REREAD_MS = 60_000;
/** Several changes usually arrive together. */
const SETTLE_MS = 150;

export interface MailRefresh {
  now(): Promise<void>;
  stop(): void;
}

@Injectable({ providedIn: 'root' })
export class MailWatchIpcService {
  private readonly base = inject(ElectronIpcService);

  overview(): Promise<IpcResponse<MailWatchOverview>> {
    return this.base.invoke('mail-watch:overview');
  }

  attention(): Promise<IpcResponse<MailAttention>> {
    return this.base.invoke('mail-watch:faults');
  }

  rule(watchId: string): Promise<IpcResponse<MailRuleDraft>> {
    return this.base.invoke('mail-watch:rule', { watchId });
  }

  preview(message: MailPreviewMessage): Promise<IpcResponse<MailPreviewResult>> {
    return this.base.invoke('mail-watch:preview', message);
  }

  act(action: MailWatchAction): Promise<IpcResponse> {
    return this.base.invoke('mail-watch:act', action);
  }

  sessionWaits(instanceId: string): Promise<IpcResponse<MailWaitView[]>> {
    return this.base.invoke('mail-watch:session-waits', { instanceId });
  }

  onChanged(callback: () => void): () => void {
    return this.base.on('mail-watch:changed', () => callback());
  }

  /**
   * Reads now, after each change and once a minute until stopped. An answer that arrives after a newer one, or after
   * stopping, is dropped.
   */
  keepFresh<T>(read: () => Promise<IpcResponse<T>>, apply: (response: IpcResponse<T>) => void): MailRefresh {
    let asked = 0;
    let applied = 0;
    let stopped = false;
    let soon: ReturnType<typeof setTimeout> | null = null;
    const now = async (): Promise<void> => {
      const ask = ++asked;
      const response = await read();
      if (stopped || ask < applied) return;
      applied = ask;
      apply(response);
    };
    const unsubscribe = this.onChanged(() => {
      soon ??= setTimeout(() => { soon = null; void now(); }, SETTLE_MS);
    });
    const timer = setInterval(() => void now(), REREAD_MS);
    void now();
    return {
      now,
      stop: () => {
        stopped = true;
        unsubscribe();
        clearInterval(timer);
        if (soon) clearTimeout(soon);
      },
    };
  }
}

/** Refusals from the email controls are written for James. Anything else is a fault, so it gets `fallback`. */
export function mailProblem(response: IpcResponse, fallback: string): string {
  const { error } = response;
  return error?.code === 'MAIL_WATCH_REFUSED' ? presentError({ ...error, code: 'explained' }).headline : fallback;
}
