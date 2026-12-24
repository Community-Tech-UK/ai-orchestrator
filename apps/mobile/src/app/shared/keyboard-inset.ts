import { DestroyRef, inject, signal, type Signal } from '@angular/core';

/**
 * How much of the bottom of the screen the on-screen keyboard covers, in pixels.
 * iOS draws the keyboard over the page without resizing it, so a control at the
 * bottom has to make room itself. Call in an injection context.
 */
export function injectKeyboardInset(): Signal<number> {
  const inset = signal(0);
  const viewport = window.visualViewport;
  const measure = () => {
    inset.set(viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0);
  };
  measure();
  viewport?.addEventListener('resize', measure);
  viewport?.addEventListener('scroll', measure);
  inject(DestroyRef).onDestroy(() => {
    viewport?.removeEventListener('resize', measure);
    viewport?.removeEventListener('scroll', measure);
  });
  return inset.asReadonly();
}
