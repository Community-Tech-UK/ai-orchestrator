import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';

const fakes = vi.hoisted(() => ({
  db: null as unknown,
  teams: [] as unknown[],
  move: vi.fn(async () => undefined),
  post: vi.fn(async () => undefined),
  list: vi.fn(async () => [] as { id: string; body: string; createdAt: string }[]),
}));
vi.mock('../orchestration/loop-store', () => ({ getLoopStoreService: () => ({ getDb: () => fakes.db }) }));
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ getAll: () => ({ planQueueLinearTeams: fakes.teams }) }),
}));
vi.mock('../plan-queue/linear/linear-write', () => ({
  moveLinearTicket: fakes.move,
  postLinearComment: fakes.post,
  listLinearComments: fakes.list,
}));

import { _resetSpareTimeClaimStoresForTesting, getSpareTimeClaimStore } from './spare-time-claim-store-singleton';
import { _resetSpareTimeOutboxSenderForTesting, getSpareTimeOutboxSender } from './spare-time-outbox-sender-singleton';
import { READY, STARTED, claimInput, claimWrites, clientTeam, newLoopDb, ownTeam } from './spare-time-outbox.test-helpers';

const readStatus = vi.fn(async () => ({ kind: 'status' as const, statusId: READY }));

describe('the spare-time outbox sender, wired to the app', () => {
  let db: SqliteDriver;
  beforeEach(() => {
    _resetSpareTimeClaimStoresForTesting();
    _resetSpareTimeOutboxSenderForTesting();
    vi.clearAllMocks();
    db = newLoopDb();
  });
  afterEach(() => { fakes.db = null; db.close(); });

  it('is null while the database is not available', () => {
    fakes.db = null;
    expect(getSpareTimeOutboxSender(readStatus)).toBeNull();
  });

  it('sends the saved outbox through the Linear write, to the address and status id alone, for an own team', async () => {
    fakes.db = db;
    fakes.teams = [ownTeam()] satisfies PlanQueueLinearTeam[];
    getSpareTimeClaimStore()!.claimTicket(claimInput('ORC-1'), claimWrites);
    await getSpareTimeOutboxSender(readStatus)!.sendDue();
    expect(fakes.move).toHaveBeenCalledExactlyOnceWith('ORC-1', STARTED);
    expect(fakes.post).toHaveBeenCalledTimes(1);
    expect(fakes.post.mock.calls[0]).toEqual(['ORC-1', expect.stringContaining('Harness ref:')]);
  });

  it('reads the team rules saved now, so a client team is never written to', async () => {
    fakes.db = db;
    fakes.teams = [clientTeam()];
    getSpareTimeClaimStore()!.claimTicket(claimInput('COM-1', { teamId: 't-com' }), claimWrites);
    await getSpareTimeOutboxSender(readStatus)!.sendDue();
    expect(readStatus).not.toHaveBeenCalled();
    expect(fakes.move).not.toHaveBeenCalled();
    expect(fakes.post).not.toHaveBeenCalled();
  });

  it('is one sender while the database is the same', () => {
    fakes.db = db;
    expect(getSpareTimeOutboxSender(readStatus)).toBe(getSpareTimeOutboxSender(readStatus));
  });
});
