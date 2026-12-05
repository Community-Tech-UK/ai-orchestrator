/**
 * The spare-time queue, through the fake connector so the real client and parsing run. Titles are marked so a test can
 * prove none reaches a log line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueLinearLinkReading, PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { OrchestratorMcpServer } from '../../shared/types/mcp-orchestrator.types';

const logLines = vi.hoisted(() => [] as unknown[][]);
vi.mock('../logging/logger', () => {
  const record = (...args: unknown[]) => {
    logLines.push(args);
  };
  return { getLogger: () => ({ info: record, warn: record, error: record, debug: record }) };
});

import type { LinearCallDependencies } from '../plan-queue/linear/linear-call';
import {
  acceptingFakeAddress,
  jsonText,
  startFakeLinearConnector,
  structured,
  type FakeLinearConnector,
  type FakeToolHandler,
} from '../plan-queue/linear/linear-fake-connector.test-helpers';
import { LinearTeamRuleService } from '../plan-queue/linear/linear-team-rules';
import {
  NO_LINKED_FOLDER_REASON,
  SPARE_QUEUE_MAX_AGE_MS,
  SpareTimeQueue,
  spareQueueFolders,
  type SpareQueue,
  type SpareTimeQueueDependencies,
} from './spare-time-queue';

const SECRET_TITLE = 'PLACEHOLDER-TITLE-do-not-log';
const READY = { id: 'status-ready', name: 'Ready for Harness', kind: 'unstarted' };

const fakes: FakeLinearConnector[] = [];

const status = (id: string, kind: string) => ({ id: `status-${id}`, name: id, kind });
const team = (teamId: string, overrides: Partial<PlanQueueLinearTeam> = {}): PlanQueueLinearTeam => ({
  teamId,
  teamKey: teamId.toUpperCase(),
  teamName: `Team ${teamId}`,
  ownership: 'own',
  startedStatus: status('doing', 'started'),
  handBackStatus: status('todo', 'unstarted'),
  landedStatus: status('landed', 'started'),
  doneStatus: status('done', 'completed'),
  readyStatus: READY,
  providers: ['claude'],
  ...overrides,
});

interface FakeIssue {
  identifier: string;
  teamId: string;
  priority?: number;
  projectId?: string | null;
  kind?: string;
}
const rawIssue = (issue: FakeIssue) => ({
  id: issue.identifier,
  uuid: `uuid-${issue.identifier}`,
  title: `${SECRET_TITLE} ${issue.identifier}`,
  url: `https://linear.example.test/issue/${issue.identifier}`,
  priority: { value: issue.priority ?? 3, name: 'p' },
  status: 'Ready for Harness',
  statusType: issue.kind ?? 'unstarted',
  labels: [],
  assignee: null,
  assigneeId: null,
  project: issue.projectId === null ? null : 'A project',
  projectId: issue.projectId === undefined ? `project-${issue.teamId}` : issue.projectId,
  team: `Team ${issue.teamId}`,
  teamId: issue.teamId,
  parentId: null,
});

const stay = (statusId: string, startedAt: string, endedAt: string | null) => ({ state: { id: statusId, name: 'x', type: 'unstarted' }, startedAt, endedAt });

describe('the project-to-folder lookup', () => {
  const project = (id: string) => ({ id, name: id, teamId: 'team-1', teamKey: 'T1' });
  const reading = (folder: string, privateId: string | null, clientIds: string[], broken: string | null = null): PlanQueueLinearLinkReading => ({
    link: { folder, privateProject: privateId ? project(privateId) : null, clientProjects: clientIds.map(project) },
    broken,
  });

  it('maps private and client projects to their folder, skips a broken link, and keeps the first folder of a project linked twice', () => {
    const folders = spareQueueFolders([reading('/work/a', 'pa', ['ca']), reading('/work/gone', 'p1', [], 'There is no folder there.'), reading('/work/b', 'pa', []), reading('/work/c', null, ['cc'])]);
    expect([...folders]).toEqual([['pa', '/work/a'], ['ca', '/work/a'], ['cc', '/work/c']]);
  });
});

describe('the queue', () => {
  let now = 1_000_000;
  let reason: string | null = null;
  let teams: PlanQueueLinearTeam[] = [];
  let readyIds = new Set<string>();
  let notReadyReasons: string[] = [];
  let links: PlanQueueLinearLinkReading[] = [];
  /** Issues by `team`, in the order the connector sends them, one array per page. */
  let pages: Record<string, FakeIssue[][]> = {};
  let histories: Record<string, unknown>;

  const linkAll = (...teamIds: string[]): PlanQueueLinearLinkReading[] =>
    teamIds.map((teamId) => ({
      broken: null,
      link: { folder: `/work/${teamId}`, privateProject: { id: `project-${teamId}`, name: 'P', teamId, teamKey: teamId.toUpperCase() }, clientProjects: [] },
    }));

  async function setup() {
    const tools: Record<string, FakeToolHandler> = {
      list_issues: (args) => {
        const teamPages = pages[args['team'] as string] ?? [[]];
        const index = args['cursor'] ? Number(String(args['cursor']).replace('page-', '')) : 0;
        return structured({
          issues: (teamPages[index] ?? []).map(rawIssue),
          hasNextPage: index + 1 < teamPages.length,
          ...(index + 1 < teamPages.length ? { cursor: `page-${index + 1}` } : {}),
        });
      },
      get_issue: (args) => structured({ id: args['id'], ...(histories[args['id'] as string] === undefined ? {} : { stateHistory: histories[args['id'] as string] }) }),
    };
    const connector = await startFakeLinearConnector({ acceptedToken: 'PLACEHOLDER_TOKEN', tools });
    fakes.push(connector);
    const record = { id: 'c1', name: 'linear-test', kind: 'remote', transport: 'http', url: connector.url, autoConnect: true } as unknown as OrchestratorMcpServer;
    const call: LinearCallDependencies = {
      readConnection: () => ({ connectorId: 'c1', userId: 'u1', userName: 'Test User', workspaceName: 'Test', confirmedAt: 1 }),
      getConnector: () => record,
      auth: { getAccessToken: async () => 'PLACEHOLDER_TOKEN', status: () => ({ state: 'signed-in' }) } as unknown as LinearCallDependencies['auth'],
      checkRecord: acceptingFakeAddress(connector),
      timeoutMs: 3000,
    };
    const deps: SpareTimeQueueDependencies = {
      connectionReason: () => reason,
      readTeams: () => teams,
      isTeamReady: async (teamId) => (readyIds.has(teamId) ? { ready: true } : { ready: false, reasons: notReadyReasons }),
      readLinks: async () => links,
      now: () => now,
      call,
    };
    return { connector, deps, queue: new SpareTimeQueue(deps) };
  }

  const read = async (queue: SpareTimeQueue, options?: { refresh?: boolean }) => {
    const result = await queue.read(options);
    if (result.status !== 'read') throw new Error('expected a queue');
    return result;
  };
  const order = (result: Extract<SpareQueue, { status: 'read' }>) => result.rows.map((row) => row.ticket.identifier);

  beforeEach(() => {
    logLines.length = 0;
    now = 1_000_000;
    reason = null;
    teams = [team('own-ready')];
    readyIds = new Set(['own-ready']);
    notReadyReasons = ['not ready'];
    links = linkAll('own-ready');
    pages = {};
    histories = {};
  });

  afterEach(async () => {
    for (const started of fakes.splice(0)) await started.close();
  });

  it('asks for the team and its ready status by id, and gives each ticket its identity and folder', async () => {
    pages = { 'own-ready': [[{ identifier: 'ORC-7', teamId: 'own-ready', priority: 2 }]] };
    const { connector, queue } = await setup();
    const result = await read(queue);
    const listCalls = connector.calls.filter((call) => call.name === 'list_issues');
    expect(listCalls).toHaveLength(1);
    expect(listCalls[0].args).toMatchObject({ team: 'own-ready', state: 'status-ready', limit: 50 });
    expect(listCalls[0].args['fields']).toEqual(expect.arrayContaining(['uuid', 'title', 'priority', 'project', 'projectId', 'team', 'teamId']));
    expect(result.rows).toEqual([{
      ticket: {
        identifier: 'ORC-7', linearId: 'uuid-ORC-7', team: { id: 'own-ready', key: 'OWN-READY' }, project: { id: 'project-own-ready', name: 'A project' },
        priority: 2, title: `${SECRET_TITLE} ORC-7`, folder: '/work/own-ready', readySince: null,
      },
      verdict: { queued: true, position: 1 },
    }]);
    expect(result.teams).toEqual([{ teamId: 'own-ready', teamKey: 'OWN-READY', teamName: 'Team own-ready', ready: true, reasons: [] }]);
    expect(result.ageMs).toBe(0);
  });

  it('joins every page of the ticket list', async () => {
    pages = { 'own-ready': [[{ identifier: 'ORC-1', teamId: 'own-ready' }], [{ identifier: 'ORC-2', teamId: 'own-ready' }], [{ identifier: 'ORC-3', teamId: 'own-ready' }]] };
    const { connector, queue } = await setup();
    histories = { 'ORC-1': [stay('status-ready', '2026-12-01T10:00:00Z', null)], 'ORC-2': [stay('status-ready', '2026-12-01T10:00:00Z', null)], 'ORC-3': [stay('status-ready', '2026-12-01T10:00:00Z', null)] };
    expect(order(await read(queue))).toEqual(['ORC-1', 'ORC-2', 'ORC-3']);
    expect(connector.calls.filter((call) => call.name === 'list_issues').map((call) => call.args['cursor'])).toEqual([undefined, 'page-1', 'page-2']);
  });

  it('skips a ticket whose project has no linked folder, with that reason, after the queued ones', async () => {
    pages = { 'own-ready': [[
      { identifier: 'ORC-1', teamId: 'own-ready', priority: 1, projectId: 'project-unlinked' },
      { identifier: 'ORC-2', teamId: 'own-ready', priority: 4 },
      { identifier: 'ORC-3', teamId: 'own-ready', priority: 2, projectId: null },
    ]] };
    const { queue } = await setup();
    const result = await read(queue);
    expect(result.rows.map((row) => [row.ticket.identifier, row.verdict])).toEqual([
      ['ORC-2', { queued: true, position: 1 }],
      ['ORC-1', { queued: false, code: 'no-folder', reason: NO_LINKED_FOLDER_REASON }],
      ['ORC-3', { queued: false, code: 'no-folder', reason: NO_LINKED_FOLDER_REASON }],
    ]);
    expect(result.rows[1].ticket.folder).toBeNull();
  });

  it('does not read the tickets of a team that is not ready, and says why', async () => {
    teams = [team('own-ready'), team('own-waiting')];
    links = linkAll('own-ready', 'own-waiting');
    notReadyReasons = ['1 other person is a member of this team and is not on its list.'];
    pages = { 'own-ready': [[{ identifier: 'ORC-1', teamId: 'own-ready' }]], 'own-waiting': [[{ identifier: 'WAIT-1', teamId: 'own-waiting' }]] };
    const { connector, queue } = await setup();
    const result = await read(queue);
    expect(order(result)).toEqual(['ORC-1']);
    expect(connector.calls.filter((call) => call.name === 'list_issues').map((call) => call.args['team'])).toEqual(['own-ready']);
    expect(result.teams.find((entry) => entry.teamId === 'own-waiting')).toMatchObject({ ready: false, reasons: notReadyReasons });
  });

  it('reads no team without a ready status', async () => {
    teams = [team('own-ready'), team('own-plain', { readyStatus: undefined })];
    readyIds.add('own-plain');
    pages = { 'own-plain': [[{ identifier: 'PLAIN-1', teamId: 'own-plain' }]] };
    const { connector, queue } = await setup();
    const result = await read(queue);
    expect(result.rows).toEqual([]);
    expect(result.teams.map((entry) => entry.teamId)).toEqual(['own-ready']);
    expect(connector.calls.map((call) => call.args['team'])).not.toContain('own-plain');
  });

  it('never returns a client team\'s ticket, even for a client team marked ready that carries a ready status', async () => {
    // The saved-rules schema refuses a ready status on a client team; this proves the queue does not rely on that.
    teams = [team('own-ready'), team('client-ready', { ownership: 'client', doneStatus: null })];
    readyIds.add('client-ready');
    links = linkAll('own-ready', 'client-ready');
    pages = { 'own-ready': [[{ identifier: 'ORC-1', teamId: 'own-ready' }]], 'client-ready': [[{ identifier: 'COM-1', teamId: 'client-ready' }]] };
    const { connector, queue } = await setup();
    const result = await read(queue);
    expect(order(result)).toEqual(['ORC-1']);
    expect(result.teams.map((entry) => entry.teamId)).toEqual(['own-ready']);
    expect(connector.calls.map((call) => call.args['team'])).not.toContain('client-ready');
  });

  it('drops a ticket the connector sends from another team or in another kind, and one it sends twice', async () => {
    pages = { 'own-ready': [[
      { identifier: 'ORC-1', teamId: 'own-ready' },
      { identifier: 'COM-9', teamId: 'client-ready' },
      { identifier: 'ORC-2', teamId: 'own-ready', kind: 'started' },
      { identifier: 'ORC-1', teamId: 'own-ready' },
    ]] };
    const { queue } = await setup();
    expect(order(await read(queue))).toEqual(['ORC-1']);
  });

  describe('order', () => {
    it('starts an Urgent ticket before a Low one, however Linear lists them, and puts no priority last', async () => {
      pages = { 'own-ready': [[
        { identifier: 'ORC-1', teamId: 'own-ready', priority: 4 },
        { identifier: 'ORC-2', teamId: 'own-ready', priority: 0 },
        { identifier: 'ORC-3', teamId: 'own-ready', priority: 1 },
        { identifier: 'ORC-4', teamId: 'own-ready', priority: 3 },
        { identifier: 'ORC-5', teamId: 'own-ready', priority: 2 },
      ]] };
      const { connector, queue } = await setup();
      const result = await read(queue);
      expect(order(result)).toEqual(['ORC-3', 'ORC-5', 'ORC-4', 'ORC-1', 'ORC-2']);
      expect(result.rows.map((row) => row.verdict)).toEqual([1, 2, 3, 4, 5].map((position) => ({ queued: true, position })));
      // No two tickets share a priority, so no history is read.
      expect(connector.calls.filter((call) => call.name === 'get_issue')).toEqual([]);
    });

    it('puts the ticket that has been ready longest first within a priority, whatever its number', async () => {
      pages = { 'own-ready': [[
        { identifier: 'ORC-1', teamId: 'own-ready', priority: 3 },
        { identifier: 'ORC-2', teamId: 'own-ready', priority: 3 },
        { identifier: 'ORC-3', teamId: 'own-ready', priority: 3 },
        { identifier: 'ORC-4', teamId: 'own-ready', priority: 1 },
      ]] };
      histories = {
        'ORC-1': [stay('status-todo', '2026-11-01T09:00:00Z', '2026-12-03T09:00:00Z'), stay('status-ready', '2026-12-03T09:00:00Z', null)],
        'ORC-2': [stay('status-ready', '2026-12-01T09:00:00Z', null)],
        'ORC-3': [stay('status-ready', '2026-12-02T09:00:00Z', null)],
      };
      const { connector, queue } = await setup();
      const result = await read(queue);
      expect(order(result)).toEqual(['ORC-4', 'ORC-2', 'ORC-3', 'ORC-1']);
      expect(result.rows.map((row) => row.ticket.readySince)).toEqual([null, Date.parse('2026-12-01T09:00:00Z'), Date.parse('2026-12-02T09:00:00Z'), Date.parse('2026-12-03T09:00:00Z')]);
      // The history is asked for alone, and only for the three that tie.
      const histories_ = connector.calls.filter((call) => call.name === 'get_issue');
      expect(histories_.map((call) => call.args)).toEqual([
        { id: 'ORC-1', fields: ['stateHistory'] }, { id: 'ORC-2', fields: ['stateHistory'] }, { id: 'ORC-3', fields: ['stateHistory'] },
      ]);
    });

    it('uses the latest time a ticket went into the ready status, not the first', async () => {
      pages = { 'own-ready': [[{ identifier: 'ORC-1', teamId: 'own-ready' }, { identifier: 'ORC-2', teamId: 'own-ready' }]] };
      histories = {
        // ORC-1 was first ready long ago, was handed back, and went ready again after ORC-2.
        'ORC-1': [stay('status-ready', '2026-11-01T09:00:00Z', '2026-11-02T09:00:00Z'), stay('status-todo', '2026-11-02T09:00:00Z', '2026-12-04T09:00:00Z'), stay('status-ready', '2026-12-04T09:00:00Z', null)],
        'ORC-2': [stay('status-ready', '2026-12-02T09:00:00Z', null)],
      };
      const { queue } = await setup();
      expect(order(await read(queue))).toEqual(['ORC-2', 'ORC-1']);
    });

    it('puts a ticket whose history cannot be read last in its priority, then by number', async () => {
      pages = { 'own-ready': [[
        { identifier: 'ORC-5', teamId: 'own-ready' },
        { identifier: 'ORC-3', teamId: 'own-ready' },
        { identifier: 'ORC-9', teamId: 'own-ready' },
        { identifier: 'ORC-2', teamId: 'own-ready', priority: 4 },
      ]] };
      // ORC-5 and ORC-3 come back with no history at all; ORC-9 has one.
      histories = { 'ORC-9': [stay('status-ready', '2026-12-04T09:00:00Z', null)] };
      const { queue } = await setup();
      expect(order(await read(queue))).toEqual(['ORC-9', 'ORC-3', 'ORC-5', 'ORC-2']);
    });

    it('compares ticket numbers as numbers, so 9 comes before 10', async () => {
      pages = { 'own-ready': [[{ identifier: 'ORC-10', teamId: 'own-ready' }, { identifier: 'ORC-9', teamId: 'own-ready' }]] };
      const { queue } = await setup();
      expect(order(await read(queue))).toEqual(['ORC-9', 'ORC-10']);
    });
  });

  describe('the team check, with the real team rules', () => {
    const st = (id: string, name: string, type: string) => ({ id, name, type });
    let members: string[] = [];
    let membersAnswer: 'listed' | 'unreadable' = 'listed';

    beforeEach(() => {
      members = [];
      membersAnswer = 'listed';
    });

    async function realRulesQueue() {
      const statuses = [st('status-doing', 'In Progress', 'started'), st('status-todo', 'Todo', 'unstarted'), st('status-landed', 'Ready for QA/Test', 'started'),
        st('status-done', 'Done', 'completed'), st('status-ready', 'Ready for Harness', 'unstarted')];
      const tools: Record<string, FakeToolHandler> = {
        list_teams: () => structured({ teams: [{ id: 't-orc', key: 'ORC', name: 'orchestrat0r', visibility: 'restricted' }], hasNextPage: false }),
        list_issue_statuses: () => jsonText(statuses),
        list_users: () => (membersAnswer === 'listed'
          ? structured({ users: members.map((id) => ({ id, name: `Name of ${id}` })), hasNextPage: false })
          : structured({ nobody: true })),
        list_issues: () => structured({ issues: [rawIssue({ identifier: 'ORC-1', teamId: 't-orc' })], hasNextPage: false }),
      };
      const connector = await startFakeLinearConnector({ acceptedToken: 'PLACEHOLDER_TOKEN', tools });
      fakes.push(connector);
      const record = { id: 'c1', name: 'linear-test', kind: 'remote', transport: 'http', url: connector.url, autoConnect: true } as unknown as OrchestratorMcpServer;
      const call: LinearCallDependencies = {
        readConnection: () => ({ connectorId: 'c1', userId: 'me', userName: 'Me', workspaceName: 'Test', confirmedAt: 1 }),
        getConnector: () => record,
        auth: { getAccessToken: async () => 'PLACEHOLDER_TOKEN', status: () => ({ state: 'signed-in' }) } as unknown as LinearCallDependencies['auth'],
        checkRecord: acceptingFakeAddress(connector),
        timeoutMs: 3000,
      };
      const saved: PlanQueueLinearTeam[] = [{
        teamId: 't-orc', teamKey: 'ORC', teamName: 'orchestrat0r', ownership: 'own',
        startedStatus: { id: 'status-doing', name: 'In Progress', kind: 'started' },
        handBackStatus: { id: 'status-todo', name: 'Todo', kind: 'unstarted' },
        landedStatus: { id: 'status-landed', name: 'Ready for QA/Test', kind: 'started' },
        doneStatus: { id: 'status-done', name: 'Done', kind: 'completed' },
        readyStatus: READY,
        namedMembers: [{ userId: 'jim', name: 'Jim' }],
        providers: ['claude'],
      }];
      const rules = new LinearTeamRuleService({
        readTeams: () => saved, saveTeams: () => undefined, readLinks: () => [], readConnection: call.readConnection,
        readRoutingProviders: () => ['claude'], call, now: () => 1,
      });
      const queue = new SpareTimeQueue({
        connectionReason: () => null, readTeams: () => saved, isTeamReady: (teamId, counter) => rules.isTeamReady(teamId, counter),
        readLinks: async () => linkAll('t-orc'), now: () => now, call,
      });
      return { connector, queue };
    }

    it('lists the ticket while the only members are James and the person he named, and not once a third person joins', async () => {
      members = ['me', 'jim'];
      const { queue } = await realRulesQueue();
      expect(order(await read(queue))).toEqual(['ORC-1']);

      members = ['me', 'jim', 'stranger'];
      const result = await read(queue, { refresh: true });
      expect(result.rows).toEqual([]);
      expect(result.teams).toEqual([expect.objectContaining({ teamId: 't-orc', ready: false, reasons: ['1 other person is a member of this team and is not on its list.'] })]);
    });

    it('gives no ticket when Linear does not list the members', async () => {
      members = ['me', 'jim'];
      const { queue } = await realRulesQueue();
      expect(order(await read(queue))).toEqual(['ORC-1']);

      membersAnswer = 'unreadable';
      const result = await read(queue, { refresh: true });
      expect(result.rows).toEqual([]);
      expect(result.teams[0].ready).toBe(false);
    });
  });

  it('keeps the read for 15 minutes with its age, reads again after, and on refresh', async () => {
    pages = { 'own-ready': [[{ identifier: 'ORC-1', teamId: 'own-ready' }]] };
    const { connector, queue } = await setup();
    const reads = () => connector.calls.filter((call) => call.name === 'list_issues').length;
    await read(queue);
    expect(reads()).toBe(1);

    now += SPARE_QUEUE_MAX_AGE_MS - 1;
    expect(await read(queue)).toMatchObject({ ageMs: SPARE_QUEUE_MAX_AGE_MS - 1 });
    expect(reads()).toBe(1);

    now += 1;
    expect(await read(queue)).toMatchObject({ ageMs: 0 });
    expect(reads()).toBe(2);

    now += 1000;
    expect(await read(queue, { refresh: true })).toMatchObject({ ageMs: 0 });
    expect(reads()).toBe(3);
  });

  it('shares one read between two asks made together', async () => {
    pages = { 'own-ready': [[{ identifier: 'ORC-1', teamId: 'own-ready' }]] };
    const { connector, queue } = await setup();
    await Promise.all([queue.read(), queue.read()]);
    expect(connector.calls.filter((call) => call.name === 'list_issues')).toHaveLength(1);
  });

  it('refuses to read, with the connection\'s own reason, while Linear work is held, even with a kept read or a refresh', async () => {
    pages = { 'own-ready': [[{ identifier: 'ORC-1', teamId: 'own-ready' }]] };
    const { connector, queue } = await setup();
    await queue.read();
    const callsBefore = connector.calls.length;
    reason = 'Linear needs you to sign in again.';
    expect(await queue.read()).toEqual({ status: 'held', reason: 'Linear needs you to sign in again.' });
    expect(await queue.read({ refresh: true })).toEqual({ status: 'held', reason: 'Linear needs you to sign in again.' });
    expect(connector.calls).toHaveLength(callsBefore);
  });

  it('puts no ticket text in any log line', async () => {
    teams = [team('own-ready'), team('own-waiting')];
    links = linkAll('own-ready');
    pages = { 'own-ready': [[{ identifier: 'ORC-1', teamId: 'own-ready' }, { identifier: 'ORC-2', teamId: 'own-ready' }, { identifier: 'ORC-3', teamId: 'own-ready', projectId: null }]] };
    histories = { 'ORC-1': [stay('status-ready', '2026-12-01T09:00:00Z', null)] };
    const { queue } = await setup();
    await read(queue);
    expect(logLines.length).toBeGreaterThan(0);
    expect(JSON.stringify(logLines)).not.toContain('PLACEHOLDER-');
    expect(JSON.stringify(logLines)).not.toContain('ORC-');
  });
});
