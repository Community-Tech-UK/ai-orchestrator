/**
 * Main's copy of the window's Needs you list, kept in memory for readers that are not the window. Main never builds the
 * list itself.
 */

import type { NeedsYouMirrorEntry } from '../../shared/types/since-last-looked.types';

let mainWindow: () => object | null = () => null;
let copy: { window: object; entries: NeedsYouMirrorEntry[] } | null = null;

export function setNeedsYouMirrorWindow(provider: () => object | null): void {
  mainWindow = provider;
}

export function setNeedsYouMirror(entries: NeedsYouMirrorEntry[]): void {
  const window = mainWindow();
  copy = window ? { window, entries } : null;
}

/**
 * Null until the current main window has sent its list: a closed window's list must not answer for the next one (on a
 * Mac, Harness keeps running with no window).
 */
export function getNeedsYouMirror(): { count: number; entries: NeedsYouMirrorEntry[] } | null {
  if (!copy || mainWindow() !== copy.window) return null;
  return { count: copy.entries.length, entries: copy.entries };
}

export function _resetNeedsYouMirrorForTesting(): void {
  mainWindow = () => null;
  copy = null;
}
