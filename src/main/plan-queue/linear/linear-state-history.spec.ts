/**
 * Reading a ticket's state history: the status it is in now, and when it last went into one status. The history is asked
 * for through the fake connector, so the real client and parsing run.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { OrchestratorMcpServer } from '../../../shared/types/mcp-orchestrator.types';
import type { LinearCallDependencies } from './linear-call';
import {
  acceptingFakeAddress, startFakeLinearConnector, structured, toolError, type FakeLinearConnector, type FakeToolHandler,
} from './linear-fake-connector.test-helpers';
import { readReadySince } from './linear-ready-since';
import { currentStatusId, lastEnteredAt, type LinearStatusStay } from './linear-state-history';
import { LINEAR_STATUS_UNREADABLE, readTicketStatus } from './linear-ticket-status';
import { isLinearCallError } from './linear-errors';
import { LinearCallCounter } from './linear-tickets';

const fakes: FakeLinearConnector[] = [];
afterEach(async () => { for (const started of fakes.splice(0)) await started.close(); });

const stay = (statusId: string, startedAt: string, endedAt: string | null): LinearStatusStay => ({ statusId, startedAt, endedAt });
const raw = (statusId: string, startedAt: string, endedAt: string | null) => ({ state: { id: statusId, name: 'x', type: 'unstarted' }, startedAt, endedAt });

describe('the pure reads', () => {
  const stays = [stay('ready', '2026-11-01T09:00:00Z', '2026-11-02T09:00:00Z'), stay('todo', '2026-11-02T09:00:00Z', '2026-12-04T09:00:00Z'), stay('ready', '2026-12-04T09:00:00Z', null)];

  it('gives the status of the stay that has not ended, and none when no stay is open or there is no history', () => {
    expect(currentStatusId(stays)).toBe('ready');
    expect(currentStatusId(stays.slice(0, 2))).toBeNull();
    expect(currentStatusId(null)).toBeNull();
  });

  it('gives the latest time the ticket went into the status, whatever order the stays are in', () => {
    expect(lastEnteredAt(stays, 'ready')).toBe(Date.parse('2026-12-04T09:00:00Z'));
    expect(lastEnteredAt([...stays].reverse(), 'ready')).toBe(Date.parse('2026-12-04T09:00:00Z'));
    expect(lastEnteredAt(stays, 'todo')).toBe(Date.parse('2026-11-02T09:00:00Z'));
  });

  it('gives none for a status the ticket was never in, an unreadable time, or no history', () => {
    expect(lastEnteredAt(stays, 'doing')).toBeNull();
    expect(lastEnteredAt([stay('ready', 'yesterday', null)], 'ready')).toBeNull();
    expect(lastEnteredAt(null, 'ready')).toBeNull();
  });
});

describe('asking for the history alone', () => {
  async function setup(tools: Record<string, FakeToolHandler>) {
    const connector = await startFakeLinearConnector({ acceptedToken: 'PLACEHOLDER_TOKEN', tools });
    fakes.push(connector);
    const record = { id: 'c1', name: 'linear-test', kind: 'remote', transport: 'http', url: connector.url, autoConnect: true } as unknown as OrchestratorMcpServer;
    const deps: LinearCallDependencies = {
      readConnection: () => ({ connectorId: 'c1', userId: 'u1', userName: 'Test User', workspaceName: 'Test', confirmedAt: 1 }),
      getConnector: () => record,
      auth: { getAccessToken: async () => 'PLACEHOLDER_TOKEN', status: () => ({ state: 'signed-in' }) } as unknown as LinearCallDependencies['auth'],
      checkRecord: acceptingFakeAddress(connector),
      timeoutMs: 3000,
    };
    return { connector, deps };
  }

  it('sends the address and only the history field, and counts one call', async () => {
    const { connector, deps } = await setup({ get_issue: () => structured({ id: 'ORC-1', stateHistory: [raw('status-ready', '2026-12-01T09:00:00Z', null)] }) });
    const counter = new LinearCallCounter(3);
    await expect(readReadySince('ORC-1', 'status-ready', counter, deps)).resolves.toBe(Date.parse('2026-12-01T09:00:00Z'));
    expect(connector.calls.map((call) => call.args)).toEqual([{ id: 'ORC-1', fields: ['stateHistory'] }]);
    expect(counter.calls).toBe(1);
  });

  it('gives none, instead of failing, for a missing history, a history Harness cannot use, a ticket Linear will not give, or a spent call limit', async () => {
    const answers: FakeToolHandler[] = [() => structured({ id: 'ORC-1' }), () => structured({ id: 'ORC-1', stateHistory: 'later' }), () => toolError('Internal server error')];
    for (const answer of answers) {
      const { deps } = await setup({ get_issue: answer });
      await expect(readReadySince('ORC-1', 'status-ready', new LinearCallCounter(3), deps)).resolves.toBeNull();
    }
    const { connector, deps } = await setup({ get_issue: () => structured({ id: 'ORC-1', stateHistory: [] }) });
    await expect(readReadySince('ORC-1', 'status-ready', new LinearCallCounter(0), deps)).resolves.toBeNull();
    expect(connector.calls).toHaveLength(0);
  });

  it('throws a connection problem, because that is not a gap in one ticket\'s history', async () => {
    const { deps } = await setup({ get_issue: () => structured({ id: 'ORC-1', stateHistory: [] }) });
    await expect(readReadySince('ORC-1', 'status-ready', new LinearCallCounter(3), { ...deps, getConnector: () => null })).rejects.toMatchObject({ name: 'LinearCallError' });
  });

  it('reads the status a ticket is in now with one call, asking for the history alone', async () => {
    const { connector, deps } = await setup({
      get_issue: () => structured({ id: 'ORC-1', stateHistory: [raw('status-todo', '2026-11-01T09:00:00Z', '2026-12-01T09:00:00Z'), raw('status-ready', '2026-12-01T09:00:00Z', null)] }),
    });
    await expect(readTicketStatus('ORC-1', deps)).resolves.toEqual({ kind: 'status', statusId: 'status-ready' });
    expect(connector.calls.map((call) => call.args)).toEqual([{ id: 'ORC-1', fields: ['stateHistory'] }]);
  });

  it('throws, and names no status, when the history has no open stay or none was sent', async () => {
    for (const answer of [() => structured({ id: 'ORC-1', stateHistory: [] }), () => structured({ id: 'ORC-1', stateHistory: [raw('status-todo', '2026-11-01T09:00:00Z', '2026-12-01T09:00:00Z')] })]) {
      const { deps } = await setup({ get_issue: answer });
      await expect(readTicketStatus('ORC-1', deps)).rejects.toThrow(LINEAR_STATUS_UNREADABLE);
    }
  });

  it('says a deleted or archived ticket has gone, and throws for any other failure', async () => {
    const gone = await setup({ get_issue: () => toolError('Entity not found: Issue - ORC-1') });
    await expect(readTicketStatus('ORC-1', gone.deps)).resolves.toEqual({ kind: 'gone' });
    const broken = await setup({ get_issue: () => toolError('Internal server error') });
    expect(isLinearCallError(await readTicketStatus('ORC-1', broken.deps).catch((thrown: unknown) => thrown))).toBe(true);
  });
});
