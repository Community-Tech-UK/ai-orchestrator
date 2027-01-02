import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueCapabilityGap } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { runToDto } from './plan-queue-messages';
import type { CapabilityRepair } from './plan-queue-capability-store';
import { claimDocumentsAndCreateItems } from './plan-queue-run-start';
import { HARNESS_RUN_PARENT_ID } from '../../shared/utils/harness-started-run';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueRun } from './plan-queue.types';

const DAY = 24 * 60 * 60_000;
let db: SqliteDriver;
let store: PlanQueueStore;
let folder: string;
let document: string;
let run: PlanQueueRun;
beforeAll(() => initSqliteWasm());
beforeEach(() => {
  db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
  store = new PlanQueueStore(db);
  folder = mkdtempSync(join(tmpdir(), 'queue-run-start-'));
  document = join(folder, 'work_plan.md');
  writeFileSync(document, '# Work\n');
  utimesSync(document, new Date(Date.now() - 3 * DAY), new Date(Date.now() - 3 * DAY));
  const makeRun = (id: string): PlanQueueRun => ({ id, parentInstanceId: `parent-${id}`, parentHistoryThreadId: null, kind: 'plans', workspaceCwd: folder,
    status: 'completed', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: 2 });
  store.upsertRun(makeRun('old')); store.upsertRun(makeRun('older'));
  run = { ...makeRun('new'), status: 'running', endedAt: null };
  store.upsertRun(run);
  for (const [id, runId, at] of [['first', 'older', 1], ['second', 'old', 2]] as const) {
    const attempt = newPlanQueueItem(id, runId, document, at, { state: 'queued' });
    store.upsertItem(attempt);
    store.upsertItem({ ...attempt, state: 'parked', parkReason: 'worktree-error', detail: 'The checks could not start.' });
  }
});
afterEach(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });

const start = (queueDirectly: boolean) => {
  let id = 0;
  claimDocumentsAndCreateItems({ store, now: () => 100, newId: () => `made-${++id}` }, run, [{ ref: document, readiness: 'candidate' }], { queueDirectly });
  return store.listItems('new')[0];
};

describe('starting a document that keeps stopping the same way', () => {
  it('leaves it out of a bulk start and says why', () => {
    expect(start(false)).toMatchObject({ state: 'skipped', detail: expect.stringContaining('Pick it by name') });
  });

  it('keeps leaving it out on later starts, because a left-out row is not an attempt', () => {
    expect(start(false).state).toBe('skipped');
    store.upsertRun({ ...run, id: 'newer', parentInstanceId: 'parent-newer' });
    run = { ...store.getRun('newer')! };
    claimDocumentsAndCreateItems({ store, now: () => 200, newId: () => 'made-again' }, run, [{ ref: document, readiness: 'candidate' }], {});
    expect(store.listItems('newer')[0].state).toBe('skipped');
  });

  it('starts it when it is picked by name', () => {
    expect(start(true).state).toBe('queued');
  });

  it('leaves it out of a run for named files that keeps the left-out notes, although that run queues directly', () => {
    claimDocumentsAndCreateItems({ store, now: () => 100, newId: () => 'named' }, run, [{ ref: document, readiness: 'candidate' }],
      { queueDirectly: true, keepLeftOutNotes: true });
    expect(store.listItems('new')[0]).toMatchObject({ state: 'skipped', detail: expect.stringContaining('Pick it by name') });
  });
});

describe('an earlier set-aside attempt', () => {
  const claimAfterParked = (parentInstanceId: string) => {
    // One parked attempt with a branch: the case that offers "Resume the set-aside job" to the same owner.
    for (const id of ['old', 'new']) store.setRunParent(id, parentInstanceId, null);
    store.upsertItem({ ...store.getItem('second')!, branchName: 'queue/earlier' });
    run = { ...run, parentInstanceId };
    claimDocumentsAndCreateItems({ store, now: () => 100, newId: () => 'next' }, run, [{ ref: document, readiness: 'candidate' }],
      { queueDirectly: true });
    return store.listItems('new')[0];
  };

  it('is asked about when the same session starts the document again', () => {
    expect(claimAfterParked('parent-chat')).toMatchObject({ state: 'needs-answer', question: { question: expect.stringContaining('queue/earlier') } });
  });

  it('is not asked about by a run Harness owns, which starts a fresh attempt', () => {
    const item = claimAfterParked(HARNESS_RUN_PARENT_ID);
    expect(item.state).toBe('queued');
    expect(item.question ?? null).toBeNull();
  });
});

describe('the order and source of a new run\'s items (step 6)', () => {
  // The folder is made fresh for each test, so the candidates are too.
  const candidates = () => ['c_plan.md', 'a_plan.md', 'b_plan.md'].map(name => ({ ref: join(folder, name), readiness: 'candidate' as const }));
  const startThree = (target: PlanQueueRun, documents = candidates()) => {
    let id = 0;
    for (const candidate of documents) writeFileSync(candidate.ref, '# Plan\n');
    claimDocumentsAndCreateItems({ store, now: () => 500, newId: () => `three-${++id}` }, target, documents);
    return store.listItems(target.id);
  };

  it('records the source and a sort key for each item in discovery order, however the clock ticks', () => {
    const documents = candidates();
    const items = startThree(run, documents);
    expect(items.map(item => item.sourceRef)).toEqual(documents.map(candidate => candidate.ref));
    expect(items.every(item => item.sourceKind === 'markdown')).toBe(true);
    expect(items.map(item => item.sortKey)).toEqual(['9.000000.000000', '9.000000.000001', '9.000000.000002']);
  });

  it('keeps that order when the sort key, not the creation time, is what differs', () => {
    const documents = candidates();
    const items = startThree(run, documents);
    // Put the creation times in the opposite order: the run still follows its sort keys.
    items.forEach((item, index) => db.prepare('UPDATE plan_queue_items SET created_at = ? WHERE id = ?').run(1_000 - index, item.id));
    expect(store.listItems(run.id).map(item => item.sourceRef)).toEqual(documents.map(candidate => candidate.ref));
  });

  it('gives a second run started over the same documents nothing, because the first owns them', () => {
    const documents = candidates();
    startThree(run, documents);
    store.upsertRun({ ...run, id: 'second', parentInstanceId: 'parent-second' });
    const second = store.getRun('second')!;
    expect(claimDocumentsAndCreateItems({ store, now: () => 600, newId: () => 'again' }, second, documents)).toEqual(documents.map(candidate => candidate.ref));
    expect(store.listItems('second')).toEqual([]);
  });
});

describe('a plan too big for one job', () => {
  const bigPlan = (lines: string[]) => { const path = join(folder, 'big_plan.md'); writeFileSync(path, ['# Big', ...lines].join('\n')); return path; };
  const startWith = (path: string, queueDirectly = false, kind: PlanQueueRun['kind'] = 'plans') => {
    const target = { ...run, kind };
    claimDocumentsAndCreateItems({ store, now: () => 100, newId: () => `big-${kind}-${queueDirectly}` }, target, [{ ref: path, readiness: 'candidate' }], { queueDirectly });
    return store.listItems(run.id).find(item => item.sourceRef === path)!;
  };

  it('is left out of a bulk start, saying why, when it has many unticked items', () => {
    const item = startWith(bigPlan(Array.from({ length: 21 }, (_, n) => `- [ ] step ${n}`)));
    expect(item).toMatchObject({ state: 'skipped', detail: expect.stringContaining('21 unticked items') });
  });

  it('names the repeated step number when it cannot be split by step', () => {
    const item = startWith(bigPlan(['## Step 7. A', ...Array.from({ length: 11 }, (_, n) => `- [ ] a${n}`), '## Step 7. B', ...Array.from({ length: 11 }, (_, n) => `- [ ] b${n}`)]));
    expect(item).toMatchObject({ state: 'skipped', detail: expect.stringContaining('because Step 7 appears more than once. Give each step its own number, or pick it by name') });
  });

  it('runs one job per step, with no note, when the step numbers are distinct', () => {
    const path = bigPlan(['## Step 1. A', ...Array.from({ length: 11 }, (_, n) => `- [ ] a${n}`), '## Step 2. B', ...Array.from({ length: 11 }, (_, n) => `- [ ] b${n}`)]);
    let count = 0;
    claimDocumentsAndCreateItems({ store, now: () => 100, newId: () => `step-${count++}` }, run, [{ ref: path, readiness: 'candidate' }]);
    expect(store.listItems(run.id).filter(item => item.sourceRef === path).map(item => [item.section, item.state === 'skipped'])).toEqual([[1, false], [2, false]]);
  });

  it('is left out when it is very large, even with few items left', () => {
    expect(startWith(bigPlan(['x'.repeat(60_000), '- [ ] last step'])).state).toBe('skipped');
  });

  it('starts when picked by name, and a normal plan starts as usual', () => {
    expect(startWith(bigPlan(Array.from({ length: 21 }, (_, n) => `- [ ] step ${n}`)), true).state).toBe('queued');
  });

  it('leaves live-test documents alone, whose checklists are long by nature', () => {
    expect(startWith(bigPlan(Array.from({ length: 30 }, (_, n) => `- [ ] check ${n}`)), false, 'livetests').state).not.toBe('skipped');
  });
});

describe('an automatic capability-repair plan in a bulk start', () => {
  const gap: PlanQueueCapabilityGap = {
    capabilityKey: 'disposable-session', check: 'Create a restricted test session', requiredAction: 'Create a test-owned restricted session',
    platform: 'macos', provider: 'codex', classification: 'capability',
    attempts: [{ operation: 'Discover test session controls', observedAt: 10, result: 'No isolated session control is exposed.' }],
    alternative: 'The production app cannot be controlled by this test.', expectedResult: 'The isolated session replies successfully.',
    implementation: 'Extend the existing owned test session interface, with scope tests and cleanup.',
  };
  const ID = 'repair-1';
  const planName = `capability-${ID}_plan.md`;
  const record = (overrides: Partial<CapabilityRepair>): CapabilityRepair => ({
    id: ID, identityKey: 'key', repository: folder, sourceRunId: 'old', state: 'running', planPath: join(folder, planName), repairRunId: null,
    repairItemId: null, generation: 1, gap, config: DEFAULT_PLAN_QUEUE_CONFIG.plans, accountRules: { never: [], last: [] },
    detail: 'Running.', createdAt: 1, updatedAt: 1, ...overrides });
  const startPlan = (queueDirectly: boolean) => {
    const ref = join(folder, planName);
    writeFileSync(ref, '# Repair\n');
    claimDocumentsAndCreateItems({ store, now: () => 100, newId: () => 'repair-item' }, run, [{ ref, readiness: 'candidate' }], { queueDirectly });
    return store.listItems(run.id).find(item => item.sourceRef === ref)!;
  };

  it('is left out of a bulk start in its own repository, saying the queue runs it itself', () => {
    store.capabilities.save(record({}));
    expect(startPlan(false)).toMatchObject({ state: 'skipped', detail: 'Left out: this is an automatic repair plan; the queue runs it itself as a repair.' });
  });

  it('is left out even when the repair record names this same repository as the place to repair', () => {
    store.capabilities.save(record({ gap: { ...gap, repairRepository: folder } }));
    expect(startPlan(false).state).toBe('skipped');
  });

  it('still starts when it is picked by name', () => {
    store.capabilities.save(record({}));
    expect(startPlan(true).state).toBe('queued');
  });

  it('is still discovered when it was copied here for the repository owner to run', () => {
    store.capabilities.save(record({ repository: '/other/source', planPath: `/other/source/docs/plans/${planName}`, gap: { ...gap, repairRepository: folder } }));
    expect(startPlan(false).state).toBe('discovered');
  });

  it('is an ordinary plan when no repair record exists for it', () => {
    expect(startPlan(false).state).toBe('discovered');
  });
});

describe('rounds across attempts', () => {
  it('reaches the job row, and counts verdicts from every attempt', () => {
    for (const [itemId, runId, round] of [['first', 'older', 1], ['first', 'older', 2], ['second', 'old', 1]] as const) {
      store.history.recordVerdict({ itemId, runId, round, verdict: 'FAIL', findings: [], gatesRun: [], notChecked: [], worktreeHead: null, documentSha256: null });
    }
    const item = { ...store.getItem('second')!, round: 1 };
    const dto = runToDto(store.getRun('old')!, [item], undefined, new Map(), store.history.totalRoundsByDocument(), new Map());
    expect(dto.items[0].totalRounds).toBe(3);
    expect(runToDto(store.getRun('old')!, [{ ...item, round: 3 }], undefined, new Map(), store.history.totalRoundsByDocument(), new Map()).items[0]).not.toHaveProperty('totalRounds');
  });
});
