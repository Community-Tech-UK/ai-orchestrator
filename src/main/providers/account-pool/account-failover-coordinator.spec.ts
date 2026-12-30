import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountBindingStatus, ProviderAccountPoolPolicy, ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import { BINDING_CHECK_TIMEOUT, defaultProviderAccountPools } from '../../../shared/types/provider-account.types';
import type { DesiredRuntime, Instance } from '../../../shared/types/instance.types';

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
const events = vi.hoisted(() => [] as Array<{ event: string }>);
vi.mock('./provider-account-events', () => ({ emitProviderAccountEvent: (event: { event: string }) => events.push(event) }));

import { AccountFailoverCoordinator, currentAccountProfileId, FRESH_QUOTA_TIMEOUT_MS, SETTLE_WAIT_MS, type AccountFailoverParams } from './account-failover-coordinator';
import type { AccountQuotaEvidence } from './provider-account-selector';
import { quotaEvidenceFromSnapshot } from './account-quota-evidence';
import type { ProviderQuotaSnapshot } from '../../../shared/types/provider-quota.types';
import { ProviderAccountStore } from './provider-account-store';
import type { ProviderAccountBindingService } from './provider-account-binding-service';

function profile(id: string, priority: number): ProviderAccountProfile {
  return {
    id, provider: 'claude', label: `Label ${id}`, expectedIdentity: null, expectedAccountKey: null, planLabel: null,
    priority, enabled: true, automationPolicy: 'allow-routed', isLegacy: id === 'legacy', createdAt: 1, updatedAt: 1,
  };
}

interface Harness {
  coordinator: AccountFailoverCoordinator;
  instances: Map<string, Instance>;
  applied: Array<{ id: string; desired: DesiredRuntime }>;
  resent: Array<{ id: string; prompt: string }>;
  notified: Array<{ kind: string }>;
  parked: string[];
  policy: ProviderAccountPoolPolicy;
  bindingStates: Record<string, AccountBindingStatus['state']>;
  clock: { now: number };
  quota: Record<string, AccountQuotaEvidence>;
  /** When set for a profile, its evidence is read from this snapshot for the session's model, as in production. */
  snapshots: Record<string, ProviderQuotaSnapshot>;
  parkedSince: Map<string, number>;
  refreshed: string[];
  /** Runs when the coordinator asks for fresh usage; may update `quota`. */
  onRefresh: (id: string) => Promise<void>;
  /** When set, every sign-in answer (cached or checked); `forced` is a check that skips the cache. */
  bindingAnswer?: (id: string, forced: boolean) => Partial<AccountBindingStatus>;
  forcedChecks: string[];
}

function harness(overrides: Partial<ProviderAccountPoolPolicy> = {}, profiles = [profile('legacy', 0), profile('max-b', 1), profile('max-c', 2)]): Harness {
  const pools = defaultProviderAccountPools();
  const provider = profiles[0]?.provider ?? 'claude';
  pools[provider] = { ...pools[provider], failoverMode: 'automatic', acknowledgedOwnershipAt: 1, switchCooldownMs: 0, ...overrides };
  const state: Harness = {
    coordinator: undefined as unknown as AccountFailoverCoordinator,
    instances: new Map(),
    applied: [],
    resent: [],
    notified: [],
    parked: [],
    policy: pools[provider],
    bindingStates: {},
    clock: { now: 10_000 },
    quota: {},
    snapshots: {},
    parkedSince: new Map<string, number>(),
    refreshed: [],
    onRefresh: async () => undefined,
    forcedChecks: [],
  };
  const answer = (id: string, forced: boolean) => ({ state: 'authenticated', ...state.bindingAnswer!(id, forced) });
  const store = new ProviderAccountStore({ read: () => ({ profiles, pools }) });
  const bindings = {
    getCached: (_provider: string, id: string) => (state.bindingAnswer
      ? answer(id, false)
      : state.bindingStates[id] ? { state: state.bindingStates[id] } : null),
    checkBinding: async (entry: ProviderAccountProfile, _nodeId?: string, options: { force?: boolean; retryTimeout?: boolean } = {}) => {
      if (!state.bindingAnswer) return { state: state.bindingStates[entry.id] ?? 'authenticated' };
      const forced = options.force === true || options.retryTimeout === true;
      if (forced) state.forcedChecks.push(entry.id);
      return answer(entry.id, forced);
    },
  } as unknown as ProviderAccountBindingService;
  state.coordinator = new AccountFailoverCoordinator({
    store: () => store,
    bindings: () => bindings,
    getParkedProfileIds: () => state.parked,
    getParkedSince: () => state.parkedSince,
    getQuotaEvidence: (_provider, id, model) => (state.snapshots[id]
      ? quotaEvidenceFromSnapshot(state.snapshots[id], model)
      : state.quota[id] ?? null),
    refreshQuotaEvidence: async (_provider, id) => {
      state.refreshed.push(id);
      await state.onRefresh(id);
    },
    getInstance: (id) => state.instances.get(id),
    applyRuntimeChange: async (id, desired) => {
      await Promise.resolve();
      state.applied.push({ id, desired });
      const instance = state.instances.get(id)!;
      instance.accountProfileId = desired.accountProfileId;
      return instance;
    },
    resendInput: (id, prompt) => { state.resent.push({ id, prompt }); },
    notify: (input) => state.notified.push(input),
    now: () => state.clock.now,
    sleep: async () => undefined,
  });
  return state;
}

function addInstance(h: Harness, id: string, accountProfileId?: string): void {
  h.instances.set(id, { id, provider: 'claude', status: 'idle', accountProfileId } as unknown as Instance);
}

function params(id: string, overrides: Partial<AccountFailoverParams> = {}): AccountFailoverParams {
  return {
    instanceId: id, provider: 'claude', model: null, exhaustedProfileId: 'legacy', resumeAt: 20_000,
    resumePrompt: 'keep going', reason: 'limit', ...overrides,
  };
}

beforeEach(() => {
  events.length = 0;
});

describe('AccountFailoverCoordinator', () => {
  it.each(['opencode/big-pickle', 'openrouter/xiaomi/mimo-v2.6-pro', null, 'auto'])('does not route a non-MiMo %s limit through MiMo accounts', async (model) => {
    const h = harness();
    h.instances.set('i1', { id: 'i1', provider: 'opencode', currentModel: model ?? undefined, accountProfileId: 'stale-mimo', status: 'idle' } as Instance);
    const request = params('i1', { provider: 'opencode', model });
    expect(h.coordinator.plan(request)).toEqual({ kind: 'none', reason: 'no-pool' });
    expect(await h.coordinator.perform(request)).toMatchObject({ outcome: 'not-switched', reason: 'no-pool' });
    expect(currentAccountProfileId(h.instances.get('i1')!)).toBeNull();
    expect(h.applied).toHaveLength(0);
    expect(h.resent).toHaveLength(0);
  });

  it('switches to the next profile by priority, re-sends once and notifies once', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.parked = ['legacy'];
    const outcome = await h.coordinator.perform(params('i1'));
    expect(outcome).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
    expect(h.applied).toEqual([{ id: 'i1', desired: expect.objectContaining({ accountProfileId: 'max-b', accountHandoffKind: 'failover' }) }]);
    expect(h.resent).toEqual([{ id: 'i1', prompt: 'keep going' }]);
    expect(h.notified).toEqual([expect.objectContaining({ kind: 'account-switched' })]);
    expect(events.map((event) => event.event)).toContain('account_failover_performed');
  });

  it('picks an account whose only spent allowance is Fable for an Opus session, never for a Fable one (LT-1327)', async () => {
    const pct = (id: string, used: number) => ({ kind: 'rolling-window' as const, id, label: id, unit: 'percent' as const, used, limit: 100, remaining: 100 - used, resetsAt: null });
    const cases = [['opus', 'max-b'], ['claude-fable-5-2', 'max-c']] as const;
    // Also when the fresh re-check fails and the usage held before it is used instead.
    for (const [[model, target], recheckFails] of cases.flatMap((c) => [[c, false], [c, true]] as const)) {
      const h = harness();
      if (recheckFails) h.onRefresh = async (id) => { delete h.snapshots[id]; };
      addInstance(h, 'i1');
      // max-b holds a stale stop from before its latest usage reply, which shows only Fable spent.
      h.parked = ['legacy', 'max-b'];
      h.parkedSince = new Map([['max-b', 1_000]]);
      h.snapshots['max-b'] = {
        provider: 'claude', takenAt: 5_000, source: 'admin-api', ok: true,
        windows: [pct('claude.5h', 10), pct('claude.weekly', 60), pct('claude.weekly-fable', 100)],
        usageAccess: { ordinaryUsageAllowed: null, creditsAvailable: null },
      };
      expect(await h.coordinator.perform(params('i1', { model }))).toMatchObject({ outcome: 'switched', toProfileId: target });
    }
  });

  it('describes a sign-out as a sign-out, not a usage limit, in the handoff and its notices', async () => {
    const h = harness();
    addInstance(h, 'i1');
    const outcome = await h.coordinator.perform(params('i1', { trigger: 'signed-out', resumeAt: null }));
    expect(outcome).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
    expect(h.applied[0]?.desired).toMatchObject({ accountHandoffKind: 'failover', accountHandoffReason: 'signed out' });
    expect(h.notified).toEqual([expect.objectContaining({ kind: 'account-switched', body: 'Label legacy → Label max-b (signed out).' })]);
    expect(h.resent).toEqual([{ id: 'i1', prompt: 'keep going' }]);

    const ask = harness({ failoverMode: 'ask' });
    addInstance(ask, 'i1');
    await ask.coordinator.perform(params('i1', { trigger: 'signed-out' }));
    expect(ask.notified).toEqual([expect.objectContaining({ kind: 'account-failover-offer', title: 'Label legacy is signed out' })]);
  });

  it('moves a fenced session only to an account inside its fence', async () => {
    const h = harness();
    addInstance(h, 'i1', 'legacy');
    h.instances.get('i1')!.allowedAccountProfileIds = ['legacy', 'max-c'];
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched', toProfileId: 'max-c' });
  });

  it('does not switch a fenced session when every other account in its fence is unavailable', async () => {
    const h = harness();
    addInstance(h, 'i1', 'legacy');
    h.instances.get('i1')!.allowedAccountProfileIds = ['legacy', 'max-c'];
    h.parked = ['max-c'];
    expect(h.coordinator.plan(params('i1'))).toEqual({ kind: 'none', reason: 'no-candidate' });
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'no-candidate' });
    expect(h.applied).toHaveLength(0);
  });

  it('explains a refusal and names the manual-only accounts the user could still pick', () => {
    const manual = { ...profile('mine', 3), automationPolicy: 'manual-only' as const };
    const spentManual = { ...profile('mine-spent', 4), automationPolicy: 'manual-only' as const };
    const h = harness({}, [profile('legacy', 0), profile('max-b', 1), manual, spentManual]);
    addInstance(h, 'i1', 'legacy');
    h.parked = ['legacy', 'max-b', 'mine-spent'];
    h.bindingStates = { mine: 'authenticated', 'mine-spent': 'authenticated' };

    expect(h.coordinator.plan(params('i1'))).toEqual({ kind: 'none', reason: 'no-candidate' });
    const { considered, byHand } = h.coordinator.explainNoCandidate(params('i1'));
    expect(byHand.map((entry) => entry.id)).toEqual(['mine']);
    expect(considered).toEqual(expect.arrayContaining([
      { profileId: 'max-b', vetoReason: 'parked' },
      { profileId: 'mine', vetoReason: 'automation-disallowed' },
    ]));
  });

  it('never offers the exhausted account itself, or a signed-out one, as a manual choice', () => {
    const manual = { ...profile('legacy', 0), automationPolicy: 'manual-only' as const };
    const signedOut = { ...profile('mine', 3), automationPolicy: 'manual-only' as const };
    const h = harness({}, [manual, profile('max-b', 1), signedOut]);
    addInstance(h, 'i1', 'legacy');
    h.parked = ['max-b'];
    h.bindingStates = { mine: 'unauthenticated' };

    expect(h.coordinator.explainNoCandidate(params('i1')).byHand).toEqual([]);
  });

  it('does not name a manual-only account whose sign-in has never been checked', () => {
    const manual = { ...profile('mine', 3), automationPolicy: 'manual-only' as const };
    const h = harness({}, [profile('legacy', 0), profile('max-b', 1), manual]);
    addInstance(h, 'i1', 'legacy');
    h.parked = ['max-b'];
    expect(h.coordinator.explainNoCandidate(params('i1')).byHand).toEqual([]);
    h.bindingStates = { mine: 'authenticated' };
    expect(h.coordinator.explainNoCandidate(params('i1')).byHand.map((entry) => entry.id)).toEqual(['mine']);
  });

  it('does not name a manual-only account whose last sign-in check ran out of time', () => {
    const manual = { ...profile('mine', 3), automationPolicy: 'manual-only' as const };
    const h = harness({}, [profile('legacy', 0), profile('max-b', 1), manual]);
    addInstance(h, 'i1', 'legacy');
    h.parked = ['max-b'];
    h.bindingAnswer = (id) => (id === 'mine' ? { errorCode: BINDING_CHECK_TIMEOUT } : {});
    expect(h.coordinator.explainNoCandidate(params('i1')).byHand).toEqual([]);
  });

  it('names a manual-only account for a session on another computer, whose worker checks the sign-in itself', () => {
    const manual = { ...profile('mine', 3), automationPolicy: 'manual-only' as const };
    const h = harness({}, [profile('legacy', 0), profile('max-b', 1), manual]);
    addInstance(h, 'i1', 'legacy');
    h.instances.get('i1')!.executionLocation = { type: 'remote', nodeId: 'pc' } as Instance['executionLocation'];
    h.parked = ['max-b'];
    expect(h.coordinator.explainNoCandidate(params('i1')).byHand.map((entry) => entry.id)).toEqual(['mine']);
  });

  it('names the manual-only accounts in a refused switch, from the sign-in checks it just ran', async () => {
    const manual = { ...profile('mine', 3), automationPolicy: 'manual-only' as const };
    const h = harness({}, [profile('legacy', 0), profile('max-b', 1), manual]);
    addInstance(h, 'i1', 'legacy');
    // plan() sees max-b with usage left; the fresh usage check made before switching finds it spent.
    h.onRefresh = async (id) => { if (id === 'max-b') h.quota['max-b'] = { usable: false, observedAt: h.clock.now }; };
    expect(h.coordinator.plan(params('i1'))).toEqual({ kind: 'switch' });
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'no-candidate', byHand: ['Label mine'] });
    expect(h.applied).toHaveLength(0);
  });

  it('names the manual-only accounts when it refuses before checking sign-ins', async () => {
    const manual = { ...profile('mine', 3), automationPolicy: 'manual-only' as const };
    const h = harness({}, [profile('legacy', 0), profile('max-b', 1), manual]);
    addInstance(h, 'i1', 'legacy');
    h.parked = ['max-b'];
    h.bindingStates = { mine: 'authenticated' };
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'no-candidate', byHand: ['Label mine'] });
  });

  it('observes a rejected replay without blocking the provider lock or retrying uncertain work', async () => {
    const h = harness();
    addInstance(h, 'i1'); addInstance(h, 'i2');
    let rejectReplay!: (error: Error) => void;
    const reported: string[] = [];
    const realDeps = (h.coordinator as unknown as { deps: ConstructorParameters<typeof AccountFailoverCoordinator>[0] }).deps;
    const coordinator = new AccountFailoverCoordinator({ ...realDeps,
      resendInput: (id, prompt) => {
        h.resent.push({ id, prompt });
        return new Promise<void>((_resolve, reject) => { if (id === 'i1') rejectReplay = reject; });
      },
      reportResendFailure: (id: string) => { reported.push(id); },
    } as ConstructorParameters<typeof AccountFailoverCoordinator>[0]);
    expect(await coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched' });
    // A pending model turn cannot hold every other instance's failover lock.
    expect(await coordinator.perform(params('i2'))).toMatchObject({ outcome: 'switched' });
    rejectReplay(new Error('worker disconnected after prompt dispatch'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(reported).toEqual(['i1']);
    expect(h.instances.get('i1')!.accountProfileId).toBe('max-b');
    expect(h.notified.filter((notice) => notice.kind === 'account-resend-failed')).toHaveLength(1);
    expect(await coordinator.perform(params('i1'))).toMatchObject({ outcome: 'already-moved', turnNotSent: false });
    expect(h.resent).toHaveLength(2);
  });

  it('does not publish a replay failure after a successful asynchronous resend', async () => {
    const h = harness(); addInstance(h, 'i1');
    const realDeps = (h.coordinator as unknown as { deps: ConstructorParameters<typeof AccountFailoverCoordinator>[0] }).deps;
    const reported: string[] = [];
    const coordinator = new AccountFailoverCoordinator({ ...realDeps,
      resendInput: async (id, prompt) => { h.resent.push({ id, prompt }); },
      reportResendFailure: (id: string) => { reported.push(id); },
    } as ConstructorParameters<typeof AccountFailoverCoordinator>[0]);
    await coordinator.perform(params('i1'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(reported).toEqual([]);
    expect(h.notified.map((notice) => notice.kind)).toEqual(['account-switched']);
    expect(h.resent).toEqual([{ id: 'i1', prompt: 'keep going' }]);
  });

  it('uses MiMo calendar allowance for the live pre-emptive threshold', () => {
    const h = harness({ preemptive: { newSessions: true, liveSessionsAtTurnBoundary: true, thresholdPct: 90 } }, [profile('legacy', 0), profile('max-b', 1)].map((entry) => ({ ...entry, provider: 'opencode' as const, region: 'ams' as const })));
    h.instances.set('i1', { id: 'i1', provider: 'opencode', currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro', status: 'idle' } as Instance);
    h.quota = { legacy: { allowancePct: 90 }, 'max-b': { allowancePct: 15 } };
    expect(h.coordinator.shouldSwitchPreemptively(params('i1', { provider: 'opencode', model: 'xiaomi-token-plan-ams/mimo-v2.6-pro', handoffKind: 'preemptive' }))).toBe(true);
    h.quota['legacy'] = { allowancePct: 89, fiveHourPct: 99 };
    expect(h.coordinator.shouldSwitchPreemptively(params('i1', { provider: 'opencode', model: 'xiaomi-token-plan-ams/mimo-v2.6-pro', handoffKind: 'preemptive' }))).toBe(false);
  });

  it('makes one switch when the same instance reports the limit twice concurrently', async () => {
    const h = harness();
    addInstance(h, 'i1');
    const [a, b] = await Promise.all([h.coordinator.perform(params('i1')), h.coordinator.perform(params('i1'))]);
    expect(a).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
    expect(b).toEqual({ outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: false });
    expect(h.applied).toHaveLength(1);
    expect(h.resent).toHaveLength(1);
  });

  it('answers a late report for the profile it already left as already-moved, not cooldown, and sends nothing', async () => {
    const h = harness({ switchCooldownMs: 300_000 });
    addInstance(h, 'i1');
    const first = h.coordinator.perform(params('i1'));
    const second = h.coordinator.perform(params('i1'));
    expect(await first).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
    expect(await second).toEqual({ outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: false });
    h.clock.now += 1_000;
    expect(await h.coordinator.perform(params('i1'))).toEqual({ outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: false });
    expect(h.applied).toHaveLength(1);
    expect(h.resent).toHaveLength(1);
  });

  it('never sends a different turn caught by the switch; it reports it as not sent', async () => {
    const h = harness({ switchCooldownMs: 300_000 });
    addInstance(h, 'i1');
    const first = h.coordinator.perform(params('i1', { resumePrompt: 'turn A' }));
    const held = h.coordinator.perform(params('i1', { resumePrompt: 'turn B' }));
    await Promise.all([first, held]);
    expect(await held).toEqual({ outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.applied).toHaveLength(1);
    expect(h.resent).toEqual([{ id: 'i1', prompt: 'turn A' }]);
  });

  it('does not report a turn a switch already re-sent as unsent, even after later switches', async () => {
    const h = harness({ switchCooldownMs: 0 });
    addInstance(h, 'i1');
    h.parked = ['legacy'];
    await h.coordinator.perform(params('i1', { resumePrompt: 'turn A' }));
    await h.coordinator.perform(params('i1', { exhaustedProfileId: 'max-b', resumePrompt: 'turn C' }));
    expect(h.instances.get('i1')!.accountProfileId).toBe('max-c');
    expect(await h.coordinator.perform(params('i1', { exhaustedProfileId: 'legacy', resumePrompt: 'turn A' })))
      .toEqual({ outcome: 'already-moved', toProfileId: 'max-c', turnNotSent: false });
    expect(h.resent.map((entry) => entry.prompt)).toEqual(['turn A', 'turn C']);
  });

  it('treats identical text reported well after a re-send as a new, unsent turn', async () => {
    const h = harness({ switchCooldownMs: 300_000 });
    addInstance(h, 'i1');
    await h.coordinator.perform(params('i1', { resumePrompt: 'continue' }));
    expect(await h.coordinator.perform(params('i1', { resumePrompt: 'continue' })))
      .toEqual({ outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: false });
    h.clock.now += 120_000;
    expect(await h.coordinator.perform(params('i1', { resumePrompt: 'continue' })))
      .toEqual({ outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: true });
  });

  it('serialises decisions per provider so concurrent instances pick the same target', async () => {
    const h = harness();
    for (const id of ['i1', 'i2', 'i3']) addInstance(h, id);
    await Promise.all(['i1', 'i2', 'i3'].map((id) => h.coordinator.perform(params(id))));
    expect(new Set(h.applied.map((entry) => entry.desired.accountProfileId))).toEqual(new Set(['max-b']));
  });

  it('offers instead of switching in ask mode and before ownership is acknowledged', async () => {
    const ask = harness({ failoverMode: 'ask' });
    addInstance(ask, 'i1');
    expect(await ask.coordinator.perform(params('i1'))).toEqual({ outcome: 'offered', toProfileId: 'max-b' });
    expect(ask.applied).toEqual([]);
    expect(ask.notified).toEqual([expect.objectContaining({ kind: 'account-failover-offer' })]);

    const unacknowledged = harness({ acknowledgedOwnershipAt: null });
    addInstance(unacknowledged, 'i1');
    expect((await unacknowledged.coordinator.perform(params('i1'))).outcome).toBe('offered');
  });

  it('does nothing in off mode or without a pool', async () => {
    const off = harness({ failoverMode: 'off' });
    addInstance(off, 'i1');
    expect(await off.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'mode-off' });
    const single = harness({}, [profile('legacy', 0)]);
    addInstance(single, 'i1');
    expect(await single.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'no-pool' });
  });

  it('neither checks, refreshes nor moves onto a live-test fixture, which does not make a pool by itself', async () => {
    const fixture = { ...profile('fixture', 1), liveTestFixture: true as const };
    const h = harness({}, [profile('legacy', 0), fixture, profile('max-b', 2)]);
    addInstance(h, 'i1');
    h.parked = ['legacy'];
    const asked: string[] = [];
    h.bindingAnswer = (id) => { asked.push(id); return {}; };
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
    expect(asked).not.toContain('fixture');
    expect(h.refreshed).not.toContain('fixture');
    const alone = harness({}, [profile('legacy', 0), fixture]);
    addInstance(alone, 'i1');
    expect(await alone.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'no-pool' });
  });

  it('reports no candidate with named vetoes when every other profile is parked or signed out', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.parked = ['legacy', 'max-b'];
    h.bindingStates = { 'max-c': 'unauthenticated' };
    const outcome = await h.coordinator.perform(params('i1'));
    expect(outcome).toMatchObject({ outcome: 'not-switched', reason: 'no-candidate' });
    expect(events.map((event) => event.event)).toContain('account_pool_exhausted');
  });

  it('counts a second rejection in the same turn against the per-turn cap', async () => {
    const h = harness({ maxSwitchesPerTurn: 1 });
    addInstance(h, 'i1');
    h.parked = ['legacy'];
    await h.coordinator.perform(params('i1'));
    const second = await h.coordinator.perform(params('i1', { exhaustedProfileId: 'max-b' }));
    expect(second).toMatchObject({ outcome: 'not-switched', reason: 'cap-reached' });
    // A new user turn resets the cap.
    const nextTurn = await h.coordinator.perform(params('i1', { exhaustedProfileId: 'max-b', resumePrompt: 'new turn' }));
    expect(nextTurn).toMatchObject({ outcome: 'switched', toProfileId: 'max-c' });
  });

  it('honours the switch cooldown', async () => {
    const h = harness({ switchCooldownMs: 300_000 });
    addInstance(h, 'i1');
    await h.coordinator.perform(params('i1'));
    h.clock.now += 60_000;
    expect(await h.coordinator.perform(params('i1', { exhaustedProfileId: 'max-b', resumePrompt: 'another' })))
      .toMatchObject({ outcome: 'not-switched', reason: 'cooldown' });
  });

  it('gives up when the instance never settles', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.status = 'busy';
    const clock = h.clock;
    const coordinator = new AccountFailoverCoordinator({
      ...(h.coordinator as unknown as { deps: ConstructorParameters<typeof AccountFailoverCoordinator>[0] }).deps,
      sleep: async () => { clock.now += 1_000; },
    });
    expect(await coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'busy' });
  });

  it('waits for a session that stays busy past the in-lock wait, then switches', async () => {
    // A restart can deliver queued turns back to back: each is rejected within
    // seconds, but together they keep the session busy for longer than 5s.
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.status = 'busy';
    const clock = h.clock;
    const settleAt = clock.now + 20_000;
    const coordinator = new AccountFailoverCoordinator({
      ...(h.coordinator as unknown as { deps: ConstructorParameters<typeof AccountFailoverCoordinator>[0] }).deps,
      sleep: async () => {
        clock.now += 1_000;
        if (clock.now >= settleAt) h.instances.get('i1')!.status = 'idle';
      },
    });
    expect(await coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
    expect(h.resent).toEqual([{ id: 'i1', prompt: 'keep going' }]);
  });

  it('gives up once the settle wait runs out', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.status = 'busy';
    const clock = h.clock;
    const start = clock.now;
    const coordinator = new AccountFailoverCoordinator({
      ...(h.coordinator as unknown as { deps: ConstructorParameters<typeof AccountFailoverCoordinator>[0] }).deps,
      sleep: async () => { clock.now += 1_000; },
    });
    expect(await coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'busy' });
    expect(clock.now - start).toBeGreaterThanOrEqual(SETTLE_WAIT_MS);
    expect(h.applied).toHaveLength(0);
  });

  it('keeps the short wait for a pre-emptive switch, which holds a turn the user just sent', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.status = 'busy';
    const clock = h.clock;
    const start = clock.now;
    const coordinator = new AccountFailoverCoordinator({
      ...(h.coordinator as unknown as { deps: ConstructorParameters<typeof AccountFailoverCoordinator>[0] }).deps,
      sleep: async () => { clock.now += 1_000; },
    });
    expect(await coordinator.perform(params('i1', { handoffKind: 'preemptive' }))).toMatchObject({ outcome: 'not-switched', reason: 'busy' });
    expect(clock.now - start).toBeLessThan(SETTLE_WAIT_MS);
  });

  it('does not hold up another session\'s switch while one waits to settle', async () => {
    const h = harness();
    addInstance(h, 'busy-one');
    addInstance(h, 'idle-one');
    h.instances.get('busy-one')!.status = 'busy';
    let releaseWait!: () => void;
    const waiting = new Promise<void>((resolve) => { releaseWait = resolve; });
    const coordinator = new AccountFailoverCoordinator({
      ...(h.coordinator as unknown as { deps: ConstructorParameters<typeof AccountFailoverCoordinator>[0] }).deps,
      sleep: () => waiting,
    });
    const slow = coordinator.perform(params('busy-one'));
    expect(await coordinator.perform(params('idle-one'))).toMatchObject({ outcome: 'switched' });
    h.instances.get('busy-one')!.status = 'idle';
    releaseWait();
    expect(await slow).toMatchObject({ outcome: 'switched' });
  });

  it('a cancelled settle wait reports cancelled, not busy', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.status = 'busy';
    const coordinator: AccountFailoverCoordinator = new AccountFailoverCoordinator({
      ...(h.coordinator as unknown as { deps: ConstructorParameters<typeof AccountFailoverCoordinator>[0] }).deps,
      sleep: async () => { coordinator.release('i1'); },
    });
    expect(await coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'cancelled' });
    expect(h.applied).toHaveLength(0);
  });

  it('re-checks the signed-in candidates\' usage before choosing, and skips one that ran out since the last poll', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.bindingStates = { 'max-c': 'unauthenticated' };
    h.quota = { 'max-b': { weeklyPct: 40 } };
    h.onRefresh = async (id) => {
      if (id === 'max-b') h.quota['max-b'] = { weeklyPct: 100, usable: false, observedAt: h.clock.now };
    };
    const outcome = await h.coordinator.perform(params('i1'));
    expect(h.refreshed).toEqual(['max-b']);
    expect(outcome).toMatchObject({ outcome: 'not-switched', reason: 'no-candidate' });
    expect(h.applied).toEqual([]);
  });

  it('keeps what it knew when the re-check fails and the stored snapshot turns into an error', async () => {
    const h = harness();
    addInstance(h, 'i1');
    // max-b looks fine in the cache (so a switch is planned) but has run out; max-c is known to be out.
    h.quota = { 'max-c': { weeklyPct: 100, usable: false, observedAt: 9_000 } };
    h.onRefresh = async (id) => {
      if (id === 'max-b') {
        h.quota['max-b'] = { weeklyPct: 100, usable: false, observedAt: 10_000 };
        return;
      }
      delete h.quota[id];
      throw new Error('codex app-server did not start');
    };
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'no-candidate' });
    expect(h.applied).toEqual([]);
  });

  it('decides on the cached usage when the re-check does not answer in time', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      addInstance(h, 'i1');
      h.onRefresh = () => new Promise<void>(() => undefined);
      const pending = h.coordinator.perform(params('i1'));
      await vi.advanceTimersByTimeAsync(FRESH_QUOTA_TIMEOUT_MS);
      expect(await pending).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves onto a parked account once the provider says it has credits, observed after the limit was recorded', async () => {
    const h = harness({}, [profile('pro-a', 0), profile('legacy', 1)]);
    addInstance(h, 'i1', 'pro-a');
    const exhausted = params('i1', { exhaustedProfileId: 'pro-a' });
    h.parked = ['pro-a', 'legacy'];
    h.parkedSince.set('legacy', 5_000);
    h.quota = {
      'pro-a': { weeklyPct: 100, usable: false, observedAt: 9_000 },
      legacy: { weeklyPct: 100, usable: true, creditsOnly: true, observedAt: 4_000 },
    };
    // Credits seen before the limit was recorded prove nothing.
    expect(h.coordinator.plan(exhausted)).toEqual({ kind: 'none', reason: 'no-candidate' });

    h.quota['legacy'] = { weeklyPct: 100, usable: true, creditsOnly: true, observedAt: 9_500 };
    expect(h.coordinator.plan(exhausted)).toEqual({ kind: 'switch' });
    expect(await h.coordinator.perform(exhausted)).toMatchObject({ outcome: 'switched', toProfileId: 'legacy' });
  });

  it('pre-emptively switches only when enabled, over threshold, and onto an account under it', async () => {
    const off = harness();
    addInstance(off, 'i1');
    off.quota = { legacy: { fiveHourPct: 95 } };
    expect(off.coordinator.shouldSwitchPreemptively(params('i1', { handoffKind: 'preemptive' }))).toBe(false);

    const on = harness({ preemptive: { newSessions: true, liveSessionsAtTurnBoundary: true, thresholdPct: 90 } });
    addInstance(on, 'i1');
    on.quota = { legacy: { fiveHourPct: 80 } };
    expect(on.coordinator.shouldSwitchPreemptively(params('i1', { handoffKind: 'preemptive' }))).toBe(false);
    on.quota = { legacy: { fiveHourPct: 95 }, 'max-b': { fiveHourPct: 97 }, 'max-c': { fiveHourPct: 10 } };
    expect(on.coordinator.shouldSwitchPreemptively(params('i1', { handoffKind: 'preemptive' }))).toBe(true);
    const outcome = await on.coordinator.perform(params('i1', { handoffKind: 'preemptive' }));
    expect(outcome).toMatchObject({ outcome: 'switched', toProfileId: 'max-c' });
    expect(on.applied[0]?.desired).toMatchObject({ accountHandoffKind: 'preemptive' });
  });
});

describe('AccountFailoverCoordinator: account rules', () => {
  it('never moves a session onto an account on its never-use list', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.accountPreferences = { avoid: ['max-b'], last: [] };
    h.parked = ['legacy'];
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched', toProfileId: 'max-c' });
  });

  it('uses a use-last account only when no other account can take the turn', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.accountPreferences = { avoid: [], last: ['max-b'] };
    h.parked = ['legacy'];
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched', toProfileId: 'max-c' });
  });

  it('falls back to a use-last account when nothing else is left', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.accountPreferences = { avoid: [], last: ['max-b'] };
    h.parked = ['legacy', 'max-c'];
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
  });

  it('never makes a pre-emptive move onto a use-last account', () => {
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.accountPreferences = { avoid: [], last: ['max-b'] };
    h.parked = ['max-c'];
    expect(h.coordinator.plan(params('i1', { handoffKind: 'preemptive' }))).toEqual({ kind: 'none', reason: 'no-candidate' });
  });
});

describe('AccountFailoverCoordinator: sign-in checks that run out of time', () => {
  const TIMED_OUT = { state: 'unavailable', errorCode: 'timeout' } as const;

  it('checks a timed-out account again and moves the session to it', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.bindingAnswer = (id, forced) => (forced && id === 'max-b' ? {} : TIMED_OUT);
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
    expect(h.forcedChecks).toEqual(['max-b']);
  });

  it('says the checks did not finish, not that no account is available, when the second checks time out too', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.bindingAnswer = () => TIMED_OUT;
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'sign-in-unchecked' });
    expect(h.forcedChecks).toEqual(['max-b', 'max-c']);
    expect(events.map((event) => event.event)).not.toContain('account_pool_exhausted');
  });

  it('still reports no candidate when the timed-out account is at its limit anyway', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.parked = ['max-b'];
    h.bindingAnswer = (id) => (id === 'max-b' ? TIMED_OUT : { state: 'unauthenticated' });
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'not-switched', reason: 'no-candidate' });
    expect(h.forcedChecks).toEqual([]);
  });

  it('checks a timed-out account again rather than settle for a use-last account', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.instances.get('i1')!.accountPreferences = { avoid: [], last: ['max-c'] };
    h.bindingAnswer = (id, forced) => (id === 'max-c' || forced ? {} : TIMED_OUT);
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched', toProfileId: 'max-b' });
    expect(h.forcedChecks).toEqual(['max-b']);
  });

  it('re-checks the usage of an account found signed in on the second check, and skips it if it has run out', async () => {
    const h = harness();
    addInstance(h, 'i1');
    h.bindingAnswer = (_id, forced) => (forced ? {} : TIMED_OUT);
    h.onRefresh = async (id) => {
      if (id === 'max-b') h.quota['max-b'] = { usable: false };
    };
    expect(await h.coordinator.perform(params('i1'))).toMatchObject({ outcome: 'switched', toProfileId: 'max-c' });
    expect(h.forcedChecks).toEqual(['max-b', 'max-c']);
    expect(h.refreshed).toEqual(['max-b', 'max-c']);
  });
});
