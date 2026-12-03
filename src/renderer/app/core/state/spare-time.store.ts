import { Injectable, inject, signal } from '@angular/core';
import type {
  SpareTimeConfirmResult,
  SpareTimeList,
  SpareTimeShowResult,
} from '@contracts/schemas/spare-time';
import type { IpcResponse } from '../services/ipc/electron-ipc.service';
import { SpareTimeIpcService } from '../services/ipc/spare-time-ipc.service';
import { presentError } from '../../../../shared/present-error';

/** Why a call did not go through: the main process's own words, or the transport's. */
const failureReason = (res: IpcResponse<unknown>, fallback: string): string => presentError(res.error).rawDetail || fallback;

/**
 * Signal store for the "Spare time" section of the Plan Queue page. It holds the list Harness last returned and keeps
 * it current from the `spare-time:changed` push. The text of a ticket is other people's text: the list carries titles
 * and a done row's result, and the brief passes through `show` to the caller and is kept nowhere here.
 */
@Injectable({ providedIn: 'root' })
export class SpareTimeStore {
  private ipc = inject(SpareTimeIpcService);

  private listSignal = signal<SpareTimeList | null>(null);
  private loadingSignal = signal(false);
  private errorSignal = signal<string | null>(null);
  private wired = false;
  /** Only the newest request may write: a slow reply to an older one is dropped. */
  private requestCount = 0;

  /** The last list the main process returned. Kept when a later read fails, with the failure in `error`. */
  readonly list = this.listSignal.asReadonly();
  readonly isLoading = this.loadingSignal.asReadonly();
  /** Why the last read failed, in the main process's words; null when it worked. */
  readonly error = this.errorSignal.asReadonly();

  /** Reads the list once for a section that is on screen; the push keeps it current afterwards. */
  ensureLoaded(): void {
    if (!this.wired) {
      this.wired = true;
      this.ipc.onChanged(() => void this.load());
    }
    if (this.listSignal() === null && !this.loadingSignal()) void this.load();
  }

  /** `refresh` reads Linear again; without it a read under 15 minutes old is reused. */
  async load(refresh = false): Promise<void> {
    const request = ++this.requestCount;
    this.loadingSignal.set(true);
    try {
      const res = refresh ? await this.ipc.refresh() : await this.ipc.list();
      if (request !== this.requestCount) return;
      if (res.success && res.data) {
        this.listSignal.set(res.data);
        this.errorSignal.set(null);
      } else {
        this.errorSignal.set(failureReason(res, 'Harness could not read the Spare time list.'));
      }
    } finally {
      if (request === this.requestCount) this.loadingSignal.set(false);
    }
  }

  async show(linearId: string): Promise<SpareTimeShowResult> {
    const res = await this.ipc.show(linearId);
    return res.success && res.data ? res.data : { kind: 'refused', reason: failureReason(res, 'Harness could not read this ticket.') };
  }

  /** The list changes through the push after a confirmation; a refusal leaves it as it was. */
  async confirm(token: string): Promise<SpareTimeConfirmResult> {
    const res = await this.ipc.confirm(token);
    return res.success && res.data ? res.data : { kind: 'refused', reason: failureReason(res, 'Harness could not confirm this ticket.') };
  }

  /** Null when the confirmation was taken back; otherwise the reason it was not. A refusal reads the list again. */
  async unconfirm(linearId: string): Promise<string | null> {
    const res = await this.ipc.unconfirm(linearId);
    if (res.success && res.data?.kind === 'taken-back') return null;
    void this.load();
    return res.success && res.data?.kind === 'refused' ? res.data.reason : failureReason(res, 'Harness could not take this back.');
  }

  /** Null when the job is stopping; otherwise the reason it was not. A refusal reads the list again. */
  async stop(linearId: string): Promise<string | null> {
    const res = await this.ipc.stop(linearId);
    if (res.success && res.data?.kind === 'stopping') return null;
    void this.load();
    return res.success && res.data?.kind === 'refused' ? res.data.reason : failureReason(res, 'Harness could not stop this job.');
  }
}
