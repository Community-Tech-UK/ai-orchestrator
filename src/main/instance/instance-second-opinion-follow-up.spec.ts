import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AggregatedReview, ReviewResult } from '../../shared/types/cross-model-review.types';
import type { Instance } from '../../shared/types/instance.types';
import { buildSecondOpinionFollowUp } from '../../shared/utils/second-opinion-follow-up';
import { InstanceAsyncWorkRegistry } from './instance-async-work-registry';
import type { InstanceAnnounceThenHaltContinuationHost } from './instance-announce-then-halt-continuation';
import { InstanceContinuationDispatch } from './instance-continuation-dispatch';
import { InstanceContinuationRuntime } from './instance-continuation-runtime';
import { InstanceSecondOpinionFollowUp } from './instance-second-opinion-follow-up';
import { INSTANCE_SETTLED_STATUSES } from './instance-state-machine';

vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));

const score = (issues: string[] = []) => ({ score: 4, issues, reasoning: 'Checked' });
function reviewer(patch: Partial<ReviewResult> = {}): ReviewResult {
  return { reviewerId: 'codex', reviewType: 'structured', overallVerdict: 'CONCERNS', summary: '', timestamp: 0, durationMs: 1, parseSuccess: true,
    scores: { correctness: score(['Retry counter never resets']), completeness: score(), security: score(), consistency: score() }, ...patch };
}
function review(id = 'review-1', reviews: ReviewResult[] = [reviewer()]): AggregatedReview {
  return { id, instanceId: 'root', outputType: 'code', reviewDepth: 'structured', hasDisagreement: false, timestamp: 0, reviews };
}
const clean = reviewer({ overallVerdict: 'APPROVE', scores: { correctness: score(), completeness: score(), security: score(), consistency: score() } });

describe('second-opinion concerns sent to the agent automatically', () => {
  let events: EventEmitter;
  let reviews: EventEmitter;
  let instance: Instance;
  let host: InstanceAnnounceThenHaltContinuationHost;
  let dispatch: InstanceContinuationDispatch;
  let followUp: InstanceSecondOpinionFollowUp;
  let inputs: { prompt: string; internalSource?: string }[];
  let enabled: boolean;
  let paused: boolean;
  let looping: boolean;
  let limitHold: boolean;
  let sent: ReturnType<typeof vi.fn<(review: Pick<AggregatedReview, 'id' | 'instanceId'>) => void>>;
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  /** A second opinion runs and finishes: the service always announces the start before the result. */
  const finish = (value: AggregatedReview): void => {
    reviews.emit('review:started', { instanceId: 'root', reviewId: value.id });
    reviews.emit('review:result', value);
  };
  const becomeIdle = (): void => {
    instance.status = 'idle';
    events.emit('instance:state-changed', { instanceId: 'root', status: 'idle' });
  };

  beforeEach(() => {
    events = new EventEmitter();
    reviews = new EventEmitter();
    instance = { id: 'root', parentId: null, launchMode: 'orchestrated', provider: 'claude', sessionId: 'session',
      adapterGeneration: 1, status: 'idle', requestCount: 3, lastActivity: 0, outputBuffer: [] } as unknown as Instance;
    inputs = [];
    enabled = true;
    paused = false;
    looping = false;
    limitHold = false;
    sent = vi.fn<(review: Pick<AggregatedReview, 'id' | 'instanceId'>) => void>();
    const adapter = {};
    host = {
      on: events.on.bind(events), off: events.off.bind(events),
      getInstance: (instanceId) => (instanceId === 'root' ? instance : undefined),
      getAdapter: () => adapter,
      // Like the real tracker, which never counts a sleeping or just-woken session as settled (it times out).
      waitForInstanceSettled: async () => {
        if (!INSTANCE_SETTLED_STATUSES.has(instance.status)) throw new Error('Timed out waiting for the session to settle');
        return instance;
      },
      sendInput: async (_id, prompt, _attachments, options) => {
        events.emit('instance:input-started', { instanceId: 'root', autoContinuation: true });
        options?.beforeProviderDispatch?.();
        instance.requestCount += 1;
        instance.status = 'busy';
        inputs.push({ prompt, internalSource: options?.internalSource });
      },
    };
    dispatch = new InstanceContinuationDispatch(new InstanceAsyncWorkRegistry(), host, () => looping, () => paused);
    dispatch.start();
    followUp = new InstanceSecondOpinionFollowUp(host, dispatch, { reviews, enabled: () => enabled, sent, heldByProviderLimit: () => limitHold }, () => looping);
    followUp.start();
  });
  afterEach(() => { followUp.stop(); dispatch.stop(); });

  it('sends the button\'s message as a Harness message and tells the window', async () => {
    const value = review();
    finish(value);
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0]).toEqual({ prompt: buildSecondOpinionFollowUp(value), internalSource: 'second-opinion-follow-up' });
    expect(inputs[0].prompt).toContain('- Retry counter never resets');
    await vi.waitFor(() => expect(sent).toHaveBeenCalledWith(value));
    expect(sent).toHaveBeenCalledOnce();
  });

  it('has no limit on rounds', async () => {
    for (let round = 1; round <= 12; round += 1) {
      becomeIdle();
      finish(review(`review-${round}`));
      await vi.waitFor(() => expect(inputs).toHaveLength(round));
    }
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(12));
  });

  it.each([
    ['the setting is off', (): void => { enabled = false; }, (): AggregatedReview => review()],
    ['every remote reviewer approved', (): void => undefined, (): AggregatedReview => review('review-1', [clean])],
    ['only the local advisory reviewer has concerns', (): void => undefined, (): AggregatedReview => review('review-1', [clean, reviewer({ source: 'local' })])],
    ['the concerns leave nothing to say', (): void => undefined,
      (): AggregatedReview => review('review-1', [reviewer({ scores: { correctness: score(), completeness: score(), security: score(), consistency: score() } })])],
    ['the session was started by another session', (): void => { instance.parentId = 'parent'; }, (): AggregatedReview => review()],
    ['the session is a Plan Queue worker', (): void => { instance.metadata = { planQueueRunId: 'run' }; }, (): AggregatedReview => review()],
    ['the session runs on another computer', (): void => { instance.executionLocation = { type: 'remote', nodeId: 'pc' }; }, (): AggregatedReview => review()],
    ['a loop is running in the session', (): void => { looping = true; }, (): AggregatedReview => review()],
  ])('sends nothing when %s', async (_name, arrange, value) => {
    arrange();
    finish(value());
    await flush();
    // Nothing is held for later either: once the loop is over, an idle session still gets no message.
    looping = false;
    becomeIdle();
    await flush();
    expect(inputs).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
  });

  it('holds concerns while Harness is paused and sends them at the next idle after it resumes', async () => {
    paused = true;
    finish(review());
    becomeIdle();
    await flush();
    expect(inputs).toEqual([]);
    paused = false;
    becomeIdle();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
  });

  it('waits for a busy session and sends when it is next idle', async () => {
    instance.status = 'waiting_for_permission';
    finish(review());
    await flush();
    expect(inputs).toEqual([]);
    becomeIdle();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
  });

  it.each([
    ['the person types or clicks the button', (): void => { events.emit('instance:input-started', { instanceId: 'root', autoContinuation: false }); }],
    ['a newer second opinion starts', (): void => { reviews.emit('review:started', { instanceId: 'root', reviewId: 'review-2' }); }],
    ['the person dismisses the review', (): void => { reviews.emit('review:dismissed', { instanceId: 'root', reviewId: 'review-1' }); }],
    ['the session is removed', (): void => { events.emit('instance:removed', 'root'); }],
    ['the setting is turned off', (): void => { enabled = false; }],
  ])('drops waiting concerns when %s', async (_name, act) => {
    instance.status = 'waiting_for_permission';
    finish(review());
    await flush();
    act();
    becomeIdle();
    await flush();
    expect(inputs).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
  });

  it('keeps waiting concerns when a different review is dismissed, and through automatic turns', async () => {
    instance.status = 'busy';
    finish(review());
    await flush();
    reviews.emit('review:dismissed', { instanceId: 'root', reviewId: 'another-review' });
    events.emit('instance:input-started', { instanceId: 'root', autoContinuation: true });
    becomeIdle();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
  });

  // 28 December 2026: notes held at 05:20 while background work ran were sent at 09:29 as if about the latest reply.
  it.each([
    ['has replied since the review started', 2_000, true],
    ['has not replied since the review started', 500, false],
  ])('words held concerns for an agent that %s', async (_name, repliedAt, repliedSince) => {
    const value = { ...review(), reviewStartedAt: 1_000, timestamp: 1_500 };
    instance.status = 'busy';
    finish(value);
    instance.outputBuffer.push({ id: 'reply', type: 'assistant', timestamp: repliedAt, content: 'Done.' });
    becomeIdle();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0].prompt).toBe(buildSecondOpinionFollowUp(value, { repliedSince }));
  });

  it('replaces waiting concerns with a newer result', async () => {
    instance.status = 'busy';
    finish(review('review-1'));
    const newer = review('review-2', [reviewer({ criticalIssues: ['Newer note'] })]);
    finish(newer);
    becomeIdle();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0].prompt).toContain('Newer note');
    await vi.waitFor(() => expect(sent).toHaveBeenCalledWith(newer));
    expect(sent).toHaveBeenCalledOnce();
  });

  it('sends a result that arrived while an earlier one was being sent', async () => {
    let settle!: () => void;
    let waits = 0;
    host.waitForInstanceSettled = async () => {
      if (++waits === 1) await new Promise<void>((resolve) => { settle = resolve; });
      return instance;
    };
    finish(review('review-1'));
    await vi.waitFor(() => expect(waits).toBe(1));
    const newer = review('review-2', [reviewer({ criticalIssues: ['Newer note'] })]);
    finish(newer);
    settle();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0].prompt).toContain('Newer note');
    await vi.waitFor(() => expect(sent).toHaveBeenCalledWith(newer));
    expect(sent).toHaveBeenCalledOnce();
  });

  it('sends after the turn\'s completion revokes a message queued at idle', async () => {
    let settle!: () => void;
    let waits = 0;
    host.waitForInstanceSettled = async (_id, options) => {
      if (++waits === 1) {
        await new Promise<void>((resolve, reject) => {
          settle = resolve;
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return instance;
    };
    instance.status = 'busy';
    finish(review());
    becomeIdle();
    await vi.waitFor(() => expect(waits).toBe(1));
    // The same turn's completion arrives after its idle state and revokes every queued automatic message.
    dispatch.observeEnding('root', { reason: 'completed', evidence: 'native_completed' });
    events.emit('provider:normalized-event', { instanceId: 'root', event: { kind: 'complete' } });
    settle();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
  });

  it('leaves a busy session alone and sends when its turn completes before it is announced idle', async () => {
    instance.status = 'busy';
    finish(review());
    events.emit('provider:normalized-event', { instanceId: 'root', event: { kind: 'complete' } });
    await flush();
    expect(inputs).toEqual([]);
    expect(dispatch.hasPending('root')).toBe(false);
    becomeIdle();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
  });

  it('wakes a sleeping session for a second opinion that has just finished, but not because it fell asleep', async () => {
    host.wakeInstance = vi.fn(async () => { instance.status = 'idle'; });
    instance.status = 'waiting_for_permission';
    finish(review('review-1'));
    instance.status = 'hibernated';
    events.emit('instance:state-changed', { instanceId: 'root', status: 'hibernated' });
    await flush();
    expect(host.wakeInstance).not.toHaveBeenCalled();
    finish(review('review-2'));
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    expect(host.wakeInstance).toHaveBeenCalledOnce();
  });

  it('sends to a session that was restored and is ready for its first message', async () => {
    instance.status = 'ready';
    finish(review());
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
  });

  it('ignores an older second opinion that finishes after a newer one has started', async () => {
    reviews.emit('review:started', { instanceId: 'root', reviewId: 'review-1' });
    reviews.emit('review:started', { instanceId: 'root', reviewId: 'review-2' });
    reviews.emit('review:result', review('review-1'));
    await flush();
    expect(inputs).toEqual([]);
    const newer = review('review-2', [reviewer({ criticalIssues: ['Newer note'] })]);
    reviews.emit('review:result', newer);
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0].prompt).toContain('Newer note');
    await vi.waitFor(() => expect(sent).toHaveBeenCalledWith(newer));
    expect(sent).toHaveBeenCalledOnce();
  });

  describe('when a known provider limit holds the session', () => {
    let attempts: number;
    beforeEach(() => {
      attempts = 0;
      const deliver = host.sendInput;
      // The limit funnel keeps the first send, holds the session and returns normally; nothing reaches the provider.
      host.sendInput = async (...args) => {
        if (++attempts === 1) {
          events.emit('instance:input-started', { instanceId: 'root', autoContinuation: true });
          limitHold = true;
          return;
        }
        await deliver(...args);
      };
    });
    const funnelDelivers = (value: AggregatedReview, timestamp: number): void => {
      instance.outputBuffer.push({ id: 'held', type: 'system', timestamp, content: buildSecondOpinionFollowUp(value)!,
        metadata: { internalInput: { actor: 'harness', source: 'second-opinion-follow-up' } } });
    };
    const holdLifts = (): void => {
      limitHold = false;
      events.emit('instance:batch-update', { updates: [{ instanceId: 'other' }, { instanceId: 'root' }] });
    };

    it('does not send the concerns again once the limit funnel has delivered them', async () => {
      const value = review();
      finish(value);
      await vi.waitFor(() => expect(attempts).toBe(1));
      becomeIdle();
      await flush();
      expect(attempts).toBe(1);
      expect(sent).not.toHaveBeenCalled();
      // An account switch, an automatic resume or a click on Resume: the funnel sends what it kept.
      limitHold = false;
      funnelDelivers(value, Date.now());
      events.emit('provider:normalized-event', { instanceId: 'root', event: { kind: 'complete' } });
      becomeIdle();
      await vi.waitFor(() => expect(sent).toHaveBeenCalledWith(value));
      becomeIdle();
      await flush();
      expect(attempts).toBe(1);
      expect(inputs).toEqual([]);
      expect(sent).toHaveBeenCalledOnce();
    });

    it('sends them itself when the funnel only releases the hold', async () => {
      const value = { ...review(), timestamp: 1_000 };
      // The same notes from an earlier round are not proof that this round's were delivered.
      funnelDelivers(value, 500);
      finish(value);
      await vi.waitFor(() => expect(attempts).toBe(1));
      becomeIdle();
      events.emit('instance:batch-update', { updates: [{ instanceId: 'root' }] });
      await flush();
      expect(attempts).toBe(1);
      holdLifts();
      await vi.waitFor(() => expect(inputs).toHaveLength(1));
      await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    });

    it('attempts nothing for a session that is already held, and sends when the hold lifts', async () => {
      limitHold = true;
      finish(review());
      becomeIdle();
      await flush();
      expect(attempts).toBe(0);
      holdLifts();
      // The first send after the lift is the one this test's funnel keeps; the hold it starts lifts in turn.
      await vi.waitFor(() => expect(attempts).toBe(1));
      holdLifts();
      await vi.waitFor(() => expect(inputs).toHaveLength(1));
      await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    });

    it('ignores session updates for sessions that are not waiting on a hold', async () => {
      instance.status = 'waiting_for_permission';
      finish(review());
      events.emit('instance:batch-update', { updates: [{ instanceId: 'root' }] });
      instance.status = 'idle';
      events.emit('instance:batch-update', { updates: [{ instanceId: 'root' }] });
      await flush();
      expect(attempts).toBe(0);
    });
  });

  it('keeps working when recording a sent review fails', async () => {
    sent.mockImplementationOnce(() => { throw new Error('ledger unavailable'); });
    finish(review('review-1'));
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    becomeIdle();
    finish(review('review-2'));
    await vi.waitFor(() => expect(inputs).toHaveLength(2));
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
  });

  it('does not send twice when the provider fails after accepting the message', async () => {
    host.sendInput = async (_id, prompt, _attachments, options) => {
      options?.beforeProviderDispatch?.();
      instance.requestCount += 1;
      inputs.push({ prompt, internalSource: options?.internalSource });
      throw new Error('provider failed after admission');
    };
    finish(review());
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    becomeIdle();
    await flush();
    expect(inputs).toHaveLength(1);
  });

  it('stops listening when stopped', async () => {
    const stateListeners = events.listenerCount('instance:state-changed');
    followUp.stop();
    finish(review());
    becomeIdle();
    await flush();
    expect(inputs).toEqual([]);
    expect(reviews.listenerCount('review:result')).toBe(0);
    expect(events.listenerCount('instance:state-changed')).toBe(stateListeners - 1);
  });

  it('is started and stopped by the shared continuation runtime when the app supplies its externals', async () => {
    followUp.stop();
    dispatch.stop();
    const runtime = new InstanceContinuationRuntime(new InstanceAsyncWorkRegistry(), host, () => false, () => false, 0, undefined,
      { reviews, enabled: () => true, sent, heldByProviderLimit: () => false });
    runtime.start();
    finish(review());
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    runtime.stop();
    expect(reviews.listenerCount('review:result')).toBe(0);
  });
});
