import { DestroyRef, Directive, inject, output } from '@angular/core';
import { isOpenableHref, linkTarget, type LinkTarget } from './link-target';

export interface HeldLink extends LinkTarget {
  element: HTMLAnchorElement;
}

/** Just under the half second at which iOS starts its own long-press gestures. */
const HOLD_MS = 450;
const MOVE_TOLERANCE_PX = 10;

/**
 * Emits the link a finger is held on, anywhere inside the host. A tap still
 * opens a web link; a link the phone cannot open, such as a file on the
 * computer, emits on a tap as well. Attach to the transcript scroll container.
 */
@Directive({
  selector: '[appLinkHold]',
  standalone: true,
  host: {
    '(pointerdown)': 'onPointerDown($event)',
    '(pointermove)': 'onPointerMove($event)',
    '(pointerup)': 'cancelHold()',
    '(pointercancel)': 'cancelHold()',
    '(scroll)': 'cancelHold()',
    '(touchend)': 'onTouchEnd($event)',
    '(click)': 'onClick($event)',
  },
})
export class LinkHoldDirective {
  readonly linkHeld = output<HeldLink>();

  private timer: ReturnType<typeof setTimeout> | undefined;
  private start = { x: 0, y: 0 };
  private held = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.cancelHold());
  }

  protected onPointerDown(event: PointerEvent): void {
    this.cancelHold();
    this.held = false;
    // A second finger means a pinch. A mouse or trackpad keeps its own menu.
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    const link = heldLink(event);
    if (!link) return;
    this.start = { x: event.clientX, y: event.clientY };
    this.timer = setTimeout(() => {
      // New output can replace the message while the finger is down.
      if (!link.element.isConnected) return;
      this.held = true;
      this.linkHeld.emit(link);
    }, HOLD_MS);
  }

  protected onPointerMove(event: PointerEvent): void {
    if (Math.hypot(event.clientX - this.start.x, event.clientY - this.start.y) > MOVE_TOLERANCE_PX) this.cancelHold();
  }

  protected cancelHold(): void {
    clearTimeout(this.timer);
  }

  /** Lifting the finger must not also click the link, or the sheet now covering it. */
  protected onTouchEnd(event: Event): void {
    if (!this.held) return;
    this.held = false;
    event.preventDefault();
  }

  protected onClick(event: Event): void {
    const element = linkElement(event);
    if (!element || isOpenableHref(element.getAttribute('href') ?? '')) return;
    // Following it, even a bare #heading, would reload the app at its first page.
    event.preventDefault();
    const link = heldLink(event);
    if (link) this.linkHeld.emit(link);
  }
}

function linkElement(event: Event): HTMLAnchorElement | null {
  return event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
}

function heldLink(event: Event): HeldLink | null {
  const element = linkElement(event);
  if (!element) return null;
  const target = linkTarget(element.getAttribute('href') ?? '');
  return target && { ...target, element };
}
