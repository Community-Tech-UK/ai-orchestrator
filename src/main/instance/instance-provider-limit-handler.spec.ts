import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { LoopProviderLimitHandler } from '../orchestration/loop-provider-limit-handler';
import { LoopAccountFailover } from '../providers/account-pool/loop-account-failover';
import { defaultLoopConfig, type LoopState } from '../../shared/types/loop.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { ProviderLimitLedger, createProviderLimitLedgerSchema, type ProviderLimitEvent, type RecordProviderLimitEvent } from '../core/system/provider-limit-ledger';
import { createProviderLimitCommunicationCallbacks, holdQueuedInstanceInput } from './instance-provider-limit-runtime';
import { shouldSkipKnownProviderLimitDispatch } from './instance-communication-provider-limit';
import type { Instance } from '../../shared/types/instance.types';
import { getInstanceProviderLimitHandler, _resetInstanceProviderLimitHandlerForTesting } from './instance-provider-limit-handler';
import {
  InstanceProviderLimitHandler,
  EARLY_RESUME_PROBE_MS,
  ASSUMED_ACCOUNT_LIMIT_MS,
  type InstanceProviderLimitHandlerDeps,
} from './instance-provider-limit-handler';
import { buildProviderLimitContinuationTurn } from './instance-provider-limit-resume-scheduler';
import type { InstanceProvider, InstanceWaitReason } from '../../shared/types/instance.types';
import type { ProviderId, ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';

function makeSnapshot(provider: ProviderId, windows: { used: number; limit: number; resetsAt: number | null }[]): ProviderQuotaSnapshot {
  return {
    provider,
    takenAt: Date.now(),
    source: 'header',
    ok: true,
    windows: windows.map((w, i) => ({
      id: `w${i}`,
      label: `w${i}`,
      unit: 'requests',
      used: w.used,
      limit: w.limit,
      remaining: Math.max(0, w.limit - w.used),
      resetsAt: w.resetsAt,
    })),
  } as ProviderQuotaSnapshot;
}

interface Harness {
  handler: InstanceProviderLimitHandler;
  waitReasons: Map<string, InstanceWaitReason | null>;
  resends: { instanceId: string; prompt: string }[];
  scheduleCalls: number;
  cancels: number;
  enabled: { value: boolean };
  snapshot: { value: ProviderQuotaSnapshot | null };
  resumableIds: Set<string>;
  fireScheduled: (instanceId: string) => void;
  refreshCalls: ProviderId[];
  scheduledRequests: { instanceId: string; historyThreadId?: string; sessionId?: string }[];
}

function makeHarness(overrides: Partial<InstanceProviderLimitHandlerDeps> = {}): Harness {
  const handler = new InstanceProviderLimitHandler();
  const waitReasons = new Map<string, InstanceWaitReason | null>();
  const resends: { instanceId: string; prompt: string }[] = [];
  const enabled = { value: true };
  const snapshot = { value: null as ProviderQuotaSnapshot | null };
  let scheduleCalls = 0;
  let cancels = 0;
  const refreshCalls: ProviderId[] = [];
  // Capture the scheduler's resumeInstance callback so a test can "fire" it.
  const scheduled = new Map<string, (instanceId: string, opts?: { resumePromptFallback?: string }) => void>();

  const resumableIds = new Set<string>();
  const scheduledRequests: { instanceId: string; historyThreadId?: string; sessionId?: string }[] = [];
  handler.configure({
    isEnabled: () => enabled.value,
    setWaitReason: (id, wr) => waitReasons.set(id, wr),
    resendInput: (id, prompt) => resends.push({ instanceId: id, prompt }),
    getQuotaSnapshot: () => snapshot.value,
    refreshQuotaSnapshot: (provider) => refreshCalls.push(provider),
    getWorkspaceCwd: () => '/tmp/workspace',
    isResumable: (id) => resumableIds.has(id),
    scheduleResume: ({ request, resumeInstance }) => {
      scheduleCalls++;
      scheduledRequests.push({
        instanceId: request.instanceId,
        historyThreadId: request.historyThreadId,
        sessionId: request.sessionId,
      });
      scheduled.set(request.instanceId, resumeInstance);
      return () => {
        cancels++;
      };
    },
    ...overrides,
  });

  return {
    handler,
    waitReasons,
    resends,
    get scheduleCalls() { return scheduleCalls; },
    get cancels() { return cancels; },
    enabled,
    snapshot,
    resumableIds,
    fireScheduled: (instanceId) => scheduled.get(instanceId)?.(instanceId),
    refreshCalls,
    scheduledRequests,
  };
}

const CLAUDE: InstanceProvider = 'claude';

describe('InstanceProviderLimitHandler.maybePark', () => {
  let h: Harness;
  beforeEach(() => {
    h = makeHarness();
  });

  it('parks and schedules a resume when enabled with a future reset time', () => {
    const resumeAt = Date.now() + 60_000;
    const result = h.handler.maybePark({
      instanceId: 'i1',
      provider: CLAUDE,
      resetAtHint: resumeAt,
      reason: 'limit',
      resumePrompt: 'do the thing',
    });
    expect(result).toBe('parked');
    expect(h.scheduleCalls).toBe(1);
    expect(h.waitReasons.get('i1')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt });
    expect(h.handler.isParked('i1')).toBe(true);
  });

  it('threads historyThreadId/sessionId into the scheduled resume request so a later automation fire can recognize an already-live sibling instance instead of reviving a duplicate', () => {
    const withIdentifiers = makeHarness({
      getThreadIdentifiers: (id) => (id === 'i1' ? { historyThreadId: 'thread-abc', sessionId: 'session-xyz' } : null),
    });
    const resumeAt = Date.now() + 60_000;
    withIdentifiers.handler.maybePark({
      instanceId: 'i1', provider: CLAUDE, resetAtHint: resumeAt, reason: 'limit', resumePrompt: null,
    });
    expect(withIdentifiers.scheduledRequests).toEqual([
      { instanceId: 'i1', historyThreadId: 'thread-abc', sessionId: 'session-xyz' },
    ]);
  });

  it('invokes onParked with the park facts (WS7 Phase B offered-switch seam), fail-soft', () => {
    const parkedCalls: { instanceId: string; provider: string; resumeAt: number; autoResume: boolean; assumedReset: boolean }[] = [];
    const resumeAt = Date.now() + 60_000;
    const withOffer = makeHarness({
      onParked: (params) => parkedCalls.push(params),
    });
    withOffer.handler.maybePark({
      instanceId: 'i1', provider: CLAUDE, resetAtHint: resumeAt, reason: 'limit', resumePrompt: null,
    });
    expect(parkedCalls).toEqual([{ instanceId: 'i1', provider: 'claude', resumeAt, autoResume: true, assumedReset: false }]);
    expect(withOffer.handler.willAutoResume('i1')).toBe(true);

    // A throwing offer hook must never break the park itself.
    const withThrowingOffer = makeHarness({
      onParked: () => { throw new Error('offer exploded'); },
    });
    const result = withThrowingOffer.handler.maybePark({
      instanceId: 'i2', provider: CLAUDE, resetAtHint: resumeAt, reason: 'limit', resumePrompt: null,
    });
    expect(result).toBe('parked');
    expect(withThrowingOffer.handler.isParked('i2')).toBe(true);
  });

  it('skips when the feature is disabled', () => {
    h.enabled.value = false;
    expect(h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: null })).toBe('skipped');
    expect(h.scheduleCalls).toBe(0);
    expect(h.waitReasons.get('i1')).toBeUndefined();
  });

  it('skips a provider that is not resolved (auto)', () => {
    expect(h.handler.maybePark({ instanceId: 'i1', provider: 'auto', resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: null })).toBe('skipped');
  });

  it('skips when no reset time can be derived (no hint, no snapshot)', () => {
    expect(h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: null, reason: 'x', resumePrompt: null })).toBe('skipped');
  });

  it('fire-and-forgets a quota snapshot refresh on a park-miss (no hint from any source)', () => {
    expect(h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: null, reason: 'x', resumePrompt: null })).toBe('skipped');
    expect(h.refreshCalls).toEqual(['claude']);
  });

  it('does not refresh the snapshot when a park actually succeeds', () => {
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: null });
    expect(h.refreshCalls).toEqual([]);
  });

  it('derives the reset time from the most-constrained quota window when no hint is given', () => {
    const soon = Date.now() + 30_000;
    const later = Date.now() + 90_000;
    h.snapshot.value = makeSnapshot('claude', [
      { used: 10, limit: 100, resetsAt: soon }, // 10%
      { used: 95, limit: 100, resetsAt: later }, // 95% -> most constrained
    ]);
    const result = h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: null, reason: 'x', resumePrompt: null });
    expect(result).toBe('parked');
    expect(h.waitReasons.get('i1')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt: later });
  });

  it('records a detected model limit and parks a second instance from that known limit', () => {
    const resumeAt = Date.now() + 60_000;
    const events: { provider: ProviderId; model: string | null; resumeAt: number; instanceId: string | null }[] = [];
    const ledger = {
      record: vi.fn((event) => events.push(event)),
      getActive: vi.fn(() => events.length > 0 ? events[0] : null),
      clearActive: vi.fn(() => 0),
    };
    h = makeHarness({ providerLimitLedger: ledger } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    expect(h.handler.maybePark({
      instanceId: 'first',
      provider: CLAUDE,
      model: 'claude-sonnet-4-5',
      resetAtHint: resumeAt,
      reason: 'limit',
      resumePrompt: null,
    })).toBe('parked');
    expect(events).toMatchObject([{
      provider: 'claude',
      model: 'claude-sonnet-4-5',
      resumeAt,
      instanceId: 'first',
    }]);

    expect(h.handler.maybePark({
      instanceId: 'second',
      provider: CLAUDE,
      model: 'claude-sonnet-4-5',
      resetAtHint: null,
      reason: 'known limit',
      resumePrompt: null,
    })).toBe('parked');
    expect(h.waitReasons.get('second')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt });
  });

  it('does not double-park an already-parked instance', () => {
    const resumeAt = Date.now() + 60_000;
    expect(h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: resumeAt, reason: 'x', resumePrompt: null })).toBe('parked');
    expect(h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: resumeAt, reason: 'x', resumePrompt: null })).toBe('already-parked');
    expect(h.scheduleCalls).toBe(1);
  });
});

describe('InstanceProviderLimitHandler.maybeParkKnown', () => {
  it('parks from a matching active ledger gate without recording or probing again', () => {
    const resumeAt = Date.now() + 60_000;
    const ledger = {
      record: vi.fn(),
      getActive: vi.fn(() => ({ resumeAt })),
      clearActive: vi.fn(() => 0),
    };
    const h = makeHarness({ providerLimitLedger: ledger } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    expect(h.handler.maybeParkKnown({
      instanceId: 'second',
      provider: CLAUDE,
      model: 'claude-sonnet-4-5',
      reason: 'known active limit',
      resumePrompt: 'continue the task',
    })).toBe('parked');

    expect(ledger.getActive).toHaveBeenCalledWith({
      provider: 'claude',
      model: 'claude-sonnet-4-5',
      accountProfileId: null,
      now: expect.any(Number),
    });
    expect(ledger.record).not.toHaveBeenCalled();
    expect(h.refreshCalls).toEqual([]);
    expect(h.waitReasons.get('second')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt });
  });

  it('holds the send off a durable gate even when the auto-resume feature is off', () => {
    // Restart mid-window: the in-memory park is gone but the durable row
    // survives. The pre-send gate must hold — auto-resume being off only means
    // "no unattended re-send", never "dispatch into a refused window".
    const resumeAt = Date.now() + 60_000;
    const ledger = {
      record: vi.fn(),
      getActive: vi.fn(() => ({ resumeAt, source: 'usage-overage' })),
      clearActive: vi.fn(() => 0),
    };
    const h = makeHarness({
      providerLimitLedger: ledger,
      isEnabled: () => false,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    expect(h.handler.maybeParkKnown({
      instanceId: 'restarted',
      provider: CLAUDE,
      model: 'claude-sonnet-4-5',
      reason: 'known active limit',
      resumePrompt: 'the held turn',
    })).toBe('parked');
    expect(h.waitReasons.get('restarted')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt });
    expect(h.scheduleCalls).toBe(0);
    expect(h.resends).toEqual([]);
  });
});

describe('InstanceProviderLimitHandler.resumeNow', () => {
  let h: Harness;
  beforeEach(() => {
    h = makeHarness();
  });

  it('clears the park, clears the waitReason, and re-sends the captured turn', () => {
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'resend me' });
    const resumed = h.handler.resumeNow('i1');
    expect(resumed).toBe(true);
    expect(h.resends).toEqual([{ instanceId: 'i1', prompt: 'resend me' }]);
    expect(h.waitReasons.get('i1')).toBeNull();
    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.cancels).toBe(1);
  });

  it('de-dupes a double fire (timer + automation) — the turn is re-sent once', () => {
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'resend me' });
    // First fire (e.g. in-process timer)
    h.fireScheduled('i1');
    // Second fire (e.g. durable automation) racing the same window
    const second = h.handler.resumeNow('i1', { resumePromptFallback: 'resend me' });
    expect(second).toBe(false);
    expect(h.resends).toHaveLength(1);
  });

  it('resumes post-restart using the fallback prompt when no in-memory park exists', () => {
    // No maybePark() — simulates a fresh process after restart.
    const resumed = h.handler.resumeNow('i-restarted', { resumePromptFallback: 'original turn' });
    expect(resumed).toBe(true);
    expect(h.resends).toEqual([{ instanceId: 'i-restarted', prompt: 'original turn' }]);
  });

  // Observed 2026-09-17: three sessions parked on the Claude five_hour limit and
  // resumed on time, but each had run entirely off its create-time initial
  // prompt — a turn that never reaches sendInput(), so nothing populated the
  // overflow tracker and the park recorded `resumePrompt: null`. The resume
  // cleared the park, sent nothing, and the sessions sat idle.
  it('sends the continuation turn when the park captured no turn to re-send', () => {
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: null });

    expect(h.handler.resumeNow('i1')).toBe(true);
    expect(h.resends).toHaveLength(1);
    expect(h.resends[0]?.instanceId).toBe('i1');
    expect(h.resends[0]?.prompt).toBe(buildProviderLimitContinuationTurn());
    expect(h.waitReasons.get('i1')).toBeNull();
    expect(h.handler.isParked('i1')).toBe(false);
  });

  it('prefers the captured turn over the continuation turn', () => {
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'the real turn' });

    expect(h.handler.resumeNow('i1')).toBe(true);
    expect(h.resends).toEqual([{ instanceId: 'i1', prompt: 'the real turn' }]);
  });

  it('sends nothing when there is neither a live park nor a carried turn', () => {
    // A stale Resume click landing after the park already cleared must not
    // inject an unsolicited turn into a session that is not parked.
    expect(h.handler.resumeNow('i-not-parked')).toBe(true);
    expect(h.resends).toHaveLength(0);
  });

  it('still de-dupes a double fire when the park captured no turn', () => {
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: null });

    h.fireScheduled('i1');
    expect(h.handler.resumeNow('i1')).toBe(false);
    expect(h.resends).toHaveLength(1);
  });
});

describe('InstanceProviderLimitHandler.resumeFromAutomation', () => {
  let h: Harness;
  beforeEach(() => {
    h = makeHarness();
  });

  it('re-sends directly when an in-memory park exists', () => {
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'captured turn' });
    expect(h.handler.resumeFromAutomation('i1', 'captured turn')).toBe('resent');
    expect(h.resends).toEqual([{ instanceId: 'i1', prompt: 'captured turn' }]);
  });

  it('re-sends the fallback when no park exists but the instance is live (post-restart)', () => {
    h.resumableIds.add('i-live');
    expect(h.handler.resumeFromAutomation('i-live', 'original turn')).toBe('resent');
    expect(h.resends).toEqual([{ instanceId: 'i-live', prompt: 'original turn' }]);
    expect(h.waitReasons.get('i-live')).toBeNull();
  });

  it('sends the continuation turn post-restart when the automation carried no prompt', () => {
    // The durable automation only fires for a park that was still armed, so a
    // promptless fire after a restart must still continue the session.
    h.resumableIds.add('i-live');
    expect(h.handler.resumeFromAutomation('i-live')).toBe('resent');
    expect(h.resends).toEqual([
      { instanceId: 'i-live', prompt: buildProviderLimitContinuationTurn() },
    ]);
  });

  it('falls through when no park exists and the instance is not live', () => {
    expect(h.handler.resumeFromAutomation('i-gone', 'original turn')).toBe('fell-through');
    expect(h.resends).toHaveLength(0);
  });

  it('reports resent (not fell-through) when a recent in-process resume already ran', () => {
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'captured turn' });
    h.fireScheduled('i1'); // in-process timer resumes first
    expect(h.handler.resumeFromAutomation('i1', 'captured turn')).toBe('resent');
    expect(h.resends).toHaveLength(1); // not re-sent again
  });
});

describe('InstanceProviderLimitHandler.cancel', () => {
  it('clears the schedule and waitReason and blocks a racing resume', () => {
    const h = makeHarness();
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'nope' });
    expect(h.handler.cancel('i1')).toBe(true);
    expect(h.waitReasons.get('i1')).toBeNull();
    expect(h.cancels).toBe(1);
    // A racing timer/automation must not re-send after an explicit cancel.
    expect(h.handler.resumeNow('i1', { resumePromptFallback: 'nope' })).toBe(false);
    expect(h.resends).toHaveLength(0);
  });
});

describe('InstanceProviderLimitHandler.endParkAfterRuntimeMove', () => {
  it('ends the park, sends the held turn once, and blocks a racing resume', () => {
    const h = makeHarness();
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'held' });
    h.handler.endParkAfterRuntimeMove('i1');
    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.waitReasons.get('i1')).toBeNull();
    expect(h.cancels).toBe(1);
    expect(h.handler.resumeFromAutomation('i1', 'held')).toBe('resent');
    expect(h.resends).toEqual([{ instanceId: 'i1', prompt: 'held' }]);
  });

  it('leaves a session that is not parked untouched', () => {
    const h = makeHarness();
    h.waitReasons.set('i1', { kind: 'quota-park', provider: 'codex', resumeAt: Date.now() + 60_000 });
    h.handler.endParkAfterRuntimeMove('i1');
    expect(h.waitReasons.get('i1')).toMatchObject({ kind: 'quota-park' });
    expect(h.resends).toHaveLength(0);
  });

  it('clears durable resumes even when a restart left no live park', () => {
    const cancelDurableResumes = vi.fn();
    const h = makeHarness({ cancelDurableResumes });
    h.handler.endParkAfterRuntimeMove('i1');
    expect(cancelDurableResumes).toHaveBeenCalledWith('i1');
  });
});

describe('InstanceProviderLimitHandler.release', () => {
  it('drops the park and cancels the scheduled resume on a normal terminate', () => {
    const h = makeHarness();
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'resend me' });

    h.handler.release('i1');

    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.cancels).toBe(1);
    // Termination is not a user override: waitReason untouched (instance is
    // being deleted), and the resume-dedupe marker is gone with the instance.
    expect(h.waitReasons.get('i1')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt: expect.any(Number) });
  });

  it('preserves the durable resume on shutdown-style release', () => {
    const h = makeHarness();
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'resend me' });

    h.handler.release('i1', { preserveDurableResume: true });

    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.cancels).toBe(0); // durable automation left standing for post-restart resume
  });

  it('does not clear the ledger known-limit gate (provider is still limited for others)', () => {
    const ledger = { record: vi.fn(), getActive: vi.fn(() => null), clearActive: vi.fn(() => 1) };
    const h = makeHarness({
      providerLimitLedger: ledger,
      getProviderModel: () => ({ provider: CLAUDE, model: 'claude-sonnet-4-5' }),
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, model: 'claude-sonnet-4-5', resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: null });

    h.handler.release('i1');

    expect(ledger.clearActive).not.toHaveBeenCalled();
  });

  it('clears the resume-dedupe marker so the id can park fresh later, and is a no-op for unknown ids', () => {
    const h = makeHarness();
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'turn' });
    h.handler.cancel('i1'); // sets the dedupe marker
    h.handler.release('i1');

    // A fresh park + resume on a recycled id must not be swallowed by the
    // dedupe marker of the terminated predecessor.
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'turn 2' });
    expect(h.handler.resumeNow('i1')).toBe(true);
    expect(h.resends).toEqual([{ instanceId: 'i1', prompt: 'turn 2' }]);

    expect(() => h.handler.release('never-parked')).not.toThrow();
  });

  it('stops the early-resume probe on release', async () => {
    vi.useFakeTimers();
    try {
      const probe = vi.fn(async () => null);
      const h = makeHarness({ probeQuotaSnapshot: probe });
      h.handler.maybePark({
        instanceId: 'i1',
        provider: CLAUDE,
        resetAtHint: Date.now() + 24 * 60 * 60 * 1000,
        reason: 'limit',
        resumePrompt: 'resend me',
      });

      h.handler.release('i1');
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
      expect(probe).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('InstanceProviderLimitHandler known-limit gate override', () => {
  function makeOverrideHarness() {
    const calls: string[] = [];
    const resends: { instanceId: string; prompt: string }[] = [];
    const ledger = {
      record: vi.fn(() => { calls.push('record'); }),
      getActive: vi.fn(() => null),
      clearActive: vi.fn(() => { calls.push('clearActive'); return 1; }),
    };
    const h = makeHarness({
      providerLimitLedger: ledger,
      getProviderModel: (id: string) => id === 'i-gone'
        ? null
        : { provider: CLAUDE, model: 'claude-sonnet-4-5' },
      resendInput: (id: string, prompt: string) => { calls.push('resend'); resends.push({ instanceId: id, prompt }); },
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);
    return { h, ledger, calls, resends };
  }

  it('resumeNow drops the durable gate before re-sending, so the preflight cannot re-park the turn', () => {
    const { h, ledger, calls, resends } = makeOverrideHarness();
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, model: 'claude-sonnet-4-5', resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'resend me' });

    expect(h.handler.resumeNow('i1')).toBe(true);
    expect(ledger.clearActive).toHaveBeenCalledWith({ provider: 'claude', model: 'claude-sonnet-4-5', accountProfileId: null });
    // The gate must be gone before the turn is re-dispatched.
    expect(calls).toEqual(['record', 'clearActive', 'resend']);
    expect(resends).toEqual([{ instanceId: 'i1', prompt: 'resend me' }]);
  });

  it('cancel drops the durable gate so the next typed message is not instantly re-held', () => {
    const { h, ledger, resends } = makeOverrideHarness();
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, model: 'claude-sonnet-4-5', resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'nope' });

    expect(h.handler.cancel('i1')).toBe(true);
    expect(ledger.clearActive).toHaveBeenCalledWith({ provider: 'claude', model: 'claude-sonnet-4-5', accountProfileId: null });
    expect(resends).toHaveLength(0);
  });

  it('resumeFromAutomation live-instance branch drops the durable gate before re-sending', () => {
    const { h, ledger, resends } = makeOverrideHarness();
    h.resumableIds.add('i-live');

    expect(h.handler.resumeFromAutomation('i-live', 'original turn')).toBe('resent');
    expect(ledger.clearActive).toHaveBeenCalledWith({ provider: 'claude', model: 'claude-sonnet-4-5', accountProfileId: null });
    expect(resends).toEqual([{ instanceId: 'i-live', prompt: 'original turn' }]);
  });

  it('tolerates a vanished instance (no provider/model) without touching the ledger', () => {
    const { h, ledger, resends } = makeOverrideHarness();
    expect(h.handler.resumeNow('i-gone', { resumePromptFallback: 'turn' })).toBe(true);
    expect(ledger.clearActive).not.toHaveBeenCalled();
    expect(resends).toEqual([{ instanceId: 'i-gone', prompt: 'turn' }]);
  });

  it('tolerates a missing getProviderModel dep (legacy wiring) without throwing', () => {
    const ledger = { record: vi.fn(), getActive: vi.fn(() => null), clearActive: vi.fn(() => 0) };
    const h = makeHarness({ providerLimitLedger: ledger } as unknown as Partial<InstanceProviderLimitHandlerDeps>);
    h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, resetAtHint: Date.now() + 60_000, reason: 'x', resumePrompt: 'resend me' });
    expect(h.handler.resumeNow('i1')).toBe(true);
    expect(ledger.clearActive).not.toHaveBeenCalled();
  });
});

describe('InstanceProviderLimitHandler early-resume quota probe', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const FAR_FUTURE = 24 * 60 * 60 * 1000; // recorded reset a day away (stale-limit scenario)

  function parkWithProbe(probe: (provider: ProviderId) => Promise<ProviderQuotaSnapshot | null>) {
    const h = makeHarness({ probeQuotaSnapshot: probe });
    h.handler.maybePark({
      instanceId: 'i1',
      provider: CLAUDE,
      resetAtHint: Date.now() + FAR_FUTURE,
      reason: 'limit',
      resumePrompt: 'resend me',
    });
    return h;
  }

  it('resumes early when a fresh probe shows every window has headroom', async () => {
    const probe = vi.fn(async () => makeSnapshot('claude', [
      { used: 10, limit: 100, resetsAt: Date.now() + FAR_FUTURE },
    ]));
    const h = parkWithProbe(probe);

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(probe).toHaveBeenCalledWith('claude', null);
    expect(h.resends).toEqual([{ instanceId: 'i1', prompt: 'resend me' }]);
    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.waitReasons.get('i1')).toBeNull();
  });

  it('stays parked while any window is still exhausted, then resumes once it clears', async () => {
    let exhausted = true;
    const probe = vi.fn(async () => makeSnapshot('claude', [
      { used: exhausted ? 100 : 0, limit: 100, resetsAt: Date.now() + FAR_FUTURE },
      { used: 20, limit: 100, resetsAt: Date.now() + FAR_FUTURE },
    ]));
    const h = parkWithProbe(probe);

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(h.resends).toHaveLength(0);
    expect(h.handler.isParked('i1')).toBe(true);

    exhausted = false; // reset credit applied
    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(h.resends).toEqual([{ instanceId: 'i1', prompt: 'resend me' }]);
  });

  it('resumes early on a topped-up account whose plan window is still spent', async () => {
    const probe = vi.fn(async () => ({
      ...makeSnapshot('codex', [{ used: 100, limit: 100, resetsAt: Date.now() + FAR_FUTURE }]),
      usageAccess: { ordinaryUsageAllowed: false, creditsAvailable: true },
    }));
    const h = parkWithProbe(probe);

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(h.resends).toEqual([{ instanceId: 'i1', prompt: 'resend me' }]);
    expect(h.handler.isParked('i1')).toBe(false);
  });

  it('resumes a parked Opus session while only Fable is spent, but keeps a Fable one parked (LT-1327)', async () => {
    const pct = (id: string, used: number) => ({ kind: 'rolling-window' as const, id, label: id, unit: 'percent' as const, used, limit: 100, remaining: 100 - used, resetsAt: Date.now() + FAR_FUTURE });
    const probe = vi.fn(async (): Promise<ProviderQuotaSnapshot> => ({
      provider: 'claude', takenAt: Date.now(), source: 'admin-api', ok: true,
      windows: [pct('claude.5h', 10), pct('claude.weekly', 60), pct('claude.weekly-fable', 100)],
      usageAccess: { ordinaryUsageAllowed: null, creditsAvailable: null },
    }));
    for (const [model, resumes] of [['opus', true], ['claude-fable-5-2', false]] as const) {
      const h = makeHarness({ probeQuotaSnapshot: probe });
      h.handler.maybePark({ instanceId: 'i1', provider: CLAUDE, model, resetAtHint: Date.now() + FAR_FUTURE, reason: 'limit', resumePrompt: 'resend me' });
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(h.handler.isParked('i1')).toBe(!resumes);
      h.handler.release('i1');
    }
  });

  it('treats a failed or error probe as still limited', async () => {
    const probe = vi.fn(async () => null);
    const h = parkWithProbe(probe);

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
    expect(probe).toHaveBeenCalled();
    expect(h.resends).toHaveLength(0);
    expect(h.handler.isParked('i1')).toBe(true);
  });

  it('stops probing after resumeNow and cancel', async () => {
    const probe = vi.fn(async () => null);
    const h = parkWithProbe(probe);

    h.handler.resumeNow('i1');
    probe.mockClear();
    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
    expect(probe).not.toHaveBeenCalled();
  });

  it('switches to a sibling pool account instead of waiting for the own window reset', async () => {
    const probe = vi.fn(async () => null);
    let siblingAvailable = false;
    const plan = vi.fn(() => (siblingAvailable
      ? { kind: 'switch' as const }
      : { kind: 'none' as const, reason: 'no-candidate' as const }));
    const perform = vi.fn(async () => ({ outcome: 'switched' as const, toProfileId: 'legacy', continuity: 'replay' as const }));
    const h = makeHarness({
      probeQuotaSnapshot: probe,
      accountFailover: { plan, perform, offer: vi.fn(), shouldSwitchPreemptively: vi.fn(() => false), release: vi.fn() },
    });
    h.handler.maybePark({
      instanceId: 'i1',
      provider: CLAUDE,
      resetAtHint: Date.now() + FAR_FUTURE,
      reason: 'limit',
      resumePrompt: 'resend me',
      accountProfileId: 'claudecomtech-7e12',
    });
    expect(h.handler.isParked('i1')).toBe(true);

    // A different, live instance's turn already flipped the pool's default
    // route back to legacy — this park should notice on its next tick instead
    // of waiting out `claudecomtech-7e12`'s own multi-hour window.
    siblingAvailable = true;
    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);

    expect(perform).toHaveBeenCalledWith(expect.objectContaining({ exhaustedProfileId: 'claudecomtech-7e12' }));
    expect(probe).not.toHaveBeenCalled();
    expect(h.handler.isParked('i1')).toBe(false);
  });

  // Plan Queue limit-wait repair, 14 December 2026: a re-park after a failed switch is still a guessed hold, not a reset.
  it('keeps a guessed hold marked as a guess when a sibling switch found while parked fails and it parks again', async () => {
    let siblingAvailable = false;
    const plan = vi.fn(() => (siblingAvailable ? { kind: 'switch' as const } : { kind: 'none' as const, reason: 'no-candidate' as const }));
    const perform = vi.fn(async () => ({ outcome: 'not-switched' as const, reason: 'no-candidate' as const, considered: [] }));
    const resumeAt = Date.now() + ASSUMED_ACCOUNT_LIMIT_MS;
    const h = makeHarness({
      probeQuotaSnapshot: vi.fn(async () => null),
      accountFailover: { plan, perform, offer: vi.fn(), shouldSwitchPreemptively: vi.fn(() => false), release: vi.fn() },
      providerLimitLedger: { getActive: vi.fn(() => ({ source: 'provider-limit-assumed', resumeAt })), record: vi.fn(), clearActive: vi.fn(() => 0) } as unknown as InstanceProviderLimitHandlerDeps['providerLimitLedger'],
    });
    expect(h.handler.maybeParkKnown({ instanceId: 'i1', provider: CLAUDE, model: null, accountProfileId: 'claudecomtech-7e12', reason: 'limit', resumePrompt: 'resend me' })).toBe('parked');
    expect(h.waitReasons.get('i1')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt, assumedReset: true });
    siblingAvailable = true;
    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(perform).toHaveBeenCalled();
    expect(h.handler.isParked('i1')).toBe(true);
    expect(h.waitReasons.get('i1')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt, assumedReset: true });
  });

  it('skips probing when the scheduled resume is imminent', async () => {
    const probe = vi.fn(async () => makeSnapshot('claude', [
      { used: 0, limit: 100, resetsAt: Date.now() + 60_000 },
    ]));
    const h = makeHarness({ probeQuotaSnapshot: probe });
    // Recorded reset lands before the first probe tick would fire meaningfully.
    h.handler.maybePark({
      instanceId: 'i1',
      provider: CLAUDE,
      resetAtHint: Date.now() + EARLY_RESUME_PROBE_MS + 30_000,
      reason: 'limit',
      resumePrompt: 'resend me',
    });

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(probe).not.toHaveBeenCalled(); // within 60s of resumeAt — the timer path owns it
  });
});

describe('InstanceProviderLimitHandler.maybeParkOnUsageLimit', () => {
  const modelInfo = { provider: CLAUDE, model: 'opus', accountProfileId: null };

  it('holds the session even when the auto-resume feature is off', () => {
    const h = makeHarness({
      getProviderModel: () => modelInfo,
      isEnabled: () => false,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    const resumeAt = Date.now() + 60_000;
    expect(h.handler.maybeParkOnUsageLimit({
      instanceId: 'i1',
      resetAtHint: resumeAt,
      reason: 'overage',
    })).toBe('parked');

    expect(h.waitReasons.get('i1')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt });
    // No unattended spend: nothing is scheduled to re-send.
    expect(h.scheduleCalls).toBe(0);
    expect(h.resends).toEqual([]);
  });

  it('still auto-resumes when the feature is on', () => {
    const h = makeHarness({
      getProviderModel: () => modelInfo,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    expect(h.handler.maybeParkOnUsageLimit({
      instanceId: 'i1',
      resetAtHint: Date.now() + 60_000,
      reason: 'overage',
    })).toBe('parked');
    expect(h.scheduleCalls).toBe(1);
  });

  it('records the stop in the durable ledger with its own source tag', () => {
    const ledger = {
      record: vi.fn(),
      getActive: vi.fn(() => null),
      clearActive: vi.fn(() => 0),
    };
    const h = makeHarness({
      providerLimitLedger: ledger,
      getProviderModel: () => modelInfo,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    const resumeAt = Date.now() + 60_000;
    h.handler.maybeParkOnUsageLimit({ instanceId: 'i1', resetAtHint: resumeAt, reason: 'overage' });
    expect(ledger.record).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'claude',
      source: 'usage-overage',
      resumeAt,
      instanceId: 'i1',
    }));
  });

  it('holds on an assumed horizon when no reset time is known anywhere', () => {
    const h = makeHarness({
      getProviderModel: () => modelInfo,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    const before = Date.now();
    expect(h.handler.maybeParkOnUsageLimit({
      instanceId: 'i1',
      resetAtHint: null,
      reason: 'overage',
    })).toBe('parked');
    const wait = h.waitReasons.get('i1');
    expect(wait?.kind).toBe('quota-park');
    const resumeAt = (wait as { resumeAt: number }).resumeAt;
    expect(resumeAt).toBeGreaterThanOrEqual(before + ASSUMED_ACCOUNT_LIMIT_MS);
  });

  it('does not double-hold an already-parked session', () => {
    const h = makeHarness({
      getProviderModel: () => modelInfo,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    const resumeAt = Date.now() + 60_000;
    expect(h.handler.maybeParkOnUsageLimit({ instanceId: 'i1', resetAtHint: resumeAt, reason: 'overage' })).toBe('parked');
    expect(h.handler.maybeParkOnUsageLimit({ instanceId: 'i1', resetAtHint: resumeAt, reason: 'overage' })).toBe('already-parked');
  });

  it('skips without provider identity instead of parking blind', () => {
    const h = makeHarness({
      getProviderModel: () => null,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);
    expect(h.handler.maybeParkOnUsageLimit({
      instanceId: 'gone',
      resetAtHint: Date.now() + 60_000,
      reason: 'overage',
    })).toBe('skipped');
    expect(h.waitReasons.get('gone')).toBeUndefined();
  });

  it('records a durable assumed gate even when no reset time is known anywhere', () => {
    const ledger = {
      record: vi.fn(),
      getActive: vi.fn(() => null),
      clearActive: vi.fn(() => 0),
    };
    const h = makeHarness({
      providerLimitLedger: ledger,
      getProviderModel: () => modelInfo,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    const before = Date.now();
    expect(h.handler.maybeParkOnUsageLimit({
      instanceId: 'i1',
      resetAtHint: null,
      reason: 'overage (isUsingOverage)',
    })).toBe('parked');
    // A restart mid-hold must still find this row at the pre-send gate; its source says the time is a guess.
    expect(ledger.record).toHaveBeenCalledWith(expect.objectContaining({
      source: 'usage-overage-assumed',
      resumeAt: expect.any(Number),
    }));
    const row = ledger.record.mock.calls[0]?.[0] as { resumeAt: number };
    expect(row.resumeAt).toBeGreaterThanOrEqual(before + ASSUMED_ACCOUNT_LIMIT_MS);
  });

  it('holds without a workspace when auto-resume is off', () => {
    const h = makeHarness({
      getProviderModel: () => modelInfo,
      getWorkspaceCwd: () => undefined,
      isEnabled: () => false,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    expect(h.handler.maybeParkOnUsageLimit({
      instanceId: 'i1',
      resetAtHint: Date.now() + 60_000,
      reason: 'overage',
    })).toBe('parked');
    expect(h.handler.isParked('i1')).toBe(true);
    expect(h.scheduleCalls).toBe(0);
  });

  it('degrades to a hold-only park when auto-resume is on but the instance has no workspace', () => {
    // The durable resume automation needs a workspace; the money stop must
    // not disappear with it — otherwise the pre-send gate falls through and
    // dispatches into a refused window.
    const h = makeHarness({
      getProviderModel: () => modelInfo,
      getWorkspaceCwd: () => undefined,
    } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

    expect(h.handler.maybeParkOnUsageLimit({
      instanceId: 'i1',
      resetAtHint: Date.now() + 60_000,
      reason: 'overage',
    })).toBe('parked');
    expect(h.handler.isParked('i1')).toBe(true);
    expect(h.scheduleCalls).toBe(0);
    expect(h.waitReasons.get('i1')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt: expect.any(Number) });
    expect(h.handler.willAutoResume('i1')).toBe(false);
  });

  it('releases the hold at the window reset when auto-resume is off', () => {
    vi.useFakeTimers();
    try {
      const h = makeHarness({
        getProviderModel: () => modelInfo,
        isEnabled: () => false,
      } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

      const resumeAt = Date.now() + 60_000;
      h.handler.maybeParkOnUsageLimit({ instanceId: 'i1', resetAtHint: resumeAt, reason: 'overage' });
      expect(h.handler.isParked('i1')).toBe(true);

      vi.advanceTimersByTime(60_000 + 6_000);
      // The park must not wedge the session behind the renderer's quota-park
      // gate after the limit actually lifted.
      expect(h.handler.isParked('i1')).toBe(false);
      expect(h.waitReasons.get('i1')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('announces the hold and the later release of a swallowed turn', () => {
    vi.useFakeTimers();
    try {
      const emitSystemMessage = vi.fn();
      const h = makeHarness({
        getProviderModel: () => modelInfo,
        isEnabled: () => false,
        emitSystemMessage,
      } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

      const resumeAt = Date.now() + 60_000;
      h.handler.maybeParkOnUsageLimit({
        instanceId: 'i1',
        resetAtHint: resumeAt,
        reason: 'overage',
        resumePrompt: 'the held turn',
      });
      expect(emitSystemMessage).toHaveBeenCalledWith('i1', expect.stringContaining('not sent'), expect.anything());

      vi.advanceTimersByTime(60_000 + 6_000);
      // Without this notice a held turn vanishes silently when the banner
      // clears at the reset (it is deliberately not re-sent — hold-only mode
      // must not spend unattended). The copy must not offer Resume: the
      // banner (the only Resume affordance) goes away with this very release.
      expect(emitSystemMessage).toHaveBeenCalledWith('i1', expect.stringContaining('no longer held'), expect.anything());
      expect(emitSystemMessage).toHaveBeenCalledWith('i1', expect.stringContaining('re-send it to continue'), expect.anything());
      const releaseCall = emitSystemMessage.mock.calls.find(([, content]) => String(content).includes('no longer held'));
      expect(String(releaseCall?.[1])).not.toContain('press Resume');
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the hold-only release timer on teardown even when durable resumes are preserved', () => {
    vi.useFakeTimers();
    try {
      const h = makeHarness({
        getProviderModel: () => modelInfo,
        isEnabled: () => false,
      } as unknown as Partial<InstanceProviderLimitHandlerDeps>);

      const resumeAt = Date.now() + 60_000;
      h.handler.maybeParkOnUsageLimit({ instanceId: 'i1', resetAtHint: resumeAt, reason: 'overage' });
      h.handler.release('i1', { preserveDurableResume: true });

      // A hold-only park has no durable resume to preserve; if its timer
      // survived teardown it would fire cancel() on a deleted instance later.
      vi.advanceTimersByTime(60_000 + 6_000);
      expect(h.waitReasons.get('i1')).toEqual({ kind: 'quota-park', provider: 'claude', resumeAt });
    } finally {
      vi.useRealTimers();
    }
  });
});


describe('regular OpenCode and MiMo durable scope isolation', () => {
  const mimo = 'xiaomi-token-plan-ams/mimo-v2.6-pro';
  function setup(model: string | null) {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const ledger = new ProviderLimitLedger(db);
    const instance = { id: 'placeholder-regular', provider: 'opencode', currentModel: model } as Instance;
    const snapshot = vi.fn(() => makeSnapshot('opencode', [{ used: 10, limit: 100, resetsAt: Date.now() + 600_000 }]));
    const probe = vi.fn(async () => snapshot());
    const refresh = vi.fn();
    const handler = getInstanceProviderLimitHandler();
    const h = makeHarness({ providerLimitLedger: ledger, getQuotaSnapshot: snapshot, probeQuotaSnapshot: probe,
      refreshQuotaSnapshot: refresh, getProviderModel: () => ({ provider: 'opencode', model }) });
    // Exercise the production communication callback's singleton owner.
    handler.configure((h.handler as unknown as { deps: InstanceProviderLimitHandlerDeps }).deps);
    const record = (rowModel: string | null, accountProfileId: string | null = null) => ledger.record({ provider: 'opencode',
      model: rowModel, accountProfileId, detectedAt: Date.now() - 100, resumeAt: Date.now() + 600_000,
      source: 'synthetic actual scope', instanceId: null });
    return { db, ledger, instance, snapshot, probe, refresh, handler, h, record,
      cleanup: () => { _resetInstanceProviderLimitHandlerForTesting(); h.handler._resetForTesting(); db.close(); } };
  }

  it.each(['opencode/big-pickle', 'openrouter/placeholder-model', 'aio-mimo-placeholder/mimo-v2.6-pro', 'auto', null, '   '])('actual dispatch and manual resume for %s cannot consult or clear a MiMo legacy gate', (model) => {
      const h = setup(model);
      try {
        const mimoRow = h.record(null);
        const callbacks = createProviderLimitCommunicationCallbacks(() => h.instance);
        expect(shouldSkipKnownProviderLimitDispatch(callbacks.checkKnownProviderLimitBeforeSend, {
          instanceId: h.instance.id, provider: 'opencode', model, prompt: 'placeholder native work',
        })).toBe(false);
        expect(h.snapshot).not.toHaveBeenCalled();
        expect(h.probe).not.toHaveBeenCalled();
        h.handler.resumeNow(h.instance.id);
        expect(h.ledger.list().map((row) => row.id)).toEqual([mimoRow.id]);
      } finally { h.cleanup(); }
    });

  it.each(['resume', 'cancel', 'automation'])('native exact gate survives MiMo headroom and %s clears only that native gate', async (action) => {
    vi.useFakeTimers();
    const h = setup('opencode/big-pickle');
    try {
      const mimoRow = h.record(null);
      const native = h.record('opencode/big-pickle');
      expect(h.handler.maybeParkKnown({ instanceId: h.instance.id, provider: 'opencode', model: 'opencode/big-pickle',
        reason: 'synthetic exact limit', resumePrompt: 'placeholder turn' })).toBe('parked');
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(h.handler.isParked(h.instance.id)).toBe(true);
      expect(h.snapshot).not.toHaveBeenCalled();
      expect(h.probe).not.toHaveBeenCalled();
      expect(h.ledger.list().map((row) => row.id)).toContain(native.id);
      if (action === 'cancel') h.handler.cancel(h.instance.id);
      else if (action === 'automation') h.handler.resumeFromAutomation(h.instance.id, 'placeholder turn');
      else h.handler.resumeNow(h.instance.id);
      expect(h.ledger.list().map((row) => row.id)).toEqual([mimoRow.id]);
    } finally { h.cleanup(); vi.useRealTimers(); }
  });

  it.each([false, true])('native reactive error with reset hint %s never derives reset from MiMo quota', (hint) => {
    const h = setup('opencode/big-pickle');
    try {
      const mimoRow = h.record(null);
      const callbacks = createProviderLimitCommunicationCallbacks(() => h.instance);
      expect(callbacks.onProviderLimitTurn?.({ instanceId: h.instance.id, resetAtHint: hint ? Date.now() + 600_000 : null,
        reason: 'synthetic native limit', resumePrompt: 'placeholder turn' })).toBe(hint ? 'parked' : 'skipped');
      expect(h.snapshot).not.toHaveBeenCalled();
      expect(h.refresh).not.toHaveBeenCalled();
      if (hint) expect(h.ledger.list().filter((row) => row.model === 'opencode/big-pickle')).toHaveLength(1);
      h.handler.resumeNow(h.instance.id);
      expect(h.ledger.list().map((row) => row.id)).toEqual([mimoRow.id]);
    } finally { h.cleanup(); }
  });

  it.each([null, mimo])('MiMo lookup retains historical gate %s and early resume preserves native sibling rows', async (scopeModel) => {
    vi.useFakeTimers();
    const h = setup(mimo);
    try {
      const native = h.record('opencode/big-pickle');
      h.record(scopeModel);
      expect(h.handler.maybeParkKnown({ instanceId: h.instance.id, provider: 'opencode', model: mimo,
        accountProfileId: 'legacy', reason: 'synthetic historical gate', resumePrompt: 'placeholder turn' })).toBe('parked');
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(h.probe).toHaveBeenCalledWith('opencode', 'legacy');
      expect(h.handler.isParked(h.instance.id)).toBe(false);
      expect(h.ledger.list().map((row) => row.id)).toEqual([native.id]);
    } finally { h.cleanup(); vi.useRealTimers(); }
  });

  it('a cancelled MiMo refresh cannot resume or clear a newer native-model park', async () => {
    vi.useFakeTimers();
    const h = setup(mimo);
    let model = mimo;
    let resolveProbe!: (snapshot: ProviderQuotaSnapshot | null) => void;
    const pending = new Promise<ProviderQuotaSnapshot | null>((resolve) => { resolveProbe = resolve; });
    const probe = vi.fn(() => pending);
    h.handler.configure({
      ...((h.h.handler as unknown as { deps: InstanceProviderLimitHandlerDeps }).deps),
      getQuotaSnapshot: () => null,
      getProviderModel: () => ({ provider: 'opencode', model }),
      probeQuotaSnapshot: probe,
    });
    try {
      h.record(null);
      const params = () => ({ instanceId: h.instance.id, provider: 'opencode' as const, model,
        reason: 'synthetic current limit', resumePrompt: 'placeholder turn' });
      expect(h.handler.maybeParkKnown(params())).toBe('parked');
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(probe).toHaveBeenCalledTimes(1);

      h.handler.cancel(h.instance.id);
      model = 'opencode/big-pickle';
      const native = h.record(model);
      expect(h.handler.maybeParkKnown(params())).toBe('parked');
      resolveProbe(makeSnapshot('opencode', [{ used: 0, limit: 100, resetsAt: Date.now() + 600_000 }]));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(h.handler.isParked(h.instance.id)).toBe(true);
      expect(h.ledger.list().map((row) => row.id)).toEqual([native.id]);
      expect(h.h.resends).toEqual([]);
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(h.handler.isParked(h.instance.id)).toBe(true);
    } finally { h.cleanup(); vi.useRealTimers(); }
  });

  it.each(['regular-to-loop', 'loop-to-regular'])('actual handlers share only MiMo gates across %s', (direction) => {
    const h = setup(mimo);
    const accounts = new LoopAccountFailover();
    const loop = new LoopProviderLimitHandler({ emit: vi.fn(), cloneStateForBroadcast: (state) => state,
      setConvergenceNote: vi.fn(), terminate: vi.fn(), resumeLoop: vi.fn(() => true) });
    const config = defaultLoopConfig('/tmp/placeholder', 'placeholder goal');
    const state = { id: 'placeholder-loop', status: 'running', config: { ...config, provider: 'opencode' } } as LoopState;
    try {
      const native = h.record('opencode/big-pickle');
      accounts.noteIterationAdapter(state.id, {}, { provider: 'opencode', model: mimo });
      loop.setLoopAccountFailover(accounts);
      loop.setProviderLimitLedger(h.ledger);
      loop.setProviderLimitResumeScheduler(() => vi.fn());
      if (direction === 'regular-to-loop') {
        expect(createProviderLimitCommunicationCallbacks(() => h.instance).onProviderLimitTurn?.({
          instanceId: h.instance.id, resetAtHint: Date.now() + 600_000,
          reason: 'synthetic MiMo rejection', resumePrompt: 'placeholder turn',
        })).toBe('parked');
        expect(loop.maybeParkKnownProviderLimit(state, mimo)).toBe('parked');
      } else {
        expect(loop.handleProviderLimit(state, { reason: 'synthetic loop MiMo rejection',
          resumeAt: Date.now() + 600_000, source: 'notice', action: 'notice', accountFailover: false })).toBe('parked');
        expect(h.handler.maybeParkKnown({ instanceId: h.instance.id, provider: 'opencode', model: mimo,
          reason: 'synthetic shared MiMo gate', resumePrompt: 'placeholder turn' })).toBe('parked');
      }
      expect(h.ledger.list().filter((row) => row.model === null)).toHaveLength(1);
      h.handler.resumeNow(h.instance.id);
      expect(h.ledger.list().map((row) => row.id)).toEqual([native.id]);
    } finally { loop.clearResumeTimer(state.id); accounts.clear(state.id); h.cleanup(); }
  });

  it('regular MiMo reactive limits write account-wide rows visible to loop account-scoped consultation', () => {
    const h = setup(mimo);
    try {
      const callbacks = createProviderLimitCommunicationCallbacks(() => h.instance);
      expect(callbacks.onProviderLimitTurn?.({ instanceId: h.instance.id, resetAtHint: Date.now() + 600_000,
        reason: 'synthetic MiMo rejection', resumePrompt: 'placeholder turn' })).toBe('parked');
      expect(h.ledger.getActive({ provider: 'opencode', model: null, accountProfileId: 'legacy' })).toMatchObject({ model: null });
      expect(h.ledger.getActive({ provider: 'opencode', model: 'opencode/big-pickle', includeAccountWideFallback: false })).toBeNull();
    } finally { h.cleanup(); }
  });
});


describe('durable queued input provider-limit ownership', () => {
  function setup() {
    _resetInstanceProviderLimitHandlerForTesting();
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const ledger = new ProviderLimitLedger(db);
    const failover: NonNullable<InstanceProviderLimitHandlerDeps['accountFailover']> = {
      plan: vi.fn(() => ({ kind: 'none' as const, reason: 'no-candidate' as const })),
      perform: vi.fn(async () => ({ outcome: 'switched' as const, toProfileId: 'profile-b', continuity: 'native-resume' as const })),
      offer: vi.fn(), shouldSwitchPreemptively: vi.fn(() => true), release: vi.fn(), observeInput: vi.fn(),
    };
    const h = makeHarness({ providerLimitLedger: ledger, accountFailover: failover,
      getProviderModel: () => ({ provider: 'claude', model: null, accountProfileId: 'profile-a' }) });
    const handler = getInstanceProviderLimitHandler();
    handler.configure((h.handler as unknown as { deps: InstanceProviderLimitHandlerDeps }).deps);
    const recordLimit = () => ledger.record({ provider: 'claude', model: null, accountProfileId: 'profile-a',
      detectedAt: Date.now(), resumeAt: Date.now() + 600_000, source: 'test limit', instanceId: null });
    const cleanup = () => { _resetInstanceProviderLimitHandlerForTesting(); h.handler._resetForTesting(); db.close(); };
    return { handler, ledger, h, failover, recordLimit, cleanup };
  }

  it('parks with no queued prompt to replay and preserves an already parked turn', () => {
    const fixture = setup();
    try {
      fixture.recordLimit();
      expect(holdQueuedInstanceInput('queued-session')).toBe(true);
      expect(fixture.h.waitReasons.get('queued-session')?.kind).toBe('quota-park');
      expect(holdQueuedInstanceInput('queued-session')).toBe(true);
      expect(fixture.h.scheduleCalls).toBe(1);
      fixture.handler.resumeNow('queued-session');
      expect(fixture.h.resends).toEqual([{ instanceId: 'queued-session', prompt: buildProviderLimitContinuationTurn() }]);
      expect(holdQueuedInstanceInput('queued-session')).toBe(false);
      expect(fixture.failover.shouldSwitchPreemptively).not.toHaveBeenCalled();
      expect(fixture.failover.observeInput).not.toHaveBeenCalled();
    } finally { fixture.cleanup(); }
  });

  it('does not overwrite another parked prompt with a queued input', () => {
    const fixture = setup();
    try {
      fixture.handler.maybePark({ instanceId: 'queued-session', provider: 'claude', model: null, accountProfileId: 'profile-a',
        reason: 'existing turn limited', resetAtHint: Date.now() + 600_000, resumePrompt: 'previous owned turn' });
      expect(holdQueuedInstanceInput('queued-session')).toBe(true);
      fixture.handler.resumeNow('queued-session');
      expect(fixture.h.resends).toEqual([{ instanceId: 'queued-session', prompt: 'previous owned turn' }]);
    } finally { fixture.cleanup(); }
  });

  it('keeps fresh and existing account-switch handoffs free of the queued prompt', async () => {
    const fixture = setup();
    let finish!: () => void;
    vi.mocked(fixture.failover.plan).mockReturnValue({ kind: 'switch' });
    vi.mocked(fixture.failover.perform).mockImplementation(() => new Promise(resolve => {
      finish = () => resolve({ outcome: 'switched', toProfileId: 'profile-b', continuity: 'native-resume' });
    }));
    try {
      fixture.recordLimit();
      expect(holdQueuedInstanceInput('queued-session')).toBe(true);
      expect(holdQueuedInstanceInput('queued-session')).toBe(true);
      await Promise.resolve();
      expect(fixture.failover.perform).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resumePrompt: null }));
      expect(fixture.h.resends).toEqual([]);
      expect(fixture.failover.shouldSwitchPreemptively).not.toHaveBeenCalled();
      finish();
      await Promise.resolve();
    } finally { fixture.cleanup(); }
  });
});

describe('Copilot quota-blind chat parks', () => {
  afterEach(() => vi.useRealTimers());
  it('ignores the monthly horizon, probes nothing, and preserves blindness for another instance preflight', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const resumeAt = now + 6 * 60 * 60_000;
    const snapshot = { provider: 'copilot', takenAt: now + 1, ok: true, source: 'header',
      usageAccess: { ordinaryUsageAllowed: true }, windows: [{ id: 'monthly', label: 'month', unit: 'requests', used: 0, limit: 100, remaining: 100, resetsAt: now + 20 * 86400_000 }],
    } as ProviderQuotaSnapshot;
    const probe = vi.fn(async () => snapshot);
    const getSnapshot = vi.fn(() => snapshot);
    const resend = vi.fn();
    const schedule = vi.fn<NonNullable<InstanceProviderLimitHandlerDeps['scheduleResume']>>(() => vi.fn());
    let recorded: ProviderLimitEvent | null = null;
    const ledger = { record: vi.fn((entry: RecordProviderLimitEvent) => { recorded = { ...entry, id: 'test-limit' }; return recorded; }), getActive: vi.fn(() => recorded),
      clearActive: vi.fn(() => 1), getParkedSince: vi.fn(() => new Map([['legacy', now]])), };
    const handler = new InstanceProviderLimitHandler();
    handler.configure({ isEnabled: () => true, setWaitReason: vi.fn(), resendInput: resend,
      getQuotaSnapshot: getSnapshot, probeQuotaSnapshot: probe, getWorkspaceCwd: () => '/tmp/project',
      scheduleResume: schedule, providerLimitLedger: ledger });
    expect(handler.maybePark({ instanceId: 'copilot-1', provider: 'copilot', resetAtHint: resumeAt,
      reason: 'weekly rate limit', resumePrompt: 'continue', quotaBlind: true })).toBe('parked');
    expect(schedule.mock.calls[0]?.[0].request).toMatchObject({ resumeAt, quotaBlind: true });
    expect(getSnapshot).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2);
    expect(probe).not.toHaveBeenCalled();
    expect(resend).not.toHaveBeenCalled();
    expect(handler.maybeParkKnown({ instanceId: 'copilot-2', provider: 'copilot', reason: 'known', resumePrompt: 'continue' })).toBe('parked');
    expect(ledger.clearActive).not.toHaveBeenCalled();
    expect(schedule.mock.calls[1]?.[0].request).toMatchObject({ resumeAt, quotaBlind: true });
    handler._resetForTesting();
  });
});
