import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue/plan-queue.types';
import type { SpareTimeClaimStore } from './spare-time-claim-store';
import type { SpareTimeOutboxStore } from './spare-time-outbox-store';
import {
  HAND_BACK, DONE, LANDED, STARTED, claimInput, claimWrites, clientTeam, newLoopDb, newStores, ownTeam,
} from './spare-time-outbox.test-helpers';
import {
  SPARE_RUN_CANCELLED_REASON, SPARE_RUN_VANISHED_REASON, handBackClaim, outcomeOfSpareRun, settleSpareClaims,
  type SpareSettleDependencies,
} from './spare-time-outcome';

const ROOT = '/work/project';
let db: SqliteDriver;
let claims: SpareTimeClaimStore;
let outbox: SpareTimeOutboxStore;
beforeEach(() => { db = newLoopDb(); ({ claims, outbox } = newStores(db)); });
afterEach(() => db.close());

function runOf(overrides: Partial<PlanQueueRun> = {}): PlanQueueRun {
  return {
    id: 'run-ORC-1', parentInstanceId: 'spare-time', parentHistoryThreadId: null, kind: 'tickets', workspaceCwd: ROOT, status: 'running',
    config: DEFAULT_PLAN_QUEUE_CONFIG.tickets, relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
    ...overrides,
  };
}

function itemOf(overrides: Partial<PlanQueueItem> = {}): PlanQueueItem {
  return {
    id: 'item-ORC-1', runId: 'run-ORC-1', sourceRef: 'linear:ORC-1', state: 'working', round: 0, erroredRounds: 0, landingRefusals: 0,
    baseConflicts: 0, branchName: 'queue/orc-1-abc123', worktreePath: null, baseCommit: null, checkpointCommit: null, verifiedMainCommit: null,
    landedCommit: null, workerInstanceId: null, verifierInstanceId: null, question: null, answer: null, parkReason: null, detail: null,
    verdict: null, createdAt: 1, updatedAt: 1, ...overrides,
  };
}

const report = {
  summary: 'Added the export button.', asBuilt: 'Notes.', checksRun: [], followUps: [],
  deferredChecks: [
    { title: 'Click Export in the rebuilt app', steps: 'Open it.', expectedResult: 'A file downloads.', whyDeferred: 'Needs a restart.' },
    { title: 'Check the file in Excel', steps: 'Open it.', expectedResult: 'It opens.', whyDeferred: 'Needs a person.' },
  ],
};
const landedItem = () => itemOf({ state: 'landed', landedCommit: 'abc1234def', workerReport: report });

interface World {
  run: PlanQueueRun | null;
  item: PlanQueueItem | null;
  team: PlanQueueLinearTeam | undefined;
}
let world: World;
beforeEach(() => { world = { run: runOf(), item: itemOf(), team: ownTeam() }; });

const deps = (): SpareSettleDependencies => ({
  claims, getRun: () => world.run, getItem: () => world.item, getTeam: () => world.team, now: () => 9_000,
});
const claim = () => claims.claimTicket(claimInput('ORC-1'), claimWrites);
/** The rows an ending wrote after the claim's own two (the move to started and its comment). */
const writtenBySettle = () => outbox.listForTicket('lin-ORC-1').slice(2);
const rowCount = () => db.prepare('SELECT COUNT(*) AS n FROM spare_time_outbox').get<{ n: number }>()?.n;

describe('outcomeOfSpareRun', () => {
  it('reports a landed item with its commit, branch, the worker\'s summary and each deferred check', () => {
    expect(outcomeOfSpareRun(runOf({ status: 'completed' }), [landedItem()])).toEqual({
      kind: 'landed', commit: 'abc1234def', branch: 'queue/orc-1-abc123', summary: 'Added the export button.',
      deferredChecks: ['Click Export in the rebuilt app', 'Check the file in Excel'],
    });
  });

  it('copes with a landed item whose worker left no report', () => {
    const outcome = outcomeOfSpareRun(runOf(), [itemOf({ state: 'landed', landedCommit: null })]);
    expect(outcome).toMatchObject({ kind: 'landed', commit: 'not recorded', deferredChecks: [] });
  });

  it('puts a set-aside job in plain words: no internal code, no secret, no path outside the project', () => {
    const outcome = outcomeOfSpareRun(runOf(), [itemOf({
      state: 'parked', parkReason: 'round-limit',
      detail: `Gave up. See /Users/someone/private/log.txt and ${ROOT}/src/a.ts, token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789.`,
    })]);
    expect(outcome.kind).toBe('set-aside');
    const reason = (outcome as { reason: string }).reason;
    expect(reason).toContain('used all its rounds');
    expect(reason).toContain('src/a.ts');
    expect(reason).not.toContain('round-limit');
    expect(reason).not.toContain('/Users/someone');
    expect(reason).not.toContain(ROOT);
    expect(reason).not.toContain('sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('gives a set-aside job with no reason a plain sentence', () => {
    expect(outcomeOfSpareRun(runOf(), [itemOf({ state: 'parked' })])).toEqual({ kind: 'set-aside', reason: 'The job was set aside.' });
  });

  it('calls a job parked by a cancel, or skipped before it started, cancelled', () => {
    const cancelled = { kind: 'cancelled', reason: SPARE_RUN_CANCELLED_REASON };
    expect(outcomeOfSpareRun(runOf({ status: 'cancelled' }), [itemOf({ state: 'parked', parkReason: 'cancelled', detail: 'Run cancelled by spare-time.' })])).toEqual(cancelled);
    expect(outcomeOfSpareRun(runOf({ status: 'cancelled' }), [itemOf({ state: 'skipped' })])).toEqual(cancelled);
    expect(outcomeOfSpareRun(runOf({ status: 'cancelled' }), [])).toEqual(cancelled);
  });

  it.each(['discovered', 'needs-answer', 'queued', 'preparing', 'working', 'fixing', 'awaiting-slot', 'verifying', 'landing'] as const)(
    'is still running while the item is %s',
    (state) => { expect(outcomeOfSpareRun(runOf(), [itemOf({ state })])).toEqual({ kind: 'running' }); },
  );

  it('does not count Pause everything as an ending: the item is held, whether the run is paused or not', () => {
    const held = itemOf({ state: 'queued', heldAt: 5, detail: 'Paused', branchName: 'queue/orc-1-abc123' });
    expect(outcomeOfSpareRun(runOf({ status: 'paused' }), [held])).toEqual({ kind: 'running' });
    expect(outcomeOfSpareRun(runOf({ status: 'paused' }), [{ ...held, state: 'awaiting-slot' }])).toEqual({ kind: 'running' });
    expect(outcomeOfSpareRun(runOf({ status: 'paused' }), [])).toEqual({ kind: 'running' });
  });
});

describe('settling claims', () => {
  it('a landed run moves the ticket to the landed status, never done, and comments what changed', () => {
    const saved = claim();
    world.item = landedItem();
    expect(settleSpareClaims(deps())).toEqual([{ claimId: saved.id, state: 'landed' }]);
    expect(claims.get(saved.id)).toMatchObject({ state: 'landed', lastSetStatusId: LANDED, finishedAt: 9_000, reason: null });
    const [move, comment, ...more] = writtenBySettle();
    expect(more).toEqual([]);
    expect(move).toMatchObject({ op: 'move', targetStatusId: LANDED, allowedStatusIds: [STARTED], state: 'pending' });
    expect(move.targetStatusId).not.toBe(DONE);
    expect(comment).toMatchObject({ op: 'comment', afterMoveId: move.id });
    expect(comment.commentText).toContain('it has landed');
    expect(comment.commentText).toContain('Added the export button.');
    expect(comment.commentText).toContain('Commit: abc1234def on branch queue/orc-1-abc123.');
    expect(comment.commentText).toContain('- Click Export in the rebuilt app');
    expect(comment.commentText).toContain('- Check the file in Excel');
    expect(move.fallbackComment).toContain('did not move this ticket');
  });

  it('a set-aside run hands the ticket back to the hand-back status with the reason', () => {
    const saved = claim();
    world.item = itemOf({ state: 'parked', parkReason: 'merge-conflict' });
    expect(settleSpareClaims(deps())).toEqual([{ claimId: saved.id, state: 'handed-back' }]);
    expect(claims.get(saved.id)).toMatchObject({ state: 'handed-back', lastSetStatusId: HAND_BACK });
    expect(claims.get(saved.id)?.reason).toContain('clashed with changes');
    const [move, comment, ...more] = writtenBySettle();
    expect(more).toEqual([]);
    expect(move).toMatchObject({ op: 'move', targetStatusId: HAND_BACK, allowedStatusIds: [STARTED] });
    expect(comment.commentText).toContain('set the work aside. Reason: The work clashed with changes');
    expect(comment.commentText).toContain('Move it to Ready for Harness to try again.');
  });

  it('a cancelled run hands the ticket back with the stopped reason', () => {
    const saved = claim();
    world.run = runOf({ status: 'cancelled' });
    world.item = itemOf({ state: 'parked', parkReason: 'cancelled' });
    settleSpareClaims(deps());
    expect(claims.get(saved.id)).toMatchObject({ state: 'handed-back', reason: SPARE_RUN_CANCELLED_REASON });
    expect(writtenBySettle().map((row) => [row.op, row.targetStatusId])).toEqual([['move', HAND_BACK], ['comment', null]]);
  });

  it('settling twice writes once', () => {
    claim();
    world.item = landedItem();
    expect(settleSpareClaims(deps())).toHaveLength(1);
    const after = rowCount();
    expect(settleSpareClaims(deps())).toEqual([]);
    expect(rowCount()).toBe(after);
    world.item = itemOf({ state: 'parked', parkReason: 'worker-error' });
    expect(settleSpareClaims(deps())).toEqual([]);
    expect(rowCount()).toBe(after);
    expect(claims.latestForTicket('lin-ORC-1')?.state).toBe('landed');
  });

  it('leaves a claim whose run is still going alone, and writes nothing', () => {
    const saved = claim();
    const before = rowCount();
    for (const state of ['working', 'verifying', 'landing', 'queued'] as const) {
      world.item = itemOf({ state });
      expect(settleSpareClaims(deps())).toEqual([]);
    }
    expect(claims.get(saved.id)?.state).toBe('running');
    expect(rowCount()).toBe(before);
  });

  it('does not treat a job paused by Pause everything as an ending', () => {
    const saved = claim();
    world.run = runOf({ status: 'paused' });
    world.item = itemOf({ state: 'queued', heldAt: 5, detail: 'Paused' });
    expect(settleSpareClaims(deps())).toEqual([]);
    expect(claims.get(saved.id)?.state).toBe('running');
    expect(writtenBySettle()).toEqual([]);
  });

  it('hands a ticket back with a fixed reason when its run, or its item, has vanished', () => {
    const first = claim();
    const second = claims.claimTicket(claimInput('ORC-2'), claimWrites);
    world.run = null;
    expect(settleSpareClaims(deps()).map((entry) => entry.state)).toEqual(['handed-back', 'handed-back']);
    expect(claims.get(first.id)?.reason).toBe(SPARE_RUN_VANISHED_REASON);
    expect(claims.get(second.id)?.reason).toBe(SPARE_RUN_VANISHED_REASON);
    expect(writtenBySettle().map((row) => [row.op, row.targetStatusId])).toEqual([['move', HAND_BACK], ['comment', null]]);

    const third = claims.claimTicket(claimInput('ORC-3'), claimWrites);
    world.run = runOf();
    world.item = null;
    expect(settleSpareClaims(deps())).toEqual([{ claimId: third.id, state: 'handed-back' }]);
    expect(claims.get(third.id)?.reason).toBe(SPARE_RUN_VANISHED_REASON);
  });

  it('settles each running claim from its own run, leaving the others', () => {
    const done = claim();
    const going = claims.claimTicket(claimInput('ORC-2'), claimWrites);
    world.item = landedItem();
    const seen: string[] = [];
    const result = settleSpareClaims({
      ...deps(), getRun: (id) => { seen.push(id); return world.run; },
      getItem: (id) => (id === 'item-ORC-1' ? landedItem() : itemOf({ id, state: 'working' })),
    });
    expect(result).toEqual([{ claimId: done.id, state: 'landed' }]);
    expect(claims.get(going.id)?.state).toBe('running');
    expect(seen).toEqual(['run-ORC-1', 'run-ORC-2']);
  });

  it.each([
    ['saved rules are gone', undefined],
    ['is a client team', clientTeam()],
  ])('a team that %s is settled with a comment alone and no move', (_label, team) => {
    const saved = claim();
    world.team = team;
    world.item = landedItem();
    settleSpareClaims(deps());
    expect(claims.get(saved.id)).toMatchObject({ state: 'handed-back', lastSetStatusId: STARTED });
    expect(claims.get(saved.id)?.reason).toContain('ticket was not moved');
    expect(writtenBySettle().map((row) => row.op)).toEqual(['comment']);
    expect(writtenBySettle()[0].commentText).toContain('it has landed');
  });

  it('never targets the done status, even if the saved rules name it as the landed or hand-back status', () => {
    const doneStatus = { id: DONE, name: 'Done', kind: 'completed' as const };
    claim();
    world.team = ownTeam({ landedStatus: doneStatus });
    world.item = landedItem();
    settleSpareClaims(deps());
    const asDone = ownTeam({ handBackStatus: { id: DONE, name: 'Done', kind: 'unstarted' } });
    claims.claimTicket(claimInput('ORC-2'), claimWrites);
    world.team = asDone;
    world.item = itemOf({ state: 'parked', parkReason: 'worker-error' });
    settleSpareClaims({ ...deps(), getItem: () => world.item });
    const targets = db.prepare('SELECT target_status_id AS t FROM spare_time_outbox WHERE target_status_id IS NOT NULL').all<{ t: string }>().map((row) => row.t);
    expect(targets).toEqual([STARTED, STARTED]);
    expect(targets).not.toContain(DONE);
  });

  it('is rows only: it imports nothing that can reach Linear', () => {
    const source = readFileSync(new URL('./spare-time-outcome.ts', import.meta.url), 'utf8');
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
    expect(imports.filter((path) => /linear|connector|mcp/i.test(path))).toEqual([]);
    expect(imports).not.toContain('./spare-time-outbox-sender');
  });
});

describe('handBackClaim', () => {
  it('a changed ticket moves it to the hand-back status with the changed comment', () => {
    const saved = claim();
    expect(handBackClaim(deps(), saved.id, 'changed', 'The ticket changed.')).toBe(true);
    expect(claims.get(saved.id)).toMatchObject({ state: 'handed-back', reason: 'The ticket changed.', lastSetStatusId: HAND_BACK });
    const [move, comment] = writtenBySettle();
    expect(move).toMatchObject({ op: 'move', targetStatusId: HAND_BACK, allowedStatusIds: [STARTED] });
    expect(comment.commentText).toContain('This ticket changed while Harness was working on it');
    expect(comment.commentText).toContain('approve the new text');
  });

  it.each(['stopped-by-you', 'stop-line'] as const)('%s moves it to the hand-back status with the given reason', (kind) => {
    const saved = claim();
    expect(handBackClaim(deps(), saved.id, kind, `Stopped. ${ROOT}/a.ts and /Users/someone/x.log`)).toBe(true);
    const [move, comment] = writtenBySettle();
    expect(move).toMatchObject({ op: 'move', targetStatusId: HAND_BACK });
    expect(comment.commentText).toContain('Reason: Stopped. a.ts and [path removed]');
    expect(comment.commentText).not.toContain('/Users/someone');
  });

  it('a person\'s move is a comment alone: no move row, and the claim keeps the status it had', () => {
    const saved = claim();
    expect(handBackClaim(deps(), saved.id, 'person-moved', 'Moved in Linear.')).toBe(true);
    expect(claims.get(saved.id)).toMatchObject({ state: 'handed-back', lastSetStatusId: STARTED });
    const rows = writtenBySettle();
    expect(rows.map((row) => row.op)).toEqual(['comment']);
    expect(rows[0].commentText).toContain('Someone moved this ticket while Harness was working on it');
  });

  it('does nothing for a claim that is already settled or unknown', () => {
    const saved = claim();
    world.item = landedItem();
    settleSpareClaims(deps());
    const after = rowCount();
    expect(handBackClaim(deps(), saved.id, 'stopped-by-you', 'Stop.')).toBe(false);
    expect(handBackClaim(deps(), 'no-such-claim', 'changed', 'x')).toBe(false);
    expect(rowCount()).toBe(after);
    expect(claims.get(saved.id)?.state).toBe('landed');
  });

  it('once handed back, a settle pass leaves the claim alone', () => {
    const saved = claim();
    handBackClaim(deps(), saved.id, 'changed', 'The ticket changed.');
    const after = rowCount();
    world.item = itemOf({ state: 'parked', parkReason: 'cancelled' });
    expect(settleSpareClaims(deps())).toEqual([]);
    expect(rowCount()).toBe(after);
    expect(claims.get(saved.id)?.reason).toBe('The ticket changed.');
  });

  it('works when the run has vanished', () => {
    const saved = claim();
    world.run = null;
    expect(handBackClaim(deps(), saved.id, 'stop-line', `See ${ROOT}/a.ts`)).toBe(true);
    expect(writtenBySettle()[1].commentText).toContain('[path removed]');
  });
});
