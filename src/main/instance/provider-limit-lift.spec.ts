import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderQuotaSnapshot, ProviderQuotaWindow } from '../../shared/types/provider-quota.types';

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { ProviderQuotaService } from '../core/system/provider-quota-service';
import { attachAccountTelemetryBridge } from '../providers/account-pool/account-telemetry-bridge';
import { clearLimitLiftedSinceRecorded, snapshotShowsLimitLifted } from './provider-limit-lift';

function window(id: string, used: number): ProviderQuotaWindow {
  return { kind: 'rolling-window', id, label: id, unit: 'percent', used, limit: 100, remaining: 100 - used, resetsAt: null };
}

// ClaudeComTech, 13 Dec 2026: Fable spent, five-hour and the all-models week with room, so a complete usage reply
// gives no verdict for the account as a whole.
const windows = [window('claude.5h', 12), window('claude.weekly', 61), window('claude.weekly-fable', 100)];
const fableSpent: ProviderQuotaSnapshot = {
  provider: 'claude', takenAt: 2_000, source: 'admin-api', ok: true, windows,
  usageAccess: { ordinaryUsageAllowed: null, creditsAvailable: null },
};

function ledger(recordedAt: number) {
  return {
    getParkedSince: vi.fn(() => new Map([['comtech', recordedAt]])),
    clearActive: vi.fn(() => 1),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('clearLimitLiftedSinceRecorded', () => {
  it('clears an Opus limit once newer usage shows only Fable is spent', () => {
    const recorded = ledger(1_000);
    expect(clearLimitLiftedSinceRecorded({
      ledger: recorded, snapshot: fableSpent, provider: 'claude', model: 'opus', accountProfileId: 'comtech', allowCredits: false,
    })).toEqual({ cleared: 1, creditsOnly: false });
    expect(recorded.clearActive).toHaveBeenCalledWith({ provider: 'claude', model: 'opus', accountProfileId: 'comtech' });
  });

  // ClaudeComTech, 26 Dec 2026: an Ultra account at 4% of its week kept a two-day-old Opus limit, because the reading
  // had no 5-hour figure and so gave no verdict.
  it('clears an Opus limit on a plan with no 5-hour limit, also after a live update and while Fable is spent', () => {
    vi.useFakeTimers();
    const service = new ProviderQuotaService();
    const adapter = new EventEmitter();
    attachAccountTelemetryBridge(adapter, { provider: 'claude', profileId: 'comtech', source: 'default', executionNodeId: 'local' }, service);
    vi.setSystemTime(10_000);
    service.ingestFromAdapter('claude', {
      provider: 'claude', ok: true, windows: [window('claude.weekly', 4), window('claude.weekly-fable', 100)],
      noFiveHourLimit: true, usageAccess: { ordinaryUsageAllowed: null, creditsAvailable: null },
    }, 'admin-api', 'comtech');
    vi.setSystemTime(20_000);
    adapter.emit('rate-limit-telemetry', { rateLimitType: 'seven_day', utilization: 0.05 });

    expect(clearLimitLiftedSinceRecorded({
      ledger: ledger(5_000), snapshot: service.getSnapshot('claude', 'comtech'), provider: 'claude', model: 'opus', accountProfileId: 'comtech', allowCredits: false,
    })).toEqual({ cleared: 1, creditsOnly: false });
  });

  it('keeps a Fable limit, and every limit when no model is named', () => {
    for (const model of ['claude-fable-5-2', null]) {
      const recorded = ledger(1_000);
      expect(clearLimitLiftedSinceRecorded({ ledger: recorded, snapshot: fableSpent, provider: 'claude', model, accountProfileId: 'comtech' })).toBeNull();
      expect(recorded.clearActive).not.toHaveBeenCalled();
    }
  });

  it('keeps a limit recorded after the usage was read', () => {
    const recorded = ledger(3_000);
    expect(clearLimitLiftedSinceRecorded({ ledger: recorded, snapshot: fableSpent, provider: 'claude', model: 'opus', accountProfileId: 'comtech' })).toBeNull();
  });

  it('judges by when the usage was read, not by a later live update merged into it', () => {
    vi.useFakeTimers();
    const service = new ProviderQuotaService();
    const adapter = new EventEmitter();
    attachAccountTelemetryBridge(adapter, { provider: 'claude', profileId: 'comtech', source: 'default', executionNodeId: 'local' }, service);
    const probe = (): void => service.ingestFromAdapter('claude', {
      provider: 'claude', ok: true, windows, usageAccess: { ordinaryUsageAllowed: null, creditsAvailable: null },
    }, 'admin-api', 'comtech');

    vi.setSystemTime(10_000);
    probe();
    const recorded = ledger(20_000); // An Opus stop that changed no window.
    vi.setSystemTime(30_000);
    adapter.emit('rate-limit-telemetry', { rateLimitType: 'five_hour', utilization: 0.2 });
    const merged = service.getSnapshot('claude', 'comtech');
    expect(merged?.takenAt).toBe(30_000);
    expect(clearLimitLiftedSinceRecorded({ ledger: recorded, snapshot: merged, provider: 'claude', model: 'opus', accountProfileId: 'comtech' })).toBeNull();

    vi.setSystemTime(40_000);
    probe();
    expect(clearLimitLiftedSinceRecorded({
      ledger: recorded, snapshot: service.getSnapshot('claude', 'comtech'), provider: 'claude', model: 'opus', accountProfileId: 'comtech',
    })).toEqual({ cleared: 1, creditsOnly: false });
  });
});

describe('snapshotShowsLimitLifted', () => {
  it('lets a parked Opus session resume while only Fable is spent, but not a Fable one', () => {
    expect(snapshotShowsLimitLifted(fableSpent, { model: 'opus' })).toBe(true);
    expect(snapshotShowsLimitLifted(fableSpent, { model: 'claude-fable-5-2' })).toBe(false);
    expect(snapshotShowsLimitLifted(fableSpent)).toBe(false);
  });
});
