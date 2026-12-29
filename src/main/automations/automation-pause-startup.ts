import { AutomationStopAttempts } from './automation-stop-attempts';
import { stopWaitingForNetwork } from './automation-network-gate';
import { getWorkAdmission } from '../work-admission/work-admission';
import { getLogger } from '../logging/logger';
import { settleOnDispatch } from '../runtime/settle-on-dispatch';
import { addAutomaticStartupCheck, AutomaticStartupCancelledError, isAutomaticStartupCancelled, runAutomaticStartup, type AutomaticStartup } from '../work-admission/automatic-startup';

const logger = getLogger('AutomationPauseStartup');

export class AutomationDeadlineCancelledError extends AutomaticStartupCancelledError {
  constructor() { super(); this.message = 'Scheduled job reached its run limit'; this.name = 'AutomationDeadlineCancelledError'; }
}
/** Coalesce delayed network callbacks with explicit Resume for one durable run. */
export class AutomationPauseStartup {
  private readonly cancelActive = new Map<string, () => void>();
  private readonly paused = new Set<string>();
  private readonly pending = new Map<string, Promise<void>>();
  /** Runs still starting whose message to an existing chat has gone out; that start lasts as long as the turn. */
  private readonly sent = new Set<string>();
  private readonly sentListeners = new Map<string, () => void>();
  private readonly stoppingRuns = new Set<string>();
  private readonly stops: AutomationStopAttempts;
  constructor(reportStopFailure: (runId: string) => void = () => undefined) { this.stops = new AutomationStopAttempts(reportStopFailure); }
  isStoppingAutomation(id: string, automationForRun: (runId: string) => string | undefined): boolean { return [...this.stoppingRuns].some(runId => automationForRun(runId) === id); }

  pause(runId: string): void {
    this.paused.add(runId);
    const admission = getWorkAdmission();
    admission.cancelDeferred(`automation-dispatch:${runId}`);
    admission.cancelDeferred(`automation-retry:${runId}`);
  }

  cancel(runId: string): void { this.pause(runId); this.cancelActive.get(runId)?.(); }

  isStarting(runId: string): boolean { return this.pending.has(runId); }

  resume(runId: string): void { this.paused.delete(runId); }

  markSent(runId: string): void { this.sent.add(runId); this.sentListeners.get(runId)?.(); }

  /**
   * Resume moves on once a message to an existing chat has gone out; the run itself still ends with its turn. The
   * dispatch may join a start already in progress, so the signal belongs to the run, not to the dispatch.
   */
  untilSent(runId: string, dispatch: () => Promise<void>): Promise<void> {
    return settleOnDispatch(async sent => {
      this.sentListeners.set(runId, sent);
      try {
        const started = dispatch();
        if (this.sent.has(runId)) sent();
        await started;
      } finally { this.sentListeners.delete(runId); }
    }, error => logger.error('Resumed scheduled job failed after its message was sent',
      error instanceof Error ? error : undefined, { runId }));
  }

  run(runId: string, operation: (startup: AutomaticStartup) => Promise<void>, paused: () => void, current: () => boolean): Promise<void> {
    if (this.paused.has(runId)) return Promise.resolve();
    const existing = this.pending.get(runId);
    if (existing) return existing;
    stopWaitingForNetwork(runId);
    let signal: AbortSignal | undefined;
    const abort = new AbortController();
    let stop: (() => Promise<void>) | undefined;
    const requestStop = (): void => {
      if (!stop) return;
      const terminate = stop;
      this.stoppingRuns.add(runId);
      this.stops.request(runId, async () => { await terminate(); this.stoppingRuns.delete(runId); });
    };
    this.cancelActive.set(runId, () => { abort.abort(new AutomationDeadlineCancelledError()); requestStop(); });
    const result = runAutomaticStartup(startup => {
      addAutomaticStartupCheck(current);
      signal = AbortSignal.any([startup.signal, abort.signal]);
      return operation({ ...startup, signal, register: (instance, terminate) => {
        stop = terminate; startup.register(instance, terminate); signal!.throwIfAborted();
      } });
    }).catch(error => {
      if (!isAutomaticStartupCancelled(error) && !signal?.aborted) throw error;
      paused();
    }).finally(async () => {
      if (abort.signal.aborted) requestStop();
      this.cancelActive.delete(runId);
      this.sent.delete(runId);
      if (this.pending.get(runId) === result) this.pending.delete(runId);
    });
    this.pending.set(runId, result);
    return result;
  }
}
