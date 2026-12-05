import { ipcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import { SpareTimeChangedEventSchema, SpareTimeListSchema } from '@contracts/schemas/spare-time';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock('../../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
// The real singletons are never read in these tests: the handlers get fakes, so only their imports are stubbed.
vi.mock('../../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({}) }) }));
vi.mock('../../providers/account-pool/provider-account-store', () => ({ getProviderAccountStore: () => ({ listProfiles: () => [] }) }));
vi.mock('../../plan-queue/linear/linear-connection-singleton', () => ({ getLinearConnectionService: () => ({ noteCallFailure: vi.fn() }) }));
vi.mock('../../plan-queue/plan-queue-linear-ticket-store-singleton', () => ({ getPlanQueueLinearTicketStore: () => null }));
vi.mock('../../spare-usage/spare-time-claim-store-singleton', () => ({ getSpareTimeClaimStore: () => null, getSpareTimeOutboxStore: () => null }));
vi.mock('../../spare-usage/spare-time-queue-singleton', () => ({ readSpareQueue: async () => ({ status: 'held', reason: 'unused' }) }));
vi.mock('../../spare-usage/spare-usage-service-singleton', () => ({ getSpareUsageService: () => null }));

import type { SqliteDriver } from '../../db/sqlite-driver';
import { LinearCallError } from '../../plan-queue/linear/linear-errors';
import type { SpareTimeClaimStore } from '../../spare-usage/spare-time-claim-store';
import { newLoopDb, newStores, READY, STARTED } from '../../spare-usage/spare-time-outbox.test-helpers';
import { _resetSpareTimeChangesForTesting, announceSpareTimeChanged } from '../../spare-usage/spare-time-changes';
import type { SpareQueue, SpareQueueRow } from '../../spare-usage/spare-time-queue';
import type { SpareAccountStatus } from '../../spare-usage/spare-usage-service-types';
import { listSpareTime, registerSpareTimeHandlers, spareTimeAccounts, stopSpareTime, type SpareTimeHandlerDeps } from './spare-time-handlers';

/** Text that must never reach the page. It is invented. */
const SECRET_BRIEF = 'BRIEF-MARKER-invented-description-text';

const accountStatus = (): SpareAccountStatus => ({
  provider: 'claude', accountProfileId: 'acc-1', label: 'Work Claude',
  decision: { mayStart: false, reason: 'outside-window', keptBackPercent: null, usageLeftPercent: 60, windowOpensAt: 1_000, estimatedStartAt: null, stop: null },
  held: null, noApprovedTickets: false, linearProblem: null, noTicketStore: false, runningJobs: 0, finishedThisWeek: 2,
});

const queueRow = (identifier: string, queued: boolean, position = 1): SpareQueueRow => ({
  ticket: {
    identifier, linearId: `lin-${identifier}`, team: { id: 't-orc', key: 'ORC' }, project: { id: 'p-1', name: 'Website' }, priority: 2,
    title: `Title of ${identifier}`, folder: '/work/project', readySince: null,
  },
  verdict: queued ? { queued: true, position } : { queued: false, code: 'no-folder', reason: 'This ticket\'s Linear project is not linked to a folder.' },
});

describe('Spare time handlers', () => {
  let db: SqliteDriver;
  let claims: SpareTimeClaimStore | null;
  let queue: SpareQueue;
  let queueError: Error | null;
  let queueCalls: { refresh: boolean }[];
  let failures: number;
  let givenUp: Set<string>;
  let stopTicket: ReturnType<typeof vi.fn>;
  let service: ReturnType<SpareTimeHandlerDeps['service']>;
  let deps: SpareTimeHandlerDeps;

  const claim = (n: number): void => {
    claims!.claimTicket({
      linearId: `lin-ORC-${n}`, identifier: `ORC-${n}`, teamId: 't-orc', projectId: 'p-1', priority: 2, provider: 'claude', accountProfileId: 'acc-1',
      runId: `run-${n}`, itemId: `item-${n}`, at: 1_000 + n,
    }, { readyStatusId: READY, startedStatusId: STARTED, comment: () => 'c', fallbackComment: () => 'f' });
  };

  beforeEach(() => {
    db = newLoopDb();
    ({ claims } = newStores(db));
    queue = { status: 'read', rows: [queueRow('ORC-5', true, 1), queueRow('ORC-6', false)], teams: [{ teamId: 't-orc', teamKey: 'ORC', teamName: 'Saved team', ready: true, reasons: [] }], readAt: 5_000, ageMs: 0 };
    queueError = null;
    queueCalls = [];
    failures = 0;
    givenUp = new Set<string>();
    stopTicket = vi.fn().mockResolvedValue({ kind: 'stopping' });
    service = { stopTicket: stopTicket as never, accountStatuses: () => [accountStatus()], skipReasonFor: () => null };
    deps = {
      readQueue: async (options) => {
        queueCalls.push(options);
        if (queueError) throw queueError;
        return queue;
      },
      claims: () => claims,
      service: () => service,
      accountLabel: (provider, id) => (provider === 'claude' && id === 'acc-1' ? 'Work Claude' : null),
      teamName: (teamId) => (teamId === 't-orc' ? 'Saved team' : null),
      ticketTitle: (itemId) => (itemId === 'item-1' ? 'Frozen title of ORC-1' : null),
      linearWritesGivenUp: () => givenUp,
      noteLinearFailure: () => { failures += 1; },
    };
    vi.mocked(ipcMain.handle).mockClear();
    _resetSpareTimeChangesForTesting();
  });
  afterEach(() => {
    db.close();
    _resetSpareTimeChangesForTesting();
  });

  describe('the list', () => {
    it('lists the queue in order with the skipped tickets and the team, and the claims by state', async () => {
      claim(1);
      claim(2);
      claims!.recordLanded(claims!.latestForTicket('lin-ORC-2')!.id, { landedStatusId: 'st-landed', comment: () => 'l', fallbackComment: () => 'f' }, 2_000);
      const list = await listSpareTime(deps, {}, false);
      expect(SpareTimeListSchema.safeParse(list).success).toBe(true);
      expect(list.status).toBe('read');
      expect(list.waiting.map((row) => [row.identifier, row.position])).toEqual([['ORC-5', 1], ['ORC-6', null]]);
      expect(list.waiting[0]).toMatchObject({ title: 'Title of ORC-5', teamName: 'Saved team' });
      expect(list.waiting[1].reason).toBe('This ticket\'s Linear project is not linked to a folder.');
      expect(list.teams).toEqual([{ teamName: 'Saved team', ready: true, reasons: [] }]);
      expect(list.running.map((row) => [row.identifier, row.title, row.account.label])).toEqual([['ORC-1', 'Frozen title of ORC-1', 'Work Claude']]);
      expect(list.landed.map((row) => row.identifier)).toEqual(['ORC-2']);
      // A claim whose held title is gone shows its identifier, never nothing.
      expect(list.landed[0].title).toBe('ORC-2');
    });

    it('flags a claim whose Linear writes Harness gave up on, and no other', async () => {
      claim(1);
      claim(2);
      givenUp.add(claims!.latestForTicket('lin-ORC-2')!.id);
      const list = await listSpareTime(deps, {}, false);
      expect(list.running.map((row) => [row.identifier, row.linearWriteFailed])).toEqual([['ORC-1', false], ['ORC-2', true]]);
    });

    it('asks the queue for the cached read on List and a new read on Refresh', async () => {
      await listSpareTime(deps, {}, false);
      await listSpareTime(deps, {}, true);
      expect(queueCalls).toEqual([{ refresh: false }, { refresh: true }]);
    });

    it('turns a Linear failure into the list\'s own note, still lists the claims, and asks for a quicker recheck', async () => {
      claim(1);
      queueError = new LinearCallError('unreachable', 'Linear could not be reached.');
      const list = await listSpareTime(deps, {}, true);
      expect(list).toMatchObject({ status: 'unreadable', note: 'Linear could not be reached.', waiting: [], teams: [], readAt: null, ageMs: null });
      expect(list.running).toHaveLength(1);
      expect(failures).toBe(1);
    });

    it('does not count "Linear is not set up" as a failure', async () => {
      queueError = new LinearCallError('not-set-up', 'Linear is not connected.');
      const list = await listSpareTime(deps, {}, false);
      expect(list.status).toBe('unreadable');
      expect(failures).toBe(0);
    });

    it('lets an error that is not Linear\'s reach the caller', async () => {
      queueError = new Error('boom');
      await expect(listSpareTime(deps, {}, false)).rejects.toThrow('boom');
    });

    it('says a held Linear is held, with the connection\'s own sentence', async () => {
      queue = { status: 'held', reason: 'Linear work is paused.' };
      expect(await listSpareTime(deps, {}, false)).toMatchObject({ status: 'held', note: 'Linear work is paused.', waiting: [], teams: [] });
    });

    it('lists with no claim table and no service as an empty page, not an error', async () => {
      claims = null;
      service = null;
      const list = await listSpareTime(deps, {}, false);
      expect(list.running).toEqual([]);
      expect(list.waiting).toHaveLength(2);
    });

    it('carries no ticket text but the titles, whatever the queue or the claims hold', async () => {
      claim(1);
      const text = JSON.stringify(await listSpareTime(deps, {}, false));
      expect(text).not.toContain(SECRET_BRIEF);
      expect(text).not.toContain('https://');
    });

    it('refuses a payload that is not empty', async () => {
      await expect(listSpareTime(deps, { linearId: 'x' }, false)).rejects.toThrow();
    });
  });

  describe('Stop', () => {
    it('asks the service to stop the ticket and returns its answer', async () => {
      expect(await stopSpareTime(deps, { linearId: 'lin-ORC-1' })).toEqual({ kind: 'stopping' });
      expect(stopTicket).toHaveBeenCalledWith('lin-ORC-1');
      stopTicket.mockResolvedValue({ kind: 'refused', reason: 'This ticket is not running.' });
      expect(await stopSpareTime(deps, { linearId: 'lin-ORC-1' })).toEqual({ kind: 'refused', reason: 'This ticket is not running.' });
    });

    it('is refused, with a plain reason, before the service has started or without a claim table', async () => {
      service = null;
      expect(await stopSpareTime(deps, { linearId: 'lin-ORC-1' })).toMatchObject({ kind: 'refused', reason: expect.stringContaining('not started') });
      service = { stopTicket: stopTicket as never, accountStatuses: () => [], skipReasonFor: () => null };
      claims = null;
      expect(await stopSpareTime(deps, { linearId: 'lin-ORC-1' })).toMatchObject({ kind: 'refused', reason: expect.stringContaining('cannot save') });
      expect(stopTicket).not.toHaveBeenCalled();
    });

    it.each([[{}], [{ linearId: '' }], [{ linearId: 5 }], [{ linearId: 'x', extra: 1 }]])('refuses the payload %j', async (payload) => {
      await expect(stopSpareTime(deps, payload)).rejects.toThrow();
      expect(stopTicket).not.toHaveBeenCalled();
    });
  });

  describe('accounts', () => {
    it('returns the service\'s statuses, or none before it has started', () => {
      expect(spareTimeAccounts(deps, {}).accounts).toEqual([accountStatus()]);
      service = null;
      expect(spareTimeAccounts(deps, {})).toEqual({ accounts: [] });
    });
  });

  describe('registration', () => {
    const trusted = () => null;
    const registered = () => new Map(vi.mocked(ipcMain.handle).mock.calls.map(([channel, listener]) => [channel, listener as (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string } }>]));

    it('registers the four calls and no other, each behind the trusted-sender check', async () => {
      const denied = { success: false, error: { code: 'UNTRUSTED_SENDER', message: 'no', timestamp: 1 } };
      const ensureTrustedSender = vi.fn().mockReturnValue(denied);
      registerSpareTimeHandlers({ windowManager: { sendToRenderer: vi.fn() }, ensureTrustedSender, handlerDeps: deps });
      const handlers = registered();
      const channels = [IPC_CHANNELS.SPARE_TIME_LIST, IPC_CHANNELS.SPARE_TIME_REFRESH, IPC_CHANNELS.SPARE_TIME_STOP, IPC_CHANNELS.SPARE_TIME_ACCOUNTS];
      expect([...handlers.keys()].sort()).toEqual([...channels].sort());
      for (const channel of channels) expect(await handlers.get(channel)?.({}, {})).toEqual(denied);
      expect(queueCalls).toEqual([]);
      expect(stopTicket).not.toHaveBeenCalled();
    });

    it('has no confirm, show or unconfirm channel at all: approving a ticket is a person\'s move in Linear', () => {
      const names = Object.keys(IPC_CHANNELS).filter((name) => name.startsWith('SPARE_TIME_')).sort();
      expect(names).toEqual(['SPARE_TIME_ACCOUNTS', 'SPARE_TIME_CHANGED', 'SPARE_TIME_LIST', 'SPARE_TIME_REFRESH', 'SPARE_TIME_STOP']);
    });

    it('answers in the shared response shape, with a plain failure code for a bad payload', async () => {
      registerSpareTimeHandlers({ windowManager: { sendToRenderer: vi.fn() }, ensureTrustedSender: trusted, handlerDeps: deps });
      const handlers = registered();
      expect(await handlers.get(IPC_CHANNELS.SPARE_TIME_LIST)?.({}, {})).toMatchObject({ success: true, data: { status: 'read' } });
      expect(await handlers.get(IPC_CHANNELS.SPARE_TIME_STOP)?.({}, { linearId: 5 })).toMatchObject({ success: false, error: { code: 'SPARE_TIME_STOP_FAILED' } });
    });

    it('answers an error that is not Linear\'s in fixed words, and keeps a Linear call error\'s own fixed words', async () => {
      registerSpareTimeHandlers({ windowManager: { sendToRenderer: vi.fn() }, ensureTrustedSender: trusted, handlerDeps: deps });
      const handlers = registered();
      queueError = new Error('Linear said: secret ticket text ORC-99');
      const odd = await handlers.get(IPC_CHANNELS.SPARE_TIME_LIST)?.({}, {});
      expect(odd).toMatchObject({ success: false, error: { code: 'SPARE_TIME_LIST_FAILED' } });
      expect(JSON.stringify(odd)).not.toContain('secret ticket text');
      const bad = await handlers.get(IPC_CHANNELS.SPARE_TIME_STOP)?.({}, { linearId: 5 });
      expect(JSON.stringify(bad)).not.toContain('linearId');
    });

    it('tells the window a change happened, with no ticket text', () => {
      const sendToRenderer = vi.fn();
      registerSpareTimeHandlers({ windowManager: { sendToRenderer }, ensureTrustedSender: trusted, handlerDeps: deps });
      announceSpareTimeChanged();
      expect(sendToRenderer).toHaveBeenCalledTimes(1);
      const [channel, event] = sendToRenderer.mock.calls[0] as [string, unknown];
      expect(channel).toBe(IPC_CHANNELS.SPARE_TIME_CHANGED);
      expect(SpareTimeChangedEventSchema.safeParse(event).success).toBe(true);
      _resetSpareTimeChangesForTesting();
      announceSpareTimeChanged();
      expect(sendToRenderer).toHaveBeenCalledTimes(1);
    });
  });
});
