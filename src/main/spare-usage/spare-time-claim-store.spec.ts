import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { harnessRefLine } from './spare-time-comments';
import type { SpareTimeClaimStore } from './spare-time-claim-store';
import type { SpareTimeOutboxStore } from './spare-time-outbox-store';
import {
  HAND_BACK, LANDED, READY, STARTED, claimInput, claimWrites, handBackWrites, landedWrites, newLoopDb, newStores,
} from './spare-time-outbox.test-helpers';

let db: SqliteDriver;
let claims: SpareTimeClaimStore;
let outbox: SpareTimeOutboxStore;
beforeEach(() => { db = newLoopDb(); ({ claims, outbox } = newStores(db)); });
afterEach(() => db.close());

const counts = () => ({
  claims: db.prepare('SELECT COUNT(*) AS n FROM spare_time_claims').get<{ n: number }>()?.n,
  outbox: db.prepare('SELECT COUNT(*) AS n FROM spare_time_outbox').get<{ n: number }>()?.n,
});

describe('claiming a ticket', () => {
  it('saves a running claim and, in order, the move to started and the comment', () => {
    const claim = claims.claimTicket(claimInput('ORC-1'), claimWrites);
    expect(claim).toMatchObject({
      linearId: 'lin-ORC-1', identifier: 'ORC-1', attempt: 1, teamId: 't-orc', projectId: 'p-1', priority: 2, provider: 'claude',
      accountProfileId: 'acct-1', runId: 'run-ORC-1', itemId: 'item-ORC-1', state: 'running', reason: null,
      lastSetStatusId: STARTED, claimedAt: 1_000, finishedAt: null,
    });
    const rows = outbox.listForTicket('lin-ORC-1');
    expect(rows.map((row) => [row.seq, row.op, row.state, row.attempts])).toEqual([[1, 'move', 'pending', 0], [2, 'comment', 'pending', 0]]);
    const [move, comment] = rows;
    expect(move).toMatchObject({ claimId: claim.id, targetStatusId: STARTED, allowedStatusIds: [READY], teamId: 't-orc', identifier: 'ORC-1' });
    expect(comment.afterMoveId).toBe(move.id);
    expect(comment.allowedStatusIds).toEqual([]);
  });

  it('puts each row\'s own Harness ref line in its comment, and no two rows of a ticket share one', () => {
    claims.claimTicket(claimInput('ORC-1'), claimWrites);
    const [move, comment] = outbox.listForTicket('lin-ORC-1');
    expect(move.fallbackComment).toContain(harnessRefLine(move.id));
    expect(comment.commentText).toContain(harnessRefLine(comment.id));
    expect(harnessRefLine(move.id)).not.toBe(harnessRefLine(comment.id));
    expect(move.fallbackComment).toContain('did not move this ticket');
    expect(comment.commentText).not.toContain('did not move this ticket');
  });

  it('refuses a second running claim for one ticket, and writes nothing for it', () => {
    claims.claimTicket(claimInput('ORC-1'), claimWrites);
    const before = counts();
    expect(() => claims.claimTicket(claimInput('ORC-1', { runId: 'run-2', itemId: 'item-2' }), claimWrites)).toThrow(/UNIQUE/);
    expect(counts()).toEqual(before);
  });

  it('counts a new attempt after a hand-back and keeps numbering its writes after the earlier ones', () => {
    const first = claims.claimTicket(claimInput('ORC-1'), claimWrites);
    claims.recordHandedBack(first.id, 'The run was stopped.', handBackWrites, 2_000);
    const second = claims.claimTicket(claimInput('ORC-1', { runId: 'run-2', itemId: 'item-2', at: 3_000 }), claimWrites);
    expect(second.attempt).toBe(2);
    expect(outbox.listForTicket('lin-ORC-1').map((row) => row.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(claims.latestForTicket('lin-ORC-1')?.id).toBe(second.id);
    expect(claims.forItem('item-ORC-1')?.id).toBe(first.id);
    expect(claims.running().map((claim) => claim.id)).toEqual([second.id]);
  });
});

describe('the end of a run', () => {
  it('records a landing and moves from started to landed, whatever the claim set last', () => {
    const claim = claims.claimTicket(claimInput('ORC-1'), claimWrites);
    expect(claims.recordLanded(claim.id, landedWrites, 5_000)).toBe(true);
    expect(claims.get(claim.id)).toMatchObject({ state: 'landed', lastSetStatusId: LANDED, finishedAt: 5_000 });
    const landing = outbox.listForTicket('lin-ORC-1').slice(2);
    expect(landing.map((row) => [row.seq, row.op])).toEqual([[3, 'move'], [4, 'comment']]);
    expect(landing[0]).toMatchObject({ targetStatusId: LANDED, allowedStatusIds: [STARTED] });
  });

  it('records a hand-back with its reason and moves from started to the hand-back status', () => {
    const claim = claims.claimTicket(claimInput('ORC-1'), claimWrites);
    expect(claims.recordHandedBack(claim.id, 'The run was stopped.', handBackWrites, 5_000)).toBe(true);
    expect(claims.get(claim.id)).toMatchObject({ state: 'handed-back', reason: 'The run was stopped.', lastSetStatusId: HAND_BACK });
    const [move, comment] = outbox.listForTicket('lin-ORC-1').slice(2);
    expect(move).toMatchObject({ op: 'move', targetStatusId: HAND_BACK, allowedStatusIds: [STARTED] });
    expect(comment.op).toBe('comment');
  });

  it('records a hand-back caused by a person\'s move as a comment alone, and keeps the status Harness last set', () => {
    const claim = claims.claimTicket(claimInput('ORC-1'), claimWrites);
    claims.recordHandedBack(claim.id, 'Someone moved the ticket.', { comment: handBackWrites.comment }, 5_000);
    expect(claims.get(claim.id)).toMatchObject({ state: 'handed-back', lastSetStatusId: STARTED });
    const added = outbox.listForTicket('lin-ORC-1').slice(2);
    expect(added.map((row) => [row.op, row.afterMoveId])).toEqual([['comment', null]]);
  });

  it('does nothing, and writes nothing, for a claim that is not running or does not exist', () => {
    const claim = claims.claimTicket(claimInput('ORC-1'), claimWrites);
    claims.recordLanded(claim.id, landedWrites, 5_000);
    const before = counts();
    expect(claims.recordLanded(claim.id, landedWrites, 6_000)).toBe(false);
    expect(claims.recordHandedBack(claim.id, 'late', handBackWrites, 6_000)).toBe(false);
    expect(claims.recordLanded('nope', landedWrites, 6_000)).toBe(false);
    expect(counts()).toEqual(before);
    expect(claims.get(claim.id)?.state).toBe('landed');
  });
});

describe('inside a caller\'s transaction', () => {
  it('rolls the claim and its writes back with the caller\'s transaction', () => {
    expect(() => db.transaction(() => {
      claims.claimTicket(claimInput('ORC-1'), claimWrites);
      expect(counts()).toEqual({ claims: 1, outbox: 2 });
      throw new Error('the run could not be created');
    })()).toThrow('the run could not be created');
    expect(counts()).toEqual({ claims: 0, outbox: 0 });
  });

  it('keeps them when the caller\'s transaction commits, and an event on a landing is part of the same transaction', () => {
    db.transaction(() => {
      const claim = claims.claimTicket(claimInput('ORC-1'), claimWrites);
      claims.recordLanded(claim.id, landedWrites, 2_000);
    })();
    expect(counts()).toEqual({ claims: 1, outbox: 4 });
  });

  it('leaves no claim without its writes when the writes cannot be saved', () => {
    expect(() => claims.claimTicket(claimInput('ORC-1'), { ...claimWrites, comment: () => { throw new Error('no wording'); } })).toThrow('no wording');
    expect(counts()).toEqual({ claims: 0, outbox: 0 });
  });
});

describe('the writes that are due', () => {
  it('lists a ticket\'s earliest open row only, and leaves a ticket waiting out a delay, with its later rows, out', () => {
    claims.claimTicket(claimInput('ORC-1'), claimWrites);
    claims.claimTicket(claimInput('ORC-2'), claimWrites);
    const [one] = outbox.listForTicket('lin-ORC-1');
    expect(outbox.dueHeads(1_000).map((row) => [row.identifier, row.seq])).toEqual([['ORC-1', 1], ['ORC-2', 1]]);

    outbox.markBackoff(one.id, 61_000, 1_000);
    expect(outbox.dueHeads(1_000).map((row) => [row.identifier, row.seq])).toEqual([['ORC-2', 1]]);
    expect(outbox.dueHeads(61_000).map((row) => [row.identifier, row.seq])).toEqual([['ORC-1', 1], ['ORC-2', 1]]);
  });

  it('moves on to the next row of a ticket once the one before is sent or dropped', () => {
    claims.claimTicket(claimInput('ORC-1'), claimWrites);
    const [move, comment] = outbox.listForTicket('lin-ORC-1');
    expect(outbox.nextRow('lin-ORC-1')?.id).toBe(move.id);
    outbox.markSending(move.id, 1_100);
    expect(outbox.nextRow('lin-ORC-1')?.id).toBe(move.id);
    outbox.markSent(move.id, 'moved', 1_200);
    expect(outbox.nextRow('lin-ORC-1')?.id).toBe(comment.id);
    outbox.markDropped(comment.id, 'ticket-gone', 1_300);
    expect(outbox.nextRow('lin-ORC-1')).toBeUndefined();
    expect(outbox.openCount()).toBe(0);
  });

  it('counts an attempt each time a row is marked sending, and will not change a row that is finished', () => {
    claims.claimTicket(claimInput('ORC-1'), claimWrites);
    const [move] = outbox.listForTicket('lin-ORC-1');
    outbox.markSending(move.id, 1_100);
    outbox.markBackoff(move.id, 2_000, 1_150);
    outbox.markSending(move.id, 2_100);
    expect(outbox.get(move.id)).toMatchObject({ state: 'sending', attempts: 2, nextTryAt: 2_000 });
    expect(outbox.markSent(move.id, 'moved', 2_200)).toBe(true);
    expect(outbox.markSending(move.id, 2_300)).toBe(false);
    expect(outbox.markDropped(move.id, 'ticket-gone', 2_300)).toBe(false);
    expect(outbox.markBackoff(move.id, 9_000, 2_300)).toBe(false);
    expect(outbox.get(move.id)).toMatchObject({ state: 'sent', result: 'moved', attempts: 2 });
  });

  it('refuses a move row without a target, allowed statuses and fallback, and a comment row without text', () => {
    claims.claimTicket(claimInput('ORC-1'), claimWrites);
    const claimId = claims.latestForTicket('lin-ORC-1')!.id;
    let seq = 50;
    const insert = (op: string, target: string | null, allowed: string | null, text: string | null, fallback: string | null) =>
      db.prepare(`INSERT INTO spare_time_outbox (id, claim_id, linear_id, identifier, team_id, seq, op, target_status_id,
        allowed_status_ids_json, comment_text, fallback_comment, state, next_try_at, created_at, updated_at)
        VALUES (?, ?, 'lin-ORC-1', 'ORC-1', 't-orc', ?, ?, ?, ?, ?, ?, 'pending', 0, 0, 0)`)
        .run(`x-${seq}`, claimId, seq++, op, target, allowed, text, fallback);
    expect(() => insert('move', null, '[]', null, 'f')).toThrow(/CHECK/);
    expect(() => insert('move', 's', null, null, 'f')).toThrow(/CHECK/);
    expect(() => insert('move', 's', '[]', null, null)).toThrow(/CHECK/);
    expect(() => insert('comment', null, null, null, null)).toThrow(/CHECK/);
    expect(() => insert('move', 's', '[]', null, 'f')).not.toThrow();
  });
});
