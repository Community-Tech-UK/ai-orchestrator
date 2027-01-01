/**
 * Records what the main process is doing when it freezes.
 *
 * RuntimeDiagnostics notices event-loop stalls but can only report their
 * length: the log lines around a stall rarely name the code that held the
 * thread. A profile has to be running before a stall to record it, so this
 * takes a V8 CPU profile through the in-process inspector in two cases:
 *
 * - stalls repeat (STALLS_TO_TRIGGER within STALL_WINDOW_MS): profile the next
 *   STALL_CAPTURE_MS, at most once per COOLDOWN_MS, and always keep it;
 * - history restores: profile from a restore's start until RESTORE_CAPTURE_MS
 *   after the last restore of the burst finishes, which covers the restores
 *   and the first turns of the restored chats, and keep the profile only if a
 *   stall was noted during it. One capture stretches over the whole window, so
 *   the profiler (whose start can itself pause the thread) starts once per
 *   burst; a new capture follows only after MAX_CAPTURE_MS or a repeated-stall
 *   capture. A single long stall straight after restores never repeats, so the
 *   first rule alone cannot catch it (LT-1415).
 *
 * Kept profiles are saved as `.cpuprofile` (opens in Chrome DevTools'
 * Performance panel) under `<userData>/diagnostics/main-stall-profiles`, and the
 * hottest functions are logged with the call path that reached them, so the
 * cause is in app.log directly. V8 samples from its own thread, so a profile
 * running across a stall records the JavaScript that was blocking. Captures
 * never overlap; only the newest KEEP_PROFILES files are kept. Profiles hold
 * function names and source locations only, never user data, and stay on this
 * machine.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Profiler } from 'node:inspector';
import { Session } from 'node:inspector/promises';
import { getLogger } from '../logging/logger';

const logger = getLogger('MainProcessStallProfiler');

const STALLS_TO_TRIGGER = 3;
const STALL_WINDOW_MS = 60_000;
const STALL_CAPTURE_MS = 30_000;
const RESTORE_CAPTURE_MS = 3 * 60_000;
/** Starting the CPU profiler is logged when it takes at least this long. */
const SLOW_PROFILER_START_MS = 250;
/** The longest capture; a longer restore window continues in a new one, so each profile stays a few megabytes. */
const MAX_CAPTURE_MS = 10 * 60_000;
const COOLDOWN_MS = 30 * 60_000;
/**
 * Two days of captures, as long as app.log lasts: at most one repeated-stall capture every half hour, each about half a
 * megabyte. The log line names only the hottest functions, so grading a day's profiles needs the files (LT-1482).
 */
const KEEP_PROFILES = 100;
/** Microseconds between samples; coarse enough to keep the profile small. */
const SAMPLING_INTERVAL_US = 5_000;
const HOT_FRAME_COUNT = 8;
const STACK_DEPTH = 6;

export interface HotFrame {
  /** `functionName file:line`, or a V8 pseudo-frame such as `(garbage collector)`. */
  frame: string;
  selfMs: number;
  /** Share of the busy (non-idle) time, in percent. */
  busyPercent: number;
  /** Callers of the heaviest node for this frame, nearest first. */
  calledFrom: string[];
}

export interface CpuProfileSummary {
  sampledMs: number;
  /** Share of the capture the thread was running rather than idle, in percent. */
  busyPercent: number;
  hotFrames: HotFrame[];
}

export interface MainProcessStallProfilerOptions {
  outputDir: string;
  now?: () => number;
  /** Starts a CPU profile, calls `untilDone` once it is sampling and before yielding, then stops and returns the profile. */
  captureProfile?: (untilDone: () => Promise<void>) => Promise<Profiler.Profile>;
  log?: Pick<typeof logger, 'warn'>;
}

type CaptureReason = 'repeated-stalls' | 'history-restore';

interface Capture {
  /** Stalls noted while the capture runs that its samples hold. */
  stallsMs: number[];
  /** When its profiler started sampling; unset while it is starting. */
  samplingFrom?: number;
  /** When its profiler stopped; unset while it is still sampling. */
  stoppedAt?: number;
}

export class MainProcessStallProfiler {
  private readonly outputDir: string;
  private readonly now: () => number;
  private readonly captureProfile: (untilDone: () => Promise<void>) => Promise<Profiler.Profile>;
  private readonly log: Pick<typeof logger, 'warn'>;
  private recentStalls: number[] = [];
  /** The capture in progress. */
  private capture: Capture | null = null;
  private lastStallCaptureAt: number | null = null;
  /** End of the window after the latest history restore event that should be profiled. */
  private restoreWindowEndsAt = 0;
  /** Restores started and not yet finished; while any runs, the window stays open. */
  private restoresInFlight = 0;

  constructor(options: MainProcessStallProfilerOptions) {
    this.outputDir = options.outputDir;
    // Monotonic, so a wall-clock change cannot stretch a window or cooldown; still
    // close enough to wall time to name the profile files.
    this.now = options.now ?? (() => performance.timeOrigin + performance.now());
    this.captureProfile = options.captureProfile ?? captureInProcessCpuProfile;
    this.log = options.log ?? logger;
  }

  /**
   * Call once per stall of two seconds or more. Starts a capture when stalls
   * are repeating and returns it (it never rejects); otherwise returns null.
   */
  noteStall(stallMs: number): Promise<void> | null {
    const at = this.now();
    if (this.capture && stallFellInCapture(this.capture, at, stallMs)) this.capture.stallsMs.push(stallMs);
    this.recentStalls = this.recentStalls.filter((stallAt) => at - stallAt <= STALL_WINDOW_MS);
    this.recentStalls.push(at);
    if (this.capture || this.recentStalls.length < STALLS_TO_TRIGGER) return null;
    if (this.lastStallCaptureAt !== null && at - this.lastStallCaptureAt < COOLDOWN_MS) return null;

    this.lastStallCaptureAt = at;
    this.recentStalls = [];
    return this.runCapture('repeated-stalls', at, () => at + STALL_CAPTURE_MS);
  }

  /**
   * Call when a history restore starts, and `noteHistoryRestoreFinished` when
   * it ends, failed or not. Each keeps the restore window open until at least
   * RESTORE_CAPTURE_MS from now, which stretches a running restore capture,
   * and starts a capture if none is running. A capture is kept only if
   * `noteStall` was called during it. Returns the new capture (it never
   * rejects) or null.
   */
  noteHistoryRestoreStarted(): Promise<void> | null {
    this.restoresInFlight += 1;
    return this.extendRestoreWindow();
  }

  noteHistoryRestoreFinished(): Promise<void> | null {
    this.restoresInFlight -= 1;
    return this.extendRestoreWindow();
  }

  private extendRestoreWindow(): Promise<void> | null {
    const at = this.now();
    this.restoreWindowEndsAt = Math.max(this.restoreWindowEndsAt, at + RESTORE_CAPTURE_MS);
    if (this.capture) return null;
    return this.runCapture('history-restore', at, () => this.restoreCaptureEndsAt(at));
  }

  /** When a restore capture started at `startedAt` should stop, as things stand now. */
  private restoreCaptureEndsAt(startedAt: number): number {
    // A restore still running keeps the window open until it finishes.
    const windowEndsAt = this.restoresInFlight > 0
      ? Math.max(this.restoreWindowEndsAt, this.now() + RESTORE_CAPTURE_MS)
      : this.restoreWindowEndsAt;
    return Math.min(windowEndsAt, startedAt + MAX_CAPTURE_MS);
  }

  /** Waits until `endsAt()`, which may move later while waiting. */
  private async waitUntil(endsAt: () => number): Promise<void> {
    for (let remainingMs = endsAt() - this.now(); remainingMs > 0; remainingMs = endsAt() - this.now()) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, remainingMs).unref();
      });
    }
  }

  private async runCapture(reason: CaptureReason, startedAt: number, endsAt: () => number): Promise<void> {
    const capture: Capture = { stallsMs: [] };
    this.capture = capture;
    let profile: Profiler.Profile;
    try {
      profile = await this.captureProfile(async () => {
        capture.samplingFrom = this.now();
        await this.waitUntil(endsAt);
        capture.stoppedAt = this.now();
      });
    } catch (error) {
      this.capture = null;
      // No follow-on capture: it would most likely fail at once too.
      this.logCaptureFailure(reason, error);
      return;
    }
    // A stall that runs past the end of the capture wakes the stop timer and
    // the stall monitor's tick in the same timers phase, stop first. Let the
    // tick note the stall before deciding whether the profile holds one;
    // `stallFellInCapture` leaves out a stall that began after the stop.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const stallsMs = [...capture.stallsMs];
    this.capture = null;
    // Before saving, so a stall during the save lands in the next capture.
    this.profileRestOfRestoreWindow();
    if (reason === 'history-restore' && stallsMs.length === 0) return;
    try {
      const file = path.join(
        this.outputDir,
        `main-stall-${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}.cpuprofile`,
      );
      await fs.mkdir(this.outputDir, { recursive: true });
      await fs.writeFile(file, JSON.stringify(profile), 'utf8');
      await this.pruneOldProfiles();
      this.log.warn('Main process stall profile captured', {
        file,
        reason,
        stallsDuringCaptureMs: stallsMs,
        ...summarizeCpuProfile(profile),
      });
    } catch (error) {
      this.logCaptureFailure(reason, error);
    }
  }

  private logCaptureFailure(reason: CaptureReason, error: unknown): void {
    this.log.warn('Main process stall profile could not be captured', {
      reason,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  /** Profiles the rest of the restore window after a capture that ended inside it. */
  private profileRestOfRestoreWindow(): void {
    const at = this.now();
    if (this.restoreCaptureEndsAt(at) > at) void this.runCapture('history-restore', at, () => this.restoreCaptureEndsAt(at));
  }

  private async pruneOldProfiles(): Promise<void> {
    const names = (await fs.readdir(this.outputDir))
      .filter((name) => name.startsWith('main-stall-') && name.endsWith('.cpuprofile'))
      .sort();
    for (const name of names.slice(0, Math.max(0, names.length - KEEP_PROFILES))) {
      await fs.rm(path.join(this.outputDir, name), { force: true });
    }
  }
}

/**
 * Whether a stall noted at `at` is in the capture's samples: at least half of
 * it overlaps the time the profiler was sampling. The monitor notes a stall at
 * its next check, which can come after one capture stopped or after the next
 * started, and its reading reaches back to the previous check, up to 0.1 s
 * before the freeze. A freeze that ran past the stop holds the stop back until
 * it ends, so nearly all of it overlaps; one that began after the stop, or
 * ended before sampling began (such as the profiler's own slow start),
 * overlaps by at most that 0.1 s. A rule of thumb: a reading that covers two
 * freezes with no check between them can be split badly.
 */
function stallFellInCapture(capture: Capture, at: number, stallMs: number): boolean {
  if (capture.samplingFrom === undefined) return false;
  const overlapMs = Math.min(at, capture.stoppedAt ?? at) - Math.max(at - stallMs, capture.samplingFrom);
  return overlapMs >= stallMs / 2;
}

let installedProfiler: MainProcessStallProfiler | null = null;

/** Creates the app's profiler; RuntimeDiagnostics calls this once at start-up. */
export function installMainProcessStallProfiler(options: MainProcessStallProfilerOptions): MainProcessStallProfiler {
  installedProfiler = new MainProcessStallProfiler(options);
  return installedProfiler;
}

/** The app's profiler, or null before RuntimeDiagnostics has installed it. */
export function getMainProcessStallProfiler(): MainProcessStallProfiler | null {
  return installedProfiler;
}

export function _resetMainProcessStallProfilerForTesting(): void {
  installedProfiler = null;
}

async function captureInProcessCpuProfile(untilDone: () => Promise<void>): Promise<Profiler.Profile> {
  const session = new Session();
  session.connect();
  try {
    // An in-process session carries out each command inside `post`, so the
    // profiler is sampling before this function first yields. Awaiting between
    // them would let the caller's next synchronous work run unprofiled.
    const startingAt = performance.now();
    const started = Promise.all([
      session.post('Profiler.enable'),
      session.post('Profiler.setSamplingInterval', { interval: SAMPLING_INTERVAL_US }),
      session.post('Profiler.start'),
    ]);
    // Starting walks V8's compiled code; say so when that alone held the thread,
    // so the pause is not mistaken for the freeze being profiled.
    const startMs = Math.round(performance.now() - startingAt);
    if (startMs >= SLOW_PROFILER_START_MS) logger.warn('Main process CPU profiler was slow to start', { startMs });
    const done = untilDone();
    await started;
    await done;
    const { profile } = await session.post('Profiler.stop');
    return profile;
  } finally {
    session.disconnect();
  }
}

const IGNORED_FRAMES = new Set(['(root)', '(idle)']);

function frameLabel(node: Profiler.ProfileNode): string {
  const { functionName, url, lineNumber } = node.callFrame;
  const name = functionName || '(anonymous)';
  if (!url) return name;
  // Last three path segments are enough to find the file without leaking the home folder.
  const shortUrl = url.replace(/^file:\/\//, '').split(/[\\/]/).slice(-3).join('/');
  return `${name} ${shortUrl}:${lineNumber + 1}`;
}

/** Self time per function, heaviest first, with the call path that reached it. */
export function summarizeCpuProfile(profile: Profiler.Profile, topN = HOT_FRAME_COUNT): CpuProfileSummary {
  const samples = profile.samples ?? [];
  const sampledMs = Math.max(0, (profile.endTime - profile.startTime) / 1000);
  const msPerSample = samples.length > 0 ? sampledMs / samples.length : 0;

  const nodes = new Map<number, Profiler.ProfileNode>();
  const parents = new Map<number, number>();
  for (const node of profile.nodes) {
    nodes.set(node.id, node);
    for (const child of node.children ?? []) parents.set(child, node.id);
  }

  const hitsByNode = new Map<number, number>();
  for (const id of samples) hitsByNode.set(id, (hitsByNode.get(id) ?? 0) + 1);

  let busyHits = 0;
  const byFrame = new Map<string, { hits: number; heaviestNode: number; heaviestHits: number }>();
  for (const [id, hits] of hitsByNode) {
    const node = nodes.get(id);
    if (!node || IGNORED_FRAMES.has(node.callFrame.functionName)) continue;
    busyHits += hits;
    const label = frameLabel(node);
    const entry = byFrame.get(label) ?? { hits: 0, heaviestNode: id, heaviestHits: 0 };
    entry.hits += hits;
    if (hits > entry.heaviestHits) {
      entry.heaviestNode = id;
      entry.heaviestHits = hits;
    }
    byFrame.set(label, entry);
  }

  const hotFrames = [...byFrame]
    .sort((left, right) => right[1].hits - left[1].hits)
    .slice(0, topN)
    .map(([frame, entry]) => {
      const calledFrom: string[] = [];
      let parentId = parents.get(entry.heaviestNode);
      while (parentId !== undefined && calledFrom.length < STACK_DEPTH) {
        const parent = nodes.get(parentId);
        if (!parent || IGNORED_FRAMES.has(parent.callFrame.functionName)) break;
        calledFrom.push(frameLabel(parent));
        parentId = parents.get(parentId);
      }
      return {
        frame,
        selfMs: Math.round(entry.hits * msPerSample),
        busyPercent: busyHits > 0 ? Math.round((entry.hits / busyHits) * 1000) / 10 : 0,
        calledFrom,
      };
    });

  return {
    sampledMs: Math.round(sampledMs),
    busyPercent: samples.length > 0 ? Math.round((busyHits / samples.length) * 1000) / 10 : 0,
    hotFrames,
  };
}
