import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliResponse } from '../cli/adapters/base-cli-adapter.types';
import { deferResponseUsage, deferUntilResponseUsageSettled } from '../cli/adapters/deferred-response-usage';
import {
  _resetForTesting,
  armLiveTestUsageHold,
  cancelLiveTestUsageHold,
  cancelLiveTestUsageHoldForInstance,
  liveTestUsageHoldStatus,
  offerCompletionToLiveTestUsageHold,
  releaseLiveTestUsageHold,
} from './live-test-usage-hold';

const session = { reasoningEffort: 'max' as 'max' | 'low' | undefined, sessionId: 'session-1', status: 'idle' as const };
const identity = {
  provider: 'claude' as const, reasoningEffort: 'max' as const, sessionId: 'session-1',
  executionLocation: { type: 'local' as const },
};
const turn = (extra: Partial<CliResponse> = {}): CliResponse =>
  ({ id: 'turn', role: 'assistant', content: 'ok', usage: { inputTokens: 10, outputTokens: 2 }, ...extra });
const owned = { value: true };
const arm = (timeoutMs = 1000, instanceId = 'inst-1') =>
  armLiveTestUsageHold(instanceId, timeoutMs, () => session, () => owned.value);

/** Registers what cost booking registers: a callback that runs when the usage settles. */
function observe(response: CliResponse): { held: boolean; booked: ReturnType<typeof vi.fn> } {
  const booked = vi.fn();
  return { held: deferUntilResponseUsageSettled(response, booked), booked };
}

beforeEach(() => {
  vi.useFakeTimers();
  _resetForTesting();
  session.reasoningEffort = 'max';
  session.sessionId = 'session-1';
  owned.value = true;
});
afterEach(() => { _resetForTesting(); vi.useRealTimers(); });

describe('live-test usage hold', () => {
  it('holds the armed turn and books it unchanged only once the effort differs', () => {
    const { holdId } = arm()!;
    const response = turn();
    const before = JSON.stringify(response);
    offerCompletionToLiveTestUsageHold('inst-1', response, identity);
    const { held, booked } = observe(response);

    expect(held).toBe(true);
    expect(liveTestUsageHoldStatus(holdId)).toMatchObject({
      state: 'held', effortAtHold: 'max', sessionIdAtHold: 'session-1', effortAtSettle: null, settledAt: null,
    });
    expect(releaseLiveTestUsageHold(holdId)).toBe('effort_unchanged');
    expect(booked).not.toHaveBeenCalled();

    session.reasoningEffort = 'low';
    session.sessionId = 'session-2';
    expect(releaseLiveTestUsageHold(holdId)).toMatchObject({
      state: 'released', effortAtHold: 'max', effortAtSettle: 'low',
      sessionIdAtHold: 'session-1', sessionIdAtSettle: 'session-2',
    });
    expect(booked).toHaveBeenCalledExactlyOnceWith();
    expect(JSON.stringify(response)).toBe(before);
    expect(releaseLiveTestUsageHold(holdId)).toBe('not_held');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts a cleared effort setting as a change', () => {
    const { holdId } = arm()!;
    offerCompletionToLiveTestUsageHold('inst-1', turn(), identity);
    session.reasoningEffort = undefined;
    expect(releaseLiveTestUsageHold(holdId)).toMatchObject({ state: 'released', effortAtSettle: null });
  });

  it.each([
    ['another session', 'inst-2', turn()],
    ['a turn without usage', 'inst-1', turn({ usage: undefined })],
    ['a turn with an empty usage record', 'inst-1', turn({ usage: {} })],
    ['a turn whose counts and cost are all zero', 'inst-1', turn({ usage: { inputTokens: 0, outputTokens: 0, cost: 0 } })],
    ['a turn reporting only a total, which is never booked', 'inst-1', turn({ usage: { totalTokens: 40 } })],
    ['an errored turn', 'inst-1', turn({ metadata: { turnErrored: true } })],
    ['a compaction turn', 'inst-1', turn({ metadata: { compactionTurn: true } })],
  ])('leaves %s alone and stays armed', (_name, instanceId, response) => {
    const { holdId } = arm()!;
    offerCompletionToLiveTestUsageHold(instanceId, response, identity);
    expect(observe(response).held).toBe(false);
    expect(liveTestUsageHoldStatus(holdId)).toMatchObject({ state: 'armed', heldAt: null });
    expect(releaseLiveTestUsageHold(holdId)).toBe('not_held');
  });

  it.each([
    ['cache reads', { cacheReadTokens: 12 }],
    ['a cost', { cost: 0.02 }],
  ])('holds a turn that reported only %s', (_name, usage) => {
    const { holdId } = arm()!;
    offerCompletionToLiveTestUsageHold('inst-1', turn({ usage }), identity);
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('held');
  });

  it('leaves a turn alone once the session has moved to another provider', () => {
    const { holdId } = arm()!;
    const response = turn();
    offerCompletionToLiveTestUsageHold('inst-1', response, { ...identity, provider: 'opencode' });
    expect(observe(response).held).toBe(false);
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('armed');
  });

  it('leaves a turn alone once the session has moved to another computer', () => {
    const { holdId } = arm()!;
    const response = turn();
    offerCompletionToLiveTestUsageHold('inst-1', response, { ...identity, executionLocation: { type: 'remote', nodeId: 'worker-1' } });
    expect(observe(response).held).toBe(false);
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('armed');
  });

  it('leaves a turn alone, and releases nothing, once the session is no longer owned', () => {
    const { holdId } = arm()!;
    owned.value = false;
    const response = turn();
    offerCompletionToLiveTestUsageHold('inst-1', response, identity);
    expect(observe(response).held).toBe(false);
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('armed');

    owned.value = true;
    offerCompletionToLiveTestUsageHold('inst-1', turn(), identity);
    owned.value = false;
    session.reasoningEffort = 'low';
    expect(releaseLiveTestUsageHold(holdId)).toBe('not_owned');
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('held');
  });

  it('does not take over usage the provider is already holding', () => {
    const { holdId } = arm()!;
    const response = turn();
    const providerSettles = deferResponseUsage(response);
    const { booked } = observe(response);
    offerCompletionToLiveTestUsageHold('inst-1', response, identity);
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('armed');
    providerSettles();
    expect(booked).toHaveBeenCalledExactlyOnceWith();
  });

  it('holds nothing when not armed, and only one turn per arm', () => {
    const unarmed = turn();
    offerCompletionToLiveTestUsageHold('inst-1', unarmed, identity);
    expect(observe(unarmed).held).toBe(false);

    const { holdId } = arm()!;
    offerCompletionToLiveTestUsageHold('inst-1', turn(), identity);
    const second = turn();
    offerCompletionToLiveTestUsageHold('inst-1', second, identity);
    expect(observe(second).held).toBe(false);
    cancelLiveTestUsageHold(holdId);
    const third = turn();
    offerCompletionToLiveTestUsageHold('inst-1', third, identity);
    expect(observe(third).held).toBe(false);
  });

  it('allows one open hold at a time and forgets the old id on the next arm', () => {
    const first = arm()!;
    expect(arm(1000, 'inst-2')).toBeNull();
    offerCompletionToLiveTestUsageHold('inst-1', turn(), identity);
    expect(arm(1000, 'inst-2')).toBeNull();
    cancelLiveTestUsageHold(first.holdId);

    const second = arm(1000, 'inst-2')!;
    expect(second.holdId).not.toBe(first.holdId);
    expect(liveTestUsageHoldStatus(first.holdId)).toBeNull();
    expect(cancelLiveTestUsageHold(first.holdId)).toBeNull();
    expect(releaseLiveTestUsageHold(first.holdId)).toBe('unknown');
    expect(liveTestUsageHoldStatus(second.holdId)?.state).toBe('armed');
  });

  it.each([
    ['cancel', (holdId: string) => { cancelLiveTestUsageHold(holdId); }, 'cancelled'],
    ['session removal', () => { cancelLiveTestUsageHoldForInstance('inst-1'); }, 'cancelled'],
    ['the time limit', () => { vi.advanceTimersByTime(1000); }, 'expired'],
  ])('books a held turn on %s', (_name, end, state) => {
    const { holdId } = arm()!;
    const response = turn();
    offerCompletionToLiveTestUsageHold('inst-1', response, identity);
    const { booked } = observe(response);
    end(holdId);
    expect(booked).toHaveBeenCalledExactlyOnceWith();
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe(state);
    vi.advanceTimersByTime(5000);
    cancelLiveTestUsageHold(holdId);
    expect(booked).toHaveBeenCalledTimes(1);
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe(state);
  });

  it('gives the held turn its own full time limit', () => {
    const { holdId } = arm()!;
    vi.advanceTimersByTime(900);
    offerCompletionToLiveTestUsageHold('inst-1', turn(), identity);
    vi.advanceTimersByTime(999);
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('held');
    vi.advanceTimersByTime(1);
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('expired');
  });

  it('expires an arm no turn answered, so a later turn is not held', () => {
    const { holdId } = arm()!;
    vi.advanceTimersByTime(1000);
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('expired');
    const late = turn();
    offerCompletionToLiveTestUsageHold('inst-1', late, identity);
    expect(observe(late).held).toBe(false);
    expect(arm()).not.toBeNull();
  });

  it('ignores removal of another session', () => {
    const { holdId } = arm()!;
    cancelLiveTestUsageHoldForInstance('inst-2');
    expect(liveTestUsageHoldStatus(holdId)?.state).toBe('armed');
  });
});
