/**
 * RendererHeartbeatMonitor
 *
 * Freeze detection for renderer processes. The renderer sends a heartbeat from
 * its main thread every couple of seconds; when beats stop while the
 * webContents is still alive, the UI event loop is blocked — the failure mode
 * Electron's `unresponsive` event misses when the user isn't interacting
 * (the "7-hour silent freeze" class of incident). Log-only by design: it
 * writes a stall entry when beats stop and a recovery entry (with the outage
 * duration) when they resume, giving every freeze a diagnosis trail. (Window
 * recovery reads `hasBeatSince()` to tell a renderer that never booted after a
 * load from one that is merely slow; it never acts on a late beat.) A
 * renderer whose last beat said its document was hidden is judged against a
 * longer threshold, because Chromium throttles hidden timers (LT-022).
 */

import { webContents } from 'electron';
import { getLogger } from './logger';

const logger = getLogger('RendererHeartbeat');

/** A renderer that misses beats for this long is considered stalled. */
export const HEARTBEAT_STALL_THRESHOLD_MS = 10_000;
/**
 * Stall threshold for a renderer whose last beat said its document was hidden.
 * Chromium throttles a hidden window's timers to roughly one tick a minute, so
 * a 10s gap there is normal and says nothing about the event loop (LT-022).
 * Two and a half throttle periods still catches a genuine freeze in a hidden
 * window, just later.
 */
export const HIDDEN_HEARTBEAT_STALL_THRESHOLD_MS = 150_000;
/** How often the watchdog scans tracked renderers for stalls. */
export const HEARTBEAT_WATCHDOG_INTERVAL_MS = 5_000;

interface HeartbeatEntry {
  lastBeatAt: number;
  lastSeq: number;
  /** The last beat reported a hidden document, so its timers are throttled. */
  hidden: boolean;
  /** Set while a stall episode is open so each freeze logs exactly once. */
  stalledSince: number | null;
}

export class RendererHeartbeatMonitor {
  private readonly entries = new Map<number, HeartbeatEntry>();
  private watchdog: ReturnType<typeof setInterval> | null = null;
  /**
   * True between a suspend/lock-screen and the matching resume/unlock (see
   * `RuntimeDiagnostics`). While the screen is locked, Chromium throttles a
   * backgrounded renderer's timers to roughly once a minute — the heartbeat
   * keeps sending, just ~every 60s instead of every 2s. Without this gate
   * every lock-screen period is misreported as a genuine "UI event loop
   * likely blocked" freeze (it is not: nobody is looking at a locked
   * screen). See LT-130.
   */
  private suspended = false;

  /** Record a heartbeat from a renderer webContents. */
  beat(senderId: number, payload: { seq: number; sentAt: number; visibility?: 'visible' | 'hidden' }): void {
    const now = Date.now();
    const hidden = payload.visibility === 'hidden';
    const entry = this.entries.get(senderId);
    if (!entry) {
      this.entries.set(senderId, { lastBeatAt: now, lastSeq: payload.seq, hidden, stalledSince: null });
      this.ensureWatchdog();
      logger.debug('Renderer heartbeat tracking started', { senderId, seq: payload.seq });
      return;
    }

    if (entry.stalledSince !== null) {
      logger.warn('Renderer heartbeat recovered', {
        senderId,
        stalledMs: now - entry.lastBeatAt,
        missedBeats: Math.max(0, payload.seq - entry.lastSeq - 1),
      });
      entry.stalledSince = null;
    }
    entry.lastBeatAt = now;
    entry.lastSeq = payload.seq;
    entry.hidden = hidden;
  }

  /** Stop tracking a renderer (its webContents was destroyed). */
  forget(senderId: number): void {
    this.entries.delete(senderId);
    this.stopWatchdogIfIdle();
  }

  /** Call when the host suspends or the screen locks. Stall detection pauses
   * until the matching resume so throttled-but-alive beats during that
   * window are never logged as a freeze. */
  handleSystemSuspend(): void {
    this.suspended = true;
  }

  /** Call when the host resumes or the screen unlocks. Rebase every tracked
   * renderer's last-beat time to now so the elapsed suspend/lock duration is
   * never counted as a stall; a genuine freeze that starts after resume is
   * still caught by the normal threshold on the next watchdog scan. */
  handleSystemResume(): void {
    this.suspended = false;
    const now = Date.now();
    for (const entry of this.entries.values()) {
      entry.lastBeatAt = now;
    }
  }

  /** Whether a tracked renderer is currently inside a stall episode. */
  isStalled(senderId: number): boolean {
    const entry = this.entries.get(senderId);
    return !!entry && entry.stalledSince !== null;
  }

  /** Whether the renderer is currently tracked at all. */
  isTracking(senderId: number): boolean {
    return this.entries.has(senderId);
  }

  /** Whether a renderer has sent a heartbeat at or after `since` (window recovery's boot check). */
  hasBeatSince(senderId: number, since: number): boolean {
    const entry = this.entries.get(senderId);
    return !!entry && entry.lastBeatAt >= since;
  }

  private ensureWatchdog(): void {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => this.scan(), HEARTBEAT_WATCHDOG_INTERVAL_MS);
    this.watchdog.unref?.();
  }

  private scan(): void {
    if (this.suspended) {
      return;
    }
    const now = Date.now();
    for (const [senderId, entry] of this.entries) {
      const contents = webContents.fromId(senderId);
      if (!contents || contents.isDestroyed()) {
        // Renderer went away entirely — not a freeze; render-process-gone /
        // window teardown own that story.
        this.entries.delete(senderId);
        continue;
      }
      const gapMs = now - entry.lastBeatAt;
      const thresholdMs = entry.hidden ? HIDDEN_HEARTBEAT_STALL_THRESHOLD_MS : HEARTBEAT_STALL_THRESHOLD_MS;
      if (gapMs >= thresholdMs && entry.stalledSince === null) {
        entry.stalledSince = now;
        logger.error('Renderer heartbeat stalled — UI event loop likely blocked', undefined, {
          senderId,
          gapMs,
          lastSeq: entry.lastSeq,
          hidden: entry.hidden,
        });
      }
    }
    this.stopWatchdogIfIdle();
  }

  private stopWatchdogIfIdle(): void {
    if (this.entries.size === 0 && this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
  }

  _resetForTesting(): void {
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    this.entries.clear();
    this.suspended = false;
  }
}

let singleton: RendererHeartbeatMonitor | null = null;

export function getRendererHeartbeatMonitor(): RendererHeartbeatMonitor {
  if (!singleton) singleton = new RendererHeartbeatMonitor();
  return singleton;
}

export function _resetRendererHeartbeatMonitorForTesting(): void {
  singleton?._resetForTesting();
  singleton = null;
}
