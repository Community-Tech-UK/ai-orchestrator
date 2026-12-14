import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';

type Result = { success: boolean; data?: { pinned: boolean; windows: { id: string; used: number; resetsAt: number | null }[] }; error?: { code: string; message: string } };
type Handler = (event: unknown, payload: unknown) => Promise<Result>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ on: false }));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => liveTest.on }));

import { getProviderQuotaService } from '../../core/system/provider-quota-service';
import { registerLiveTestQuotaSnapshotHandlers } from './live-test-quota-snapshot-handlers';

const HOUR = 60 * 60 * 1000;
const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_QUOTA_SNAPSHOT)!(null, payload);
const spentFable = () => ({
  action: 'set',
  usage: {
    seven_day: { utilization: 68, resets_at: new Date(Date.now() + 30 * HOUR).toISOString() },
    limits: [{ kind: 'weekly_scoped', percent: 100, resets_at: new Date(Date.now() + 50 * HOUR).toISOString(), scope: { model: { display_name: 'Fable' } } }],
  },
});

describe('live-test quota snapshot handler', () => {
  beforeEach(() => {
    handlers.clear();
    liveTest.on = true;
    getProviderQuotaService()._resetForTesting();
  });
  afterEach(() => getProviderQuotaService()._resetForTesting());

  it('registers nothing in an ordinary app, and the quota service is untouched', () => {
    liveTest.on = false;
    registerLiveTestQuotaSnapshotHandlers();
    expect(handlers.size).toBe(0);
    expect(getProviderQuotaService().isLiveTestPinned('claude')).toBe(false);
  });

  it('holds all-models below 100% and one model at 100%, readable through the quota service and status', async () => {
    registerLiveTestQuotaSnapshotHandlers();
    const set = await call(spentFable());
    expect(set).toMatchObject({ success: true, data: { pinned: true } });
    expect(set.data!.windows.map(w => [w.id, w.used])).toEqual([['claude.weekly', 68], ['claude.weekly-fable', 100]]);

    const quota = getProviderQuotaService();
    expect(quota.getSnapshot('claude')?.windows.map(w => w.used)).toEqual([68, 100]);
    // A session's own telemetry cannot undo it.
    quota.ingestFromAdapter('claude', { provider: 'claude', ok: true, windows: [] });
    expect(quota.getSnapshot('claude')?.windows).toHaveLength(2);
    expect(await call({ action: 'status' })).toMatchObject({ success: true, data: { pinned: true } });
  });

  it('clears the figures and lets the service write again', async () => {
    registerLiveTestQuotaSnapshotHandlers();
    await call(spentFable());
    const cleared = await call({ action: 'clear' });
    expect(cleared).toMatchObject({ success: true, data: { pinned: false } });
    expect(cleared.data!.windows.find(w => w.id === 'claude.weekly-fable')).toBeUndefined();
    const quota = getProviderQuotaService();
    quota.ingestFromAdapter('claude', { provider: 'claude', ok: true, windows: [] });
    expect(quota.isLiveTestPinned('claude')).toBe(false);
  });

  it('status and clear with nothing set change nothing', async () => {
    registerLiveTestQuotaSnapshotHandlers();
    expect(await call({ action: 'status' })).toMatchObject({ success: true, data: { pinned: false, windows: [] } });
    expect(await call({ action: 'clear' })).toMatchObject({ success: true, data: { pinned: false, windows: [] } });
  });

  it('refuses a reset outside the next 8 days and pins nothing', async () => {
    registerLiveTestQuotaSnapshotHandlers();
    const past = { action: 'set', usage: { seven_day: { utilization: 5, resets_at: new Date(Date.now() - HOUR).toISOString() } } };
    expect(await call(past)).toMatchObject({ success: false, error: { code: 'LIVE_TEST_QUOTA_SNAPSHOT_REFUSED' } });
    expect(getProviderQuotaService().isLiveTestPinned('claude')).toBe(false);
  });

  it('refuses two figures for the same model and keeps the pinned snapshot it would have replaced', async () => {
    registerLiveTestQuotaSnapshotHandlers();
    await call(spentFable());
    const conflicting = {
      action: 'set',
      usage: {
        seven_day: { utilization: 68 },
        seven_day_opus: { utilization: 10 },
        limits: [{ kind: 'weekly_scoped', percent: 100, resets_at: new Date(Date.now() + 50 * HOUR).toISOString(), scope: { model: { display_name: 'Opus' } } }],
      },
    };
    expect(await call(conflicting)).toMatchObject({ success: false, error: { code: 'LIVE_TEST_QUOTA_SNAPSHOT_REFUSED', message: expect.stringMatching(/same weekly allowance/) } });
    const windows = getProviderQuotaService().getSnapshot('claude')?.windows.map(w => [w.id, w.used]);
    expect(windows).toEqual([['claude.weekly', 68], ['claude.weekly-fable', 100]]);
  });

  it.each([
    ['another provider', { action: 'set', provider: 'codex', usage: { seven_day: { utilization: 5 } } }],
    ['an account id', { action: 'set', accountProfileId: 'acct', usage: { seven_day: { utilization: 5 } } }],
    ['a credits bucket', { action: 'set', usage: { seven_day: { utilization: 5 }, extra_usage: { is_enabled: true } } }],
    ['a percent above 100', { action: 'set', usage: { seven_day: { utilization: 150 } } }],
    ['no windows', { action: 'set', usage: {} }],
    ['an empty list of limits', { action: 'set', usage: { limits: [] } }],
    ['no usage', { action: 'set' }],
    ['an unknown action', { action: 'inject', usage: { seven_day: { utilization: 5 } } }],
    ['usage on clear', { action: 'clear', usage: { seven_day: { utilization: 5 } } }],
    ['no payload', undefined],
  ])('refuses a payload with %s and changes nothing', async (_name, payload) => {
    registerLiveTestQuotaSnapshotHandlers();
    const response = await call(payload);
    expect(response).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    expect(getProviderQuotaService().isLiveTestPinned('claude')).toBe(false);
    expect(getProviderQuotaService().getSnapshot('claude')).toBeNull();
  });

  it('keeps a pinned snapshot when a later set carries only an empty list of limits', async () => {
    registerLiveTestQuotaSnapshotHandlers();
    await call(spentFable());
    expect(await call({ action: 'set', usage: { limits: [] } })).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    expect(getProviderQuotaService().getSnapshot('claude')?.windows.map(w => w.used)).toEqual([68, 100]);
  });

  it('does nothing for an untrusted sender', async () => {
    const ensureTrustedSender = vi.fn(() => ({ success: false, error: { code: 'UNTRUSTED', message: 'no', timestamp: 0 } }));
    registerLiveTestQuotaSnapshotHandlers({ ensureTrustedSender });
    expect((await call(spentFable())).error?.code).toBe('UNTRUSTED');
    expect(getProviderQuotaService().isLiveTestPinned('claude')).toBe(false);
  });
});
