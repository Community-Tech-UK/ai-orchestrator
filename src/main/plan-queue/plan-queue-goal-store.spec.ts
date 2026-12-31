import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations, runLoopMigrationsUpTo } from '../orchestration/loop-schema';
import type { PlanQueueGoal, PlanQueueGoalRound } from './plan-queue-goal-store';
import { PlanQueueStore } from './plan-queue-store';

let driver: SqliteDriver;
let store: PlanQueueStore;

/** Every column filled, so a round trip would notice one that is not written or not read back. */
function makeGoal(overrides: Partial<PlanQueueGoal> = {}): PlanQueueGoal {
  return {
    id: 'goal-1',
    runId: 'run-1',
    repoRoot: '/repo',
    title: 'Faster start-up',
    objective: 'The app starts in under two seconds.',
    kind: 'standing',
    state: 'held',
    startedBy: 'agent',
    finishTest: { kind: 'commands', checks: [{ command: 'npm run check:start', proves: 'Start-up is under two seconds.' }] },
    finishTestFixedAt: 1_100,
    number: { command: 'npm run --silent count', direction: 'lower' },
    startNumber: 91.5,
    bestNumber: 87,
    maxRounds: 12,
    notes: 'Round 1 moved the database open later.',
    outcome: 'Partly done.',
    heldWhy: 'Needs a sign-in.',
    standingKey: 'automation-1',
    workerSession: { provider: 'claude', model: null, accountProfileId: 'account-1', providerSessionId: 'session-1',
      workingDirectory: '/repo/.worktrees/goal', recordedAt: 1_200 },
    wakeRound: 3,
    createdAt: 1_000,
    updatedAt: 1_300,
    endedAt: 1_400,
    ...overrides,
  };
}

function makeRound(overrides: Partial<PlanQueueGoalRound> = {}): PlanQueueGoalRound {
  return {
    goalId: 'goal-1',
    round: 1,
    itemId: 'item-1',
    state: 'kept',
    results: [{ command: 'npm run check:start', proves: 'Start-up is under two seconds.', result: 'timed-out', tail: 'still running' }],
    passing: 0,
    ofChecks: 1,
    number: 88.25,
    goalMet: false,
    testMissingAsked: true,
    blockLooks: 2,
    ownFolder: true,
    summary: 'Moved the database open later.',
    changedLines: 42,
    changedFiles: ['src/main/index.ts'],
    createdAt: 1_000,
    endedAt: 1_500,
    ...overrides,
  };
}

/** What a row holds before anything has happened to it. */
const emptyGoal: Partial<PlanQueueGoal> = {
  finishTest: null, finishTestFixedAt: null, number: null, startNumber: null, bestNumber: null, notes: '', outcome: null,
  heldWhy: null, standingKey: null, workerSession: null, endedAt: null,
};
const emptyRound: Partial<PlanQueueGoalRound> = {
  state: 'running', results: null, passing: null, ofChecks: null, number: null, goalMet: null, testMissingAsked: false,
  blockLooks: 0, ownFolder: false, summary: null, changedLines: null, changedFiles: null, endedAt: null,
};

beforeEach(() => {
  driver = new Database(':memory:') as unknown as SqliteDriver;
  runLoopMigrations(driver);
  store = new PlanQueueStore(driver, () => 9_000);
});

afterEach(() => driver.close());

describe('PlanQueueGoalStore', () => {
  it('gives the two tables to a database from before goals', () => {
    const old = new Database(':memory:') as unknown as SqliteDriver;
    try {
      runLoopMigrationsUpTo(old, 70);
      runLoopMigrations(old);
      const goals = new PlanQueueStore(old).goals;
      goals.insert(makeGoal());
      goals.insertRound(makeRound());
      expect(goals.get('goal-1')).toEqual(makeGoal());
      expect(goals.rounds('goal-1')).toEqual([makeRound()]);
    } finally { old.close(); }
  });

  it('reads back every column of a goal, filled and empty', () => {
    const full = makeGoal();
    const bare = makeGoal({ id: 'goal-2', runId: 'run-2', ...emptyGoal });
    store.goals.insert(full);
    store.goals.insert(bare);

    expect(store.goals.get('goal-1')).toEqual(full);
    expect(store.goals.get('goal-2')).toEqual(bare);
    expect(store.goals.get('goal-3')).toBeNull();
  });

  it('reads back every column of a round, filled and empty, in round order and by its job', () => {
    const second = makeRound({ round: 2, itemId: 'item-2', ...emptyRound });
    store.goals.insertRound(second);
    store.goals.insertRound(makeRound());

    expect(store.goals.rounds('goal-1')).toEqual([makeRound(), second]);
    expect(store.goals.rounds('goal-2')).toEqual([]);
    expect(store.goals.roundByItem('item-2')).toEqual(second);
    expect(store.goals.roundByItem('item-9')).toBeNull();
  });

  it('finds a goal by its run and by its standing key, and lets only one goal hold a key', () => {
    store.goals.insert(makeGoal());

    expect(store.goals.byRun('run-1')?.id).toBe('goal-1');
    expect(store.goals.byRun('run-9')).toBeNull();
    expect(store.goals.byStandingKey('automation-1')?.id).toBe('goal-1');
    expect(store.goals.byStandingKey('automation-9')).toBeNull();
    expect(() => store.goals.insert(makeGoal({ id: 'goal-2', runId: 'run-2' }))).toThrow(/UNIQUE/);
    // Goals that do not stand have no key, and any number of them may.
    store.goals.insert(makeGoal({ id: 'goal-3', runId: 'run-3', standingKey: null }));
    store.goals.insert(makeGoal({ id: 'goal-4', runId: 'run-4', standingKey: null }));
    expect(store.goals.list()).toHaveLength(3);
  });

  it('lists oldest first, narrowed by folder and by state', () => {
    store.goals.insert(makeGoal({ id: 'newer', standingKey: null, createdAt: 2_000 }));
    store.goals.insert(makeGoal({ id: 'older', standingKey: null, state: 'done' }));
    store.goals.insert(makeGoal({ id: 'elsewhere', standingKey: null, repoRoot: '/other', createdAt: 3_000 }));
    const ids = (filter?: Parameters<typeof store.goals.list>[0]) => store.goals.list(filter).map(goal => goal.id);

    expect(ids()).toEqual(['older', 'newer', 'elsewhere']);
    expect(ids({ repoRoot: '/repo' })).toEqual(['older', 'newer']);
    expect(ids({ states: ['held', 'running'] })).toEqual(['newer', 'elsewhere']);
    expect(ids({ repoRoot: '/repo', states: ['done'] })).toEqual(['older']);
    expect(ids({ states: [] })).toEqual([]);
  });

  it('changes only what a patch names, stamping the time of the change', () => {
    store.goals.insert(makeGoal());
    store.goals.update('goal-1', { state: 'running', heldWhy: null });
    expect(store.goals.get('goal-1')).toEqual(makeGoal({ state: 'running', heldWhy: null, updatedAt: 9_000 }));

    store.goals.insertRound(makeRound({ ...emptyRound }));
    store.goals.updateRound('goal-1', 1, { state: 'kept', goalMet: true, changedFiles: [] });
    expect(store.goals.rounds('goal-1')).toEqual([makeRound({ ...emptyRound, state: 'kept', goalMet: true, changedFiles: [] })]);

    expect(() => store.goals.update('goal-9', { state: 'done' })).toThrow('No goal to update: goal-9');
    expect(() => store.goals.updateRound('goal-1', 9, { state: 'kept' })).toThrow('No round 9 to update on goal goal-1');
  });

  it('throws on a stored value that does not parse, and does not write one', () => {
    store.goals.insert(makeGoal());
    store.goals.insertRound(makeRound());
    expect(() => store.goals.update('goal-1', { finishTest: { kind: 'commands', checks: [] } })).toThrow();
    expect(store.goals.get('goal-1')).toEqual(makeGoal());

    driver.prepare(`UPDATE plan_queue_goals SET finish_test_json = '{"kind":"commands","checks":[]}'`).run();
    expect(() => store.goals.get('goal-1')).toThrow();
    expect(() => store.goals.list()).toThrow();
    driver.prepare(`UPDATE plan_queue_goals SET finish_test_json = NULL, state = 'paused'`).run();
    expect(() => store.goals.byRun('run-1')).toThrow();
    driver.prepare(`UPDATE plan_queue_goal_rounds SET results_json = 'not json'`).run();
    expect(() => store.goals.rounds('goal-1')).toThrow();
  });
});
