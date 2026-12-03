import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueLinearFolderLink, PlanQueueLinearLinkReading, PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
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
  startFakeLinearConnector,
  structured,
  type FakeLinearConnector,
  type FakeToolHandler,
} from '../plan-queue/linear/linear-fake-connector.test-helpers';
import { LinearCallLimitError, type LinearListedTicket } from '../plan-queue/linear/linear-tickets';
import {
  NO_SPARE_TIME_LABEL_NOTE,
  SEVERAL_SPARE_TIME_LABELS_NOTE,
  SPARE_TIME_LABEL_NAME,
  SPARE_TIME_CALL_LIMIT,
  SPARE_TIME_LIST_MAX_AGE_MS,
  SpareTimeReader,
  spareTimeCandidates,
  spareTimeFolders,
  ticketMayRunOnProvider,
  type SpareTimeReaderDependencies,
} from './spare-time-reader';

const SECRET_TITLE = 'PLACEHOLDER-TITLE-do-not-log';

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
  providers: ['claude'],
  ...overrides,
});

const ticket = (identifier: string, teamId: string, overrides: Partial<LinearListedTicket> = {}): LinearListedTicket => ({
  id: `uuid-${identifier}`,
  identifier,
  title: `${SECRET_TITLE} ${identifier}`,
  url: `https://linear.example.test/issue/${identifier}`,
  status: { name: 'Todo', kind: 'unstarted' },
  priority: 3,
  assignee: null,
  labels: [SPARE_TIME_LABEL_NAME],
  project: { id: `project-${teamId}`, name: 'A project' },
  team: { id: teamId, name: `Team ${teamId}` },
  parentId: null,
  ...overrides,
});

describe('which tickets can be confirmed', () => {
  const teams = [team('own-ready'), team('own-waiting'), team('client-ready', { ownership: 'client', doneStatus: null })];
  const ready = new Set(['own-ready', 'client-ready']);
  const verdictOf = (teamId: string) => spareTimeCandidates([ticket('COM-1', teamId)], teams, ready)[0].verdict;

  it('can be confirmed: a ready team of James\'s own', () => {
    expect(verdictOf('own-ready')).toEqual({ canConfirm: true });
  });

  it('refuses a team that is not set up in Harness', () => {
    expect(verdictOf('nobody')).toMatchObject({ canConfirm: false, code: 'team-not-set-up' });
  });

  it('refuses a team that is not ready', () => {
    expect(verdictOf('own-waiting')).toMatchObject({ canConfirm: false, code: 'team-not-ready' });
  });

  it('never lets a client-team ticket be confirmed, even when the team is ready', () => {
    const verdict = verdictOf('client-ready');
    expect(verdict).toEqual({ canConfirm: false, code: 'team-client', reason: 'Client-team tickets are switched on later.' });
  });

  it('keeps the order of the list and gives each ticket its own verdict', () => {
    const result = spareTimeCandidates([ticket('COM-2', 'own-ready'), ticket('COM-1', 'client-ready'), ticket('COM-3', 'nobody')], teams, ready);
    expect(result.map((row) => [row.ticket.identifier, row.verdict.canConfirm])).toEqual([['COM-2', true], ['COM-1', false], ['COM-3', false]]);
  });
});

describe('which provider may see a team\'s tickets', () => {
  it('a team that allows only Claude: Claude yes, Codex no', () => {
    const claudeOnly = team('t', { providers: ['claude'] });
    expect(ticketMayRunOnProvider(claudeOnly, 'claude')).toBe(true);
    expect(ticketMayRunOnProvider(claudeOnly, 'codex')).toBe(false);
  });

  it('a team with no providers, or no saved rules, allows none; provider spellings are the routing\'s', () => {
    expect(ticketMayRunOnProvider(team('t', { providers: [] }), 'claude')).toBe(false);
    expect(ticketMayRunOnProvider(undefined, 'claude')).toBe(false);
    expect(ticketMayRunOnProvider(null, 'claude')).toBe(false);
    expect(ticketMayRunOnProvider(team('t', { providers: ['codex'] }), 'openai')).toBe(true);
  });
});

describe('the project-to-folder lookup', () => {
  const project = (id: string) => ({ id, name: id, teamId: 'team-1', teamKey: 'T1' });
  const link = (folder: string, privateId: string | null, clientIds: string[]): PlanQueueLinearFolderLink => ({
    folder,
    privateProject: privateId ? project(privateId) : null,
    clientProjects: clientIds.map(project),
  });
  const reading = (value: PlanQueueLinearFolderLink, broken: string | null = null): PlanQueueLinearLinkReading => ({ link: value, broken });

  it('maps private and client projects to their folder', () => {
    const folders = spareTimeFolders([reading(link('/work/a', 'pa', ['ca'])), reading(link('/work/b', null, ['cb']))]);
    expect([...folders]).toEqual([['pa', '/work/a'], ['ca', '/work/a'], ['cb', '/work/b']]);
  });

  it('skips a broken link, and keeps the first folder of a project linked twice', () => {
    const folders = spareTimeFolders([reading(link('/work/gone', 'p1', []), 'There is no folder there.'), reading(link('/work/a', 'p2', [])), reading(link('/work/b', 'p2', []))]);
    expect([...folders]).toEqual([['p2', '/work/a']]);
  });
});

describe('the reader', () => {
  let now = 1_000_000;
  let reason: string | null = null;
  let teams: PlanQueueLinearTeam[] = [];
  let readyIds = new Set<string>();
  let links: PlanQueueLinearLinkReading[] = [];
  let labelNames: string[] = [];
  let issuesByState: Record<string, LinearListedTicket[]> = {};

  const raw = (value: LinearListedTicket) => ({
    id: value.identifier,
    uuid: value.id,
    title: value.title,
    url: value.url,
    priority: { value: value.priority, name: 'p' },
    status: value.status.name,
    statusType: value.status.kind,
    labels: value.labels,
    assignee: null,
    assigneeId: null,
    project: value.project?.name ?? null,
    projectId: value.project?.id ?? null,
    team: value.team.name,
    teamId: value.team.id,
    parentId: null,
  });

  async function setup() {
    const tools: Record<string, FakeToolHandler> = {
      list_issue_labels: () => structured({ labels: labelNames.map((name, index) => ({ id: `l${index}`, name })), hasNextPage: false }),
      list_issues: (args) => structured({ issues: (issuesByState[args['state'] as string] ?? []).map(raw), hasNextPage: false }),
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
    const deps: SpareTimeReaderDependencies = {
      connectionReason: () => reason,
      readTeams: () => teams,
      isTeamReady: async (teamId) => (readyIds.has(teamId) ? { ready: true } : { ready: false, reasons: ['not ready'] }),
      readLinks: async () => links,
      now: () => now,
      call,
    };
    return { connector, deps, reader: new SpareTimeReader(deps) };
  }

  beforeEach(() => {
    logLines.length = 0;
    now = 1_000_000;
    reason = null;
    teams = [team('own-ready'), team('client-ready', { ownership: 'client', doneStatus: null })];
    readyIds = new Set(['own-ready', 'client-ready']);
    links = [];
    labelNames = [SPARE_TIME_LABEL_NAME];
    issuesByState = {};
  });

  afterEach(async () => {
    for (const started of fakes.splice(0)) await started.close();
  });

  it('gives a plain note and no tickets when the label does not exist, and reads no tickets', async () => {
    labelNames = [];
    issuesByState = { unstarted: [ticket('COM-1', 'own-ready')] };
    const { connector, reader } = await setup();
    expect(await reader.list()).toEqual({ status: 'label-problem', note: NO_SPARE_TIME_LABEL_NOTE });
    expect(connector.calls.map((call) => call.name)).toEqual(['list_issue_labels']);
  });

  it('gives a plain note and no tickets when two labels have the name, and keeps nothing from before', async () => {
    issuesByState = { unstarted: [ticket('COM-1', 'own-ready')] };
    const { connector, reader } = await setup();
    expect((await reader.list()).status).toBe('listed');
    labelNames = [SPARE_TIME_LABEL_NAME, SPARE_TIME_LABEL_NAME];
    expect(await reader.list({ refresh: true })).toEqual({ status: 'label-problem', note: SEVERAL_SPARE_TIME_LABELS_NOTE });
    expect(await reader.list()).toMatchObject({ status: 'label-problem' });
    expect(connector.calls.filter((call) => call.name === 'list_issues')).toHaveLength(2);
  });

  it('lists not-started and backlog tickets with a verdict and a folder each', async () => {
    teams.push(team('own-waiting'));
    issuesByState = {
      unstarted: [ticket('COM-1', 'own-ready'), ticket('COM-2', 'client-ready'), ticket('COM-3', 'own-waiting')],
      backlog: [ticket('COM-4', 'own-ready', { status: { name: 'Backlog', kind: 'backlog' }, project: null }), ticket('COM-5', 'unknown-team', { status: { name: 'Backlog', kind: 'backlog' } })],
    };
    links = [{
      broken: null,
      link: { folder: '/work/a', privateProject: { id: 'project-own-ready', name: 'P', teamId: 'own-ready', teamKey: 'OWN' }, clientProjects: [] },
    }];
    const { reader } = await setup();
    const listing = await reader.list();
    if (listing.status !== 'listed') throw new Error('expected a list');
    expect(listing.rows.map((row) => [row.ticket.identifier, row.verdict.canConfirm ? 'ok' : (row.verdict as { code: string }).code, row.folder])).toEqual([
      ['COM-1', 'ok', '/work/a'],
      ['COM-2', 'team-client', null],
      ['COM-3', 'team-not-ready', null],
      ['COM-4', 'ok', null],
      ['COM-5', 'team-not-set-up', null],
    ]);
    expect(listing.ageMs).toBe(0);
  });

  it('counts the team checks against the same call limit as the ticket reads', async () => {
    issuesByState = { unstarted: [ticket('COM-1', 'own-ready')] };
    const { connector, reader, deps } = await setup();
    let seen = 0;
    deps.isTeamReady = async (_teamId, counter) => {
      const before = counter.calls;
      for (let call = 0; call < SPARE_TIME_CALL_LIMIT; call += 1) counter.beforeCall();
      seen = counter.calls - before;
      return { ready: true };
    };
    await expect(reader.list()).rejects.toBeInstanceOf(LinearCallLimitError);
    // The label check and both ticket reads came first, so the checks had less than the whole limit to use.
    expect(seen).toBeLessThan(SPARE_TIME_CALL_LIMIT);
    expect(connector.calls.length).toBeLessThanOrEqual(SPARE_TIME_CALL_LIMIT);
  });

  it('drops a ticket the connector sent without the label', async () => {
    issuesByState = { unstarted: [ticket('COM-1', 'own-ready'), ticket('COM-2', 'own-ready', { labels: ['Harness'] })] };
    const { reader } = await setup();
    const listing = await reader.list();
    if (listing.status !== 'listed') throw new Error('expected a list');
    expect(listing.rows.map((row) => row.ticket.identifier)).toEqual(['COM-1']);
  });

  it('keeps the list for 15 minutes with its age, reads again after, and on refresh', async () => {
    issuesByState = { unstarted: [ticket('COM-1', 'own-ready')] };
    const { connector, reader } = await setup();
    const reads = () => connector.calls.filter((call) => call.name === 'list_issue_labels').length;
    await reader.list();
    expect(reads()).toBe(1);

    now += SPARE_TIME_LIST_MAX_AGE_MS - 1;
    const kept = await reader.list();
    expect(kept).toMatchObject({ status: 'listed', ageMs: SPARE_TIME_LIST_MAX_AGE_MS - 1 });
    expect(reads()).toBe(1);

    now += 1;
    expect(await reader.list()).toMatchObject({ status: 'listed', ageMs: 0 });
    expect(reads()).toBe(2);

    now += 1000;
    expect(await reader.list({ refresh: true })).toMatchObject({ status: 'listed', ageMs: 0 });
    expect(reads()).toBe(3);
  });

  it('shares one read between two asks made together', async () => {
    issuesByState = { unstarted: [ticket('COM-1', 'own-ready')] };
    const { connector, reader } = await setup();
    await Promise.all([reader.list(), reader.list()]);
    expect(connector.calls.filter((call) => call.name === 'list_issue_labels')).toHaveLength(1);
  });

  it('refuses to read, with the connection\'s own reason, while Linear work is held, even with a kept list', async () => {
    issuesByState = { unstarted: [ticket('COM-1', 'own-ready')] };
    const { connector, reader } = await setup();
    await reader.list();
    const callsBefore = connector.calls.length;
    reason = 'Linear needs you to sign in again.';
    expect(await reader.list()).toEqual({ status: 'held', reason: 'Linear needs you to sign in again.' });
    expect(await reader.list({ refresh: true })).toEqual({ status: 'held', reason: 'Linear needs you to sign in again.' });
    expect(connector.calls).toHaveLength(callsBefore);
  });

  it('puts no ticket text in any log line', async () => {
    issuesByState = { unstarted: [ticket('COM-1', 'own-ready')], backlog: [ticket('COM-2', 'client-ready')] };
    const { reader } = await setup();
    await reader.list();
    expect(logLines.length).toBeGreaterThan(0);
    expect(JSON.stringify(logLines)).not.toContain('PLACEHOLDER-');
  });
});
