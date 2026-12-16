import { DestroyRef, Directive, effect, inject, input, signal, untracked } from '@angular/core';

const GAP_PX = 8;
const MIN_HEIGHT_PX = 80;
const MAX_HEIGHT_PX = 260;

/**
 * Pins a popup just above an anchor element, in window coordinates (LT-1344).
 *
 * The message box's panel clips its children (`overflow: hidden`), so a list drawn above the panel with
 * `position: absolute` was invisible and could not be clicked. A fixed popup is not clipped by it (the same
 * approach as the Context details popover, LT-1083). The popup spans the anchor's width, sits a small gap above
 * it, keeps its height within the room above the anchor (260 px at most), and follows the anchor when it or the
 * window resizes.
 */
@Directive({
  selector: '[appFixedAbove]',
  standalone: true,
  host: {
    '(window:resize)': 'place()',
    '[style.position]': '"fixed"',
    '[style.left.px]': 'box().left',
    '[style.width.px]': 'box().width',
    '[style.bottom.px]': 'box().bottom',
    '[style.max-height.px]': 'box().maxHeight',
  },
})
export class FixedAboveDirective {
  readonly appFixedAbove = input.required<HTMLElement | null>();
  protected readonly box = signal({ left: 0, width: 0, bottom: 0, maxHeight: 0 });
  private readonly resizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.place());

  constructor() {
    effect(() => {
      const anchor = this.appFixedAbove();
      untracked(() => {
        this.resizes?.disconnect();
        if (anchor) this.resizes?.observe(anchor);
        this.place();
      });
    });
    inject(DestroyRef).onDestroy(() => this.resizes?.disconnect());
  }

  place(): void {
    const anchor = this.appFixedAbove();
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    this.box.set({
      left: rect.left,
      width: rect.width,
      bottom: window.innerHeight - rect.top + GAP_PX,
      maxHeight: Math.max(MIN_HEIGHT_PX, Math.min(MAX_HEIGHT_PX, rect.top - 2 * GAP_PX)),
    });
  }
}
