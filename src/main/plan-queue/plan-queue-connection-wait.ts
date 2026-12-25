/**
 * A queue turn cut off by a lost connection: after its last tool call, or from its start, it said only that the connection failed.
 *
 * On 16 December 2026 two workers started as the Mac went to sleep. Each turn during a brief maintenance wake replied only
 * `API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)`; the queue counted each as a turn that
 * ended without its report, spent both reminders and set the jobs aside. Neither worker had read its task.
 *
 * Such a turn is not the worker's or the checker's doing, so it uses no reminder and no round. The job waits for the
 * internet (`isNetworkReachable`, the probe the automations already use) and the prompt that went unanswered is sent again:
 * the input that started that turn, as the tracker kept it (`turnPrompt`), whether a first prompt, a fix round or a reminder.
 * The wait has no deadline, so the Mac sleeping cannot use it up. It ends, sending and deciding nothing, when the run stops
 * running (Pause, Cancel, its end time passing, or the app closing) or the session itself ends (`sessionEnded`).
 * What does end the job's patience is the internet being reachable while turns still fail this way several times running;
 * a turn lost while the internet was down, or one that answered, starts that count again.
 *
 * The internet checked is the one the session uses: this Mac's, or for a worker on another computer that computer's own
 * (`queue.internet`), since this Mac can be online while it is not.
 *
 * What counts as a connection failure is the tracker's `isConnectionFailureTurn`: a reply Claude Code labelled as its own
 * report of a failed API call (`claude-api-error-reply.ts`), in one of the shared transport-failure wordings. Never the
 * wording alone, because a worker can write about the network code it just changed in the same words.
 */

import { getLogger } from '../logging/logger';
import { isNetworkReachable, NETWORK_READY_POLL_MS } from '../runtime/network-readiness';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueTurnOutcome } from './plan-queue-instance-tracker';
import { windowHasEnded } from './plan-queue-run-window';
import type { PlanQueueItem, PlanQueueRemoteJob } from './plan-queue.types';

const logger = getLogger('PlanQueueConnectionWait');

/** Turns in a row that end this way with the internet reachable before the job is set aside. */
export const MAX_CONNECTION_FAILURES = 3;
/** Between a failure with the internet reachable and the next try, so a provider that is down is not asked in a loop. */
export const CONNECTION_RESEND_DELAY_MS = 15_000;
/** The note a job shows while it waits for the internet. */
export const CONNECTION_WAIT_NOTE = 'Waiting for the internet to come back';

interface ConnectionProbe {
  isReachable(): Promise<boolean>;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

const defaultProbe: ConnectionProbe = {
  isReachable: () => isNetworkReachable(),
  sleep: (ms, signal) => new Promise<void>((resolve) => {
    const finish = (): void => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  }),
};
let probe: ConnectionProbe = defaultProbe;

/** Tests only: stand in for the internet check and the pause between tries; call with no argument to restore them. */
export function _setConnectionProbeForTesting(next?: Partial<ConnectionProbe>): void {
  probe = { ...defaultProbe, ...next };
}

export interface ConnectionRecoveryRequest {
  itemId: string;
  runId: string;
  instanceId: string;
  /** The turn that said the connection failed. */
  outcome: PlanQueueTurnOutcome;
  /** True while this session is still the job's worker or checker, so a wait that outlived it sends nothing. */
  owns(item: PlanQueueItem): boolean;
  /** From `turnEnded`: ends the wait when the session ends, even before the wait has started. */
  wait: AbortController;
  /** The other computer the session runs on, whose own internet is the one checked; absent for a session on this Mac. */
  remote?: PlanQueueRemoteJob;
}

type FailedTurn = Extract<PlanQueueTurnOutcome, { kind: 'failed' }>;

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

export class PlanQueueConnectionWaits {
  /** Turns in a row that failed this way with the internet reachable, by session. */
  private readonly failures = new Map<string, number>();
  /** By session: the wait for its turn that lost the connection, from the turn's end (before the item lock) until the wait ends. */
  private readonly sessions = new Map<string, AbortController>();
  /** By job: the wait under way, for Pause and Cancel. */
  private readonly waiting = new Map<string, AbortController>();

  constructor(
    private readonly host: Pick<PlanQueueFlowHost, 'instances' | 'tracker' | 'getItem' | 'getRun' | 'save' | 'remote'>,
    /** Where a resend that failed to go is reported, as the session's outcome. */
    private readonly onSendFailed: (instanceId: string, outcome: PlanQueueTurnOutcome) => void,
  ) {}

  /**
   * A turn ended; called as its outcome arrives, before the item lock. For a turn cut off by a lost connection (`connectionLost`,
   * from the tracker's `isConnectionFailureTurn`) this returns its wait's handle, which `recover` takes. It is kept from now, not
   * from when the wait starts under the item lock, because the session can end in between: its failure is reported straight
   * after, and that wait must end without anything being sent or decided. Any other turn answered, so the session's count of
   * failures in a row starts again, and this returns null.
   */
  turnEnded(instanceId: string, connectionLost: boolean): AbortController | null {
    if (!connectionLost) { this.failures.delete(instanceId); return null; }
    const wait = new AbortController();
    this.sessions.set(instanceId, wait);
    return wait;
  }

  forget(instanceId: string): void { this.failures.delete(instanceId); this.sessions.delete(instanceId); }
  cancel(itemId: string): void { this.waiting.get(itemId)?.abort(); }
  cancelAll(): void { for (const controller of this.waiting.values()) controller.abort(); }
  /**
   * The session ended (closed, removed, or failed outright). A wait for its last turn ends at once, whether it is under way or
   * its turn is still waiting for the item lock, so the failure the tracker reports for it can take that lock.
   */
  sessionEnded(instanceId: string): void { this.sessions.get(instanceId)?.abort(); }

  /**
   * Waits for the internet when it is down, then sends the unanswered prompt again in the same session. Null when there is
   * nothing more for the caller to do: the turn is under way (its outcome arrives as any turn's does), or the run stopped
   * running (Pause, Cancel, its end time or a shutdown), or the session ended or is no longer the job's, so nothing was sent
   * and nothing was decided. A failed turn when the internet is reachable and the turns keep failing this way, or the prompt
   * is not known or cannot be sent: the caller counts that turn as failed, and the reason names the connection.
   */
  async recover(request: ConnectionRecoveryRequest): Promise<FailedTurn | null> {
    const { itemId, instanceId, wait: controller } = request;
    this.waiting.set(itemId, controller);
    // The run's own state is read each time: Pause and Cancel mark it before they reach this wait, and the end time passes
    // before the scheduler gets round to ending the run, so none of them has to abort the wait first.
    const stopped = (): boolean => controller.signal.aborted || this.host.tracker.isShuttingDown()
      || this.host.getRun(request.runId).status !== 'running' || windowHasEnded(this.host.getRun(request.runId), Date.now());
    try {
      if (stopped()) return null;
      let reachable = await this.isReachable(request);
      // A stop that came while the check was out ends the wait before it decides anything about the job.
      if (stopped()) return null;
      if (reachable) {
        const failures = (this.failures.get(instanceId) ?? 0) + 1;
        this.failures.set(instanceId, failures);
        if (failures >= MAX_CONNECTION_FAILURES) {
          const said = request.outcome.kind === 'turn-complete' ? request.outcome.lastAssistantOutput ?? '' : '';
          return { kind: 'failed', reason: `the connection to the AI provider kept failing although the internet is reachable (${failures} turns in a row ended with: ${said.slice(0, 160)})` };
        }
        await probe.sleep(CONNECTION_RESEND_DELAY_MS, controller.signal);
        // The internet can go during the pause (the Mac falling asleep); then the prompt waits for it like any other.
        if (!stopped()) reachable = await this.isReachable(request);
      } else {
        // A turn lost while offline says nothing about the provider, so it breaks the run of failures with the internet reachable.
        this.failures.delete(instanceId);
      }
      if (!reachable && !stopped()) {
        logger.info('Plan queue: waiting for the internet before sending the turn again', { itemId, instanceId });
        this.setNote(itemId, CONNECTION_WAIT_NOTE);
        while (!stopped() && !await this.isReachable(request)) await probe.sleep(NETWORK_READY_POLL_MS, controller.signal);
      }
      const item = this.host.getItem(itemId);
      if (item.detail === CONNECTION_WAIT_NOTE) this.setNote(itemId, null);
      if (stopped() || !request.owns(item)) return null;
      // The input that started the lost turn, as the queue sent it: a fix round's instruction or a reminder, not only the first prompt.
      const prompt = this.host.tracker.turnPrompt(instanceId);
      if (!prompt) return { kind: 'failed', reason: 'the connection came back but the message it had not answered could not be found to send again' };
      this.host.tracker.beginTurn(instanceId, prompt);
      // Not awaited, like a reminder: some adapters settle sendInput only when the turn ends, and the caller holds the item lock that Pause needs.
      void this.host.instances.sendInput(instanceId, prompt, undefined, { automatedInput: true, internalSource: 'plan-queue' }).catch((error: unknown) => {
        if (this.host.tracker.isShuttingDown()) return;
        logger.warn('Plan queue: could not send the turn again after the internet came back', { itemId, instanceId, error: errorMessage(error) });
        this.onSendFailed(instanceId, { kind: 'failed', reason: `its turn could not be sent again after the connection returned: ${errorMessage(error)}` });
      });
      return null;
    } finally {
      if (this.waiting.get(itemId) === controller) this.waiting.delete(itemId);
      if (this.sessions.get(instanceId) === controller) this.sessions.delete(instanceId);
    }
  }

  /**
   * `checkInternet`, answered false as soon as the wait is ended. A check of another computer can take 20 seconds, and Pause
   * needs the item lock the wait holds meanwhile; an ended wait does not read the answer.
   */
  private isReachable(request: ConnectionRecoveryRequest): Promise<boolean> {
    const { signal } = request.wait;
    return new Promise<boolean>((resolve, reject) => {
      const ended = (): void => resolve(false);
      signal.addEventListener('abort', ended, { once: true });
      void this.checkInternet(request).then(resolve, reject).finally(() => signal.removeEventListener('abort', ended));
    });
  }

  /** The internet where the session runs. A computer too old to answer is judged by this Mac's, as before it could. */
  private async checkInternet(request: ConnectionRecoveryRequest): Promise<boolean> {
    if (request.remote && this.host.remote) {
      const there = await this.host.remote.internetReachable(request.remote);
      if (there !== null) return there;
      logger.warn('Plan queue: the job\'s computer cannot say whether its internet works; using this Mac\'s', { itemId: request.itemId, computer: request.remote.label });
    }
    return probe.isReachable();
  }

  private setNote(itemId: string, detail: string | null): void {
    const item = this.host.getItem(itemId);
    if (item.detail !== detail) this.host.save({ ...item, detail });
  }
}
