import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliResponse } from '../cli/adapters/base-cli-adapter';
import type { Instance } from '../../shared/types/instance.types';
import { getCostTracker } from '../core/system/cost-tracker';
import { subscribeCostAttribution, type CostAttributionRecord } from '../core/system/cost-attribution';
import { recordCompletionCost } from './communication-completion-cost';
import { CLAUDE_MODELS } from '../../shared/types/provider.types';

vi.mock('../context/cache-analytics-service', () => ({
  getCacheAnalyticsService: () => ({ recordTurn: vi.fn() }),
}));

const instance = (): Instance => ({
  sessionId: 'claude-session-1', provider: 'claude', currentModel: CLAUDE_MODELS.OPUS, agentId: 'build', parentId: null,
  metadata: {}, contextUsage: { used: 0, total: 200_000, percentage: 0 },
}) as unknown as Instance;

const mainOnly = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5_000, cacheWriteTokens: 300 };

describe('turn rows carry the all-models token sums', () => {
  const rows: CostAttributionRecord[] = [];
  let stop: () => void;
  beforeEach(() => {
    getCostTracker().clearEntries();
    rows.length = 0;
    stop = subscribeCostAttribution((row) => rows.push(row));
  });
  afterEach(() => stop());

  it('writes modelUsage as the sum over every model and leaves usage as the main conversation', () => {
    const response = { id: 'r1', content: '', role: 'assistant', usage: { ...mainOnly, byModel: [
      { model: 'main', inputTokens: 100, outputTokens: 20, cacheReadTokens: 5_000, cacheWriteTokens: 300, costUsd: 1 },
      { model: 'helper', inputTokens: 40, outputTokens: 7, cacheReadTokens: 900, cacheWriteTokens: 60, costUsd: 0.5 },
    ] } } as unknown as CliResponse;
    recordCompletionCost('inst-1', instance(), response);
    expect(rows[0].modelUsage).toEqual({ inputTokens: 140, outputTokens: 27, cacheReadTokens: 5_900, cacheWriteTokens: 360 });
    expect(rows[0].usage).toMatchObject(mainOnly);
  });

  it('leaves modelUsage out when the provider gave no per-model rows', () => {
    recordCompletionCost('inst-1', instance(), { id: 'r2', content: '', role: 'assistant', usage: mainOnly } as unknown as CliResponse);
    expect(rows[0]).not.toHaveProperty('modelUsage');
    const empty = { id: 'r3', content: '', role: 'assistant', usage: { ...mainOnly, byModel: [] } } as unknown as CliResponse;
    recordCompletionCost('inst-1', instance(), empty);
    expect(rows[1]).not.toHaveProperty('modelUsage');
  });
});
