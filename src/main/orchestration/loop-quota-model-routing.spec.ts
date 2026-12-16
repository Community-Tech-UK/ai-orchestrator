/**
 * The quota throttle must judge a loop round on the model that round runs
 * (LT-1361). Under the `auto` loop routing policy that model is picked from the
 * round's assembled prompt, which does not exist when the throttle runs; the
 * loop's first prompt is no guide (a short goal routed to Haiku while the round's
 * prompt routed to Opus and started on a spent Opus week). The answer is the set
 * of models the router may pick: a spent window for any of them parks, and a
 * window for a model the router never picks does not (LT-1244).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LoopState } from '../../shared/types/loop.types';
import type { ProviderQuotaSnapshot, ProviderQuotaWindow } from '../../shared/types/provider-quota.types';

const settings = vi.hoisted(() => ({ policy: '{"loop":"auto"}' }));
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    getAll: () => ({ orchestrationRoutingPolicyJson: settings.policy, loopModelByProvider: {} }),
  }),
}));

import { resolveModelForInvocation } from './invocation-model-resolver';
import { deriveLoopLimitSnapshotResume } from './loop-copilot-limit';
import { evaluateQuotaThrottle, isParkingDecision, modelLimitedByWindow, quotaSnapshotEndsPark } from './loop-quota-throttle';
import { resolveLoopQuotaModel } from './loop-quota-model';
import { LoopProviderLimitHandler } from './loop-provider-limit-handler';
import { ProviderLimitLedger, createProviderLimitLedgerSchema } from '../core/system/provider-limit-ledger';
import Database from 'better-sqlite3';
import type { SqliteDriver } from '../db/sqlite-driver';
import { EARLY_RESUME_PROBE_MS } from '../instance/instance-provider-limit-handler';
import { sameClaudeModelAllowance } from '../providers/account-pool/weekly-window-model';

function loop(config: Partial<LoopState['config']>): LoopState {
  return {
    id: 'loop-1',
    chatId: 'chat-1',
    config: { provider: 'claude', workspaceCwd: '/w', contextStrategy: 'fresh-child', initialPrompt: 'fix typo', ...config },
  } as unknown as LoopState;
}

function window(overrides: Partial<ProviderQuotaWindow>): ProviderQuotaWindow {
  return { kind: 'rolling-window', id: 'claude.weekly', label: 'Weekly', unit: 'messages', used: 20, limit: 100, remaining: 80, resetsAt: null, ...overrides };
}

function snapshot(windows: ProviderQuotaWindow[]): ProviderQuotaSnapshot {
  return { provider: 'claude', takenAt: Date.now(), source: 'admin-api', ok: true, windows };
}

const opusResets = Date.now() + 3_600_000;
const opusSpent = snapshot([window({}), window({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 100, remaining: 0, resetsAt: opusResets })]);
// The account LT-1244 recorded: Fable's week spent, this month's extra-usage credits in use.
const fableSpent = snapshot([
  window({ used: 66 }),
  window({ id: 'claude.weekly-fable-5-2', label: 'Weekly (Fable 5.2)', used: 100, remaining: 0, resetsAt: opusResets }),
  window({ id: 'claude.credits', label: 'Extra usage credits', unit: 'usd', used: 475, limit: 5854, remaining: 5379, overage: true }),
]);

const complexRoundPrompt = 'Refactor the architecture and redesign the distributed concurrency model, '
  + 'then audit security across the whole codebase and analyze the performance trade-offs in depth.';

describe('resolveLoopQuotaModel under the auto loop routing policy', () => {
  afterEach(() => { settings.policy = '{"loop":"auto"}'; });

  it('answers with every model the router may pick, so a spent Opus week parks a round the router may send to Opus', () => {
    const state = loop({});
    const roundModel = resolveModelForInvocation({
      cliType: 'claude', requestedProvider: 'claude', prompt: complexRoundPrompt, routingIntent: 'loop', routingPolicyKey: 'loop',
    });
    expect(roundModel).toMatch(/opus/);

    const models = resolveLoopQuotaModel(state);
    expect(models).toEqual(expect.arrayContaining([expect.stringMatching(/haiku/), expect.stringMatching(/sonnet/), expect.stringMatching(/opus/)]));
    const decision = evaluateQuotaThrottle(opusSpent, { model: models });
    expect(isParkingDecision(decision)).toBe(true);
    expect(decision.window?.id).toBe('claude.weekly-opus');
    expect(deriveLoopLimitSnapshotResume(opusSpent, models)).toEqual({ resumeAt: opusResets, windowId: 'claude.weekly-opus' });
    // The Opus week limits one model of the set, so the park is Opus's alone, not the account's.
    expect(modelLimitedByWindow('claude.weekly-opus', models)).toMatch(/opus/);
    expect(modelLimitedByWindow('claude.weekly', models)).toBeNull();
    expect(modelLimitedByWindow('claude.weekly-opus', 'claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(modelLimitedByWindow('claude.weekly-opus', 'claude-sonnet-5-5')).toBeNull();
    expect(modelLimitedByWindow('claude.weekly', 'claude-opus-5-5')).toBeNull();
    expect(modelLimitedByWindow('claude.weekly-opus', null)).toBeNull();
  });

  it('does not park on a spent week of a model the router never picks (LT-1244)', () => {
    const models = resolveLoopQuotaModel(loop({}));
    expect(evaluateQuotaThrottle(fableSpent, { model: models }).action).toBe('continue');
    // Counting every window, as an unknown model does, would park here.
    expect(isParkingDecision(evaluateQuotaThrottle(fableSpent, { model: null }))).toBe(true);
  });

  it('keeps the fixed-tier model when the policy names a tier', () => {
    settings.policy = '{"loop":"balanced"}';
    expect(resolveLoopQuotaModel(loop({}))).toMatch(/sonnet/);
  });

  it('keeps a model the loop asked for', () => {
    expect(resolveLoopQuotaModel(loop({ model: 'claude-sonnet-5-5' }))).toBe('claude-sonnet-5-5');
  });
});

describe('early resume of a loop parked on a spent Opus week under the auto policy', () => {
  const sonnetOnly = snapshot([window({ id: 'claude.weekly-sonnet', label: 'Weekly (Sonnet)', used: 10, remaining: 90 })]);
  const opusBack = snapshot([window({}), window({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 10, remaining: 90, resetsAt: opusResets })]);

  it('holds on a reply that shows only Sonnet, and on one without the Opus window that parked it', () => {
    const models = resolveLoopQuotaModel(loop({}));
    expect(isParkingDecision(evaluateQuotaThrottle(opusSpent, { model: models }))).toBe(true);
    // The ladder alone reads Sonnet's 10% as headroom for the whole set.
    expect(evaluateQuotaThrottle(sonnetOnly, { model: models }).action).toBe('continue');
    expect(quotaSnapshotEndsPark(sonnetOnly, { model: models, allowOverage: false, parkWindowId: 'claude.weekly-opus' })).toBe(false);
    expect(quotaSnapshotEndsPark(sonnetOnly, { model: models, allowOverage: false })).toBe(false);
    // The all-models window speaks for every model, but not for the Opus week that parked the loop.
    const allModelsOnly = snapshot([window({ used: 10, remaining: 90 })]);
    expect(quotaSnapshotEndsPark(allModelsOnly, { model: models, allowOverage: false, parkWindowId: 'claude.weekly-opus' })).toBe(false);
    expect(quotaSnapshotEndsPark(opusSpent, { model: models, allowOverage: false, parkWindowId: 'claude.weekly-opus' })).toBe(false);
    expect(quotaSnapshotEndsPark(opusBack, { model: models, allowOverage: false, parkWindowId: 'claude.weekly-opus' })).toBe(true);
  });

  it('benches the whole pooled account it moves the loop off, since the next round may spawn on any routed model', () => {
    const handler = new LoopProviderLimitHandler({
      emit: vi.fn(), cloneStateForBroadcast: vi.fn((s: LoopState) => s), setConvergenceNote: vi.fn(),
      terminate: vi.fn(), resumeLoop: vi.fn(() => true),
    });
    const ledger = { record: vi.fn(), getActive: vi.fn(() => null), listActive: vi.fn(() => []), clearActive: vi.fn(() => 1) };
    handler.setProviderLimitLedger(ledger);
    handler.setLoopAccountFailover({ currentProfileId: () => 'account-x', trySwitch: () => true });
    expect(handler.handleProviderLimit(loop({}), {
      reason: 'Weekly (Opus) exhausted', resumeAt: opusResets, source: 'quota',
      action: 'park-exhausted', windowId: 'claude.weekly-opus',
    })).toBe('switched-account');
    expect(ledger.record).toHaveBeenCalledTimes(1);
    expect(ledger.record).toHaveBeenCalledWith(expect.objectContaining({ model: null, accountProfileId: 'account-x' }));
  });

  it('keeps the park and its recorded limit until a probe shows the Opus week lifted', async () => {
    vi.useFakeTimers();
    const resumeLoop = vi.fn(() => true);
    const handler = new LoopProviderLimitHandler({
      emit: vi.fn(), cloneStateForBroadcast: vi.fn((s: LoopState) => s), setConvergenceNote: vi.fn(),
      terminate: vi.fn(), resumeLoop,
    });
    const ledger = { record: vi.fn(), getActive: vi.fn(() => null), listActive: vi.fn(() => []), clearActive: vi.fn((_params: { model: string | null }) => 1) };
    handler.setProviderLimitLedger(ledger);
    handler.setLoopAccountFailover({ currentProfileId: () => null, trySwitch: () => false });
    handler.setProviderLimitResumeScheduler(() => () => { /* durable schedule noop */ });
    let reply = sonnetOnly;
    // A refresh is stamped when it is fetched; a reply from before the park would show nothing new.
    handler.setQuotaSnapshotRefresher(async () => ({ ...reply, takenAt: Date.now() }));
    const state = loop({});
    try {
      expect(handler.handleProviderLimit(state, {
        reason: 'Weekly (Opus) exhausted', resumeAt: Date.now() + 24 * 3_600_000, source: 'quota',
        action: 'park-exhausted', windowId: 'claude.weekly-opus',
      })).toBe('parked');

      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS * 2 + 5);
      expect(resumeLoop).not.toHaveBeenCalled();
      expect(ledger.clearActive).not.toHaveBeenCalled();

      reply = opusBack;
      await vi.advanceTimersByTimeAsync(EARLY_RESUME_PROBE_MS + 5);
      // The Opus model that was parked, with the account-wide gate; no other model's own limit.
      expect(ledger.clearActive.mock.calls.map(([params]) => params.model)).toEqual([expect.stringMatching(/opus/)]);
      expect(resumeLoop).toHaveBeenCalledWith('loop-1');
    } finally {
      handler.clearResumeTimer(state.id);
      vi.useRealTimers();
    }
  });
});

describe('a park of an automatically routed loop on its spent Opus week (LT-1244, LT-1361)', () => {
  // The 15 December verifier's account: all models 20%, Sonnet 10%, Opus spent.
  const sonnetOk = window({ id: 'claude.weekly-sonnet', label: 'Weekly (Sonnet)', used: 10, remaining: 90 });
  const quota = snapshot([window({}), sonnetOk, window({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 100, remaining: 0, resetsAt: opusResets })]);

  function harness() {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const ledger = new ProviderLimitLedger(db);
    const handler = new LoopProviderLimitHandler({
      emit: vi.fn(), cloneStateForBroadcast: vi.fn((s: LoopState) => s), setConvergenceNote: vi.fn(),
      terminate: vi.fn(), resumeLoop: vi.fn(() => true),
    });
    handler.setProviderLimitLedger(ledger);
    handler.setLoopAccountFailover({ currentProfileId: () => null, trySwitch: () => false });
    handler.setProviderLimitResumeScheduler(() => () => { /* durable schedule noop */ });
    handler.setQuotaSnapshotProvider(() => quota);
    return { db, ledger, handler };
  }
  /** The coordinator's pre-flight: the ledger gate, then the throttle, parking on its decision. */
  function preflight(handler: LoopProviderLimitHandler, state: LoopState): string {
    const known = handler.maybeParkKnownProviderLimit(state);
    if (known !== 'skipped') return known;
    const throttle = handler.evaluateLoopQuotaThrottle(state);
    if (!isParkingDecision(throttle)) return 'continue';
    return handler.handleProviderLimit(state, {
      reason: throttle.reason ?? 'limit', resumeAt: throttle.resumeAt ?? null, source: 'quota',
      action: throttle.action, windowId: throttle.window?.id, limitScope: throttle.limitScope,
    });
  }

  it('records the park for Opus only, so a fixed Sonnet loop on the account still starts', () => {
    const { db, ledger, handler } = harness();
    const auto = loop({});
    const sonnet = { ...loop({ model: 'claude-sonnet-5-5' }), id: 'loop-sonnet' } as LoopState;
    try {
      expect(preflight(handler, auto)).toBe('parked');
      expect(ledger.list()).toEqual([expect.objectContaining({ model: expect.stringMatching(/opus/), resumeAt: opusResets })]);
      expect(preflight(handler, sonnet)).toBe('continue');
    } finally {
      handler.clearResumeTimer(auto.id);
      handler.clearResumeTimer(sonnet.id);
      db.close();
    }
  });

  it('holds the auto loop on the saved Opus limit when its usage reading is missing', () => {
    const { db, ledger, handler } = harness();
    const auto = loop({});
    try {
      expect(preflight(handler, auto)).toBe('parked');
      handler.clearResumeTimer(auto.id);
      handler.setQuotaSnapshotProvider(() => null);
      expect(handler.maybeParkKnownProviderLimit(auto)).toBe('parked');
      expect(ledger.list()).toHaveLength(1);
    } finally {
      handler.clearResumeTimer(auto.id);
      db.close();
    }
  });
  it('holds a loop pinned to a versioned Opus name on the auto loop\'s saved Opus limit when the usage reading is missing', () => {
    const { db, ledger, handler } = harness();
    const auto = loop({});
    const opus = { ...loop({ model: 'claude-opus-5-5' }), id: 'loop-opus' } as LoopState;
    const sonnet = { ...loop({ model: 'claude-sonnet-5-5' }), id: 'loop-sonnet' } as LoopState;
    try {
      expect(preflight(handler, auto)).toBe('parked');
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'opus' })]);
      handler.setQuotaSnapshotProvider(() => null);
      expect(preflight(handler, opus)).toBe('parked');
      expect(preflight(handler, sonnet)).toBe('continue');
    } finally {
      for (const state of [auto, opus, sonnet]) handler.clearResumeTimer(state.id);
      db.close();
    }
  });

  it('holds the auto loop on a pinned loop\'s saved versioned Opus limit, and a resume clears the limit under every Opus name', () => {
    const { db, ledger, handler } = harness();
    const auto = loop({});
    const opus = { ...loop({ model: 'claude-opus-5-5' }), id: 'loop-opus' } as LoopState;
    try {
      expect(preflight(handler, opus)).toBe('parked');
      expect(ledger.list()).toEqual([expect.objectContaining({ model: 'claude-opus-5-5' })]);
      handler.setQuotaSnapshotProvider(() => null);
      expect(preflight(handler, auto)).toBe('parked');
      ledger.record({ provider: 'claude', model: 'opus', detectedAt: Date.now(), resumeAt: opusResets, source: 'loop-quota', instanceId: auto.id });

      handler.applyResumeOverride(opus, 'user');
      expect(ledger.listActive({ provider: 'claude' })).toEqual([]);
      expect(handler.maybeParkKnownProviderLimit(auto)).toBe('skipped');
    } finally {
      for (const state of [auto, opus]) handler.clearResumeTimer(state.id);
      db.close();
    }
  });
});

describe('saved limits under several names of one Claude model (LT-1361)', () => {
  function harness(profile: string | null = null) {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const ledger = new ProviderLimitLedger(db);
    const scheduled: number[] = [];
    const handler = new LoopProviderLimitHandler({
      emit: vi.fn(), cloneStateForBroadcast: vi.fn((s: LoopState) => s), setConvergenceNote: vi.fn(),
      terminate: vi.fn(), resumeLoop: vi.fn(() => true),
    });
    handler.setProviderLimitLedger(ledger);
    handler.setLoopAccountFailover({ currentProfileId: () => profile, trySwitch: () => false });
    handler.setProviderLimitResumeScheduler((request) => { scheduled.push(request.resumeAt); return () => { /* noop */ }; });
    handler.setQuotaSnapshotProvider(() => null);
    return { db, ledger, handler, scheduled };
  }
  const save = (ledger: ProviderLimitLedger, model: string | null, resumeAt: number, accountProfileId: string | null = null) =>
    ledger.record({ provider: 'claude', model, accountProfileId, detectedAt: Date.now(), resumeAt, source: 'loop-quota', instanceId: 'other' });

  it('parks until the latest of them resets, so its resume cannot clear a week that is still spent', () => {
    const { db, ledger, handler, scheduled } = harness();
    const opus = { ...loop({ model: 'claude-opus-5-5' }), id: 'loop-opus' } as LoopState;
    const weekLater = Date.now() + 6 * 24 * 3_600_000;
    try {
      save(ledger, 'opus', weekLater);
      save(ledger, 'claude-opus-5-5', Date.now() + 3_600_000);
      save(ledger, null, Date.now() + 2 * 3_600_000);
      expect(handler.maybeParkKnownProviderLimit(opus)).toBe('parked');
      expect(scheduled).toEqual([weekLater]);
    } finally {
      handler.clearResumeTimer(opus.id);
      db.close();
    }
  });

  it('is not held by the same model\'s limit on another account', () => {
    const { db, ledger, handler } = harness('account-a');
    const opus = { ...loop({ model: 'claude-opus-5-5' }), id: 'loop-opus' } as LoopState;
    try {
      save(ledger, 'opus', opusResets, 'account-b');
      expect(handler.maybeParkKnownProviderLimit(opus)).toBe('skipped');
      save(ledger, 'opus', opusResets, 'account-a');
      expect(handler.maybeParkKnownProviderLimit(opus)).toBe('parked');
    } finally {
      handler.clearResumeTimer(opus.id);
      db.close();
    }
  });
});

describe('sameClaudeModelAllowance', () => {
  it('matches every name of one Claude model and no other model', () => {
    expect(sameClaudeModelAllowance('opus', 'claude-opus-5-5')).toBe(true);
    expect(sameClaudeModelAllowance('claude-opus-5-5', 'opus[1m]')).toBe(true);
    expect(sameClaudeModelAllowance('claude-fable-5-2', 'fable')).toBe(true);
    expect(sameClaudeModelAllowance('claude-3-5-sonnet-20241022', 'sonnet')).toBe(true);
    expect(sameClaudeModelAllowance('opus', 'claude-sonnet-5-5')).toBe(false);
    expect(sameClaudeModelAllowance('claude-opus-latest', 'claude-sonnet-latest')).toBe(false);
    expect(sameClaudeModelAllowance('us.anthropic.claude-opus-4-1-v1:0', 'opus')).toBe(true);
    expect(sameClaudeModelAllowance('us.anthropic.claude-opus-4-1-v1:0', 'us.anthropic.claude-sonnet-4-5-v1:0')).toBe(false);
    expect(sameClaudeModelAllowance('some-new-model', 'some-new-model')).toBe(true);
    expect(sameClaudeModelAllowance('some-new-model', 'some-new-model-2')).toBe(false);
  });
});
