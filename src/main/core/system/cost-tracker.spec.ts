import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CostEntryEventSchema } from '../../../../packages/contracts/src/schemas/cost-events.schemas';
import { CostTracker, type CostEntry } from './cost-tracker';
import type { SqliteDriver } from '../../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../../persistence/rlm/rlm-schema';
import { useSqliteTemplate } from '../../db/sqlite-template.test-helpers';

const rlmTemplate = useSqliteTemplate((db) => {
  createTables(db);
  createMigrationsTable(db);
  runMigrations(db);
});

function createDb(): SqliteDriver {
  const db = rlmTemplate.open();
  return db;
}

describe('CostTracker.recordUsage', () => {
  let tracker: CostTracker;

  beforeEach(() => {
    tracker = new CostTracker();
  });

  it('derives cost from the per-model token rate table when no override is given', () => {
    const entry = tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 1000, 500);
    expect(entry.cost).toBeGreaterThan(0);
    // calculateCost is the source of truth when there is no provider cost.
    expect(entry.cost).toBeCloseTo(
      tracker.calculateCost('claude-sonnet-4-6', 1000, 500),
      10,
    );
  });

  it('honors provider-reported paid and zero dollar amounts before token pricing', () => {
    const paid = tracker.recordUsage('i', 's', 'claude-sonnet-4-6', 1_000, 500, 0, 0, 0.7, 0, false, { provider: 'copilot' });
    const free = tracker.recordUsage('i', 's', 'claude-sonnet-4-6', 1_000, 500, 0, 0, 0, 0, false, { provider: 'claude' });
    expect(paid.cost).toBe(0.7);
    expect(free.cost).toBe(0);
  });

  it.each(['copilot', 'cursor'])('does not invent dollar pricing for %s', provider => {
    expect(tracker.recordUsage('i', 's', 'claude-opus-5', 1000, 500, 0, 0, undefined, 0, false, { provider }).cost).toBe(0);
    expect(tracker.recordUsage('i', 's', 'claude-opus-5', 1000, 500, 0, 0, 0.7, 0, false, { provider }).cost).toBe(0.7);
  });
  it.each(['claude', 'codex', undefined])('preserves legacy token fallback for %s including unlisted models', provider => {
    const model = provider === 'codex' ? 'gpt-6.1-sol' : 'claude-sonnet-4-6';
    const entry = tracker.recordUsage('i', 's', model, 1000, 500, 0, 0, undefined, 0, false, { provider });
    expect(entry.cost).toBe(tracker.calculateCost(model, 1000, 500));
    expect(entry.cost).toBeGreaterThan(0);
  });

  it('trusts a finite, non-negative provider-supplied cost verbatim', () => {
    const entry = tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 1000, 500, 0, 0, 0.0731);
    expect(entry.cost).toBe(0.0731);
  });

  it('accepts a provider cost of exactly 0 (e.g. fully-cached / subscription turns)', () => {
    const entry = tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 1000, 500, 0, 0, 0);
    expect(entry.cost).toBe(0);
  });

  it('ignores a non-finite or negative override and falls back to computed cost', () => {
    const computed = tracker.calculateCost('claude-sonnet-4-6', 1000, 500);
    const nan = tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 1000, 500, 0, 0, Number.NaN);
    const negative = tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 1000, 500, 0, 0, -5);
    expect(nan.cost).toBeCloseTo(computed, 10);
    expect(negative.cost).toBeCloseTo(computed, 10);
  });

  it('stores cache token counts on the entry and in summaries', () => {
    tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 1000, 500, 200, 100, 0.01);
    const summary = tracker.getSummary();
    expect(summary.totalCacheReadTokens).toBe(200);
    expect(summary.totalCacheWriteTokens).toBe(100);
    expect(summary.totalCost).toBeCloseTo(0.01, 10);
    expect(summary.bySession['sess-1'].tokens).toBe(1800);
  });

  it('alerts independently for each session and deduplicates subsequent entries within that session', () => {
    const alerts: number[] = [];
    tracker.on('budget-alert', (alert) => alerts.push(alert.currentUsage));
    tracker.setBudget({ enabled: true, dailyLimit: 0, weeklyLimit: 0, monthlyLimit: 0, perSessionLimit: 5, alertThresholds: [50] });
    tracker.recordUsage('a', 'session-a', 'model', 0, 0, 0, 0, 3);
    tracker.recordUsage('b', 'session-b', 'model', 0, 0, 0, 0, 3);
    tracker.recordUsage('a', 'session-a', 'model', 0, 0, 0, 0, 1);
    expect(alerts).toEqual([3, 3]);
  });

  it('bases session alerts on priced spend rather than treating cached tokens as uncached', () => {
    const alerts: unknown[] = [];
    tracker.on('budget-alert', (alert) => alerts.push(alert));
    tracker.setBudget({ enabled: true, dailyLimit: 0, weeklyLimit: 0, monthlyLimit: 0, perSessionLimit: 2, alertThresholds: [100] });
    tracker.recordUsage('cached', 'cached-session', 'claude-sonnet-4-6', 0, 0, 1_000_000);
    expect(alerts).toHaveLength(0);
    tracker.recordUsage('uncached', 'uncached-session', 'claude-sonnet-4-6', 1_000_000, 0);
    expect(alerts).toHaveLength(1);
  });

  it('stores reasoning token counts separately and bills them at the output rate', () => {
    const computed = tracker.calculateCost('claude-sonnet-4-6', 0, 0, 0, 0, 1_000_000);
    const entry = tracker.recordUsage(
      'inst-1',
      'sess-1',
      'claude-sonnet-4-6',
      0,
      0,
      0,
      0,
      undefined,
      1_000_000,
    );
    const summary = tracker.getSummary();
    expect(entry.reasoningTokens).toBe(1_000_000);
    expect(entry.cost).toBeCloseTo(computed, 10);
    expect(summary.totalReasoningTokens).toBe(1_000_000);
    expect(summary.byModel['claude-sonnet-4-6']?.reasoningTokens).toBe(1_000_000);
    expect(summary.bySession['sess-1']?.tokens).toBe(1_000_000);
  });

  it('emits cost-recorded so downstream consumers (e.g. the cost circuit breaker) observe spend', () => {
    const seen: { instanceId: string; cost: number }[] = [];
    tracker.on('cost-recorded', (e) => seen.push({ instanceId: e.instanceId, cost: e.cost }));
    tracker.recordUsage('inst-9', 'sess-9', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.005);
    expect(seen).toEqual([{ instanceId: 'inst-9', cost: 0.005 }]);
  });

  // LT-100: ACP-transport providers (Cursor/Grok/Copilot) whose server sends
  // no `usage` now record a heuristic-estimate entry instead of zero. Every
  // read surface must be able to tell it apart from a measured entry.
  describe('LT-100 — isEstimated', () => {
    it('defaults isEstimated to false when the caller does not pass it', () => {
      const entry = tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.001);
      expect(entry.isEstimated).toBe(false);
    });

    it('tags an entry isEstimated when the caller says so', () => {
      const entry = tracker.recordUsage(
        'inst-1', 'sess-1', 'cursor-composer', 40, 60, 0, 0, undefined, 0, true,
      );
      expect(entry.isEstimated).toBe(true);
    });

    it('rolls estimated entries into totalEstimatedCost and hasEstimatedEntries without hiding them from totalCost', () => {
      tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.01, 0, false);
      tracker.recordUsage('inst-2', 'sess-2', 'cursor-composer', 40, 60, 0, 0, 0.02, 0, true);

      const summary = tracker.getSummary();
      expect(summary.totalCost).toBeCloseTo(0.03, 10);
      expect(summary.hasEstimatedEntries).toBe(true);
      expect(summary.totalEstimatedCost).toBeCloseTo(0.02, 10);
    });

    it('reports hasEstimatedEntries: false and totalEstimatedCost: 0 when nothing is estimated', () => {
      tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.01);
      const summary = tracker.getSummary();
      expect(summary.hasEstimatedEntries).toBe(false);
      expect(summary.totalEstimatedCost).toBe(0);
    });

    it('flags hasEstimated per model and per session only when that group contains an estimate', () => {
      tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.01, 0, false);
      tracker.recordUsage('inst-2', 'sess-2', 'cursor-composer', 40, 60, 0, 0, 0.02, 0, true);

      const summary = tracker.getSummary();
      expect(summary.byModel['claude-sonnet-4-6']?.hasEstimated).toBe(false);
      expect(summary.byModel['cursor-composer']?.hasEstimated).toBe(true);
      expect(summary.bySession['sess-1']?.hasEstimated).toBe(false);
      expect(summary.bySession['sess-2']?.hasEstimated).toBe(true);
    });
  });

  describe('origin field', () => {
    it('carries origin through to the emitted entry and CostEntryEventSchema accepts it', () => {
      const entry = tracker.recordUsage(
        'inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.001,
        0, false, { origin: 'user' },
      );
      expect(entry.origin).toBe('user');
      const result = CostEntryEventSchema.safeParse(entry);
      expect(result.success).toBe(true);
    });

    it('emitted cost-recorded event with origin passes CostEntryEventSchema', () => {
      const events: CostEntry[] = [];
      tracker.on('cost-recorded', value => events.push(value));
      tracker.recordUsage(
        'inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.001,
        0, false, { origin: 'machine' },
      );
      expect(events).toHaveLength(1);
      expect(CostEntryEventSchema.safeParse(events[0]).success).toBe(true);
      expect(events[0].origin).toBe('machine');
    });

    it('omits origin from the schema payload when not supplied (matches existing measured entries)', () => {
      const entry = tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.001);
      expect(entry.origin).toBeUndefined();
      expect(CostEntryEventSchema.safeParse(entry).success).toBe(true);
    });
  });
});

describe('CostTracker persistence (E15)', () => {
  let db: SqliteDriver;

  beforeEach(() => {
    db = createDb();
  });

  afterEach(() => {
    db.close();
  });

  it('creates the cost_entries table via migration 036', () => {
    const migration = db
      .prepare('SELECT name FROM _migrations WHERE name = ?')
      .get<{ name: string }>('036_add_cost_entries_table');
    expect(migration?.name).toBe('036_add_cost_entries_table');
  });

  it('adds reasoning token persistence via migration 037', () => {
    const migration = db
      .prepare('SELECT name FROM _migrations WHERE name = ?')
      .get<{ name: string }>('037_add_cost_entry_reasoning_tokens');
    const column = db
      .prepare('PRAGMA table_info(cost_entries)')
      .all<{ name: string }>()
      .find((c) => c.name === 'reasoning_tokens');
    expect(migration?.name).toBe('037_add_cost_entry_reasoning_tokens');
    expect(column?.name).toBe('reasoning_tokens');
  });

  it('write-through persists every recorded turn to the table', () => {
    const tracker = new CostTracker();
    tracker.setDatabase(db);
    tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 1000, 500, 10, 5, 0.0731, 12);

    const row = db
      .prepare('SELECT * FROM cost_entries')
      .get<{ instance_id: string; session_id: string; cost: number; cache_read_tokens: number; reasoning_tokens: number }>();
    expect(row?.instance_id).toBe('inst-1');
    expect(row?.session_id).toBe('sess-1');
    expect(row?.cost).toBeCloseTo(0.0731, 10);
    expect(row?.cache_read_tokens).toBe(10);
    expect(row?.reasoning_tokens).toBe(12);
  });

  it('persists per-model cache and cost evidence and totals the turn from the per-model rows (helpers included)', () => {
    const tracker = new CostTracker();
    tracker.setDatabase(db);
    const byModel = [
      { model: 'claude-sonnet-4-6', inputTokens: 100, outputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 5, costUsd: 0.2 },
      { model: 'claude-haiku-4-5', inputTokens: 200, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 6, costUsd: 0.3 },
    ];
    const entry = tracker.recordUsage('i', 's', 'claude-sonnet-4-6', 100, 10, 20, 5, 0.5, 0, false, { provider: 'claude', byModel });
    byModel[0].costUsd = 99;
    const rows = db.prepare('SELECT model, input_tokens, cache_read_tokens, cache_write_tokens, cost_usd FROM cost_entry_model_usage WHERE entry_id = ? ORDER BY model')
      .all<{ model: string; input_tokens: number; cache_read_tokens: number; cache_write_tokens: number; cost_usd: number }>(entry.id);
    expect(rows).toEqual([
      { model: 'claude-haiku-4-5', input_tokens: 200, cache_read_tokens: 30, cache_write_tokens: 6, cost_usd: 0.3 },
      { model: 'claude-sonnet-4-6', input_tokens: 100, cache_read_tokens: 20, cache_write_tokens: 5, cost_usd: 0.2 },
    ]);
    expect(tracker.getSummary()).toMatchObject({ totalCost: 0.5, totalInputTokens: 300, totalOutputTokens: 30, totalCacheReadTokens: 50, totalCacheWriteTokens: 11 });
    const restored = new CostTracker();
    restored.setDatabase(db);
    expect(restored.getEntries()[0].byModel?.find(delta => delta.model === 'claude-sonnet-4-6')?.costUsd).toBe(0.2);
    tracker.clearEntries();
    expect(db.prepare('SELECT COUNT(*) AS n FROM cost_entry_model_usage').get<{ n: number }>()?.n).toBe(0);
  });

  it('adds is_estimated persistence via migration 059 (LT-100), defaulting existing/omitted rows to measured', () => {
    const migration = db
      .prepare('SELECT name FROM _migrations WHERE name = ?')
      .get<{ name: string }>('059_cost_entries_is_estimated');
    expect(migration?.name).toBe('059_cost_entries_is_estimated');

    const column = db
      .prepare('PRAGMA table_info(cost_entries)')
      .all<{ name: string; dflt_value: string }>()
      .find((c) => c.name === 'is_estimated');
    expect(column?.name).toBe('is_estimated');
    expect(column?.dflt_value).toBe('0');

    const tracker = new CostTracker();
    tracker.setDatabase(db);
    tracker.recordUsage('inst-est', 'sess-est', 'cursor-composer', 40, 60, 0, 0, undefined, 0, true);
    tracker.recordUsage('inst-measured', 'sess-measured', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.01);

    const rows = db
      .prepare('SELECT instance_id, is_estimated FROM cost_entries ORDER BY instance_id')
      .all<{ instance_id: string; is_estimated: number }>();
    expect(rows).toEqual([
      { instance_id: 'inst-est', is_estimated: 1 },
      { instance_id: 'inst-measured', is_estimated: 0 },
    ]);

    // Rehydration round-trips the flag correctly too.
    const rehydrated = new CostTracker();
    rehydrated.setDatabase(db);
    const entries = rehydrated.getEntries();
    expect(entries.find((e) => e.instanceId === 'inst-est')?.isEstimated).toBe(true);
    expect(entries.find((e) => e.instanceId === 'inst-measured')?.isEstimated).toBe(false);
  });

  it('persists per-model deltas including side models, and the summary counts side-model tokens', () => {
    const tracker = new CostTracker(); tracker.setDatabase(db);
    const byModel = [{ model: 'main', inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.2 },
      { model: 'side', inputTokens: 200, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 0, costUsd: 0.3 }];
    const entry = tracker.recordUsage('i', 's', 'main', 100, 10, 0, 0, 0.5, 0, false, { provider: 'claude', byModel });
    const rows = db.prepare('SELECT * FROM cost_entry_model_usage WHERE entry_id = ? ORDER BY model').all<{model:string; cost_usd:number}>(entry.id);
    expect(rows.map(row => [row.model, row.cost_usd])).toEqual([['main', 0.2], ['side', 0.3]]);
    expect(tracker.getSummary().totalInputTokens).toBe(300);
    const restored = new CostTracker(); restored.setDatabase(db);
    expect(restored.getEntries()[0].byModel).toEqual(byModel);
    tracker.clearEntries();
    expect(db.prepare('SELECT COUNT(*) AS n FROM cost_entry_model_usage').get<{n:number}>()?.n).toBe(0);
  });

  it('emits a complete updated DB entry when credits attach outside the 10,000-row memory window', () => {
    const original = new CostTracker(); original.setDatabase(db);
    const byModel = [{ model: 'gpt', inputTokens: 12, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 5 }];
    const old = original.recordUsage('old-instance', 'old-session', 'gpt', 12, 3, 4, 5, 0, 0, false,
      { provider: 'copilot', byModel });
    db.prepare(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x + 1 FROM n WHERE x < 10000)
      INSERT INTO cost_entries (id, timestamp, instance_id, session_id, model, input_tokens, output_tokens,
        cache_read_tokens, cache_write_tokens, reasoning_tokens, cost, is_estimated)
      SELECT 'new-' || x, ? + x, 'new-instance', 'new-session', 'gpt', 0, 0, 0, 0, 0, 0, 0 FROM n`).run(old.timestamp);
    const tracker = new CostTracker(); tracker.setDatabase(db);
    expect(tracker.getEntries()).toHaveLength(10000);
    expect(tracker.getEntries().some(entry => entry.id === old.id)).toBe(false);
    const events: CostEntry[] = [], recorded: CostEntry[] = [];
    tracker.on('cost-updated', entry => events.push(entry));
    tracker.on('cost-recorded', entry => recorded.push(entry));
    const credits = { creditsNano: 3e9, premiumRequests: 1, checkpointEventId: 'outside-window',
      checkpointTotalNano: 8e9, checkpointPremiumTotal: 6 };
    expect(tracker.attachProviderCredits(old.id, credits)).toBe(true);
    // The turn was counted when it was recorded; attaching credits only refreshes it.
    expect(recorded).toEqual([]);
    expect(events).toHaveLength(1);
    expect(CostEntryEventSchema.safeParse(events[0]).success).toBe(true);
    expect(events[0]).toMatchObject({ id: old.id, instanceId: 'old-instance', sessionId: 'old-session',
      provider: 'copilot', timestamp: old.timestamp, model: 'gpt', inputTokens: 12, outputTokens: 3,
      cacheReadTokens: 4, cacheWriteTokens: 5, cost: 0, byModel,
      aiCreditsNano: 3e9, premiumRequests: 1, creditCheckpointId: 'outside-window' });
    expect(db.prepare('SELECT ai_credits_nano FROM cost_entries WHERE id = ?').get(old.id)).toEqual({ ai_credits_nano: 3e9 });
    expect(tracker.getLastProviderCreditCheckpoint('old-session')).toEqual({ eventId: 'outside-window', totalNano: 8e9, premiumTotal: 6 });
    expect(tracker.attachProviderCredits(old.id, credits)).toBe(false);
    expect(tracker.attachProviderCredits('missing-entry', credits)).toBe(false);
    expect(events).toHaveLength(1);
    expect(tracker.getEntries()).toHaveLength(10000);
    expect(tracker.getEntries().some(entry => entry.id === old.id)).toBe(false);
  });

  it('does not mutate memory or emit a booking when the credit database update fails', () => {
    const tracker = new CostTracker(); tracker.setDatabase(db);
    const entry = tracker.recordUsage('i', 's', 'gpt', 1, 1, 0, 0, 0, 0, false, { provider: 'copilot' });
    const events: CostEntry[] = []; tracker.on('cost-updated', value => events.push(value));
    db.exec(`CREATE TRIGGER refuse_credit_update BEFORE UPDATE OF ai_credits_nano ON cost_entries
      BEGIN SELECT RAISE(ABORT, 'credit update refused'); END`);
    expect(() => tracker.attachProviderCredits(entry.id, { creditsNano: 2e9, premiumRequests: 1,
      checkpointEventId: 'failed-update', checkpointTotalNano: 2e9 })).toThrow('credit update refused');
    expect(entry.aiCreditsNano).toBeUndefined();
    expect(events).toEqual([]);
    expect(tracker.getLastProviderCreditCheckpoint('s')).toBeUndefined();
  });

  it('rehydrates history on a fresh tracker pointed at the same DB (survives restart)', () => {
    const first = new CostTracker();
    first.setDatabase(db);
    first.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 1000, 500, 0, 0, 0.02);
    first.recordUsage('inst-2', 'sess-2', 'claude-sonnet-4-6', 2000, 800, 0, 0, 0.05);

    // Simulate a restart: brand-new tracker (empty in-memory) bound to the same DB.
    const second = new CostTracker();
    expect(second.getEntries()).toHaveLength(0);
    second.setDatabase(db);

    const entries = second.getEntries();
    expect(entries).toHaveLength(2);
    // Chronological order preserved.
    expect(entries.map((e) => e.instanceId)).toEqual(['inst-1', 'inst-2']);
    expect(second.getSummary().totalCost).toBeCloseTo(0.07, 10);
  });

  it('clearEntries removes persisted rows too', () => {
    const tracker = new CostTracker();
    tracker.setDatabase(db);
    tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.01);
    tracker.clearEntries();

    const count = db.prepare('SELECT COUNT(*) AS n FROM cost_entries').get<{ n: number }>();
    expect(count?.n).toBe(0);
    expect(tracker.getEntries()).toHaveLength(0);
  });

  it('cleanup deletes rows older than the cutoff from DB and memory', () => {
    const tracker = new CostTracker();
    tracker.setDatabase(db);
    const e = tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.01);
    // Backdate the persisted row well beyond the retention window.
    db.prepare('UPDATE cost_entries SET timestamp = ? WHERE id = ?').run(e.timestamp - 100_000, e.id);

    const deleted = tracker.cleanup(10_000);
    expect(deleted).toBe(1);
    const count = db.prepare('SELECT COUNT(*) AS n FROM cost_entries').get<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it('flushes entries recorded before setDatabase so none are lost on attach', () => {
    const tracker = new CostTracker();
    // Recorded while in-memory only (no DB yet).
    tracker.recordUsage('inst-early', 'sess-early', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.03);
    tracker.setDatabase(db);

    const row = db
      .prepare('SELECT * FROM cost_entries WHERE instance_id = ?')
      .get<{ cost: number }>('inst-early');
    expect(row?.cost).toBeCloseTo(0.03, 10);
    // Still exactly one entry in memory (flush + reload is idempotent, no dupes).
    expect(tracker.getEntries()).toHaveLength(1);
  });

  it('stays in-memory-only and never throws when no DB is attached', () => {
    const tracker = new CostTracker();
    expect(() => tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.01)).not.toThrow();
    expect(tracker.getEntries()).toHaveLength(1);
    expect(tracker.cleanup(0)).toBe(0);
  });

  it('reloadFromDatabase re-reads rows rewritten behind its back without flushing the stale cache (LT-707)', () => {
    const tracker = new CostTracker();
    tracker.setDatabase(db);
    tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.35);
    // A maintenance flow (LT-707 restoration) rewrites the stored row directly.
    db.prepare('UPDATE cost_entries SET cost = ?').run(0.55);

    tracker.reloadFromDatabase();
    expect(tracker.getSummary().totalCost).toBeCloseTo(0.55, 10);
    expect(tracker.getEntries()[0].cost).toBeCloseTo(0.55, 10);
    expect(tracker.getBudgetStatus().monthly.usage).toBeCloseTo(0.55, 10);
    // Read-only: the stale cached value must not overwrite the repair the way
    // re-attaching via setDatabase (which flushes first) would.
    expect(db.prepare('SELECT cost FROM cost_entries').get<{ cost: number }>()?.cost).toBeCloseTo(0.55, 10);
  });

  it('reloadFromDatabase is a no-op while persistence is not attached', () => {
    const tracker = new CostTracker();
    tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.01);
    tracker.reloadFromDatabase();
    expect(tracker.getEntries()).toHaveLength(1);
  });

  it('reloadFromDatabase preserves entries whose write-through failed while refreshing repaired rows (LT-707 follow-up)', () => {
    const tracker = new CostTracker();
    tracker.setDatabase(db);
    const persisted = tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.35);
    // A failing INSERT (disk error, constraint) leaves the entry as real
    // recorded spend in memory only — persistEntry retains it.
    db.exec(`CREATE TRIGGER fail_cost_insert BEFORE INSERT ON cost_entries
      BEGIN SELECT RAISE(ABORT, 'simulated insert failure'); END`);
    const memoryOnly = tracker.recordUsage('inst-2', 'sess-2', 'claude-sonnet-4-6', 10, 5, 0, 0, 0.11);
    db.exec('DROP TRIGGER fail_cost_insert');
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM cost_entries WHERE id = ?').get<{ n: number }>(memoryOnly.id)?.n,
    ).toBe(0);

    // A maintenance flow rewrites the persisted row behind the tracker's back.
    db.prepare('UPDATE cost_entries SET cost = ? WHERE id = ?').run(0.55, persisted.id);
    tracker.reloadFromDatabase();

    const entries = tracker.getEntries();
    expect(entries.map((e) => e.id)).toContain(memoryOnly.id);
    expect(entries.find((e) => e.id === persisted.id)?.cost).toBeCloseTo(0.55, 10);
    expect(tracker.getSummary().totalCost).toBeCloseTo(0.55 + 0.11, 10);
    expect(tracker.getBudgetStatus().monthly.usage).toBeCloseTo(0.55 + 0.11, 10);
    // Read-only holds in both directions: the reload refreshes the repaired
    // row without flushing anything over it, and never persists the
    // memory-only entry behind the user's back.
    expect(db.prepare('SELECT COUNT(*) AS n FROM cost_entries').get<{ n: number }>()?.n).toBe(1);
    expect(db.prepare('SELECT cost FROM cost_entries WHERE id = ?').get<{ cost: number }>(persisted.id)?.cost)
      .toBeCloseTo(0.55, 10);
  });

  it('reloadFromDatabase carries memory-only entries across multiple reloads and keeps chronological order', () => {
    const tracker = new CostTracker();
    tracker.setDatabase(db);
    tracker.recordUsage('inst-1', 'sess-1', 'claude-sonnet-4-6', 100, 50, 0, 0, 0.2);
    db.exec(`CREATE TRIGGER fail_cost_insert BEFORE INSERT ON cost_entries
      BEGIN SELECT RAISE(ABORT, 'simulated insert failure'); END`);
    tracker.recordUsage('inst-2', 'sess-2', 'claude-sonnet-4-6', 10, 5, 0, 0, 0.05);
    tracker.recordUsage('inst-3', 'sess-3', 'claude-sonnet-4-6', 10, 5, 0, 0, 0.07);
    db.exec('DROP TRIGGER fail_cost_insert');

    tracker.reloadFromDatabase();
    tracker.reloadFromDatabase();

    const entries = tracker.getEntries();
    expect(entries.map((e) => e.instanceId)).toEqual(['inst-1', 'inst-2', 'inst-3']);
    expect(tracker.getSummary().totalCost).toBeCloseTo(0.32, 10);
    expect(tracker.getSummary().requestCount).toBe(3);
  });
});
