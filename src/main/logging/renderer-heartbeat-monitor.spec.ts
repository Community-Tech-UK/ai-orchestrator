import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  webContentsById: new Map<number, { isDestroyed: () => boolean }>(),
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  webContents: {
    fromId: (id: number) => mocks.webContentsById.get(id),
  },
}));

vi.mock('./logger', () => ({
  getLogger: () => mocks.logger,
}));

import {
  HEARTBEAT_STALL_THRESHOLD_MS,
  HEARTBEAT_WATCHDOG_INTERVAL_MS,
  HIDDEN_HEARTBEAT_STALL_THRESHOLD_MS,
  RendererHeartbeatMonitor,
} from './renderer-heartbeat-monitor';

describe('RendererHeartbeatMonitor', () => {
  let monitor: RendererHeartbeatMonitor;

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.webContentsById.clear();
    mocks.logger.warn.mockClear();
    mocks.logger.error.mockClear();
    monitor = new RendererHeartbeatMonitor();
    mocks.webContentsById.set(7, { isDestroyed: () => false });
  });

  afterEach(() => {
    monitor._resetForTesting();
    vi.useRealTimers();
  });

  function beatAt(seq: number, visibility?: 'visible' | 'hidden'): void {
    monitor.beat(7, { seq, sentAt: Date.now(), visibility });
  }

  it('tracks a renderer after its first beat and reports no stall while beats flow', () => {
    beatAt(0);
    expect(monitor.isTracking(7)).toBe(true);

    for (let seq = 1; seq <= 5; seq++) {
      vi.advanceTimersByTime(2_000);
      beatAt(seq);
    }
    expect(monitor.isStalled(7)).toBe(false);
    expect(mocks.logger.error).not.toHaveBeenCalled();
  });

  it('opens a stall episode (one error log) when beats stop while the renderer is alive', () => {
    beatAt(0);
    vi.advanceTimersByTime(HEARTBEAT_STALL_THRESHOLD_MS + HEARTBEAT_WATCHDOG_INTERVAL_MS);

    expect(monitor.isStalled(7)).toBe(true);
    expect(mocks.logger.error).toHaveBeenCalledTimes(1);
    expect(mocks.logger.error.mock.calls[0][0]).toMatch(/heartbeat stalled/i);

    // A continuing stall must not spam a log entry per watchdog tick.
    vi.advanceTimersByTime(HEARTBEAT_WATCHDOG_INTERVAL_MS * 5);
    expect(mocks.logger.error).toHaveBeenCalledTimes(1);
  });

  it('logs a recovery with stall duration and missed-beat count when beats resume', () => {
    beatAt(0);
    vi.advanceTimersByTime(HEARTBEAT_STALL_THRESHOLD_MS + HEARTBEAT_WATCHDOG_INTERVAL_MS);
    expect(monitor.isStalled(7)).toBe(true);

    // Renderer thaws: several beats' worth of time passed, next seq jumps.
    beatAt(8);
    expect(monitor.isStalled(7)).toBe(false);
    expect(mocks.logger.warn).toHaveBeenCalledTimes(1);
    const [message, meta] = mocks.logger.warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toMatch(/recovered/i);
    expect(meta['stalledMs']).toBeGreaterThanOrEqual(HEARTBEAT_STALL_THRESHOLD_MS);
    expect(meta['missedBeats']).toBe(7);

    // A fresh stall after recovery logs again (new episode).
    vi.advanceTimersByTime(HEARTBEAT_STALL_THRESHOLD_MS + HEARTBEAT_WATCHDOG_INTERVAL_MS);
    expect(mocks.logger.error).toHaveBeenCalledTimes(2);
  });

  it('silently drops a renderer whose webContents is gone (not a freeze)', () => {
    beatAt(0);
    mocks.webContentsById.delete(7);
    vi.advanceTimersByTime(HEARTBEAT_STALL_THRESHOLD_MS + HEARTBEAT_WATCHDOG_INTERVAL_MS);

    expect(monitor.isTracking(7)).toBe(false);
    expect(mocks.logger.error).not.toHaveBeenCalled();
  });

  it('forget() stops tracking so a destroyed renderer never logs a stall', () => {
    beatAt(0);
    monitor.forget(7);
    vi.advanceTimersByTime(HEARTBEAT_STALL_THRESHOLD_MS + HEARTBEAT_WATCHDOG_INTERVAL_MS);

    expect(monitor.isTracking(7)).toBe(false);
    expect(mocks.logger.error).not.toHaveBeenCalled();
  });

  it('does not log a stall while suspended, even though beats stop for far longer than the threshold', () => {
    beatAt(0);
    monitor.handleSystemSuspend();

    // Simulate a lock-screen period: Chromium throttles the renderer's timer
    // to roughly once a minute, so the beat that does arrive is heavily
    // delayed — this must never be reported as a freeze.
    vi.advanceTimersByTime(60_000);
    expect(mocks.logger.error).not.toHaveBeenCalled();
    expect(monitor.isStalled(7)).toBe(false);

    beatAt(1);
    expect(mocks.logger.warn).not.toHaveBeenCalled();
  });

  it('rebases on resume so the suspend/lock duration itself is never counted as a stall', () => {
    beatAt(0);
    monitor.handleSystemSuspend();
    vi.advanceTimersByTime(5 * 60_000); // long lock-screen period
    monitor.handleSystemResume();

    // Immediately after resume, a watchdog scan must not see the 5-minute
    // gap as a stall — handleSystemResume() rebases lastBeatAt to now.
    vi.advanceTimersByTime(HEARTBEAT_WATCHDOG_INTERVAL_MS);
    expect(mocks.logger.error).not.toHaveBeenCalled();
    expect(monitor.isStalled(7)).toBe(false);
  });

  it('still detects a genuine stall that starts after resume', () => {
    beatAt(0);
    monitor.handleSystemSuspend();
    vi.advanceTimersByTime(60_000);
    monitor.handleSystemResume();

    // No further beats arrive post-resume — a real freeze, not throttling.
    vi.advanceTimersByTime(HEARTBEAT_STALL_THRESHOLD_MS + HEARTBEAT_WATCHDOG_INTERVAL_MS);
    expect(monitor.isStalled(7)).toBe(true);
    expect(mocks.logger.error).toHaveBeenCalledTimes(1);
  });
  describe('hidden window (LT-022)', () => {
    it('does not report a throttled hidden renderer as frozen', () => {
      beatAt(0, 'hidden');

      // Chromium's hidden-window throttling: one beat a minute, for several minutes.
      for (let seq = 1; seq <= 4; seq++) {
        vi.advanceTimersByTime(60_000);
        beatAt(seq, 'hidden');
      }

      expect(mocks.logger.error).not.toHaveBeenCalled();
      expect(mocks.logger.warn).not.toHaveBeenCalled();
      expect(monitor.isStalled(7)).toBe(false);
    });

    it('still reports a genuine freeze in a hidden window once the throttle budget is exceeded', () => {
      beatAt(0, 'hidden');
      vi.advanceTimersByTime(HIDDEN_HEARTBEAT_STALL_THRESHOLD_MS + HEARTBEAT_WATCHDOG_INTERVAL_MS);

      expect(monitor.isStalled(7)).toBe(true);
      expect(mocks.logger.error).toHaveBeenCalledTimes(1);
      const meta = mocks.logger.error.mock.calls[0][2] as Record<string, unknown>;
      expect(meta['hidden']).toBe(true);
    });

    it('returns to the normal threshold once the window is visible again', () => {
      beatAt(0, 'hidden');
      vi.advanceTimersByTime(60_000);
      beatAt(1, 'visible');

      vi.advanceTimersByTime(HEARTBEAT_STALL_THRESHOLD_MS + HEARTBEAT_WATCHDOG_INTERVAL_MS);
      expect(monitor.isStalled(7)).toBe(true);
      expect(mocks.logger.error).toHaveBeenCalledTimes(1);
    });

    it('treats a beat without visibility (older renderer) as visible', () => {
      beatAt(0);
      vi.advanceTimersByTime(HEARTBEAT_STALL_THRESHOLD_MS + HEARTBEAT_WATCHDOG_INTERVAL_MS);
      expect(monitor.isStalled(7)).toBe(true);
    });
  });
  describe('hasBeatSince (window recovery boot check)', () => {
    it('is false for an untracked renderer and true only for beats at or after the given time', () => {
      expect(monitor.hasBeatSince(7, 0)).toBe(false);
      beatAt(0);
      const firstBeat = Date.now();
      expect(monitor.hasBeatSince(7, firstBeat)).toBe(true);
      vi.advanceTimersByTime(1_000);
      expect(monitor.hasBeatSince(7, Date.now())).toBe(false);
    });

    it('forgets the old renderer so its beats never count for the next load', () => {
      beatAt(0);
      const loadStarted = Date.now();
      monitor.forget(7);
      expect(monitor.hasBeatSince(7, loadStarted)).toBe(false);
    });
  });
});
