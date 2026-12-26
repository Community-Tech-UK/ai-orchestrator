import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrchestratorToolsRpcServer } from './orchestrator-tools-rpc-server';

vi.mock('./connector-rpc', () => ({ dispatchConnectorRpc: async () => ({ ok: true }) }));

const LIMIT = 30;
const LISTS = ['tools/list', 'resources/list', 'prompts/list'];

describe('connector requests and the per-session rate limit', () => {
  let server: OrchestratorToolsRpcServer;
  const send = (method: string, payload: Record<string, unknown>) =>
    server.handleRequest({ method, params: { instanceId: 'fixture', payload } });
  const callTool = () =>
    send('connectors.graph', { name: 'mail', method: 'tools/call', params: { name: 'graph_mail_search' } });

  beforeEach(() => {
    server = new OrchestratorToolsRpcServer({
      userDataPath: '/tmp/connector-rate-limit-fixture',
      operatorDbPath: ':memory:',
      isKnownLocalInstance: () => true,
      registerCleanup: () => undefined,
      toolFactory: () => [
        { name: 'git_batch_pull', description: 'test tool', inputSchema: { type: 'object' }, handler: async () => 'pulled' },
      ],
    });
  });
  afterEach(() => server.stop());

  it('lets a session that starts twice in a few seconds list every connector both times', async () => {
    for (let start = 0; start < 2; start++) {
      for (const name of ['mail-1', 'mail-2', 'mail-3', 'mail-4']) {
        for (const method of LISTS) {
          await send('connectors.connection', { name, forceRefresh: false });
          await send('connectors.graph', { name, method, params: {} });
        }
      }
    }
    // None of that used up what the session may do for itself, starting with one of Harness's own tools.
    await expect(send('orchestrator_tools.git_batch_pull', { root: '/r' })).resolves.toBe('pulled');
    for (let call = 1; call < LIMIT; call++) await callTool();
    await expect(callTool()).rejects.toThrow('rate limit exceeded');
  });

  it.each([
    ['a Microsoft 365 tool call', 'connectors.graph', { name: 'mail', method: 'tools/call' }],
    ['a remote connector tool call', 'connectors.before_tool_call', { name: 'linear' }],
    ['a forced sign-in refresh', 'connectors.connection', { name: 'linear', forceRefresh: true }],
    ['a Microsoft 365 request with no method', 'connectors.graph', { name: 'mail' }],
  ])('still limits %s', async (_label, method, payload) => {
    for (let call = 0; call < LIMIT; call++) await send(method, payload);
    await expect(send(method, payload)).rejects.toThrow('rate limit exceeded');
  });
});
