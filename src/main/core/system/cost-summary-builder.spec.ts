import { describe, expect, it } from 'vitest';
import { CostTracker } from './cost-tracker';
describe('cost summaries with helper models and credits', () => {
  it('uses child models once and counts the whole turn, helpers included, in the headline tokens', () => {
    const tracker = new CostTracker();
    tracker.recordUsage('live', 'session', 'main', 10, 5, 0, 0, 0.5, 0, false, { byModel: [
      { model: 'main', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.2 },
      { model: 'helper', inputTokens: 50, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.3 },
    ] });
    const summary = tracker.getSummary();
    expect(summary.byModel['helper'].cost).toBe(0.3);
    expect(summary.byModel['main'].cost).toBe(0.2);
    expect(summary.bySession['session']).toMatchObject({ instanceId: 'live', cost: 0.5, requests: 1 });
    expect(summary.totalInputTokens).toBe(60);
    expect(summary.totalOutputTokens).toBe(25);
  });
  it('makes headline Input and Output totals and session tokens equal the sums of the by-model rows', () => {
    const tracker = new CostTracker();
    tracker.recordUsage('a', 'one', 'main', 10, 5, 100, 7, 0.5, 3, false, { byModel: [
      { model: 'main', inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 7, costUsd: 0.2 },
      { model: 'helper', inputTokens: 50, outputTokens: 20, cacheReadTokens: 400, cacheWriteTokens: 30, costUsd: 0.3 },
    ] });
    tracker.recordUsage('a', 'one', 'main', 1, 2, 3, 4, 0.1, 0, false, { byModel: [
      { model: 'helper', inputTokens: 6, outputTokens: 8, cacheReadTokens: 10, cacheWriteTokens: 12, costUsd: 0.1 },
    ] });
    const summary = tracker.getSummary();
    const rows = Object.values(summary.byModel);
    expect(summary.totalInputTokens).toBe(66);
    expect(summary.totalInputTokens).toBe(rows.reduce((sum, row) => sum + row.inputTokens, 0));
    expect(summary.totalOutputTokens).toBe(33);
    expect(summary.totalOutputTokens).toBe(rows.reduce((sum, row) => sum + row.outputTokens, 0));
    expect(summary.totalCacheReadTokens).toBe(510);
    expect(summary.totalCacheWriteTokens).toBe(49);
    expect(summary.totalReasoningTokens).toBe(3);
    // Session tokens: input + output + cache read + cache write over every model, plus the entry's reasoning.
    expect(summary.bySession['one'].tokens).toBe(66 + 33 + 510 + 49 + 3);
  });
  it('adds an entry without per-model rows from its own figures', () => {
    const tracker = new CostTracker();
    tracker.recordUsage('i', 's', 'gpt', 10, 5, 20, 30, 0.1, 4);
    const summary = tracker.getSummary();
    expect(summary).toMatchObject({ totalInputTokens: 10, totalOutputTokens: 5, totalCacheReadTokens: 20,
      totalCacheWriteTokens: 30, totalReasoningTokens: 4 });
    expect(summary.bySession['s'].tokens).toBe(69);
  });
  it('keeps legacy rows and sums credits per model and session', () => {
    const tracker = new CostTracker();
    const entry = tracker.recordUsage('i', 's', 'gpt', 10, 5, 0, 0, 0);
    tracker.attachProviderCredits(entry.id, { creditsNano: 2e9, premiumRequests: 1, checkpointEventId: 'checkpoint', checkpointTotalNano: 5e9 });
    expect(tracker.getSummary()).toMatchObject({ totalAiCreditsNano: 2e9,
      byModel: { gpt: { aiCreditsNano: 2e9, inputTokens: 10 } }, bySession: { s: { aiCreditsNano: 2e9 } } });
  });
  it('retains known dollars when another call of the same model has no price', () => {
    const tracker = new CostTracker();
    tracker.recordUsage('i', 's', 'main', 10, 5, 0, 0, 0.5, 0, false, { byModel: [
      { model: 'helper', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5 },
    ] });
    tracker.recordUsage('i', 's', 'main', 10, 5, 0, 0, 0, 0, false, { byModel: [
      { model: 'helper', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ] });
    expect(tracker.getSummary().byModel['helper']).toMatchObject({ cost: 0.5, hasUnknownCost: true, requests: 2 });
  });
});
