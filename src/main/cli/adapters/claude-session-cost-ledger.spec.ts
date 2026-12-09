import { describe, it, expect } from 'vitest';
import { ClaudeSessionCostLedger } from './claude-session-cost-ledger';

describe('ClaudeSessionCostLedger', () => {
  it('seeds a fork from the source native receipt, including a zero-token inherited result', () => {
    const ledger = new ClaudeSessionCostLedger();
    const models = { main: { inputTokens: 100, outputTokens: 20, costUSD: 306.046325 } };
    ledger.onSpawn('fork', 306.046325, models);
    expect(ledger.settle(306.046325, 0, structuredClone(models))).toBe(0);
    expect(ledger.byModel?.[0].costUsd).toBe(0);
    expect(ledger.settle(307.046325, 1, { main: { inputTokens: 110, outputTokens: 40, costUSD: 307.046325 } })).toBeCloseTo(1);
  });
  it('does not book unknown inherited fork history and still settles the next result', () => {
    const ledger = new ClaudeSessionCostLedger(); ledger.onSpawn('fork');
    expect(ledger.settle(25, 0.1)).toBeUndefined();
    expect(ledger.settle(25.2, 0.1)).toBeCloseTo(0.2);
  });
  it('includes genuinely new side-model work after a fork with zero main-thread tokens', () => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('fork', 1, { main: { inputTokens: 100, costUSD: 1 } });
    expect(ledger.settle(1.3, 0, { main: { inputTokens: 100, costUSD: 1 }, side: { inputTokens: 20, costUSD: 0.3 } })).toBeCloseTo(0.3);
    expect(ledger.byModel?.find(delta => delta.model === 'side')?.costUsd).toBe(0.3);
  });
  it('differences rising totals and books a dropped counter from zero', () => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('fresh');
    expect(ledger.settle(0.5, 0.1)).toBe(0.5);
    expect(ledger.settle(1.25, 0.1)).toBe(0.75);
    expect(ledger.settle(0.2, 0.1)).toBe(0.2);
    expect(ledger.settle(0.2, 0)).toBe(0);
  });
  it('a genuinely fresh conversation books its first total despite a seed', () => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('fresh', 10);
    expect(ledger.settle(11, 0.5)).toBe(11);
  });
  it('a native fork subtracts inherited history and still handles a real counter reset', () => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('fork', 10);
    expect(ledger.settle(11, 0.5)).toBe(1);
    ledger.onSpawn('fork', 10);
    expect(ledger.settle(0.4, 0.4)).toBe(0.4);
  });
  it('resumes a seeded running total and handles a reset below the seed', () => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('resume', 10);
    expect(ledger.settle(10.5, 0.5)).toBe(0.5);
    ledger.onSpawn('resume', 10);
    expect(ledger.settle(0.4, 0.4)).toBe(0.4);
  });
  it('detects a reset that rose above the seed but is too small to cover this turn', () => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('resume', 10);
    expect(ledger.settle(10.1, 0.5)).toBe(10.1);
  });
  it('omits an unseeded resumed first cost, then differences the next turn', () => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('resume');
    expect(ledger.settle(100, 0.5)).toBeUndefined();
    expect(ledger.settle(100.4, 0.4)).toBeCloseTo(0.4);
  });
  it.each([-1, NaN, Infinity])('ignores invalid total %s without changing the baseline', total => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('fresh');
    expect(ledger.settle(total, 0.1)).toBeUndefined();
    expect(ledger.settle(0.5, 0.1)).toBe(0.5);
  });
  it('differences cumulative model snapshots including side-model/subagent spend', () => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('resume', 10, { main: { inputTokens: 100, outputTokens: 20, costUSD: 8 },
      side: { inputTokens: 50, cacheReadInputTokens: 200, costUSD: 2 } });
    expect(ledger.settle(11, 0.5, { main: { inputTokens: 110, outputTokens: 25, costUSD: 8.5 },
      side: { inputTokens: 55, cacheReadInputTokens: 300, costUSD: 2.5 } })).toBe(1);
    expect(ledger.byModel).toEqual([
      { model: 'main', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5 },
      { model: 'side', inputTokens: 5, outputTokens: 0, cacheReadTokens: 100, cacheWriteTokens: 0, costUsd: 0.5 },
    ]);
  });
  it('resets model differences with a session cost reset', () => {
    const ledger = new ClaudeSessionCostLedger();
    ledger.onSpawn('resume', 10, { main: { inputTokens: 100, costUSD: 10 } });
    ledger.settle(0.5, 0.5, { main: { inputTokens: 10, costUSD: 0.5 } });
    expect(ledger.byModel?.[0].inputTokens).toBe(10);
    expect(ledger.byModel?.[0].costUsd).toBe(0.5);
  });

  const seedModels = () => ({ main: { inputTokens: 1000, outputTokens: 200, cacheReadInputTokens: 5000, costUSD: 8 },
    side: { inputTokens: 500, outputTokens: 50, costUSD: 2 } });
  describe('checks before narrowing the dollar tests (results recorded in the history file)', () => {
    it('check 1 (test A): a resume whose per-model figures only rose books the difference, not the running total (was: whole total)', () => {
      const ledger = new ClaudeSessionCostLedger();
      ledger.onSpawn('resume', 10, seedModels());
      // Dollar rise 0.3 is under 0.8 x the main-thread price 0.5, so the old dollar test A called it a restart.
      const cost = ledger.settle(10.3, 0.5, { main: { inputTokens: 1100, outputTokens: 210, cacheReadInputTokens: 5400, costUSD: 8.2 },
        side: { inputTokens: 520, outputTokens: 50, costUSD: 2.1 } });
      expect(cost).toBeCloseTo(0.3);
      expect(ledger.byModel).toEqual([
        { model: 'main', inputTokens: 100, outputTokens: 10, cacheReadTokens: 400, cacheWriteTokens: 0, costUsd: expect.closeTo(0.2) },
        { model: 'side', inputTokens: 20, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: expect.closeTo(0.1) },
      ]);
    });
    it('check 2a (test B): a lower dollar total while every per-model figure rose books the per-model dollar rise (was: whole total)', () => {
      const ledger = new ClaudeSessionCostLedger();
      ledger.onSpawn('resume', 10, seedModels());
      const cost = ledger.settle(9.8, 0.5, { main: { inputTokens: 1100, outputTokens: 210, cacheReadInputTokens: 5400, costUSD: 8.4 },
        side: { inputTokens: 520, outputTokens: 50, costUSD: 2.1 } });
      expect(cost).toBeCloseTo(0.5);
      expect(ledger.byModel?.map(delta => delta.inputTokens)).toEqual([100, 20]);
    });
    it('check 2a: a lower dollar total with per-model rows that carry no dollars books 0, never a negative', () => {
      const ledger = new ClaudeSessionCostLedger();
      ledger.onSpawn('resume', 10, { main: { inputTokens: 1000 } });
      expect(ledger.settle(9.8, 0.5, { main: { inputTokens: 1100 } })).toBe(0);
      expect(ledger.byModel?.[0].inputTokens).toBe(100);
    });
    it('check 2b (test B): a lower dollar total with every per-model figure fallen is a real restart and books the whole total (unchanged)', () => {
      const ledger = new ClaudeSessionCostLedger();
      ledger.onSpawn('resume', 10, seedModels());
      const cost = ledger.settle(0.4, 0.4, { main: { inputTokens: 80, outputTokens: 10, cacheReadInputTokens: 300, costUSD: 0.3 },
        side: { inputTokens: 20, outputTokens: 5, costUSD: 0.1 } });
      expect(cost).toBe(0.4);
      expect(ledger.byModel?.map(delta => delta.inputTokens)).toEqual([80, 20]);
    });
    it('check 3 (seed gap): dollars with no previous snapshot book the dollar difference and no per-model rows (was: the whole snapshot)', () => {
      const ledger = new ClaudeSessionCostLedger();
      ledger.onSpawn('resume', 10);
      const running = { main: { inputTokens: 4_000_000, outputTokens: 90_000, costUSD: 9.5 } };
      expect(ledger.settle(10.5, 0.5, running)).toBeCloseTo(0.5);
      expect(ledger.byModel).toBeUndefined();
      expect(ledger.settle(10.8, 0.3, { main: { inputTokens: 4_000_050, outputTokens: 90_010, costUSD: 9.8 } })).toBeCloseTo(0.3);
      expect(ledger.byModel).toEqual([{ model: 'main', inputTokens: 50, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: expect.closeTo(0.3) }]);
    });
    it('a genuinely fresh conversation books its first per-model rows whole', () => {
      const ledger = new ClaudeSessionCostLedger();
      ledger.onSpawn('fresh');
      expect(ledger.settle(0.6, 0.6, { main: { inputTokens: 70, costUSD: 0.6 } })).toBe(0.6);
      expect(ledger.byModel?.[0].inputTokens).toBe(70);
    });
    it('a model that first appears in a later turn is booked whole while others are differenced', () => {
      const ledger = new ClaudeSessionCostLedger();
      ledger.onSpawn('resume', 10, { main: { inputTokens: 100, costUSD: 10 } });
      ledger.settle(10.5, 0.5, { main: { inputTokens: 110, costUSD: 10.2 }, helper: { inputTokens: 30, costUSD: 0.3 } });
      expect(ledger.byModel?.map(delta => [delta.model, delta.inputTokens])).toEqual([['main', 10], ['helper', 30]]);
    });
  });

});

describe('Claude cumulative dollar settlement', () => {
  it('books resident differences and handles falling counters', () => {
    const ledger = new ClaudeSessionCostLedger(); ledger.onSpawn('fresh');
    expect(ledger.settle(0.5, 0.1)).toBe(0.5); expect(ledger.settle(1.25, 0.1)).toBe(0.75); expect(ledger.settle(0.2, 0.1)).toBe(0.2);
  });
  it('does not book unknown resumed history; later turns still settle', () => {
    const ledger = new ClaudeSessionCostLedger(); ledger.onSpawn('resume');
    expect(ledger.settle(25, 0.1)).toBeUndefined(); expect(ledger.settle(25.2, 0.1)).toBeCloseTo(0.2);
  });
  it('uses a seeded resume unless the counter reset', () => {
    const ledger = new ClaudeSessionCostLedger(); ledger.onSpawn('resume', 3);
    expect(ledger.settle(3.4, 0.1)).toBeCloseTo(0.4);
    ledger.onSpawn('resume', 3); expect(ledger.settle(0.1, 0.1)).toBe(0.1);
    ledger.onSpawn('resume', 3); expect(ledger.settle(3.01, 0.1)).toBe(3.01);
  });
  it('ignores invalid totals without corrupting the baseline', () => {
    const ledger = new ClaudeSessionCostLedger(); ledger.onSpawn('fresh'); ledger.settle(0.5, 0);
    expect(ledger.settle(NaN, 0)).toBeUndefined(); expect(ledger.settle(-1, 0)).toBeUndefined(); expect(ledger.settle(0.6, 0)).toBeCloseTo(0.1);
  });
});
