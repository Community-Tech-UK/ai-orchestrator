/**
 * The expired-login notification against the real ProviderQuotaService: live-test fixture figures, and the marker
 * that clears them, are not readings, so they must not end an expired-login episode and let the same expiry be
 * announced a second time. Only the Electron and notification boundaries are mocked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  notify: vi.fn(),
  sendToRenderer: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

vi.mock('../../../notifications/notification-service', () => ({
  getNotificationService: () => ({ notify: harness.notify }),
}));

import { registerQuotaHandlers } from '../quota-handlers';
import { getProviderQuotaService } from '../../../core/system/provider-quota-service';
import type { ProviderQuotaSnapshot } from '../../../../shared/types/provider-quota.types';

const expired = (): ProviderQuotaSnapshot => ({
  provider: 'claude',
  takenAt: Date.now(),
  source: 'admin-api',
  ok: false,
  needsReauth: true,
  error: 'Claude sign-in expired',
  windows: [],
});

const fixture = (): ProviderQuotaSnapshot => ({
  provider: 'claude',
  takenAt: Date.now(),
  source: 'inferred',
  ok: true,
  windows: [{
    kind: 'rolling-window', id: 'claude.weekly', label: 'Weekly', unit: 'percent',
    used: 68, limit: 100, remaining: 32, resetsAt: null,
  }],
});

describe('quota reauth notification across a live-test fixture', () => {
  const svc = getProviderQuotaService();
  let reading: () => ProviderQuotaSnapshot;
  let probeCalls = 0;

  beforeEach(() => {
    svc._resetForTesting();
    harness.notify.mockReset();
    harness.sendToRenderer.mockReset();
    probeCalls = 0;
    reading = expired;
    svc.registerProbe({ provider: 'claude', probe: async () => { probeCalls++; return reading(); } });
    registerQuotaHandlers({ windowManager: { sendToRenderer: harness.sendToRenderer } as never });
  });

  afterEach(() => {
    svc._resetForTesting();
  });

  it('does not announce a login that stayed expired while the fixture was set and cleared', async () => {
    await svc.refresh('claude', null, { force: true });
    await svc.refresh('claude', null, { force: true });
    expect(harness.notify).toHaveBeenCalledTimes(1);

    svc.pinLiveTestSnapshot('claude', fixture());
    svc.releaseLiveTestSnapshot('claude');
    await vi.waitFor(() => expect(probeCalls).toBe(3));
    await vi.waitFor(() => expect(svc.getSnapshot('claude')?.needsReauth).toBe(true));

    expect(harness.notify).toHaveBeenCalledTimes(1);
    // The fixture and the cleared marker still reach the renderer.
    const pushed = harness.sendToRenderer.mock.calls.map(([, s]) => (s as ProviderQuotaSnapshot).error ?? 'ok');
    expect(pushed).toEqual(expect.arrayContaining(['ok', 'Live-test quota figures cleared']));
  });

  it('still announces a new expiry after the real login recovered following the fixture', async () => {
    await svc.refresh('claude', null, { force: true });
    svc.pinLiveTestSnapshot('claude', fixture());
    reading = () => ({ ...fixture(), source: 'admin-api' });
    svc.releaseLiveTestSnapshot('claude');
    await vi.waitFor(() => expect(svc.getSnapshot('claude')?.windows[0]?.used).toBe(68));
    expect(harness.notify).toHaveBeenCalledTimes(1);

    reading = expired;
    await svc.refresh('claude', null, { force: true });
    expect(harness.notify).toHaveBeenCalledTimes(2);
  });
});
