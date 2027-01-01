import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Profiler } from 'node:inspector';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MainProcessStallProfiler, summarizeCpuProfile } from './main-process-stall-profiler';

function node(id: number, functionName: string, children: number[] = [], url = '', lineNumber = 0): Profiler.ProfileNode {
  return { id, callFrame: { functionName, scriptId: '1', url, lineNumber, columnNumber: 0 }, children };
}

/** root → main → (busyWork → JSON.stringify), plus idle. 10 ms per sample. */
function sampleProfile(): Profiler.Profile {
  return {
    nodes: [
      node(1, '(root)', [2, 5]),
      node(2, 'tick', [3], 'file:///Users/someone/app/dist/main/runtime/timer.js', 9),
      node(3, 'busyWork', [4], 'file:///Users/someone/app/dist/main/providers/catalog.js', 41),
      node(4, 'stringify'),
      node(5, '(idle)'),
    ],
    startTime: 0,
    endTime: 100_000,
    samples: [4, 4, 4, 4, 4, 4, 3, 3, 5, 5],
    timeDeltas: Array.from({ length: 10 }, () => 10_000),
  };
}

describe('summarizeCpuProfile', () => {
  it('ranks self time, ignores idle, and shows the call path', () => {
    const summary = summarizeCpuProfile(sampleProfile());

    expect(summary.sampledMs).toBe(100);
    expect(summary.busyPercent).toBe(80);
    expect(summary.hotFrames).toEqual([
      {
        frame: 'stringify',
        selfMs: 60,
        busyPercent: 75,
        calledFrom: ['busyWork main/providers/catalog.js:42', 'tick main/runtime/timer.js:10'],
      },
      {
        frame: 'busyWork main/providers/catalog.js:42',
        selfMs: 20,
        busyPercent: 25,
        calledFrom: ['tick main/runtime/timer.js:10'],
      },
    ]);
  });

  it('handles an empty profile', () => {
    expect(summarizeCpuProfile({ nodes: [node(1, '(root)')], startTime: 0, endTime: 0, samples: [] }))
      .toEqual({ sampledMs: 0, busyPercent: 0, hotFrames: [] });
  });
});

describe('MainProcessStallProfiler', () => {
  let outputDir: string;
  const log = { warn: vi.fn() };
  /** When each capture started and stopped, in ms since the test began. */
  let captures: { startedAt: number; stoppedAt?: number }[];
  const captureProfile = vi.fn<(untilDone: () => Promise<void>) => Promise<Profiler.Profile>>();
  const T0 = Date.parse('2026-11-13T12:00:00Z');
  const elapsed = () => Date.now() - T0;

  /** The real capture's order: start, wait for the profiler to say it is done, stop. */
  async function recordedCapture(untilDone: () => Promise<void>): Promise<Profiler.Profile> {
    const entry: { startedAt: number; stoppedAt?: number } = { startedAt: elapsed() };
    captures.push(entry);
    await untilDone();
    entry.stoppedAt = elapsed();
    return sampleProfile();
  }

  function makeProfiler(): MainProcessStallProfiler {
    return new MainProcessStallProfiler({ outputDir, now: () => Date.now(), captureProfile, log });
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    // Fake clock and timeouts; real setImmediate and file system.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(T0);
    captures = [];
    outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stall-profiler-'));
    captureProfile.mockImplementation(recordedCapture);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await fs.rm(outputDir, { recursive: true, force: true });
  });

  /**
   * Lets time pass a second at a time, running due timers and the work they
   * start; a capture's stop waits on the real setImmediate, so let that run
   * before the clock moves on.
   */
  async function advance(ms: number): Promise<void> {
    for (let done = 0; done < ms; done += 1_000) {
      await vi.advanceTimersByTimeAsync(Math.min(1_000, ms - done));
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  it('captures only once stalls repeat within a minute', async () => {
    const profiler = makeProfiler();
    expect(profiler.noteStall(2500)).toBeNull();
    vi.advanceTimersByTime(40_000);
    expect(profiler.noteStall(2500)).toBeNull();
    vi.advanceTimersByTime(40_000); // the first stall is now outside the window
    expect(profiler.noteStall(2500)).toBeNull();
    vi.advanceTimersByTime(10_000);
    const capture = profiler.noteStall(2500);
    expect(capture).not.toBeNull();
    await advance(30_000);
    await capture;
    expect(captures).toEqual([{ startedAt: 90_000, stoppedAt: 120_000 }]);
  });

  it('saves the profile and logs what was busy', async () => {
    const profiler = makeProfiler();
    profiler.noteStall(2500);
    profiler.noteStall(2500);
    const capture = profiler.noteStall(2500);
    await advance(30_000);
    await capture;

    const files = await fs.readdir(outputDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^main-stall-.+\.cpuprofile$/);
    expect(JSON.parse(await fs.readFile(path.join(outputDir, files[0]), 'utf8'))).toEqual(sampleProfile());
    expect(log.warn).toHaveBeenCalledWith('Main process stall profile captured', expect.objectContaining({
      file: path.join(outputDir, files[0]),
      reason: 'repeated-stalls',
      busyPercent: 80,
      hotFrames: expect.arrayContaining([expect.objectContaining({ frame: 'stringify' })]),
    }));
  });

  it('waits half an hour between captures and never overlaps them', async () => {
    const profiler = makeProfiler();
    profiler.noteStall(2500);
    profiler.noteStall(2500);
    const first = profiler.noteStall(2500);
    for (let i = 0; i < 3; i += 1) expect(profiler.noteStall(2500)).toBeNull(); // still capturing
    await advance(30_000);
    await first;

    vi.advanceTimersByTime(29 * 60_000);
    for (let i = 0; i < 3; i += 1) expect(profiler.noteStall(2500)).toBeNull();
    vi.advanceTimersByTime(2 * 60_000);
    profiler.noteStall(2500);
    profiler.noteStall(2500);
    const second = profiler.noteStall(2500);
    await advance(30_000);
    await second;
    expect(captureProfile).toHaveBeenCalledTimes(2);
  });

  it('keeps two days of profiles, the newest hundred', async () => {
    for (let i = 1; i <= 99; i += 1) {
      await fs.writeFile(path.join(outputDir, `main-stall-2000-01-01T00-00-${String(i).padStart(3, '0')}Z.cpuprofile`), '{}');
    }
    await fs.writeFile(path.join(outputDir, 'unrelated.txt'), 'keep me');
    const profiler = makeProfiler();
    for (let round = 0; round < 2; round += 1) {
      profiler.noteStall(2500);
      profiler.noteStall(2500);
      const capture = profiler.noteStall(2500);
      await advance(30_000);
      await capture;
      vi.advanceTimersByTime(31 * 60_000);
    }

    const files = (await fs.readdir(outputDir)).sort();
    expect(files.filter((name) => name.endsWith('.cpuprofile'))).toHaveLength(100);
    expect(files).not.toContain('main-stall-2000-01-01T00-00-001Z.cpuprofile');
    expect(files).toContain('main-stall-2000-01-01T00-00-002Z.cpuprofile');
    expect(files).toContain('unrelated.txt');
  });

  it('logs a failed capture instead of throwing', async () => {
    captureProfile.mockRejectedValueOnce(new Error('inspector unavailable'));
    const profiler = makeProfiler();
    profiler.noteStall(2500);
    profiler.noteStall(2500);
    await expect(profiler.noteStall(2500)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith('Main process stall profile could not be captured', {
      reason: 'repeated-stalls',
      error: 'inspector unavailable',
    });
  });

  describe('history restores', () => {
    it('runs one capture from a restore\'s start to three minutes after the burst\'s last restore finishes (LT-1415)', async () => {
      const profiler = makeProfiler();
      const capture = profiler.noteHistoryRestoreStarted();
      expect(capture).not.toBeNull();
      vi.advanceTimersByTime(20_000);
      expect(profiler.noteHistoryRestoreStarted()).toBeNull(); // the burst's second restore is already covered
      vi.advanceTimersByTime(40_000);
      expect(profiler.noteHistoryRestoreFinished()).toBeNull();
      expect(profiler.noteHistoryRestoreFinished()).toBeNull(); // the burst ends 60 s in
      await advance(140_000);
      expect(profiler.noteStall(12_982)).toBeNull(); // 200 s in
      await advance(40_000);
      await capture;

      expect(captures).toEqual([{ startedAt: 0, stoppedAt: 240_000 }]); // one profiler start for the burst
      expect(await fs.readdir(outputDir)).toHaveLength(1);
      expect(log.warn).toHaveBeenCalledWith('Main process stall profile captured', expect.objectContaining({
        reason: 'history-restore',
        stallsDuringCaptureMs: [12_982],
        hotFrames: expect.arrayContaining([expect.objectContaining({ frame: 'stringify' })]),
      }));
    });

    it('keeps capturing while a restore is still running, then three minutes more', async () => {
      const profiler = makeProfiler();
      const capture = profiler.noteHistoryRestoreStarted();
      await advance(300_000);
      expect(captures).toEqual([{ startedAt: 0 }]);
      profiler.noteHistoryRestoreFinished();
      await advance(180_000);
      await capture;

      expect(captures).toEqual([{ startedAt: 0, stoppedAt: 480_000 }]);
    });

    it('splits a restore window longer than ten minutes into captures of at most ten minutes', async () => {
      const profiler = makeProfiler();
      profiler.noteHistoryRestoreStarted();
      await advance(660_000);
      profiler.noteHistoryRestoreFinished();
      await advance(180_000);

      expect(captures).toEqual([{ startedAt: 0, stoppedAt: 600_000 }, { startedAt: 600_000, stoppedAt: 840_000 }]);
    });

    it('profiles a restore that arrived during a repeated-stall capture once that capture ends', async () => {
      const profiler = makeProfiler();
      profiler.noteStall(2500);
      profiler.noteStall(2500);
      profiler.noteStall(2500);
      vi.advanceTimersByTime(10_000);
      expect(profiler.noteHistoryRestoreStarted()).toBeNull();
      expect(profiler.noteHistoryRestoreFinished()).toBeNull();
      await advance(180_000);

      expect(captures).toEqual([{ startedAt: 0, stoppedAt: 30_000 }, { startedAt: 30_000, stoppedAt: 190_000 }]);
    });

    it('keeps the profile when the stall that ran past the end of the capture is noted just after it stops', async () => {
      let stop: () => void = () => undefined;
      captureProfile.mockImplementationOnce(async (untilDone) => {
        await untilDone();
        return new Promise((resolve) => { stop = () => resolve(sampleProfile()); });
      });
      const profiler = makeProfiler();
      const capture = profiler.noteHistoryRestoreStarted();
      profiler.noteHistoryRestoreFinished();
      await advance(180_000);
      stop();
      for (let i = 0; i < 10; i += 1) await Promise.resolve(); // the stop has resolved; the monitor tick runs next
      profiler.noteStall(13_000);
      await capture;

      expect(await fs.readdir(outputDir)).toHaveLength(1);
      expect(log.warn).toHaveBeenCalledWith('Main process stall profile captured', expect.objectContaining({
        reason: 'history-restore',
        stallsDuringCaptureMs: [13_000],
      }));
    });

    /** A first capture whose stop the test releases; it stops at the 10-minute limit while a restore runs. */
    async function firstCaptureStoppedAtTenMinutes(profiler: MainProcessStallProfiler): Promise<() => void> {
      let stop: () => void = () => undefined;
      captureProfile.mockImplementationOnce(async (untilDone) => {
        await untilDone();
        return new Promise((resolve) => { stop = () => resolve(sampleProfile()); });
      });
      profiler.noteHistoryRestoreStarted();
      await advance(600_000);
      return () => stop();
    }

    async function flushStop(): Promise<void> {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    }

    /**
     * Notes a real 2.2 s stall a minute into the capture that is running, ends the burst, waits
     * for the kept profiles to be logged and returns the stalls each lists.
     */
    async function finishBurstWithOneRealStall(profiler: MainProcessStallProfiler): Promise<number[][]> {
      await advance(60_000);
      profiler.noteStall(2_200);
      profiler.noteHistoryRestoreFinished();
      await advance(180_000);
      const kept = () => log.warn.mock.calls
        .filter(([message]) => message === 'Main process stall profile captured')
        .map(([, data]) => (data as { stallsDuringCaptureMs: number[] }).stallsDuringCaptureMs);
      for (let i = 0; i < 200 && kept().length === 0; i += 1) {
        await fs.readdir(outputDir); // the save is real file I/O
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return kept();
    }

    it('does not credit a capture with a stall that began after its profiler stopped', async () => {
      const profiler = makeProfiler();
      const stop = await firstCaptureStoppedAtTenMinutes(profiler);
      // A 2.4 s freeze from 600 s, after the stop and before the next capture starts; the monitor's
      // reading reaches back to its previous check, 0.1 s before the stop.
      vi.setSystemTime(T0 + 602_400);
      stop();
      await flushStop();
      profiler.noteStall(2_500);

      expect(await finishBurstWithOneRealStall(profiler)).toEqual([[2_200]]); // only the next capture's own stall
      expect(captureProfile).toHaveBeenCalledTimes(2);
      expect(await fs.readdir(outputDir)).toHaveLength(1);
    });

    it('does not credit the next capture with a stall that ended before it started sampling', async () => {
      const profiler = makeProfiler();
      const stop = await firstCaptureStoppedAtTenMinutes(profiler);
      stop();
      await flushStop();
      // The freeze runs from 600 s in a callback before the next capture starts at 602.4 s; the
      // monitor notes it only after that.
      vi.setSystemTime(T0 + 602_400);
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(captureProfile).toHaveBeenCalledTimes(2);
      vi.setSystemTime(T0 + 602_410);
      profiler.noteStall(2_510);

      expect(await finishBurstWithOneRealStall(profiler)).toEqual([[2_200]]);
    });

    it('lists a freeze that began as sampling started, though the reading reaches back before it', async () => {
      const profiler = makeProfiler();
      profiler.noteHistoryRestoreStarted(); // samples from 0
      await advance(2_000);
      profiler.noteStall(2_050); // read from the previous check, 50 ms before sampling began

      expect(await finishBurstWithOneRealStall(profiler)).toEqual([[2_050, 2_200]]);
    });

    it('does not list the profiler\'s own slow start, which comes before its samples', async () => {
      captureProfile.mockImplementationOnce(async (untilDone) => {
        vi.setSystemTime(Date.now() + 3_000); // starting the profiler held the thread for 3 s
        return recordedCapture(untilDone);
      });
      const profiler = makeProfiler();
      profiler.noteHistoryRestoreStarted();
      profiler.noteStall(3_050);

      expect(await finishBurstWithOneRealStall(profiler)).toEqual([[2_200]]);
      expect(captures).toEqual([{ startedAt: 3_000, stoppedAt: 243_000 }]);
    });

    it('starts the next capture before saving a kept one, so a stall during the save is still covered', async () => {
      let savedBeforeNextCapture: boolean | undefined;
      captureProfile
        .mockImplementationOnce(recordedCapture)
        .mockImplementationOnce(() => {
          savedBeforeNextCapture = log.warn.mock.calls.length > 0;
          return new Promise<never>(() => undefined);
        });
      const profiler = makeProfiler();
      profiler.noteStall(2500);
      profiler.noteStall(2500);
      const first = profiler.noteStall(2500);
      profiler.noteHistoryRestoreStarted(); // during the repeated-stall capture, so a follow-on comes after it
      await advance(30_000);
      await first;

      expect(captureProfile).toHaveBeenCalledTimes(2);
      expect(savedBeforeNextCapture).toBe(false);
      expect(log.warn).toHaveBeenCalledWith('Main process stall profile captured', expect.objectContaining({
        reason: 'repeated-stalls',
      }));
    });

    it('does not follow a failed capture with another', async () => {
      captureProfile.mockRejectedValueOnce(new Error('inspector unavailable'));
      const profiler = makeProfiler();
      const capture = profiler.noteHistoryRestoreStarted();
      await capture;
      await advance(300_000);

      expect(captureProfile).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith('Main process stall profile could not be captured', {
        reason: 'history-restore',
        error: 'inspector unavailable',
      });
    });

    it('records a freeze that starts in the same turn as the restore, with the real profiler', async () => {
      const profiler = new MainProcessStallProfiler({ outputDir, now: () => Date.now(), log });
      const capture = profiler.noteHistoryRestoreStarted();
      const until = performance.now() + 300;
      (function restoreFreeze() { while (performance.now() < until) Math.sqrt(until); })();
      vi.setSystemTime(T0 + 2_200);
      profiler.noteStall(2_200);
      profiler.noteHistoryRestoreFinished();
      await advance(180_000);
      await capture;

      const [file] = await fs.readdir(outputDir);
      const profile = JSON.parse(await fs.readFile(path.join(outputDir, file), 'utf8')) as Profiler.Profile;
      // The freeze's own frame and everything it called; none are sampled if sampling starts after it.
      const frozen = new Set<number>();
      const addWithCalls = (id: number): void => {
        frozen.add(id);
        profile.nodes.find((node) => node.id === id)?.children?.forEach(addWithCalls);
      };
      profile.nodes.filter(({ callFrame }) => callFrame.functionName === 'restoreFreeze').forEach(({ id }) => addWithCalls(id));
      expect((profile.samples ?? []).filter((id) => frozen.has(id)).length).toBeGreaterThan(0);
      expect(log.warn).toHaveBeenCalledWith('Main process stall profile captured', expect.objectContaining({ stallsDuringCaptureMs: [2_200] }));
    });

    it('discards the profile when the restore window had no stall', async () => {
      const profiler = makeProfiler();
      const capture = profiler.noteHistoryRestoreStarted();
      profiler.noteHistoryRestoreFinished();
      await advance(180_000);
      await capture;

      expect(captures).toEqual([{ startedAt: 0, stoppedAt: 180_000 }]);
      expect(await fs.readdir(outputDir)).toEqual([]);
      expect(log.warn).not.toHaveBeenCalled();
    });

    it('starts a fresh capture for a restore after the last one ended, and does not use up the repeated-stall cooldown', async () => {
      const profiler = makeProfiler();
      for (let round = 0; round < 2; round += 1) {
        const capture = profiler.noteHistoryRestoreStarted();
        profiler.noteHistoryRestoreFinished();
        await advance(240_000);
        await capture;
      }
      profiler.noteStall(2500);
      profiler.noteStall(2500);
      const capture = profiler.noteStall(2500);
      await advance(30_000);
      await capture;
      expect(captureProfile).toHaveBeenCalledTimes(3);
    });
  });
});
