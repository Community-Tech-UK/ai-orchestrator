import { describe, expect, it } from 'vitest';
import { SpareTimeListSchema, SpareTimeTicketViewSchema } from '@contracts/schemas/spare-time';
import type { LinearListedTicket } from '../plan-queue/linear/linear-tickets';
import { buildSpareTimeList } from './spare-time-list';
import { SPARE_TIME_LABEL_NAME, type SpareTimeListing, type SpareTimeRow, type SpareTimeVerdict } from './spare-time-reader';
import type { SpareTimeTicketState, SpareTimeTicketSummary } from './spare-time-ticket-store';

const listedTicket = (identifier: string, overrides: Partial<LinearListedTicket> = {}): LinearListedTicket => ({
  id: `uuid-${identifier}`,
  identifier,
  title: `Title of ${identifier}`,
  url: `https://linear.example.test/issue/${identifier}`,
  status: { name: 'Todo', kind: 'unstarted' },
  priority: 2,
  assignee: null,
  labels: [SPARE_TIME_LABEL_NAME],
  project: null,
  team: { id: 'team-a', name: 'Team A' },
  parentId: null,
  ...overrides,
});

const row = (identifier: string, verdict: SpareTimeVerdict = { canConfirm: true }, overrides: Partial<LinearListedTicket> = {}): SpareTimeRow =>
  ({ ticket: listedTicket(identifier, overrides), verdict, folder: null });

const listing = (...rows: SpareTimeRow[]): SpareTimeListing => ({ status: 'listed', rows, readAt: 1_000, ageMs: 250 });

const held = (identifier: string, state: SpareTimeTicketState, overrides: Partial<SpareTimeTicketSummary> = {}): SpareTimeTicketSummary => ({
  linearId: `uuid-${identifier}`,
  identifier,
  address: `https://linear.example.test/issue/${identifier}`,
  teamId: 'team-a',
  projectId: null,
  priority: 2,
  state,
  approvedTitle: `Approved title of ${identifier}`,
  approvedHash: 'hash',
  approvedAt: 10,
  attempts: 0,
  lastStopReason: null,
  automationId: null,
  runId: null,
  instanceId: null,
  provider: null,
  accountProfileId: null,
  startedAt: null,
  finishedAt: null,
  resultText: null,
  updatedAt: 10,
  ...overrides,
});

const build = (input: { listing: SpareTimeListing; stored?: SpareTimeTicketSummary[] }) => buildSpareTimeList({
  listing: input.listing,
  stored: input.stored ?? [],
  accountLabel: (provider, accountProfileId) => (accountProfileId === 'gone' ? null : `${provider} ${accountProfileId}`),
  teamName: (teamId) => (teamId === 'team-a' ? 'Saved team A' : null),
});

describe('buildSpareTimeList', () => {
  it('lists an unconfirmed ticket as waiting, or as unable to be confirmed with the reason', () => {
    const list = build({ listing: listing(row('COM-1'), row('COM-2', { canConfirm: false, code: 'team-client', reason: 'Client-team tickets are switched on later.' })) });
    expect(list.status).toBe('listed');
    expect(list.readAt).toBe(1_000);
    expect(list.ageMs).toBe(250);
    expect(list.tickets.map((ticket) => [ticket.identifier, ticket.state, ticket.canRead, ticket.reason])).toEqual([
      ['COM-1', 'waiting', true, null],
      ['COM-2', 'cannot-confirm', false, 'Client-team tickets are switched on later.'],
    ]);
    expect(list.tickets[0]).toMatchObject({ title: 'Title of COM-1', teamName: 'Team A', attempts: 0, runningOn: null, result: null });
  });

  it('shows a held ticket by its stored state, with the title James approved', () => {
    const list = build({ listing: listing(row('COM-1')), stored: [held('COM-1', 'confirmed')] });
    expect(list.tickets).toHaveLength(1);
    expect(list.tickets[0]).toMatchObject({ state: 'confirmed', title: 'Approved title of COM-1', canRead: true });
  });

  it('names the account a running ticket is on, or null when the account is gone, and cannot be read again', () => {
    const list = build({
      listing: listing(row('COM-1'), row('COM-2')),
      stored: [
        held('COM-1', 'running', { provider: 'claude', accountProfileId: 'acc-1', startedAt: 5 }),
        held('COM-2', 'running', { provider: 'codex', accountProfileId: 'gone', startedAt: 6 }),
      ],
    });
    expect(list.tickets[0]).toMatchObject({ state: 'running', canRead: false, startedAt: 5, runningOn: { provider: 'claude', accountProfileId: 'acc-1', label: 'claude acc-1' } });
    expect(list.tickets[1]?.runningOn).toEqual({ provider: 'codex', accountProfileId: 'gone', label: null });
  });

  it('carries a result only on a done ticket, which cannot be read again', () => {
    const list = build({
      listing: listing(row('COM-1')),
      stored: [
        held('COM-1', 'done', { resultText: 'The report is slow because of the join.', finishedAt: 20 }),
        // A row that is not done never has a result on the page, even if one was stored.
        held('COM-2', 'confirmed', { resultText: 'stale text' }),
      ],
    });
    const byId = Object.fromEntries(list.tickets.map((ticket) => [ticket.identifier, ticket]));
    expect(byId['COM-1']).toMatchObject({ state: 'done', result: 'The report is slow because of the join.', finishedAt: 20, canRead: false });
    expect(byId['COM-2']?.result).toBeNull();
  });

  it('gives the stop reason of a ticket that was stopped, and a cannot-confirm reason before it', () => {
    const list = build({
      listing: listing(row('COM-1'), row('COM-2', { canConfirm: false, code: 'team-not-ready', reason: 'This ticket\'s team is not ready.' })),
      stored: [
        held('COM-1', 'stopped', { attempts: 3, lastStopReason: 'Stopped: the week is nearly used up' }),
        held('COM-2', 'confirmed', { attempts: 1, lastStopReason: 'Stopped by you' }),
        held('COM-3', 'confirmed', { attempts: 1, lastStopReason: 'Stopped by you' }),
        held('COM-4', 'changed', { lastStopReason: 'old reason' }),
      ],
    });
    const byId = Object.fromEntries(list.tickets.map((ticket) => [ticket.identifier, ticket]));
    expect(byId['COM-1']).toMatchObject({ state: 'stopped', attempts: 3, reason: 'Stopped: the week is nearly used up', canRead: true });
    expect(byId['COM-2']).toMatchObject({ state: 'confirmed', reason: 'This ticket\'s team is not ready.', canRead: false });
    expect(byId['COM-3']).toMatchObject({ reason: 'Stopped by you', canRead: false });
    expect(byId['COM-4']).toMatchObject({ state: 'changed', reason: null });
  });

  it('lists a held ticket that is not on the Linear list, naming its team from the saved rules', () => {
    const list = build({ listing: listing(), stored: [held('COM-9', 'removed'), held('COM-8', 'confirmed', { teamId: 'team-z' })] });
    const byId = Object.fromEntries(list.tickets.map((ticket) => [ticket.identifier, ticket]));
    expect(byId['COM-9']).toMatchObject({ state: 'removed', teamName: 'Saved team A', canRead: false });
    expect(byId['COM-8']?.teamName).toBeNull();
  });

  it('orders tickets by Linear priority, then ticket number', () => {
    const list = build({
      listing: listing(row('COM-10', { canConfirm: true }, { priority: 0 }), row('COM-3', { canConfirm: true }, { priority: 3 }), row('COM-20', { canConfirm: true }, { priority: 1 })),
      stored: [held('COM-2', 'confirmed', { priority: 3 })],
    });
    expect(list.tickets.map((ticket) => ticket.identifier)).toEqual(['COM-20', 'COM-2', 'COM-3', 'COM-10']);
  });

  it('returns only the tickets Harness holds, and the note, when Linear is held or the label is wrong', () => {
    const stored = [held('COM-1', 'running', { provider: 'claude', accountProfileId: 'acc-1' }), held('COM-2', 'confirmed')];
    const onHold = build({ listing: { status: 'held', reason: 'Linear needs you to sign in again.' }, stored });
    expect(onHold).toMatchObject({ status: 'held', note: 'Linear needs you to sign in again.', readAt: null, ageMs: null });
    expect(onHold.tickets.map((ticket) => [ticket.identifier, ticket.canRead])).toEqual([['COM-1', false], ['COM-2', false]]);
    const noLabel = build({ listing: { status: 'label-problem', note: 'No label.' }, stored });
    expect(noLabel).toMatchObject({ status: 'label-problem', note: 'No label.', readAt: null });
    expect(noLabel.tickets).toHaveLength(2);
  });

  it('builds only objects the contract accepts, and the contract refuses a field it does not name', () => {
    const list = build({ listing: listing(row('COM-1')), stored: [held('COM-2', 'done', { resultText: 'Done.' })] });
    expect(SpareTimeListSchema.safeParse(list).success).toBe(true);
    const withBrief = { ...list.tickets[0], brief: 'text' };
    expect(SpareTimeTicketViewSchema.safeParse(withBrief).success).toBe(false);
  });
});
