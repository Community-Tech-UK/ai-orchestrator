import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueFinding, type PlanQueueKind } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { normalizeProjectMemoryKey } from '../memory/project-memory-key';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { _resetFaultKindsForTesting, faultMatchKey, normalizeFault, readFindingRows } from './plan-queue-fault-kinds';
import { planQueueFindingId } from './plan-queue-progress';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';

const DAY = 24 * 60 * 60_000;
const NOW = 100 * DAY;
const REPO = normalizeProjectMemoryKey('/repo');

let db: SqliteDriver;
beforeAll(() => initSqliteWasm());
beforeEach(() => _resetFaultKindsForTesting());
afterEach(() => db?.close());

function finding(fault: string, extra: Partial<PlanQueueFinding> & { preExisting?: boolean } = {}): PlanQueueFinding {
  return { severity: 'high', confidence: 90, summary: `A ${fault} problem`, fault, ...extra };
}

/** A store on a clock the test moves by hand, with a run of each kind and one for another repository. */
function fixture() {
  db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
  let clock = NOW;
  const store = new PlanQueueStore(db, () => clock);
  const runs: [string, PlanQueueKind, string][] = [['plans', 'plans', '/repo'], ['tickets', 'tickets', '/repo'],
    ['livetests', 'livetests', '/repo'], ['other', 'plans', '/other']];
  for (const [id, kind, workspaceCwd] of runs) {
    store.upsertRun({ id, parentInstanceId: 'parent', parentHistoryThreadId: null, kind, workspaceCwd, status: 'running',
      config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null });
  }
  const verdict = (itemId: string, findings: PlanQueueFinding[], options: {
    runId?: string; at?: number; round?: number; result?: 'PASS' | 'FAIL';
  } = {}) => {
    const { runId = 'plans', at = NOW - DAY, round = 1, result = 'FAIL' } = options;
    if (!store.getItem(itemId)) store.upsertItem(newPlanQueueItem(itemId, runId, `/repo/${itemId}_plan.md`, 1, { state: 'queued' }));
    store.history.recordVerdict({ itemId, runId, round, at, verdict: result, findings,
      gatesRun: [], notChecked: [], worktreeHead: null, documentSha256: null });
  };
  return { store, verdict, setClock: (at: number) => { clock = at; } };
}

describe('kind of fault labels', () => {
  it('lower-cases, drops punctuation and keeps the first three words', () => {
    expect(normalizeFault('  Missing-Test,   COVERAGE!  ')).toBe('missing test coverage');
    expect(normalizeFault('stale\ncache\tkey after rename')).toBe('stale cache key');
    expect(normalizeFault('Überprüfung fehlt')).toBe('überprüfung fehlt');
  });

  it('gives nothing for a label under three characters', () => {
    expect(normalizeFault(undefined)).toBeNull();
    expect(normalizeFault('?!')).toBeNull();
    expect(normalizeFault(' a- ')).toBeNull();
    expect(normalizeFault('a b')).toBe('a b');
    // Two letters that each take two UTF-16 units are still two characters.
    expect(normalizeFault('\u{20000}\u{20001}')).toBeNull();
    expect(normalizeFault('\u{20000}\u{20001}\u{20002}')).toBe('\u{20000}\u{20001}\u{20002}');
  });

  it('matches findings on kind of fault and file, whatever the line number', () => {
    const at = (file?: string) => faultMatchKey({ fault: 'Missing test', summary: 'x', file });
    expect(at('src/a.ts:12')).toBe('missing test|src/a.ts');
    expect(at('src/a.ts:40:7')).toBe('missing test|src/a.ts');
    expect(at('src/a.ts')).toBe('missing test|src/a.ts');
    expect(at()).toBe('missing test|-');
  });

  it('matches a finding with no kind of fault on its stored id', () => {
    const plain = { summary: 'The save is lost', file: 'src/a.ts:12' };
    expect(faultMatchKey(plain)).toBe(planQueueFindingId(plain));
    expect(faultMatchKey({ ...plain, fault: '??' })).toBe(planQueueFindingId(plain));
  });
});

describe('store.faultKinds', () => {
  it('counts labels that differ only in case, punctuation or a fourth word together', () => {
    const { store, verdict } = fixture();
    verdict('a', [finding('Missing test'), finding('missing-TEST!')]);
    verdict('b', [finding('stale cache key')], { runId: 'tickets' });
    verdict('c', [finding('Stale cache key after rename')], { at: NOW - DAY / 2 });
    expect(store.faultKinds(REPO).map(({ fault, findings, jobs }) => ({ fault, findings, jobs }))).toEqual([
      { fault: 'stale cache key', findings: 2, jobs: 2 },
      { fault: 'missing test', findings: 2, jobs: 1 },
    ]);
  });

  it('orders by most findings then newest, with the newest summary cut to 100 characters', () => {
    const { store, verdict } = fixture();
    const long = `Newest ${'x'.repeat(200)}`;
    verdict('a', [finding('rare newest')], { at: NOW - DAY });
    verdict('b', [finding('common fault', { summary: long })], { at: NOW - 2 * DAY });
    // Stored later but saved earlier by the clock: it must not take over the example.
    verdict('c', [finding('common fault', { summary: 'Older' })], { at: NOW - 3 * DAY });
    verdict('d', [finding('rare older')], { at: NOW - 4 * DAY });
    const kinds = store.faultKinds(REPO);
    expect(kinds.map(kind => kind.fault)).toEqual(['common fault', 'rare newest', 'rare older']);
    expect(kinds[0]).toEqual({ fault: 'common fault', findings: 2, jobs: 2, example: long.slice(0, 100), lastSeenAt: NOW - 2 * DAY });
  });

  it('cuts the example between characters, never through one', () => {
    const { store, verdict } = fixture();
    const start = 'x'.repeat(99);
    verdict('a', [finding('emoji at cut', { summary: `${start}\u{1F600} and more` })]);
    expect(store.faultKinds(REPO)[0].example).toBe(`${start}\u{1F600}`);
  });

  it('never answers from another database\'s count', () => {
    const { store, verdict } = fixture();
    verdict('a', [finding('first fault')]);
    expect(store.faultKinds(REPO)).toHaveLength(1);
    const otherDb = createSqliteWasmDatabase(':memory:');
    try {
      runLoopMigrations(otherDb);
      expect(new PlanQueueStore(otherDb, () => NOW).faultKinds(REPO)).toEqual([]);
    } finally {
      otherDb.close();
    }
  });

  it('counts critical findings and findings with no kind or kind code only', () => {
    const { store, verdict } = fixture();
    verdict('a', [finding('counted critical', { severity: 'critical' }), finding('counted code', { kind: 'code' }),
      finding('medium one', { severity: 'medium' }), finding('low one', { severity: 'low' }),
      finding('setup one', { kind: 'environment' }), finding('question one', { kind: 'needs-human' }),
      finding('was there', { preExisting: true }),
      finding('gate failure', { summary: 'Harness\'s own gate run failed: npm test' }),
      { severity: 'high', confidence: 90, summary: 'No label' }]);
    expect(store.faultKinds(REPO).map(kind => kind.fault).sort()).toEqual(['counted code', 'counted critical']);
  });

  it('leaves out another repository, a PASS, a live-check run and anything older than the window', () => {
    const { store, verdict } = fixture();
    verdict('a', [finding('edge of window')], { at: NOW - 30 * DAY });
    verdict('b', [finding('too old')], { at: NOW - 30 * DAY - 1 });
    verdict('c', [finding('passed anyway')], { result: 'PASS' });
    verdict('d', [finding('live check')], { runId: 'livetests' });
    verdict('e', [finding('elsewhere')], { runId: 'other' });
    expect(store.faultKinds(REPO).map(kind => kind.fault)).toEqual(['edge of window']);
    expect(store.faultKinds(REPO, 60).map(kind => kind.fault).sort()).toEqual(['edge of window', 'too old']);
    expect(store.faultKinds(normalizeProjectMemoryKey('/other')).map(kind => kind.fault)).toEqual(['elsewhere']);
  });

  it('keeps a count for ten minutes for each repository and window', () => {
    const { store, verdict, setClock } = fixture();
    verdict('a', [finding('first fault')]);
    expect(store.faultKinds(REPO)).toHaveLength(1);
    verdict('b', [finding('second fault')]);
    setClock(NOW + 10 * 60_000 - 1);
    expect(store.faultKinds(REPO)).toHaveLength(1);
    expect(store.faultKinds(REPO, 60)).toHaveLength(2);
    setClock(NOW + 10 * 60_000);
    expect(store.faultKinds(REPO)).toHaveLength(2);
  });

  it('counts again when the clock has gone back', () => {
    const { store, verdict, setClock } = fixture();
    verdict('a', [finding('first fault')]);
    expect(store.faultKinds(REPO)).toHaveLength(1);
    verdict('b', [finding('second fault')]);
    setClock(NOW - 60_000);
    expect(store.faultKinds(REPO)).toHaveLength(2);
  });
});

describe('first reviews', () => {
  it('reads the finding rows of plan and ticket runs in stored order', () => {
    const { verdict } = fixture();
    verdict('a', [], { at: NOW - DAY, round: 2 });
    verdict('b', [], { runId: 'tickets', at: NOW - 2 * DAY, result: 'PASS' });
    verdict('c', [], { runId: 'livetests' });
    expect(readFindingRows(db, NOW - 3 * DAY)).toEqual([
      { itemId: 'a', round: 2, at: NOW - DAY, verdict: 'FAIL', findings: '[]', workspaceCwd: '/repo' },
      { itemId: 'b', round: 1, at: NOW - 2 * DAY, verdict: 'PASS', findings: '[]', workspaceCwd: '/repo' },
    ]);
  });

  it('takes the first stored row, not the lowest round', () => {
    const { store, verdict } = fixture();
    verdict('a', [], { round: 3, result: 'FAIL' });
    verdict('a', [], { round: 1, result: 'PASS' });
    verdict('b', [], { runId: 'tickets', result: 'PASS' });
    expect(store.firstReviews(REPO, NOW - 2 * DAY)).toEqual(new Map([['a', 'failed'], ['b', 'passed']]));
  });

  it('leaves out a job first reviewed before the time, another repository and a live-check run', () => {
    const { store, verdict } = fixture();
    verdict('old', [], { at: NOW - 5 * DAY });
    verdict('old', [], { at: NOW - DAY, result: 'PASS' });
    verdict('elsewhere', [], { runId: 'other' });
    verdict('live', [], { runId: 'livetests' });
    verdict('new', [], { at: NOW - 2 * DAY, result: 'PASS' });
    expect(store.firstReviews(REPO, NOW - 2 * DAY)).toEqual(new Map([['new', 'passed']]));
  });
});
