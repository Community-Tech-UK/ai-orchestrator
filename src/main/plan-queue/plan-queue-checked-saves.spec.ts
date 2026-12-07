/**
 * The settings command's write of the Linear team rules and folder links makes the same checks as the Plan Queue page,
 * because both go through the same services. These tests drive the command's own function (`privilegedSetCheckedSetting`)
 * with its real checked saves, against a fake Linear connector and a pretend disk.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueLinearFolderLink, PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { OrchestratorMcpServer } from '../../shared/types/mcp-orchestrator.types';
import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/types/settings.types';

const held = vi.hoisted(() => ({
  teams: null as unknown,
  links: null as unknown,
  noteCallFailure: vi.fn(),
  connection: null as unknown,
  /** The projects Linear lists, by team, for the folder-link check. */
  projectTeams: [] as { teamId: string; teamKey: string; teamName: string; projects: { id: string; name: string }[] }[],
}));

vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock('./linear/linear-team-rules-singleton', () => ({ getLinearTeamRuleService: () => held.teams }));
vi.mock('./linear/linear-folder-links-singleton', () => ({ getLinearFolderLinkService: () => held.links }));
vi.mock('./linear/linear-project-list', () => ({ listLinearProjectChoices: async () => ({ teams: held.projectTeams }) }));
vi.mock('./linear/linear-connection-singleton', () => ({
  getLinearConnectionService: () => held.connection ?? { noteCallFailure: held.noteCallFailure },
}));

import type { LinearCallDependencies } from './linear/linear-call';
import { LinearFolderLinkService } from './linear/linear-folder-links';
import {
  acceptingFakeAddress,
  jsonText,
  startFakeLinearConnector,
  structured,
  toolError,
  type FakeLinearConnector,
  type FakeToolHandler,
} from './linear/linear-fake-connector.test-helpers';
import { LinearTeamRuleService } from './linear/linear-team-rules';
import { privilegedSetCheckedSetting, type SettingsManagerForTools } from '../mcp/orchestrator-settings-tools';

const fakes: FakeLinearConnector[] = [];
afterEach(async () => {
  for (const started of fakes.splice(0)) await started.close();
});
beforeEach(() => {
  held.noteCallFailure.mockClear();
  held.connection = null;
});

const st = (id: string, name: string, type: string) => ({ id, name, type });
const ORC_STATUSES = [st('orc-todo', 'Todo', 'unstarted'), st('orc-progress', 'In Progress', 'started'), st('orc-qa', 'Ready for QA/Test', 'started'),
  st('orc-review', 'In Review', 'started'), st('orc-done', 'Done', 'completed'), st('orc-ready', 'Ready for Harness', 'unstarted')];

const orcEntry = (overrides: Partial<PlanQueueLinearTeam> = {}): PlanQueueLinearTeam => ({
  teamId: 't-orc', teamKey: 'ORC', teamName: 'orchestrat0r', ownership: 'own',
  startedStatus: { id: 'orc-progress', name: 'In Progress', kind: 'started' },
  handBackStatus: { id: 'orc-todo', name: 'Todo', kind: 'unstarted' },
  landedStatus: { id: 'orc-qa', name: 'Ready for QA/Test', kind: 'started' },
  doneStatus: { id: 'orc-done', name: 'Done', kind: 'completed' },
  providers: ['claude'],
  ...overrides,
});

/** A settings store that records every write, as the real manager would be asked to. */
function fakeManager() {
  const values = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as AppSettings;
  const manager = {
    getAll: () => ({ ...values }),
    get: (key: keyof AppSettings) => values[key],
    set: vi.fn((key: keyof AppSettings, value: unknown) => { (values as unknown as Record<string, unknown>)[key] = value; }),
    resetOne: vi.fn(),
  };
  return { values, manager: manager as unknown as SettingsManagerForTools & { set: typeof manager.set } };
}

async function teamsWorld(tools: Record<string, FakeToolHandler> = {}) {
  const { values, manager } = fakeManager();
  const connector = await startFakeLinearConnector({
    acceptedToken: 'PLACEHOLDER_TOKEN',
    tools: {
      list_teams: () => structured({ teams: [{ id: 't-orc', key: 'ORC', name: 'orchestrat0r', visibility: 'restricted' }], hasNextPage: false }),
      list_issue_statuses: () => jsonText(ORC_STATUSES),
      list_users: () => structured({ users: [{ id: 'me', name: 'me' }, { id: 'jim', name: 'Jim' }], hasNextPage: false }),
      ...tools,
    },
  });
  fakes.push(connector);
  const record = { id: 'c1', name: 'linear-test', kind: 'remote', transport: 'http', url: connector.url, autoConnect: true } as unknown as OrchestratorMcpServer;
  const call: LinearCallDependencies = {
    readConnection: () => ({ connectorId: 'c1', userId: 'me', userName: 'Me', workspaceName: 'Test', confirmedAt: 1 }),
    getConnector: () => record,
    auth: { getAccessToken: async () => 'PLACEHOLDER_TOKEN', status: () => ({ state: 'signed-in' }) } as unknown as LinearCallDependencies['auth'],
    checkRecord: acceptingFakeAddress(connector),
    timeoutMs: 3000,
  };
  held.teams = new LinearTeamRuleService({
    readTeams: () => values.planQueueLinearTeams ?? [],
    saveTeams: (teams) => manager.set('planQueueLinearTeams', teams),
    readLinks: () => [],
    readConnection: call.readConnection,
    readRoutingProviders: () => ['claude'],
    call,
    now: () => 1_000,
  });
  return { values, manager, connector };
}

describe('the settings command writing the Linear team rules', () => {
  it('stores a list whose statuses exist in Linear, and announces and logs it like any privileged write', async () => {
    const { values, manager } = await teamsWorld();
    const broadcast = vi.fn();

    const result = await privilegedSetCheckedSetting({ settingsManager: manager, broadcastSettingsChange: broadcast }, { key: 'planQueueLinearTeams', value: [orcEntry()] });

    expect(result).toMatchObject({ ok: true, key: 'planQueueLinearTeams', oldValue: [], newValue: [orcEntry()] });
    expect(values.planQueueLinearTeams).toEqual([orcEntry()]);
    expect(manager.set).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith({ key: 'planQueueLinearTeams', value: [orcEntry()] });
  });

  it('refuses a status that is not one of the team\'s statuses, says why, and stores nothing', async () => {
    const { values, manager, connector } = await teamsWorld();
    const broadcast = vi.fn();
    const stale = orcEntry({ landedStatus: { id: 'com-review', name: 'In Review', kind: 'started' } });

    await expect(privilegedSetCheckedSetting({ settingsManager: manager, broadcastSettingsChange: broadcast }, { key: 'planQueueLinearTeams', value: [stale] }))
      .rejects.toThrow(/planQueueLinearTeams was not changed\. Row 1: The "code landed" status "In Review" is not one of ORC's statuses/);
    // The check really asked Linear; nothing was written and nothing announced.
    expect(connector.calls.map((entry) => entry.name)).toContain('list_issue_statuses');
    expect(manager.set).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(values.planQueueLinearTeams).toEqual([]);
  });

  it('refuses a team Linear does not list', async () => {
    const { values, manager } = await teamsWorld();

    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearTeams', value: [orcEntry({ teamId: 't-gone', teamKey: 'GONE' })] }))
      .rejects.toThrow('Row 1: GONE is not a team in Linear, so its rules cannot be saved.');
    expect(manager.set).not.toHaveBeenCalled();
    expect(values.planQueueLinearTeams).toEqual([]);
  });

  it('stores a ready status and named members through the same checks, and refuses a ready status Linear does not have', async () => {
    const { values, manager } = await teamsWorld();
    const entry = orcEntry({ readyStatus: { id: 'orc-ready', name: 'Ready for Harness', kind: 'unstarted' }, namedMembers: [{ userId: 'jim', name: 'Jim' }] });

    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearTeams', value: [entry] }))
      .resolves.toMatchObject({ ok: true, newValue: [entry] });
    expect(values.planQueueLinearTeams).toEqual([entry]);

    const stale = orcEntry({ readyStatus: { id: 'com-todo', name: 'Ready for Harness', kind: 'unstarted' } });
    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearTeams', value: [stale] }))
      .rejects.toThrow(/Row 1: The "ready for Harness" status "Ready for Harness" is not one of ORC's statuses/);
    expect(manager.set).toHaveBeenCalledTimes(1);
    expect(values.planQueueLinearTeams).toEqual([entry]);
  });

  it('refuses a ready status the same as the hand-back status, and both fields on a client team, and stores nothing', async () => {
    const { values, manager } = await teamsWorld();

    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearTeams', value: [orcEntry({ readyStatus: { id: 'orc-todo', name: 'Todo', kind: 'unstarted' } })] }))
      .rejects.toThrow(/Row 1: The ready status must be a different status from the one used when a ticket is handed back/);
    const client = { ...orcEntry({ ownership: 'client', doneStatus: null }), namedMembers: [{ userId: 'jim', name: 'Jim' }] };
    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearTeams', value: [client] }))
      .rejects.toThrow(/Row 1: A client team has no list of people who may approve tickets/);
    expect(manager.set).not.toHaveBeenCalled();
    expect(values.planQueueLinearTeams).toEqual([]);
  });

  it('leaves empty ready and named-member fields out of what it stores', async () => {
    const { values, manager } = await teamsWorld();
    await privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearTeams', value: [{ ...orcEntry(), namedMembers: [] }] });
    expect(values.planQueueLinearTeams).toEqual([orcEntry()]);
    expect(Object.keys((values.planQueueLinearTeams ?? [])[0])).not.toContain('namedMembers');
  });

  it('refuses a malformed row with a plain sentence, and a value that is not a list', async () => {
    const { manager } = await teamsWorld();

    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearTeams', value: [{ teamId: 't-orc' }] }))
      .rejects.toThrow(/Row 1: This row is incomplete or has a value that cannot be saved/);
    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearTeams', value: 'not-a-list' }))
      .rejects.toThrow('planQueueLinearTeams was not changed. The value must be a list.');
    expect(manager.set).not.toHaveBeenCalled();
  });

  it('tells the connection when Linear could not be read, as the page does, and stores nothing', async () => {
    const { manager } = await teamsWorld({ list_teams: () => toolError('Linear is having a bad day') });

    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearTeams', value: [orcEntry()] }))
      .rejects.toThrow();
    expect(held.noteCallFailure).toHaveBeenCalledTimes(1);
    expect(manager.set).not.toHaveBeenCalled();
  });
});

describe('the settings command writing the Linear folder links', () => {
  // Each folder gets its own project, because one Linear project may be linked to one folder only.
  const link = (folder: string): PlanQueueLinearFolderLink => ({
    folder,
    privateProject: null,
    clientProjects: [{ id: `p-${folder}`, name: `Project ${folder}`, teamId: 't-com', teamKey: 'COM' }],
  });

  function linksWorld(repos: string[]) {
    const { values, manager } = fakeManager();
    // Linear lists a project for every folder a test may link, all in COM.
    held.projectTeams = [{ teamId: 't-com', teamKey: 'COM', teamName: 'Clients', projects: ['/work/shop', '/work/not-git', '/work/missing']
      .map((folder) => ({ id: `p-${folder}`, name: `Project ${folder}` })) }];
    held.links = new LinearFolderLinkService({
      readLinks: () => values.planQueueLinearFolderLinks ?? [],
      saveLinks: (links) => manager.set('planQueueLinearFolderLinks', links),
      isDirectory: async (folder) => repos.includes(folder) || folder === '/work/not-git',
      topFolderOf: async (folder) => {
        if (!repos.includes(folder)) throw new Error('fatal: not a git repository');
        return folder;
      },
      realPathOf: async (folder) => folder,
    });
    return { values, manager };
  }

  it('stores a link to a folder that is the top of a Git project', async () => {
    const { values, manager } = linksWorld(['/work/shop']);
    const broadcast = vi.fn();

    await expect(privilegedSetCheckedSetting({ settingsManager: manager, broadcastSettingsChange: broadcast }, { key: 'planQueueLinearFolderLinks', value: [link('/work/shop')] }))
      .resolves.toMatchObject({ ok: true, key: 'planQueueLinearFolderLinks' });
    expect(values.planQueueLinearFolderLinks).toEqual([link('/work/shop')]);
    expect(broadcast).toHaveBeenCalledWith({ key: 'planQueueLinearFolderLinks', value: [link('/work/shop')] });
  });

  it('refuses a folder that is not a Git project, or does not exist, and stores nothing', async () => {
    const { values, manager } = linksWorld(['/work/shop']);

    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearFolderLinks', value: [link('/work/shop'), link('/work/not-git')] }))
      .rejects.toThrow('planQueueLinearFolderLinks was not changed. Row 2: /work/not-git is not part of a Git project, so no runs can start there.');
    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearFolderLinks', value: [link('/work/missing')] }))
      .rejects.toThrow('Row 1: There is no folder at /work/missing on this computer.');
    expect(manager.set).not.toHaveBeenCalled();
    expect(values.planQueueLinearFolderLinks).toEqual([]);
  });

  it('refuses a project Linear does not list by that id, naming the ones it does, and stores nothing', async () => {
    const { values, manager } = linksWorld(['/work/shop']);
    const byShortName = { ...link('/work/shop'), clientProjects: [{ id: 'P-COM-7', name: 'Project /work/shop', teamId: 't-com', teamKey: 'COM' }] };

    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearFolderLinks', value: [byShortName] }))
      .rejects.toThrow('Row 1: P-COM-7 is not the id of a Linear project in COM. Use one of: Project /work/shop (p-/work/shop), Project /work/not-git (p-/work/not-git), Project /work/missing (p-/work/missing).');
    expect(manager.set).not.toHaveBeenCalled();
    expect(values.planQueueLinearFolderLinks).toEqual([]);
  });

  it('refuses a team Linear lists no project in, or a team key that is not the team\'s', async () => {
    const { manager } = linksWorld(['/work/shop']);
    const project = link('/work/shop').clientProjects[0];

    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearFolderLinks', value: [{ ...link('/work/shop'), clientProjects: [{ ...project, teamId: 't-gone' }] }] }))
      .rejects.toThrow('Row 1: Linear lists no project in a team with the id t-gone.');
    await expect(privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearFolderLinks', value: [{ ...link('/work/shop'), clientProjects: [{ ...project, teamKey: 'ORC' }] }] }))
      .rejects.toThrow('Row 1: that team is COM in Linear, not ORC.');
    expect(manager.set).not.toHaveBeenCalled();
  });
});

describe('the settings command writing the Linear connection', () => {
  const choice = (connectorId: string, problem: 'read-only' | null = null) =>
    ({ connectorId, name: `linear-${connectorId}`, problem, problemReason: problem ? 'It can only read.' : null });

  /** A stand-in for the connection service: "Yes, use it" saves what Linear answered, as the real one does. */
  function connectionWorld(connectors = [choice('c1')]) {
    const { values, manager } = fakeManager();
    const service = {
      list: vi.fn(() => ({ connectors, connection: null })),
      identify: vi.fn(async (connectorId: string) => ({ connectorId, userId: 'me', userName: 'Me', userEmail: 'me@example.test', workspaceName: 'Test' })),
      confirm: vi.fn(async (connectorId: string, userId: string) => {
        manager.set('planQueueLinearConnection', { connectorId, userId, userName: 'Me', workspaceName: 'Test', confirmedAt: 5 });
      }),
      forget: vi.fn(() => manager.set('planQueueLinearConnection', null)),
    };
    held.connection = service;
    return { values, manager, service };
  }
  const write = (manager: SettingsManagerForTools, value: {} | null) =>
    privilegedSetCheckedSetting({ settingsManager: manager }, { key: 'planQueueLinearConnection', value });

  it('uses the only Linear connector, asks who it signs in as, and stores that answer', async () => {
    const { values, manager, service } = connectionWorld();

    await expect(write(manager, {})).resolves.toMatchObject({ ok: true, newValue: { connectorId: 'c1', userId: 'me', userName: 'Me' } });
    expect(service.identify).toHaveBeenCalledWith('c1');
    expect(service.confirm).toHaveBeenCalledWith('c1', 'me');
    expect(values.planQueueLinearConnection).toMatchObject({ connectorId: 'c1', userId: 'me' });
  });

  it('stores what Linear says, never the user that was sent', async () => {
    const { values, manager } = connectionWorld([choice('c1'), choice('c2')]);

    await write(manager, { connectorId: 'c2', userId: 'someone-else', userName: 'Someone Else', workspaceName: 'Elsewhere', confirmedAt: 1 });
    expect(values.planQueueLinearConnection).toEqual({ connectorId: 'c2', userId: 'me', userName: 'Me', workspaceName: 'Test', confirmedAt: 5 });
  });

  it('asks which connector when there are several and none is named, and stores nothing', async () => {
    const { manager, service } = connectionWorld([choice('c1'), choice('c2')]);

    await expect(write(manager, {})).rejects.toThrow('planQueueLinearConnection was not changed. Harness has more than one Linear connector, so name one with connectorId: linear-c1 (c1), linear-c2 (c2).');
    expect(service.identify).not.toHaveBeenCalled();
    expect(manager.set).not.toHaveBeenCalled();
  });

  it('refuses a connector that cannot be used or is not Linear\'s, and when there is none', async () => {
    const { manager, service } = connectionWorld([choice('c1', 'read-only')]);

    await expect(write(manager, { connectorId: 'c1' })).rejects.toThrow('The connector linear-c1 cannot be used: It can only read.');
    await expect(write(manager, { connectorId: 'other' })).rejects.toThrow("other is not a Harness connector at Linear's address.");
    await expect(write(manager, {})).rejects.toThrow('Harness has no Linear connector that can be used. Add one in Settings → Connectors.');
    expect(service.identify).not.toHaveBeenCalled();
    expect(manager.set).not.toHaveBeenCalled();
  });

  it('refuses a value that is not an object or null, and a connectorId that is not text', async () => {
    const { manager } = connectionWorld();

    await expect(write(manager, 'c1')).rejects.toThrow(/The value must be null, or an object naming the connector/);
    await expect(write(manager, ['c1'])).rejects.toThrow(/The value must be null, or an object naming the connector/);
    await expect(write(manager, { connectorId: 7 })).rejects.toThrow('connectorId must be the id of a Harness connector.');
    expect(manager.set).not.toHaveBeenCalled();
  });

  it('stops using Linear for null, as "Stop using this connector" does', async () => {
    const { manager, service } = connectionWorld();

    await expect(write(manager, null)).resolves.toMatchObject({ ok: true, newValue: null });
    expect(service.forget).toHaveBeenCalledTimes(1);
  });

  it('stores nothing when Linear cannot say who the connector signs in as', async () => {
    const { manager, service } = connectionWorld();
    service.identify.mockRejectedValueOnce(new Error('Linear could not be reached.'));

    await expect(write(manager, {})).rejects.toThrow('Linear could not be reached.');
    expect(service.confirm).not.toHaveBeenCalled();
    expect(manager.set).not.toHaveBeenCalled();
  });
});
