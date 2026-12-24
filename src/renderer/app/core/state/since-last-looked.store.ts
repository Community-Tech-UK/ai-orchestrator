import { Injectable, computed, inject, signal } from '@angular/core';
import type { SinceLastLookedSummary } from '../../../../shared/types/since-last-looked.types';
import { SinceLastLookedIpcService } from '../services/ipc/since-last-looked-ipc.service';

/** The window's copy of the "Since you last looked" summary, which main builds. */
@Injectable({ providedIn: 'root' })
export class SinceLastLookedStore {
  private readonly ipc = inject(SinceLastLookedIpcService);
  private readonly _summary = signal<SinceLastLookedSummary | null>(null);
  private readonly _markFailed = signal(false);
  // Requests can overlap, so only the newest of each kind decides what is shared.
  private latestRead = 0;
  private latestSave = 0;

  /** What the latest read returned: null before the first one and after a failed one. */
  readonly summary = this._summary.asReadonly();
  /** True when the latest save of the looked time failed, so things already seen will show again. */
  readonly markFailed = this._markFailed.asReadonly();
  readonly counts = computed(() => {
    const summary = this._summary();
    return {
      finished: summary?.finished.total ?? 0,
      other: summary ? summary.lines.length + summary.loops.length : 0,
    };
  });

  /**
   * Reads again and returns what that read got, null when it failed. A failed read drops the last summary, which may
   * hold things looked at since it was read.
   */
  async refresh(): Promise<SinceLastLookedSummary | null> {
    const read = ++this.latestRead;
    const summary = await this.ipc.get().then(
      (response) => (response.success && response.data) || null,
      () => null,
    );
    if (read === this.latestRead) this._summary.set(summary);
    return summary;
  }

  /** Marks what `summary` held as looked at (its `now`, so anything newer still shows), then reads again. */
  async markLooked(summary = this._summary()): Promise<void> {
    if (!summary) return;
    const save = ++this.latestSave;
    const saved = await this.ipc.mark(summary.now).then((response) => response.success, () => false);
    if (save === this.latestSave) this._markFailed.set(!saved);
    await this.refresh();
  }
}
