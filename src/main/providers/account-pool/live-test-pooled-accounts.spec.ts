import { IPC_CHANNELS } from '@contracts/channels';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultProviderAccountPools, type ProviderAccountProfile } from '../../../shared/types/provider-account.types';

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => { throw new Error('settings-manager must not be reached in this spec'); },
}));

import type { ProviderQuotaSnapshot } from '../../../shared/types/provider-quota.types';
import { getProviderQuotaService } from '../../core/system/provider-quota-service';
import { validateRendererEventPayload } from '../../event-bus/renderer-event-validation';
import { decideSpareUsage, readSpareUsageWindows } from '../../spare-usage/spare-usage-decision';
import {
  LIVE_TEST_RESTAMP_INTERVAL_MS,
  MAX_LIVE_TEST_POOLED_ACCOUNTS,
  LiveTestPooledAccountRefusal,
  LiveTestPooledAccounts,
  NOT_OWNED_REASON,
  NO_STAND_IN_REASON,
} from './live-test-pooled-accounts';
import { LIVE_TEST_STAND_IN_ID_STEM } from './live-test-stand-in-accounts';
import type { LiveTestStandInRecord } from './live-test-stand-in-record';
import { ProviderAccountStore } from './provider-account-store';

const HOUR = 60 * 60 * 1000;
const LEGACY: ProviderAccountProfile = {
  id: 'legacy', provider: 'claude', label: 'Original', expectedIdentity: null, expectedAccountKey: null, planLabel: null,
  priority: 0, enabled: true, automationPolicy: 'allow-routed', isLegacy: true, createdAt: 1, updatedAt: 1,
};
const inWindow = () => ({ seven_day: { utilization: 10, resets_at: new Date(Date.now() + 20 * HOUR).toISOString() } });

let standIn: string | null;
let inUse: string[];
let timers: { handler: () => void; cleared: boolean }[];

function makeStore() {
  const state = { profiles: [LEGACY] as ProviderAccountProfile[], pools: defaultProviderAccountPools() };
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

const made: LiveTestPooledAccounts[] = [];

/** The record of the accounts the control made, as the copy's file would hold it. */
function makeRecord(initial: string[] = []) {
  const saved = { ids: [...initial] };
  return { saved, load: () => [...saved.ids], save: (ids: readonly string[]) => { saved.ids = [...ids]; } };
}

function makeAccounts(store: ProviderAccountStore, invalidateBinding = vi.fn(), record: LiveTestStandInRecord = makeRecord()) {
  const accounts = new LiveTestPooledAccounts({
    store,
    record,
    quota: getProviderQuotaService(),
    standIn: () => standIn,
    profilesInUse: () => inUse,
    invalidateBinding,
    setInterval: ((handler: () => void) => {
      const timer = { handler, cleared: false, unref: () => timer };
      timers.push(timer);
      return timer as unknown as ReturnType<typeof setInterval>;
    }) as never,
    clearInterval: ((timer: { cleared: boolean }) => { timer.cleared = true; }) as never,
  });
  made.push(accounts);
  return accounts;
}

/** What a view that caches quota events is told, from now on. */
function published(): ProviderQuotaSnapshot[] {
  const events: ProviderQuotaSnapshot[] = [];
  getProviderQuotaService().on('quota-updated', (snapshot: ProviderQuotaSnapshot) => events.push(snapshot));
  return events;
}

beforeEach(() => {
  standIn = '/tmp/aio-lt-x/live-test-overrides/claude';
  inUse = [];
  timers = [];
  getProviderQuotaService()._resetForTesting();
});
afterEach(() => {
  for (const accounts of made.splice(0)) accounts.dispose();
  getProviderQuotaService()._resetForTesting();
});

describe('LiveTestPooledAccounts', () => {
  it('refuses to make or feed an account while no Claude stand-in is installed', () => {
    const { store, state } = makeStore();
    const accounts = makeAccounts(store);
    standIn = null;
    expect(() => accounts.create('Pool A')).toThrow(NO_STAND_IN_REASON);
    expect(state.profiles).toEqual([LEGACY]);
    standIn = '/tmp/aio-lt-x/live-test-overrides/claude';
    const { profileId } = accounts.create('Pool A');
    standIn = null;
    expect(() => accounts.setUsage(profileId, inWindow())).toThrow(NO_STAND_IN_REASON);
    expect(getProviderQuotaService().isLiveTestPinned('claude', profileId)).toBe(false);
  });

  it('makes a non-legacy routed Claude account, marked as a stand-in by its saved ID, and reports it', () => {
    const { store, state } = makeStore();
    const accounts = makeAccounts(store);
    const created = accounts.create('Pool A');
    expect(state.profiles.find((p) => p.id === created.profileId)).toMatchObject({
      provider: 'claude', isLegacy: false, automationPolicy: 'allow-routed',
    });
    expect(created.profileId.startsWith(LIVE_TEST_STAND_IN_ID_STEM)).toBe(true);
    expect(accounts.status()).toMatchObject({ standIn: true, accounts: [{ profileId: created.profileId, label: 'Pool A', pinned: false, windows: [] }] });
  });

  it('refuses a fourth account', () => {
    const { store } = makeStore();
    const accounts = makeAccounts(store);
    for (let i = 0; i < MAX_LIVE_TEST_POOLED_ACCOUNTS; i += 1) accounts.create(`Pool ${i}`);
    expect(() => accounts.create('One too many')).toThrow(LiveTestPooledAccountRefusal);
    expect(accounts.status().accounts).toHaveLength(MAX_LIVE_TEST_POOLED_ACCOUNTS);
  });

  it('passes a failed settings write through as a failure, not as a refusal', () => {
    const writeFailure = new Error('EACCES: the settings file could not be written');
    const failing = new ProviderAccountStore({
      read: () => ({ profiles: [LEGACY], pools: defaultProviderAccountPools() }),
      write: () => { throw writeFailure; },
      now: () => 5000,
      randomSuffix: () => 's1',
    });
    const accounts = makeAccounts(failing);
    expect(() => accounts.create('Pool A')).toThrow(writeFailure);
    expect(() => accounts.create('Pool A')).not.toThrow(LiveTestPooledAccountRefusal);
    const { store } = makeStore();
    const record = makeRecord();
    const { profileId } = makeAccounts(store, vi.fn(), record).create('Pool B');
    const brokenRemove = makeAccounts(new ProviderAccountStore({
      read: () => ({ profiles: store.listProfiles(), pools: store.getPools() }),
      write: () => { throw writeFailure; },
    }), vi.fn(), record);
    expect(() => brokenRemove.remove(profileId)).toThrow(writeFailure);
    expect(() => brokenRemove.remove(profileId)).not.toThrow(LiveTestPooledAccountRefusal);
  });

  it('acts only on accounts it made: the original, a real account and unknown ids are refused and untouched', () => {
    const { store, state } = makeStore();
    const accounts = makeAccounts(store);
    // Made with the pool's own control, even with a label that imitates the mark.
    const real = store.createProfile({ provider: 'claude', label: 'Livetest stand-in' }).id;
    const before = [...state.profiles];
    for (const id of ['legacy', real, `${LIVE_TEST_STAND_IN_ID_STEM}gone`]) {
      expect(() => accounts.setUsage(id, inWindow())).toThrow(NOT_OWNED_REASON);
      expect(() => accounts.remove(id)).toThrow(NOT_OWNED_REASON);
      expect(getProviderQuotaService().isLiveTestPinned('claude', id)).toBe(false);
    }
    expect(accounts.status().accounts).toEqual([]);
    expect(state.profiles).toEqual(before);
  });

  it('leaves alone an account carrying the stand-in mark that another route saved', () => {
    const { store, state } = makeStore();
    const accounts = makeAccounts(store);
    const mine = accounts.create('Mine').profileId;
    // A whole-list settings write (the privileged command, the general settings write, an import) can save any ID.
    const forged: ProviderAccountProfile = {
      ...LEGACY, id: `${LIVE_TEST_STAND_IN_ID_STEM}forged`, label: 'Forged', isLegacy: false, enabled: false, priority: 5,
    };
    state.profiles = [...state.profiles, forged];
    expect(() => accounts.setUsage(forged.id, inWindow())).toThrow(NOT_OWNED_REASON);
    expect(() => accounts.remove(forged.id)).toThrow(NOT_OWNED_REASON);
    expect(getProviderQuotaService().isLiveTestPinned('claude', forged.id)).toBe(false);
    expect(state.profiles.some((p) => p.id === forged.id)).toBe(true);
    expect(accounts.status().accounts.map((a) => a.profileId)).toEqual([mine]);
    // Nor does it count toward the cap of accounts this control made.
    accounts.create('Second');
    accounts.create('Third');
    expect(accounts.status().accounts).toHaveLength(MAX_LIVE_TEST_POOLED_ACCOUNTS);
  });

  it('a removed account leaves the record, so the same ID saved again later is not taken as its own', () => {
    const { store, state } = makeStore();
    const record = makeRecord();
    const accounts = makeAccounts(store, vi.fn(), record);
    const viaPool = accounts.create('Via pool').profileId;
    const viaHere = accounts.create('Via here').profileId;
    const removed = state.profiles.find((p) => p.id === viaPool)!;
    store.removeProfile('claude', viaPool);
    accounts.remove(viaHere);
    expect(record.saved.ids).toEqual([]);
    state.profiles = [...state.profiles, removed];
    expect(() => accounts.setUsage(viaPool, inWindow())).toThrow(NOT_OWNED_REASON);
  });

  it('when the record cannot be written, a new account is taken back out and the failure passes through', () => {
    const { store, state } = makeStore();
    const writeFailure = new Error('EACCES: the record could not be written');
    const accounts = makeAccounts(store, vi.fn(), { load: () => [], save: () => { throw writeFailure; } });
    expect(() => accounts.create('Pool A')).toThrow(writeFailure);
    expect(state.profiles).toEqual([LEGACY]);
  });

  it('status after a change reports a stand-in that is present but unsafe instead of failing', () => {
    const { store, state } = makeStore();
    const unsafe = 'Live-test Claude stand-in must be a plain file with no other name, owned by this user and not writable by others';
    let standInUnsafe = false;
    const accounts = new LiveTestPooledAccounts({
      store, record: makeRecord(), quota: getProviderQuotaService(), profilesInUse: () => [], invalidateBinding: vi.fn(),
      standIn: () => { if (standInUnsafe) throw new Error(unsafe); return standIn; },
    });
    made.push(accounts);
    const { profileId } = accounts.create('Pool A');
    standInUnsafe = true;
    accounts.remove(profileId);
    expect(state.profiles).toEqual([LEGACY]);
    expect(accounts.status()).toEqual({ standIn: false, standInProblem: unsafe, accounts: [] });
  });

  it('pins the figures for that account only and re-stamps them so a 30-minute watch never sees them go stale', () => {
    const { store } = makeStore();
    const accounts = makeAccounts(store);
    const quota = getProviderQuotaService();
    const { profileId } = accounts.create('Pool A');
    const summary = accounts.setUsage(profileId, inWindow());
    expect(summary).toMatchObject({ pinned: true, windows: [{ id: 'claude.weekly', used: 10 }] });
    expect(quota.isLiveTestPinned('claude')).toBe(false);
    expect(quota.getSnapshot('claude')).toBeNull();

    const first = quota.getSnapshot('claude', profileId)!.takenAt;
    expect(timers).toHaveLength(1);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(first + LIVE_TEST_RESTAMP_INTERVAL_MS);
      timers[0].handler();
    } finally {
      vi.useRealTimers();
    }
    expect(quota.getSnapshot('claude', profileId)!.takenAt).toBeGreaterThanOrEqual(first + LIVE_TEST_RESTAMP_INTERVAL_MS);
    expect(quota.getSnapshot('claude', profileId)!.windows[0].used).toBe(10);
    // Adapter telemetry for the account cannot replace the held figures.
    quota.ingestFromAdapter('claude', { provider: 'claude', ok: true, windows: [] }, 'header', profileId);
    expect(quota.getSnapshot('claude', profileId)!.windows).toHaveLength(1);
  });

  it('giving figures again replaces the old timer', () => {
    const { store } = makeStore();
    const accounts = makeAccounts(store);
    const { profileId } = accounts.create('Pool A');
    accounts.setUsage(profileId, inWindow());
    accounts.setUsage(profileId, { seven_day: { utilization: 20, resets_at: new Date(Date.now() + 20 * HOUR).toISOString() } });
    expect(timers.map((t) => t.cleared)).toEqual([true, false]);
  });

  it('refuses a reset outside the next 8 days and pins nothing', () => {
    const { store } = makeStore();
    const accounts = makeAccounts(store);
    const { profileId } = accounts.create('Pool A');
    const past = { seven_day: { utilization: 5, resets_at: new Date(Date.now() - HOUR).toISOString() } };
    expect(() => accounts.setUsage(profileId, past)).toThrow(LiveTestPooledAccountRefusal);
    expect(getProviderQuotaService().isLiveTestPinned('claude', profileId)).toBe(false);
    expect(timers).toHaveLength(0);
  });

  it('remove unpins, drops the figures and timer, clears the cached sign-in and removes the account', () => {
    const { store, state } = makeStore();
    const invalidate = vi.fn();
    const accounts = makeAccounts(store, invalidate);
    const { profileId } = accounts.create('Pool A');
    accounts.setUsage(profileId, inWindow());
    accounts.remove(profileId);
    const quota = getProviderQuotaService();
    expect(quota.isLiveTestPinned('claude', profileId)).toBe(false);
    expect(quota.getSnapshot('claude', profileId)).toBeNull();
    expect(timers[0].cleared).toBe(true);
    expect(invalidate).toHaveBeenCalledWith(profileId);
    expect(state.profiles).toEqual([LEGACY]);
    expect(accounts.status().accounts).toEqual([]);
  });

  it('every push about a stand-in passes the strict check on its way to the screen', () => {
    const { store } = makeStore();
    const accounts = makeAccounts(store);
    const events = published();
    const { profileId } = accounts.create('Pool A');
    accounts.setUsage(profileId, inWindow());
    accounts.remove(profileId);
    expect(events).toHaveLength(2);
    for (const event of events) expect(validateRendererEventPayload(IPC_CHANNELS.QUOTA_UPDATED, event)).toBe(true);
  });

  it('remove tells cached views once that the account\'s figures are gone', () => {
    const { store } = makeStore();
    const accounts = makeAccounts(store);
    const { profileId } = accounts.create('Pool A');
    accounts.setUsage(profileId, inWindow());
    const events = published();
    accounts.remove(profileId);
    expect(events).toEqual([expect.objectContaining({ accountProfileId: profileId, accountRemoved: true, windows: [] })]);
  });

  it('remove is refused for an account a running session uses, and keeps the account and figures', () => {
    const { store } = makeStore();
    const accounts = makeAccounts(store);
    const { profileId } = accounts.create('Pool A');
    accounts.setUsage(profileId, inWindow());
    inUse = [profileId];
    expect(() => accounts.remove(profileId)).toThrow(LiveTestPooledAccountRefusal);
    expect(accounts.status().accounts.map((a) => a.profileId)).toEqual([profileId]);
    expect(getProviderQuotaService().isLiveTestPinned('claude', profileId)).toBe(true);
  });

  it('a new instance over the same saved accounts and record still owns them', () => {
    const { store } = makeStore();
    const record = makeRecord();
    const first = makeAccounts(store, vi.fn(), record);
    const kept = first.create('Kept').profileId;
    first.dispose();
    expect(record.saved.ids).toEqual([kept]);

    const second = makeAccounts(store, vi.fn(), record);
    expect(second.status().accounts.map((a) => a.profileId)).toEqual([kept]);
    expect(second.setUsage(kept, inWindow())).toMatchObject({ pinned: true });
    second.remove(kept);
    expect(second.status().accounts).toEqual([]);
  });

  it('the pool\'s own remove control drops the figures and timer and tells cached views, with no further call here', () => {
    const { store } = makeStore();
    const accounts = makeAccounts(store);
    const kept = accounts.create('Kept').profileId;
    const dropped = accounts.create('Dropped').profileId;
    accounts.setUsage(kept, inWindow());
    accounts.setUsage(dropped, inWindow());
    const events = published();
    store.removeProfile('claude', dropped);

    const quota = getProviderQuotaService();
    expect(quota.getAll().accountSnapshots?.map((snapshot) => snapshot.accountProfileId)).toEqual([kept]);
    expect(quota.isLiveTestPinned('claude', dropped)).toBe(false);
    expect(timers.map((timer) => timer.cleared)).toEqual([false, true]);
    expect(events).toEqual([expect.objectContaining({ accountProfileId: dropped, accountRemoved: true })]);
  });

  it('a reading the probe stored for a stand-in with no figures goes with the account too', () => {
    const { store } = makeStore();
    const accounts = makeAccounts(store);
    const quota = getProviderQuotaService();
    const { profileId } = accounts.create('Pool A');
    quota.ingestFromAdapter('claude', { provider: 'claude', ok: false, error: 'No credentials', windows: [] }, 'header', profileId);
    const events = published();
    store.removeProfile('claude', profileId);
    expect(quota.getSnapshot('claude', profileId)).toBeNull();
    expect(events).toEqual([expect.objectContaining({ accountProfileId: profileId, accountRemoved: true })]);
  });

  it('leaves a real account\'s reading to the pool when that account is removed', () => {
    const { store } = makeStore();
    makeAccounts(store);
    const quota = getProviderQuotaService();
    const real = store.createProfile({ provider: 'claude', label: 'Real' }).id;
    quota.ingestFromAdapter('claude', { provider: 'claude', ok: true, windows: [] }, 'header', real);
    store.removeProfile('claude', real);
    expect(quota.getSnapshot('claude', real)).not.toBeNull();
  });

  describe('spare-usage rules', () => {
    const NOW = Date.now();
    const decide = (lastUsedByUserAt: number | null, windows: ReturnType<typeof readSpareUsageWindows>) => decideSpareUsage({
      switchedOn: true, allowedForAutomaticWork: true, paidCreditsAllowed: false, windows,
      weeklyReadAt: NOW, lastUsedByUserAt, runningJobs: 0, otherAccountHasUsage: true,
    }, NOW);

    it('reads an in-window pinned pool account as free to start, in-use once a first message went to it, and the original unaffected', () => {
      const { store } = makeStore();
      const accounts = makeAccounts(store);
      const quota = getProviderQuotaService();
      const { profileId } = accounts.create('Pool A');
      accounts.setUsage(profileId, inWindow());

      const pooled = readSpareUsageWindows(quota.getSnapshot('claude', profileId), null);
      expect(pooled).not.toBeNull();
      expect(decide(null, pooled)).toMatchObject({ mayStart: true });
      expect(decide(NOW - 60_000, pooled)).toMatchObject({ mayStart: false, reason: 'in-use' });
      // The original sign-in has no reading of its own: nothing here gives it one.
      expect(readSpareUsageWindows(quota.getSnapshot('claude'), null)).toBeNull();
      expect(decide(null, readSpareUsageWindows(quota.getSnapshot('claude'), null))).toMatchObject({ mayStart: false, reason: 'no-reading' });
    });
  });
});
