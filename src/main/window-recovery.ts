/**
 * Main-window recovery.
 *
 * Brings a dead or blank main window back without James's hands. Every
 * automatic trigger (an unclean renderer exit, a failed main-frame load, a
 * fresh renderer that never sent a heartbeat) shares one retry budget: reload
 * the app document after 1s, 3s and 10s, then replace the window once, then
 * tell James that work is still running and how to get the window back. A
 * renderer that checks in after a load and then stays up for a minute resets
 * the budget, so one that crashes straight after every boot cannot reload for
 * ever.
 *
 * Electron-free so the state machine can be tested on its own; `WindowManager`
 * supplies the real loading, window and dialog operations.
 */

import { getLogger } from './logging/logger';

const logger = getLogger('WindowRecovery');

/** Delay before each automatic reload attempt. Its length is the retry budget. */
export const RECOVERY_DELAYS_MS: readonly number[] = [1_000, 3_000, 10_000];
/** A visible renderer that has not sent a heartbeat this long after its load finished never booted. */
export const BOOT_HEARTBEAT_TIMEOUT_MS = 30_000;
/** How often the boot check looks for the first heartbeat. */
export const BOOT_HEARTBEAT_POLL_MS = 2_000;
/** A recovered renderer must stay up this long before the retry budget is restored. */
export const STABLE_RENDERER_MS = 60_000;

export type WindowRecoveryOutcome = 'recovered' | 'gave-up' | 'window-closed';

export interface WindowRecoveryReport {
  trigger: string;
  startedAt: number;
  endedAt: number;
  outcome: WindowRecoveryOutcome;
  steps: { at: number; step: string; detail?: string }[];
}

export interface WindowRecoveryDeps {
  /** Loads the app document into the current main window (creates one if there is none). */
  reload(reason: string): Promise<void>;
  /** Replaces the main window with a new one through the normal creation path. */
  recreate(): Promise<void>;
  /** Tells James the window could not be brought back. The renderer is dead, so this is native UI. */
  giveUp(): void;
  /** Whether the current main window's renderer has sent a heartbeat at or after `since`. */
  hasBeatSince(since: number): boolean;
  /** How long a fresh renderer gets to send its first heartbeat (longer when the window is hidden). */
  bootTimeoutMs(): number;
  /** Records a finished automatic recovery episode (crash artefact). */
  writeReport(report: WindowRecoveryReport): void;
  now?(): number;
  setTimer?(callback: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
}

/** Chromium's ERR_ABORTED: a load superseded by a newer one. Never a failure to recover from. */
export const ERR_ABORTED = -3;

export function isAbortedLoadError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { errno?: unknown }).errno === ERR_ABORTED;
}

export class WindowRecoveryController {
  private attempts = 0;
  private recreated = false;
  private gaveUp = false;
  private pendingAttempt: unknown = null;
  private bootCheck: unknown = null;
  private stableTimer: unknown = null;
  private episode: Omit<WindowRecoveryReport, 'endedAt' | 'outcome'> | null = null;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly deps: WindowRecoveryDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** An automatic trigger: the renderer died uncleanly, a main-frame load failed, or a renderer never checked in. */
  requestRecovery(trigger: string, detail?: string): void {
    if (this.gaveUp) {
      logger.warn('Window recovery already gave up; ignoring trigger until James reloads the window', { trigger, detail });
      return;
    }
    this.episode ??= { trigger, startedAt: this.now(), steps: [] };
    this.step(`trigger:${trigger}`, detail);
    // Crashed again before it had been up long enough: carry on with the remaining budget.
    this.cancelStableTimer();
    if (this.pendingAttempt !== null) {
      logger.info('Window recovery attempt already scheduled; folding trigger into it', { trigger });
      return;
    }
    this.cancelBootCheck();

    if (this.attempts < RECOVERY_DELAYS_MS.length) {
      const delayMs = RECOVERY_DELAYS_MS[this.attempts];
      this.attempts++;
      const attempt = this.attempts;
      logger.warn('Scheduling window reload', { trigger, attempt, of: RECOVERY_DELAYS_MS.length, delayMs });
      this.step('reload-scheduled', `attempt ${attempt} in ${delayMs}ms`);
      this.pendingAttempt = this.setTimer(() => {
        this.pendingAttempt = null;
        this.cancelBootCheck();
        this.step('reload', `attempt ${attempt}`);
        this.deps.reload(`recovery attempt ${attempt} (${trigger})`).catch((error: unknown) => {
          if (isAbortedLoadError(error)) return;
          // did-fail-load usually reports the same failure; the pending-attempt check folds the two.
          this.requestRecovery('reload-rejected', errorMessage(error));
        });
      }, delayMs);
      return;
    }

    if (!this.recreated) {
      this.recreated = true;
      logger.error('Window reloads did not bring the window back; replacing the window', undefined, { trigger });
      this.step('recreate');
      this.deps.recreate().catch((error: unknown) => {
        if (isAbortedLoadError(error)) return;
        this.requestRecovery('recreate-failed', errorMessage(error));
      });
      return;
    }

    this.gaveUp = true;
    logger.error('Window recovery gave up; work keeps running without a window', undefined, { trigger });
    this.step('gave-up');
    this.finishEpisode('gave-up');
    this.deps.giveUp();
  }

  /** The main frame finished loading: give the new renderer a bounded time to send its first heartbeat. */
  loadFinished(): void {
    this.cancelBootCheck();
    // A failed load can still finish (an error page); the scheduled attempt checks the next load instead.
    if (this.pendingAttempt !== null) return;
    const loadedAt = this.now();
    const deadline = loadedAt + this.deps.bootTimeoutMs();
    const poll = (): void => {
      this.bootCheck = null;
      if (this.deps.hasBeatSince(loadedAt)) {
        this.healthy();
        return;
      }
      if (this.now() >= deadline) {
        this.requestRecovery('no-heartbeat-after-load', `no heartbeat ${this.now() - loadedAt}ms after the load finished`);
        return;
      }
      this.bootCheck = this.setTimer(poll, BOOT_HEARTBEAT_POLL_MS);
    };
    this.bootCheck = this.setTimer(poll, BOOT_HEARTBEAT_POLL_MS);
  }

  /** James asked for a reload (menu, Dock): start from a full budget and load at once. */
  async reloadNow(reason: string): Promise<void> {
    this.resetBudget();
    if (this.episode) {
      this.step('reload-by-james', reason);
    }
    logger.info('Reloading window at James\'s request', { reason });
    try {
      await this.deps.reload(reason);
    } catch (error) {
      if (isAbortedLoadError(error)) return;
      // did-fail-load starts an automatic recovery for a failed load; this only reports it.
      logger.warn('Window reload requested by James failed', { reason, error: errorMessage(error) });
    }
  }

  /**
   * James closed the main window (or Harness is quitting): stop every scheduled attempt and check, so nothing
   * reloads or reopens a window he closed, or races the window he opens next from the Dock.
   */
  windowClosed(): void {
    if (this.episode) {
      logger.info('Main window closed during window recovery; stopping recovery', { trigger: this.episode.trigger });
      this.step('window-closed');
      this.finishEpisode('window-closed');
    }
    this.resetBudget();
  }

  dispose(): void {
    this.resetBudget();
  }

  private healthy(): void {
    if (this.episode) {
      logger.info('Window recovered: the renderer is sending heartbeats again', { trigger: this.episode.trigger, attempts: this.attempts, recreated: this.recreated });
      this.step('recovered');
      this.finishEpisode('recovered');
    }
    this.gaveUp = false;
    if (this.attempts === 0 && !this.recreated) return;
    this.cancelStableTimer();
    this.stableTimer = this.setTimer(() => {
      this.stableTimer = null;
      this.attempts = 0;
      this.recreated = false;
    }, STABLE_RENDERER_MS);
  }

  private cancelStableTimer(): void {
    if (this.stableTimer !== null) this.clearTimer(this.stableTimer);
    this.stableTimer = null;
  }

  private resetBudget(): void {
    if (this.pendingAttempt !== null) this.clearTimer(this.pendingAttempt);
    this.pendingAttempt = null;
    this.cancelBootCheck();
    this.cancelStableTimer();
    this.attempts = 0;
    this.recreated = false;
    this.gaveUp = false;
  }

  private cancelBootCheck(): void {
    if (this.bootCheck !== null) this.clearTimer(this.bootCheck);
    this.bootCheck = null;
  }

  private step(step: string, detail?: string): void {
    this.episode?.steps.push({ at: this.now(), step, ...(detail ? { detail } : {}) });
  }

  private finishEpisode(outcome: WindowRecoveryOutcome): void {
    if (!this.episode) return;
    const report: WindowRecoveryReport = { ...this.episode, endedAt: this.now(), outcome };
    this.episode = null;
    try {
      this.deps.writeReport(report);
    } catch (error) {
      logger.warn('Could not record the window recovery report', { error: errorMessage(error) });
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
