import Database from 'better-sqlite3';
import { ipcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import type { PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import { SpareTimeChangedEventSchema } from '@contracts/schemas/spare-time';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock('../../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
// The real singletons are never read in these tests: the handlers get fakes, so only their imports are stubbed.
vi.mock('../../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({}) }) }));
vi.mock('../../providers/account-pool/provider-account-store', () => ({ getProviderAccountStore: () => ({ listProfiles: () => [] }) }));
vi.mock('../../plan-queue/linear/linear-connection-singleton', () => ({ getLinearConnectionService: () => ({ noteCallFailure: vi.fn() }) }));
vi.mock('../../spare-usage/spare-time-confirm-singleton', () => ({ getSpareTimeConfirmService: () => ({}) }));
vi.mock('../../spare-usage/spare-time-reader-singleton', () => ({ getSpareTimeReader: () => ({}) }));
vi.mock('../../spare-usage/spare-time-ticket-store-singleton', () => ({ getSpareTimeTicketStore: () => null }));
vi.mock('../../spare-usage/spare-usage-service-singleton', () => ({ getSpareUsageService: () => null }));

import type { SqliteDriver } from '../../db/sqlite-driver';
import { runLoopMigrations } from '../../orchestration/loop-schema';
import { LinearCallError } from '../../plan-queue/linear/linear-errors';
import type { LinearListedTicket } from '../../plan-queue/linear/linear-tickets';
import { hashTicketText } from '../../plan-queue/plan-queue-linear-ticket-hash';
import type { LiveTicketRead } from '../../plan-queue/plan-queue-ticket-guard';
import {
  _resetSpareTimeChangesForTesting,
  announceSpareTimeChanged,
} from '../../spare-usage/spare-time-changes';
import { SpareTimeConfirmService } from '../../spare-usage/spare-time-confirm';
import {
  SPARE_TIME_LABEL_NAME,
  spareTimeCandidates,
  type SpareTimeListing,
} from '../../spare-usage/spare-time-reader';
import { SpareTimeTicketStore } from '../../spare-usage/spare-time-ticket-store';
import type { SpareAccountStatus } from '../../spare-usage/spare-usage-service-types';
import {
  confirmSpareTime,
  listSpareTime,
  registerSpareTimeHandlers,
  showSpareTime,
  spareTimeAccounts,
  stopSpareTime,
  unconfirmSpareTime,
  type SpareTimeHandlerDeps,
} from './spare-time-handlers';

/** Text that must reach the page only through the show call. It is invented. */
const BRIEF_MARKER = 'BRIEF-MARKER-invented-description-text';
const RESULT_TEXT = 'The report is slow because of the join.';

const status = (id: string, kind: string) => ({ id: `status-${id}`, name: id, kind });
const ownTeam = (teamId: string): PlanQueueLinearTeam => ({
  teamId, teamKey: 'COM', teamName: 'Saved team', ownership: 'own',
  startedStatus: status('doing', 'started'), handBackStatus: status('todo', 'unstarted'),
  landedStatus: status('landed', 'started'), doneStatus: status('done', 'completed'), providers: ['claude', 'codex'],
});

const listedTicket = (identifier: string): LinearListedTicket => ({
  id: `uuid-${identifier}`, identifier, title: `Title of ${identifier}`, url: `https://linear.example.test/issue/${identifier}`,
  status: { name: 'Todo', kind: 'unstarted' }, priority: 2, assignee: null, labels: [SPARE_TIME_LABEL_NAME],
  project: null, team: { id: 'team-a', name: 'Team A' }, parentId: null,
});

function liveRead(): LiveTicketRead {
  return {
    kind: 'ticket',
    ticket: {
      title: 'Look into the slow report',
      text: { description: BRIEF_MARKER, comments: [], labels: [SPARE_TIME_LABEL_NAME], priority: 2, projectName: null, relatedTickets: [], attachmentNames: [] },
      hash: hashTicketText({ title: 'Look into the slow report', description: BRIEF_MARKER, comments: [] }),
      teamId: 'team-a',
      projectId: null,
    },
  };
}

const accountStatus = (): SpareAccountStatus => ({
  provider: 'claude', accountProfileId: 'acc-1', label: 'Work Claude',
  decision: { mayStart: false, reason: 'outside-window', keptBackPercent: null, usageLeftPercent: 60, windowOpensAt: 1_000, estimatedStartAt: null, stop: null },
  held: null, noConfirmedTickets: false, linearProblem: null, noTicketStore: false, runningJobs: 0, finishedThisWeek: 2,
});

describe('Spare time handlers', () => {
  let db: SqliteDriver;
  let store: SpareTimeTicketStore | null;
  let now: number;
  let tokens: number;
  let tickets: LinearListedTicket[];
  let listing: SpareTimeListing | null;
  let listError: Error | null;
  let listCalls: { refresh?: boolean }[];
  let failures: number;
  let announced: number;
  let stopTicket: ReturnType<typeof vi.fn>;
  let service: SpareTimeHandlerDeps['service'] extends () => infer R ? R : never;
  let deps: SpareTimeHandlerDeps;

  beforeEach(() => {
    db = new Database(':memory:') as unknown as SqliteDriver;
    runLoopMigrations(db);
    store = new SpareTimeTicketStore(db);
    now = 5_000_000;
    tokens = 0;
    tickets = [listedTicket('COM-1'), listedTicket('COM-2')];
    listing = null;
    listError = null;
    listCalls = [];
    failures = 0;
    announced = 0;
    stopTicket = vi.fn().mockReturnValue({ kind: 'stopping' });
    service = { stopTicket: stopTicket as never, accountStatuses: () => [accountStatus()] };
    const reader = {
      list: async (options: { refresh?: boolean } = {}): Promise<SpareTimeListing> => {
        listCalls.push(options);
        if (listError) throw listError;
        return listing ?? { status: 'listed', rows: spareTimeCandidates(tickets, [ownTeam('team-a')], new Set(['team-a'])).map((c) => ({ ...c, folder: null })), readAt: now, ageMs: 0 };
      },
    };
    const confirm = new SpareTimeConfirmService({
      reader,
      store: () => store,
      readTicket: async () => liveRead(),
      noteReadFailure: () => { failures += 1; },
      readTeams: () => [ownTeam('team-a')],
      now: () => now,
      newToken: () => `token-${++tokens}`,
    });
    deps = {
      reader,
      confirm,
      store: () => store,
      service: () => service,
      accountLabel: (provider, accountProfileId) => (accountProfileId === 'acc-1' ? `${provider} account` : null),
      teamName: () => 'Saved team',
      noteLinearFailure: () => { failures += 1; },
      announce: () => { announced += 1; },
    };
  });

  afterEach(() => {
    db.close();
    _resetSpareTimeChangesForTesting();
    vi.mocked(ipcMain.handle).mockClear();
  });

  async function confirmed(linearId = 'uuid-COM-1'): Promise<void> {
    const shown = await showSpareTime(deps, { linearId });
    if (shown.kind !== 'shown') throw new Error('expected a shown ticket');
    expect(confirmSpareTime(deps, { token: shown.token })).toEqual({ kind: 'confirmed', linearId });
  }

  describe('payloads', () => {
    it('refuses a payload that is not exactly the call\'s own fields', async () => {
      await expect(showSpareTime(deps, {})).rejects.toThrow('IPC validation failed');
      await expect(showSpareTime(deps, { linearId: '' })).rejects.toThrow('IPC validation failed');
      await expect(showSpareTime(deps, { linearId: 'uuid-COM-1', extra: true })).rejects.toThrow('IPC validation failed');
      await expect(showSpareTime(deps, { linearId: 'x'.repeat(201) })).rejects.toThrow('IPC validation failed');
      expect(() => confirmSpareTime(deps, {})).toThrow('IPC validation failed');
      expect(() => confirmSpareTime(deps, { token: 5 })).toThrow('IPC validation failed');
      expect(() => confirmSpareTime(deps, { token: 'token-1', linearId: 'uuid-COM-1' })).toThrow('IPC validation failed');
      expect(() => unconfirmSpareTime(deps, { token: 'token-1' })).toThrow('IPC validation failed');
      expect(() => unconfirmSpareTime(deps, null)).toThrow('IPC validation failed');
      expect(() => stopSpareTime(deps, { linearId: '' })).toThrow('IPC validation failed');
      expect(() => stopSpareTime(deps, undefined)).toThrow('IPC validation failed');
      await expect(listSpareTime(deps, { refresh: true }, false)).rejects.toThrow('IPC validation failed');
      await expect(listSpareTime(deps, { refresh: true }, true)).rejects.toThrow('IPC validation failed');
      expect(() => spareTimeAccounts(deps, { all: true })).toThrow('IPC validation failed');
      // Nothing was asked of Linear, the table or the service for any of them.
      expect(listCalls).toEqual([]);
      expect(stopTicket).not.toHaveBeenCalled();
      expect(store?.list()).toEqual([]);
    });

    it('takes no payload for the list, the refresh and the accounts', async () => {
      await expect(listSpareTime(deps, undefined, false)).resolves.toMatchObject({ status: 'listed' });
      await expect(listSpareTime(deps, {}, true)).resolves.toMatchObject({ status: 'listed' });
      expect(spareTimeAccounts(deps, undefined).accounts).toHaveLength(1);
    });
  });

  describe('an unknown ticket id', () => {
    it('is refused by show, unconfirm and stop, and changes nothing', async () => {
      expect(await showSpareTime(deps, { linearId: 'uuid-nope' })).toEqual({ kind: 'refused', reason: 'This ticket is not on the Spare time list. Refresh the list.' });
      expect(unconfirmSpareTime(deps, { linearId: 'uuid-nope' })).toEqual({ kind: 'refused', reason: 'This ticket is not confirmed.' });
      // The real service says "This ticket is not running."; here the handler hands the id on and returns the answer unchanged.
      stopTicket.mockReturnValue({ kind: 'refused', reason: 'This ticket is not running.' });
      expect(stopSpareTime(deps, { linearId: 'uuid-nope' })).toEqual({ kind: 'refused', reason: 'This ticket is not running.' });
      expect(stopTicket).toHaveBeenCalledWith('uuid-nope');
      expect(store?.list()).toEqual([]);
      expect(announced).toBe(0);
    });

    it('is refused by confirm when the token is not one that was shown', () => {
      expect(confirmSpareTime(deps, { token: 'token-9' })).toMatchObject({ kind: 'refused' });
      expect(store?.list()).toEqual([]);
      expect(announced).toBe(0);
    });
  });

  describe('which call carries the brief', () => {
    it('is the show call alone; no other result holds the ticket text', async () => {
      const shown = await showSpareTime(deps, { linearId: 'uuid-COM-1' });
      expect(shown.kind).toBe('shown');
      expect(JSON.stringify(shown)).toContain(BRIEF_MARKER);

      const others: unknown[] = [];
      if (shown.kind === 'shown') others.push(confirmSpareTime(deps, { token: shown.token }));
      others.push(await listSpareTime(deps, {}, false), await listSpareTime(deps, {}, true), spareTimeAccounts(deps, {}));
      stopTicket.mockReturnValue({ kind: 'refused', reason: 'This ticket is not running.' });
      others.push(stopSpareTime(deps, { linearId: 'uuid-COM-1' }));
      others.push(unconfirmSpareTime(deps, { linearId: 'uuid-COM-1' }));
      // The row was in the table, brief and all, while the list and the refresh ran; taking it back deleted it.
      expect(store?.get('uuid-COM-1')).toBeUndefined();
      for (const result of others) expect(JSON.stringify(result)).not.toContain(BRIEF_MARKER);
    });

    it('stays out of the list while the ticket is confirmed, and out of the list of a held or labelless Linear', async () => {
      await confirmed();
      expect(store?.get('uuid-COM-1')?.approvedBrief).toContain(BRIEF_MARKER);
      for (const refresh of [false, true]) expect(JSON.stringify(await listSpareTime(deps, {}, refresh))).not.toContain(BRIEF_MARKER);
      listing = { status: 'held', reason: 'Linear needs you to sign in again.' };
      expect(JSON.stringify(await listSpareTime(deps, {}, false))).not.toContain(BRIEF_MARKER);
      listing = { status: 'label-problem', note: 'No label.' };
      expect(JSON.stringify(await listSpareTime(deps, {}, false))).not.toContain(BRIEF_MARKER);
    });

    it('shows a done ticket\'s result in the list, and nothing of its brief', async () => {
      await confirmed();
      store?.markRunning('uuid-COM-1', { automationId: 'auto-1', provider: 'claude', accountProfileId: 'acc-1', startedAt: now });
      store?.recordResult('uuid-COM-1', RESULT_TEXT, now + 1);
      const list = await listSpareTime(deps, {}, false);
      const done = list.tickets.find((ticket) => ticket.linearId === 'uuid-COM-1');
      expect(done).toMatchObject({ state: 'done', result: RESULT_TEXT });
      expect(JSON.stringify(list)).not.toContain(BRIEF_MARKER);
    });
  });

  describe('the list', () => {
    it('merges Linear\'s list with the table, and a refresh reads Linear again', async () => {
      await confirmed();
      const list = await listSpareTime(deps, {}, false);
      expect(list.tickets.map((ticket) => [ticket.identifier, ticket.state, ticket.canRead])).toEqual([['COM-1', 'confirmed', true], ['COM-2', 'waiting', true]]);
      expect(listCalls.at(-1)).toEqual({});
      await listSpareTime(deps, {}, true);
      expect(listCalls.at(-1)).toEqual({ refresh: true });
    });

    it('still lists what Harness holds when the table is the only thing it has', async () => {
      await confirmed();
      store?.markRunning('uuid-COM-1', { automationId: 'auto-1', provider: 'claude', accountProfileId: 'acc-1', startedAt: now });
      listing = { status: 'held', reason: 'Linear needs you to sign in again.' };
      const list = await listSpareTime(deps, {}, false);
      expect(list).toMatchObject({ status: 'held', note: 'Linear needs you to sign in again.' });
      expect(list.tickets).toHaveLength(1);
      expect(list.tickets[0]).toMatchObject({ state: 'running', runningOn: { label: 'claude account' } });
    });

    it('lists no held tickets when the table is not available', async () => {
      store = null;
      const list = await listSpareTime(deps, {}, false);
      expect(list.tickets.map((ticket) => ticket.state)).toEqual(['waiting', 'waiting']);
    });

    it('answers a Linear failure in Harness\'s own words, and asks the connection to check itself', async () => {
      listError = new LinearCallError('needs-sign-in', 'Linear needs you to sign in again.', { detail: 'TEXT-FROM-LINEAR' });
      await expect(listSpareTime(deps, {}, false)).rejects.toThrow(new Error('Linear needs you to sign in again.'));
      expect(failures).toBe(1);
      listError = new LinearCallError('not-set-up', 'Linear is not set up yet.');
      await expect(listSpareTime(deps, {}, true)).rejects.toThrow('Linear is not set up yet.');
      expect(failures).toBe(1);
      listError = new Error('a fault');
      await expect(listSpareTime(deps, {}, false)).rejects.toThrow('a fault');
      expect(failures).toBe(1);
    });
  });

  describe('show, confirm, take back and stop', () => {
    it('does not show a ticket that is running or finished', async () => {
      await confirmed();
      store?.markRunning('uuid-COM-1', { automationId: 'auto-1', provider: 'claude', accountProfileId: 'acc-1', startedAt: now });
      const reason = 'This ticket is already running or finished.';
      expect(await showSpareTime(deps, { linearId: 'uuid-COM-1' })).toEqual({ kind: 'refused', reason });
      store?.recordResult('uuid-COM-1', RESULT_TEXT, now + 1);
      expect(await showSpareTime(deps, { linearId: 'uuid-COM-1' })).toEqual({ kind: 'refused', reason });
      expect(store?.get('uuid-COM-1')?.resultText).toBe(RESULT_TEXT);
    });

    it('announces a change after a confirm and a take back, and after nothing that was refused', async () => {
      await confirmed();
      expect(announced).toBe(1);
      expect(unconfirmSpareTime(deps, { linearId: 'uuid-COM-1' })).toEqual({ kind: 'taken-back' });
      expect(announced).toBe(2);
      expect(unconfirmSpareTime(deps, { linearId: 'uuid-COM-1' })).toMatchObject({ kind: 'refused' });
      expect(confirmSpareTime(deps, { token: 'token-1' })).toMatchObject({ kind: 'refused' });
      expect(announced).toBe(2);
    });

    it('hands a stop to the service, and refuses plainly when there is no table or no service yet', () => {
      expect(stopSpareTime(deps, { linearId: 'uuid-COM-1' })).toEqual({ kind: 'stopping' });
      expect(stopTicket).toHaveBeenCalledWith('uuid-COM-1');
      stopTicket.mockClear();
      deps = { ...deps, service: () => null };
      expect(stopSpareTime(deps, { linearId: 'uuid-COM-1' })).toMatchObject({ kind: 'refused' });
      store = null;
      expect(stopSpareTime(deps, { linearId: 'uuid-COM-1' })).toMatchObject({ kind: 'refused' });
      expect(stopTicket).not.toHaveBeenCalled();
    });

    it('lists the accounts the service reports, and none before it has started', () => {
      expect(spareTimeAccounts(deps, {}).accounts).toEqual([accountStatus()]);
      deps = { ...deps, service: () => null };
      expect(spareTimeAccounts(deps, {})).toEqual({ accounts: [] });
    });
  });

  describe('registration', () => {
    const trusted = () => null;
    const registered = () => new Map(vi.mocked(ipcMain.handle).mock.calls.map(([channel, listener]) => [channel, listener as (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string } }>]));

    it('registers the seven calls, each behind the trusted-sender check', async () => {
      const denied = { success: false, error: { code: 'UNTRUSTED_SENDER', message: 'no', timestamp: 1 } };
      const ensureTrustedSender = vi.fn().mockReturnValue(denied);
      registerSpareTimeHandlers({ windowManager: { sendToRenderer: vi.fn() }, ensureTrustedSender, handlerDeps: deps });
      const handlers = registered();
      const channels = [
        IPC_CHANNELS.SPARE_TIME_LIST, IPC_CHANNELS.SPARE_TIME_REFRESH, IPC_CHANNELS.SPARE_TIME_SHOW, IPC_CHANNELS.SPARE_TIME_CONFIRM,
        IPC_CHANNELS.SPARE_TIME_UNCONFIRM, IPC_CHANNELS.SPARE_TIME_STOP, IPC_CHANNELS.SPARE_TIME_ACCOUNTS,
      ];
      expect([...handlers.keys()].sort()).toEqual([...channels].sort());
      for (const channel of channels) {
        expect(await handlers.get(channel)?.({}, {})).toEqual(denied);
      }
      expect(listCalls).toEqual([]);
      expect(store?.list()).toEqual([]);
    });

    it('answers in the shared response shape, with a plain failure code for a bad payload', async () => {
      registerSpareTimeHandlers({ windowManager: { sendToRenderer: vi.fn() }, ensureTrustedSender: trusted, handlerDeps: deps });
      const handlers = registered();
      const ok = await handlers.get(IPC_CHANNELS.SPARE_TIME_LIST)?.({}, {});
      expect(ok).toMatchObject({ success: true, data: { status: 'listed' } });
      const bad = await handlers.get(IPC_CHANNELS.SPARE_TIME_SHOW)?.({}, { linearId: 5 });
      expect(bad).toMatchObject({ success: false, error: { code: 'SPARE_TIME_SHOW_FAILED' } });
    });

    it('tells the window a change happened, with no ticket text, and stops when asked again after a reset', () => {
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
