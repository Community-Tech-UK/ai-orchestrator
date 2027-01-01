import { ChangeDetectionStrategy, Component, DestroyRef, HostListener, computed, inject } from '@angular/core';
import { Router, isActive } from '@angular/router';
import { NoticeSlotService } from '../../core/notices/notice-slot.service';
import { SinceLastLookedStore } from '../../core/state/since-last-looked.store';
import { getControlSurface } from '../control-surface/control-surface-nav';

const PAGE_PATH = getControlSurface('since-last-looked').path;

/**
 * The one line saying things happened since James last looked; the page it opens holds the detail. It reads when the
 * window starts and when it comes back to the front, never on a timer, so it interrupts nothing.
 */
@Component({
  selector: 'app-since-last-looked-row',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (slot()) {
    <aside class="since-row" role="status" aria-live="polite">
      <span class="since-row__line">Since you last looked: {{ parts() }}.</span>
      <button type="button" (click)="open()">See what happened</button>
      <button type="button" aria-label="Dismiss since you last looked" (click)="store.markLooked()">Dismiss</button>
    </aside>
  }`,
  styleUrl: './since-last-looked-row.component.scss',
})
export class SinceLastLookedRowComponent {
  protected readonly store = inject(SinceLastLookedStore);
  private readonly router = inject(Router);

  /** The page is the page however it was reached: parameters, a query or a fragment do not make it another. */
  private readonly onPage = isActive(PAGE_PATH, this.router,
    { paths: 'exact', matrixParams: 'ignored', queryParams: 'ignored', fragment: 'ignored' });

  protected readonly parts = computed(() => {
    const { finished, other } = this.store.counts();
    return [
      finished > 0 ? `${finished} finished` : null,
      other > 0 ? `${other} other ${other === 1 ? 'thing' : 'things'}` : null,
    ].filter(Boolean).join(', ');
  });

  protected readonly slot = inject(NoticeSlotService).register('since-last-looked',
    computed(() => !this.onPage() && this.parts() !== ''), inject(DestroyRef));

  constructor() {
    this.read();
  }

  @HostListener('window:focus')
  protected read(): void {
    void this.store.refresh();
  }

  protected open(): void {
    void this.router.navigateByUrl(PAGE_PATH);
  }
}
