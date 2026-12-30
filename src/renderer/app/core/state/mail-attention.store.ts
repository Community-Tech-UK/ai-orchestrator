import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import type { MailAttention } from '../../../../shared/types/mail-watch.types';
import { MailWatchIpcService } from '../services/ipc/mail-watch-ipc.service';

/** Problems with email watching, and how many emails need James to place them, for the "Needs you" list. */
@Injectable({ providedIn: 'root' })
export class MailAttentionStore {
  private readonly ipc = inject(MailWatchIpcService);
  private readonly destroy = inject(DestroyRef);
  private readonly current = signal<MailAttention>({ faults: [], reviews: 0, reviewsSince: null }, {
    equal: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  private started = false;

  readonly attention = this.current.asReadonly();

  /** Safe to call more than once. A read that fails keeps the last list. */
  initialize(): void {
    if (this.started) return;
    this.started = true;
    const refresh = this.ipc.keepFresh(() => this.ipc.attention(), (response) => {
      if (response.success && response.data) this.current.set(response.data);
    });
    this.destroy.onDestroy(() => refresh.stop());
  }
}
