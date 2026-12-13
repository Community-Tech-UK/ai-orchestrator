import { describe, expect, it, vi } from 'vitest';
import type { OrchestratorMcpServer } from '../../shared/types/mcp-orchestrator.types';
import type { PersonTurnCheck } from '../instance/input-turn-registry';
import { ConnectorAccessRegistry } from './connector-access';
import { ConnectorAgentService, type ConnectorAgentDeps } from './connector-agent-service';
import type { ConnectorAuditEvent } from './connector-agent-sign-in';
import { connectorAuditEntry } from './connector-audit';
import { createConnectorForwarderTools, createConnectorToolDefinitions, CONNECTOR_TOOL_NAMES } from './connector-agent-tools';

const KEY = 'PLACEHOLDER_API_KEY';

function setup(overrides: Partial<ConnectorAgentDeps> = {}) {
  const connectors: OrchestratorMcpServer[] = [
    { id: 'c-linear', name: 'linear', url: 'https://mcp.linear.app/mcp', transport: 'http', kind: 'remote', authType: 'oauth', autoConnect: true, scope: 'orchestrator', createdAt: 0, updatedAt: 0 },
    { id: 'c-key', name: 'keyed', url: 'https://api.example.test/mcp', transport: 'http', kind: 'remote', authType: 'bearer', autoConnect: true, scope: 'orchestrator', createdAt: 0, updatedAt: 0 },
    { id: 'c-other', name: 'other', url: 'https://other.example.test/mcp', transport: 'http', kind: 'remote', authType: 'none', autoConnect: true, scope: 'orchestrator', createdAt: 0, updatedAt: 0 },
  ];
  const access = new ConnectorAccessRegistry();
  access.grant('s1', ['c-linear', 'c-key']);
  const audits: ConnectorAuditEvent[] = [];
  const stored = new Map<string, string>();
  const deps: ConnectorAgentDeps = {
    listConnectors: () => connectors,
    access,
    auth: {
      status: vi.fn((id: string) => ({ state: stored.has(id) ? 'signed-in' as const : 'signed-out' as const })),
      setBearerToken: vi.fn((id: string, token: string) => { stored.set(id, token); }),
    },
    signIns: {
      start: vi.fn((_instance: string, record: OrchestratorMcpServer) => ({ handle: 'h1', connector: record.name, state: 'waiting-for-browser' as const, message: 'open', expiresAt: 1 })),
      read: vi.fn(),
      cancel: vi.fn(),
    },
    addConnector: vi.fn((input) => {
      const record = { ...input, id: `c-${input.name}`, kind: 'remote' as const, autoConnect: true, scope: 'orchestrator' as const, createdAt: 0, updatedAt: 0 };
      connectors.push(record);
      return record;
    }),
    readSavedKey: vi.fn(async () => KEY),
    isQueueInstance: () => false,
    checkPersonTurn: (): PersonTurnCheck => ({ ok: true, messageId: 'm1', typedAt: 1 }),
    isLinearRun: () => false,
    reachesLinear: ({ url }) => url.includes('linear.app'),
    listTools: vi.fn(async () => [{ name: 'echo', description: 'Echo' }]),
    callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })),
    audit: (event) => audits.push(event),
    broadcast: vi.fn(),
    now: () => 5,
    ...overrides,
  };
  return { service: new ConnectorAgentService(deps), deps, access, audits, stored, connectors };
}

const ADD = { name: 'notion', url: 'https://mcp.notion.test/mcp', auth: 'oauth' as const };

describe('connector_add authority', () => {
  it('adds in a reply to James, gives it to the session, starts sign-in and tells the page', async () => {
    const { service, deps, access, audits } = setup();
    const result = await service.add('s1', ADD);
    expect(deps.addConnector).toHaveBeenCalledWith({ name: 'notion', url: ADD.url, transport: 'http', authType: 'oauth' });
    expect(access.list('s1')).toContain('c-notion');
    expect(deps.broadcast).toHaveBeenCalled();
    expect(result).toMatchObject({ connector: 'notion', signIn: { handle: 'h1', state: 'waiting-for-browser' } });
    expect(audits).toEqual([{ action: 'add', instanceId: 's1', connector: 'notion', result: 'added', startedAt: 5 }]);
  });

  it.each([
    ['latest-input-not-person', /wasn't a message James typed or spoke.*James can add it in Settings → Connectors/],
    ['another-turn-started', /Another turn has started since James's message/],
    ['no-input', /no message from James in this session/],
    ['provider-cannot-report', /can't report when a turn starts/],
  ] as const)('is refused after an automatic message (%s)', async (reason, message) => {
    const { service, deps, audits } = setup({ checkPersonTurn: () => ({ ok: false, reason }) });
    await expect(service.add('s1', ADD)).rejects.toThrow(message);
    expect(deps.addConnector).not.toHaveBeenCalled();
    expect(audits).toEqual([expect.objectContaining({ action: 'add', result: 'refused' })]);
  });

  it('is refused for Plan Queue workers and checkers even in a reply to James', async () => {
    const { service, deps } = setup({ isQueueInstance: () => true });
    await expect(service.add('s1', ADD)).rejects.toThrow("Plan Queue workers and checkers can't add connectors");
    expect(deps.addConnector).not.toHaveBeenCalled();
  });

  it('never adds a Linear address in a Linear ticket session, or a second connector with the same name', async () => {
    const linear = setup({ isLinearRun: () => true });
    await expect(linear.service.add('s1', { ...ADD, url: 'https://mcp.linear.app/sse' })).rejects.toThrow('Linear ticket');
    const { service } = setup();
    await expect(service.add('s1', { ...ADD, name: 'LINEAR' })).rejects.toThrow('already uses that name');
  });

  it('stores an API key read from the vault without it reaching the result or the audit entry', async () => {
    const { service, deps, stored, audits } = setup();
    const result = await service.add('s1', { name: 'keyed2', url: 'https://keys.example.test/mcp', auth: 'api-key', savedLogin: 'item-1' });
    expect(deps.readSavedKey).toHaveBeenCalledWith('item-1', 'https://keys.example.test');
    expect(stored.get('c-keyed2')).toBe(KEY);
    expect(deps.signIns.start).not.toHaveBeenCalled();
    expect(JSON.stringify([result, audits, audits.map(connectorAuditEntry)])).not.toContain(KEY);
  });

  it('saves nothing when the saved key cannot be read, and names only the website', async () => {
    const { service, deps } = setup({ readSavedKey: vi.fn(async () => { throw new Error('vault item item-9 secret mismatch'); }) });
    const error = (await service.add('s1', { name: 'keyed2', url: 'https://keys.example.test/mcp', auth: 'api-key', savedLogin: 'item-9' }).catch((e: unknown) => e)) as Error;
    expect(error.message).toContain('https://keys.example.test');
    expect(error.message).not.toContain('item-9');
    expect(deps.addConnector).not.toHaveBeenCalled();
  });

  it('saves nothing when the saved key is not usable, and never repeats it', async () => {
    const { service, deps } = setup({ readSavedKey: vi.fn(async () => 'PLACEHOLDER\nKEY') });
    const error = (await service.add('s1', { name: 'keyed3', url: 'https://keys.example.test/mcp', auth: 'api-key', savedLogin: 'item-1' }).catch((e: unknown) => e)) as Error;
    expect(error.message).toBe('The saved login for https://keys.example.test has no usable key in its password field.');
    expect(deps.addConnector).not.toHaveBeenCalled();
  });

  it('audits a failed add and a failed key sign-in, without the key or the saved login', async () => {
    const { service, audits } = setup({ readSavedKey: vi.fn(async () => { throw new Error(`vault says ${KEY}`); }) });
    await expect(service.add('s1', { name: 'keyed4', url: 'https://keys.example.test/mcp', auth: 'api-key', savedLogin: 'item-7' })).rejects.toThrow();
    await expect(service.signIn('s1', { name: 'keyed', savedLogin: 'item-7' })).rejects.toThrow();
    await expect(service.signIn('s1', { name: 'keyed' })).rejects.toThrow('Pass savedLogin');
    expect(audits).toEqual([
      { action: 'add', instanceId: 's1', connector: 'keyed4', result: 'failed', startedAt: 5 },
      { action: 'sign_in', instanceId: 's1', connector: 'keyed', result: 'failed', startedAt: 5 },
      { action: 'sign_in', instanceId: 's1', connector: 'keyed', result: 'failed', startedAt: 5 },
    ]);
    const written = JSON.stringify(audits.map(connectorAuditEntry));
    expect(written).not.toContain(KEY);
    expect(written).not.toContain('item-7');
  });
});

describe('connector sign-in, status and call', () => {
  it('only works on connectors the session was given', async () => {
    const { service } = setup();
    await expect(service.signIn('s1', { name: 'other' })).rejects.toThrow('not given to this session');
    await expect(service.call('s1', { name: 'other', tool: 'echo' })).rejects.toThrow('not given to this session');
    await expect(service.signIn('s1', { name: 'missing' })).rejects.toThrow('There is no connector called missing');
  });

  it('leaves a connector that is already signed in alone', async () => {
    const { service, deps, stored } = setup();
    stored.set('c-linear', 'PLACEHOLDER_EXISTING');
    expect(await service.signIn('s1', { name: 'linear' })).toMatchObject({ state: 'signed-in', message: 'linear is already signed in.' });
    expect(deps.signIns.start).not.toHaveBeenCalled();
  });

  it('starts browser sign-in for OAuth and signs API-key connectors in from a saved login', async () => {
    const { service, deps, stored, audits } = setup();
    expect(await service.signIn('s1', { name: 'linear' })).toMatchObject({ handle: 'h1' });
    await expect(service.signIn('s1', { name: 'keyed' })).rejects.toThrow('Pass savedLogin');
    const result = await service.signIn('s1', { name: 'keyed', savedLogin: 'item-2' });
    expect(result).toMatchObject({ state: 'signed-in' });
    expect(stored.get('c-key')).toBe(KEY);
    expect(deps.broadcast).toHaveBeenCalled();
    // The attempt without a saved login is recorded too.
    expect(audits).toEqual([
      expect.objectContaining({ action: 'sign_in', connector: 'keyed', result: 'failed' }),
      expect.objectContaining({ action: 'sign_in', connector: 'keyed', result: 'signed-in' }),
    ]);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it('lists the session\'s connectors with their state, and one connector\'s tools', async () => {
    const { service } = setup();
    expect(await service.status('s1', {})).toEqual({ connectors: [{ name: 'linear', state: 'signed-out' }, { name: 'keyed', state: 'signed-out' }] });
    expect(await service.status('s1', { name: 'linear' })).toEqual({ name: 'linear', state: 'signed-out', tools: [] });
  });

  it('calls a granted connector tool with its arguments', async () => {
    const { service, deps } = setup();
    expect(await service.call('s1', { name: 'linear', tool: 'echo', arguments: { value: 1 } })).toMatchObject({ content: [{ text: 'ok' }] });
    expect(deps.callTool).toHaveBeenCalledWith(expect.objectContaining({ id: 'c-linear' }), 'echo', { value: 1 }, undefined);
  });

  it('marks the outside change before the tool runs, through the tool definition, and stops for a changed session', async () => {
    const { service, deps } = setup();
    const order: string[] = [];
    vi.mocked(deps.callTool).mockImplementation(async () => {
      order.push('call');
      return { content: [] };
    });
    const guard = { assertActive: vi.fn(() => order.push('active')), beforeCall: vi.fn(() => order.push('marked')) };
    const tools = createConnectorToolDefinitions({ instanceId: 's1', callGuard: guard, getOperations: async () => service });
    await tools.find((tool) => tool.name === 'connector_call')!.handler({ name: 'linear', tool: 'echo' });
    expect(order).toEqual(['active', 'marked', 'call']);

    guard.assertActive.mockImplementation(() => { throw new Error('Session changed while the connector request was waiting.'); });
    await expect(service.call('s1', { name: 'linear', tool: 'echo' }, undefined, guard)).rejects.toThrow('Session changed');
    expect(deps.callTool).toHaveBeenCalledOnce();
  });
});

describe('connector tools', () => {
  it('validate input strictly and pass the calling session', async () => {
    const { service } = setup();
    const tools = createConnectorToolDefinitions({ instanceId: 's1', getOperations: async () => service });
    expect(tools.map((tool) => tool.name)).toEqual([...CONNECTOR_TOOL_NAMES]);
    const add = tools.find((tool) => tool.name === 'connector_add')!;
    await expect(add.handler({ ...ADD, url: 'http://mcp.notion.test/mcp' })).rejects.toThrow('HTTPS');
    await expect(add.handler({ ...ADD, apiKey: KEY })).rejects.toThrow();
    const status = tools.find((tool) => tool.name === 'connector_status')!;
    expect(status.annotations?.readOnlyHint).toBe(true);
    const none = createConnectorToolDefinitions({ instanceId: null, getOperations: async () => service });
    await expect(none[0]!.handler({})).rejects.toThrow('could not be identified');
  });

  it('forward each call to the same-named orchestrator method', async () => {
    const call = vi.fn(async () => ({ ok: true }));
    const tools = createConnectorForwarderTools({ call });
    await tools.find((tool) => tool.name === 'connector_sign_in')!.handler({ name: 'linear' });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.connector_sign_in', { name: 'linear' });
  });
});
