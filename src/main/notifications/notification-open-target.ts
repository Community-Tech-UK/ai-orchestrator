import type { BrowserWindow } from 'electron';
import type { NotificationTarget } from '../../shared/types/notification.types';
import { getLogger } from '../logging/logger';

const logger = getLogger('NotificationOpenTarget');

interface NotificationOpenTargetDeps {
  getWindow: () => Pick<BrowserWindow, 'isDestroyed' | 'isMinimized' | 'restore' | 'show' | 'focus'> | null;
  openWindow: () => Promise<void>;
  send: (target: NotificationTarget) => void;
}

/**
 * Takes a clicked desktop notification to its session. On macOS Harness keeps running with its window closed, so
 * the target waits here until a window is open and its page is listening.
 */
export class NotificationOpenTarget {
  private pending: NotificationTarget | null = null;
  private listening = false;

  constructor(private readonly deps: NotificationOpenTargetDeps) {}

  open(target: NotificationTarget): void {
    this.pending = target;
    const window = this.deps.getWindow();
    if (!window || window.isDestroyed()) {
      this.listening = false;
      this.deps.openWindow().catch((error: unknown) => {
        logger.error('Could not open the window for a clicked notification', error instanceof Error ? error : undefined);
      });
      return;
    }
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    this.deliver();
  }

  /** A page load or crash drops the previous page's listener. */
  pageGone(): void { this.listening = false; }

  pageListening(): void {
    this.listening = true;
    this.deliver();
  }

  private deliver(): void {
    if (!this.listening || this.pending === null) return;
    const target = this.pending;
    this.pending = null;
    this.deps.send(target);
  }
}
