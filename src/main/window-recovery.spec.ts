import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./logging/logger', () => ({
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import {
  BOOT_HEARTBEAT_POLL_MS,
  BOOT_HEARTBEAT_TIMEOUT_MS,
  RECOVERY_DELAYS_MS,
  STABLE_RENDERER_MS,
  WindowRecoveryController,
  type WindowRecoveryReport,
} from './window-recovery';

function loadError(errno: number, message = 'load failed'): Error {
  return Object.assign(new Error(message), { errno });
}

describe('WindowRecoveryController', () => {
  let lastBeatAt: number | null;
  let reload: ReturnType<typeof vi.fn<(reason: string) => Promise<void>>>;
  let recreate: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let giveUp: ReturnType<typeof vi.fn<() => void>>;
  let reports: WindowRecoveryReport[];
  let controller: WindowRecoveryController;

  beforeEach(() => {
    vi.useFakeTimers();
    lastBeatAt = null;
    reload = vi.fn(async () => undefined);
    recreate = vi.fn(async () => undefined);
    giveUp = vi.fn();
    reports = [];
    controller = new WindowRecoveryController({
      reload, recreate, giveUp,
      hasBeatSince: (since) => lastBeatAt !== null && lastBeatAt >= since,
      bootTimeoutMs: () => BOOT_HEARTBEAT_TIMEOUT_MS,
      writeReport: (report) => { reports.push(report); },
    });
  });

  afterEach(() => {
    controller.dispose();
    vi.useRealTimers();
  });

  /** A load fails the way did-fail-load reports it. */
  function failNextLoad(): void {
    controller.requestRecovery('did-fail-load', '-6 ERR_FILE_NOT_FOUND');
  }

  it('reloads after the first delay when the renderer dies', async () => {
    controller.requestRecovery('render-process-gone:killed');
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0] - 1);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('backs off 1s, 3s, 10s across failed loads, then replaces the window, then gives up', async () => {
    controller.requestRecovery('render-process-gone:crashed');
    for (const [index, delay] of RECOVERY_DELAYS_MS.entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(reload).toHaveBeenCalledTimes(index);
      await vi.advanceTimersByTimeAsync(1);
      expect(reload).toHaveBeenCalledTimes(index + 1);
      failNextLoad();
    }
    expect(recreate).toHaveBeenCalledTimes(1);
    expect(giveUp).not.toHaveBeenCalled();

    // The new window fails to load too.
    failNextLoad();
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ trigger: 'render-process-gone:crashed', outcome: 'gave-up' });
    expect(reports[0].steps.map((step) => step.step)).toContain('recreate');

    // Further triggers stay quiet: no reload loop.
    failNextLoad();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).toHaveBeenCalledTimes(RECOVERY_DELAYS_MS.length);
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('folds a trigger that arrives while an attempt is already scheduled', async () => {
    controller.requestRecovery('render-process-gone:killed');
    failNextLoad();
    failNextLoad();
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    expect(reload).toHaveBeenCalledTimes(1);
    // The next failure is attempt 2 (3s), not attempt 4.
    failNextLoad();
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[1]);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(recreate).not.toHaveBeenCalled();
  });

  it('treats a rejected reload as a failure but ignores an aborted (superseded) load', async () => {
    reload.mockRejectedValueOnce(loadError(-3, 'ERR_ABORTED'));
    controller.requestRecovery('render-process-gone:oom');
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    expect(reload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).toHaveBeenCalledTimes(1);

    reload.mockRejectedValueOnce(loadError(-6, 'ERR_FILE_NOT_FOUND'));
    controller.requestRecovery('did-fail-load');
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[1]);
    expect(reload).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[2]);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it('gives up when replacing the window throws', async () => {
    recreate.mockRejectedValueOnce(new Error('no display'));
    controller.requestRecovery('render-process-gone:crashed');
    for (const delay of RECOVERY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      failNextLoad();
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(recreate).toHaveBeenCalledTimes(1);
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('records a recovered episode and resets the budget when the reloaded renderer checks in', async () => {
    controller.requestRecovery('render-process-gone:killed');
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    controller.loadFinished();
    lastBeatAt = Date.now();
    await vi.advanceTimersByTimeAsync(BOOT_HEARTBEAT_POLL_MS);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ trigger: 'render-process-gone:killed', outcome: 'recovered' });

    // Killed again after it has been up for a minute: the budget starts over at 1s.
    await vi.advanceTimersByTimeAsync(STABLE_RENDERER_MS);
    controller.requestRecovery('render-process-gone:killed');
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('keeps counting when a renderer crashes again soon after every boot, so it cannot reload for ever', async () => {
    const bootThenCrash = async (): Promise<void> => {
      controller.loadFinished();
      lastBeatAt = Date.now();
      await vi.advanceTimersByTimeAsync(BOOT_HEARTBEAT_POLL_MS);
      controller.requestRecovery('render-process-gone:crashed');
    };
    controller.requestRecovery('render-process-gone:crashed');
    for (const delay of RECOVERY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      await bootThenCrash();
    }
    expect(reload).toHaveBeenCalledTimes(RECOVERY_DELAYS_MS.length);
    expect(recreate).toHaveBeenCalledTimes(1);
    await bootThenCrash();
    expect(giveUp).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * STABLE_RENDERER_MS);
    expect(reload).toHaveBeenCalledTimes(RECOVERY_DELAYS_MS.length);
  });

  it('stops every scheduled attempt and check when James closes the window', async () => {
    controller.requestRecovery('did-fail-load');
    controller.windowClosed();
    expect(reports).toEqual([expect.objectContaining({ outcome: 'window-closed' })]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).not.toHaveBeenCalled();

    controller.loadFinished();
    controller.windowClosed();
    await vi.advanceTimersByTimeAsync(BOOT_HEARTBEAT_TIMEOUT_MS * 2);
    expect(reload).not.toHaveBeenCalled();
  });

  it('recovers when a loaded renderer never sends a heartbeat', async () => {
    controller.loadFinished();
    await vi.advanceTimersByTimeAsync(BOOT_HEARTBEAT_TIMEOUT_MS + BOOT_HEARTBEAT_POLL_MS);
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never reloads a renderer that checked in after its load, however late its later beats are', async () => {
    controller.loadFinished();
    await vi.advanceTimersByTimeAsync(BOOT_HEARTBEAT_TIMEOUT_MS - 5_000);
    // Slow boot, but it does check in before the deadline, then goes quiet (busy).
    lastBeatAt = Date.now();
    await vi.advanceTimersByTimeAsync(10 * BOOT_HEARTBEAT_TIMEOUT_MS);
    expect(reload).not.toHaveBeenCalled();
    expect(reports).toHaveLength(0);
  });

  it('does not start a boot check for an error page while an attempt is already scheduled', async () => {
    controller.requestRecovery('did-fail-load');
    controller.loadFinished();
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    expect(reload).toHaveBeenCalledTimes(1);
    // Only the reload's own load starts a boot check; nothing else consumes the budget meanwhile.
    await vi.advanceTimersByTimeAsync(BOOT_HEARTBEAT_TIMEOUT_MS * 2);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a reload James asks for loads at once and restores the budget after giving up', async () => {
    controller.requestRecovery('render-process-gone:crashed');
    for (const delay of RECOVERY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      failNextLoad();
    }
    failNextLoad();
    expect(giveUp).toHaveBeenCalledTimes(1);

    await controller.reloadNow('menu:reload');
    expect(reload).toHaveBeenLastCalledWith('menu:reload');
    expect(reload).toHaveBeenCalledTimes(RECOVERY_DELAYS_MS.length + 1);

    // Automatic recovery works again from the start.
    failNextLoad();
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[0]);
    expect(reload).toHaveBeenCalledTimes(RECOVERY_DELAYS_MS.length + 2);
  });

  it('a reload James asks for in a healthy window writes no crash report', async () => {
    await controller.reloadNow('menu:reload');
    controller.loadFinished();
    lastBeatAt = Date.now();
    await vi.advanceTimersByTimeAsync(BOOT_HEARTBEAT_POLL_MS);
    expect(reports).toHaveLength(0);
  });
});
