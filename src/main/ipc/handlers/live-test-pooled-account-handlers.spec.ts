import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import { defaultProviderAccountPools, type ProviderAccountProfile } from '../../../shared/types/provider-account.types';

type Result = { success: boolean; data?: { standIn: boolean; profileId?: string; accounts: { profileId: string; pinned: boolean; windows: { id: string; used: number }[] }[] }; error?: { code: string; message: string } };
type Handler = (event: unknown, payload: unknown) => Promise<Result>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ running: true, standIn: null as string | null, unsafe: null as string | null, dataPath: '' }));
const state = vi.hoisted(() => ({ profiles: [] as unknown[] }));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => { throw new Error('settings-manager must not be reached in this spec'); },
}));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.running,
  harnessLiveTestDataPath: () => (liveTest.running ? liveTest.dataPath : null),
  resolveLiveTestClaudeStandIn: () => {
    if (liveTest.unsafe) throw new Error(liveTest.unsafe);
    return liveTest.standIn;
  },
}));

import { getProviderQuotaService } from '../../core/system/provider-quota-service';
import { _resetLiveTestPooledAccountsForTesting } from '../../providers/account-pool/live-test-pooled-accounts';
import { _resetProviderAccountStoreForTesting, ProviderAccountStore } from '../../providers/account-pool/provider-account-store';
import { registerLiveTestPooledAccountHandlers } from './live-test-pooled-account-handlers';

const HOUR = 60 * 60 * 1000;
const STAND_IN_PATH = '/tmp/aio-lt-x/live-test-overrides/claude';
const LEGACY: ProviderAccountProfile = {
  id: 'legacy', provider: 'claude', label: 'Original', expectedIdentity: null, expectedAccountKey: null, planLabel: null,
  priority: 0, enabled: true, automationPolicy: 'allow-routed', isLegacy: true, createdAt: 1, updatedAt: 1,
};
const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_POOLED_ACCOUNT)!(null, payload);
const inWindow = () => ({ seven_day: { utilization: 10, resets_at: new Date(Date.now() + 20 * HOUR).toISOString() } });

describe('live-test pooled account handler', () => {
  beforeEach(() => {
    handlers.clear();
    liveTest.running = true;
    liveTest.standIn = STAND_IN_PATH;
    liveTest.unsafe = null;
    liveTest.dataPath = mkdtempSync(join(tmpdir(), 'aio-lt-pooled-'));
    state.profiles = [LEGACY];
    let suffix = 0;
    _resetProviderAccountStoreForTesting(new ProviderAccountStore({
      read: () => ({ profiles: [...state.profiles] as ProviderAccountProfile[], pools: defaultProviderAccountPools() }),
      write: (update) => { if (update.profiles) state.profiles = update.profiles; },
      now: () => 5000,
      randomSuffix: () => `s${(suffix += 1)}`,
    }));
    _resetLiveTestPooledAccountsForTesting();
    getProviderQuotaService()._resetForTesting();
  });
  afterEach(() => {
    _resetLiveTestPooledAccountsForTesting();
    _resetProviderAccountStoreForTesting();
    getProviderQuotaService()._resetForTesting();
    rmSync(liveTest.dataPath, { recursive: true, force: true });
  });

  it('registers nothing in an ordinary app', () => {
    liveTest.running = false;
    registerLiveTestPooledAccountHandlers();
    expect(handlers.size).toBe(0);
    expect(state.profiles).toEqual([LEGACY]);
  });

  it('makes two accounts, gives one figures, and reads them back; the original is untouched', async () => {
    registerLiveTestPooledAccountHandlers();
    const a = (await call({ action: 'create', label: 'Pool A' })).data!.profileId!;
    const b = (await call({ action: 'create', label: 'Pool B' })).data!.profileId!;
    const set = await call({ action: 'set-usage', profileId: a, usage: inWindow() });
    expect(set).toMatchObject({ success: true, data: { standIn: true } });
    const status = (await call({ action: 'status' })).data!;
    expect(status.accounts.map((acc) => [acc.profileId, acc.pinned, acc.windows.map((w) => w.used)])).toEqual([
      [a, true, [10]], [b, false, []],
    ]);
    expect(getProviderQuotaService().getSnapshot('claude')).toBeNull();
    expect(state.profiles).toHaveLength(3);
  });

  it('refuses the original, an unknown id and a removal of either, with LIVE_TEST_POOLED_ACCOUNT_REFUSED', async () => {
    registerLiveTestPooledAccountHandlers();
    for (const profileId of ['legacy', 'not-mine']) {
      expect(await call({ action: 'set-usage', profileId, usage: inWindow() })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_POOLED_ACCOUNT_REFUSED' } });
      expect(await call({ action: 'remove', profileId })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_POOLED_ACCOUNT_REFUSED' } });
    }
    expect(getProviderQuotaService().isLiveTestPinned('claude', 'legacy')).toBe(false);
    expect(state.profiles).toEqual([LEGACY]);
  });

  it('refuses without the stand-in, a fourth account and a reset outside 8 days', async () => {
    registerLiveTestPooledAccountHandlers();
    liveTest.standIn = null;
    expect(await call({ action: 'create', label: 'Pool A' })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_POOLED_ACCOUNT_REFUSED' } });
    liveTest.standIn = STAND_IN_PATH;
    const ids: string[] = [];
    for (const label of ['A', 'B', 'C']) ids.push((await call({ action: 'create', label })).data!.profileId!);
    expect(await call({ action: 'create', label: 'D' })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_POOLED_ACCOUNT_REFUSED' } });
    const past = { seven_day: { utilization: 5, resets_at: new Date(Date.now() - HOUR).toISOString() } };
    expect(await call({ action: 'set-usage', profileId: ids[0], usage: past })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_POOLED_ACCOUNT_REFUSED' } });
    expect(getProviderQuotaService().isLiveTestPinned('claude', ids[0])).toBe(false);
  });

  it.each([
    ['another provider', { action: 'create', label: 'A', provider: 'codex' }],
    ['no label', { action: 'create' }],
    ['an empty label', { action: 'create', label: '  ' }],
    ['no usage', { action: 'set-usage', profileId: 'x' }],
    ['a profile id on status', { action: 'status', profileId: 'x' }],
    ['an unknown action', { action: 'enable', profileId: 'x' }],
    ['no payload', undefined],
  ])('refuses a payload with %s as LIVE_TEST_POOLED_ACCOUNT_REFUSED and changes nothing', async (_name, payload) => {
    registerLiveTestPooledAccountHandlers();
    expect(await call(payload)).toMatchObject({ success: false, error: { code: 'LIVE_TEST_POOLED_ACCOUNT_REFUSED' } });
    expect(state.profiles).toEqual([LEGACY]);
  });

  it('remove drops the account and its figures', async () => {
    registerLiveTestPooledAccountHandlers();
    const id = (await call({ action: 'create', label: 'Pool A' })).data!.profileId!;
    await call({ action: 'set-usage', profileId: id, usage: inWindow() });
    expect(await call({ action: 'remove', profileId: id })).toMatchObject({ success: true, data: { accounts: [] } });
    expect(getProviderQuotaService().getSnapshot('claude', id)).toBeNull();
    expect(state.profiles).toEqual([LEGACY]);
  });

  it('a removal that was saved is reported as done even when the stand-in has since become unsafe', async () => {
    registerLiveTestPooledAccountHandlers();
    const id = (await call({ action: 'create', label: 'Pool A' })).data!.profileId!;
    liveTest.unsafe = 'Live-test Claude stand-in must be a plain file with no other name, owned by this user and not writable by others';
    expect(await call({ action: 'remove', profileId: id })).toMatchObject({
      success: true, data: { standIn: false, standInProblem: liveTest.unsafe, accounts: [] },
    });
    expect(state.profiles).toEqual([LEGACY]);
  });

  it('leaves alone an account with the stand-in mark that it did not make, across a new registration', async () => {
    registerLiveTestPooledAccountHandlers();
    const mine = (await call({ action: 'create', label: 'Mine' })).data!.profileId!;
    const forged = { ...LEGACY, id: 'livetest-stand-in--forged', label: 'Forged', isLegacy: false, enabled: false, priority: 5 };
    state.profiles = [...state.profiles, forged];
    _resetLiveTestPooledAccountsForTesting();
    registerLiveTestPooledAccountHandlers();
    expect(await call({ action: 'set-usage', profileId: forged.id, usage: inWindow() })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_POOLED_ACCOUNT_REFUSED' } });
    expect(await call({ action: 'remove', profileId: forged.id })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_POOLED_ACCOUNT_REFUSED' } });
    expect((await call({ action: 'status' })).data!.accounts.map((a) => a.profileId)).toEqual([mine]);
    expect(state.profiles).toContainEqual(forged);
  });

  it('does nothing for an untrusted sender', async () => {
    const ensureTrustedSender = vi.fn(() => ({ success: false, error: { code: 'UNTRUSTED', message: 'no', timestamp: 0 } }));
    registerLiveTestPooledAccountHandlers({ ensureTrustedSender });
    expect((await call({ action: 'create', label: 'Pool A' })).error?.code).toBe('UNTRUSTED');
    expect(state.profiles).toEqual([LEGACY]);
  });
});
