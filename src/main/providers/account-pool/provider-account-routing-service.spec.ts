import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile, type ChildProcess } from 'child_process';
import type { AccountBindingStatus, ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import { defaultProviderAccountPools } from '../../../shared/types/provider-account.types';

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('./provider-account-events', () => ({ emitProviderAccountEvent: vi.fn() }));
vi.mock('../../core/system/provider-limit-ledger', () => ({ getProviderLimitLedgerPort: vi.fn() }));
vi.mock('./account-quota-evidence', async (importOriginal) => ({
  ...await importOriginal<typeof import('./account-quota-evidence')>(),
  readAccountQuotaEvidence: vi.fn(() => null),
}));
// Install discovery has its own tests; keep this integration on a known selected binary.
vi.mock('../../cli/adapters/opencode-cli-launch', () => ({
  selectOpenCodeLaunch: vi.fn(async () => ({ command: '/fixture/selected-opencode', major: 1 })),
}));
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const execFile = vi.fn();
  return { ...actual, execFile, default: { ...actual, execFile } };
});

import { ProviderAccountStore, _resetProviderAccountStoreForTesting } from './provider-account-store';
import { requireAccountRoute } from '../../cli/adapters/account-pool/account-adapter-guards';
import { attachAccountRoute } from '../../instance/lifecycle/account-route-preflight';
import { emitProviderAccountEvent } from './provider-account-events';
import { quotaEvidenceFromSnapshot } from './account-quota-evidence';
import { ProviderAccountRoutingService, type ProviderAccountRoutingDeps } from './provider-account-routing-service';
import { ProviderAccountBindingService } from './provider-account-binding-service';
import type { AccountQuotaEvidence } from './provider-account-selector';

function profile(id: string, priority: number, overrides: Partial<ProviderAccountProfile> = {}): ProviderAccountProfile {
  return {
    id, provider: 'claude', label: `Label ${id}`, expectedIdentity: null, expectedAccountKey: null, planLabel: null,
    priority, enabled: true, automationPolicy: 'allow-routed', isLegacy: id === 'legacy', createdAt: 1, updatedAt: 1, ...overrides,
  };
}

let profiles: ProviderAccountProfile[];
let bindingStates: Record<string, AccountBindingStatus['state']>;
let parked: string[];
let quota: Record<string, AccountQuotaEvidence>;
const checkBinding = vi.fn(async (entry: ProviderAccountProfile) => ({
  provider: entry.provider, profileId: entry.id, nodeId: 'local', state: bindingStates[entry.id] ?? 'authenticated', checkedAt: 1,
}) as AccountBindingStatus);

function service(overrides: Partial<ProviderAccountRoutingDeps> = {}): ProviderAccountRoutingService {
  const pools = defaultProviderAccountPools();
  const store = new ProviderAccountStore({
    read: () => ({ profiles, pools }),
    write: () => undefined,
  });
  return new ProviderAccountRoutingService({
    store,
    bindingService: { checkBinding, invalidate: vi.fn() } as unknown as ProviderAccountBindingService,
    getParkedProfileIds: () => parked,
    getSoonestResumeAt: (_provider, _model, ids) => (ids[0] === 'max-b' ? 1000 : 5000),
    getQuotaEvidence: (_provider, id) => quota[id] ?? null,
    ...overrides,
  });
}

beforeEach(() => {
  vi.mocked(execFile).mockReset();
  profiles = [profile('legacy', 0), profile('max-b', 1)];
  bindingStates = {};
  parked = [];
  quota = {};
  checkBinding.mockClear();
});

describe('ProviderAccountRoutingService', () => {
  it('reads usage evidence for the model the session would start on (LT-1269)', async () => {
    const getQuotaEvidence = vi.fn(() => null);
    await service({ getQuotaEvidence }).preview({ provider: 'claude', model: 'claude-sonnet-5-5', origin: 'interactive' });
    expect(getQuotaEvidence).toHaveBeenCalledWith('claude', expect.any(String), 'claude-sonnet-5-5');
  });

  it.each(['unauthenticated', 'unavailable'] as const)('fresh admission refuses current %s despite an authenticated cache', async (state) => {
    const target = profile('max-b', 1, { provider: 'opencode', region: 'ams' });
    let output: string | null = '┌  Credentials\n●  aio-mimo-max-b api\n└  1 credentials\n';
    let reads = 0;
    const bindings = new ProviderAccountBindingService({ readOpenCodeAuthList: async () => { reads++; return output; } });
    const routing = new ProviderAccountRoutingService({ bindingService: bindings });
    expect(await routing.admit(target, 'explicit')).toMatchObject({ ok: true });
    output = state === 'unauthenticated' ? '┌  Credentials\n└  0 credentials\n' : null;
    expect(await routing.admit(target, 'explicit')).toMatchObject({ ok: true });
    expect(reads).toBe(1);
    expect(await routing.admit(target, 'explicit', 'local', { force: true })).toMatchObject({
      ok: false, profileId: 'max-b', code: state === 'unauthenticated' ? 'profile-unauthenticated' : 'profile-not-bound-on-node',
    });
    expect(reads).toBe(2);
    expect(routing.getLastUsedAt('opencode').size).toBe(0);
  });

  it('fresh admission bypasses prior in-flight sign-in evidence', async () => {
    const target = profile('max-b', 1, { provider: 'opencode', region: 'ams' });
    let release!: (output: string) => void;
    let reads = 0;
    const bindings = new ProviderAccountBindingService({ readOpenCodeAuthList: () => {
      reads++;
      return reads === 1 ? new Promise<string>((resolve) => { release = resolve; })
        : Promise.resolve('┌  Credentials\n└  0 credentials\n');
    } });
    const routing = new ProviderAccountRoutingService({ bindingService: bindings });
    const previous = bindings.checkBinding(target);
    try {
      expect(await routing.admit(target, 'explicit', 'local', { force: true }))
        .toMatchObject({ ok: false, code: 'profile-unauthenticated' });
      expect(reads).toBe(2);
    } finally {
      release('┌  Credentials\n●  aio-mimo-max-b api\n└  1 credentials\n');
      await previous;
    }
  });

  it.each([{ code: 7 }, { killed: true, signal: 'SIGTERM' as const }])('fresh admission rejects failed auth-list output %j', async (properties) => {
    const target = profile('max-b', 1, { provider: 'opencode', region: 'ams' });
    vi.mocked(execFile).mockImplementation((file, args, options, callback) => {
      expect(file).toBe('/fixture/selected-opencode');
      expect(args).toEqual(['auth', 'list']);
      expect(options).toMatchObject({ timeout: 8_000, maxBuffer: 256 * 1024 });
      if (!callback) throw new Error('Missing auth-list callback');
      queueMicrotask(() => callback(Object.assign(new Error('error-placeholder'), properties),
        '┌  Credentials\n●  aio-mimo-max-b api\n└  1 credentials\n', 'stderr-placeholder'));
      return {} as ChildProcess;
    });
    const routing = new ProviderAccountRoutingService({ bindingService: new ProviderAccountBindingService() });
    expect(await routing.admit(target, 'explicit', 'local', { force: true }))
      .toMatchObject({ ok: false, code: 'profile-not-bound-on-node', detail: "Couldn't verify the Label max-b account's sign-in on this computer. Check it in Settings → Accounts." });
    expect(execFile).toHaveBeenCalledOnce();
    expect(execFile).toHaveBeenCalledWith('/fixture/selected-opencode', ['auth', 'list'],
      expect.objectContaining({ timeout: 8_000, maxBuffer: 256 * 1024 }), expect.any(Function));
  });

  it('returns the legacy route with no binding check while only the legacy profile exists', async () => {
    profiles = [profile('legacy', 0)];
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' });
    expect(outcome).toEqual({ ok: true, route: expect.objectContaining({ profileId: 'legacy', source: 'legacy' }) });
    expect(checkBinding).not.toHaveBeenCalled();
  });

  it('never picks a live-test fixture, which does not turn a legacy-only setup into a pool', async () => {
    profiles = [profile('legacy', 0), profile('fixture', 1, { provider: 'codex', liveTestFixture: true })];
    profiles[0] = profile('legacy', 0, { provider: 'codex' });
    const routing = service();
    await expect(routing.resolveRouteForSpawn({ provider: 'codex', origin: 'interactive' }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'legacy', source: 'legacy' } });
    expect(checkBinding).not.toHaveBeenCalled();
    expect(routing.peekNewSessionProfileId({ provider: 'codex', origin: 'interactive' })).toBe('legacy');
    // Named, it runs like any other account, with the same sign-in check.
    await expect(routing.resolveRouteForSpawn({ provider: 'codex', origin: 'interactive', explicitProfileId: 'fixture' }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'fixture', source: 'explicit' } });
    await expect(routing.resolveRouteForSpawn({ provider: 'codex', origin: 'interactive', persistedProfileId: 'fixture' }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'fixture', source: 'persisted' } });
    expect(checkBinding).toHaveBeenCalled();
  });

  it('refuses a new session that names a removed account rather than using the existing sign-in', async () => {
    profiles = [profile('legacy', 0, { provider: 'codex' })];
    const routing = service();
    await expect(routing.resolveRouteForSpawn({ provider: 'codex', origin: 'interactive', explicitProfileId: 'removed-fixture' }))
      .resolves.toMatchObject({ ok: false, code: 'profile-missing', profileId: 'removed-fixture' });
    // Naming the existing sign-in is still the pre-pools route.
    await expect(routing.resolveRouteForSpawn({ provider: 'codex', origin: 'interactive', explicitProfileId: 'legacy' }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'legacy', source: 'legacy' } });
  });

  it('leaves ordinary starts passing the spawn guard while only a fixture sits beside the existing sign-in', async () => {
    profiles = [profile('legacy', 0, { provider: 'codex' }), profile('fixture', 1, { provider: 'codex', liveTestFixture: true })];
    _resetProviderAccountStoreForTesting(new ProviderAccountStore({
      read: () => ({ profiles, pools: defaultProviderAccountPools() }), write: () => undefined,
    }));
    try {
      const routing = service();
      const base = { workingDirectory: '/tmp/project' };
      const ordinary = await attachAccountRoute('codex', base, 'interactive', { routingService: routing });
      expect(requireAccountRoute(ordinary, 'codex', 'local')).toBeNull();
      const named = await attachAccountRoute('codex', base, 'interactive', { routingService: routing, explicitProfileId: 'fixture' });
      expect(requireAccountRoute(named, 'codex', 'local')).toMatchObject({ profileId: 'fixture' });
      // A real second account is a pool, so a start with no route is refused as before.
      profiles = [...profiles, profile('pro-b', 2, { provider: 'codex' })];
      expect(() => requireAccountRoute(base, 'codex', 'local')).toThrow(/without a resolved account profile/);
    } finally {
      _resetProviderAccountStoreForTesting();
    }
  });

  it('leaves a live-test fixture out of the pool choice even when nothing else can run', async () => {
    profiles = [profile('legacy', 0), profile('max-b', 1), profile('fixture', 2, { liveTestFixture: true })];
    bindingStates = { legacy: 'unauthenticated', 'max-b': 'unauthenticated' };
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation' }))
      .resolves.toMatchObject({ ok: false });
    parked = ['legacy', 'max-b'];
    bindingStates = {};
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation' }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'max-b' } });
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation', avoid: ['legacy', 'max-b'] }))
      .resolves.toMatchObject({ ok: false, detail: expect.stringContaining('never-use list') });
  });

  it('never waits for a live-test fixture\'s sign-in check when choosing from a real pool', async () => {
    profiles = [
      profile('legacy', 0, { provider: 'codex' }),
      profile('pro-b', 1, { provider: 'codex' }),
      profile('fixture', 2, { provider: 'codex', liveTestFixture: true }),
    ];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const checked: string[] = [];
    const bindingService = {
      checkBinding: async (entry: ProviderAccountProfile) => {
        checked.push(entry.id);
        if (entry.liveTestFixture) await pending;
        return { provider: entry.provider, profileId: entry.id, nodeId: 'local', state: 'authenticated', checkedAt: 1 } as AccountBindingStatus;
      },
      invalidate: vi.fn(),
    } as unknown as ProviderAccountBindingService;
    try {
      const routing = service({ bindingService });
      const unresolved = Symbol('unresolved');
      const first = await Promise.race([
        routing.resolveRouteForSpawn({ provider: 'codex', origin: 'interactive' }),
        new Promise<typeof unresolved>((resolve) => setTimeout(() => resolve(unresolved), 50)),
      ]);
      expect(first).toMatchObject({ ok: true, route: { profileId: 'legacy', source: 'default' } });
      // A limit on the existing sign-in moves the choice on without the fixture either.
      parked = ['legacy'];
      await expect(routing.resolveRouteForSpawn({ provider: 'codex', origin: 'automation' }))
        .resolves.toMatchObject({ ok: true, route: { profileId: 'pro-b' } });
      expect(checked).not.toContain('fixture');
    } finally {
      release();
    }
  });

  it('keeps a persisted profile even when a higher-priority one is free', async () => {
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b', source: 'persisted' } });
  });

  it('refuses a persisted profile that was removed rather than moving the thread', async () => {
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'gone' });
    expect(outcome).toMatchObject({ ok: false, code: 'profile-missing' });
  });

  it.each(['claude', 'codex', 'opencode'] as const)('names the restored session in a removed-account failure for %s', async provider => {
    profiles = profiles.map(entry => ({ ...entry, provider }));
    const outcome = await service().resolveRouteForSpawn({ provider, origin: 'interactive', persistedProfileId: 'gone', sessionName: 'Release notes', instanceId: 'internal-id' });
    expect(outcome).toMatchObject({ ok: false, code: 'profile-missing', profileId: 'gone', detail: expect.stringContaining('Session "Release notes"') });
    expect(outcome.ok ? '' : outcome.detail).not.toContain('internal-id');
    expect(outcome.ok ? '' : outcome.detail).toContain(provider === 'opencode' ? 'MiMo' : provider === 'claude' ? 'Claude' : 'Codex');
  });

  it('uses a plain fallback when a removed-account session has no name', async () => {
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'gone', instanceId: 'internal-id' });
    expect(outcome).toMatchObject({ code: 'profile-missing', detail: expect.stringContaining('This session ran on a Claude account') });
    expect(outcome.ok ? '' : outcome.detail).not.toContain('internal-id');
  });

  it('refuses the removed account even after the pool shrinks to legacy only', async () => {
    profiles = [profile('legacy', 0)];
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'gone', sessionName: 'Release notes' }))
      .resolves.toMatchObject({ ok: false, code: 'profile-missing', detail: expect.stringContaining('Release notes') });
  });

  it('admission never substitutes: an unauthenticated explicit profile fails', async () => {
    bindingStates = { 'max-b': 'unauthenticated' };
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', explicitProfileId: 'max-b' });
    expect(outcome).toMatchObject({ ok: false, code: 'profile-unauthenticated', profileId: 'max-b' });
  });

  it('refuses a disabled or automation-disallowed explicit profile', async () => {
    profiles = [profile('legacy', 0), profile('max-b', 1, { enabled: false }), profile('max-c', 2, { automationPolicy: 'manual-only' })];
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', explicitProfileId: 'max-b' }))
      .resolves.toMatchObject({ code: 'profile-disabled' });
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation', explicitProfileId: 'max-c' }))
      .resolves.toMatchObject({ code: 'automation-disallowed' });
  });

  it('chooses only inside an account fence, even past a free higher-priority account', async () => {
    profiles = [profile('legacy', 0), profile('max-b', 1), profile('max-c', 2)];
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation', restrictTo: ['max-c'] }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'max-c', source: 'default' } });
    // The soonest-reset fallback also stays inside the fence.
    parked = ['legacy', 'max-b', 'max-c'];
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation', restrictTo: ['max-c'] }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'max-c' } });
  });

  it('refuses a fence with no remaining accounts and an explicit profile outside the fence', async () => {
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation', restrictTo: ['gone'] }))
      .resolves.toMatchObject({ ok: false, code: 'no-profiles' });
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation', restrictTo: ['max-b'], explicitProfileId: 'legacy' }))
      .resolves.toMatchObject({ ok: false, code: 'automation-disallowed', profileId: 'legacy' });
  });

  it('refuses a fenced new session once only the legacy profile is left, instead of running it on legacy', async () => {
    profiles = [profile('legacy', 0)];
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation', restrictTo: ['max-b'] }))
      .resolves.toMatchObject({ ok: false, code: 'no-profiles' });
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation', restrictTo: ['legacy'] }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'legacy', source: 'legacy' } });
  });

  it('keeps a persisted profile outside a later fence: a live thread never moves', async () => {
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation', restrictTo: ['max-b'], persistedProfileId: 'legacy' }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'legacy', source: 'persisted' } });
  });

  it('defaults past a parked profile to the next in priority', async () => {
    parked = ['legacy'];
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b', source: 'default', profileLabel: 'Label max-b' } });
  });

  it.each([[20, undefined], [100, 20]] as const)('does not lift a MiMo rate-limit park on calendar counters alone (%s, %s)', async (used, compensation) => {
    profiles = [profile('legacy', 0, { provider: 'opencode', region: 'ams' }), profile('max-b', 1, { provider: 'opencode', region: 'ams' })];
    parked = ['legacy'];
    const evidence = quotaEvidenceFromSnapshot({ provider: 'opencode', source: 'admin-api', ok: true, takenAt: 2000,
      windows: [
        { id: 'opencode.plan', label: 'Plan', kind: 'calendar-period', unit: 'tokens', used, limit: 100, remaining: 100 - used, resetsAt: null },
        ...(compensation === undefined ? [] : [{ id: 'opencode.compensation', label: 'Compensation', kind: 'calendar-period' as const,
          unit: 'tokens' as const, used: compensation, limit: 100, remaining: 100 - compensation, resetsAt: null }]),
      ] });
    quota = { legacy: evidence! };
    const preview = await service({ getParkedSince: () => new Map([['legacy', 1000]]) })
      .preview({ provider: 'opencode', origin: 'interactive' });
    expect(preview).toMatchObject({ outcome: { ok: true, route: { profileId: 'max-b' } },
      considered: [{ profileId: 'legacy', vetoReason: 'parked' }] });
  });

  it('preserves a fresh explicit usage-access verdict for MiMo despite spent counters', async () => {
    profiles = [profile('legacy', 0, { provider: 'opencode', region: 'ams' }), profile('max-b', 1, { provider: 'opencode', region: 'ams' })];
    parked = ['legacy'];
    quota = { legacy: quotaEvidenceFromSnapshot({ provider: 'opencode', source: 'admin-api', ok: true, takenAt: 2000,
      windows: [{ id: 'opencode.plan', label: 'Plan', kind: 'calendar-period', unit: 'tokens', used: 100, limit: 100, remaining: 0, resetsAt: null }],
      usageAccess: { ordinaryUsageAllowed: true, creditsAvailable: null },
    })! };
    const outcome = await service({ getParkedSince: () => new Map([['legacy', 1000]]) })
      .resolveRouteForSpawn({ provider: 'opencode', origin: 'interactive', newSession: false });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'legacy' } });
  });

  it('routes to the soonest reset when every signed-in profile is parked', async () => {
    parked = ['legacy', 'max-b'];
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b' } });
  });

  it('steers a new session to plan usage first, and onto purchased credits only for attended work', async () => {
    quota = { legacy: { weeklyPct: 100, usable: true, creditsOnly: true } };
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'max-b' } });
    quota['max-b'] = { weeklyPct: 100, usable: false };
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'legacy' } });
    // Unattended work is not put on credits; it lands on the soonest reset and parks there.
    await expect(service().resolveRouteForSpawn({ provider: 'claude', origin: 'automation' }))
      .resolves.toMatchObject({ ok: true, route: { profileId: 'max-b' } });
  });

  it('still routes a new session when every account reports its usage spent, rather than refusing it', async () => {
    quota = { legacy: { weeklyPct: 100, usable: false }, 'max-b': { weeklyPct: 100, usable: false } };
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b' } });
  });

  it('fails with a typed reason when no profile is signed in', async () => {
    bindingStates = { legacy: 'unauthenticated', 'max-b': 'identity-mismatch' };
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' });
    expect(outcome).toMatchObject({ ok: false, code: 'profile-unauthenticated' });
  });

  it('skips binding checks for remote placement', async () => {
    bindingStates = { legacy: 'unauthenticated' };
    const outcome = await service().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', executionNodeId: 'node-1' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'legacy', executionNodeId: 'node-1' } });
    expect(checkBinding).not.toHaveBeenCalled();
  });
});

describe('ProviderAccountRoutingService: the account a new session would run on, read without waiting', () => {
  const ask = (extra: Partial<Parameters<ProviderAccountRoutingService['peekNewSessionProfileId']>[0]> = {}) =>
    service().peekNewSessionProfileId({ provider: 'claude', origin: 'interactive', ...extra });

  it('is the legacy account while only the legacy profile exists, unless it is ruled out', () => {
    profiles = [profile('legacy', 0)];
    expect(ask()).toBe('legacy');
    expect(ask({ avoid: ['legacy'] })).toBeNull();
    expect(ask({ restrictTo: ['other'] })).toBeNull();
  });

  it('is the pooled account the session would route to, with no sign-in check on this Mac', () => {
    bindingStates = { legacy: 'unauthenticated' };
    expect(ask()).toBe('legacy');
    expect(ask({ avoid: ['legacy'] })).toBe('max-b');
    expect(ask({ useLast: ['legacy'] })).toBe('max-b');
    expect(ask({ restrictTo: ['max-b'] })).toBe('max-b');
    expect(checkBinding).not.toHaveBeenCalled();
  });

  it('agrees with the route a real spawn gets, and does not count as a use', async () => {
    quota = {};
    parked = ['legacy'];
    const routing = service();
    expect(routing.peekNewSessionProfileId({ provider: 'claude', origin: 'automation' })).toBe('max-b');
    expect(routing.getLastUsedAt('claude').size).toBe(0);
    const outcome = await routing.resolveRouteForSpawn({ provider: 'claude', origin: 'automation', executionNodeId: 'pc' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b' } });
  });

  it('is null when no account can run it', () => {
    expect(ask({ avoid: ['legacy', 'max-b'] })).toBeNull();
  });
});

describe('ProviderAccountRoutingService: restarting a session whose account is limited', () => {
  function automatic(overrides: Partial<ReturnType<typeof defaultProviderAccountPools>['claude']> = {}, deps: Partial<ProviderAccountRoutingDeps> = {}) {
    const pools = defaultProviderAccountPools();
    pools.claude = { ...pools.claude, failoverMode: 'automatic', acknowledgedOwnershipAt: 1, ...overrides };
    return service({ store: new ProviderAccountStore({ read: () => ({ profiles, pools }), write: () => undefined }), ...deps });
  }

  beforeEach(() => {
    profiles = [profile('legacy', 0), profile('max-b', 1), profile('max-c', 2)];
  });

  it('moves the restart to the failover target instead of the account that refuses every turn', async () => {
    parked = ['max-b'];
    const outcome = await automatic().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'legacy', source: 'failover' } });
  });

  it('tells the user, and records the failover, when a restart moves the session', async () => {
    parked = ['max-b'];
    const notify = vi.fn();
    vi.mocked(emitProviderAccountEvent).mockClear();
    await automatic({}, { notify }).resolveRouteForSpawn({
      provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true, instanceId: 'inst-1',
    });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'account-switched', instanceId: 'inst-1', body: expect.stringContaining('Label max-b → Label legacy'),
    }));
    expect(emitProviderAccountEvent).toHaveBeenCalledWith(expect.objectContaining({
      event: 'account_failover_performed', profileId: 'legacy', fromProfileId: 'max-b', instanceId: 'inst-1',
    }));
  });

  it('does not notify when a restart keeps its account', async () => {
    parked = [];
    const notify = vi.fn();
    await automatic({}, { notify }).resolveRouteForSpawn({
      provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true, instanceId: 'inst-1',
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it('never redirects an account handoff onto a limited account the user or failover just chose', async () => {
    parked = ['max-b'];
    const outcome = await automatic().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b', source: 'persisted' } });
  });

  it('keeps the persisted account when it has no known limit', async () => {
    parked = ['legacy'];
    const outcome = await automatic().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b', source: 'persisted' } });
  });

  it.each([
    ['the pool asks first', { failoverMode: 'ask' as const }],
    ['failover is off', { failoverMode: 'off' as const }],
    ['ownership is not acknowledged', { acknowledgedOwnershipAt: null }],
    ['the pool replays instead of sharing the session store, and the restart resumes its thread', { continuation: 'replay' as const }],
  ])('keeps the persisted account when %s', async (_label, overrides) => {
    parked = ['max-b'];
    const outcome = await automatic(overrides).resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true, resume: true });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b', source: 'persisted' } });
  });

  it('moves a fresh-session restart even in a replay pool: there is no thread to keep', async () => {
    parked = ['max-b'];
    const outcome = await automatic({ continuation: 'replay' }).resolveRouteForSpawn({
      provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true, resume: false,
    });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'legacy', source: 'failover' } });
  });

  it('keeps the persisted account when newer usage evidence lifted its limit', async () => {
    parked = ['max-b'];
    quota = { 'max-b': { usable: true, observedAt: 2000 } };
    const outcome = await automatic({}, { getParkedSince: () => new Map([['max-b', 1000]]) })
      .resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b', source: 'persisted' } });
  });

  it('keeps the persisted account when no other account is usable', async () => {
    parked = ['max-b', 'legacy'];
    bindingStates = { 'max-c': 'unauthenticated' };
    const outcome = await automatic().resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b', source: 'persisted' } });
  });

  it('never moves outside the session\'s account fence', async () => {
    parked = ['max-b'];
    const fenced = await automatic().resolveRouteForSpawn({
      provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true, restrictTo: ['max-b', 'max-c'],
    });
    expect(fenced).toMatchObject({ ok: true, route: { profileId: 'max-c', source: 'failover' } });
    const onlyOwn = await automatic().resolveRouteForSpawn({
      provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b', moveOffLimitedAccount: true, restrictTo: ['max-b'],
    });
    expect(onlyOwn).toMatchObject({ ok: true, route: { profileId: 'max-b', source: 'persisted' } });
  });
});

describe('ProviderAccountRoutingService sign-in checks that run out of time', () => {
  const TIMED_OUT = { state: 'unavailable', errorCode: 'timeout' } as const;

  /** A binding service whose answer depends on the account and on whether this is a second check (cache ignored). */
  function bindingsAnswering(answer: (profileId: string, forced: boolean) => Partial<AccountBindingStatus>) {
    const forcedChecks: string[] = [];
    const fake = {
      invalidate: vi.fn(),
      checkBinding: vi.fn(async (entry: ProviderAccountProfile, _nodeId?: string, options: { force?: boolean; retryTimeout?: boolean } = {}) => {
        const forced = options.force === true || options.retryTimeout === true;
        if (forced) forcedChecks.push(entry.id);
        return {
          provider: entry.provider, profileId: entry.id, nodeId: 'local', state: 'authenticated', checkedAt: 1,
          ...answer(entry.id, forced),
        } as AccountBindingStatus;
      }),
    };
    return { bindingService: fake as unknown as ProviderAccountBindingService, forcedChecks };
  }

  beforeEach(() => {
    profiles = [profile('legacy', 0), profile('max-b', 1), profile('max-c', 2)];
  });

  it('checks again one account at a time, in choosing order, and routes to the first one signed in', async () => {
    const { bindingService, forcedChecks } = bindingsAnswering((id, forced) =>
      (forced && id === 'max-b' ? {} : TIMED_OUT));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b' } });
    expect(forcedChecks).toEqual(['legacy', 'max-b']);
  });

  it('says the check did not finish, not that nobody is signed in, when the second checks time out too', async () => {
    const { bindingService, forcedChecks } = bindingsAnswering((id) => (id === 'max-c' ? { state: 'unauthenticated' } : TIMED_OUT));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation' });
    expect(outcome).toMatchObject({ ok: false, code: 'profile-not-bound-on-node' });
    expect(outcome.ok === false && outcome.detail).toBe(
      "Couldn't check whether any Claude account is signed in because the check didn't finish in time. This usually means the computer is busy, so try again in a moment.",
    );
    // Each second check can take the full time limit, so only two are made.
    expect(forcedChecks).toEqual(['legacy', 'max-b']);
  });

  it('re-checks the account that could run, not one at its limit', async () => {
    parked = ['legacy'];
    const { bindingService, forcedChecks } = bindingsAnswering((_id, forced) => (forced ? {} : TIMED_OUT));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b' } });
    expect(forcedChecks).toEqual(['max-b']);
  });

  it('checks again rather than settle for an account at its limit when the others timed out', async () => {
    parked = ['legacy'];
    const { bindingService, forcedChecks } = bindingsAnswering((id, forced) => (id === 'legacy' || forced ? {} : TIMED_OUT));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b' } });
    expect(forcedChecks).toEqual(['max-b']);
  });

  it('checks again rather than settle for a use-last account when the others timed out', async () => {
    const { bindingService, forcedChecks } = bindingsAnswering((id, forced) => (id === 'max-c' || forced ? {} : TIMED_OUT));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation', useLast: ['max-c'] });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'legacy' } });
    expect(forcedChecks).toEqual(['legacy']);
  });

  it('checks again rather than settle for an account that would bill credits', async () => {
    profiles = [profile('legacy', 0), profile('max-b', 1)];
    quota['max-b'] = { usable: true, creditsOnly: true };
    const { bindingService, forcedChecks } = bindingsAnswering((id, forced) => (id === 'max-b' || forced ? {} : TIMED_OUT));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'legacy' } });
    expect(forcedChecks).toEqual(['legacy']);
  });

  it('checks a timed-out use-last account rather than wait for another account\'s limit to reset', async () => {
    profiles = [profile('legacy', 0), profile('max-b', 1)];
    parked = ['legacy'];
    const { bindingService, forcedChecks } = bindingsAnswering((id, forced) => (id === 'legacy' || forced ? {} : TIMED_OUT));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation', useLast: ['max-b'] });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b' } });
    expect(forcedChecks).toEqual(['max-b']);
  });

  it('makes no second check when the timed-out account would only replace one stand-in with another', async () => {
    parked = ['legacy', 'max-b'];
    const { bindingService, forcedChecks } = bindingsAnswering((id) => (id === 'max-b' ? TIMED_OUT : {}));
    profiles = [profile('legacy', 0), profile('max-b', 1)];
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'legacy' } });
    expect(forcedChecks).toEqual([]);
  });

  it('blames the timed-out check, not a usage limit, when the rest are at their limit', async () => {
    parked = ['legacy'];
    const { bindingService } = bindingsAnswering((id) => (id === 'legacy' ? {} : TIMED_OUT));
    // A failover respawn excludes the account it is leaving, which skips the wait-for-reset fallback.
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation', exclude: ['max-c'] });
    expect(outcome).toMatchObject({ ok: false, code: 'profile-not-bound-on-node' });
    expect(outcome.ok === false && outcome.detail).toContain("Couldn't check whether any Claude account is signed in");
  });

  it('gives the reason that stands anyway when the timed-out accounts could not run even if signed in', async () => {
    parked = ['legacy', 'max-b'];
    profiles = [profile('legacy', 0), profile('max-b', 1), profile('max-c', 2)];
    const { bindingService } = bindingsAnswering((id) => (id === 'max-b' ? TIMED_OUT : {}));
    // max-c is the account being left; max-b timed out but is at its limit, like legacy.
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'automation', exclude: ['max-c'] });
    expect(outcome).toMatchObject({ ok: false, code: 'all-profiles-parked' });
  });

  it('does not check again, or blame a busy computer, when the checks gave a definite answer', async () => {
    const { bindingService, forcedChecks } = bindingsAnswering((id) => (id === 'legacy'
      ? { state: 'unavailable', errorCode: 'config-dir-mismatch' }
      : { state: 'unauthenticated', errorCode: 'not-logged-in' }));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' });
    expect(outcome).toMatchObject({ ok: false, code: 'profile-unauthenticated' });
    expect(forcedChecks).toEqual([]);
  });

  it('asks for the accounts to be checked when none could be verified for a lasting reason', async () => {
    const { bindingService } = bindingsAnswering(() => ({ state: 'unavailable', errorCode: 'not-subscription-auth' }));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' });
    expect(outcome).toMatchObject({ ok: false, code: 'profile-not-bound-on-node' });
    expect(outcome.ok === false && outcome.detail).toBe(
      "Couldn't verify the sign-in of any enabled Claude account on this computer. Check the accounts in Settings → Accounts.",
    );
  });

  it('only checks again when a session is starting, not for a look-up', async () => {
    const { bindingService, forcedChecks } = bindingsAnswering(() => TIMED_OUT);
    const preview = await service({ bindingService }).preview({ provider: 'claude', origin: 'interactive' });
    expect(preview.outcome).toMatchObject({ ok: false, code: 'profile-not-bound-on-node' });
    expect(forcedChecks).toEqual([]);
  });

  it('makes no second check while some account is signed in', async () => {
    const { bindingService, forcedChecks } = bindingsAnswering((id) => (id === 'max-c' ? {} : TIMED_OUT));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'interactive' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-c' } });
    expect(forcedChecks).toEqual([]);
  });

  it('checks a chosen account once more when its check runs out of time', async () => {
    const { bindingService, forcedChecks } = bindingsAnswering((_id, forced) => (forced ? {} : TIMED_OUT));
    const routing = service({ bindingService });
    expect(await routing.admit(profiles[1]!, 'persisted', 'local', { recheckTimedOut: true })).toMatchObject({ ok: true });
    expect(forcedChecks).toEqual(['max-b']);
  });

  it('checks a session\'s own account again when it restarts', async () => {
    const { bindingService, forcedChecks } = bindingsAnswering((_id, forced) => (forced ? {} : TIMED_OUT));
    const outcome = await service({ bindingService }).resolveRouteForSpawn({ provider: 'claude', origin: 'interactive', persistedProfileId: 'max-b' });
    expect(outcome).toMatchObject({ ok: true, route: { profileId: 'max-b', source: 'persisted' } });
    expect(forcedChecks).toEqual(['max-b']);
  });

  it('tells a chosen account\'s timed-out check apart from a sign-in problem', async () => {
    const { bindingService } = bindingsAnswering(() => TIMED_OUT);
    const outcome = await service({ bindingService }).admit(profiles[1]!, 'persisted');
    expect(outcome).toMatchObject({ ok: false, code: 'profile-not-bound-on-node', profileId: 'max-b' });
    expect(outcome.ok === false && outcome.detail).toBe(
      "Couldn't check the Label max-b account's sign-in because the check didn't finish in time. This usually means the computer is busy, so try again in a moment.",
    );
  });
});
