import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const log = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('../logging/logger', () => ({ getLogger: () => log }));
import { getSelfWakeupTracker, SelfWakeupTracker } from './self-wakeup-tracker';
import type { ClaudeSelfWakeupEvent } from '../cli/adapters/claude-cli-self-wakeup';

function request(now: number, id = 'stub-tool'): Extract<ClaudeSelfWakeupEvent, { kind: 'requested' }> {
  return { kind: 'requested', toolUseId: id, requestedAt: now, delaySeconds: 90, dueAt: now + 90_000, reason: 'stub reason' };
}
describe('self wakeup tracker', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-10T12:00:00Z')); SelfWakeupTracker._resetForTesting(); log.info.mockClear(); });
  afterEach(() => { SelfWakeupTracker._resetForTesting(); vi.useRealTimers(); });
  it('clears a pending wakeup by stop', () => {
    const tracker = getSelfWakeupTracker(); tracker.observe('session', request(Date.now()));
    tracker.observe('session', { kind: 'stopped', toolUseId: 'stop', requestedAt: Date.now() });
    expect(tracker.hasPending('session')).toBe(false);
  });
  it('expires exactly ten minutes after due time', () => {
    const tracker = getSelfWakeupTracker(); tracker.observe('session', request(Date.now()));
    vi.advanceTimersByTime(690_000 - 1); expect(tracker.hasPending('session')).toBe(true);
    vi.advanceTimersByTime(1); expect(tracker.hasPending('session')).toBe(false);
  });
  it('tallies per UTC day and does not count duplicate event delivery', () => {
    const tracker = getSelfWakeupTracker(); const event = request(Date.now());
    tracker.observe('session', event); tracker.observe('session', event);
    expect(tracker.tally('2026-10-10')).toBe(1);
    vi.advanceTimersByTime(24 * 60 * 60_000); tracker.observe('session', request(Date.now(), 'second'));
    expect(tracker.tally('2026-10-11')).toBe(1);
    expect(log.info).toHaveBeenCalledTimes(2);
  });
  it('termination reports a pending wakeup only once', () => {
    const tracker = getSelfWakeupTracker(); tracker.observe('session', request(Date.now()));
    expect(tracker.endSession('session')?.content).toBe('Claude stopped running before its wake-up was due, so the wake-up will not happen.');
    expect(tracker.endSession('session')).toBeNull();
  });
  it('never keeps or logs a prompt carried by an oversized transport object', () => {
    const tracker = getSelfWakeupTracker();
    tracker.observe('session', { ...request(Date.now()), prompt: 'PRIVATE_PROMPT_PLACEHOLDER' } as unknown as ClaudeSelfWakeupEvent);
    expect(JSON.stringify([...(tracker as unknown as { pending: Map<string, unknown> }).pending.values()])).not.toContain('PRIVATE_PROMPT_PLACEHOLDER');
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('PRIVATE_PROMPT_PLACEHOLDER');
  });
});


describe('pending wake-up changes', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-10T12:00:00Z')); SelfWakeupTracker._resetForTesting(); });
  afterEach(() => { SelfWakeupTracker._resetForTesting(); vi.useRealTimers(); });

  function watch(tracker: SelfWakeupTracker): Array<[string, number | null]> {
    const changes: Array<[string, number | null]> = [];
    tracker.onChange((sessionId, dueAt) => changes.push([sessionId, dueAt]));
    return changes;
  }

  it('announces a wake-up when it is set and when it is stopped', () => {
    const tracker = getSelfWakeupTracker(); const changes = watch(tracker); const event = request(Date.now());
    tracker.observe('session', event);
    tracker.observe('session', { kind: 'stopped', toolUseId: 'stop', requestedAt: Date.now() });
    tracker.observe('session', { kind: 'stopped', toolUseId: 'stop-again', requestedAt: Date.now() });
    expect(changes).toEqual([['session', event.dueAt], ['session', null]]);
  });

  it('clears the wake-up when a turn starts once it is due, not before', () => {
    const tracker = getSelfWakeupTracker(); const changes = watch(tracker); const event = request(Date.now());
    tracker.observe('session', event);
    tracker.noteTurnStarted('session', event.dueAt - 60_001);
    expect(tracker.hasPending('session')).toBe(true);
    tracker.noteTurnStarted('session', event.dueAt - 60_000);
    expect(tracker.hasPending('session')).toBe(false);
    expect(changes).toEqual([['session', event.dueAt], ['session', null]]);
  });

  it('keeps a 60 second wake-up set in the first frame of the turn that is just starting', () => {
    const tracker = getSelfWakeupTracker(); const now = Date.now();
    tracker.observe('session', { ...request(now), delaySeconds: 60, dueAt: now + 60_000 });
    tracker.noteTurnStarted('session', now);
    expect(tracker.hasPending('session')).toBe(true);
    tracker.noteTurnStarted('session', now + 59_000);
    expect(tracker.hasPending('session')).toBe(false);
  });

  it('announces the clear when a wake-up expires or its session ends', () => {
    const tracker = getSelfWakeupTracker(); const changes = watch(tracker);
    tracker.observe('expiring', request(Date.now(), 'first'));
    tracker.observe('ending', request(Date.now(), 'second'));
    tracker.endSession('ending');
    // The once-a-minute sweep, with nobody asking, is what clears the expired one.
    vi.advanceTimersByTime(720_000);
    expect(changes.filter(([, dueAt]) => dueAt === null)).toEqual([['ending', null], ['expiring', null]]);
  });

  it('stops announcing once the listener is removed', () => {
    const tracker = getSelfWakeupTracker(); const listener = vi.fn();
    const off = tracker.onChange(listener); off();
    tracker.observe('session', request(Date.now()));
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('refused wakeup outcome', () => {
  afterEach(() => SelfWakeupTracker._resetForTesting());
  it('clears only the matching refused request, preserving a newer one', () => {
    const tracker = getSelfWakeupTracker(); const now = Date.now();
    tracker.observe('session', request(now, 'first'));
    tracker.observe('session', { kind: 'refused', toolUseId: 'first', requestedAt: now });
    expect(tracker.hasPending('session')).toBe(false);
    tracker.observe('session', request(now, 'second'));
    tracker.observe('session', { kind: 'refused', toolUseId: 'old', requestedAt: now });
    expect(tracker.hasPending('session')).toBe(true);
  });
});

describe('lasting wake-up counts (A#185)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-10T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());
  it('reloads earlier counts and saves the whole tally without duplicating delivered requests', () => {
    let saved: Record<string, number> = { '2026-10-10': 2 };
    const store = { load: () => ({ ...saved }), save: (tally: Record<string, number>) => { saved = { ...tally }; } };
    const now = Date.parse('2026-10-10T12:00:00Z');
    const first = new SelfWakeupTracker(store);
    try {
      expect(first.tally('2026-10-10')).toBe(2);
      first.observe('session', request(now));
      first.observe('session', request(now));
      expect(saved).toEqual({ '2026-10-10': 3 });
    } finally { first.dispose(); }
    const second = new SelfWakeupTracker(store);
    try { expect(second.tally('2026-10-10')).toBe(3); }
    finally { second.dispose(); }
  });
});
