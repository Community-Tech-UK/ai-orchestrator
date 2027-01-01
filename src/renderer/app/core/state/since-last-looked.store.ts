import { Injectable, computed, inject, signal } from '@angular/core';
import type { SinceLastLookedSummary } from '../../../../shared/types/since-last-looked.types';
import { SinceLastLookedIpcService } from '../services/ipc/since-last-looked-ipc.service';

/**
 * The "Since you last looked" summary, which main builds. The copy shared here is what the notice row shows, so only
 * the row's own reads fill it: the row must not appear while Harness stays in front.
 */
@Injectable({ providedIn: 'root' })
export class SinceLastLookedStore {
  private readonly ipc = inject(SinceLastLookedIpcService);
  private readonly _summary = signal<SinceLastLookedSummary | null>(null);
  private readonly _markFailed = signal(false);
  // Requests can overlap, so only the newest of each kind decides what is shared.
  private latestRefresh = 0;
  private latestSave = 0;

  /** What the latest refresh returned: null before the first one, after a failed one and once looked at. */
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

  /** Asks main what happened, for the caller alone. Null when that fails. */
  read(): Promise<SinceLastLookedSummary | null> {
    return this.ipc.get().then(
      (response) => (response.success && response.data) || null,
      () => null,
    );
  }

  /**
   * Reads for the notice row. A failed read drops the last summary, which may hold things looked at since it was
   * read.
   */
  async refresh(): Promise<void> {
    const refresh = ++this.latestRefresh;
    const summary = await this.read();
    if (refresh === this.latestRefresh) this._summary.set(summary);
  }

  /** Empties the notice row until its next read. One already on its way is not shared, as it may be out of date. */
  clear(): void {
    this.latestRefresh++;
    this._summary.set(null);
  }

  /**
   * Marks what `summary` held as looked at (its `now`, so anything newer still shows at the next read). Nothing is
   * read here: the shared copy goes, and the next refresh fills it again.
   */
  async markLooked(summary = this._summary()): Promise<void> {
    if (!summary) return;
    const save = ++this.latestSave;
    this.clear();
    const saved = await this.ipc.mark(summary.now).then((response) => response.success, () => false);
    if (save === this.latestSave) this._markFailed.set(!saved);
  }
}
