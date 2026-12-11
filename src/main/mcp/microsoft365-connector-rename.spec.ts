import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import type { SqliteDriver } from '../db/sqlite-driver';
import { OrchestratorMcpRepository } from './orchestrator-mcp-repository';
import { McpSecretStorage } from './secret-storage';

const state = vi.hoisted(() => ({
  repo: null as unknown as import('./orchestrator-mcp-repository').OrchestratorMcpRepository,
  emitRendererEvent: vi.fn(),
  accountEmail: vi.fn(),
}));

vi.mock('./mcp-multi-provider-singletons', () => ({
  getOrchestratorMcpRepository: () => state.repo,
  getCliMcpConfigService: () => ({
    orchestratorUpsert: (payload: Parameters<OrchestratorMcpRepository['upsert']>[0]) => state.repo.upsert(payload),
    getMultiProviderState: async () => ({ orchestrator: state.repo.list().map(({ record }) => record.name) }),
  }),
}));
vi.mock('../event-bus/main-event-bus', () => ({
  getMainEventBus: () => ({ emitRendererEvent: state.emitRendererEvent }),
}));
vi.mock('../graph/graph-connector-service', () => ({
  getGraphConnectorService: () => ({ accountEmail: state.accountEmail }),
}));

import { IPC_CHANNELS } from '../../shared/types/ipc.types';
import { findMicrosoft365ConnectorToRename, renameMicrosoft365Connector } from './microsoft365-connector-rename';

const secrets = new McpSecretStorage({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value.split('').reverse().join('')),
    decryptString: (value) => value.toString().split('').reverse().join(''),
  },
});

let db: SqliteDriver;

function addMicrosoft365(name: string) {
  return state.repo.upsert({
    name, kind: 'microsoft365', accountId: 'account-1', description: 'person@example.test',
    transport: 'stdio', authType: 'none', mailEnabled: true, injectInto: ['claude', 'codex'], autoConnect: true,
  });
}

describe('renaming a Microsoft 365 connector', () => {
  beforeEach(() => {
    db = defaultDriverFactory(':memory:');
    state.repo = new OrchestratorMcpRepository(db, secrets);
    state.emitRendererEvent.mockReset();
    state.accountEmail.mockReset().mockReturnValue('person@example.test');
  });
  afterEach(() => { db.close(); });

  it('keeps the id, account, email access, injection targets and other settings', async () => {
    const before = addMicrosoft365('m365-community-tech');
    const result = await renameMicrosoft365Connector({ name: 'm365-community-tech', newName: 'm365-communitytech' });
    expect(result).toEqual({ name: 'm365-communitytech', previousName: 'm365-community-tech', username: 'person@example.test' });
    expect(state.accountEmail).toHaveBeenCalledWith('account-1');
    const after = state.repo.get(before.record.id);
    expect(after).toEqual({
      ...before,
      record: { ...before.record, name: 'm365-communitytech', updatedAt: after?.record.updatedAt },
    });
    expect(after?.injectInto).toEqual(['claude', 'codex']);
    expect(after?.record).toMatchObject({ kind: 'microsoft365', accountId: 'account-1', mailEnabled: true, autoConnect: true });
    expect(state.repo.list()).toHaveLength(1);
    expect(state.emitRendererEvent).toHaveBeenCalledWith(IPC_CHANNELS.MCP_MULTI_PROVIDER_STATE_CHANGED, { orchestrator: ['m365-communitytech'] });
  });

  it('finds the current name in any case and reports its saved spelling', async () => {
    addMicrosoft365('m365-Community-Tech');
    await expect(renameMicrosoft365Connector({ name: 'M365-COMMUNITY-TECH', newName: 'm365-communitytech' }))
      .resolves.toMatchObject({ name: 'm365-communitytech', previousName: 'm365-Community-Tech' });
  });

  it('allows changing only the case of its own name', async () => {
    const before = addMicrosoft365('m365-Example');
    await expect(renameMicrosoft365Connector({ name: 'm365-example', newName: 'm365-example' }))
      .resolves.toMatchObject({ name: 'm365-example', previousName: 'm365-Example' });
    expect(state.repo.get(before.record.id)?.record.name).toBe('m365-example');
  });

  it('leaves the email out when the account is no longer signed in', async () => {
    addMicrosoft365('m365-old');
    state.accountEmail.mockReturnValue(undefined);
    await expect(renameMicrosoft365Connector({ name: 'm365-old', newName: 'm365-new' }))
      .resolves.toEqual({ name: 'm365-new', previousName: 'm365-old' });
  });

  it.each([
    ['a connector that does not exist', 'm365-missing', 'm365-new', 'No connector is called m365-missing.'],
    ['a connector that is not Microsoft 365', 'local-tool', 'm365-new', 'local-tool is not a Microsoft 365 connector.'],
    ['a name another connector uses, in any case', 'm365-old', 'LOCAL-TOOL', 'A connector already uses that name.'],
    ['the name it already has', 'M365-OLD', 'm365-old', 'The connector is already called m365-old.'],
    ['a reserved name', 'm365-old', 'orchestrator', 'built-in tool server'],
    ['a name with other characters', 'm365-old', 'm365_new', 'letters, numbers, or hyphens'],
  ])('refuses %s and changes nothing', async (_case, name, newName, message) => {
    const m365 = addMicrosoft365('m365-old');
    const local = state.repo.upsert({ name: 'local-tool', command: 'node' });
    const before = state.repo.list();
    expect(() => findMicrosoft365ConnectorToRename({ name, newName })).toThrow(message);
    await expect(renameMicrosoft365Connector({ name, newName })).rejects.toThrow(message);
    expect(state.repo.list()).toEqual(before);
    expect(state.repo.get(m365.record.id)?.record.name).toBe('m365-old');
    expect(state.repo.get(local.record.id)?.record.name).toBe('local-tool');
    expect(state.emitRendererEvent).not.toHaveBeenCalled();
  });

  it('checks again at rename time, so a name taken while James decided is refused', async () => {
    addMicrosoft365('m365-old');
    expect(findMicrosoft365ConnectorToRename({ name: 'm365-old', newName: 'm365-new' }).name).toBe('m365-old');
    state.repo.upsert({ name: 'm365-new', command: 'node' });
    await expect(renameMicrosoft365Connector({ name: 'm365-old', newName: 'm365-new' })).rejects.toThrow('A connector already uses that name.');
  });
});
