import { Injectable, inject, signal } from '@angular/core';
import type {
  SpareAccountStatusView,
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
 * Signal store for the "Spare time" section of the Plan Queue page and the status lines on the Accounts page. It holds
 * the list and the account statuses Harness last returned and keeps them current from the `spare-time:changed` push. The text of a ticket is other people's text: the list carries titles
 * and a done row's result, and the brief passes through `show` to the caller and is kept nowhere here.
 */
@Injectable({ providedIn: 'root' })
export class SpareTimeStore {
  private ipc = inject(SpareTimeIpcService);

  private listSignal = signal<SpareTimeList | null>(null);
  private loadingSignal = signal(false);
  private errorSignal = signal<string | null>(null);
  private accountsSignal = signal<readonly SpareAccountStatusView[] | null>(null);
  private accountsErrorSignal = signal<string | null>(null);
  private wired = false;
  private listWanted = false;
  private accountsWanted = false;
  /** Only the newest request may write: a slow reply to an older one is dropped. */
  private requestCount = 0;
  private accountsRequestCount = 0;
  private accountsReading = false;

  /** The last list the main process returned. Kept when a later read fails, with the failure in `error`. */
  readonly list = this.listSignal.asReadonly();
  readonly isLoading = this.loadingSignal.asReadonly();
  /** Why the last read failed, in the main process's words; null when it worked. */
  readonly error = this.errorSignal.asReadonly();
  /** One status per account Harness knows about; null until the first read. Kept when a later read fails. */
  readonly accounts = this.accountsSignal.asReadonly();
  /** Why the last read of the statuses failed, in the main process's words; null when it worked. */
  readonly accountsError = this.accountsErrorSignal.asReadonly();

  /** Reads the list once for a section that is on screen; the push keeps it current afterwards. */
  ensureLoaded(): void {
    this.listWanted = true;
    this.wire();
    if (this.listSignal() === null && !this.loadingSignal()) void this.load();
  }

  /** Reads the account statuses once for the Accounts page; the push keeps them current afterwards. */
  ensureAccountsLoaded(): void {
    this.accountsWanted = true;
    this.wire();
    if (this.accountsSignal() === null && !this.accountsReading) void this.loadAccounts();
  }

  private wire(): void {
    if (this.wired) return;
    this.wired = true;
    this.ipc.onChanged(() => {
      if (this.listWanted) void this.load();
      if (this.accountsWanted) void this.loadAccounts();
    });
  }

  async loadAccounts(): Promise<void> {
    const request = ++this.accountsRequestCount;
    this.accountsReading = true;
    try {
      const res = await this.ipc.accounts();
      if (request !== this.accountsRequestCount) return;
      if (res.success && res.data) {
        this.accountsSignal.set(res.data.accounts);
        this.accountsErrorSignal.set(null);
      } else {
        this.accountsErrorSignal.set(failureReason(res, 'Harness could not read the Spare time status.'));
      }
    } catch (error) {
      // A rejected request (the bridge itself failed) is a failed read like any other: say so and allow a retry.
      if (request === this.accountsRequestCount) {
        this.accountsErrorSignal.set(presentError(error).rawDetail || 'Harness could not read the Spare time status.');
      }
    } finally {
      if (request === this.accountsRequestCount) this.accountsReading = false;
    }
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
