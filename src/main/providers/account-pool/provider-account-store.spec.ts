import { describe, expect, it, vi } from 'vitest';
import type { ProviderAccountPools, ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import { defaultProviderAccountPools } from '../../../shared/types/provider-account.types';

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => {
    throw new Error('settings-manager must not be reached in this spec');
  },
}));

import {
  ProviderAccountStore,
  deriveProviderAccountProfileId,
  normalizePools,
  onProviderAccountsChanged,
} from './provider-account-store';

function legacy(provider: 'claude' | 'codex' | 'opencode'): ProviderAccountProfile {
  return {
    id: 'legacy',
    provider,
    label: `Existing ${provider} account`,
    expectedIdentity: null,
    expectedAccountKey: null,
    planLabel: null,
    priority: 0,
    enabled: true,
    automationPolicy: 'allow-routed',
    isLegacy: true,
    ...(provider === 'opencode' ? { region: 'ams' as const } : {}),
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeStore(initial: { profiles?: ProviderAccountProfile[]; pools?: ProviderAccountPools } = {}) {
  const state = {
    profiles: initial.profiles ?? [legacy('claude'), legacy('codex')],
    pools: initial.pools ?? defaultProviderAccountPools(),
  };
  let suffix = 0;
  const store = new ProviderAccountStore({
    read: () => ({ profiles: [...state.profiles], pools: state.pools }),
    write: (update) => {
      if (update.profiles) state.profiles = update.profiles;
      if (update.pools) state.pools = update.pools;
    },
    now: () => 5000,
    randomSuffix: () => `s${(suffix += 1)}`,
  });
  return { store, state };
}

describe('deriveProviderAccountProfileId', () => {
  it('slugifies the label and always appends a suffix so homes are never reused', () => {
    expect(deriveProviderAccountProfileId('Max A!', [], () => 'ab12')).toBe('max-a-ab12');
    expect(deriveProviderAccountProfileId('Legacy', [], () => 'ab12')).toBe('account-ab12');
    expect(deriveProviderAccountProfileId('???', [], () => 'ab12')).toBe('account-ab12');
    // A given stem replaces the label's. A label cannot imitate one with two hyphens together.
    expect(deriveProviderAccountProfileId('Max A', [], () => 'ab12', 'reserved--')).toBe('reserved--ab12');
    expect(deriveProviderAccountProfileId('Reserved -- x', [], () => 'ab12')).toBe('reserved-x-ab12');
  });

  it('retries on a collision', () => {
    const suffixes = ['aa', 'bb'];
    expect(deriveProviderAccountProfileId('max', ['max-aa'], () => suffixes.shift()!)).toBe('max-bb');
  });
});

describe('ProviderAccountStore', () => {
  it('creates a profile after the legacy one, disabled until ownership is acknowledged', () => {
    const { store } = makeStore();
    const profile = store.createProfile({ provider: 'claude', label: 'Max B' });
    expect(profile).toMatchObject({ id: 'max-b-s1', priority: 1, enabled: false, isLegacy: false });
    expect(store.hasNonLegacyProfiles('claude')).toBe(true);
    expect(store.hasNonLegacyProfiles('codex')).toBe(false);
  });

  it('records an expected identity at creation for Codex only', () => {
    const { store } = makeStore();
    expect(store.createProfile({ provider: 'codex', label: 'Pro B', expectedIdentity: ' a@example.invalid ' }).expectedIdentity).toBe('a@example.invalid');
    expect(store.createProfile({ provider: 'codex', label: 'Pro C' }).expectedIdentity).toBeNull();
    expect(() => store.createProfile({ provider: 'claude', label: 'Max B', expectedIdentity: 'a@example.invalid' })).toThrow(/Codex accounts only/);
  });

  it('refuses to enable a second account before acknowledgement, then allows it', () => {
    const { store } = makeStore();
    const profile = store.createProfile({ provider: 'claude', label: 'Max B' });
    expect(() => store.updateProfile('claude', profile.id, { enabled: true })).toThrow(/personally pay/);
    const policy = store.acknowledgeOwnership('claude');
    expect(policy.acknowledgedOwnershipAt).toBe(5000);
    expect(policy.failoverMode).toBe('automatic');
    expect(store.updateProfile('claude', profile.id, { enabled: true }).enabled).toBe(true);
  });

  it('gives and withdraws the standing sign-in approval, keeping the first date and signing nothing out', () => {
    const { store, state } = makeStore();
    const profile = store.createProfile({ provider: 'codex', label: 'Pro B' });
    expect(store.getProfile('codex', profile.id)?.signInApprovedAt).toBeUndefined();
    expect(store.updateProfile('codex', profile.id, { signInApproval: true }).signInApprovedAt).toBe(5000);
    expect(state.profiles.find((entry) => entry.id === profile.id)?.signInApprovedAt).toBe(5000);
    // Giving it again does not move the date.
    expect(store.updateProfile('codex', profile.id, { signInApproval: true, label: 'Pro B2' }).signInApprovedAt).toBe(5000);
    const withdrawn = store.updateProfile('codex', profile.id, { signInApproval: false });
    expect(withdrawn.signInApprovedAt).toBeUndefined();
    expect(store.getProfile('codex', profile.id)?.signInApprovedAt).toBeUndefined();
    expect(store.getProfile('codex', profile.id)).toMatchObject({ enabled: profile.enabled, label: 'Pro B2' });
  });

  it('saves and reads back the spare-usage switch for a pooled account and for the original sign-in', () => {
    const { store, state } = makeStore();
    const pooled = store.createProfile({ provider: 'codex', label: 'Pro B' });
    expect(store.updateProfile('codex', pooled.id, { useSpareUsage: true }).useSpareUsage).toBe(true);
    expect(store.getProfile('codex', pooled.id)?.useSpareUsage).toBe(true);
    expect(store.updateProfile('claude', 'legacy', { useSpareUsage: true }).useSpareUsage).toBe(true);
    expect(store.getProfile('claude', 'legacy')?.useSpareUsage).toBe(true);
    // The profile ids are shared across providers: the other provider's original sign-in is untouched.
    expect(state.profiles.find((entry) => entry.provider === 'codex' && entry.id === 'legacy')).not.toHaveProperty('useSpareUsage');
    // Other edits keep the switch.
    expect(store.updateProfile('codex', pooled.id, { label: 'Pro B2' }).useSpareUsage).toBe(true);
  });

  it('removes the spare-usage field when it is switched off instead of storing false', () => {
    const { store, state } = makeStore();
    store.updateProfile('claude', 'legacy', { useSpareUsage: true });
    const off = store.updateProfile('claude', 'legacy', { useSpareUsage: false });
    expect(off).not.toHaveProperty('useSpareUsage');
    expect(Object.keys(state.profiles.find((entry) => entry.provider === 'claude' && entry.id === 'legacy') ?? {})).not.toContain('useSpareUsage');
    expect(JSON.stringify(state.profiles)).not.toContain('useSpareUsage');
    // Switching off an account that never had it leaves no key either.
    expect(store.updateProfile('codex', 'legacy', { useSpareUsage: false })).not.toHaveProperty('useSpareUsage');
  });

  it('still saves any account when a stored record has no spare-usage field', () => {
    // A settings file written before the field existed: no record carries it.
    const { store, state } = makeStore();
    expect(state.profiles.some((entry) => 'useSpareUsage' in entry)).toBe(false);
    expect(() => store.updateProfile('claude', 'legacy', { label: 'Renamed' })).not.toThrow();
    expect(() => store.createProfile({ provider: 'claude', label: 'Max B' })).not.toThrow();
    expect(store.getProfile('claude', 'legacy')?.label).toBe('Renamed');
  });

  it('records a minted one-year token\'s dates, starts it switched off and keeps the switch across a re-mint', () => {
    const { store } = makeStore();
    const profile = store.createProfile({ provider: 'claude', label: 'Max B' });
    expect(() => store.updateProfile('claude', profile.id, { claudeTokenSwitchedOver: true })).toThrow(/no one-year token yet/);
    expect(store.recordClaudeToken(profile.id, { mintedAt: 10, expiresAt: 20 }).claudeToken).toEqual({ mintedAt: 10, expiresAt: 20, switchedOver: false });
    expect(store.updateProfile('claude', profile.id, { claudeTokenSwitchedOver: true }).claudeToken).toEqual({ mintedAt: 10, expiresAt: 20, switchedOver: true });
    expect(store.recordClaudeToken(profile.id, { mintedAt: 30, expiresAt: 40 }).claudeToken).toEqual({ mintedAt: 30, expiresAt: 40, switchedOver: true });
    expect(store.updateProfile('claude', profile.id, { claudeTokenSwitchedOver: false }).claudeToken?.switchedOver).toBe(false);
  });

  it('keeps one-year tokens to named Claude accounts', () => {
    const { store } = makeStore();
    const codex = store.createProfile({ provider: 'codex', label: 'Pro B' });
    expect(() => store.updateProfile('codex', codex.id, { claudeTokenSwitchedOver: true })).toThrow(/named Claude account/);
    expect(() => store.recordClaudeToken('legacy', { mintedAt: 1, expiresAt: 2 })).toThrow(/named Claude account/);
  });

  it('keeps an explicit off mode when ownership is acknowledged', () => {
    const { store } = makeStore();
    store.setPoolPolicy('codex', { failoverMode: 'off' });
    expect(store.acknowledgeOwnership('codex').failoverMode).toBe('off');
  });

  it('never leaves a provider with no enabled account', () => {
    const { store } = makeStore();
    expect(() => store.updateProfile('claude', 'legacy', { enabled: false })).toThrow(/must stay enabled/);
  });

  it('reorders priorities and validates the full list', () => {
    const { store } = makeStore();
    const b = store.createProfile({ provider: 'claude', label: 'Max B' });
    expect(() => store.setPriorityOrder('claude', [b.id])).toThrow(/exactly once/);
    const ordered = store.setPriorityOrder('claude', [b.id, 'legacy']);
    expect(ordered.map((profile) => [profile.id, profile.priority])).toEqual([[b.id, 0], ['legacy', 1]]);
  });

  it('refuses to remove an account in use', () => {
    const { store, state } = makeStore();
    const b = store.createProfile({ provider: 'codex', label: 'Pro B' });
    expect(() => store.removeProfile('codex', b.id, [b.id])).toThrow(/in use/);
    store.removeProfile('codex', b.id);
    expect(state.profiles.some((profile) => profile.id === b.id)).toBe(false);
  });

  it('removes the existing sign-in once another account is on, with the same guards as any account', () => {
    const { store, state } = makeStore({ profiles: [legacy('claude'), legacy('codex'), legacy('opencode')] });
    store.acknowledgeOwnership('opencode');
    const b = store.createProfile({ provider: 'opencode', label: 'MiMo B', region: 'ams' });
    expect(b.enabled).toBe(true);
    expect(() => store.removeProfile('opencode', 'legacy', ['legacy'])).toThrow(/in use/);
    store.updateProfile('opencode', b.id, { enabled: false });
    expect(() => store.removeProfile('opencode', 'legacy')).toThrow(/must stay enabled/);
    store.updateProfile('opencode', b.id, { enabled: true });

    store.removeProfile('opencode', 'legacy');
    expect(store.listProfiles('opencode').map((profile) => profile.id)).toEqual([b.id]);
    expect(store.hasNonLegacyProfiles('opencode')).toBe(true);
    // Other providers keep their existing sign-in.
    expect(state.profiles.filter((profile) => profile.isLegacy).map((profile) => profile.provider)).toEqual(['claude', 'codex']);
  });

  it('adopts an observed identity', () => {
    const { store } = makeStore();
    const updated = store.adoptObservedIdentity('codex', 'legacy', { identity: 'me@example.com', accountKey: 'acct-1', planLabel: 'pro' });
    expect(updated).toMatchObject({ expectedIdentity: 'me@example.com', expectedAccountKey: 'acct-1', planLabel: 'pro' });
  });

  it('requires the Token Plan region for MiMo accounts and rejects Chrome profile paths', () => {
    const { store } = makeStore({ profiles: [legacy('claude'), legacy('codex'), legacy('opencode')] });
    expect(() => store.createProfile({ provider: 'opencode', label: 'MiMo B' })).toThrow(/region/);
    expect(() => store.createProfile({ provider: 'opencode', label: 'MiMo B', region: 'ams', chromeProfile: '../evil' }))
      .toThrow(/Chrome profile/);
    expect(() => store.createProfile({ provider: 'claude', label: 'Max B', region: 'ams' })).toThrow(/MiMo/);
    const profile = store.createProfile({ provider: 'opencode', label: 'MiMo B', region: 'sgp', chromeProfile: 'Profile 1' });
    expect(profile).toMatchObject({ provider: 'opencode', region: 'sgp', chromeProfile: 'Profile 1', priority: 1 });
    expect(store.getPoolPolicy('opencode').continuation).toBe('shared-store');
  });

  it('updates the MiMo Chrome profile on an existing account and removes its association', () => {
    const { store } = makeStore({ profiles: [legacy('opencode')] });
    const profile = store.createProfile({ provider: 'opencode', label: 'MiMo B', region: 'ams', chromeProfile: 'Default' });
    expect(store.updateProfile('opencode', profile.id, { chromeProfile: 'Profile 2' }).chromeProfile).toBe('Profile 2');
    // `null` removes the association; this added account then has no allowance reader.
    expect(store.updateProfile('opencode', profile.id, { chromeProfile: null }).chromeProfile).toBeUndefined();
  });

  it('rejects an invalid pool policy without persisting', () => {
    const { store, state } = makeStore();
    expect(() => store.setPoolPolicy('claude', { preemptive: { thresholdPct: 500 } })).toThrow(/invalid/);
    expect(state.pools.claude.preemptive.thresholdPct).toBe(90);
  });

  it('notifies change listeners on every persisted mutation', () => {
    const { store } = makeStore();
    const listener = vi.fn();
    const unsubscribe = onProviderAccountsChanged(listener);
    store.createProfile({ provider: 'claude', label: 'Max B' });
    unsubscribe();
    store.createProfile({ provider: 'claude', label: 'Max C' });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('a live-test fixture in the account list', () => {
  const fixture: ProviderAccountProfile = {
    ...legacy('codex'), id: 'lt-codex-a', label: 'lt-codex-a', priority: 1, isLegacy: false, liveTestFixture: true,
  };

  it('is not a pool, and is not the account that must stay on', () => {
    const { store, state } = makeStore({ profiles: [legacy('codex'), fixture] });
    expect(store.hasNonLegacyProfiles('codex')).toBe(false);
    expect(() => store.updateProfile('codex', 'legacy', { enabled: false })).toThrow(/must stay enabled/);
    expect(() => store.removeProfile('codex', 'legacy')).toThrow(/must stay enabled/);
    store.removeProfile('codex', 'lt-codex-a');
    expect(state.profiles).toEqual([legacy('codex')]);
  });
});

describe('normalizePools', () => {
  it('fills missing providers and fields from the defaults', () => {
    const pools = normalizePools({ claude: { failoverMode: 'off' } as never });
    expect(pools.claude.failoverMode).toBe('off');
    expect(pools.claude.preemptive.thresholdPct).toBe(90);
    expect(pools.codex.failoverMode).toBe('ask');
    expect(pools.opencode.failoverMode).toBe('ask');
    expect(Object.keys(pools).sort()).toEqual(['claude', 'codex', 'opencode']);
  });
});
