import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { SpareTimeClaimStore } from './spare-time-claim-store';
import { OUTBOX_BACKOFF_BASE_MS, OUTBOX_BACKOFF_MAX_MS, SpareTimeOutboxSender, outboxBackoffMs } from './spare-time-outbox-sender';
import type { SpareTimeOutboxStore } from './spare-time-outbox-store';
import {
  DONE, FakeLinear, HAND_BACK, LANDED, READY, SOMEWHERE_ELSE, STARTED, TestClock, claimInput, claimWrites, clientTeam,
  handBackWrites, landedWrites, newLoopDb, newStores, ownTeam,
} from './spare-time-outbox.test-helpers';
import { harnessRefLine } from './spare-time-comments';
import { OUTBOX_MAX_FAILURES } from './spare-usage-constants';

let db: SqliteDriver;
let claims: SpareTimeClaimStore;
let outbox: SpareTimeOutboxStore;
let linear: FakeLinear;
let clock: TestClock;
let teams: PlanQueueLinearTeam[];

beforeEach(() => {
  db = newLoopDb();
  ({ claims, outbox } = newStores(db));
  linear = new FakeLinear();
  clock = new TestClock();
  teams = [ownTeam()];
});
afterEach(() => db.close());

/** A sender as the app would start one after a restart: a new object over the same table. */
const newSender = () => new SpareTimeOutboxSender({ store: outbox, ...linear.deps, readTeams: () => teams, now: clock.now });
const rows = (linearId: string) => outbox.listForTicket(linearId);
const states = (linearId: string) => rows(linearId).map((row) => row.state);

/** A ticket Harness has claimed, sitting in the ready status. */
function claimedTicket(identifier: string) {
  linear.status.set(identifier, READY);
  return claims.claimTicket(claimInput(identifier, { at: clock.ms }), claimWrites);
}

describe('sending in order', () => {
  it('moves and comments for each event of a ticket in the order they were recorded', async () => {
    const claim = claimedTicket('ORC-1');
    claims.recordLanded(claim.id, landedWrites, clock.ms);
    await newSender().sendDue();
    expect(linear.applied).toEqual([
      'move ORC-1 st-started', 'comment ORC-1', `move ORC-1 ${LANDED}`, 'comment ORC-1',
    ]);
    expect(states('lin-ORC-1')).toEqual(['sent', 'sent', 'sent', 'sent']);
    expect(rows('lin-ORC-1').map((row) => row.result)).toEqual(['moved', 'posted', 'moved', 'posted']);
    expect(linear.comments.get('ORC-1')?.[0]).toContain('started on this');
    expect(linear.comments.get('ORC-1')?.[1]).toContain('it has landed');
    expect(outbox.openCount()).toBe(0);
  });

  it('does not make a second pass over rows that are sent', async () => {
    claimedTicket('ORC-1');
    const sender = newSender();
    await sender.sendDue();
    const calls = linear.calls.length;
    await sender.sendDue();
    expect(linear.calls).toHaveLength(calls);
  });

  it('lets a ticket whose Linear calls fail wait without holding up another ticket', async () => {
    claimedTicket('ORC-1');
    claimedTicket('ORC-2');
    linear.downFor.add('ORC-1');
    await newSender().sendDue();
    expect(linear.applied).toEqual(['move ORC-2 st-started', 'comment ORC-2']);
    expect(states('lin-ORC-1')).toEqual(['pending', 'pending']);
    expect(states('lin-ORC-2')).toEqual(['sent', 'sent']);

    linear.downFor.clear();
    clock.advance(OUTBOX_BACKOFF_BASE_MS);
    await newSender().sendDue();
    expect(linear.applied.slice(2)).toEqual(['move ORC-1 st-started', 'comment ORC-1']);
  });

  it('does not start the same pass twice at once', async () => {
    claimedTicket('ORC-1');
    const sender = newSender();
    await Promise.all([sender.sendDue(), sender.sendDue()]);
    expect(linear.applied).toEqual(['move ORC-1 st-started', 'comment ORC-1']);
  });
});

describe('a write recorded before it was sent', () => {
  it('is marked sending before the Linear call is made, for a move and for a comment', async () => {
    claimedTicket('ORC-1');
    linear.watch = () => outbox.nextRow('lin-ORC-1')!.state;
    await newSender().sendDue();
    expect(linear.rowStateDuringWrite).toEqual(['sending', 'sending']);
    expect(rows('lin-ORC-1').map((row) => row.attempts)).toEqual([1, 1]);
  });

  it('is not repeated when a restart finds a move marked sending that Linear had already applied', async () => {
    claimedTicket('ORC-1');
    const [move] = rows('lin-ORC-1');
    outbox.markSending(move.id, clock.ms);
    linear.status.set('ORC-1', STARTED); // the move reached Linear; the answer, and the mark "sent", were lost with the crash
    await newSender().sendDue();
    expect(linear.count('move')).toBe(0);
    expect(rows('lin-ORC-1').map((row) => row.result)).toEqual(['already-there', 'posted']);
    expect(linear.comments.get('ORC-1')).toHaveLength(1);
  });

  it('sends a move marked sending once when Linear had not applied it', async () => {
    claimedTicket('ORC-1');
    outbox.markSending(rows('lin-ORC-1')[0].id, clock.ms);
    await newSender().sendDue();
    expect(linear.applied.filter((call) => call.startsWith('move'))).toEqual(['move ORC-1 st-started']);
  });

  it('is not repeated when a restart finds a comment marked sending that is on the ticket, found by its marker', async () => {
    claimedTicket('ORC-1');
    const [move, comment] = rows('lin-ORC-1');
    outbox.markSending(move.id, clock.ms);
    outbox.markSent(move.id, 'moved', clock.ms);
    linear.status.set('ORC-1', STARTED);
    outbox.markSending(comment.id, clock.ms);
    linear.comments.set('ORC-1', ['An older comment.', comment.commentText!]); // posted before the crash
    await newSender().sendDue();
    expect(linear.count('comment')).toBe(0);
    expect(linear.comments.get('ORC-1')).toHaveLength(2);
    expect(outbox.get(comment.id)).toMatchObject({ state: 'sent', result: 'found' });
  });

  it('sends a comment marked sending once when its marker is not on the ticket', async () => {
    claimedTicket('ORC-1');
    const [move, comment] = rows('lin-ORC-1');
    outbox.markSending(move.id, clock.ms);
    outbox.markSent(move.id, 'moved', clock.ms);
    linear.status.set('ORC-1', STARTED);
    outbox.markSending(comment.id, clock.ms);
    linear.comments.set('ORC-1', ['Someone else\'s comment, with no Harness ref.']);
    await newSender().sendDue();
    await newSender().sendDue();
    expect(linear.applied.filter((call) => call.startsWith('comment'))).toEqual(['comment ORC-1']);
    expect(outbox.get(comment.id)).toMatchObject({ state: 'sent', result: 'posted' });
  });

  it('looks for the marker by the row\'s own Harness ref line, so another row\'s line does not count', async () => {
    claimedTicket('ORC-1');
    const [move, comment] = rows('lin-ORC-1');
    outbox.markSending(move.id, clock.ms);
    outbox.markSent(move.id, 'moved', clock.ms);
    linear.status.set('ORC-1', STARTED);
    outbox.markSending(comment.id, clock.ms);
    linear.comments.set('ORC-1', [`Some text\n\n${harnessRefLine(move.id)}`]);
    await newSender().sendDue();
    expect(linear.count('comment')).toBe(1);
  });

  it('does not repeat a move whose call threw after Linear applied it', async () => {
    claimedTicket('ORC-1');
    linear.applyThenThrow.add('move');
    const sender = newSender();
    await sender.sendDue();
    expect(states('lin-ORC-1')).toEqual(['pending', 'pending']);
    expect(outbox.nextRow('lin-ORC-1')?.attempts).toBe(1);
    clock.advance(OUTBOX_BACKOFF_BASE_MS);
    await sender.sendDue();
    expect(linear.applied).toEqual(['move ORC-1 st-started', 'comment ORC-1']);
    expect(rows('lin-ORC-1')[0].result).toBe('already-there');
  });

  it('does not repeat a comment whose call threw after Linear took it', async () => {
    claimedTicket('ORC-1');
    linear.applyThenThrow.add('comment');
    const sender = newSender();
    await sender.sendDue();
    expect(states('lin-ORC-1')).toEqual(['sent', 'pending']);
    clock.advance(OUTBOX_BACKOFF_BASE_MS);
    await sender.sendDue();
    expect(linear.comments.get('ORC-1')).toHaveLength(1);
    expect(rows('lin-ORC-1')[1]).toMatchObject({ state: 'sent', result: 'found' });
  });
});

describe('a person moved the ticket', () => {
  it('posts the fallback comment and does not move it, then drops the comment the move came with', async () => {
    claimedTicket('ORC-1');
    linear.status.set('ORC-1', SOMEWHERE_ELSE); // a person moved it out of Ready before Harness's write went out
    await newSender().sendDue();
    expect(linear.count('move')).toBe(0);
    expect(linear.status.get('ORC-1')).toBe(SOMEWHERE_ELSE);
    const [move, comment] = rows('lin-ORC-1');
    expect(linear.comments.get('ORC-1')).toEqual([move.fallbackComment]);
    expect(linear.comments.get('ORC-1')![0]).toContain('did not move this ticket because someone else had moved it');
    expect(move).toMatchObject({ state: 'sent', result: 'person-moved' });
    expect(comment).toMatchObject({ state: 'dropped', result: 'move-not-made' });
  });

  it('leaves a ticket a person moved after the claim where they put it, when the run lands', async () => {
    const claim = claimedTicket('ORC-1');
    await newSender().sendDue();
    linear.status.set('ORC-1', SOMEWHERE_ELSE);
    claims.recordLanded(claim.id, landedWrites, clock.ms);
    await newSender().sendDue();
    expect(linear.status.get('ORC-1')).toBe(SOMEWHERE_ELSE);
    expect(linear.applied.filter((call) => call.startsWith('move'))).toEqual(['move ORC-1 st-started']);
    expect(linear.comments.get('ORC-1')!.at(-1)).toContain('it has landed');
    expect(linear.comments.get('ORC-1')!.at(-1)).toContain('did not move this ticket');
  });

  it('says so once when a restart finds the fallback comment already on the ticket', async () => {
    claimedTicket('ORC-1');
    linear.status.set('ORC-1', SOMEWHERE_ELSE);
    const [move] = rows('lin-ORC-1');
    outbox.markSending(move.id, clock.ms);
    linear.comments.set('ORC-1', [move.fallbackComment!]);
    await newSender().sendDue();
    expect(linear.count('comment')).toBe(0);
    expect(outbox.get(move.id)).toMatchObject({ state: 'sent', result: 'person-moved' });
  });

  it('reads the ticket\'s status before every move', async () => {
    claimedTicket('ORC-1');
    await newSender().sendDue();
    expect(linear.calls.slice(0, 2)).toEqual(['read ORC-1', 'move ORC-1']);
  });
});

describe('Linear unreachable for an hour', () => {
  it('loses nothing, waits with a growing delay, and sends everything in order once it is back', async () => {
    const claim = claimedTicket('ORC-1');
    linear.down = true;
    const sender = newSender();
    for (let minute = 0; minute < 60; minute += 1) {
      await sender.sendDue();
      if (minute === 20) claims.recordLanded(claim.id, landedWrites, clock.ms); // an event during the outage
      clock.advance(60_000);
    }
    expect(linear.applied).toEqual([]);
    expect(states('lin-ORC-1')).toEqual(['pending', 'pending', 'pending', 'pending']);

    linear.down = false;
    clock.advance(OUTBOX_BACKOFF_MAX_MS);
    await sender.sendDue();
    expect(linear.applied).toEqual([
      'move ORC-1 st-started', 'comment ORC-1', `move ORC-1 ${LANDED}`, 'comment ORC-1',
    ]);
    expect(states('lin-ORC-1')).toEqual(['sent', 'sent', 'sent', 'sent']);
    expect(linear.status.get('ORC-1')).toBe(LANDED);
  });

  it('waits out the delay instead of calling Linear again before the row is due', async () => {
    claimedTicket('ORC-1');
    linear.down = true;
    const sender = newSender();
    await sender.sendDue();
    const calls = linear.calls.length;
    clock.advance(OUTBOX_BACKOFF_BASE_MS - 1);
    await sender.sendDue();
    expect(linear.calls).toHaveLength(calls);
    clock.advance(1);
    await sender.sendDue();
    expect(linear.calls.length).toBeGreaterThan(calls);
  });

  it('holds a ticket\'s later rows behind the one that is waiting', async () => {
    const claim = claimedTicket('ORC-1');
    claims.recordLanded(claim.id, landedWrites, clock.ms);
    linear.down = true;
    await newSender().sendDue();
    linear.down = false;
    await newSender().sendDue(); // the first row is not due yet
    expect(linear.applied).toEqual([]);
  });

  it('doubles the delay after each failed send, and stops at ten minutes', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(outboxBackoffMs)).toEqual([60_000, 120_000, 240_000, 480_000, 600_000, 600_000, 600_000]);
    expect(outboxBackoffMs(0)).toBe(OUTBOX_BACKOFF_BASE_MS);
  });
});

describe('Linear failing for good', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** Runs a pass whenever the ticket's next row is due, until it has no open rows. Returns the time that passed. */
  async function runUntilDropped(sender: SpareTimeOutboxSender, linearId: string): Promise<number> {
    const start = clock.ms;
    for (let pass = 0; pass < OUTBOX_MAX_FAILURES + 5; pass += 1) {
      await sender.sendDue();
      const head = outbox.nextRow(linearId);
      if (!head) break;
      clock.advance(Math.max(head.nextTryAt - clock.ms, 0));
    }
    return clock.ms - start;
  }

  it('gives up on a write whose ticket cannot be read for about a day, and does not hold the ticket\'s later rows', async () => {
    const claim = claimedTicket('ORC-1');
    linear.down = true;
    const sender = newSender();
    const waited = await runUntilDropped(sender, 'lin-ORC-1');

    expect(waited).toBeGreaterThanOrEqual(DAY_MS);
    expect(rows('lin-ORC-1').map((row) => [row.state, row.result])).toEqual([['dropped', 'gave-up'], ['dropped', 'move-not-made']]);
    // The failure that ends the row is the limit's last one; it is dropped, not counted again.
    expect(rows('lin-ORC-1')[0]?.failures).toBe(OUTBOX_MAX_FAILURES - 1);
    expect(outbox.gaveUpClaimIds()).toEqual(new Set([claim.id]));

    claims.recordLanded(claim.id, landedWrites, clock.ms);
    linear.down = false;
    linear.status.set('ORC-1', STARTED);
    await newSender().sendDue();
    expect(linear.applied).toEqual([`move ORC-1 ${LANDED}`, 'comment ORC-1']);
    expect(states('lin-ORC-1').slice(2)).toEqual(['sent', 'sent']);
  });

  it('gives up on a move whose call keeps failing, after the same number of failures', async () => {
    claimedTicket('ORC-1');
    // The status read works; only the move itself fails.
    const failing = new SpareTimeOutboxSender({
      store: outbox, ...linear.deps, moveTicket: async () => { throw new Error('refused'); }, readTeams: () => teams, now: clock.now,
    });
    await runUntilDropped(failing, 'lin-ORC-1');
    expect(rows('lin-ORC-1')[0]).toMatchObject({ state: 'dropped', result: 'gave-up', failures: OUTBOX_MAX_FAILURES - 1 });
  });

  it('does not give up before the limit', async () => {
    claimedTicket('ORC-1');
    linear.down = true;
    const sender = newSender();
    for (let pass = 0; pass < OUTBOX_MAX_FAILURES - 1; pass += 1) {
      await sender.sendDue();
      clock.advance(OUTBOX_BACKOFF_MAX_MS);
    }
    expect(states('lin-ORC-1')).toEqual(['pending', 'pending']);
    expect(outbox.gaveUpClaimIds().size).toBe(0);
  });
});

describe('own teams only, and never Done', () => {
  it('writes nothing for a client team\'s ticket, and says so on the row', async () => {
    teams = [clientTeam()];
    claims.claimTicket(claimInput('COM-1', { teamId: 't-com', at: clock.ms }), claimWrites);
    linear.status.set('COM-1', READY);
    await newSender().sendDue();
    expect(linear.calls).toEqual([]);
    expect(rows('lin-COM-1').map((row) => [row.state, row.result])).toEqual([['dropped', 'refused-team'], ['dropped', 'refused-team']]);
    expect(linear.status.get('COM-1')).toBe(READY);
  });

  it('reads the saved teams at send time: a team made a client team after the write was recorded is refused', async () => {
    claimedTicket('ORC-1');
    teams = [ownTeam({ ownership: 'client', doneStatus: null })];
    await newSender().sendDue();
    expect(linear.calls).toEqual([]);
    expect(rows('lin-ORC-1')[0]).toMatchObject({ state: 'dropped', result: 'refused-team' });
  });

  it('refuses a row for a team that is no longer saved at all', async () => {
    claimedTicket('ORC-1');
    teams = [];
    await newSender().sendDue();
    expect(linear.calls).toEqual([]);
  });

  it('refuses a move to the done status, and to any status that is not the team\'s started, landed or hand-back one', async () => {
    const claim = claimedTicket('ORC-1');
    for (const target of [DONE, READY, SOMEWHERE_ELSE]) {
      outbox.enqueueEvent(
        { claimId: claim.id, linearId: 'lin-ORC-1', identifier: 'ORC-1', teamId: 't-orc' },
        { move: { toStatusId: target, fromStatusIds: [READY], fallbackComment: () => 'fallback' }, comment: () => 'comment' },
        clock.ms);
    }
    await newSender().sendDue();
    expect(linear.applied.filter((call) => call.startsWith('move'))).toEqual(['move ORC-1 st-started']);
    expect(linear.applied.join('\n')).not.toContain(DONE);
    const refused = rows('lin-ORC-1').filter((row) => row.op === 'move').slice(1);
    expect(refused.map((row) => [row.targetStatusId, row.state, row.result])).toEqual([
      [DONE, 'dropped', 'refused-target'], [READY, 'dropped', 'refused-target'], [SOMEWHERE_ELSE, 'dropped', 'refused-target']]);
    // The comments that came with the refused moves are not posted either.
    expect(linear.comments.get('ORC-1')).toHaveLength(1);
  });

  it('allows a move to each of the team\'s started, landed and hand-back statuses', async () => {
    const claim = claimedTicket('ORC-1');
    claims.recordLanded(claim.id, landedWrites, clock.ms);
    await newSender().sendDue();
    expect(linear.status.get('ORC-1')).toBe(LANDED);

    const second = claims.claimTicket(claimInput('ORC-2', { at: clock.ms }), claimWrites);
    linear.status.set('ORC-2', READY);
    claims.recordHandedBack(second.id, 'Stopped.', handBackWrites, clock.ms);
    await newSender().sendDue();
    expect(linear.status.get('ORC-2')).toBe(HAND_BACK);
  });
});

describe('a deleted ticket', () => {
  it('drops its rows without writing, and leaves other tickets alone', async () => {
    claimedTicket('ORC-1');
    claimedTicket('ORC-2');
    linear.gone.add('ORC-1');
    await newSender().sendDue();
    expect(rows('lin-ORC-1').map((row) => [row.state, row.result])).toEqual([['dropped', 'ticket-gone'], ['dropped', 'move-not-made']]);
    expect(linear.applied).toEqual(['move ORC-2 st-started', 'comment ORC-2']);
    expect(outbox.openCount()).toBe(0);
  });

  it('drops a comment-only row of a deleted ticket too', async () => {
    const claim = claimedTicket('ORC-1');
    await newSender().sendDue();
    claims.recordHandedBack(claim.id, 'A person moved it.', { comment: handBackWrites.comment }, clock.ms);
    linear.gone.add('ORC-1');
    await newSender().sendDue();
    expect(rows('lin-ORC-1').at(-1)).toMatchObject({ op: 'comment', state: 'dropped', result: 'ticket-gone' });
    expect(linear.comments.get('ORC-1')).toHaveLength(1);
  });
});
