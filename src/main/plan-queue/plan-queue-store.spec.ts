import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { LOOP_SCHEMA_VERSION, runLoopMigrations, runLoopMigrationsUpTo } from '../orchestration/loop-schema';
import { PLAN_QUEUE_AUTO_STATE_MIGRATION } from './plan-queue-migrations';
import { claimDocumentsAndCreateItems } from './plan-queue-run-start';
import { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

let driver: SqliteDriver;
let store: PlanQueueStore;

function makeRun(overrides: Partial<PlanQueueRun> = {}): PlanQueueRun {
  return {
    id: 'run-1',
    parentInstanceId: 'parent-1',
    parentHistoryThreadId: 'thread-1',

    kind: 'plans',
    workspaceCwd: '/repo',
    status: 'running',
    config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
    relaxation: null,
    workerProvider: 'claude',
    workerModel: null,
    startedAt: 1_000,
    endedAt: null,
    ...overrides,
  };
}

function makeItem(overrides: Partial<PlanQueueItem> = {}): PlanQueueItem {
  return {
    id: 'item-1',
    runId: 'run-1',
    sourceRef: '/repo/docs/plans/a_plan.md',
    sourceKind: 'markdown',
    sortKey: '',
    state: 'discovered',
    roundActivity: [],
    round: 0,
    erroredRounds: 0,
    landingRefusals: 0,
    baseConflicts: 0,
    branchName: null,
    worktreePath: null,
    baseCommit: null,
    checkpointCommit: null,
    verifiedMainCommit: null,
    landedCommit: null,
    workerInstanceId: null,
    verifierInstanceId: null,
    question: null,
    answer: null,
    parkReason: null,
    detail: null,
    heldAt: null,
    pendingInstruction: null,
    verdict: null,
    createdAt: 2_000,
    updatedAt: 2_000,
    ...overrides,
  };
}

beforeEach(() => {
  driver = new Database(':memory:') as unknown as SqliteDriver;
  driver.exec('PRAGMA foreign_keys = ON');
  runLoopMigrations(driver);
  store = new PlanQueueStore(driver, () => 9_000);
});

afterEach(() => {
  driver.close();
});

describe('PlanQueueStore', () => {
  it('keeps batching disabled for an older plans run with no saved batch size', () => {
    driver.prepare(`INSERT INTO plan_queue_runs
      (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
      VALUES ('legacy-batch', 'parent', 'plans', '/repo', 'paused', '{}', 1, 1)`).run();
    expect(store.getRun('legacy-batch')?.config.checkBatchSize).toBe(1);
    expect(new PlanQueueStore(driver).listActiveRuns().find(run => run.id === 'legacy-batch')?.config.checkBatchSize).toBe(1);
  });

  it('keeps a run on this Mac across a fresh store, and reads a run saved before the option as not kept', () => {
    store.upsertRun(makeRun({ id: 'kept', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, keepOnThisMac: true } }));
    store.upsertRun(makeRun({ id: 'default' }));
    driver.prepare(`INSERT INTO plan_queue_runs
      (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
      VALUES ('legacy-mac', 'parent', 'plans', '/repo', 'paused', '{}', 1, 1)`).run();
    const fresh = new PlanQueueStore(driver);
    expect(fresh.getRun('kept')?.config.keepOnThisMac).toBe(true);
    expect(fresh.getRun('default')?.config.keepOnThisMac).toBeUndefined();
    expect(fresh.getRun('legacy-mac')?.config.keepOnThisMac).toBeUndefined();
  });

  it('round-trips the close-out flag, and reads a job saved without it as an ordinary job', () => {
    store.upsertRun(makeRun());
    store.upsertItem(makeItem({ closeIt: true }));
    store.upsertItem(makeItem({ id: 'item-2', sourceRef: '/repo/docs/plans/b_plan.md' }));
    expect(new PlanQueueStore(driver).getItem('item-1')?.closeIt).toBe(true);
    expect(new PlanQueueStore(driver).getItem('item-2')).not.toHaveProperty('closeIt');
    // A later save keeps it, and the column holds 0 or 1.
    store.upsertItem({ ...store.getItem('item-1')!, state: 'queued' });
    expect(store.getItem('item-1')?.closeIt).toBe(true);
    expect(driver.prepare('SELECT id, close_it FROM plan_queue_items ORDER BY id').all()).toEqual([{ id: 'item-1', close_it: 1 }, { id: 'item-2', close_it: 0 }]);
  });

  it('adds the close-out column to an older database with default 0, once, and a second run does nothing', () => {
    const old = new Database(':memory:') as unknown as SqliteDriver;
    try {
      runLoopMigrationsUpTo(old, 64);
      old.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
        VALUES ('run-old', 'parent', 'plans', '/repo', 'running', '{}', 1, 1)`).run();
      old.prepare(`INSERT INTO plan_queue_items (id, run_id, document_path, state, created_at, updated_at) VALUES ('old', 'run-old', '/repo/a_plan.md', 'queued', 1, 1)`).run();
      expect(old.prepare('PRAGMA table_info(plan_queue_items)').all<{ name: string }>().some(column => column.name === 'close_it')).toBe(false);
      runLoopMigrations(old);
      expect(old.prepare('SELECT close_it FROM plan_queue_items').all()).toEqual([{ close_it: 0 }]);
      expect(new PlanQueueStore(old).getItem('old')).not.toHaveProperty('closeIt');
      expect(() => runLoopMigrations(old)).not.toThrow();
    } finally { old.close(); }
  });

  it('round-trips a saved usage move, and reads a job saved without one as having none', () => {
    store.upsertRun(makeRun());
    const usageMove = { worker: { provider: 'codex', model: 'gpt-6.1-sol', accountProfileIds: ['acct'] }, avoidCheckers: ['claude'] };
    store.upsertItem(makeItem({ usageMove }));
    store.upsertItem(makeItem({ id: 'item-2', sourceRef: '/repo/docs/plans/b_plan.md' }));
    expect(new PlanQueueStore(driver).getItem('item-1')?.usageMove).toEqual(usageMove);
    expect(new PlanQueueStore(driver).getItem('item-2')).not.toHaveProperty('usageMove');
    // A later save keeps it, and a save that drops it clears the column.
    store.upsertItem({ ...store.getItem('item-1')!, state: 'queued' });
    expect(store.getItem('item-1')?.usageMove).toEqual(usageMove);
    store.upsertItem({ ...store.getItem('item-1')!, usageMove: undefined });
    expect(driver.prepare('SELECT id, usage_move_json FROM plan_queue_items ORDER BY id').all()).toEqual([{ id: 'item-1', usage_move_json: null }, { id: 'item-2', usage_move_json: null }]);
  });

  it('adds the usage-move column to an older database, once, and a second run does nothing', () => {
    const old = new Database(':memory:') as unknown as SqliteDriver;
    try {
      runLoopMigrationsUpTo(old, 65);
      old.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
        VALUES ('run-old', 'parent', 'plans', '/repo', 'running', '{}', 1, 1)`).run();
      old.prepare(`INSERT INTO plan_queue_items (id, run_id, document_path, state, created_at, updated_at) VALUES ('old', 'run-old', '/repo/a_plan.md', 'queued', 1, 1)`).run();
      expect(old.prepare('PRAGMA table_info(plan_queue_items)').all<{ name: string }>().some(column => column.name === 'usage_move_json')).toBe(false);
      runLoopMigrations(old);
      expect(old.prepare('SELECT usage_move_json FROM plan_queue_items').all()).toEqual([{ usage_move_json: null }]);
      expect(new PlanQueueStore(old).getItem('old')).not.toHaveProperty('usageMove');
      expect(() => runLoopMigrations(old)).not.toThrow();
    } finally { old.close(); }
  });

  it('keeps recovery locations across stale status writes and a fresh store', () => {
    store.upsertRun(makeRun());
    const stale = makeItem({ state: 'parked' });
    store.upsertItem(stale);
    const receipt = 'Orphan checkout retained at /repo/.worktrees/queue-quarantine/owned/checkout\n';
    store.upsertItem({ ...stale, detail: receipt });
    store.upsertItem({ ...stale, state: 'queued', detail: null });
    expect(new PlanQueueStore(driver).getItem(stale.id)?.detail).toBe(receipt);
    store.upsertItem({ ...stale, state: 'verifying', detail: 'A new checker status' });
    expect(store.getItem(stale.id)?.detail).toBe(receipt + 'A new checker status');
  });

  it('keeps the planning note through later status changes that clear the status line', () => {
    store.upsertRun(makeRun());
    const item = makeItem({ state: 'working', planningNote: 'docs/plans/x_history.md was moved.' });
    store.upsertItem(item);
    store.upsertItem({ ...store.getItem(item.id)!, state: 'awaiting-slot', detail: null });
    expect(store.getItem(item.id)).toMatchObject({ state: 'awaiting-slot', detail: null, planningNote: 'docs/plans/x_history.md was moved.' });
    expect(makeItem()).not.toHaveProperty('planningNote');
    store.upsertItem(makeItem({ id: 'item-2', sourceRef: '/repo/docs/plans/b_plan.md' }));
    expect(store.getItem('item-2')).not.toHaveProperty('planningNote');
  });

  it('retains every distinct location and never downgrades a confirmed move to planned', () => {
    store.upsertRun(makeRun());
    const item = makeItem();
    const first = '/repo/.worktrees/queue-quarantine/one/checkout';
    const second = '/repo/.worktrees/queue-quarantine/two/checkout';
    store.upsertItem({ ...item, detail: `Orphan checkout recovery location: ${first}\n` });
    store.upsertItem({ ...item, detail: `Orphan checkout retained at ${first}\n` });
    store.upsertItem({ ...item, detail: `Orphan checkout recovery location: ${first}\nOrphan checkout retained at ${second}\n` });
    expect(store.getItem(item.id)?.detail).toBe(
      `Orphan checkout retained at ${first}\nOrphan checkout retained at ${second}\n`,
    );
  });

  it('bounds replaceable status text while preserving complete recovery evidence', () => {
    store.upsertRun(makeRun());
    const item = makeItem();
    const receipt = 'Orphan checkout retained at /repo/.worktrees/queue-quarantine/owned/checkout\n';
    store.upsertItem({ ...item, detail: receipt });
    store.upsertItem({ ...item, detail: 'x'.repeat(8000) });
    const detail = store.getItem(item.id)!.detail!;
    expect(detail).toHaveLength(8000);
    expect(detail).toBe(receipt + 'x'.repeat(8000 - receipt.length));
  });

  it('rolls back state and evidence when an additional location exceeds the bounded field', () => {
    store.upsertRun(makeRun());
    const item = makeItem({ state: 'parked' });
    const first = `Orphan checkout retained at /${'a'.repeat(3970)}\n`;
    const second = `Orphan checkout retained at /${'b'.repeat(3970)}\n`;
    store.upsertItem({ ...item, detail: first + second });
    const before = store.getItem(item.id);
    expect(() => store.upsertItem({ ...item, state: 'queued', detail: 'Orphan checkout recovery location: /another/checkout\n' })).toThrow('Recovery receipts exceed');
    expect(store.getItem(item.id)).toEqual(before);
  });

  it('round-trips parent thread and updates both ownership fields on rebind/adoption', () => {
    store.upsertRun(makeRun({ parentHistoryThreadId: 'history-original' }));
    expect(store.getRun('run-1')?.parentHistoryThreadId).toBe('history-original');
    store.setRunParent('run-1', 'restored-parent', 'history-adopted');
    expect(store.getRun('run-1')).toMatchObject({ parentInstanceId: 'restored-parent', parentHistoryThreadId: 'history-adopted' });
  });
  it('adds parent thread with null for pre-migration rows, retaining data and old ownership', () => {
    const version = driver.prepare("SELECT version FROM loop_migrations WHERE name LIKE '%_plan_queue_runs_parent_thread'").get<{ version: number }>()?.version;
    expect(version).toEqual(expect.any(Number));
    const old = new Database(':memory:') as unknown as SqliteDriver;
    try {
      runLoopMigrationsUpTo(old, version! - 1);
      old.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
        VALUES ('old-run', 'old-parent', 'plans', '/repo', 'running', '{}', 1000, 1000)`).run();
      runLoopMigrations(old);
      expect(new PlanQueueStore(old).getRun('old-run')).toMatchObject({ parentInstanceId: 'old-parent', parentHistoryThreadId: null, startedAt: 1000 });
      runLoopMigrations(old);
      expect(old.prepare('SELECT COUNT(*) AS n FROM plan_queue_runs').get<{ n: number }>()?.n).toBe(1);
    } finally { old.close(); }
  });
  it.each(['preparing', 'working', 'fixing', 'verifying', 'landing'] as const)(
    'hasActiveWork counts %s only in a running run', state => {
      store.upsertRun(makeRun()); store.upsertItem(makeItem({ state }));
      expect(store.hasActiveWork()).toBe(true);
      store.upsertRun(makeRun({ status: 'paused' }));
      expect(store.hasActiveWork()).toBe(false);
    },
  );
  it.each(['needs-answer', 'parked', 'queued', 'discovered', 'landed'] as const)(
    'hasActiveWork ignores %s items', state => {
      store.upsertRun(makeRun()); store.upsertItem(makeItem({ state }));
      expect(store.hasActiveWork()).toBe(false);
    },
  );

  it('applies a held migration to a database that already has later ones', () => {
    const live = new Database(':memory:') as unknown as SqliteDriver;
    runLoopMigrations(live);
    live.prepare('DELETE FROM loop_migrations WHERE version = 45').run();
    live.exec('ALTER TABLE plan_queue_items DROP COLUMN landing_wait_since; ALTER TABLE plan_queue_items DROP COLUMN landing_wait_paths;');
    runLoopMigrations(live);
    const columns = live.prepare(`SELECT name FROM pragma_table_info('plan_queue_items')`).all<{ name: string }>().map(row => row.name);
    expect(columns).toEqual(expect.arrayContaining(['landing_wait_since', 'landing_wait_paths', 'discarded_at']));
    live.close();
  });

  it('applies migration 17 on top of a version-16 database without touching existing rows', () => {
    const old = new Database(':memory:') as unknown as SqliteDriver;
    runLoopMigrationsUpTo(old, 16);
    old
      .prepare(
        `INSERT INTO loop_runs (id, chat_id, config_json, status, started_at, total_iterations)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('legacy', 'chat', '{}', 'completed', 1, 1);

    runLoopMigrations(old);

    const tables = old
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'plan_queue_%'")
      .all<{ name: string }>()
      .map((r) => r.name)
      .sort();
    expect(tables).toEqual(['plan_queue_capability_origins', 'plan_queue_capability_repairs', 'plan_queue_checker_health', 'plan_queue_goal_rounds', 'plan_queue_goals', 'plan_queue_item_events', 'plan_queue_item_pins', 'plan_queue_items', 'plan_queue_james_answers', 'plan_queue_linear_tickets', 'plan_queue_measure_state', 'plan_queue_replay_cases', 'plan_queue_replay_results', 'plan_queue_replay_runs', 'plan_queue_runs', 'plan_queue_set_aside_members', 'plan_queue_set_aside_requests', 'plan_queue_set_aside_starts', 'plan_queue_spend', 'plan_queue_step_landings', 'plan_queue_triage_decisions', 'plan_queue_verdicts']);
    expect(old.prepare('SELECT COUNT(*) AS n FROM loop_runs').get<{ n: number }>()?.n).toBe(1);
    old.close();
  });

  it('round-trips a run including its relaxation snapshot', () => {
    const run = makeRun({
      relaxation: { entries: [{ key: 'computerUseAutonomyLevel', original: 'ask', applied: 'trusted' }] },
    });
    store.upsertRun(run);

    expect(store.getRun('run-1')).toEqual(run);
    expect(store.listRunsWithRelaxation().map((r) => r.id)).toEqual(['run-1']);

    store.upsertRun({ ...run, relaxation: null, status: 'completed', endedAt: 5_000 });
    expect(store.listRunsWithRelaxation()).toEqual([]);
    expect(store.listActiveRuns()).toEqual([]);
    expect(store.getRun('run-1')?.endedAt).toBe(5_000);
  });

  it('repoints a run at its restored parent, and a stale snapshot save cannot undo it', () => {
    const run = makeRun();
    store.upsertRun(run);
    store.setRunParent('run-1', 'parent-restored', null);
    store.upsertRun({ ...run, status: 'paused', parentHistoryThreadId: null });

    expect(store.getRun('run-1')).toMatchObject({
      parentInstanceId: 'parent-restored', parentHistoryThreadId: 'thread-1', status: 'paused',
    });
  });

  it('records the parent thread for a run that started without one', () => {
    store.upsertRun(makeRun({ parentHistoryThreadId: null }));
    store.setRunParent('run-1', 'parent-1', 'thread-found');

    expect(store.getRun('run-1')?.parentHistoryThreadId).toBe('thread-found');
  });

  it('round-trips an item with question, verdict and git ownership', () => {
    store.upsertRun(makeRun());
    const item = makeItem({
      state: 'verifying',
      round: 2,
      erroredRounds: 1,
      landingRefusals: 1,
      branchName: 'queue/a',
      worktreePath: '/repo/.worktrees/queue-a',
      baseCommit: 'aaa',
      checkpointCommit: 'bbb',
      verifiedMainCommit: 'ccc',
      workerInstanceId: 'w1',
      verifierInstanceId: 'v1',
      question: { question: 'Approved?', options: [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }] },
      answer: 'y',
      verdict: {
        verdict: 'FAIL',
        findings: [{ severity: 'high', confidence: 80, summary: 'missing test' }],
        gatesRun: [{ command: 'npx tsc --noEmit', exitCode: 0 }],
        documentComplete: true,
        needJames: [],
      },
    });
    store.upsertItem(item);

    expect(store.getItem('item-1')).toEqual({ ...item, updatedAt: 9_000 });
    expect(store.findItemByInstance('v1')?.id).toBe('item-1');
    expect(store.findItemByInstance('w1')?.id).toBe('item-1');
    expect(store.findItemByInstance('nobody')).toBeNull();
  });


  it('persists and clears hold time and pending instructions while retaining saved work', () => {
    store.upsertRun(makeRun({ status: 'paused' }));
    const item = makeItem({
      state: 'queued', heldAt: 8_000,
      pendingInstruction: 'Fix the checker findings in the existing branch.\nKeep its checkpoint.',
      branchName: 'queue/held-work', worktreePath: '/repo/.worktrees/held-work', checkpointCommit: 'saved-checkpoint',
    });
    store.upsertItem(item);
    expect(store.getItem(item.id)).toEqual({ ...item, updatedAt: 9_000 });
    expect(store.listItems(item.runId)[0]).toMatchObject({ heldAt: 8_000, pendingInstruction: item.pendingInstruction });

    store.upsertItem({ ...item, state: 'working', heldAt: null, pendingInstruction: null });
    expect(store.getItem(item.id)).toMatchObject({
      state: 'working', heldAt: null, pendingInstruction: null,
      branchName: item.branchName, worktreePath: item.worktreePath, checkpointCommit: item.checkpointCommit,
    });
  });

  it('upgrades v22 to v23 without altering existing rows, and repeats safely', () => {
    const old = new Database(':memory:') as unknown as SqliteDriver;
    try {
      runLoopMigrationsUpTo(old, 22);
      old.prepare(`INSERT INTO plan_queue_runs
        (id, parent_instance_id, parent_history_thread_id, kind, workspace_cwd, status, config_json, worker_provider, started_at, updated_at)
        VALUES ('legacy-run', 'legacy-parent', 'legacy-thread', 'plans', '/repo', 'paused', '{}', 'claude', 1000, 1100)`).run();
      old.prepare(`INSERT INTO plan_queue_items
        (id, run_id, document_path, state, round, errored_rounds, landing_refusals, branch_name, worktree_path, checkpoint_commit, detail, created_at, updated_at, tokens, cost_usd)
        VALUES ('legacy-item', 'legacy-run', '/repo/old_plan.md', 'fixing', 2, 1, 1, 'queue/legacy', '/repo/.worktrees/legacy', 'checkpoint', 'Keep these findings', 2000, 2100, 123, 1.25)`).run();
      const runBefore = old.prepare('SELECT * FROM plan_queue_runs').get<Record<string, unknown>>();
      const itemBefore = old.prepare('SELECT * FROM plan_queue_items').get<Record<string, unknown>>();
      const columnsBefore = old.prepare('PRAGMA table_info(plan_queue_items)').all<{ name: string }>().map(column => column.name);
      expect(columnsBefore).not.toContain('held_at');
      expect(columnsBefore).not.toContain('pending_instruction');

      runLoopMigrations(old);
      expect(old.prepare('SELECT * FROM plan_queue_runs').get()).toEqual({ ...runBefore, unpriced_tokens: 0, hold_reason: null });
      expect(old.prepare('SELECT * FROM plan_queue_items').get()).toEqual({ ...itemBefore, source_kind: 'markdown', sort_key: '', held_at: null, pending_instruction: null, worker_provider: null, worker_model: null, stepped_up_at: null, worker_session_json: null, unpriced_tokens: 0, livetest_port: null, base_conflicts: 0, discarded_at: null, discarded_by: null, discard_ref_expires_at: null, landing_wait_since: null, landing_wait_paths: null, landing_automatic: 0, worker_report_json: null, round_activity_json: null, section: null, planning_note: null, remote_json: null, close_it: 0, usage_move_json: null, land_anyway_json: null, auto_json: null });
      const upgraded = new PlanQueueStore(old);
      expect(upgraded.getItem('legacy-item')).toMatchObject({ heldAt: null, pendingInstruction: null, state: 'fixing', round: 2 });

      const heldItem = { ...upgraded.getItem('legacy-item')!, state: 'queued' as const, heldAt: 3000, pendingInstruction: 'Continue saved findings' };
      upgraded.upsertItem(heldItem);
      const heldSnapshot = upgraded.getItem('legacy-item');
      expect(() => runLoopMigrations(old)).not.toThrow();
      expect(upgraded.getItem('legacy-item')).toEqual(heldSnapshot);
      expect(old.prepare('SELECT COUNT(*) AS n FROM plan_queue_runs').get<{ n: number }>()?.n).toBe(1);
      expect(old.prepare('SELECT COUNT(*) AS n FROM plan_queue_items').get<{ n: number }>()?.n).toBe(1);
      expect(old.prepare('SELECT COUNT(*) AS n FROM loop_migrations WHERE version = 23').get<{ n: number }>()?.n).toBe(1);
    } finally { old.close(); }
  });

  it('reads a run stored with the old single-worker routing as a one-choice ranked list', () => {
    const legacy = (id: string, worker: unknown) => driver.prepare(`INSERT INTO plan_queue_runs
      (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
      VALUES (?, 'p', 'plans', '/repo', 'running', ?, 1, 1)`).run(id, JSON.stringify({ routing: { worker, verifiers: [{ provider: 'codex' }], checkersChosenBy: 'saved' } }));
    legacy('legacy-one', { provider: 'claude', model: 'opus', accountProfileIds: ['max-a'] });
    legacy('legacy-auto', null);
    expect(store.getRun('legacy-one')?.config.routing).toEqual({
      workers: [{ provider: 'claude', model: 'opus', accountProfileIds: ['max-a'] }], verifiers: [{ provider: 'codex' }], checkersChosenBy: 'saved',
    });
    expect(store.getRun('legacy-auto')?.config.routing).toEqual({ workers: [], verifiers: [{ provider: 'codex' }], checkersChosenBy: 'saved' });
    // Saved again, the run is written in the new shape.
    store.upsertRun(store.getRun('legacy-one')!);
    expect(JSON.parse(driver.prepare('SELECT config_json FROM plan_queue_runs WHERE id = ?').get<{ config_json: string }>('legacy-one')!.config_json).routing)
      .toEqual({ workers: [{ provider: 'claude', model: 'opus', accountProfileIds: ['max-a'] }], verifiers: [{ provider: 'codex' }], checkersChosenBy: 'saved' });
  });

  it('records what an item\'s worker ran on, and clears it when a new worker reports no model', () => {
    store.upsertRun(makeRun());
    const item = makeItem();
    store.upsertItem({ ...item, workerProvider: 'codex', workerModel: 'gpt-6.1-sol' });
    expect(store.getItem(item.id)).toMatchObject({ workerProvider: 'codex', workerModel: 'gpt-6.1-sol' });
    store.upsertItem({ ...store.getItem(item.id)!, workerProvider: 'claude', workerModel: undefined });
    expect(store.getItem(item.id)).toMatchObject({ workerProvider: 'claude' });
    expect(store.getItem(item.id)?.workerModel).toBeUndefined();
  });

  it('upgrades v23 to v24 with no recorded worker route, and repeats safely', () => {
    const old = new Database(':memory:') as unknown as SqliteDriver;
    try {
      runLoopMigrationsUpTo(old, 23);
      old.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
        VALUES ('run-23', 'p', 'plans', '/repo', 'running', '{}', 1, 1)`).run();
      old.prepare(`INSERT INTO plan_queue_items (id, run_id, document_path, state, round, errored_rounds, created_at, updated_at)
        VALUES ('item-23', 'run-23', '/repo/a_plan.md', 'awaiting-slot', 1, 0, 2, 2)`).run();
      const before = old.prepare('SELECT * FROM plan_queue_items').get<Record<string, unknown>>();
      runLoopMigrations(old);
      expect(old.prepare('SELECT * FROM plan_queue_items').get()).toEqual({ ...before, source_kind: 'markdown', sort_key: '', worker_provider: null, worker_model: null, stepped_up_at: null, worker_session_json: null, unpriced_tokens: 0, livetest_port: null, base_conflicts: 0, discarded_at: null, discarded_by: null, discard_ref_expires_at: null, landing_wait_since: null, landing_wait_paths: null, landing_automatic: 0, worker_report_json: null, round_activity_json: null, section: null, planning_note: null, remote_json: null, close_it: 0, usage_move_json: null, land_anyway_json: null, auto_json: null });
      const upgraded = new PlanQueueStore(old);
      expect(upgraded.getItem('item-23')).not.toHaveProperty('workerProvider');
      expect(() => runLoopMigrations(old)).not.toThrow();
      expect(old.prepare('SELECT COUNT(*) AS n FROM loop_migrations WHERE version = 24').get<{ n: number }>()?.n).toBe(1);
    } finally { old.close(); }
  });

  it('records when an item was handed to the step-up worker and keeps it across later saves', () => {
    store.upsertRun(makeRun());
    store.upsertItem(makeItem());
    expect(store.getItem('item-1')).not.toHaveProperty('steppedUpAt');
    store.upsertItem({ ...store.getItem('item-1')!, state: 'fixing', steppedUpAt: 4_000 });
    expect(store.getItem('item-1')?.steppedUpAt).toBe(4_000);
    store.upsertItem({ ...store.getItem('item-1')!, state: 'parked', round: 0 });
    expect(store.getItem('item-1')?.steppedUpAt).toBe(4_000);
  });

  it('upgrades v24 to v25 with no recorded handover, and repeats safely', () => {
    const old = new Database(':memory:') as unknown as SqliteDriver;
    try {
      runLoopMigrationsUpTo(old, 24);
      old.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
        VALUES ('run-24', 'p', 'plans', '/repo', 'running', '{}', 1, 1)`).run();
      old.prepare(`INSERT INTO plan_queue_items (id, run_id, document_path, state, round, errored_rounds, worker_provider, worker_model, created_at, updated_at)
        VALUES ('item-24', 'run-24', '/repo/a_plan.md', 'parked', 3, 0, 'claude', 'haiku', 2, 2)`).run();
      const before = old.prepare('SELECT * FROM plan_queue_items').get<Record<string, unknown>>();
      expect(Object.keys(before!)).not.toContain('stepped_up_at');
      runLoopMigrations(old);
      expect(old.prepare('SELECT * FROM plan_queue_items').get()).toEqual({ ...before, source_kind: 'markdown', sort_key: '', stepped_up_at: null, worker_session_json: null, unpriced_tokens: 0, livetest_port: null, base_conflicts: 0, discarded_at: null, discarded_by: null, discard_ref_expires_at: null, landing_wait_since: null, landing_wait_paths: null, landing_automatic: 0, worker_report_json: null, round_activity_json: null, section: null, planning_note: null, remote_json: null, close_it: 0, usage_move_json: null, land_anyway_json: null, auto_json: null });
      const upgraded = new PlanQueueStore(old);
      expect(upgraded.getItem('item-24')).toMatchObject({ state: 'parked', round: 3, workerProvider: 'claude', workerModel: 'haiku' });
      expect(upgraded.getItem('item-24')).not.toHaveProperty('steppedUpAt');
      expect(() => runLoopMigrations(old)).not.toThrow();
      expect(old.prepare('SELECT COUNT(*) AS n FROM loop_migrations WHERE version = 25').get<{ n: number }>()?.n).toBe(1);
    } finally { old.close(); }
  });

  it('snapshots every active run with bounded recent history, sorted and without duplicates', () => {
    store.upsertRun(makeRun({ id: 'old-running', startedAt: 1 }));
    store.upsertRun(makeRun({ id: 'old-paused', status: 'paused', startedAt: 2, kind: 'livetests' }));
    store.upsertItem(makeItem({ runId: 'old-running', heldAt: null, pendingInstruction: null }));
    for (let index = 0; index < 55; index++) {
      store.upsertRun(makeRun({ id: `terminal-${index}`, status: index % 2 ? 'completed' : 'cancelled', startedAt: 100 + index }));
    }
    expect(store.listRuns(50)).toHaveLength(50);
    const snapshot = store.listRunSnapshots(50);
    expect(snapshot).toHaveLength(52);
    expect(snapshot.slice(-2).map(entry => [entry.run.id, entry.run.kind])).toEqual([['old-paused', 'livetests'], ['old-running', 'plans']]);
    expect(snapshot.at(-1)?.items).toEqual([{ ...makeItem({ runId: 'old-running' }), updatedAt: 9000 }]);
    expect(snapshot.filter(entry => ['completed', 'cancelled'].includes(entry.run.status))).toHaveLength(50);
    expect(snapshot.map(entry => entry.run.startedAt)).toEqual(snapshot.map(entry => entry.run.startedAt).sort((a, b) => b - a));

    store.upsertRun(makeRun({ id: 'recent-running', startedAt: 200 }));
    const overlapping = store.listRunSnapshots(50);
    expect(overlapping.filter(entry => entry.run.id === 'recent-running')).toHaveLength(1);
    expect(new Set(overlapping.map(entry => entry.run.id)).size).toBe(overlapping.length);
    expect(overlapping.filter(entry => ['completed', 'cancelled'].includes(entry.run.status))).toHaveLength(49);
    expect(overlapping[0].run.id).toBe('recent-running');
    // Deterministic ordering also covers equal start times.
    store.upsertRun(makeRun({ id: 'recent-z', startedAt: 200 }));
    expect(store.listRunSnapshots(1).slice(0, 2).map(entry => entry.run.id)).toEqual(['recent-z', 'recent-running']);
  });

  it('includes every terminal run with parked documents while bounding inert history', () => {
    store.upsertRun(makeRun({ id: 'old-completed', status: 'completed', startedAt: 1 }));
    store.upsertRun(makeRun({ id: 'old-cancelled', status: 'cancelled', kind: 'livetests', startedAt: 2 }));
    store.upsertItem(makeItem({ id: 'retained', runId: 'old-completed', state: 'parked', branchName: 'queue/retained', parkReason: 'round-limit' }));
    store.upsertItem(makeItem({ id: 'second-parked', runId: 'old-completed', sourceRef: '/repo/second_plan.md', state: 'parked' }));
    store.upsertItem(makeItem({ id: 'branchless', runId: 'old-cancelled', state: 'parked', parkReason: 'triage-failed' }));
    for (let index = 0; index < 55; index++) {
      store.upsertRun(makeRun({ id: `inert-${index}`, status: index % 2 ? 'completed' : 'cancelled', startedAt: 100 + index }));
    }
    const snapshot = store.listRunSnapshots(50);
    expect(snapshot).toHaveLength(52);
    expect(snapshot.filter(entry => entry.run.id.startsWith('inert-'))).toHaveLength(50);
    expect(snapshot.slice(-2).map(entry => [entry.run.id, entry.run.kind])).toEqual([['old-cancelled', 'livetests'], ['old-completed', 'plans']]);
    expect(snapshot.find(entry => entry.run.id === 'old-cancelled')?.items[0]).toMatchObject({ branchName: null, state: 'parked', parkReason: 'triage-failed' });
    expect(snapshot.find(entry => entry.run.id === 'old-completed')?.items).toHaveLength(2);
    expect(snapshot.filter(entry => entry.run.id === 'old-completed')).toHaveLength(1);
    expect(store.listRuns(50).every(entry => entry.id.startsWith('inert-'))).toBe(true);

    store.upsertRun(makeRun({ id: 'recent-parked', status: 'completed', startedAt: 200 }));
    store.upsertItem(makeItem({ id: 'recent-document', runId: 'recent-parked', state: 'parked' }));
    const overlapping = store.listRunSnapshots(50);
    expect(overlapping.filter(entry => entry.run.id === 'recent-parked')).toHaveLength(1);
    expect(overlapping.filter(entry => entry.run.id.startsWith('inert-'))).toHaveLength(49);
    expect(overlapping.map(entry => entry.run.startedAt)).toEqual(overlapping.map(entry => entry.run.startedAt).sort((a, b) => b - a));
  });

  it('bulk-loads items in one read transaction for more active runs than a small IN parameter limit', () => {
    for (let index = 0; index < 1100; index++) {
      const id = `active-${index}`;
      store.upsertRun(makeRun({ id, startedAt: index }));
      store.upsertItem(makeItem({ id: `document-${index}`, runId: id }));
    }
    store.upsertRun(makeRun({ id: 'newest-history', status: 'completed', startedAt: 2000 }));
    store.history.recordChecklistRun(store.getItem('document-0')!, ['document-0']);
    const prepare = vi.spyOn(driver, 'prepare');
    const transaction = vi.spyOn(driver, 'transaction');
    try {
      const snapshot = store.listRunSnapshots(1);
      expect(snapshot).toHaveLength(1101);
      expect(snapshot.flatMap(entry => entry.items)).toHaveLength(1100);
      expect(snapshot.filter(entry => entry.run.status === 'completed')).toHaveLength(1);
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(snapshot.find(entry => entry.run.id === 'active-0')?.items[0].runId).toBe('active-0');
      expect(snapshot.find(entry => entry.run.id === 'active-0')?.checks).toEqual({ runs: 1, jobs: 1 });
      expect(snapshot.find(entry => entry.run.id === 'active-1')?.checks).toBeUndefined();
    } finally { prepare.mockRestore(); transaction.mockRestore(); }
  });

  it('lists only items that own a branch or worktree', () => {
    store.upsertRun(makeRun());
    store.upsertItem(makeItem({ id: 'plain' }));
    store.upsertItem(
      makeItem({ id: 'owner', sourceRef: '/repo/docs/plans/b_plan.md', branchName: 'queue/b' }),
    );

    expect(store.listItemsWithGitOwnership().map((i) => i.id)).toEqual(['owner']);
    expect(store.listItems('run-1').map((i) => i.id).sort()).toEqual(['owner', 'plain']);
  });

  it('lists each folder holding a queued document or its linked spec once, including ended runs and finished jobs', () => {
    store.upsertRun(makeRun());
    store.upsertRun(makeRun({ id: 'run-2', status: 'completed', endedAt: 2_000 }));
    store.upsertItem(makeItem({ id: 'a', state: 'landed' }));
    store.upsertItem(makeItem({ id: 'b', sourceRef: '/repo/docs/plans/b_plan.md' }));
    store.upsertItem(makeItem({ id: 'c', runId: 'run-2', sourceRef: '/other/notes/c_livetest.md', state: 'skipped' }));

    // Closing a plan retires a spec kept in the sibling specs folder, which leaves its copy there.
    expect(store.listDocumentFolders().sort()).toEqual(['/other/notes', '/repo/docs/plans', '/repo/docs/specs']);
  });

  it('leaves a ticket out of the document folders, since its reference is not a path the recovery sweep could read', () => {
    store.upsertRun(makeRun());
    store.upsertItem(makeItem({ id: 'doc', sourceRef: '/repo/docs/plans/b_plan.md' }));
    store.upsertItem(makeItem({ id: 'ticket', sourceRef: 'linear:lin-12', sourceKind: 'linear' }));
    expect(store.listDocumentFolders()).not.toContain('.');
    expect(store.listDocumentFolders().sort()).toEqual(['/repo/docs/plans', '/repo/docs/specs']);
  });

  it('refuses two items for the same document in one run', () => {
    store.upsertRun(makeRun());
    store.upsertItem(makeItem({ id: 'first' }));

    expect(() => store.upsertItem(makeItem({ id: 'second' }))).toThrow();
  });

  it('throws rather than swallowing a failed write', () => {
    expect(() => store.upsertItem(makeItem({ runId: 'no-such-run' }))).toThrow();
  });

  it('deletes items with their run', () => {
    store.upsertRun(makeRun());
    store.upsertItem(makeItem());

    driver.prepare('DELETE FROM plan_queue_runs WHERE id = ?').run('run-1');

    expect(store.getItem('item-1')).toBeNull();
  });
});

it('round-trips and clears the worker\'s completion report, and reads an item stored without one as having none', () => {
  const run = makeRun();
  store.upsertRun(run);
  store.upsertItem(makeItem());
  expect(store.getItem('item-1')!.workerReport ?? null).toBeNull();
  const workerReport = { summary: 'Done.', asBuilt: 'Built it.', checksRun: [{ command: 'npm run lint', exitCode: 0 }],
    deferredChecks: [{ title: 'Live check', steps: 'Run it.', expectedResult: 'It works.', whyDeferred: 'Needs a rebuilt app.' }], followUps: ['Look at X.'] };
  store.upsertItem({ ...store.getItem('item-1')!, workerReport });
  expect(store.getItem('item-1')!.workerReport).toEqual(workerReport);
  store.upsertItem({ ...store.getItem('item-1')!, workerReport: null });
  expect(store.getItem('item-1')!.workerReport ?? null).toBeNull();
});

it('round-trips, clears and tolerates a corrupt record of the computer a job runs on', () => {
  store.upsertRun(makeRun());
  store.upsertItem(makeItem());
  expect(store.getItem('item-1')!.remote).toBeUndefined();
  const remote = { nodeId: 'pc', label: 'the Windows PC', branch: 'queue/a-abc123', lastExchangedCommit: 'a'.repeat(40), turnStartCommit: 'b'.repeat(40), turnId: 'turn-1', instanceId: 'worker-1', sessionId: 'session-there', awaySince: 99 };
  store.upsertItem({ ...store.getItem('item-1')!, remote });
  expect(store.getItem('item-1')!.remote).toEqual(remote);
  store.upsertItem({ ...store.getItem('item-1')!, remote: { ...remote, awaySince: null, lastExchangedCommit: null } });
  expect(store.getItem('item-1')!.remote).toEqual({ ...remote, awaySince: undefined, lastExchangedCommit: null });
  store.upsertItem({ ...store.getItem('item-1')!, remote: null });
  expect(store.getItem('item-1')!.remote).toBeUndefined();
  driver.prepare('UPDATE plan_queue_items SET remote_json = ? WHERE id = ?').run('{not json', 'item-1');
  expect(store.getItem('item-1')!.remote).toBeUndefined();
});

it('round-trips, clears and tolerates corrupt worker conversation records', () => {
  store.upsertRun(makeRun());
  const workerSession = { provider: 'opencode', model: 'mimo-v2.6-pro', accountProfileId: 'account', providerSessionId: 'session', workingDirectory: '/repo/work', recordedAt: 123 };
  store.upsertItem(makeItem({ workerSession }));
  expect(store.getItem('item-1')?.workerSession).toEqual(workerSession);
  store.upsertItem(makeItem());
  expect(store.getItem('item-1')?.workerSession).toBeUndefined();
  driver.prepare('UPDATE plan_queue_items SET worker_session_json = ? WHERE id = ?').run('{invalid', 'item-1');
  expect(store.getItem('item-1')?.workerSession).toBeUndefined();
});

it('upgrades v25 with existing queue work to worker-session storage and repeats safely', () => {
  const old = new Database(':memory:') as unknown as SqliteDriver;
  try {
    runLoopMigrationsUpTo(old, 25);
    old.prepare(`INSERT INTO plan_queue_runs
      (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
      VALUES ('run-25', 'parent', 'plans', '/repo', 'paused', '{}', 100, 200)`).run();
    old.prepare(`INSERT INTO plan_queue_items
      (id, run_id, document_path, state, round, errored_rounds, branch_name, worktree_path, worker_provider,
       worker_model, stepped_up_at, held_at, pending_instruction, created_at, updated_at)
      VALUES ('item-25', 'run-25', '/repo/example_plan.md', 'queued', 2, 1, 'queue/example', '/repo/.worktrees/queue/example',
              'opencode', 'mimo-v2.6-pro', 150, 180, 'Finish the pending repair', 100, 200)`).run();
    const runBefore = old.prepare('SELECT * FROM plan_queue_runs').get<Record<string, unknown>>();
    const itemBefore = old.prepare('SELECT * FROM plan_queue_items').get<Record<string, unknown>>();
    expect(itemBefore).not.toHaveProperty('worker_session_json');
    runLoopMigrations(old);
    expect(old.prepare('SELECT * FROM plan_queue_runs').get()).toEqual({ ...runBefore, unpriced_tokens: 0, hold_reason: null });
    expect(old.prepare('SELECT * FROM plan_queue_items').get()).toEqual({ ...itemBefore, source_kind: 'markdown', sort_key: '', worker_session_json: null, unpriced_tokens: 0, livetest_port: null, base_conflicts: 0, discarded_at: null, discarded_by: null, discard_ref_expires_at: null, landing_wait_since: null, landing_wait_paths: null, landing_automatic: 0, worker_report_json: null, round_activity_json: null, section: null, planning_note: null, remote_json: null, close_it: 0, usage_move_json: null, land_anyway_json: null, auto_json: null });
    const upgraded = new PlanQueueStore(old);
    const item = upgraded.getItem('item-25')!;
    expect(item).toMatchObject({ state: 'queued', round: 2, erroredRounds: 1, heldAt: 180,
      pendingInstruction: 'Finish the pending repair', branchName: 'queue/example', steppedUpAt: 150 });
    expect(item.workerSession).toBeUndefined();
    const workerSession = { provider: 'opencode', model: 'mimo-v2.6-pro', accountProfileId: null,
      providerSessionId: 'conversation', workingDirectory: item.worktreePath!, recordedAt: 300 };
    upgraded.upsertItem({ ...item, workerSession });
    const saved = upgraded.getItem(item.id);
    expect(saved?.workerSession).toEqual(workerSession);
    expect(() => runLoopMigrations(old)).not.toThrow();
    expect(upgraded.getItem(item.id)).toEqual(saved);
    expect(old.prepare('SELECT COUNT(*) AS n FROM loop_migrations WHERE version = ?')
      .get<{ n: number }>(LOOP_SCHEMA_VERSION)?.n).toBe(1);
    expect(old.prepare('SELECT name FROM loop_migrations WHERE version = ?')
      .get<{ name: string }>(LOOP_SCHEMA_VERSION)?.name).toBe('074_plan_queue_goals');
  } finally { old.close(); }
});

describe('what automatic retries keep with a job', () => {
  beforeEach(() => store.upsertRun(makeRun()));
  const saved = (id = 'item-1') => new PlanQueueStore(driver).getItem(id)?.autoRetries;

  it('starts with nothing, counts each try and keeps each count and job apart', () => {
    store.upsertItem(makeItem({ state: 'parked' }));
    store.upsertItem(makeItem({ id: 'item-2', sourceRef: '/repo/docs/plans/b_plan.md', state: 'parked' }));
    expect(store.getItem('item-1')).not.toHaveProperty('autoRetries');

    expect(store.bumpAutoRetry('item-1', 'mergeConflict')).toBe(1);
    expect(store.bumpAutoRetry('item-1', 'mergeConflict')).toBe(2);
    expect(store.bumpAutoRetry('item-1', 'agentResumes')).toBe(1);

    expect(saved()).toEqual({ mergeConflict: 2, agentResumes: 1 });
    expect(saved('item-2')).toBeUndefined();
  });

  it('is left alone by a later save of an older copy of the job', () => {
    store.upsertItem(makeItem({ state: 'parked' }));
    const beforeAnyTry = store.getItem('item-1')!;
    store.bumpAutoRetry('item-1', 'reviewerStart');
    const afterOneTry = store.getItem('item-1')!;
    store.bumpAutoRetry('item-1', 'reviewerStart');

    store.upsertItem({ ...beforeAnyTry, state: 'queued' });
    expect(saved()).toEqual({ reviewerStart: 2 });
    store.upsertItem({ ...afterOneTry, state: 'working' });
    expect(saved()).toEqual({ reviewerStart: 2 });
    expect(store.getItem('item-1')?.state).toBe('working');
  });

  it('changes only the keys it is given, and takes off a key given as null', () => {
    store.upsertItem(makeItem({ state: 'parked' }));
    store.patchAutoState('item-1', { blockedPaths: ['a.ts', 'b.ts'], failedReviewer: 'codex' });
    store.bumpAutoRetry('item-1', 'blockerCleared');
    const stepUp = { provider: 'claude' as const, model: 'opus', accountProfileIds: ['acct'] };
    store.patchAutoState('item-1', { blockedPaths: ['c.ts'], lookedAt: 5_000, stepUp });
    expect(saved()).toEqual({ blockedPaths: ['c.ts'], failedReviewer: 'codex', blockerCleared: 1, lookedAt: 5_000, stepUp });

    store.patchAutoState('item-1', { failedReviewer: null, leftOutReviewer: null });
    expect(saved()).toEqual({ blockedPaths: ['c.ts'], blockerCleared: 1, lookedAt: 5_000, stepUp });
  });

  it('refuses to count or keep anything for a job that is not there', () => {
    expect(() => store.bumpAutoRetry('nobody', 'mergeConflict')).toThrow('No queue job');
    expect(() => store.patchAutoState('nobody', { lookedAt: 1 })).toThrow('No queue job');
  });

  it('remembers when a Set aside agent last started in each folder', () => {
    expect(store.lastSetAsideStart('/repo')).toBeNull();
    store.recordSetAsideStart('/repo', 100);
    store.recordSetAsideStart('/other', 200);
    store.recordSetAsideStart('/repo', 300);
    const fresh = new PlanQueueStore(driver);
    expect([fresh.lastSetAsideStart('/repo'), fresh.lastSetAsideStart('/other')]).toEqual([300, 200]);
  });

  it('adds the column and table to an older database, and is safe to run twice', () => {
    const old = new Database(':memory:') as unknown as SqliteDriver;
    try {
      runLoopMigrationsUpTo(old, 69);
      old.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
        VALUES ('run-old', 'parent', 'plans', '/repo', 'running', '{}', 1, 1)`).run();
      old.prepare(`INSERT INTO plan_queue_items (id, run_id, document_path, state, created_at, updated_at) VALUES ('old', 'run-old', '/repo/a_plan.md', 'parked', 1, 1)`).run();
      const columns = () => old.prepare('PRAGMA table_info(plan_queue_items)').all<{ name: string }>().filter(column => column.name === 'auto_json');
      expect(columns()).toHaveLength(0);
      expect(old.prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_queue_set_aside_starts'").get()).toBeUndefined();

      runLoopMigrations(old);
      const upgraded = new PlanQueueStore(old);
      expect(upgraded.getItem('old')).not.toHaveProperty('autoRetries');
      expect(upgraded.bumpAutoRetry('old', 'mergeConflict')).toBe(1);
      upgraded.recordSetAsideStart('/repo', 10);

      PLAN_QUEUE_AUTO_STATE_MIGRATION.up(old);
      expect(columns()).toHaveLength(1);
      expect(upgraded.getItem('old')?.autoRetries).toEqual({ mergeConflict: 1 });
      expect(upgraded.lastSetAsideStart('/repo')).toBe(10);
    } finally { old.close(); }
  });
});

describe('which attempt at a document is newest', () => {
  const sourceRef = '/repo/docs/plans/shared_plan.md';
  function attempt(id: string, createdAt: number, overrides: Partial<PlanQueueItem> = {}) {
    store.upsertRun(makeRun({ id: `run-${id}`, parentInstanceId: 'parent-1' }));
    store.upsertItem(makeItem({ id, runId: `run-${id}`, sourceRef, state: 'parked', branchName: `queue/${id}`, createdAt, updatedAt: createdAt, ...overrides }));
  }

  it('goes by when an attempt started, so a routine save cannot promote an older one', () => {
    attempt('older', 10, { updatedAt: 999 });
    attempt('newer', 20);
    expect(store.findLatestParkedItem(sourceRef, 'parent-1')?.id).toBe('newer');
    expect(store.listParkedInFolder('/repo').map(({ item }) => item.id)).toEqual(['newer', 'older']);
  });

  it('never offers a discarded job as the earlier attempt, even when its branch was left in place', () => {
    attempt('kept', 10);
    attempt('discarded', 20, { discardedAt: 30, discardedBy: 'James' });
    expect(store.findLatestParkedItem(sourceRef, 'parent-1')?.id).toBe('kept');
  });

  it('reports a newer merged attempt even after the older row is saved again', () => {
    attempt('older', 10, { updatedAt: 999 });
    attempt('merged', 20, { state: 'landed' });
    const older = store.getItem('older')!;
    expect(store.newerAttemptLanded(older)).toBe(true);
    expect(store.listParkedInFolder('/repo')[0]).toMatchObject({ landedLater: true });
  });

  it.each([
    ['offers to resume a set-aside attempt', false, 'needs-answer'],
    ['does not offer a resume that would always be refused once a newer attempt merged', true, 'discovered'],
  ] as const)('%s', (_name, merged, state) => {
    attempt('older', 10);
    if (merged) attempt('merged', 20, { state: 'landed' });
    const run = makeRun({ id: 'run-next', parentInstanceId: 'parent-1' });
    store.upsertRun(run);
    claimDocumentsAndCreateItems({ store, now: () => 100, newId: () => 'next' }, run, [{ ref: sourceRef, readiness: 'candidate' }]);
    expect(store.getItem('next')?.state).toBe(state);
  });

  it('does not count an older merged attempt against a newer one', () => {
    attempt('merged', 10, { state: 'landed', updatedAt: 999 });
    attempt('newer', 20);
    expect(store.newerAttemptLanded(store.getItem('newer')!)).toBe(false);
  });
});

describe('PlanQueueStore runs saved with the removed Gemini CLI', () => {
  it('moves a run that will start more sessions to Antigravity, and keeps a finished run as it was', () => {
    for (const [id, status] of [['live', 'paused'], ['done', 'completed']] as const) {
      store.upsertRun(makeRun({ id, status, parentInstanceId: id, workerProvider: 'gemini' as never, workerModel: 'gemini-3-pro-preview' }));
    }

    expect(store.getRun('live')).toMatchObject({ workerProvider: 'antigravity', workerModel: null });
    expect(store.getRun('done')).toMatchObject({ workerProvider: 'gemini', workerModel: 'gemini-3-pro-preview' });
  });
});
