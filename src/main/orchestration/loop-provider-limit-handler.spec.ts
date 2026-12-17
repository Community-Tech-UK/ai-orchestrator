import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { LoopProviderLimitHandler } from './loop-provider-limit-handler';
import { _resetLoopQuotaModelForTesting, resolveLoopQuotaModel, setLoopLiveChatModelReader } from './loop-quota-model';
import { EARLY_RESUME_PROBE_MS } from '../instance/instance-provider-limit-handler';
import { getLogger } from '../logging/logger';
import type { LoopState } from '../../shared/types/loop.types';
import type { ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';

const loopSettings = vi.hoisted(() => ({ model: undefined as string | undefined }));
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ getAll: () => ({
    defaultCli: 'opencode', loopModelByProvider: { opencode: loopSettings.model },
    auxiliaryLlmRoutingClassificationEnabled: false,
    providerAccountProfiles: [], providerAccountPools: {},
  }) }),
}));
import { LoopAccountFailover } from '../providers/account-pool/loop-account-failover';
import { rememberAdapterAccountRoute } from '../providers/account-pool/adapter-account-routes';
import { ProviderAccountStore } from '../providers/account-pool/provider-account-store';
import { ProviderAccountRoutingService } from '../providers/account-pool/provider-account-routing-service';
import { attachAccountRoute } from '../instance/lifecycle/account-route-preflight';
import { defaultProviderAccountPools, type ProviderAccountProfile } from '../../shared/types/provider-account.types';
import { getModelRouter } from '../routing/model-router';
import type { ProviderLimitEvent } from '../core/system/provider-limit-ledger';
import { ProviderLimitLedger, createProviderLimitLedgerSchema } from '../core/system/provider-limit-ledger';
import Database from 'better-sqlite3';
import type { SqliteDriver } from '../db/sqlite-driver';

type LoopLimitDependencies = ConstructorParameters<typeof LoopProviderLimitHandler>[0];

function makeSnapshot(used: number): ProviderQuotaSnapshot {
  return {
    provider: 'claude',
    takenAt: Date.now(),
    source: 'admin-api',
    ok: true,
    windows: [{
      id: 'five_hour',
      label: 'five_hour',
      unit: 'requests',
      used,
      limit: 100,
      remaining: Math.max(0, 100 - used),
      resetsAt: Date.now() + 24 * 60 * 60 * 1000,
    }],
  } as ProviderQuotaSnapshot;
}

function makeLoopState(): LoopState {
  return {
    id: 'loop-1',
    chatId: 'chat-1',
    status: 'running',
    endedAt: null,
    endReason: undefined,
    config: { provider: 'claude', workspaceCwd: '/tmp/ws' },
  } as unknown as LoopState;
}

describe('LoopProviderLimitHandler early-resume quota probe', () => {
  const FAR_FUTURE = 24 * 60 * 60 * 1000; // stale-limit scenario: recorded reset a day away
  let deps: {
    emit: Mock<LoopLimitDependencies['emit']>;
    cloneStateForBroadcast: Mock<LoopLimitDependencies['cloneStateForBroadcast']>;
    setConvergenceNote: Mock<LoopLimitDependencies['setConvergenceNote']>;
    terminate: Mock<LoopLimitDependencies['terminate']>;
    resumeLoop: Mock<LoopLimitDependencies['resumeLoop']>;
  };
  let handler: LoopProviderLimitHandler;
  let ledger: { record: Mock<ProviderLimitLedger['record']>; getActive: Mock<ProviderLimitLedger['getActive']>; listActive: Mock<ProviderLimitLedger['listActive']>; clearActive: Mock<ProviderLimitLedger['clearActive']> };

  beforeEach(() => {
    vi.useFakeTimers();
    deps = {
      emit: vi.fn(),
      cloneStateForBroadcast: vi.fn((s: LoopState) => s),
      setConvergenceNote: vi.fn(),
      terminate: vi.fn(),
      resumeLoop: vi.fn(() => true),
    };
    handler = new LoopProviderLimitHandler(deps);
    ledger = { record: vi.fn(), getActive: vi.fn(() => null), listActive: vi.fn(() => []), clearActive: vi.fn(() => 1) };
    handler.setProviderLimitLedger(ledger);
    handler.setProviderLimitResumeScheduler(() => () => { /* durable schedule noop */ });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function parkOnLimit(state: LoopState): void {
    const outcome = handler.handleProviderLimit(state, {
      reason: 'limit',
      resumeAt: Date.now() + FAR_FUTURE,
      source: 'quota',
      action: 'throttle',
    });
    expect(outcome).toBe('parked');
  }

  it('resumes early and clears the durable gate when a fresh probe shows headroom', async () => {
    const reply = makeSnapshot(10);
    const refresher = vi.fn(async () => reply);
    handler.setQuotaSnapshotRefresher(refresher);
    parkOnLimit(makeLoopState());

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(refresher).toHaveBeenCalledWith('claude', null);
    // The gate must be dropped before the resume, or the next iteration's
    // ledger preflight instantly re-parks the loop. The loop's model names it,
    // which also clears the account-wide gate but no other model's own limit,
    // and only limits saved by the time the reply was taken.
    expect(ledger.clearActive).toHaveBeenCalledWith({
      provider: 'claude', model: resolveLoopQuotaModel(makeLoopState()), accountProfileId: null,
      detectedAtOrBefore: reply.takenAt,
    });
    expect(deps.resumeLoop).toHaveBeenCalledWith('loop-1');
  });

  it('stays parked while the probe still shows an exhausted window', async () => {
    const refresher = vi.fn(async () => makeSnapshot(100));
    handler.setQuotaSnapshotRefresher(refresher);
    parkOnLimit(makeLoopState());

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
    expect(refresher).toHaveBeenCalled();
    expect(deps.resumeLoop).not.toHaveBeenCalled();
    expect(ledger.clearActive).not.toHaveBeenCalled();
  });

  it('treats a failed probe as still limited', async () => {
    const refresher = vi.fn(async () => null);
    handler.setQuotaSnapshotRefresher(refresher);
    parkOnLimit(makeLoopState());

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(deps.resumeLoop).not.toHaveBeenCalled();
  });

  it('stops probing once the resume timer is cleared (manual resume path)', async () => {
    const refresher = vi.fn(async () => makeSnapshot(10));
    handler.setQuotaSnapshotRefresher(refresher);
    parkOnLimit(makeLoopState());

    handler.clearResumeTimer('loop-1');
    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
    expect(refresher).not.toHaveBeenCalled();
    expect(deps.resumeLoop).not.toHaveBeenCalled();
  });

  // Regression: the probe used to resume whenever every window was below 100%,
  // while the pre-iteration pre-flight parks from 90%. Between those two
  // numbers the probe resumed a loop the pre-flight re-parked milliseconds
  // later, forever, every 3 minutes.
  it('stays parked in the 90-100% band the pre-flight would park on', async () => {
    const refresher = vi.fn(async () => makeSnapshot(94));
    handler.setQuotaSnapshotRefresher(refresher);
    parkOnLimit(makeLoopState());

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
    expect(refresher).toHaveBeenCalled();
    expect(deps.resumeLoop).not.toHaveBeenCalled();
    expect(ledger.clearActive).not.toHaveBeenCalled();
  });

  it('stays parked while an overage window would trip the guard', async () => {
    const overageSnapshot: ProviderQuotaSnapshot = {
      provider: 'claude',
      takenAt: Date.now(),
      source: 'admin-api',
      ok: true,
      windows: [{
        kind: 'calendar-period',
        id: 'claude.credits',
        label: 'Credits',
        unit: 'usd',
        used: 5,
        limit: 100,
        remaining: 95,
        resetsAt: Date.now() + 24 * 60 * 60 * 1000,
        overage: true,
      }],
    };
    handler.setQuotaSnapshotRefresher(vi.fn(async () => overageSnapshot));
    parkOnLimit(makeLoopState());

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
    expect(deps.resumeLoop).not.toHaveBeenCalled();
  });

  it('resumes on that same overage snapshot once overage is allowed', async () => {
    const overageSnapshot: ProviderQuotaSnapshot = {
      provider: 'claude',
      takenAt: Date.now(),
      source: 'admin-api',
      ok: true,
      windows: [{
        kind: 'calendar-period',
        id: 'claude.credits',
        label: 'Credits',
        unit: 'usd',
        used: 5,
        limit: 100,
        remaining: 95,
        resetsAt: Date.now() + 24 * 60 * 60 * 1000,
        overage: true,
      }],
    };
    handler.setAllowOverage(true);
    handler.setQuotaSnapshotRefresher(vi.fn(async () => overageSnapshot));
    parkOnLimit(makeLoopState());

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(deps.resumeLoop).toHaveBeenCalledWith('loop-1');
  });

  it('holds a Sonnet loop parked on a snapshot that has only a Fable window (LT-1244)', async () => {
    // Low usage, so only the "no window for this model" rule can hold the park.
    const fableOnly = makeSnapshot(10);
    fableOnly.windows[0] = { ...fableOnly.windows[0], id: 'claude.weekly-fable-5-2', label: 'Weekly (Fable 5.2)' };
    const sonnetLoop = { ...makeLoopState(), config: { ...makeLoopState().config, model: 'sonnet' } } as LoopState;
    handler.setQuotaSnapshotRefresher(vi.fn(async () => fableOnly));
    parkOnLimit(sonnetLoop);

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
    expect(deps.resumeLoop).not.toHaveBeenCalled();
    expect(ledger.clearActive).not.toHaveBeenCalled();
  });

  it('holds that Sonnet park when the Fable-only reply also carries an unused credits entry (LT-1244)', async () => {
    // The usage reply can omit the account-wide windows and still list both
    // the Fable week and paid credits with nothing spent.
    const fableAndCredits = makeSnapshot(10);
    fableAndCredits.windows = [
      { ...fableAndCredits.windows[0], id: 'claude.weekly-fable-5-2', label: 'Weekly (Fable 5.2)' },
      {
        kind: 'calendar-period', id: 'claude.credits', label: 'Credits', unit: 'usd',
        used: 0, limit: 100, remaining: 100, resetsAt: Date.now() + FAR_FUTURE, overage: true,
      },
    ];
    const sonnetLoop = { ...makeLoopState(), config: { ...makeLoopState().config, model: 'sonnet' } } as LoopState;
    handler.setQuotaSnapshotRefresher(vi.fn(async () => fableAndCredits));
    parkOnLimit(sonnetLoop);

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
    expect(deps.resumeLoop).not.toHaveBeenCalled();
    expect(ledger.clearActive).not.toHaveBeenCalled();
  });

  it('resumes that Sonnet park on the same reply once paid overage is allowed', async () => {
    const fableAndCredits = makeSnapshot(10);
    fableAndCredits.windows = [
      { ...fableAndCredits.windows[0], id: 'claude.weekly-fable-5-2', label: 'Weekly (Fable 5.2)' },
      {
        kind: 'calendar-period', id: 'claude.credits', label: 'Credits', unit: 'usd',
        used: 0, limit: 100, remaining: 100, resetsAt: Date.now() + FAR_FUTURE, overage: true,
      },
    ];
    const sonnetLoop = { ...makeLoopState(), config: { ...makeLoopState().config, model: 'sonnet' } } as LoopState;
    handler.setAllowOverage(true);
    handler.setQuotaSnapshotRefresher(vi.fn(async () => fableAndCredits));
    parkOnLimit(sonnetLoop);

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
    expect(deps.resumeLoop).toHaveBeenCalledWith('loop-1');
  });

  it('never probes for a wakeup park — that is a scheduled sleep, not a limit', async () => {
    const refresher = vi.fn(async () => makeSnapshot(10));
    handler.setQuotaSnapshotRefresher(refresher);
    handler.scheduleWakeupResume(makeLoopState(), {
      resumeAt: Date.now() + FAR_FUTURE,
      reason: 'scheduled wakeup',
    });

    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
    expect(refresher).not.toHaveBeenCalled();
    expect(deps.resumeLoop).not.toHaveBeenCalled();
  });
});

describe('LoopProviderLimitHandler.clearKnownLimitGate', () => {
  it('clears active gates via the ledger and tolerates a missing ledger', () => {
    const deps = {
      emit: vi.fn(),
      cloneStateForBroadcast: vi.fn((s: LoopState) => s),
      setConvergenceNote: vi.fn(),
      terminate: vi.fn(),
      resumeLoop: vi.fn(() => true),
    };
    const handler = new LoopProviderLimitHandler(deps);
    expect(() => handler.clearKnownLimitGate('claude', null)).not.toThrow();

    const ledger = { record: vi.fn(), getActive: vi.fn(() => null), listActive: vi.fn(() => []), clearActive: vi.fn(() => 2) };
    handler.setProviderLimitLedger(ledger);
    handler.clearKnownLimitGate('claude', 'claude-sonnet-4-5');
    expect(ledger.clearActive).toHaveBeenCalledWith({ provider: 'claude', model: 'claude-sonnet-4-5', accountProfileId: null });
  });
});

describe('LoopProviderLimitHandler manual-resume throttle override', () => {
  function makeHandler() {
    const deps = {
      emit: vi.fn(),
      cloneStateForBroadcast: vi.fn((s: LoopState) => s),
      setConvergenceNote: vi.fn(),
      terminate: vi.fn(),
      resumeLoop: vi.fn(() => true),
    };
    return { deps, handler: new LoopProviderLimitHandler(deps) };
  }

  // Regression: pressing Resume cleared only the durable ledger gate, so the
  // pre-flight's live-snapshot evaluation re-parked the loop 1-3 ms later and
  // the button looked dead.
  it('lets exactly one iteration past a snapshot that would otherwise park', () => {
    const { handler } = makeHandler();
    handler.setQuotaSnapshotProvider(() => makeSnapshot(100));
    const state = makeLoopState();

    expect(handler.evaluateLoopQuotaThrottle(state).action).toBe('park-exhausted');

    handler.applyResumeOverride(state, 'user');
    expect(handler.evaluateLoopQuotaThrottle(state).action).toBe('continue');
    // One-shot: a genuinely exhausted provider must re-park immediately after.
    expect(handler.evaluateLoopQuotaThrottle(state).action).toBe('park-exhausted');
  });

  it('scopes the override to the loop that was resumed', () => {
    const { handler } = makeHandler();
    handler.setQuotaSnapshotProvider(() => makeSnapshot(100));
    const other = { ...makeLoopState(), id: 'loop-2' } as LoopState;

    handler.applyResumeOverride(makeLoopState(), 'user');
    expect(handler.evaluateLoopQuotaThrottle(other).action).toBe('park-exhausted');
  });

  it('drops a pending override when the park is disarmed', () => {
    const { handler } = makeHandler();
    handler.setQuotaSnapshotProvider(() => makeSnapshot(100));
    const state = makeLoopState();

    handler.applyResumeOverride(state, 'user');
    handler.clearResumeTimer(state.id);
    expect(handler.evaluateLoopQuotaThrottle(state).action).toBe('park-exhausted');
  });
});

describe('LoopProviderLimitHandler allowOverage wiring', () => {
  function overageSnapshot(): ProviderQuotaSnapshot {
    return {
      provider: 'claude',
      takenAt: Date.now(),
      source: 'admin-api',
      ok: true,
      windows: [{
        kind: 'calendar-period',
        id: 'claude.credits',
        label: 'Credits',
        unit: 'usd',
        used: 5,
        limit: 100,
        remaining: 95,
        resetsAt: Date.now() + 60_000,
        overage: true,
      }],
    };
  }

  it('reads the provider lazily so a mid-run settings change applies', () => {
    const deps = {
      emit: vi.fn(),
      cloneStateForBroadcast: vi.fn((s: LoopState) => s),
      setConvergenceNote: vi.fn(),
      terminate: vi.fn(),
      resumeLoop: vi.fn(() => true),
    };
    const handler = new LoopProviderLimitHandler(deps);
    handler.setQuotaSnapshotProvider(() => overageSnapshot());

    let allow = false;
    handler.setAllowOverage(() => allow);
    expect(handler.evaluateLoopQuotaThrottle(makeLoopState()).action).toBe('overage-guard');

    allow = true;
    expect(handler.evaluateLoopQuotaThrottle(makeLoopState()).action).toBe('continue');
  });

  it('lets a Sonnet loop run while only the Fable window is full, and parks a Fable loop (LT-1244)', () => {
    const handler = new LoopProviderLimitHandler({
      emit: vi.fn(), cloneStateForBroadcast: vi.fn((s: LoopState) => s), setConvergenceNote: vi.fn(),
      terminate: vi.fn(), resumeLoop: vi.fn(() => true),
    });
    const scoped = overageSnapshot();
    scoped.windows.push(
      { kind: 'rolling-window', id: 'claude.weekly', label: 'Weekly (all models)', unit: 'messages', used: 66, limit: 100, remaining: 34, resetsAt: null },
      { kind: 'rolling-window', id: 'claude.weekly-fable', label: 'Weekly (Fable)', unit: 'messages', used: 100, limit: 100, remaining: 0, resetsAt: null },
    );
    handler.setQuotaSnapshotProvider(() => scoped);
    const loopOn = (model: string) => ({ ...makeLoopState(), config: { ...makeLoopState().config, model } }) as LoopState;

    expect(handler.evaluateLoopQuotaThrottle(loopOn('sonnet')).action).toBe('continue');
    expect(handler.evaluateLoopQuotaThrottle(loopOn('fable')).action).toBe('overage-guard');

    // An unpinned loop borrows its chat's live session, so the chat's model decides.
    let chatModel = 'claude-sonnet-5-5';
    setLoopLiveChatModelReader(() => chatModel);
    try {
      expect(handler.evaluateLoopQuotaThrottle(makeLoopState()).action).toBe('continue');
      chatModel = 'claude-fable-5-2';
      expect(handler.evaluateLoopQuotaThrottle(makeLoopState()).action).toBe('overage-guard');
    } finally {
      _resetLoopQuotaModelForTesting();
    }
  });

  it('falls back to never riding overage when the settings read throws', () => {
    const deps = {
      emit: vi.fn(),
      cloneStateForBroadcast: vi.fn((s: LoopState) => s),
      setConvergenceNote: vi.fn(),
      terminate: vi.fn(),
      resumeLoop: vi.fn(() => true),
    };
    const handler = new LoopProviderLimitHandler(deps);
    handler.setQuotaSnapshotProvider(() => overageSnapshot());
    handler.setAllowOverage(() => { throw new Error('settings unavailable'); });

    expect(handler.evaluateLoopQuotaThrottle(makeLoopState()).action).toBe('overage-guard');
  });
});

describe('LoopProviderLimitHandler account-pool failover', () => {
  function stateFor(id: string) {
    return { id, chatId: 'chat', status: 'running', totalIterations: 2, currentStage: 'IMPLEMENT', config: { provider: 'claude', workspaceCwd: '/w' } } as never;
  }

  it('benches the loop account and continues instead of parking when the pool can switch', () => {
    const emit = vi.fn();
    const requestContextReset = vi.fn();
    const handler = new LoopProviderLimitHandler({
      emit,
      cloneStateForBroadcast: (state) => state,
      setConvergenceNote: vi.fn(),
      terminate: vi.fn(),
      resumeLoop: vi.fn(),
      requestContextReset,
    });
    const ledger = { record: vi.fn(), getActive: vi.fn(), listActive: vi.fn(() => []), clearActive: vi.fn() };
    handler.setProviderLimitLedger(ledger as never);
    const trySwitch = vi.fn(() => true);
    handler.setLoopAccountFailover({ currentProfileId: () => 'max-a', trySwitch });
    const state = stateFor('loop-a');
    const outcome = handler.handleProviderLimit(state, {
      reason: 'limit notice', resumeAt: null, source: 'notice', action: 'notice', mustStop: true,
    });
    expect(outcome).toBe('switched-account');
    expect(ledger.record).toHaveBeenCalledWith(expect.objectContaining({ accountProfileId: 'max-a', source: 'loop-notice' }));
    expect(trySwitch).toHaveBeenCalledWith(expect.objectContaining({ loopRunId: 'loop-a', provider: 'claude', iteration: 2 }));
    expect((state as { status: string }).status).toBe('running');
    expect(requestContextReset).toHaveBeenCalledWith('loop-a');
    // Saved at once (LT-1378): a loop paused during the limited turn does not save again before a restart.
    expect(emit).toHaveBeenCalledWith('loop:state-changed', { loopRunId: 'loop-a', state });
    expect(requestContextReset.mock.invocationCallOrder[0])
      .toBeLessThan(emit.mock.invocationCallOrder[emit.mock.calls.findIndex(([name]) => name === 'loop:state-changed')]);
  });

  it('parks as before when failover is disallowed for the signal or no switch is possible', () => {
    const handler = new LoopProviderLimitHandler({
      emit: vi.fn(),
      cloneStateForBroadcast: (state) => state,
      setConvergenceNote: vi.fn(),
      terminate: vi.fn(),
      resumeLoop: vi.fn(),
    });
    const trySwitch = vi.fn(() => false);
    handler.setLoopAccountFailover({ currentProfileId: () => 'max-a', trySwitch });
    const resumeAt = Date.now() + 60_000;
    expect(handler.handleProviderLimit(stateFor('loop-b'), { reason: 'x', resumeAt, source: 'quota', action: 'throttle', mustStop: true })).toBe('parked');
    trySwitch.mockClear();
    handler.clearResumeTimer('loop-b');
    expect(handler.handleProviderLimit(stateFor('loop-c'), { reason: 'x', resumeAt, source: 'quota', action: 'throttle', mustStop: true, accountFailover: false })).toBe('parked');
    expect(trySwitch).not.toHaveBeenCalled();
    handler.clearResumeTimer('loop-c');
  });
});

describe('LoopProviderLimitHandler provider failover', () => {
  function stateFor(id: string) {
    return { id, chatId: 'chat', status: 'running', totalIterations: 0, currentStage: 'IMPLEMENT', config: { provider: 'claude', workspaceCwd: '/w' } } as never;
  }

  function makeHandler(tryProviderFailover: (state: LoopState, reason: string) => boolean) {
    const emit = vi.fn();
    const handler = new LoopProviderLimitHandler({
      emit,
      cloneStateForBroadcast: (state) => state,
      setConvergenceNote: vi.fn(),
      terminate: vi.fn(),
      resumeLoop: vi.fn(),
      tryProviderFailover,
    });
    const ledger = { record: vi.fn(), getActive: vi.fn(), listActive: vi.fn(() => []), clearActive: vi.fn() };
    handler.setProviderLimitLedger(ledger as never);
    handler.setLoopAccountFailover({ currentProfileId: () => null, trySwitch: vi.fn(() => false) });
    return { handler, emit, ledger };
  }

  it('switches provider instead of parking, after recording the limit for the old provider', () => {
    const order: string[] = [];
    const tryProviderFailover = vi.fn(() => { order.push('switch'); return true; });
    const { handler, emit, ledger } = makeHandler(tryProviderFailover);
    ledger.record.mockImplementation(() => { order.push('record'); });
    const state = stateFor('loop-p');

    const outcome = handler.handleProviderLimit(state, {
      reason: 'weekly limit', resumeAt: Date.now() + 60_000, source: 'quota', action: 'throttle',
    });

    expect(outcome).toBe('switched-provider');
    expect(tryProviderFailover).toHaveBeenCalledWith(state, 'weekly limit');
    expect(order).toEqual(['record', 'switch']);
    expect(ledger.record).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude' }));
    expect((state as { status: string }).status).toBe('running');
    expect(emit).not.toHaveBeenCalledWith('loop:provider-limit', expect.anything());
  });

  it('saves the switched provider at once, while the loop is paused, after the switch has happened (LT-1378)', () => {
    let providerWhenSaved: string | undefined;
    const tryProviderFailover = vi.fn((target: LoopState) => { target.config.provider = 'codex'; return true; });
    const { handler, emit } = makeHandler(tryProviderFailover);
    emit.mockImplementation((name: string, payload: { state: LoopState }) => {
      if (name === 'loop:state-changed') providerWhenSaved = payload.state.config.provider;
    });
    const state = stateFor('loop-s');
    (state as { status: string }).status = 'paused';

    expect(handler.handleProviderLimit(state, {
      reason: 'limit notice', resumeAt: null, source: 'notice', action: 'notice', mustStop: true,
    })).toBe('switched-provider');
    expect(providerWhenSaved).toBe('codex');
    expect((state as { status: string }).status).toBe('paused');
  });

  it('tries a switch before terminating when no reset time is known, recording an assumed limit window', () => {
    const { handler, ledger } = makeHandler(() => true);
    const now = Date.now();
    expect(handler.handleProviderLimit(stateFor('loop-t'), {
      reason: 'limit notice', resumeAt: null, source: 'notice', action: 'notice', mustStop: true,
    })).toBe('switched-provider');
    expect(ledger.record).toHaveBeenCalledTimes(1);
    expect(ledger.record).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'claude',
      source: 'loop-notice',
      resumeAt: expect.any(Number),
    }));
    expect(ledger.record.mock.calls[0][0].resumeAt).toBeGreaterThan(now);
  });

  it('parks when no switch is possible, the switch throws, or the signal is a burst throttle', () => {
    const resumeAt = Date.now() + 60_000;
    const opts = { reason: 'x', resumeAt, source: 'quota' as const, action: 'throttle' as const, mustStop: true };

    const none = makeHandler(() => false);
    expect(none.handler.handleProviderLimit(stateFor('loop-n'), opts)).toBe('parked');
    none.handler.clearResumeTimer('loop-n');

    const throws = makeHandler(() => { throw new Error('boom'); });
    expect(throws.handler.handleProviderLimit(stateFor('loop-x'), opts)).toBe('parked');
    throws.handler.clearResumeTimer('loop-x');

    const burstSwitch = vi.fn(() => true);
    const burst = makeHandler(burstSwitch);
    expect(burst.handler.handleProviderLimit(stateFor('loop-b'), { ...opts, accountFailover: false })).toBe('parked');
    expect(burstSwitch).not.toHaveBeenCalled();
    burst.handler.clearResumeTimer('loop-b');
  });
});


describe('LoopProviderLimitHandler MiMo production account isolation', () => {
  const mimo = 'xiaomi-token-plan-ams/mimo-v2.6-pro';
  let routingEnabled = true;
  beforeEach(() => {
    routingEnabled = getModelRouter().getConfig().enabled;
    getModelRouter().updateConfig({ enabled: false });
    loopSettings.model = mimo;
  });
  afterEach(() => {
    getModelRouter().updateConfig({ enabled: routingEnabled });
    loopSettings.model = undefined;
    vi.useRealTimers();
  });

  function harness(options: { initialRoute?: boolean; legacyOnly?: boolean; automatic?: boolean; ledger?: ProviderLimitLedger } = {}) {
    const profiles: ProviderAccountProfile[] = ['legacy', ...(options.legacyOnly ? [] : ['placeholder-b'])].map((id, priority) => ({
      id, provider: 'opencode', label: id, priority, expectedIdentity: null, expectedAccountKey: null, planLabel: null,
      enabled: true, automationPolicy: 'allow-routed', isLegacy: id === 'legacy', region: 'ams', createdAt: 1, updatedAt: 1,
    }));
    const pools = defaultProviderAccountPools();
    pools.opencode = { ...pools.opencode, failoverMode: options.automatic ? 'automatic' : 'off', acknowledgedOwnershipAt: 1, switchCooldownMs: 0 };
    const store = new ProviderAccountStore({ read: () => ({ profiles, pools }) });
    const recycle = vi.fn();
    const notify = vi.fn();
    const accounts = new LoopAccountFailover({ store: () => store, cachedBindingState: () => 'authenticated',
      getParkedProfileIds: (provider, model) => options.ledger?.getParkedProfileIds({ provider, model }) ?? [],
      getParkedSince: (provider, model) => options.ledger?.getParkedSince({ provider, model }) ?? new Map(), getQuotaEvidence: () => null, notify });
    const state = { ...makeLoopState(), config: { ...makeLoopState().config, provider: 'opencode', initialPrompt: 'placeholder goal' },
      totalIterations: 2, currentStage: 'IMPLEMENT' } as LoopState;
    if (options.initialRoute !== false) {
      const adapter = {};
      rememberAdapterAccountRoute(adapter, { provider: 'opencode', profileId: 'legacy', source: 'default', executionNodeId: 'local', region: 'ams' });
      accounts.noteIterationAdapter(state.id, adapter, { provider: 'opencode', model: mimo });
    }
    accounts.registerRecycler(state.id, recycle);
    const emit = vi.fn();
    const reset = vi.fn();
    const handler = new LoopProviderLimitHandler({ emit, cloneStateForBroadcast: (s) => s,
      setConvergenceNote: vi.fn(), terminate: vi.fn(), resumeLoop: vi.fn(), requestContextReset: reset });
    handler.setLoopAccountFailover(accounts);
    handler.setProviderLimitResumeScheduler(() => () => { /* synthetic durable scheduler */ });
    const records: unknown[] = [];
    const ledger = {
      getActive: vi.fn<(_: unknown) => ProviderLimitEvent | null>(() => null),
      listActive: vi.fn((): ProviderLimitEvent[] => []),
      record: vi.fn((record) => { records.push(record); return { id: 'placeholder-limit', ...record }; }),
      clearActive: vi.fn(() => 1),
    };
    handler.setProviderLimitLedger(ledger);
    const quota = vi.fn(() => ({ ...makeSnapshot(100), provider: 'opencode' as const }));
    handler.setQuotaSnapshotProvider(quota);
    return { state, handler, accounts, store, ledger, quota, records, recycle, notify, emit, reset };
  }

  function known(model: string | null, accountProfileId: string | null = null): ProviderLimitEvent {
    return { id: 'placeholder-limit', provider: 'opencode', model, accountProfileId,
      source: 'synthetic-limit', detectedAt: Date.now(), resumeAt: Date.now() + 600_000, instanceId: null };
  }

  it.each([mimo, null])('actual account selection vetoes a candidate gated by %s without recycling', (candidateModel) => {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const ledger = new ProviderLimitLedger(db);
    const h = harness({ automatic: true, ledger });
    try {
      const base = { provider: 'opencode' as const, detectedAt: Date.now() - 100, resumeAt: Date.now() + 600_000,
        source: 'historical regular refusal', instanceId: null };
      const candidate = ledger.record({ ...base, model: candidateModel, accountProfileId: 'placeholder-b' });
      const native = ledger.record({ ...base, model: 'opencode/big-pickle', accountProfileId: null });
      h.handler.setProviderLimitLedger(ledger);
      loopSettings.model = 'opencode/big-pickle'; // reactive selection retains CURRENT MiMo authority
      expect(h.handler.handleProviderLimit(h.state, { reason: 'current MiMo refused', resumeAt: base.resumeAt,
        source: 'notice', action: 'notice', mustStop: true })).toBe('parked');
      expect(h.accounts.currentProfileId(h.state.id, 'opencode')).toBe('legacy');
      expect(h.recycle).not.toHaveBeenCalled();
      expect(ledger.list().map((row) => row.id)).toEqual(expect.arrayContaining([candidate.id, native.id]));
      expect(ledger.list().filter((row) => row.accountProfileId === null && row.model === null)).toHaveLength(1);
      expect(ledger.list().filter((row) => row.accountProfileId === null && row.model === mimo)).toHaveLength(0);
    } finally { h.handler.clearResumeTimer(h.state.id); db.close(); }
  });

  it.each([
    ['manual', mimo], ['early', mimo], ['manual', null], ['early', null],
  ] as const)('%s recovery consumes accepted historical/account-wide gate %s after model/profile mutation', async (mode, gateModel) => {
    vi.useFakeTimers();
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const ledger = new ProviderLimitLedger(db);
    const h = harness({ initialRoute: false, legacyOnly: true });
    try {
      const base = { provider: 'opencode' as const, detectedAt: Date.now() - 100, resumeAt: Date.now() + 600_000,
        source: 'historical regular refusal', instanceId: null };
      ledger.record({ ...base, model: gateModel, accountProfileId: 'legacy' });
      const native = ledger.record({ ...base, model: 'opencode/big-pickle', accountProfileId: null });
      const foreign = ledger.record({ ...base, model: mimo, accountProfileId: 'placeholder-b' });
      const expired = ledger.record({ ...base, model: mimo, accountProfileId: null,
        detectedAt: Date.now() - 1000, resumeAt: Date.now() - 1 });
      h.handler.setProviderLimitLedger(ledger);
      const refresh = vi.fn(async () => ({ ...makeSnapshot(10), provider: 'opencode' as const }));
      h.handler.setQuotaSnapshotRefresher(refresh);
      expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
      // A later account-wide refusal and mutable account/settings do not replace the accepted park scope.
      if (gateModel !== null) ledger.record({ ...base, model: null, accountProfileId: null });
      loopSettings.model = 'opencode/big-pickle';
      const replacement = {};
      rememberAdapterAccountRoute(replacement, { provider: 'opencode', profileId: 'placeholder-b', source: 'default', executionNodeId: 'local', region: 'sgp' });
      h.accounts.noteIterationAdapter(h.state.id, replacement, { provider: 'opencode', model: 'xiaomi-token-plan-sgp/mimo-v2.6-pro' });
      if (mode === 'manual') {
        h.handler.clearResumeTimer(h.state.id, true);
        h.handler.applyResumeOverride(h.state, 'user');
        expect(refresh).not.toHaveBeenCalled();
      } else {
        await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 1);
        expect(refresh).toHaveBeenCalledWith('opencode', null);
        expect(refresh).toHaveBeenCalledTimes(1);
      }
      expect(ledger.list().map((row) => row.id).sort()).toEqual([native.id, foreign.id, expired.id].sort());
      expect(ledger.getActive({ provider: 'opencode', model: mimo, accountProfileId: 'legacy' })).toBeNull();
    } finally { h.handler.clearResumeTimer(h.state.id); db.close(); }
  });

  it.each(['opencode/big-pickle', 'openrouter/placeholder-model', 'auto', '', undefined, 'aio-mimo-placeholder-b/mimo-v2.6-pro'])(
    'bypasses stale MiMo quota and account-wide ledger before the %s replacement exists', (model) => {
      const h = harness({ automatic: true });
      h.ledger.getActive.mockReturnValue(known(null, 'legacy'));
      loopSettings.model = model;
      expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('skipped');
      expect(h.handler.evaluateLoopQuotaThrottle(h.state).action).toBe('continue');
      expect(h.quota).not.toHaveBeenCalled();
      expect(h.state.status).toBe('running');
      expect(h.records).toEqual([]);
      expect(h.recycle).not.toHaveBeenCalled();
      expect(h.notify).not.toHaveBeenCalled();
      if (h.ledger.getActive.mock.calls.length) {
        expect(h.ledger.getActive).toHaveBeenCalledWith(expect.objectContaining({ model, accountProfileId: null }));
      }
    },
  );

  it.each(['xiaomi-token-plan/mimo-v2.6-pro', 'xiaomi-token-plan-ams/mimo-v2.6-pro', 'xiaomi-token-plan-sgp/mimo-v2.6-pro', 'xiaomi-token-plan-cn/mimo-v2.6-pro'])(
    'retains confirmed current MiMo preventive account scope for %s', (model) => {
      const h = harness();
      loopSettings.model = model;
      h.ledger.getActive.mockReturnValue(known(null, 'legacy'));
      expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
      expect(h.handler.evaluateLoopQuotaThrottle(h.state).action).toBe('park-exhausted');
      expect(h.quota).toHaveBeenCalledWith('opencode', 'legacy');
      h.handler.clearResumeTimer(h.state.id);
    },
  );

  it('uses effective enabled routing rather than treating a configured MiMo default as the routed model', () => {
    const h = harness();
    getModelRouter().updateConfig({ enabled: true });
    expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('skipped');
    expect(h.handler.evaluateLoopQuotaThrottle(h.state).action).toBe('continue');
    expect(h.ledger.getActive).not.toHaveBeenCalled();
    expect(h.quota).not.toHaveBeenCalled();
    // An explicit downshift follows the same concrete-model precedence as invocation.
    expect(h.handler.evaluateLoopQuotaThrottle(h.state, mimo).action).toBe('park-exhausted');
  });

  it.each([false, true])('lets real route preflight select usable nonlegacy after unknown pooled attribution (old Zen: %s)', async (oldZen) => {
    const h = harness({ initialRoute: false });
    if (oldZen) h.accounts.noteIterationAdapter(h.state.id, {}, { provider: 'opencode', model: 'opencode/big-pickle' });
    h.ledger.getActive.mockReturnValue(known(null, 'legacy'));
    expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('skipped');
    expect(h.handler.evaluateLoopQuotaThrottle(h.state).action).toBe('continue');
    expect(h.ledger.getActive).not.toHaveBeenCalled();
    expect(h.quota).not.toHaveBeenCalled();
    const routing = new ProviderAccountRoutingService({ store: h.store,
      bindingService: { checkBinding: async () => ({ state: 'authenticated' }) } as never,
      getParkedProfileIds: () => ['legacy'], getParkedSince: () => new Map([['legacy', Date.now()]]),
      getQuotaEvidence: (_provider, id) => id === 'legacy' ? { allowancePct: 100 } : { allowancePct: 10 } });
    const options = await attachAccountRoute('opencode', { model: mimo }, 'loop', { routingService: routing });
    expect(options.accountRoute?.profileId).toBe('placeholder-b');
    const adapter = {};
    rememberAdapterAccountRoute(adapter, options.accountRoute);
    h.accounts.noteIterationAdapter(h.state.id, adapter, { provider: 'opencode', model: mimo });
    h.quota.mockImplementation(() => ({ ...makeSnapshot(10), provider: 'opencode' }));
    h.ledger.getActive.mockReturnValue(null);
    expect(h.handler.evaluateLoopQuotaThrottle(h.state).action).toBe('continue');
    expect(h.quota).toHaveBeenCalledWith('opencode', 'placeholder-b');
  });

  it('retains initial legacy-only MiMo global preventive checks without inventing a pool', () => {
    const h = harness({ initialRoute: false, legacyOnly: true });
    h.ledger.getActive.mockReturnValue(known(null));
    expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
    expect(h.handler.evaluateLoopQuotaThrottle(h.state).action).toBe('park-exhausted');
    expect(h.quota).toHaveBeenCalledWith('opencode', null);
    h.handler.clearResumeTimer(h.state.id);
  });

  it.each(['known-ledger', 'live-quota'])('early-lifts an accepted initial legacy MiMo %s park using its immutable scope', async (source) => {
    vi.useFakeTimers();
    const h = harness({ initialRoute: false, legacyOnly: true });
    const db = new Database(':memory:');
    const resume = vi.fn(() => true);
    const handler = new LoopProviderLimitHandler({ emit: vi.fn(), cloneStateForBroadcast: (state) => state,
      setConvergenceNote: vi.fn(), terminate: vi.fn(), resumeLoop: resume });
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      const resumeAt = Date.now() + 600_000;
      ledger.record({ provider: 'opencode', model: 'opencode/big-pickle', detectedAt: Date.now(), resumeAt, source: 'native control', instanceId: null });
      if (source === 'known-ledger') ledger.record({ provider: 'opencode', model: null, detectedAt: Date.now(), resumeAt, source: 'legacy control', instanceId: null });
      handler.setLoopAccountFailover(h.accounts);
      handler.setProviderLimitLedger(ledger);
      handler.setProviderLimitResumeScheduler(() => vi.fn());
      const refresh = vi.fn(async () => ({ ...makeSnapshot(10), provider: 'opencode' as const }));
      handler.setQuotaSnapshotRefresher(refresh);
      if (source === 'known-ledger') {
        expect(handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
      } else {
        handler.setQuotaSnapshotProvider(() => ({ ...makeSnapshot(100), provider: 'opencode' }));
        const decision = handler.evaluateLoopQuotaThrottle(h.state);
        expect(decision.action).toBe('park-exhausted');
        expect(Object.isFrozen(decision.limitScope)).toBe(true);
        loopSettings.model = 'opencode/big-pickle';
        expect(handler.handleProviderLimit(h.state, { reason: 'accepted allowance exhaustion', resumeAt,
          source: 'quota', action: decision.action, limitScope: decision.limitScope })).toBe('parked');
      }
      expect(h.accounts.currentModel(h.state.id, 'opencode')).toBeNull();
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 1);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(refresh).toHaveBeenCalledWith('opencode', null);
      expect(resume).toHaveBeenCalledWith(h.state.id);
      expect(ledger.list().filter((row) => row.model === null)).toHaveLength(0);
      expect(ledger.list().map((row) => row.model)).toEqual(['opencode/big-pickle']);
    } finally {
      handler.clearResumeTimer(h.state.id);
      db.close();
    }
  });

  it.each([
    [0, false, 1, 1], [0, true, 1, 1], [1, false, 2, 1], [2, false, 2, 0],
  ])('writes one limit per signal while retaining durability retry (fail writes %s, switch %s)', (failWrites, switched, expectedWrites, expectedRows) => {
    const h = harness();
    const db = new Database(':memory:');
    const warn = vi.spyOn(getLogger('LoopProviderLimitHandler'), 'warn');
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      const record = vi.fn((opts: Parameters<ProviderLimitLedger['record']>[0]) => {
        if (record.mock.calls.length <= failWrites) throw new Error('synthetic write failure');
        return ledger.record(opts);
      });
      h.handler.setProviderLimitLedger({ record, getActive: (opts) => ledger.getActive(opts), listActive: (opts) => ledger.listActive(opts), clearActive: (opts) => ledger.clearActive(opts) });
      h.handler.setLoopAccountFailover({ currentProfileId: () => 'legacy', currentModel: () => mimo, trySwitch: () => switched });
      expect(h.handler.handleProviderLimit(h.state, { reason: 'same signal', resumeAt: Date.now() + 600_000,
        source: 'notice', action: 'notice', mustStop: true })).toBe(switched ? 'switched-account' : 'parked');
      expect(record).toHaveBeenCalledTimes(expectedWrites);
      expect(warn).toHaveBeenCalledTimes(failWrites);
      expect(ledger.list()).toHaveLength(expectedRows);
      expect(ledger.list().every((row) => row.model === null)).toBe(true);
    } finally {
      h.handler.clearResumeTimer(h.state.id);
      warn.mockRestore();
      db.close();
    }
  });

  it('retains current MiMo model:null native-limit rotation after live settings select Zen', () => {
    const h = harness({ automatic: true });
    loopSettings.model = 'opencode/big-pickle';
    expect(h.handler.handleProviderLimit(h.state, { reason: 'MiMo native limit', resumeAt: null,
      source: 'notice', action: 'notice', mustStop: true })).toBe('switched-account');
    expect(h.accounts.currentProfileId(h.state.id, 'opencode')).toBe('placeholder-b');
    expect(h.records).toEqual([expect.objectContaining({ model: null, accountProfileId: 'legacy' })]);
    expect(h.recycle).toHaveBeenCalledTimes(1);
    expect(h.reset).toHaveBeenCalledWith(h.state.id);
  });

  it('parks a route-less Zen rejection and keeps only its exact durable model scope', async () => {
    const h = harness({ automatic: true });
    const options = await attachAccountRoute('opencode', { model: 'opencode/big-pickle' }, 'loop');
    expect(options.accountRoute).toBeUndefined();
    h.accounts.noteIterationAdapter(h.state.id, {}, { provider: 'opencode', model: options.model });
    expect(h.handler.handleProviderLimit(h.state, { reason: 'Zen native limit', resumeAt: Date.now() + 600_000,
      source: 'notice', action: 'notice', mustStop: true })).toBe('parked');
    expect(h.accounts.currentProfileId(h.state.id, 'opencode')).toBeNull();
    expect(h.records).toEqual([expect.objectContaining({ model: 'opencode/big-pickle', accountProfileId: null })]);
    expect(h.recycle).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.emit).toHaveBeenCalledWith('loop:provider-limit', expect.objectContaining({ willResume: true }));
    h.handler.clearResumeTimer(h.state.id, true);
    h.handler.applyResumeOverride(h.state, 'user');
    expect(h.ledger.clearActive).toHaveBeenCalledWith({ provider: 'opencode', model: 'opencode/big-pickle', accountProfileId: null, includeAccountWideFallback: false });
    h.handler.clearResumeTimer(h.state.id);
  });

  it('parks unknown native rejection without poisoning the legacy MiMo account-wide ledger', () => {
    const h = harness({ automatic: true });
    h.accounts.noteIterationAdapter(h.state.id, {});
    expect(h.handler.handleProviderLimit(h.state, { reason: 'unknown native limit', resumeAt: Date.now() + 600_000,
      source: 'notice', action: 'notice', mustStop: true })).toBe('parked');
    expect(h.records).toEqual([]);
    expect(h.recycle).not.toHaveBeenCalled();
    h.handler.applyResumeOverride(h.state, 'user');
    expect(h.ledger.clearActive).not.toHaveBeenCalled();
    h.handler.clearResumeTimer(h.state.id);
  });

  it('rejects a foreign MiMo profile even when a sink offers the exact native model', () => {
    const h = harness();
    loopSettings.model = 'opencode/big-pickle';
    h.ledger.getActive.mockReturnValue(known('opencode/big-pickle', 'placeholder-b'));
    expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('skipped');
    expect(h.state.status).toBe('running');
  });

  it('honors an exact Zen durable gate before replacement without rotating or probing the old MiMo adapter', async () => {
    vi.useFakeTimers();
    const h = harness({ automatic: true });
    loopSettings.model = 'opencode/big-pickle';
    const refresh = vi.fn(async () => ({ ...makeSnapshot(10), provider: 'opencode' as const }));
    h.handler.setQuotaSnapshotRefresher(refresh);
    h.ledger.getActive.mockReturnValue(known('opencode/big-pickle'));
    expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
    expect(h.records).toEqual([]);
    expect(h.recycle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 1);
    expect(refresh).not.toHaveBeenCalled();
    h.handler.clearResumeTimer(h.state.id, true);
    h.handler.applyResumeOverride(h.state, 'user');
    expect(h.ledger.clearActive).toHaveBeenCalledWith({ provider: 'opencode', model: 'opencode/big-pickle', accountProfileId: null, includeAccountWideFallback: false });
    h.handler.clearResumeTimer(h.state.id);
  });

  it.each([false, true])('manual native resume preserves the real MiMo legacy gate after cancellation (replacement=%s)', (replacement) => {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    const h = harness();
    try {
      createProviderLimitLedgerSchema(db);
      const ledger = new ProviderLimitLedger(db);
      const base = { provider: 'opencode' as const, detectedAt: Date.now() - 100, resumeAt: Date.now() + 600_000, source: 'synthetic', instanceId: null };
      ledger.record({ ...base, model: null, accountProfileId: 'legacy' });
      ledger.record({ ...base, model: 'opencode/big-pickle' });
      h.handler.setProviderLimitLedger(ledger);
      loopSettings.model = 'opencode/big-pickle';
      if (replacement) h.accounts.noteIterationAdapter(h.state.id, {}, { provider: 'opencode', model: loopSettings.model });
      expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
      h.handler.clearResumeTimer(h.state.id, true);
      h.handler.applyResumeOverride(h.state, 'user');
      expect(ledger.list({ provider: 'opencode' })).toEqual([expect.objectContaining({ model: null, accountProfileId: null })]);
      expect(h.handler.evaluateLoopQuotaThrottle(h.state).action).toBe('continue');
    } finally {
      h.handler.clearResumeTimer(h.state.id);
      db.close();
    }
  });

  it('default cleanup removes a remembered preventive native park scope', () => {
    const h = harness();
    loopSettings.model = 'opencode/big-pickle';
    h.ledger.getActive.mockReturnValue(known(loopSettings.model));
    expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
    h.handler.clearResumeTimer(h.state.id);
    h.accounts.clear(h.state.id);
    h.handler.applyResumeOverride(h.state, 'user');
    expect(h.ledger.clearActive).not.toHaveBeenCalled();
  });

  it('ignores an old MiMo refresh that completes after a native Zen park replaces it', async () => {
    vi.useFakeTimers();
    const h = harness();
    const db = new Database(':memory:') as unknown as SqliteDriver;
    try {
      createProviderLimitLedgerSchema(db);
      const ledger = new ProviderLimitLedger(db);
      const base = { provider: 'opencode' as const, detectedAt: Date.now() - 100, resumeAt: Date.now() + 600_000, source: 'synthetic', instanceId: null };
      ledger.record({ ...base, model: null, accountProfileId: 'legacy' });
      ledger.record({ ...base, model: 'opencode/big-pickle' });
      let resolveRefresh!: (snapshot: ProviderQuotaSnapshot) => void;
      const refresh = vi.fn(() => new Promise<ProviderQuotaSnapshot>((resolve) => { resolveRefresh = resolve; }));
      const resumeLoop = vi.fn(() => true);
      const handler = new LoopProviderLimitHandler({ emit: h.emit, cloneStateForBroadcast: (s) => s,
        setConvergenceNote: vi.fn(), terminate: vi.fn(), resumeLoop });
      handler.setLoopAccountFailover(h.accounts);
      handler.setProviderLimitLedger(ledger);
      handler.setProviderLimitResumeScheduler(() => () => { /* synthetic schedule */ });
      handler.setQuotaSnapshotRefresher(refresh);
      expect(handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 1);
      expect(refresh).toHaveBeenCalledWith('opencode', 'legacy');
      loopSettings.model = 'opencode/big-pickle';
      expect(handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
      resolveRefresh({ ...makeSnapshot(10), provider: 'opencode' });
      await vi.advanceTimersByTimeAsync(0);
      expect(resumeLoop).not.toHaveBeenCalled();
      expect(h.state.status).toBe('provider-limit');
      expect(ledger.list({ provider: 'opencode' }).map((event) => event.model)).toEqual([null, 'opencode/big-pickle']);
      expect(vi.getTimerCount()).toBe(0);
      handler.clearResumeTimer(h.state.id);
    } finally {
      h.handler.clearResumeTimer(h.state.id);
      db.close();
    }
  });

  it('retains a native park through banner cancellation and consumes its scope on later manual resume', () => {
    const h = harness();
    loopSettings.model = 'opencode/big-pickle';
    h.ledger.getActive.mockReturnValue(known(loopSettings.model));
    expect(h.handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
    h.handler.clearResumeTimer(h.state.id, true);
    expect(h.state.status).toBe('provider-limit');
    h.handler.clearResumeTimer(h.state.id, true);
    h.handler.applyResumeOverride(h.state, 'user');
    expect(h.ledger.clearActive).toHaveBeenLastCalledWith({ provider: 'opencode', model: loopSettings.model, accountProfileId: null, includeAccountWideFallback: false });
    h.accounts.clear(h.state.id);
    h.ledger.clearActive.mockClear();
    h.handler.applyResumeOverride(h.state, 'user');
    expect(h.ledger.clearActive).not.toHaveBeenCalled();
  });

  it.each(['resume', 'decline', 'throw'] as const)('cleans an in-process native park after timer callback %s', async (outcome) => {
    vi.useFakeTimers();
    const h = harness();
    loopSettings.model = 'opencode/big-pickle';
    h.ledger.getActive.mockReturnValue(known(loopSettings.model));
    h.handler.setProviderLimitResumeScheduler(null);
    const resumeLoop = vi.fn(() => {
      if (outcome === 'throw') throw new Error('synthetic resume failure');
      if (outcome === 'decline') return false;
      h.handler.clearResumeTimer(h.state.id, true);
      h.handler.applyResumeOverride(h.state, 'limit-wake');
      return true;
    });
    // Existing constructor port; exercise the real scheduled timer callback.
    const handler = new LoopProviderLimitHandler({ emit: h.emit, cloneStateForBroadcast: (s) => s,
      setConvergenceNote: vi.fn(), terminate: vi.fn(), resumeLoop });
    handler.setLoopAccountFailover(h.accounts);
    handler.setProviderLimitLedger(h.ledger);
    // Use this handler for the coordinator's synchronous resume callback.
    resumeLoop.mockImplementation(() => {
      if (outcome === 'throw') throw new Error('synthetic resume failure');
      if (outcome === 'decline') return false;
      handler.clearResumeTimer(h.state.id, true);
      handler.applyResumeOverride(h.state, 'limit-wake');
      return true;
    });
    expect(handler.maybeParkKnownProviderLimit(h.state)).toBe('parked');
    if (outcome === 'throw') await expect(vi.advanceTimersByTimeAsync(605_001)).rejects.toThrow('synthetic resume failure');
    else await vi.advanceTimersByTimeAsync(605_001);
    expect(resumeLoop).toHaveBeenCalledTimes(1);
    // The timer is a limit wake: the park's own row has expired, and one still in force is newer evidence.
    expect(h.ledger.clearActive).not.toHaveBeenCalled();
    h.accounts.clear(h.state.id);
    h.ledger.clearActive.mockClear();
    handler.applyResumeOverride(h.state, 'user');
    expect(h.ledger.clearActive).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    handler.clearResumeTimer(h.state.id);
  });
});

describe('LoopProviderLimitHandler park on one model\'s own weekly window (LT-1244)', () => {
  const resetsAt = Date.now() + 3_600_000;
  function snapshotWith(fableUsed: number, weeklyUsed = 40, fableFirst = false): ProviderQuotaSnapshot {
    // A real reply carries both all-models windows (five hours and the week) beside the model's own week.
    const windows: ProviderQuotaSnapshot['windows'] = [
      { kind: 'rolling-window', id: 'claude.5h', label: 'Five hours', unit: 'messages', used: 5, limit: 100, remaining: 95, resetsAt },
      { kind: 'rolling-window', id: 'claude.weekly', label: 'Weekly (all models)', unit: 'messages', used: weeklyUsed, limit: 100, remaining: 100 - weeklyUsed, resetsAt },
      { kind: 'rolling-window', id: 'claude.weekly-fable-5-2', label: 'Weekly (Fable 5.2)', unit: 'messages', used: fableUsed, limit: 100, remaining: 100 - fableUsed, resetsAt },
    ];
    return { provider: 'claude', takenAt: Date.now(), source: 'admin-api', ok: true, windows: fableFirst ? windows.reverse() : windows };
  }
  function loopOn(id: string, model: string): LoopState {
    return { ...makeLoopState(), id, config: { ...makeLoopState().config, model, contextStrategy: 'fresh-child' } } as LoopState;
  }
  function harness(snapshot: ProviderQuotaSnapshot, accounts?: { currentProfileId: () => string | null; trySwitch: () => boolean }) {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const ledger = new ProviderLimitLedger(db);
    const resumeLoop = vi.fn((_loopRunId: string) => true);
    const handler = new LoopProviderLimitHandler({
      emit: vi.fn(), cloneStateForBroadcast: vi.fn((s: LoopState) => s), setConvergenceNote: vi.fn(),
      terminate: vi.fn(), resumeLoop,
    });
    handler.setProviderLimitLedger(ledger);
    handler.setLoopAccountFailover(accounts ?? { currentProfileId: () => null, trySwitch: () => false });
    handler.setProviderLimitResumeScheduler(() => () => { /* durable schedule noop */ });
    handler.setQuotaSnapshotProvider(() => snapshot);
    return { db, ledger, handler, resumeLoop };
  }
  /** The coordinator's pre-flight: the ledger gate, then the throttle, parking on its decision. */
  function preflight(handler: LoopProviderLimitHandler, state: LoopState): string {
    const known = handler.maybeParkKnownProviderLimit(state);
    if (known !== 'skipped') return known;
    const throttle = handler.evaluateLoopQuotaThrottle(state);
    if (throttle.action === 'continue') return 'continue';
    return handler.handleProviderLimit(state, {
      reason: throttle.reason ?? 'limit', resumeAt: throttle.resumeAt ?? null, source: 'quota',
      action: throttle.action, windowId: throttle.window?.id, limitScope: throttle.limitScope,
    });
  }

  it('records the Fable park for Fable only, so a Sonnet loop on the account still starts', () => {
    const { db, ledger, handler } = harness(snapshotWith(100));
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    const sonnet = loopOn('loop-sonnet', 'claude-sonnet-5-5');
    try {
      expect(preflight(handler, fable)).toBe('parked');
      expect(ledger.list()).toEqual([expect.objectContaining({ provider: 'claude', model: 'claude-fable-5-2', resumeAt: resetsAt })]);
      expect(preflight(handler, sonnet)).toBe('continue');
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
    }
  });

  it('parks a Fable loop until the Fable week resets, although extra-usage credits are in use with no reset of their own', () => {
    // The 15 December verifier's account: all models 66%, Fable spent, this month's credits 475 of 5,854.
    const withCredits = snapshotWith(100, 66);
    withCredits.windows.push(
      { kind: 'rolling-window', id: 'claude.credits', label: 'Extra usage credits', unit: 'usd', used: 475, limit: 5854, remaining: 5379, resetsAt: null, overage: true },
    );
    const { db, ledger, handler } = harness(withCredits);
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    const sonnet = loopOn('loop-sonnet', 'claude-sonnet-5-5');
    try {
      expect(preflight(handler, fable)).toBe('parked');
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-fable-5-2', resumeAt: resetsAt })]);
      expect(preflight(handler, sonnet)).toBe('continue');
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
    }
  });

  it('benches the whole pooled account it moves the Fable loop off, since the next spawn may use another model', () => {
    const trySwitch = vi.fn(() => true);
    const { db, ledger, handler } = harness(snapshotWith(95), { currentProfileId: () => 'account-x', trySwitch });
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    const sonnet = loopOn('loop-sonnet', 'claude-sonnet-5-5');
    try {
      expect(preflight(handler, fable)).toBe('switched-account');
      expect(trySwitch).toHaveBeenCalledTimes(1);
      expect(ledger.list()).toEqual([expect.objectContaining({ model: null, accountProfileId: 'account-x' })]);
      // The next spawn's account choice skips the account whatever model it spawns with (a downshift to Sonnet included).
      expect(ledger.getParkedProfileIds({ provider: 'claude', model: 'claude-fable-5-2' })).toEqual(['account-x']);
      expect(ledger.getParkedProfileIds({ provider: 'claude', model: 'sonnet' })).toEqual(['account-x']);
      // A Sonnet loop on that account moves too rather than parking.
      expect(preflight(handler, sonnet)).toBe('switched-account');
    } finally {
      db.close();
    }
  });

  it('parks a second Fable loop on the recorded Fable limit when its usage reading is missing, but not a Sonnet loop', () => {
    let snapshot: ProviderQuotaSnapshot | null = snapshotWith(100);
    const { db, ledger, handler } = harness(snapshotWith(100));
    handler.setQuotaSnapshotProvider(() => snapshot);
    const first = loopOn('loop-fable', 'claude-fable-5-2');
    const second = loopOn('loop-fable-2', 'claude-fable-5-2');
    const sonnet = loopOn('loop-sonnet', 'claude-sonnet-5-5');
    try {
      expect(preflight(handler, first)).toBe('parked');
      // No usage reading yet (just after a restart, or the endpoint failed): the throttle alone would let it run.
      snapshot = null;
      expect(preflight(handler, second)).toBe('parked');
      expect(preflight(handler, sonnet)).toBe('continue');
      expect(ledger.list()).toHaveLength(1);
    } finally {
      handler.clearResumeTimer(first.id);
      handler.clearResumeTimer(second.id);
      db.close();
    }
  });

  it('records the Fable park for Fable only when a pooled loop cannot move to another account', () => {
    const trySwitch = vi.fn(() => false);
    const { db, ledger, handler } = harness(snapshotWith(100), { currentProfileId: () => 'account-x', trySwitch });
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    const sonnet = loopOn('loop-sonnet', 'claude-sonnet-5-5');
    try {
      expect(preflight(handler, fable)).toBe('parked');
      expect(trySwitch).toHaveBeenCalledTimes(1);
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-fable-5-2', accountProfileId: 'account-x', resumeAt: resetsAt })]);
      expect(ledger.getParkedProfileIds({ provider: 'claude', model: 'claude-sonnet-5-5' })).toEqual([]);
      expect(preflight(handler, sonnet)).toBe('continue');
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
    }
  });

  it('records a Fable limit notice for Fable only when the refreshed usage shows only the Fable week spent', async () => {
    const { db, ledger, handler } = harness(snapshotWith(100));
    handler.setQuotaSnapshotRefresher(async () => snapshotWith(100));
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    try {
      const derived = await handler.deriveProviderLimitResumeAfterRefresh(fable, 'You have reached your Fable limit');
      expect(derived.windowId).toBe('claude.weekly-fable-5-2');
      expect(handler.handleProviderLimit(fable, { reason: 'notice', ...derived, source: 'notice', action: 'notice', mustStop: true })).toBe('parked');
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-fable-5-2' })]);
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
    }
  });

  it('records the whole account when the all-models window is as full as the Fable week', async () => {
    // Fable listed first, so only the tie rule (not reply order) picks the all-models window.
    const { db, ledger, handler } = harness(snapshotWith(100, 100, true));
    handler.setQuotaSnapshotRefresher(async () => snapshotWith(100, 100, true));
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    const sonnet = loopOn('loop-sonnet', 'claude-sonnet-5-5');
    try {
      const derived = await handler.deriveProviderLimitResumeAfterRefresh(fable, 'You have reached your limit');
      expect(derived.windowId).toBe('claude.weekly');
      expect(handler.handleProviderLimit(fable, { reason: 'notice', ...derived, source: 'notice', action: 'notice', mustStop: true })).toBe('parked');
      expect(ledger.list()).toEqual([expect.objectContaining({ provider: 'claude', model: null, resumeAt: resetsAt })]);
      expect(preflight(handler, sonnet)).toBe('parked');
    } finally {
      handler.clearResumeTimer(fable.id);
      handler.clearResumeTimer(sonnet.id);
      db.close();
    }
  });

  function recordSonnetLimit(ledger: ProviderLimitLedger): void {
    ledger.record({
      provider: 'claude', model: 'claude-sonnet-5-5', accountProfileId: null,
      detectedAt: Date.now(), resumeAt: resetsAt, source: 'provider-limit-signal', instanceId: 'other-session',
    });
  }
  function onlyWindow(id: string, used: number): ProviderQuotaSnapshot {
    return {
      provider: 'claude', takenAt: Date.now(), source: 'admin-api', ok: true,
      windows: [{ kind: 'rolling-window', id, label: id, unit: 'messages', used, limit: 100, remaining: 100 - used, resetsAt }],
    };
  }

  it('an early resume of the Fable loop clears its own limit and keeps the Sonnet limit on the account', async () => {
    vi.useFakeTimers();
    const { db, ledger, handler, resumeLoop } = harness(snapshotWith(100));
    handler.setQuotaSnapshotRefresher(async () => onlyWindow('claude.weekly-fable-5-2', 10));
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    // The coordinator's resume for a limit wake: the probe clears its own park's limits.
    resumeLoop.mockImplementation((loopRunId) => {
      handler.clearResumeTimer(loopRunId, true);
      handler.applyResumeOverride(fable, 'limit-wake');
      return true;
    });
    try {
      expect(preflight(handler, fable)).toBe('parked');
      recordSonnetLimit(ledger);
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(resumeLoop).toHaveBeenCalledWith(fable.id);
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-sonnet-5-5' })]);
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
      vi.useRealTimers();
    }
  });

  it('a manual resume of the Fable loop keeps the Sonnet limit on the account', () => {
    const { db, ledger, handler } = harness(snapshotWith(100));
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    try {
      expect(preflight(handler, fable)).toBe('parked');
      recordSonnetLimit(ledger);
      handler.applyResumeOverride(fable, 'user');
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-sonnet-5-5' })]);
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
    }
  });

  it('a Resume after a restart (no park in memory) keeps the Sonnet limit on the account', () => {
    const { db, ledger, handler } = harness(snapshotWith(100));
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    try {
      expect(preflight(handler, fable)).toBe('parked');
      recordSonnetLimit(ledger);
      const { handler: restarted } = harness(snapshotWith(100));
      restarted.setProviderLimitLedger(ledger);
      restarted.applyResumeOverride(fable, 'user');
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-sonnet-5-5' })]);
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
    }
  });

  it('holds an early resume when the chat moved to a model whose own week is spent during the pause', async () => {
    vi.useFakeTimers();
    const { db, ledger, handler, resumeLoop } = harness(snapshotWith(10));
    const win = (id: string, used: number) =>
      ({ kind: 'rolling-window' as const, id, label: id, unit: 'messages' as const, used, limit: 100, remaining: 100 - used, resetsAt });
    // Fable 10%, Sonnet 100%, all models 20%: Fable's week is back, Sonnet's is not.
    const reply: ProviderQuotaSnapshot = {
      provider: 'claude', takenAt: Date.now(), source: 'admin-api', ok: true,
      windows: [win('claude.weekly', 20), win('claude.weekly-fable-5-2', 10), win('claude.weekly-sonnet', 100)],
    };
    handler.setQuotaSnapshotRefresher(async () => reply);
    ledger.record({
      provider: 'claude', model: 'claude-fable-5-2', accountProfileId: null,
      detectedAt: Date.now(), resumeAt: resetsAt, source: 'provider-limit-signal', instanceId: 'other-session',
    });
    // An unpinned same-session loop follows its chat's live model.
    let chatModel = 'claude-fable-5-2';
    setLoopLiveChatModelReader(() => chatModel);
    const loop = { ...makeLoopState(), id: 'loop-chat', config: { ...makeLoopState().config, model: undefined, contextStrategy: 'same-session' } } as LoopState;
    try {
      expect(handler.maybeParkKnownProviderLimit(loop)).toBe('parked');
      chatModel = 'claude-sonnet-5-5';
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
      expect(resumeLoop).not.toHaveBeenCalled();
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-fable-5-2' })]);

      // Sonnet's week is back too: now the round may run.
      reply.windows[2] = win('claude.weekly-sonnet', 10);
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(resumeLoop).toHaveBeenCalledWith(loop.id);
    } finally {
      _resetLoopQuotaModelForTesting();
      handler.clearResumeTimer(loop.id);
      db.close();
      vi.useRealTimers();
    }
  });

  it('holds a park on a saved Fable limit until a reply shows the Fable week itself', async () => {
    vi.useFakeTimers();
    const { db, ledger, handler, resumeLoop } = harness(snapshotWith(10));
    let reply = onlyWindow('claude.weekly', 10);
    handler.setQuotaSnapshotRefresher(async () => reply);
    ledger.record({
      provider: 'claude', model: 'claude-fable-5-2', accountProfileId: null,
      detectedAt: Date.now(), resumeAt: resetsAt, source: 'provider-limit-signal', instanceId: 'other-session',
    });
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    try {
      expect(handler.maybeParkKnownProviderLimit(fable)).toBe('parked');
      // The all-models week at 10% says nothing about Fable's own week.
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
      expect(resumeLoop).not.toHaveBeenCalled();
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-fable-5-2' })]);

      reply = onlyWindow('claude.weekly-fable-5-2', 10);
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(resumeLoop).toHaveBeenCalledWith(fable.id);
      expect(ledger.list()).toEqual([]);
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
      vi.useRealTimers();
    }
  });

  it('LT-1361: an early resume keeps a Fable limit saved after the usage reading it acted on', async () => {
    vi.useFakeTimers();
    const { db, ledger, handler } = harness(snapshotWith(10));
    ledger.record({
      provider: 'claude', model: 'claude-fable-5-2', accountProfileId: null,
      detectedAt: Date.now(), resumeAt: resetsAt, source: 'provider-limit-signal', instanceId: 'earlier-session',
    });
    const newerResetsAt = resetsAt + 600_000;
    // The reading is taken; while it is on its way another session saves a newer Fable limit.
    handler.setQuotaSnapshotRefresher(async () => {
      const reading = onlyWindow('claude.weekly-fable-5-2', 10);
      vi.setSystemTime(Date.now() + 1_000);
      ledger.record({
        provider: 'claude', model: 'claude-fable-5-2', accountProfileId: null,
        detectedAt: Date.now(), resumeAt: newerResetsAt, source: 'provider-limit-signal', instanceId: 'other-session',
      });
      return reading;
    });
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    try {
      expect(handler.maybeParkKnownProviderLimit(fable)).toBe('parked');
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      // The reading lifts the limit it saw, never the one saved after it.
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-fable-5-2', resumeAt: newerResetsAt })]);
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
      vi.useRealTimers();
    }
  });

  it('LT-1361: a reply taken before the park began (a failed refresh hands back the last one) holds the park', async () => {
    vi.useFakeTimers();
    const { db, ledger, handler, resumeLoop } = harness(snapshotWith(10));
    // The last good reading showed room; another session then saved a Fable limit.
    const lastGood = { ...onlyWindow('claude.weekly-fable-5-2', 10), takenAt: Date.now() - 60_000 };
    handler.setQuotaSnapshotRefresher(async () => lastGood);
    ledger.record({
      provider: 'claude', model: 'claude-fable-5-2', accountProfileId: null,
      detectedAt: Date.now(), resumeAt: resetsAt, source: 'provider-limit-signal', instanceId: 'other-session',
    });
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    try {
      expect(handler.maybeParkKnownProviderLimit(fable)).toBe('parked');
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
      expect(resumeLoop).not.toHaveBeenCalled();
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-fable-5-2', resumeAt: resetsAt })]);
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
      vi.useRealTimers();
    }
  });

  it('LT-1361: a reply that shows only the Fable week keeps an account-wide limit and holds the park', async () => {
    vi.useFakeTimers();
    const { db, ledger, handler, resumeLoop } = harness(snapshotWith(10));
    let reply = onlyWindow('claude.weekly-fable-5-2', 10);
    handler.setQuotaSnapshotRefresher(async () => ({ ...reply, takenAt: Date.now() }));
    const accountResets = resetsAt - 600_000;
    ledger.record({ provider: 'claude', model: null, accountProfileId: null,
      detectedAt: Date.now(), resumeAt: accountResets, source: 'provider-limit-signal', instanceId: 'other-session' });
    ledger.record({ provider: 'claude', model: 'claude-fable-5-2', accountProfileId: null,
      detectedAt: Date.now(), resumeAt: resetsAt, source: 'provider-limit-signal', instanceId: 'other-session' });
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    try {
      expect(handler.maybeParkKnownProviderLimit(fable)).toBe('parked');
      // Fable's week is back, but the reply says nothing about the account's own limit.
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
      expect(resumeLoop).not.toHaveBeenCalled();
      expect(ledger.getActive({ provider: 'claude', model: null, accountProfileId: null })).toEqual(expect.objectContaining({ resumeAt: accountResets }));

      // A reply that also shows the all-models week with room ends the park and both limits.
      reply = snapshotWith(10, 20);
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(resumeLoop).toHaveBeenCalledWith(fable.id);
      expect(ledger.list()).toEqual([]);
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
      vi.useRealTimers();
    }
  });

  it('LT-1361: a reply that shows only the all-models week keeps a saved Fable limit and holds the park', async () => {
    vi.useFakeTimers();
    const { db, ledger, handler, resumeLoop } = harness(snapshotWith(10));
    let reply = onlyWindow('claude.weekly', 10);
    handler.setQuotaSnapshotRefresher(async () => ({ ...reply, takenAt: Date.now() }));
    // The account's own limit resets last, so the loop parks on it; the Fable limit resets sooner.
    const fableResets = resetsAt - 600_000;
    ledger.record({ provider: 'claude', model: null, accountProfileId: null,
      detectedAt: Date.now(), resumeAt: resetsAt, source: 'provider-limit-signal', instanceId: 'other-session' });
    ledger.record({ provider: 'claude', model: 'claude-fable-5-2', accountProfileId: null,
      detectedAt: Date.now(), resumeAt: fableResets, source: 'provider-limit-signal', instanceId: 'other-session' });
    const fable = loopOn('loop-fable', 'claude-fable-5-2');
    try {
      expect(handler.maybeParkKnownProviderLimit(fable)).toBe('parked');
      // The account's week is back, but the reply says nothing about Fable's own limit.
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
      expect(resumeLoop).not.toHaveBeenCalled();
      expect(ledger.getActive({ provider: 'claude', model: 'claude-fable-5-2', accountProfileId: null, includeAccountWideFallback: false }))
        .toEqual(expect.objectContaining({ resumeAt: fableResets }));
      expect(ledger.list()).toHaveLength(2);

      // A reply that also shows Fable's own week with room ends the park and both limits.
      reply = snapshotWith(10, 20);
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(resumeLoop).toHaveBeenCalledWith(fable.id);
      expect(ledger.list()).toEqual([]);
    } finally {
      handler.clearResumeTimer(fable.id);
      db.close();
      vi.useRealTimers();
    }
  });

  it('LT-1361: an early resume keeps a saved Fable limit the reply shows spent after the chat moved to Sonnet', async () => {
    vi.useFakeTimers();
    const { db, ledger, handler, resumeLoop } = harness(snapshotWith(10));
    const win = (id: string, used: number) =>
      ({ kind: 'rolling-window' as const, id, label: id, unit: 'messages' as const, used, limit: 100, remaining: 100 - used, resetsAt });
    // All models 10%, Sonnet 10%, Fable 100%: the account and Sonnet have room, Fable's week is still spent.
    const reply: ProviderQuotaSnapshot = {
      provider: 'claude', takenAt: Date.now(), source: 'admin-api', ok: true,
      windows: [win('claude.weekly', 10), win('claude.weekly-sonnet', 10), win('claude.weekly-fable-5-2', 100), win('claude.5h', 10)],
    };
    handler.setQuotaSnapshotRefresher(async () => ({ ...reply, takenAt: Date.now() }));
    const fableResets = resetsAt - 600_000;
    ledger.record({ provider: 'claude', model: null, accountProfileId: null,
      detectedAt: Date.now(), resumeAt: resetsAt, source: 'provider-limit-signal', instanceId: 'other-session' });
    ledger.record({ provider: 'claude', model: 'claude-fable-5-2', accountProfileId: null,
      detectedAt: Date.now(), resumeAt: fableResets, source: 'provider-limit-signal', instanceId: 'other-session' });
    // An unpinned same-session loop on Fable parks on the account's limit, which resets last.
    let chatModel = 'claude-fable-5-2';
    setLoopLiveChatModelReader(() => chatModel);
    const loop = { ...makeLoopState(), id: 'loop-chat', config: { ...makeLoopState().config, model: undefined, contextStrategy: 'same-session' } } as LoopState;
    try {
      expect(handler.maybeParkKnownProviderLimit(loop)).toBe('parked');
      chatModel = 'claude-sonnet-5-5';
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
      expect(resumeLoop).not.toHaveBeenCalled();
      expect(ledger.list()).toHaveLength(2);

      // Fable's week is back too: the park ends and both limits go.
      reply.windows[2] = win('claude.weekly-fable-5-2', 10);
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(resumeLoop).toHaveBeenCalledWith(loop.id);
      expect(ledger.list()).toEqual([]);
    } finally {
      _resetLoopQuotaModelForTesting();
      handler.clearResumeTimer(loop.id);
      db.close();
      vi.useRealTimers();
    }
  });

  it('LT-1361: a reply that shows only the five-hour window keeps a spent all-models week and holds both parks', async () => {
    vi.useFakeTimers();
    const { db, ledger, handler, resumeLoop } = harness(snapshotWith(10, 100));
    let reply = onlyWindow('claude.5h', 5);
    handler.setQuotaSnapshotRefresher(async () => ({ ...reply, takenAt: Date.now() }));
    const first = loopOn('loop-first', 'claude-fable-5-2');
    const second = loopOn('loop-second', 'claude-sonnet-5-5');
    try {
      // The all-models week is spent: the first loop parks on the reading and saves an account-wide limit; the second
      // parks on that saved limit.
      expect(preflight(handler, first)).toBe('parked');
      expect(ledger.list()).toEqual([expect.objectContaining({ model: null, resumeAt: resetsAt })]);
      expect(handler.maybeParkKnownProviderLimit(second)).toBe('parked');

      // A reply with only the five-hour window says nothing about the week.
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
      expect(resumeLoop).not.toHaveBeenCalled();
      expect(ledger.list()).toHaveLength(1);

      // A reply that shows both all-models windows with room ends both parks and the limit.
      reply = snapshotWith(10, 20);
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      expect(resumeLoop).toHaveBeenCalledWith(first.id);
      expect(resumeLoop).toHaveBeenCalledWith(second.id);
      expect(ledger.list()).toEqual([]);
    } finally {
      handler.clearResumeTimer(first.id);
      handler.clearResumeTimer(second.id);
      db.close();
      vi.useRealTimers();
    }
  });
});
