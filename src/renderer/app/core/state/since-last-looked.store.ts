import { Injectable, computed, inject, signal } from '@angular/core';
import type { SinceLastLookedSummary } from '../../../../shared/types/since-last-looked.types';
import { SinceLastLookedIpcService } from '../services/ipc/since-last-looked-ipc.service';

/** The window's copy of the "Since you last looked" summary, which main builds. */
@Injectable({ providedIn: 'root' })
export class SinceLastLookedStore {
  private readonly ipc = inject(SinceLastLookedIpcService);
  private readonly _summary = signal<SinceLastLookedSummary | null>(null);

  /** Null until the first successful read. */
  readonly summary = this._summary.asReadonly();
  readonly counts = computed(() => {
    const summary = this._summary();
    return {
      finished: summary?.finished.total ?? 0,
      other: summary ? summary.lines.length + summary.loops.length : 0,
    };
  });

  /** A failed read keeps the last summary; main logs the failure. */
  async refresh(): Promise<void> {
    const response = await this.ipc.get();
    if (response.success && response.data) this._summary.set(response.data);
  }

  /** Marks what the summary held as looked at (its `now`, so anything newer still shows), then reads again. */
  async markLooked(): Promise<void> {
    const summary = this._summary();
    if (!summary) return;
    await this.ipc.mark(summary.now);
    await this.refresh();
  }
}
