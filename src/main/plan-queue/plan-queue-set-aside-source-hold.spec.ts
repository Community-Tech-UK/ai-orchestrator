import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SetAsideWorld } from './plan-queue-set-aside.test-helpers';

const linear = vi.hoisted(() => ({ reason: null as string | null, needsJames: false, blockedBy: [] as string[], asked: 0 }));
vi.mock('./linear/linear-connection-singleton', () => ({
  getLinearConnectionService: () => ({ reasonToHold: () => { linear.asked += 1; return linear.reason; }, needsJames: () => linear.needsJames, noteCallFailure: () => undefined }),
}));
vi.mock('./plan-queue-linear-ticket-store-singleton', () => ({
  getPlanQueueLinearTicketStore: () => ({ get: () => undefined, findNames: () => undefined, holdState: () => ({ identifier: 'ENG-11', askKind: null, blockedBy: linear.blockedBy }), itemIdsByIdentifier: () => new Map([['ENG-12', 'blocker']]) }),
}));

const P = '/project', SIGN_IN = 'Linear work is paused: sign in to Linear again in Settings → Connectors.';
let w: SetAsideWorld;

beforeEach(async () => {
  Object.assign(linear, { reason: null, needsJames: false, blockedBy: [], asked: 0 });
  w = new SetAsideWorld();
  w.run('tickets', P, { kind: 'tickets' });
  w.job('ticket', 'tickets', { sourceKind: 'linear', sourceRef: 'linear:one' });
  w.job('blocker', 'tickets', { sourceKind: 'linear', sourceRef: 'linear:two', state: 'working', parkReason: null });
  await w.followUp.press(P);
  w.move('ticket', 'queued');
});

describe('a followed ticket Linear keeps from starting', () => {
  it('says so, tells James when only he can clear it, and tells the page when that changes', async () => {
    const changes = async () => { await w.pass(); return w.followUp.takeChanged().length; };
    expect(w.row(P, 'ticket')).toMatchObject({ status: 'waiting-worker', reason: 'It is in the queue.' });
    await changes();
    Object.assign(linear, { reason: SIGN_IN, needsJames: true });
    expect(await changes()).toBe(1);
    expect(w.row(P, 'ticket')).toMatchObject({ status: 'needs-you', reason: SIGN_IN, next: 'It starts by itself once that is done.' });
    expect(await changes()).toBe(0);
    Object.assign(linear, { reason: 'Linear work is paused: Linear is limiting requests. Harness will try again soon.', needsJames: false });
    expect(await changes()).toBe(1);
    expect(w.row(P, 'ticket')).toMatchObject({ status: 'waiting-worker', actor: 'harness', next: 'It starts by itself once that is settled.' });
    linear.reason = null;
    expect(await changes()).toBe(1);
    expect(w.row(P, 'ticket').reason).toBe('It is in the queue.');
  });

  it('puts it before the note the queue last left on the ticket', () => {
    w.move('ticket', 'queued', { detail: 'Waiting for the current job on this Mac to finish.' });
    expect(w.row(P, 'ticket').reason).toBe('Waiting for the current job on this Mac to finish.');
    Object.assign(linear, { reason: SIGN_IN, needsJames: true });
    expect(w.row(P, 'ticket')).toMatchObject({ status: 'needs-you', reason: SIGN_IN });
  });

  it('names the ticket it waits for', () => {
    linear.blockedBy = ['ENG-12'];
    expect(w.row(P, 'ticket')).toMatchObject({ status: 'waiting-worker', reason: 'Waiting for ENG-12.' });
  });

  it('is not asked about once nothing waits for it', async () => {
    w.move('ticket', 'working');
    await w.pass(); w.followUp.takeChanged();
    linear.asked = 0;
    await w.pass(); await w.pass();
    expect(linear.asked).toBe(0);
  });
});
