import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { SqliteDriver } from '../db/sqlite-driver';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { repairCostEntriesA0 } from '../core/system/cost-entries-a0-repair';
import { CLAUDE_PURPOSE_BOOKING_MARGIN_MS } from '../core/system/cost-entries-a0-restore';
import { CostTracker } from '../core/system/cost-tracker';

// `aio-mcp cost-history` and `aio-mcp about` through the real parent dispatcher,
// against the same isolated LT-707 damage the Costs card's handler spec uses.

const holder = vi.hoisted(() => ({
  db: null as SqliteDriver | null,
  dir: null as string | null,
  tracker: null as CostTracker | null,
}));
vi.mock('../core/system/cost-tracker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/system/cost-tracker')>();
  return { ...actual, getCostTracker: () => holder.tracker };
});
vi.mock('../persistence/rlm-database', () => ({ getRLMDatabase: () => ({ getRawDb: () => holder.db }) }));
vi.mock('../core/system/cost-attribution', () => ({ getCostAttributionDirectory: () => holder.dir }));
vi.mock('../orchestration/loop-store-service', () => ({ getLoopStoreService: () => ({ getDb: () => null }) }));
vi.mock('electron', () => ({ app: { getVersion: () => '0.1.0', getPath: () => '/fixture/data' } }));

import { OrchestratorToolsRpcServer } from './orchestrator-tools-rpc-server';
import { runAboutCli, runCostHistoryCli } from './app-maintenance-cli';

const dbTotal = (db: SqliteDriver): number =>
  db.prepare('SELECT COALESCE(SUM(cost), 0) AS total FROM cost_entries').get<{ total: number }>()?.total ?? -1;

describe('app maintenance CLI through the parent dispatcher', () => {
  let db: SqliteDriver;
  let dir: string;
  let tracker: CostTracker;
  let server: OrchestratorToolsRpcServer;

  beforeEach(() => {
    db = defaultDriverFactory(':memory:');
    createTables(db);
    createMigrationsTable(db);
    runMigrations(db);
    dir = mkdtempSync(join(tmpdir(), 'lt707-restore-cli-'));
    const now = Date.now();
    const firstClaudePurposeTs = now - 1_998;
    writeFileSync(
      join(dir, 'cost-attribution-2026-10-01.jsonl'),
      `${JSON.stringify({ source: 'instance-turn', purpose: 'chat', provider: 'claude', ts: firstClaudePurposeTs })}\n`,
    );
    expect(firstClaudePurposeTs - CLAUDE_PURPOSE_BOOKING_MARGIN_MS).toBeLessThan(now - 2_000);
    holder.db = db;
    holder.dir = dir;
    tracker = new CostTracker();
    holder.tracker = tracker;
    // The pre-fix repair differences the per-turn session's second row a second time (0.45 → 0.15).
    db.prepare('UPDATE maintenance_markers SET completed_at=? WHERE name=?').run(now + 60_000, 'a0-per-turn-booking-live');
    const row = (id: string, timestamp: number, session: string, model: string, cost: number) =>
      db.prepare('INSERT INTO cost_entries (id,timestamp,instance_id,session_id,model,cost) VALUES (?,?,?,?,?,?)')
        .run(id, timestamp, 'fixture', session, model, cost);
    row('cum-a', now - 60_000, 'cumulative', 'opus', 0.5);
    row('cum-b', now - 50_000, 'cumulative', 'opus', 1.25);
    row('pt-a', now - 2_500, 'per-turn', 'sonnet', 0.3);
    row('pt-b', now - 2_000, 'per-turn', 'sonnet', 0.45);
    repairCostEntriesA0(db, new Map());
    tracker.setDatabase(db);
    server = new OrchestratorToolsRpcServer({ userDataPath: '/tmp', operatorDbPath: '/tmp/unused-maintenance-tests.db',
      isKnownLocalInstance: id => id === 'caller', registerCleanup: () => undefined, toolFactory: () => [] });
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const client = (instanceId = 'caller') => ({ call: (method: string, payload: Record<string, unknown>) =>
    server.handleRequest({ jsonrpc: '2.0', id: 1, method, params: { instanceId, payload } }) });

  it('reports, restores and undoes with the tracker following the database', async () => {
    const out: string[] = [];
    const stdout = (text: string) => { out.push(text); };
    await runCostHistoryCli(['status'], { client: client(), stdout });
    expect(out.pop()).toBe('1 of 2 checked rows differ from their originals: $0.45 recorded versus $0.75 original.\n');
    expect(dbTotal(db)).toBeCloseTo(1.7, 10);

    await runCostHistoryCli(['restore'], { client: client(), stdout });
    expect(out.pop()).toBe('Restored 1 rows ($0.15 → $0.45).\n');
    expect(dbTotal(db)).toBeCloseTo(2, 10);
    expect(tracker.getSummary().totalCost).toBeCloseTo(2, 10);
    await runCostHistoryCli(['restore'], { client: client(), stdout });
    expect(out.pop()).toBe('Nothing to restore: recorded history already matches its originals.\n');

    await runCostHistoryCli(['undo'], { client: client(), stdout });
    expect(out.pop()).toBe('Undid the restoration of 1 rows ($0.45 → $0.15).\n');
    expect(dbTotal(db)).toBeCloseTo(1.7, 10);
    expect(tracker.getSummary().totalCost).toBeCloseTo(1.7, 10);
  });

  it('refuses an unknown caller before writing anything', async () => {
    await expect(runCostHistoryCli(['restore'], { client: client('unknown'), stdout: () => undefined }))
      .rejects.toThrow('unknown orchestrator-tools instance');
    expect(dbTotal(db)).toBeCloseTo(1.7, 10);
  });

  it('prints the About card data for the running app', async () => {
    const out: string[] = [];
    await runAboutCli(['--json'], { client: client(), stdout: text => { out.push(text); } });
    expect(JSON.parse(out[0])).toMatchObject({ version: '0.1.0', dataFolder: '/fixture/data',
      migrations: [{ name: 'Memory database' }, { name: 'Loops and queue', level: null }] });
    expect(JSON.parse(out[0]).migrations[0].level).not.toBeNull();
  });
});
