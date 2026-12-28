import type { EventEmitter } from 'events';
import type { ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import type { AggregatedReview } from '../../shared/types/cross-model-review.types';
import type { Instance } from '../../shared/types/instance.types';
import { reviewHasRemoteConcerns } from '../../shared/utils/cross-model-review-concerns';
import { buildSecondOpinionFollowUp } from '../../shared/utils/second-opinion-follow-up';
import { getLogger } from '../logging/logger';
import { logPromptInjection } from '../logging/prompt-injection-log';
import { isMainChatSession } from '../orchestration/automatic-review-skip';
import type { InstanceAnnounceThenHaltContinuationHost } from './instance-announce-then-halt-continuation';
import type { InstanceContinuationDispatch } from './instance-continuation-dispatch';

const logger = getLogger('InstanceSecondOpinionFollowUp');

/** What the app supplies: where second opinions are announced, the setting, and who to tell once concerns are sent. */
export interface SecondOpinionFollowUpExternals {
  /** Emits `review:result`, `review:started` and `review:dismissed`. */
  reviews: Pick<EventEmitter, 'on' | 'off'>;
  /** The "Send concerns to the agent automatically" setting. */
  enabled(): boolean;
  /** The concerns reached the agent, so the window should stop offering them. */
  sent(review: Pick<AggregatedReview, 'id' | 'instanceId'>): void;
  /** A known provider limit is holding this session's sends, or moving the session to another account. */
  heldByProviderLimit(instanceId: string): boolean;
}

interface WaitingReview {
  review: AggregatedReview;
  prompt: string;
  /** The session was asleep when the second opinion finished, so it may be woken for it. One that falls asleep later is left asleep. */
  mayWake: boolean;
  /** The provider accepted the message; a failure after that must not send it twice. */
  committed: boolean;
  /** The app has been told these concerns reached the agent. */
  reported: boolean;
}

/**
 * Sends a second opinion's concerns back to the agent that was reviewed, so nobody has to open the session and
 * click "Ask … to fix these". There is no limit on rounds (James, 25 Dec 2026: correct over cheap). A chain ends
 * when a second opinion finds nothing, or when the agent's reply changes no files and so gets no second opinion.
 *
 * One review waits per session. It is sent as soon as the session can take it, and dropped when a newer second
 * opinion starts, the person types, or they dismiss it. Only the newest second opinion started for a session is
 * ever sent: an older one that finishes late is ignored, as it is on screen.
 *
 * A turn's completion revokes every queued automatic message (`InstanceContinuationDispatch.observeEnding`), and the
 * idle state can be announced before or after that completion. So both are triggers, and a trigger that lands while
 * an attempt is in flight makes that attempt run once more if it did not send.
 *
 * While a known provider limit holds the session nothing is attempted, and the concerns are tried again when the
 * hold lifts. A hold lifts with a session update, not a change of state, so that is a third trigger for held sessions.
 */
export class InstanceSecondOpinionFollowUp {
  private readonly waiting = new Map<string, WaitingReview>();
  /** The newest second opinion started for each session. */
  private readonly newest = new Map<string, string>();
  /** The attempt in flight for each session, and whether another trigger arrived while it ran. */
  private readonly attempts = new Map<string, { again: boolean }>();
  /** Sessions whose concerns are waiting for a provider-limit hold to lift. */
  private readonly held = new Set<string>();
  private started = false;

  private readonly onResult = (review: AggregatedReview): void => {
    if (this.newest.get(review.instanceId) !== review.id) return;
    this.waiting.delete(review.instanceId);
    const instance = this.host.getInstance(review.instanceId);
    if (!instance || !this.externals.enabled() || !isMainChatSession(instance, this.isLoopChat(instance.id)) || !reviewHasRemoteConcerns(review)) return;
    const prompt = buildSecondOpinionFollowUp(review);
    if (!prompt) return;
    this.waiting.set(review.instanceId, { review, prompt, mayWake: instance.status === 'hibernated', committed: false, reported: false });
    void this.send(review.instanceId);
  };

  private readonly onStarted = ({ instanceId, reviewId }: { instanceId: string; reviewId: string }): void => {
    this.newest.set(instanceId, reviewId);
    this.waiting.delete(instanceId);
  };

  private readonly onDismissed = ({ instanceId, reviewId }: { instanceId: string; reviewId: string }): void => {
    if (this.waiting.get(instanceId)?.review.id === reviewId) this.waiting.delete(instanceId);
  };

  private readonly onInputStarted = ({ instanceId, autoContinuation }: { instanceId: string; autoContinuation: boolean }): void => {
    // The person's own message, or their click on the button, replaces the review's turn.
    if (!autoContinuation) this.waiting.delete(instanceId);
  };

  private readonly onRemoved = (instanceId: string): void => {
    this.waiting.delete(instanceId);
    this.newest.delete(instanceId);
    this.held.delete(instanceId);
  };

  private readonly onStateChanged = ({ instanceId, status }: { instanceId: string; status: Instance['status'] }): void => {
    if (status === 'idle' || status === 'ready') void this.send(instanceId);
  };

  private readonly onUpdates = ({ updates }: { updates: { instanceId: string }[] }): void => {
    for (const { instanceId } of updates) if (this.held.has(instanceId)) void this.send(instanceId);
  };

  private readonly onProviderEvent = ({ instanceId, event }: ProviderRuntimeEventEnvelope): void => {
    if (event.kind === 'complete') void this.send(instanceId);
  };

  constructor(
    private readonly host: InstanceAnnounceThenHaltContinuationHost,
    private readonly dispatch: InstanceContinuationDispatch,
    private readonly externals: SecondOpinionFollowUpExternals,
    /** A loop runs its own review gates, so its chat never has concerns held for it. */
    private readonly isLoopChat: (instanceId: string) => boolean = () => false,
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.externals.reviews.on('review:result', this.onResult);
    this.externals.reviews.on('review:started', this.onStarted);
    this.externals.reviews.on('review:dismissed', this.onDismissed);
    this.host.on('instance:input-started', this.onInputStarted);
    this.host.on('instance:removed', this.onRemoved);
    this.host.on('instance:state-changed', this.onStateChanged);
    this.host.on('provider:normalized-event', this.onProviderEvent);
    this.host.on('instance:batch-update', this.onUpdates);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.externals.reviews.off('review:result', this.onResult);
    this.externals.reviews.off('review:started', this.onStarted);
    this.externals.reviews.off('review:dismissed', this.onDismissed);
    this.host.off('instance:input-started', this.onInputStarted);
    this.host.off('instance:removed', this.onRemoved);
    this.host.off('instance:state-changed', this.onStateChanged);
    this.host.off('provider:normalized-event', this.onProviderEvent);
    this.host.off('instance:batch-update', this.onUpdates);
    this.held.clear();
    this.waiting.clear();
    this.newest.clear();
    this.attempts.clear();
  }

  private async send(instanceId: string): Promise<void> {
    const inFlight = this.attempts.get(instanceId);
    if (inFlight) {
      inFlight.again = true;
      return;
    }
    this.held.delete(instanceId);
    const entry = this.waiting.get(instanceId);
    const instance = this.host.getInstance(instanceId);
    if (!entry || !instance) return;
    if (!this.externals.enabled()) {
      this.waiting.delete(instanceId);
      return;
    }
    // A busy session is left alone: a message queued now would be revoked when its turn completes.
    const { status } = instance;
    if (status !== 'idle' && status !== 'ready' && !(status === 'hibernated' && entry.mayWake)) return;
    if (this.deliveredElsewhere(instance, entry)) {
      this.delivered(instanceId, entry);
      return;
    }
    if (this.externals.heldByProviderLimit(instanceId)) {
      this.held.add(instanceId);
      return;
    }
    // A hold can outlast a lot of work: the agent restarts itself when its background jobs finish.
    const repliedSince = instance.outputBuffer.some((message) => message.type === 'assistant'
      && message.timestamp > (entry.review.reviewStartedAt ?? entry.review.timestamp));
    const prompt = buildSecondOpinionFollowUp(entry.review, { repliedSince }) ?? entry.prompt;
    const reservation = this.dispatch.reserve({
      instanceId, trigger: 'second-opinion', requestCount: instance.requestCount,
      prompt, internalSource: 'second-opinion-follow-up',
      isCurrent: () => this.started && this.waiting.get(instanceId) === entry && this.externals.enabled(),
      onCommitted: () => { entry.committed = true; },
    });
    // Not now: the session is held, or another automatic reply owns this turn. The next trigger tries again.
    if (!reservation) return;
    entry.prompt = prompt;
    const attempt = { again: false };
    this.attempts.set(instanceId, attempt);
    try {
      logPromptInjection('secondOpinionFollowUp', entry.prompt, instanceId);
      // The settle wait is for a turn that has just ended. A sleeping or just-woken session never counts as
      // settled, so waiting for it would time out and the owner would never reach its wake step.
      await this.dispatch.dispatch(reservation, { settle: status === 'idle' });
    } catch (error) {
      logger.warn('Second-opinion concerns could not be sent', { instanceId, error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (this.attempts.get(instanceId) === attempt) this.attempts.delete(instanceId);
    }
    if (entry.committed) this.delivered(instanceId, entry);
    // Run again for a newer second opinion that finished during this attempt, or for a trigger that arrived while
    // this attempt was being revoked. Neither has another event of its own to start from.
    const next = this.waiting.get(instanceId);
    if (!next) return;
    if (next !== entry || attempt.again) void this.send(instanceId);
    // This send was the one that met the limit: wait for the hold it started to lift.
    else if (this.externals.heldByProviderLimit(instanceId)) this.held.add(instanceId);
  }

  /**
   * A send that meets a known provider limit is kept by the limit funnel, which sends it itself after an account
   * switch, an automatic resume or a click on Resume. Its message in the conversation is the proof, so these concerns
   * are not sent a second time. Without one of those the funnel only releases the hold, and this listener sends.
   */
  private deliveredElsewhere(instance: Instance, entry: WaitingReview): boolean {
    return instance.outputBuffer.some((message) => message.timestamp >= entry.review.timestamp
      && message.metadata?.internalInput?.source === 'second-opinion-follow-up' && message.content === entry.prompt);
  }

  private delivered(instanceId: string, entry: WaitingReview): void {
    if (this.waiting.get(instanceId) === entry) this.waiting.delete(instanceId);
    if (entry.reported) return;
    entry.reported = true;
    logger.info('Sent second-opinion concerns to the agent', { instanceId, reviewId: entry.review.id });
    try {
      this.externals.sent(entry.review);
    } catch (error) {
      // The concerns are with the agent either way; only the record and the window's update were lost.
      logger.warn('Could not record that second-opinion concerns were sent', { instanceId, error: error instanceof Error ? error.message : String(error) });
    }
  }
}
