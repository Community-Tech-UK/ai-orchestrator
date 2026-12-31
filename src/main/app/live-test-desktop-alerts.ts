/**
 * Live-test copies only: records the desktop notifications Harness shows and the taskbar overlay it sets, and lets a
 * live test click a notification. Neither Windows nor Electron offers a read-back an agent can reach, and a test copy
 * is driven through its page only, so without this every check of an alert's wording or click needed a person.
 *
 * It wraps `Notification.prototype.show` and `BrowserWindow.prototype.setOverlayIcon` once, for the whole app, so every
 * caller is seen without changing any of them. A click is the notification's own `click` event, so it runs the handler
 * the app attached. What it cannot show is the toast or the taskbar on screen; `outcome: 'shown'` means the operating
 * system accepted the notification. Everything is held in memory and ends with the copy.
 */

import { randomUUID } from 'node:crypto';
import { BrowserWindow, Notification, type NativeImage } from 'electron';

export interface LiveTestNotification {
  id: string;
  title: string;
  body: string;
  silent: boolean;
  /** Whether the app attached a click action. */
  clickable: boolean;
  /** `requested` until the operating system answers. */
  outcome: 'requested' | 'shown' | 'failed';
  error: string | null;
  at: number;
}

export interface LiveTestOverlayChange {
  /** The accessible description; empty when the overlay was cleared. */
  description: string;
  icon: boolean;
  at: number;
}

const KEEP = 50;
const alerts: { record: LiveTestNotification; source: Notification }[] = [];
const overlays: LiveTestOverlayChange[] = [];
let installed: (() => void) | null = null;

function keep<T>(list: T[], entry: T): void {
  list.push(entry);
  if (list.length > KEEP) list.shift();
}

/** Call only in a live-test copy; a second call does nothing. */
export function installLiveTestDesktopAlertRecorder(now: () => number = Date.now): void {
  if (installed) return;

  const notification = Notification.prototype;
  const show = notification.show;
  notification.show = function (this: Notification): void {
    const record: LiveTestNotification = {
      id: randomUUID(),
      title: this.title,
      body: this.body,
      silent: this.silent,
      clickable: this.listenerCount('click') > 0,
      outcome: 'requested',
      error: null,
      at: now(),
    };
    this.once('show', () => { record.outcome = 'shown'; });
    this.once('failed', (_event: unknown, error: string) => { record.outcome = 'failed'; record.error = error; });
    keep(alerts, { record, source: this });
    show.call(this);
  };

  // Electron defines the overlay only where there is one to set (Windows).
  const window = BrowserWindow.prototype;
  const setOverlayIcon = window.setOverlayIcon;
  if (setOverlayIcon) {
    window.setOverlayIcon = function (this: BrowserWindow, overlay: NativeImage | null, description: string): void {
      setOverlayIcon.call(this, overlay, description);
      // The badge is re-applied on every focus change; only a change is worth a line.
      const last = overlays.at(-1);
      if (last?.description === description && last.icon === (overlay !== null)) return;
      keep(overlays, { description, icon: overlay !== null, at: now() });
    };
  }

  installed = () => {
    notification.show = show;
    if (setOverlayIcon) window.setOverlayIcon = setOverlayIcon;
  };
}

/** Oldest first. */
export function liveTestNotifications(): LiveTestNotification[] {
  return alerts.map(({ record }) => ({ ...record }));
}

/** Each change of the taskbar overlay, oldest first: the last one is what Harness has set now. */
export function liveTestOverlayChanges(): LiveTestOverlayChange[] {
  return overlays.map((change) => ({ ...change }));
}

/** Runs the notification's own click action. Throws when there is no such notification or it has no action. */
export function clickLiveTestNotification(id: string): void {
  const alert = alerts.find(({ record }) => record.id === id);
  if (!alert) throw new Error('No notification with that id is recorded in this copy.');
  if (!alert.record.clickable) throw new Error('That notification has no click action.');
  alert.source.emit('click', {});
}

export function _resetLiveTestDesktopAlertsForTesting(): void {
  installed?.();
  installed = null;
  alerts.length = 0;
  overlays.length = 0;
}
