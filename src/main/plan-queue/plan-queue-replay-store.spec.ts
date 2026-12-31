import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { LOOP_SCHEMA_VERSION, runLoopMigrations } from '../orchestration/loop-schema';
import { PlanQueueStore } from './plan-queue-store';
import type { ReplayCaseInput, ReplayResultRow, ReplayStage } from './plan-queue-replay.types';

let db: SqliteDriver;
let clock: number;
let store: PlanQueueStore['replay'];

beforeAll(() => initSqliteWasm());
beforeEach(() => {
  db = createSqliteWasmDatabase(':memory:');
  runLoopMigrations(db);
  clock = 1_000;
  store = new PlanQueueStore(db, () => clock).replay;
});
afterEach(() => db.close());

function input(sourceItemId: string, over: Partial<ReplayCaseInput> = {}): ReplayCaseInput {
  return {
    sourceItemId, role: 'failure', kind: sourceItemId, checkKind: 'review', documentPath: `docs/plans/${sourceItemId}_plan.md`,
    step: null, startCommit: 'a'.repeat(40), planText: '# A made-up plan', openBoxes: [], patch: 'diff --git a/x b/x',
    findings: [], gateCommand: null, receipts: [], ...over,
  };
}

/** Adds one case a tick later than the one before, so "newest" has one answer. */
function add(sourceItemId: string, over: Partial<ReplayCaseInput> = {}) {
  clock += 1;
  return store.addCase(input(sourceItemId, over));
}

const control = (id: string, over: Partial<ReplayCaseInput> = {}) =>
  add(id, { role: 'control', kind: '', checkKind: 'none', ...over });

const sourceIds = (stage: ReplayStage, filter?: Parameters<typeof store.casesFor>[1]) =>
  store.casesFor(stage, filter).map(c => c.sourceItemId);

const saved = expect.objectContaining({ outcome: 'saved' });
const refused = (reason: string) => ({ outcome: 'not-saved', reason });

describe('replay set: migration', () => {
  it('still runs on a database that already has the higher-numbered migration 72', () => {
    db.exec(`DROP TABLE plan_queue_replay_results; DROP TABLE plan_queue_replay_runs; DROP TABLE plan_queue_replay_cases;
      DROP TABLE plan_queue_measure_state; DELETE FROM loop_migrations WHERE version = 71;`);
    expect(db.prepare('SELECT MAX(version) AS v FROM loop_migrations').get<{ v: number }>()?.v).toBe(LOOP_SCHEMA_VERSION);
    runLoopMigrations(db);
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
      AND (name LIKE 'plan_queue_replay_%' OR name = 'plan_queue_measure_state') ORDER BY name`).all<{ name: string }>();
    expect(tables.map(t => t.name)).toEqual(
      ['plan_queue_measure_state', 'plan_queue_replay_cases', 'plan_queue_replay_results', 'plan_queue_replay_runs']);
  });

  it('indexes the cases by role, status and kind, in that order', () => {
    const columns = db.prepare("SELECT name FROM pragma_index_info('idx_replay_cases_role') ORDER BY seqno")
      .all<{ name: string }>().map(row => row.name);

    expect(columns).toEqual(['role', 'status', 'kind']);
  });
});

describe('replay set: keeping rules', () => {
  it('round-trips every field of a case', () => {
    const full = input('job', {
      step: 3, openBoxes: ['Write the thing', 'Test it'], gateCommand: 'npm run lint', checkKind: 'gate',
      findings: [{ severity: 'high', summary: 'A made-up finding', confidence: 90, file: 'src/x.ts', fault: 'missing test' }],
      receipts: [{ command: 'npm run lint', head: 'b'.repeat(40), exitCode: 1, durationMs: 10, timedOut: false,
        classification: 'failed', baseline: 'new' }],
    });
    const result = store.addCase(full);

    expect(result).toEqual(saved);
    expect(store.casesFor('first')).toEqual([{
      ...full, id: (result as { id: string }).id, heldBack: false, status: 'in-set', outcome: null, secondReview: null,
      createdAt: 1_000, updatedAt: 1_000,
    }]);
  });

  it('keeps one case a job, whatever the second one says', () => {
    expect(add('job')).toEqual(saved);
    expect(add('job', { kind: 'another', planText: 'x'.repeat(200_001) })).toEqual(refused('already'));
    expect(add('other-job')).toEqual(saved);
    expect(store.hasCase('job')).toBe(true);
    expect(store.hasCase('never-seen')).toBe(false);
  });

  it('refuses a plan over the limit in bytes, not characters', () => {
    expect(add('at-limit', { planText: 'é'.repeat(100_000) })).toEqual(saved);
    expect(add('over', { planText: `${'é'.repeat(100_000)}x` })).toEqual(refused('too-big'));
    expect(store.hasCase('over')).toBe(false);
  });

  it('keeps a case without its patch when the patch is over the limit', () => {
    add('at-limit', { patch: 'p'.repeat(300_000) });
    expect(add('over', { patch: 'p'.repeat(300_001) })).toEqual(saved);

    expect(store.casesFor('first').map(c => c.patch?.length ?? null)).toEqual([300_000, null]);
  });

  it('takes two failures of a kind and refuses the third', () => {
    expect(add('a1', { kind: 'a' })).toEqual(saved);
    expect(add('a2', { kind: 'a' })).toEqual(saved);
    expect(add('a3', { kind: 'a' })).toEqual(refused('kind-full'));
    expect(add('b1', { kind: 'b' })).toEqual(saved);
  });

  it('makes room in a full set for a new kind only, from the newest case of a kind that has two', () => {
    add('a1', { kind: 'a' });
    add('b1', { kind: 'b' });
    add('a2', { kind: 'a' });
    add('b2', { kind: 'b' });
    for (let n = 0; n < 16; n++) add(`single-${n}`);

    expect(add('single-0-again', { kind: 'single-0' })).toEqual(refused('set-full'));
    expect(add('a3', { kind: 'a' })).toEqual(refused('kind-full'));
    expect(sourceIds('first')).toHaveLength(20);

    expect(add('new-kind')).toEqual(saved);

    // b2 is the newest of the four cases whose kind has two; the singles are newer still and stay.
    const kept = sourceIds('first');
    expect(kept).toHaveLength(20);
    expect(kept).toContain('new-kind');
    expect(kept).toContain('single-15');
    expect(kept).toContain('a2');
    expect(kept).not.toContain('b2');
    expect(add('b2', { kind: 'b' })).toEqual(refused('already'));
  });

  it('is full when twenty kinds have one case each', () => {
    for (let n = 0; n < 19; n++) add(`single-${n}`);
    expect(add('twentieth')).toEqual(saved);
    expect(add('twenty-first')).toEqual(refused('set-full'));
    expect(sourceIds('first')).toHaveLength(20);
    // The controls have their own limit.
    expect(control('c')).toEqual(saved);
  });

  it('holds six controls, waiting or in the set, and refuses the seventh', () => {
    for (let n = 0; n < 6; n++) expect(control(`c${n}`)).toEqual(saved);
    store.settleCase('c0', { status: 'in-set' });
    expect(control('c6')).toEqual(refused('set-full'));
    expect(add('a-failure')).toEqual(saved);

    store.settleCase('c1', { status: 'dropped' });
    expect(control('c6')).toEqual(saved);
    expect(control('c7')).toEqual(refused('set-full'));
  });

  it('keeps a dropped case out, so its place cannot be filled twice, and still hears how its job ended', () => {
    add('a1', { kind: 'a' });
    add('a2', { kind: 'a' });
    for (let n = 0; n < 18; n++) add(`single-${n}`);
    add('new-kind'); // the set is full, so this drops a2
    for (let n = 0; n < 6; n++) control(`c${n}`);
    store.settleCase('c0', { status: 'dropped' });
    control('c6');

    store.settleCase('a2', { status: 'in-set', outcome: 'landed after 2 rounds' });
    for (let n = 0; n < 7; n++) store.settleCase(`c${n}`, { status: 'in-set' });

    expect(sourceIds('first').filter(id => !id.startsWith('c'))).toHaveLength(20);
    expect(sourceIds('first')).not.toContain('a2');
    expect(sourceIds('first').filter(id => id.startsWith('c'))).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
    expect(store.unsettledSourceItems().has('a2')).toBe(false);
  });

  it('holds back every second case of each role, counting dropped ones', () => {
    add('f0', { kind: 'a' });
    control('c0');
    add('f1', { kind: 'a' });
    control('c1');
    store.settleCase('f1', { status: 'dropped' });
    add('f2', { kind: 'a' });
    control('c2');
    for (const id of ['c0', 'c1', 'c2']) store.settleCase(id, { status: 'in-set' });

    expect(sourceIds('first', { heldBack: true })).toEqual(['c1']);
    expect(sourceIds('first', { heldBack: false })).toEqual(['f0', 'c0', 'f2', 'c2']);
  });
});

describe('replay set: what each stage takes', () => {
  beforeEach(() => {
    add('reviewed');
    add('reviewed-no-patch', { patch: null });
    add('gate', { checkKind: 'gate', gateCommand: 'npm run lint' });
    add('set-aside', { checkKind: 'set-aside', patch: null });
    control('control');
    control('control-no-patch', { patch: null });
    control('waiting-control');
    add('dropped');
    for (const id of ['control', 'control-no-patch']) store.settleCase(id, { status: 'in-set' });
    store.settleCase('dropped', { status: 'dropped' });
  });

  it('gives each stage only the cases it can replay', () => {
    expect(sourceIds('review')).toEqual(['reviewed', 'control']);
    expect(sourceIds('first')).toEqual(['reviewed', 'reviewed-no-patch', 'gate', 'set-aside', 'control', 'control-no-patch']);
    expect(sourceIds('fix')).toEqual(['reviewed']);
  });

  it('narrows to the ids asked for, and an empty list asks for none', () => {
    const idOf = new Map(store.casesFor('first').map(c => [c.sourceItemId, c.id]));
    const ids = ['reviewed', 'gate'].map(id => idOf.get(id)!);

    expect(sourceIds('first', { ids })).toEqual(['reviewed', 'gate']);
    expect(sourceIds('review', { ids })).toEqual(['reviewed']);
    expect(sourceIds('first', { ids: [] })).toEqual([]);
  });
});

describe('replay set: how a job ended', () => {
  it('records what it is told and keeps what it is not', () => {
    add('one');
    add('two');
    expect(store.unsettledSourceItems()).toEqual(new Set(['one', 'two']));

    clock = 5_000;
    store.settleCase('one', { outcome: 'landed after 2 rounds', secondReview: 'passed' });
    store.settleCase('one', { status: 'dropped' });

    expect(store.unsettledSourceItems()).toEqual(new Set(['two']));
    expect(db.prepare('SELECT outcome, second_review, status, updated_at FROM plan_queue_replay_cases WHERE source_item_id = ?')
      .get('one')).toEqual({ outcome: 'landed after 2 rounds', second_review: 'passed', status: 'dropped', updated_at: 5_000 });
  });
});

describe('replay set: runs', () => {
  const result = (caseId: string, good: boolean | null, tokens = 10): ReplayResultRow =>
    ({ caseId, good, verdict: good === null ? null : good ? 'PASS' : 'FAIL', tokens, note: good === null ? 'agent error' : null });

  function run(fingerprint: string, state: 'finished' | 'stopped' | 'failed' | null, rows: ReplayResultRow[],
    stage: ReplayStage = 'review', arm = 'main'): string {
    clock += 1;
    const id = store.startRun({ stage, arm, fingerprint, cases: rows.length });
    store.saveResults(id, rows);
    if (state) store.finishRun(id, state, state === 'finished' ? null : 'token ceiling', rows.length * 10);
    return id;
  }

  it('round-trips a run and its results', () => {
    const id = run('f1', 'stopped', [result('a', true), result('b', false), result('c', null)]);

    expect(store.resultsOf(id)).toEqual([result('a', true), result('b', false), result('c', null)]);
    expect(store.newestSettledRun('review', 'main')).toEqual({
      id, stage: 'review', arm: 'main', fingerprint: 'f1', state: 'stopped', note: 'token ceiling', cases: 3, tokens: 30,
      startedAt: 1_001, endedAt: 1_001,
    });
  });

  it('counts a stopped run and leaves out a failed or unfinished one', () => {
    const stopped = run('f1', 'stopped', [result('a', true)]);
    run('f1', 'failed', [result('a', false), result('b', false)]);
    run('f1', null, [result('c', false)]);

    expect(store.newestSettledRun('review', 'main', 'f1')?.id).toBe(stopped);
    expect(store.resultsAt('review', 'main', 'f1')).toEqual(new Map([['a', result('a', true)]]));
  });

  it('joins a stopped run with the run that finishes its cases, the newer result winning', () => {
    run('f1', 'stopped', ['a', 'b', 'c', 'd'].map(id => result(id, false)));
    run('f1', 'finished', ['d', 'e', 'f', 'g'].map(id => result(id, true)));
    run('f2', 'finished', [result('a', true)]);
    run('f1', 'finished', [result('a', true)], 'fix');
    run('f1', 'finished', [result('a', true)], 'review', 'candidate:1');

    const at = store.resultsAt('review', 'main', 'f1');

    expect([...at.keys()].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(at.get('a')).toEqual(result('a', false));
    expect(at.get('d')).toEqual(result('d', true));
  });

  it('picks the newest settled run, by fingerprint when one is given', () => {
    const first = run('f1', 'finished', []);
    const second = run('f2', 'finished', []);

    expect(store.newestSettledRun('review', 'main')?.id).toBe(second);
    expect(store.newestSettledRun('review', 'main', 'f1')?.id).toBe(first);
    expect(store.newestSettledRun('review', 'main', 'f3')).toBeNull();
    expect(store.newestSettledRun('first', 'main')).toBeNull();
  });

  it('names the fingerprint of the newest settled run that had a different one', () => {
    expect(store.fingerprintBefore('review', 'main', 'f1')).toBeNull();
    run('f0', 'finished', []);
    run('f1', 'stopped', []);
    run('f2', 'failed', []);
    run('f3', 'finished', []);

    expect(store.fingerprintBefore('review', 'main', 'f3')).toBe('f1');
    expect(store.fingerprintBefore('review', 'main', 'f1')).toBe('f3');
    expect(store.fingerprintBefore('fix', 'main', 'f3')).toBeNull();
  });

  it('adds up the tokens of every run started since a time, failed ones too', () => {
    run('f1', 'finished', [result('a', true)]); // 10 tokens at 1001
    run('f2', 'failed', [result('a', true), result('b', true)]); // 20 tokens at 1002

    expect(store.tokensSince(0)).toBe(30);
    expect(store.tokensSince(1_002)).toBe(20);
    expect(store.tokensSince(1_003)).toBe(0);
  });
});

describe('replay set: stored facts', () => {
  it('round-trips a value and replaces it', () => {
    expect(store.getState('advice-comparison')).toBeNull();
    store.setState('advice-comparison', 'one');
    store.setState('other', 'x');
    store.setState('advice-comparison', 'two');

    expect(store.getState('advice-comparison')).toBe('two');
    expect(store.getState('other')).toBe('x');
  });
});
