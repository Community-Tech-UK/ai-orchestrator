import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreateAdapter } = vi.hoisted(() => ({ mockCreateAdapter: vi.fn() }));

vi.mock('../cli/adapters/adapter-factory', () => ({ resolveCliType: vi.fn(async (c: string) => c) }));
vi.mock('../providers/provider-runtime-service', () => ({
  getProviderRuntimeService: vi.fn(() => ({ createAdapter: mockCreateAdapter })),
}));
vi.mock('../cli/cli-detection', () => ({ isCliAvailable: vi.fn(async () => ({ installed: true })) }));
vi.mock('../logging/logger', () => ({
  getLogger: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() })),
}));

import { AutoTitleService } from './auto-title-service';
import { DEFAULT_SETTINGS } from '../../shared/types/settings.types';
import { AuxiliaryLlmService } from '../rlm/auxiliary-llm-service';
import { subscribeCostAttribution, type CostAttributionRecord } from '../core/system/cost-attribution';

describe('title generation cost rows', () => {
  let rows: CostAttributionRecord[];
  let unsubscribe: () => void;
  beforeEach(() => {
    process.env['AIO_COST_ATTRIBUTION'] = '0';
    rows = [];
    unsubscribe = subscribeCostAttribution(record => { rows.push(record); });
    AuxiliaryLlmService._resetForTesting();
    // Both cases need a fallback even when the test computer can generate titles locally.
    AuxiliaryLlmService.getInstance().configure({
      ...DEFAULT_SETTINGS,
      auxiliaryLlmRoutingMode: 'manual-only',
      auxiliaryLlmEndpointsJson: '[]',
    });
    AutoTitleService._resetForTesting();
    mockCreateAdapter.mockReset();
  });
  afterEach(() => { unsubscribe(); delete process.env['AIO_COST_ATTRIBUTION']; });

  const titleRows = () => rows.filter(row => row.taskType === 'aux:titleGeneration');

  // December 2026 upkeep, item 4d: the cost log showed one title call up to five times in one millisecond. None of the
  // writers below repeats a row for one call, so these tests guard that; the real-data count is a live check.
  it('writes one helper row for the resident-session request and one for the helper-model fallback', async () => {
    const { requestLiveTitle } = await import('./live-title-source');
    const requestControl = vi.fn(async () => ({ ok: true as const, payload: { title: 'Fix the deploy pipeline' } }));
    const adapter = { requestControl, getAdapterCapabilities: () => ({ residentSession: true }) };
    const source = { getAdapter: () => adapter, getInstance: () => ({ provider: 'claude', status: 'idle' }) };
    const service = AutoTitleService.getInstance();
    service.setCliSpawnEnabledForTesting(false);
    service.setLiveTitleSource((id, description) => requestLiveTitle(source, id, description));
    await service.maybeGenerateTitle('i-1', 'Fix the broken deploy pipeline', vi.fn());
    expect(requestControl).toHaveBeenCalledTimes(1);
    expect(titleRows().map(row => [row.source, row.provider, row.instanceId])).toEqual([
      ['auxiliary', 'local-fallback', undefined],
      ['auxiliary', 'claude', 'i-1'],
    ]);
  });

  it('writes one row per CLI call on the escalation path, whatever each call returns', async () => {
    const service = AutoTitleService.getInstance();
    service.setCliSpawnEnabledForTesting(true);
    let calls = 0;
    mockCreateAdapter.mockImplementation(() => ({
      sendMessage: vi.fn(async () => {
        if (calls++ % 2) throw new Error('boom');
        return { content: '', usage: { inputTokens: 10, outputTokens: 3 } };
      }),
      on: vi.fn(), off: vi.fn(), removeListener: vi.fn(),
    }));
    await service.maybeGenerateTitle('i-2', 'Fix the broken deploy pipeline', vi.fn());
    expect(calls).toBeGreaterThan(1);
    const callRows = titleRows().filter(row => row.provider !== 'local-fallback');
    expect(callRows).toHaveLength(calls);
  });
});
