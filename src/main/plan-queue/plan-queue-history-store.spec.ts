import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import { PLAN_QUEUE_CHECK_SUMMARIES_SQL, PLAN_QUEUE_RUN_CHECK_SUMMARY_SQL } from './plan-queue-history-store';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';

let db: SqliteDriver;
beforeAll(() => initSqliteWasm());
afterEach(() => db?.close());

describe('direct-change fingerprints', () => {
  it('shows only the newest batch found, while every approval James gave the job counts', () => {
    let now = 1_000;
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db, () => now);
    store.upsertRun({
      id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
    });
    const job = newPlanQueueItem('job', 'run', '/repo/job_plan.md', 1);
    store.upsertItem(job);
    const many = Array.from({ length: 25 }, (_, i) => i.toString(16).padStart(16, '0'));
    store.history.recordDirectChangeFingerprints(job, 'found', many);
    expect(store.history.directChangeFingerprints('job', 'found')).toEqual(many);
    store.history.recordDirectChangeFingerprints(job, 'approved', many.slice(0, 2));
    now += 10;
    store.history.recordDirectChangeFingerprints(job, 'found', ['ffffffffffffffff']);
    expect(store.history.directChangeFingerprints('job', 'found')).toEqual(['ffffffffffffffff']);
    store.history.recordDirectChangeFingerprints(job, 'approved', ['ffffffffffffffff']);
    expect(store.history.directChangeFingerprints('job', 'approved')).toEqual([...many.slice(0, 2), 'ffffffffffffffff']);
    expect(() => store.history.recordDirectChangeFingerprints(job, 'found', ['not hex'])).toThrow('short hex');
  });
});

describe('queue round history', () => {
  it('keeps the newest check result newest when the clock steps back between two checks', () => {
    let now = 10_000;
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db, () => now);
    store.upsertRun({
      id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
    });
    store.upsertItem(newPlanQueueItem('job', 'run', '/repo/job_plan.md', 1));
    const review = { version: 1 as const, documentSha256: 'a'.repeat(64), linkedSpecSha256: [] };
    const verdict = (result: 'PASS' | 'FAIL', round: number) => store.history.recordVerdict({ itemId: 'job', runId: 'run', round,
      verdict: result, findings: [], gatesRun: [], notChecked: [], worktreeHead: null, documentSha256: review.documentSha256,
      documentReview: review });
    verdict('FAIL', 1);
    // A time sync or wake from sleep sets the wall clock back before the second check reports.
    now -= 2_400;
    verdict('PASS', 2);
    expect(store.history.listVerdicts('job').map(row => row.verdict)).toEqual(['FAIL', 'PASS']);
    expect(store.history.reviewedDocuments('job')).toEqual(review);
  });

  it('lists one run\'s events newest first with timing rows, without workers\' closing messages or other runs', () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    for (const id of ['run', 'other-run']) store.upsertRun({
      id, parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'completed', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: 2,
    });
    const job = newPlanQueueItem('job', 'run', '/repo/job_plan.md', 1);
    const other = newPlanQueueItem('other', 'other-run', '/repo/other_plan.md', 1);
    store.upsertItem(job); store.upsertItem(other);
    // After the event each job writes when it is created, so the order below is exact.
    const later = Date.now() + 60_000;
    const record = (itemId: string, runId: string, offset: number, reason: string | null) => store.history.recordEvent({
      itemId, runId, at: later + offset, fromState: 'verifying', toState: 'verifying', reason, detailHead: null, round: 0, tokens: 0 });
    record('job', 'run', 10, 'worker-claim');
    record('job', 'run', 20, null);
    record('job', 'run', 30, 'slot-wait');
    record('job', 'run', 40, 'checklist-run');
    record('other', 'other-run', 50, 'checklist-run');
    expect(store.history.listRunEvents('run', 3).map(event => event.at)).toEqual([later + 40, later + 30, later + 20]);
    expect(store.history.listRunEvents('run', 10).filter(event => event.at >= later).map(event => event.reason)).toEqual(['checklist-run', 'slot-wait', null]);
  });

  it('counts actual checklist runs and unique jobs in each participating run across retries', () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    for (const id of ['first-run', 'second-run', 'untested-run']) store.upsertRun({
      id, parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
    });
    const first = newPlanQueueItem('first', 'first-run', '/repo/first_plan.md', 1);
    const second = newPlanQueueItem('second', 'first-run', '/repo/second_plan.md', 2);
    const third = newPlanQueueItem('third', 'second-run', '/repo/third_plan.md', 3);
    for (const item of [first, second, third]) store.upsertItem(item);
    store.history.recordChecklistRun(first, [first.id, second.id, third.id], 'group');
    store.history.recordChecklistRun(first, [first.id]);
    store.history.recordChecklistRun(second, [second.id]);
    expect(store.history.checksSummary('first-run')).toEqual({ runs: 3, jobs: 2 });
    expect(store.history.checksSummary('second-run')).toEqual({ runs: 1, jobs: 1 });
    expect(store.history.checksSummary('untested-run')).toBeUndefined();
    const snapshots = new Map(new PlanQueueStore(db).listRunSnapshots().map(entry => [entry.run.id, entry.checks]));
    expect(snapshots.get('first-run')).toEqual({ runs: 3, jobs: 2 });
    expect(snapshots.get('second-run')).toEqual({ runs: 1, jobs: 1 });
    expect(snapshots.get('untested-run')).toBeUndefined();
  });

  it('reads check executions through their index, and ignores other events whose detail is not JSON', () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    store.upsertRun({
      id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
    });
    const job = newPlanQueueItem('job', 'run', '/repo/job_plan.md', 1);
    store.upsertItem(job);
    store.history.recordEvent({ itemId: 'job', runId: 'run', fromState: 'working', toState: 'verifying', reason: 'worker-claim',
      detailHead: 'Plain words, { not JSON', round: 0, tokens: 0 });
    store.history.recordChecklistRun(job, ['job']);
    expect(store.history.checksSummary('run')).toEqual({ runs: 1, jobs: 1 });
    // Each step of the plan names the table it reads; the first must be the indexed events, never a scan of them.
    for (const [sql, ...params] of [[PLAN_QUEUE_RUN_CHECK_SUMMARY_SQL, 'run'], [PLAN_QUEUE_CHECK_SUMMARIES_SQL]]) {
      const steps = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all<{ detail: string }>(...params).map(step => step.detail)
        .filter(detail => /^(SCAN|SEARCH)/.test(detail));
      expect(steps[0]).toContain('SEARCH events USING INDEX idx_queue_events_checklist');
      expect(steps.join('\n')).not.toMatch(/SCAN events|SCAN items/);
    }
  });

  it('remembers a failed group for the exact commit beyond the recent history window', () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    const event = { itemId: 'item', runId: 'run', fromState: null, toState: 'awaiting-slot' as const, round: 0, tokens: 0 };
    store.history.recordEvent({ ...event, reason: 'check-group-failed', detailHead: JSON.stringify({ head: 'failed-head' }) });
    for (let i = 0; i < 60; i++) store.history.recordEvent({ ...event, reason: 'note', detailHead: 'Later history' });
    expect(store.history.hasFailedCheckGroup('item', 'failed-head')).toBe(true);
    expect(store.history.hasFailedCheckGroup('item', 'new-head')).toBe(false);
    expect(store.history.hasFailedCheckGroup('other', 'failed-head')).toBe(false);
  });

  it('reads when an item last parked from its events, not from later notes or saves', () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    store.upsertRun({
      id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
    });
    const history = store.history;
    const base = { itemId: 'item', runId: 'run', round: 0, tokens: 0, reason: null, detailHead: null };
    expect(history.lastParkedAt('item')).toBeNull();
    history.recordEvent({ ...base, fromState: 'working', toState: 'parked', at: 100 });
    history.recordEvent({ ...base, fromState: 'parked', toState: 'parked', reason: 'note', at: 900 }); // a decision note is not a park
    history.recordEvent({ ...base, fromState: 'parked', toState: 'landing', at: 950 });
    expect(history.lastParkedAt('item')).toBe(100);
    history.recordEvent({ ...base, fromState: 'verifying', toState: 'parked', at: 1_200 });
    history.recordEvent({ ...base, fromState: 'parked', toState: 'parked', reason: 'note', at: 1_500 });
    expect(history.lastParkedAt('item')).toBe(1_200);
    expect(history.lastParkedAt('other')).toBeNull();
  });

  it('lists and counts the moves into a state after a time, newest first, and no same-state note', () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const history = new PlanQueueStore(db).history;
    const base = { runId: 'run', round: 0, tokens: 0, reason: null, detailHead: null };
    history.recordEvent({ ...base, itemId: 'old', fromState: 'landing', toState: 'landed', at: 100 });
    history.recordEvent({ ...base, itemId: 'first', fromState: 'landing', toState: 'landed', at: 200 });
    history.recordEvent({ ...base, itemId: 'first', fromState: 'landed', toState: 'landed', reason: 'note', at: 900 });
    history.recordEvent({ ...base, itemId: 'parked', fromState: 'working', toState: 'parked', at: 300 });
    history.recordEvent({ ...base, itemId: 'second', fromState: null, toState: 'landed', at: 400 });
    expect(history.movedSince('landed', 100, 10)).toEqual([{ itemId: 'second', at: 400 }, { itemId: 'first', at: 200 }]);
    expect(history.movedSince('landed', 100, 1)).toEqual([{ itemId: 'second', at: 400 }]);
    expect(history.countMovedSince('landed', 100)).toBe(2);
    expect(history.movedSince('parked', 100, 10)).toEqual([{ itemId: 'parked', at: 300 }]);
    expect(history.countMovedSince('parked', 300)).toBe(0);
  });

  it('keeps one-job reads on the per-job index beside the index of state changes', () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const sql: string[] = [];
    const recording: SqliteDriver = Object.assign(Object.create(db) as SqliteDriver, {
      prepare: (text: string) => { sql.push(text); return db.prepare(text); },
    });
    const store = new PlanQueueStore(recording);
    const plan = () => db.prepare(`EXPLAIN QUERY PLAN ${sql.at(-1)!}`).all<{ detail: string }>(...Array(sql.at(-1)!.split('?').length - 1).fill('x'))
      .map(step => step.detail).join('\n');
    store.history.countMovedSince('landed', 0);
    expect(plan()).toContain('idx_queue_events_to_state_at');
    for (const read of [
      () => store.history.lastParkedAt('job'),
      () => store.lastParkedAt('job'),
      () => store.history.stageMarks(['job']),
    ]) {
      read();
      expect(plan()).toContain('idx_queue_events_item');
      expect(plan()).not.toContain('idx_queue_events_to_state_at');
    }
  });

  it('invalidates a group after any member leaves its round, even when it returns', () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const history = new PlanQueueStore(db).history;
    const item = newPlanQueueItem('leader', 'run', '/repo/plan.md', 1, { state: 'verifying' });
    history.recordChecklistRun(item, ['leader', 'member'], 'group');
    expect(history.checkGroupRoundIntact('group', ['leader', 'member'])).toBe(true);
    history.recordEvent({ itemId: 'member', runId: 'run', fromState: 'verifying', toState: 'fixing', reason: null, detailHead: null, round: 1, tokens: 0 });
    history.recordEvent({ itemId: 'member', runId: 'run', fromState: 'fixing', toState: 'verifying', reason: null, detailHead: null, round: 1, tokens: 0 });
    expect(history.checkGroupRoundIntact('group', ['leader', 'member'])).toBe(false);
    expect(history.checkGroupRoundIntact('unknown', ['leader', 'member'])).toBe(false);
  });

  it('keeps all verdicts across Resume and records path-free state events atomically', () => {
    db = createSqliteWasmDatabase(':memory:');
    runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    store.upsertRun({ id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans',
      workspaceCwd: '/repo', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null });
    const item = newPlanQueueItem('item', 'run', '/repo/plan.md', 1);
    store.upsertItem(item);
    for (const [index, verdict] of (['FAIL', 'FAIL', 'PASS'] as const).entries()) {
      store.history.recordVerdict({ itemId: item.id, runId: item.runId, round: index + 1, verdict,
        findings: [{ severity: 'high', confidence: 95, summary: 'Retry fails', file: 'src/retry.ts' }],
        gatesRun: [], notChecked: ['Windows runtime needs its worker.'], worktreeHead: 'head', documentSha256: 'document' });
    }
    store.upsertItem({ ...item, state: 'parked', detail: 'Stopped in /Users/example/private/project/file.ts' });
    store.upsertItem({ ...item, state: 'queued', round: 0, verdict: null });
    const restored = new PlanQueueStore(db);
    expect(restored.history.listVerdicts(item.id).map(row => row.verdict)).toEqual(['FAIL', 'FAIL', 'PASS']);
    expect(new Set(restored.history.listVerdicts(item.id).map(row => row.findings[0].id)).size).toBe(1);
    const events = restored.history.listEvents(item.id);
    expect(events.map(row => row.toState)).toEqual(['queued', 'parked', 'discovered']);
    expect(events[1].detailHead).not.toContain('/Users/');
  });
});

describe('a job\'s place in the line for checks', () => {
  it('goes by when its work was last ready, not by a pause, a restart or a check that could not run', () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    store.upsertRun({ id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null });
    store.upsertItem(newPlanQueueItem('job', 'run', '/repo/job_plan.md', 1));
    const move = (fromState: 'working' | 'fixing' | 'awaiting-slot' | 'verifying', toState: 'awaiting-slot' | 'verifying' | 'fixing', at: number) =>
      store.history.recordEvent({ itemId: 'job', runId: 'run', fromState, toState, reason: null, detailHead: null, round: 0, tokens: 0, at });
    expect(store.history.readyForChecksAt('job')).toBeNull();
    move('working', 'awaiting-slot', 100);
    move('awaiting-slot', 'awaiting-slot', 200); // paused, then recovered after a restart
    move('awaiting-slot', 'verifying', 300);
    move('verifying', 'awaiting-slot', 400); // no computer could take it
    expect(store.history.readyForChecksAt('job')).toBe(100);
    move('awaiting-slot', 'verifying', 500);
    move('verifying', 'fixing', 600);
    move('fixing', 'awaiting-slot', 700); // new work starts a new wait
    expect(store.history.readyForChecksAt('job')).toBe(700);
  });
});

describe('a stretch of waiting for usage', () => {
  const seed = () => {
    let now = 1_000;
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db, () => now);
    store.upsertRun({
      id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
    });
    store.upsertItem(newPlanQueueItem('job', 'run', '/repo/job_plan.md', 1));
    const write = (reason: string, detail: object | null = null, at = now, state: 'queued' | 'working' = 'queued') => store.history.recordEvent({
      itemId: 'job', runId: 'run', fromState: state, toState: state, reason, detailHead: detail ? JSON.stringify(detail) : null, round: 0, tokens: 0, at });
    return { store, write, clock: (at: number) => { now = at; } };
  };

  it('is null with no rows, opens with usage-wait-began and closes with the next usage-wait row', () => {
    const { store, write } = seed();
    expect(store.history.openUsageStretchAt('job')).toBeNull();
    write('usage-wait-began', null, 5_000);
    expect(store.history.openUsageStretchAt('job')).toEqual({ startedAt: 5_000, lastResetAt: null, source: null });
    write('usage-wait', { kind: 'worker', waitedMs: 10 }, 6_000);
    expect(store.history.openUsageStretchAt('job')).toBeNull();
  });

  it('gives the resetAt of the newest reset row after the began row, never one from a closed stretch, and goes by row order not time', () => {
    const { store, write } = seed();
    write('usage-wait-began', null, 5_000);
    write('usage-wait-reset', { resetAt: 7_000 }, 9_000);
    write('usage-wait-reset', { resetAt: 9_999 }, 8_000); // the clock stepped back: still the newest row
    expect(store.history.openUsageStretchAt('job')).toEqual({ startedAt: 5_000, lastResetAt: 9_999, source: null });
    write('usage-wait', { kind: 'worker', waitedMs: 1 }, 10_000);
    write('usage-wait-began', null, 11_000);
    expect(store.history.openUsageStretchAt('job')).toEqual({ startedAt: 11_000, lastResetAt: null, source: null });
  });

  it('gives whose wait the open stretch is from its hidden source row, and none for the next stretch', () => {
    const { store, write } = seed();
    write('usage-wait-began', null, 5_000);
    write('usage-wait-source', { source: 'check:claude' }, 5_000);
    expect(store.history.openUsageStretchAt('job')).toEqual({ startedAt: 5_000, lastResetAt: null, source: 'check:claude' });
    expect(store.history.listEvents('job').some(event => event.reason === 'usage-wait-source')).toBe(false);
    write('usage-wait', { kind: 'check', waitedMs: 1 }, 6_000);
    write('usage-wait-began', null, 7_000);
    expect(store.history.openUsageStretchAt('job')).toEqual({ startedAt: 7_000, lastResetAt: null, source: null });
  });

  it('lists every stretch newest first with its end and source, a source only from its own stretch, and a mid-turn wait row in none', () => {
    const { store, write } = seed();
    expect(store.history.usageStretches('job')).toEqual([]);
    write('usage-wait', { kind: 'worker', waitedMs: 1 }, 1_000); // a limit mid-turn: no stretch open
    write('usage-wait-began', null, 2_000);
    write('usage-wait-source', { source: 'worker:claude' }, 2_000);
    write('usage-wait', { kind: 'worker', waitedMs: 1 }, 3_000);
    write('usage-wait-began', null, 4_000); // saved before stretches named their source
    write('usage-wait', { kind: 'worker', waitedMs: 1 }, 5_000);
    write('usage-wait-source', { source: 'check:codex' }, 6_000); // after the close: belongs to no stretch
    write('usage-wait-began', null, 7_000);
    write('usage-wait-source', { source: 'check:codex' }, 7_000);
    expect(store.history.usageStretches('job')).toEqual([
      { startedAt: 7_000, endedAt: null, source: 'check:codex' },
      { startedAt: 4_000, endedAt: 5_000, source: null },
      { startedAt: 2_000, endedAt: 3_000, source: 'worker:claude' },
    ]);
  });

  it('finds a named event after the stretch began however many state rows follow, and not in the next stretch', () => {
    const { store, write } = seed();
    write('usage-wait-began');
    expect(store.history.usageStretchHas('job', 'usage-wait-long')).toBe(false);
    write('usage-wait-long');
    for (let i = 0; i < 1_200; i += 1) write('state-note', null, 2_000 + i, i % 2 ? 'working' : 'queued');
    expect(store.history.usageStretchHas('job', 'usage-wait-long')).toBe(true);
    expect(store.history.listEvents('job', 1000).some(event => event.reason === 'usage-wait-long')).toBe(false); // pushed out of any window
    write('usage-wait', { kind: 'worker', waitedMs: 1 });
    write('usage-wait-began');
    expect(store.history.usageStretchHas('job', 'usage-wait-long')).toBe(false);
  });

  it('keeps the hidden reset row out of the history list but shows the stretch\'s own entry', () => {
    const { store, write } = seed();
    write('usage-wait-began');
    write('usage-wait-reset', { resetAt: 5 });
    write('usage-wait', { kind: 'worker', waitedMs: 1 });
    expect(store.history.listEvents('job').map(event => event.reason).filter(reason => reason?.startsWith('usage-wait'))).toEqual(['usage-wait-began']);
  });
});

describe('a review accepted for closing', () => {
  const setup = () => {
    db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    store.upsertRun({
      id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
    });
    const job = newPlanQueueItem('job', 'run', '/repo/job_plan.md', 1);
    store.upsertItem(job);
    const review = (hash: string) => ({ version: 1 as const, documentSha256: hash.repeat(64), linkedSpecSha256: [] });
    const verdict = (result: 'PASS' | 'FAIL', round: number, hash = 'a') => {
      store.history.recordVerdict({ itemId: 'job', runId: 'run', round, verdict: result, findings: [], gatesRun: [], notChecked: [],
        worktreeHead: null, documentSha256: review(hash).documentSha256, documentReview: review(hash) });
      return store.history.listVerdicts('job').at(-1)!.id;
    };
    const event = (reason: string, detail: unknown) => store.history.recordEvent({ itemId: 'job', runId: 'run', fromState: 'verifying', toState: 'verifying',
      reason, detailHead: JSON.stringify(detail), round: 1, tokens: 0 });
    return { store, job, review, verdict, event };
  };

  it('refuses a FAIL with no landing event', () => {
    const { store, verdict } = setup();
    verdict('FAIL', 1);
    expect(store.history.reviewedDocuments('job')).toBeNull();
    expect(store.history.reviewedDocumentSha256('job')).toBeNull();
  });

  it('accepts a FAIL that a landed-on-setup-findings event names, with its document record', () => {
    const { store, review, verdict, event } = setup();
    event('landed-on-setup-findings', { verdictId: verdict('FAIL', 1), checks: 2 });
    expect(store.history.reviewedDocuments('job')).toEqual(review('a'));
  });

  it('refuses a FAIL when the event names an earlier review', () => {
    const { store, verdict, event } = setup();
    const earlier = verdict('FAIL', 1);
    verdict('FAIL', 2);
    event('landed-on-setup-findings', { verdictId: earlier, checks: 1 });
    expect(store.history.reviewedDocuments('job')).toBeNull();
  });

  it('stops counting once a newer review exists, of either kind', () => {
    const { store, review, verdict, event } = setup();
    event('landed-on-setup-findings', { verdictId: verdict('FAIL', 1), checks: 1 });
    verdict('FAIL', 2);
    expect(store.history.reviewedDocuments('job')).toBeNull();
    verdict('PASS', 3, 'b');
    expect(store.history.reviewedDocuments('job')).toEqual(review('b'));
  });

  it('carries an exact change the queue makes to the document after the acceptance', () => {
    const { store, job, verdict, event } = setup();
    event('landed-on-setup-findings', { verdictId: verdict('FAIL', 1), checks: 1 });
    store.history.recordDocumentTransformation({ id: 'job', runId: 'run', state: job.state, round: 1 }, { beforeSha256: 'a'.repeat(64), afterSha256: 'c'.repeat(64) });
    expect(store.history.reviewedDocumentSha256('job')).toBe('c'.repeat(64));
    expect(store.history.reviewedDocuments('job')?.documentSha256).toBe('c'.repeat(64));
  });
});
