import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOrchestratorToolDefinitions } from './orchestrator-tools';
import { createOrchestratorToolsForwarderTools } from './orchestrator-tools-mcp-forwarder';
import { resolveOrchestratorForwarderTools } from './orchestrator-tools-mcp-forwarder-runtime';
import { ORCHESTRATOR_TOOL_DEFERRAL_ENV } from './orchestrator-mcp-deferral';
import { ORCHESTRATOR_TOOL_STABLE_ENV } from './orchestrator-mcp-stable-tools';
import { OrchestratorToolsRpcServer, type OrchestratorToolsRpcServerOptions } from './orchestrator-tools-rpc-server';
import { OrchestratorToolsTimeoutError } from './orchestrator-tools-rpc-client';
import { HARNESS_GUIDE } from '../orchestration/orchestration-protocol.prompts';

const name = 'start_project_session';
const input = {
  workingDirectory: '/tmp/example/site',
  title: 'Website offers',
  prompt: 'Read both plans.\n\nReport any overlaps.\n',
  requestId: 'site-review-1',
};

function bridge(options: OrchestratorToolsRpcServerOptions = {}) {
  const startProjectSession = vi.fn(async () => ({ status: 'pending', instanceId: 'new-session' }));
  const server = new OrchestratorToolsRpcServer({
    userDataPath: '/tmp', operatorDbPath: ':memory:', registerCleanup: () => undefined,
    isKnownLocalInstance: id => id === 'caller',
    toolFactory: createOrchestratorToolDefinitions,
    startProjectSession,
    ...options,
  });
  const call = (method: string, payload: Record<string, unknown>) =>
    server.handleRequest({ method, params: { instanceId: 'caller', payload } });
  return { call, startProjectSession };
}

describe('start_project_session', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('points ordinary sessions to the tool rather than a child command', () => {
    expect(HARNESS_GUIDE).toContain(name);
    expect(HARNESS_GUIDE).toContain('orchestrator.tool_describe');
  });

  it.each(['stable', 'deferred'])('discovers and calls the same local tool in %s mode without workers', async mode => {
    vi.stubEnv(ORCHESTRATOR_TOOL_STABLE_ENV, mode === 'stable' ? '1' : '0');
    vi.stubEnv(ORCHESTRATOR_TOOL_DEFERRAL_ENV, mode === 'deferred' ? '1' : '0');
    const client = bridge();
    const reveal = vi.fn();
    const tools = resolveOrchestratorForwarderTools(client, reveal, { remoteWorkersConnected: false });
    const invoke = (tool: string, args: Record<string, unknown>) => tools.find(t => t.name === tool)!.handler(args);
    for (const query of ['start local project session', 'start sessions in those folders', 'open chats in folders']) {
      await expect(invoke('orchestrator.tool_search', { query, limit: 1 }))
        .resolves.toMatchObject({ matches: [{ name }] });
    }
    await expect(invoke('orchestrator.tool_describe', { name })).resolves.toMatchObject({
      inputSchema: { required: Object.keys(input), additionalProperties: false },
    });
    if (mode === 'deferred') expect(reveal).toHaveBeenCalledWith([name]);
    const result = mode === 'stable'
      ? await invoke('orchestrator.tool_execute', { name, arguments: input })
      : await invoke(name, input);
    expect(result).toEqual({ status: 'pending', instanceId: 'new-session' });
    expect(client.startProjectSession).toHaveBeenCalledExactlyOnceWith('caller', input);
  });

  it('accepts a provider with or without a model through the parent', async () => {
    const client = bridge();
    for (const choice of [{ provider: 'codex' }, { provider: 'claude', model: 'opus' }]) {
      await client.call('orchestrator_tools.start_project_session', { ...input, ...choice });
      expect(client.startProjectSession).toHaveBeenLastCalledWith('caller', { ...input, ...choice });
    }
  });

  it('rejects invalid inputs and caller overrides in the parent', async () => {
    const client = bridge();
    for (const patch of [
      { workingDirectory: '' }, { workingDirectory: 'x'.repeat(4097) }, { title: 'a\nb' },
      { title: 'x'.repeat(121) }, { prompt: '  \n' }, { prompt: 'x'.repeat(32_769) }, { requestId: '' }, { requestId: 'x'.repeat(129) },
      { instanceId: 'other' }, { callerId: 'other' }, { provider: 'invalid' }, { model: ' ' }, { yoloMode: true },
      { agentOpenedBy: { kind: 'project', ownerId: 'other' } }, { accountProfileId: 'other' },
    ]) {
      await expect(client.call('orchestrator_tools.start_project_session', { ...input, ...patch })).rejects.toMatchObject({ name: 'ZodError' });
    }
    expect(client.startProjectSession).not.toHaveBeenCalled();
  });

  it('enforces caller limits both directly and through the stable wrapper', async () => {
    vi.stubEnv(ORCHESTRATOR_TOOL_STABLE_ENV, '1');
    for (const options of [
      { restrictedTools: () => ['install_test_browser_extension'] },
      { resolveSpawnEligibility: () => false },
    ]) {
      const client = bridge(options);
      await expect(client.call('orchestrator_tools.start_project_session', input)).rejects.toThrow(/only|unavailable/);
      const execute = resolveOrchestratorForwarderTools(client, vi.fn()).find(t => t.name === 'orchestrator.tool_execute')!;
      await expect(execute.handler({ name, arguments: input })).rejects.toThrow(/only|unavailable/);
      expect(client.startProjectSession).not.toHaveBeenCalled();
    }
  });

  it('warns that a timed-out call may have started and to keep its request ID', async () => {
    const call = vi.fn(async () => { throw new OrchestratorToolsTimeoutError(); });
    const tool = createOrchestratorToolsForwarderTools({ call }).find(t => t.name === name)!;
    await expect(tool.handler(input)).rejects.toThrow(/may have started.*same requestId/i);
    expect(call).toHaveBeenCalledOnce();
  });
});
