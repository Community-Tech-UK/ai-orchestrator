/**
 * Plan Queue instance tracking — turns InstanceManager events into one
 * outcome per turn for each queue-owned instance.
 *
 * The rules follow AutomationRunner (automation-runner.ts `handleProviderEvent`,
 * `handleInstanceEvent`, `reconcileInstanceState`, `completeTrackedInstance`):
 *  - a turn is complete at `idle` (or provider `complete`) AFTER assistant output
 *    was seen — an idle before any output is the spawn settling, not a turn;
 *  - a session still running its own background work (a shell command or helper agent
 *    it started) has not finished: its turn ending at `idle` is the model waiting, so
 *    the turn settles only once that work is gone, and the existing 10-minute
 *    stalled-work check-in covers a stall. This holds only where the adapter publishes
 *    that work (Claude, Codex). On a provider that does not (OpenCode, Cursor, Copilot
 *    with a detached command) the turn settles at the model's first idle and the worker
 *    report's reminder, which carries the wait rule, goes out at once (LT-1367, by design);
 *  - `waiting_for_input` / `waiting_for_permission` need a human;
 *  - failure statuses and removal are failures, and so are a non-recoverable
 *    provider error or a non-zero exit during a turn. An error that may be a usage
 *    limit is decided a tick later, once Harness's limit handling (which runs
 *    straight after it publishes the error) has had its say: a park is a provider
 *    limit, a move to another account decides it as below, and otherwise it fails
 *    (as automation-runner.ts does with `settleTurnEndedOnLimit`);
 *  - a clean turn whose final assistant output is a provider-limit notice is a
 *    provider limit, not a completed turn, and so is one whose end Harness parks
 *    on a limit read from the turn's own data: the end is judged a tick after it
 *    is reported, once that limit handling has run;
 *  - so is a turn Harness itself stopped on live usage telemetry (the usage-overage
 *    stop), which leaves ordinary text but parks the session on the limit;
 *  - a turn that ends while Harness is moving the session to another account is
 *    decided when that move is: a park after a failed move is a provider limit, and
 *    a move that sent the turn on is watched until that turn ends (as
 *    automation-runner-reconcile.ts `settleTurnEndedOnLimit` does);
 *  - a move whose resend of the interrupted turn failed is a failure: no turn will
 *    run, so nothing else would end this one (AutomationRunner fails the run on the
 *    same event).
 *
 * Unlike an automation run, a queue worker lives for many turns. After an
 * outcome the tracker goes quiet until the coordinator re-arms it with
 * `beginTurn` just before it sends the next input. A worker that stopped for
 * input re-arms itself when it starts working again (James answered it in its
 * own session).
 */

import type { InstanceEventEnvelope, InstanceStatus } from '@contracts/types/instance-events';
import type { ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import {
  AUTOMATION_FAILURE_STATUSES,
  AUTOMATION_WAIT_STATUSES,
} from '../../shared/types/instance-status-policy';
import { classifyFinalOutputProviderLimit, mayBeUsageLimitError, providerLimitParkedRunError } from '../cli/final-output-provider-limit';
import { getInstanceProviderLimitHandler, type ProviderLimitParkedEvent } from '../instance/instance-provider-limit-handler';
import { harnessStopDetailsOf, isHarnessStopError } from '../../shared/utils/harness-stop';
import { ACCOUNT_RESEND_FAILED, PROVIDER_LIMIT_ERROR_PREFIX } from '../../shared/copy/automation-failure-copy';

/** True for the typed error a Harness stop raises, so a caller never retries it as an ordinary failure. */
export const isStoppedByHarnessError = isHarnessStopError;
import { getLogger } from '../logging/logger';

export type PlanQueueTurnOutcome =
  | { kind: 'turn-complete'; lastAssistantOutput: string | null }
  /**
   * `resumeAt` is when Harness expects the limit to reset, when it knows; null for a limit read only from the turn's text,
   * or one Harness holds for a guessed hour because no source knew the reset.
   */
  | { kind: 'provider-limit'; notice: string; resumeAt: number | null }
  /** Harness itself ended the turn on purpose (Decision 16a); never retried automatically. */
  | { kind: 'stopped-by-harness'; notice: string }
  | { kind: 'needs-input'; status: InstanceStatus; lastAssistantOutput: string | null }
  | { kind: 'failed'; reason: string };

/** The slice of the async-work registry the tracker reads: who is still busy, and when that can change. */
export interface BackgroundWorkSource {
  hasInhibitor(instanceId: string): boolean;
  on(event: 'work:changed' | 'work:inhibitor-cleared', listener: (change: { instanceId: string }) => void): unknown;
}

/** The slice of the provider-limit handler the tracker reads: an account move under way, and whether it sent the turn on. */
export interface AccountMoveSource {
  accountMoveSettled(instanceId: string): Promise<boolean> | null;
}

/** The slice of InstanceManager the tracker reads. */
export interface PlanQueueInstanceEventSource {
  on(event: 'provider:normalized-event', listener: (envelope: ProviderRuntimeEventEnvelope) => void): unknown;
  on(event: 'instance:event', listener: (envelope: InstanceEventEnvelope) => void): unknown;
  on(event: 'instance:removed', listener: (instanceId: string) => void): unknown;
  on(event: 'instance:provider-limit-parked', listener: (parked: ProviderLimitParkedEvent) => void): unknown;
  on(event: 'instance:account-resend-failed', listener: (instanceId: string) => void): unknown;
  getInstance(instanceId: string): TrackedInstanceSnapshot | undefined;
}

export interface TrackedInstanceSnapshot {
  id: string;
  status: InstanceStatus;
  outputBuffer: readonly { type: string; content: string }[];
  /** A `quota-park` here means Harness is holding the session on a provider limit; `assumedReset` when it guessed the reset. */
  waitReason?: { kind: string; provider?: string; resumeAt?: number; assumedReset?: boolean };
  metadata?: Record<string, unknown>;
}

interface Tracking {
  toolCalls: Set<string>;
  outputCharacters: number;
  observedOutput: boolean;
  seenAssistantOutput: boolean;
  lastAssistantOutput: string | null;
  /** True after an outcome was reported for the current turn. */
  settled: boolean;
  /** The outcome that settled it, so a resumed wait can re-arm. */
  settledBy: PlanQueueTurnOutcome['kind'] | null;
  /** The turn ended while background work was still running; settle when that work is gone. */
  completionBlocked: boolean;
  /** The turn ended while the session was moving account; the move decides it. */
  awaitingMove: boolean;
  /** The turn failed with an error that may be a usage limit; Harness's limit handling decides it, so its end is ignored. */
  limitError: string | null;
}

const WORKING_STATUSES = new Set<InstanceStatus>(['busy', 'processing', 'thinking_deeply']);

export class PlanQueueInstanceTracker {
  private readonly tracking = new Map<string, Tracking>();
  private attached = false;
  private appShuttingDown = false;

  constructor(
    private readonly source: PlanQueueInstanceEventSource,
    private readonly onOutcome: (instanceId: string, outcome: PlanQueueTurnOutcome) => void,
    private readonly backgroundWork?: BackgroundWorkSource,
    /** Defaults to the session limit handler, read when a turn ends. */
    private readonly accountMoves?: AccountMoveSource,
  ) {}

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    this.source.on('provider:normalized-event', (envelope) => this.handleProviderEvent(envelope));
    this.source.on('instance:event', (envelope) => this.handleInstanceEvent(envelope));
    this.source.on('instance:removed', (instanceId) => this.fail(instanceId, 'instance was removed'));
    // The usage-overage stop interrupts a turn and parks the session, so its last text is ordinary and only this event says why it stopped.
    this.source.on('instance:provider-limit-parked', (parked) => this.handleLimitParked(parked));
    this.source.on('instance:account-resend-failed', (instanceId) => this.handleResendFailed(instanceId));
    // The registry installs its continuation inhibitor just after it reports changed work, so recheck a tick later.
    const recheck = ({ instanceId }: { instanceId: string }): void => {
      queueMicrotask(() => {
        if (this.tracking.get(instanceId)?.completionBlocked && this.source.getInstance(instanceId)?.status === 'idle') this.completeTurn(instanceId);
      });
    };
    this.backgroundWork?.on('work:changed', recheck);
    this.backgroundWork?.on('work:inhibitor-cleared', recheck);
  }

  /** App quit terminates every instance. That is not a worker failure. */
  noteAppShutdown(): void {
    this.appShuttingDown = true;
  }

  isShuttingDown(): boolean {
    return this.appShuttingDown;
  }

  isTracked(instanceId: string): boolean {
    return this.tracking.has(instanceId);
  }
  getTurnActivity(instanceId: string): { toolCalls: number; outputCharacters: number; statusOnlyTurns: number } | null {
    const turn = this.tracking.get(instanceId);
    if (!turn?.observedOutput) return null;
    return { toolCalls: turn.toolCalls.size, outputCharacters: turn.outputCharacters,
      statusOnlyTurns: turn.toolCalls.size === 0 && turn.outputCharacters > 0 && turn.outputCharacters <= 400 ? 1 : 0 };
  }

  /**
   * Start watching an instance whose turn is already running (a fresh spawn
   * with an initial prompt, or an instance re-attached after a restart), and
   * reconcile against its current state so an event that fired before this
   * call is not missed. That includes a park: a session held before tracking
   * attached (a pre-send hold that took the initial prompt) never replies, so
   * no idle after output would report it.
   */
  track(instanceId: string): void {
    const tracking = emptyTracking();
    this.tracking.set(instanceId, tracking);
    this.reconcile(instanceId);
    this.settleIfHeld(instanceId, tracking);
  }

  /**
   * Re-arm for the next turn. Call BEFORE sending the input that starts it. A session already held on a provider limit
   * drops that input, so no turn would ever report; the park can have arrived while the last turn was settling (an idle
   * that beat a failed account switch), and this is where the queue learns of it.
   */
  beginTurn(instanceId: string): void {
    const tracking = emptyTracking();
    this.tracking.set(instanceId, tracking);
    this.settleIfHeld(instanceId, tracking);
  }

  /** A tick later, so the caller has finished first: settles this turn as a provider limit when Harness is holding the session. */
  private settleIfHeld(instanceId: string, tracking: Tracking): void {
    queueMicrotask(() => {
      if (this.tracking.get(instanceId) !== tracking || tracking.settled) return;
      const held = this.heldLimit(instanceId);
      if (held) this.settle(instanceId, tracking, held);
    });
  }

  untrack(instanceId: string): void {
    this.tracking.delete(instanceId);
  }

  private reconcile(instanceId: string): void {
    const instance = this.source.getInstance(instanceId);
    const tracking = this.tracking.get(instanceId);
    if (!tracking) return;
    if (!instance) {
      this.fail(instanceId, 'instance no longer exists');
      return;
    }
    const assistant = [...instance.outputBuffer]
      .reverse()
      .find((message) => message.type === 'assistant' && message.content.trim().length > 0);
    if (assistant) {
      tracking.seenAssistantOutput = true;
      tracking.lastAssistantOutput = assistant.content;
    }
    this.applyStatus(instanceId, instance.status);
  }

  private handleProviderEvent(envelope: ProviderRuntimeEventEnvelope): void {
    const tracking = this.tracking.get(envelope.instanceId);
    if (!tracking) return;
    const event = envelope.event;
    switch (event.kind) {
      case 'output':
        // Claude, Codex and the other CLI adapters report a tool call only as a `tool_use` output message; the separate
        // `tool_use` event below comes from ACP adapters, which send both under one id, so a shared set counts it once.
        if (event.messageType === 'tool_use' && !tracking.settled) tracking.toolCalls.add(toolOutputId(event));
        if (event.messageType === 'assistant' && event.content.trim().length > 0) {
          if (!tracking.settled) {
            tracking.observedOutput = true;
            tracking.outputCharacters += event.content.length;
          }
          tracking.seenAssistantOutput = true;
          tracking.lastAssistantOutput = event.content;
        }
        break;
      case 'tool_use':
        if (!tracking.settled) tracking.toolCalls.add(event.toolUseId ?? envelope.eventId);
        break;
      case 'complete':
        if (tracking.seenAssistantOutput && !tracking.settled) this.completeTurn(envelope.instanceId);
        break;
      // Process-level errors and exits count only mid-turn. An idle worker
      // waiting for its verifier is hibernated by killing its CLI, and that
      // exit is not a failure; a status-level failure below still is.
      case 'error':
        if (harnessStopDetailsOf(event.details)) {
          if (!tracking.settled) this.settle(envelope.instanceId, tracking, { kind: 'stopped-by-harness', notice: event.message });
        } else if (!event.recoverable && !tracking.settled) {
          if (mayBeUsageLimitError(event)) this.awaitLimitHandling(envelope.instanceId, tracking, event.message);
          else this.fail(envelope.instanceId, event.message);
        }
        break;
      case 'exit':
        if (event.code !== 0 && !tracking.settled) {
          this.fail(
            envelope.instanceId,
            `instance exited with ${event.signal ? `signal ${event.signal}` : `code ${event.code ?? 'unknown'}`}`,
          );
        }
        break;
      default:
        break;
    }
  }

  private handleLimitParked({ instanceId, provider, resumeAt, assumedReset }: ProviderLimitParkedEvent): void {
    const tracking = this.tracking.get(instanceId);
    if (!tracking || tracking.settled) return;
    this.settle(instanceId, tracking, limitOutcome(provider, assumedReset ? null : resumeAt));
  }

  /**
   * Harness publishes a turn's error before, in the same task, its limit handling parks the session or starts moving it to
   * another account, so decide the turn once that has run. A park settles it on its own event (or the session is held by
   * then); a move decides it in `awaitMove`; an error nothing took charge of is a failure, reported with its own message
   * even when the session's failure status comes first.
   */
  private awaitLimitHandling(instanceId: string, tracking: Tracking, reason: string): void {
    if (tracking.limitError !== null) return;
    tracking.limitError = reason;
    setImmediate(() => {
      if (this.tracking.get(instanceId) !== tracking || tracking.settled || tracking.awaitingMove) return;
      const move = (this.accountMoves ?? getInstanceProviderLimitHandler()).accountMoveSettled(instanceId);
      if (move) {
        this.awaitMove(instanceId, tracking, move);
        return;
      }
      const held = this.heldLimit(instanceId);
      if (held) this.settle(instanceId, tracking, held);
      else this.fail(instanceId, reason);
    });
  }

  /** The account move sent the interrupted turn on but the send failed, so that turn never runs. */
  private handleResendFailed(instanceId: string): void {
    const tracking = this.tracking.get(instanceId);
    if (!tracking || tracking.settled) return;
    this.settle(instanceId, tracking, { kind: 'failed', reason: ACCOUNT_RESEND_FAILED });
  }

  private handleInstanceEvent(envelope: InstanceEventEnvelope): void {
    if (!this.tracking.has(envelope.instanceId)) return;
    const event = envelope.event;
    if (event.kind === 'removed') {
      this.fail(envelope.instanceId, 'instance was removed');
    } else if (event.kind === 'status_changed') {
      this.applyStatus(envelope.instanceId, event.status);
    }
  }

  private applyStatus(instanceId: string, status: InstanceStatus): void {
    const tracking = this.tracking.get(instanceId);
    if (!tracking) return;
    if (AUTOMATION_FAILURE_STATUSES.has(status)) {
      if (this.appShuttingDown) return;
      this.fail(instanceId, tracking.limitError ?? `instance entered ${status}`);
      return;
    }
    if (WORKING_STATUSES.has(status)) tracking.completionBlocked = false;
    if (WORKING_STATUSES.has(status) && tracking.settledBy === 'needs-input') {
      // James answered the worker directly; watch the turn that answer started.
      this.tracking.set(instanceId, emptyTracking());
      return;
    }
    if (tracking.settled) return;
    if (AUTOMATION_WAIT_STATUSES.has(status)) {
      this.settle(instanceId, tracking, {
        kind: 'needs-input',
        status,
        lastAssistantOutput: tracking.lastAssistantOutput,
      });
      return;
    }
    if (status === 'idle' && tracking.seenAssistantOutput) {
      this.completeTurn(instanceId);
    }
  }

  private completeTurn(instanceId: string): void {
    const tracking = this.tracking.get(instanceId);
    if (!tracking || tracking.settled || tracking.awaitingMove || tracking.limitError !== null) return;
    if (this.backgroundWork?.hasInhibitor(instanceId)) {
      tracking.completionBlocked = true;
      return;
    }
    tracking.completionBlocked = false;
    // The adapter reports a turn's end (complete, then idle) before, in the same task, Harness handles a usage limit read
    // from that turn's own data (a structured quota or live usage) with ordinary text, so the park or account move it
    // starts there must decide the turn: judge it a tick later.
    queueMicrotask(() => this.decideTurnEnd(instanceId, tracking));
  }

  private decideTurnEnd(instanceId: string, tracking: Tracking): void {
    if (this.tracking.get(instanceId) !== tracking || tracking.settled || tracking.awaitingMove) return;
    const move = (this.accountMoves ?? getInstanceProviderLimitHandler()).accountMoveSettled(instanceId);
    if (move) {
      this.awaitMove(instanceId, tracking, move);
      return;
    }
    // The park event can arrive after the interrupted turn went idle, so a session already held on a limit is one too.
    const notice = classifyFinalOutputProviderLimit(tracking.lastAssistantOutput ?? undefined);
    this.settle(
      instanceId,
      tracking,
      this.heldLimit(instanceId)
        ?? (notice ? { kind: 'provider-limit', notice, resumeAt: null } : { kind: 'turn-complete', lastAssistantOutput: tracking.lastAssistantOutput }),
    );
  }

  /**
   * A failed move parks the session (its park event settles the turn as a limit) or leaves it, and the turn is then
   * judged as usual; a turn that errored on the limit is a provider limit then, since the move began because of it. A move
   * that sent the turn on leaves this turn running there, so only that turn's own end counts.
   */
  private awaitMove(instanceId: string, tracking: Tracking, move: Promise<boolean>): void {
    tracking.awaitingMove = true;
    const decide = (sentOn: boolean): void => {
      if (this.tracking.get(instanceId) !== tracking) return;
      tracking.awaitingMove = false;
      if (tracking.settled) return;
      if (sentOn) {
        tracking.seenAssistantOutput = false;
        tracking.lastAssistantOutput = null;
        tracking.limitError = null;
        return;
      }
      if (tracking.limitError === null) this.completeTurn(instanceId);
      else this.settle(instanceId, tracking, this.heldLimit(instanceId) ?? { kind: 'provider-limit', notice: `${PROVIDER_LIMIT_ERROR_PREFIX} ${tracking.limitError}`, resumeAt: null });
    };
    move.then(decide, () => decide(false));
  }

  /** The outcome for a session Harness is holding on a provider limit right now, or null. */
  private heldLimit(instanceId: string): Extract<PlanQueueTurnOutcome, { kind: 'provider-limit' }> | null {
    const held = this.source.getInstance(instanceId)?.waitReason;
    return held?.kind === 'quota-park' && held.provider !== undefined && held.resumeAt !== undefined
      ? limitOutcome(held.provider, held.assumedReset ? null : held.resumeAt)
      : null;
  }

  /** A failure is reported even for a settled turn: the instance is gone either way. */
  private fail(instanceId: string, reason: string): void {
    if (this.appShuttingDown) return;
    if (!this.tracking.has(instanceId)) return;
    this.tracking.delete(instanceId);
    this.onOutcome(instanceId, { kind: 'failed', reason });
  }

  private settle(instanceId: string, tracking: Tracking, outcome: PlanQueueTurnOutcome): void {
    if (this.appShuttingDown) return;
    tracking.settled = true;
    tracking.settledBy = outcome.kind;
    if (outcome.kind === 'turn-complete') {
      const metadata = this.source.getInstance(instanceId)?.metadata;
      getLogger('PlanQueueTurns').info('Queue round activity', {
        instanceId, itemId: metadata?.['planQueueItemId'], runId: metadata?.['planQueueRunId'],
        activity: this.getTurnActivity(instanceId),
      });
    }
    this.onOutcome(instanceId, outcome);
  }
}

/** A held session's outcome. `resumeAt` null when Harness guessed the hold, so the queue never treats the guess as a reset. */
function limitOutcome(provider: string, resumeAt: number | null): Extract<PlanQueueTurnOutcome, { kind: 'provider-limit' }> {
  return { kind: 'provider-limit', notice: providerLimitParkedRunError(provider, resumeAt), resumeAt };
}

function toolOutputId(event: { messageId?: string; metadata?: Record<string, unknown> }): string {
  const id = event.metadata?.['id'] ?? event.metadata?.['toolCallId'];
  return typeof id === 'string' && id ? id : (event.messageId ?? '');
}

function emptyTracking(): Tracking {
  return { toolCalls: new Set<string>(), outputCharacters: 0, observedOutput: false,
    seenAssistantOutput: false, lastAssistantOutput: null, settled: false, settledBy: null, completionBlocked: false, awaitingMove: false,
    limitError: null };
}

/** Why a verifier without a verdict stopped, kept distinct for queue reports. */
export function unreportedVerifierReason(outcome: PlanQueueTurnOutcome): string {
  switch (outcome.kind) {
    case 'failed': return `the verifier failed: ${outcome.reason}`;
    case 'provider-limit': return 'the verifier stopped at a usage limit before reporting a verdict';
    case 'stopped-by-harness': return outcome.notice;
    case 'needs-input': return 'the verifier asked a question instead of reporting a verdict';
    case 'turn-complete': return 'the verifier ended its turn without reporting a verdict';
  }
}
