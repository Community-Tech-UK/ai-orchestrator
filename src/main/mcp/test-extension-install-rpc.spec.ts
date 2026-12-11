import { describe, expect, it, vi } from 'vitest';
import { OrchestratorToolsRpcServer } from './orchestrator-tools-rpc-server';
import { createOrchestratorToolDefinitions } from './orchestrator-tools';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }));

describe('test extension install through the parent dispatcher', () => {
  const result = { nodeId: 'n1', nodeName: 'pc' };
  const build = () => {
    const install = vi.fn(async () => result);
    const restore = vi.fn(async () => result);
    const server = new OrchestratorToolsRpcServer({
      userDataPath: '/tmp',
      operatorDbPath: '/tmp/unused-test-extension-install.db',
      isKnownLocalInstance: (id) => id === 'caller',
      registerCleanup: () => undefined,
      toolFactory: createOrchestratorToolDefinitions,
      installTestBrowserExtension: install as never,
      restoreTestBrowserExtension: restore as never,
    });
    const request = (method: string, payload: Record<string, unknown>, instanceId = 'caller') =>
      server.handleRequest({ jsonrpc: '2.0', id: 1, method, params: { instanceId, payload } });
    return { install, restore, request };
  };

  it('passes the known calling session to install and restore', async () => {
    const { install, restore, request } = build();
    await request('orchestrator_tools.install_test_browser_extension', { node: 'pc', sourceDir: 'build/ext' });
    await request('orchestrator_tools.restore_test_browser_extension', { node: 'pc' });
    expect(install).toHaveBeenCalledWith({ node: 'pc', sourceDir: 'build/ext', instanceId: 'caller' });
    expect(restore).toHaveBeenCalledWith({ node: 'pc', instanceId: 'caller' });
  });

  it('passes the unshared-tab probe through, and refuses an unknown session or bad arguments first', async () => {
    const probe = vi.fn(async () => result);
    const server = new OrchestratorToolsRpcServer({
      userDataPath: '/tmp',
      operatorDbPath: '/tmp/unused-test-extension-install.db',
      isKnownLocalInstance: (id) => id === 'caller',
      registerCleanup: () => undefined,
      toolFactory: createOrchestratorToolDefinitions,
      probeTestBrowserUnsharedTab: probe as never,
    });
    const request = (payload: Record<string, unknown>, instanceId = 'caller') =>
      server.handleRequest({ jsonrpc: '2.0', id: 1, method: 'orchestrator_tools.probe_test_browser_unshared_tab', params: { instanceId, payload } });
    await request({ node: 'pc', url: 'https://dev.example.test/' });
    expect(probe).toHaveBeenCalledWith({ node: 'pc', url: 'https://dev.example.test/' });
    await expect(request({ node: 'pc', url: 'https://dev.example.test/' }, 'stranger')).rejects.toThrow('unknown orchestrator-tools instance');
    await expect(request({ node: 'pc' })).rejects.toThrow();
    await expect(request({ node: 'pc', url: 'https://dev.example.test/', script: 'alert(1)' })).rejects.toThrow();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('refuses an unknown session before either tool runs', async () => {
    const { install, restore, request } = build();
    await expect(request('orchestrator_tools.install_test_browser_extension', { node: 'pc', sourceDir: 'x' }, 'stranger'))
      .rejects.toThrow('unknown orchestrator-tools instance');
    await expect(request('orchestrator_tools.restore_test_browser_extension', { node: 'pc' }, 'stranger'))
      .rejects.toThrow('unknown orchestrator-tools instance');
    expect(install).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
  });

  describe('a session started with a limited set of tools (a live-test child)', () => {
    const buildRestricted = (allowed: readonly string[] | undefined) => {
      const install = vi.fn(async (_args: { instanceId: string }) => result);
      const restore = vi.fn(async () => result);
      const runOnNode = vi.fn(async () => ({ instanceId: 'spawned' }));
      const server = new OrchestratorToolsRpcServer({
        userDataPath: '/tmp',
        operatorDbPath: '/tmp/unused-test-extension-install.db',
        isKnownLocalInstance: (id) => id === 'child' || id === 'parent',
        restrictedTools: (id) => (id === 'child' ? allowed : undefined),
        registerCleanup: () => undefined,
        toolFactory: createOrchestratorToolDefinitions,
        installTestBrowserExtension: install as never,
        restoreTestBrowserExtension: restore as never,
        spawnRemoteInstance: runOnNode as never,
      });
      const request = (method: string, payload: Record<string, unknown>, instanceId: string) =>
        server.handleRequest({ jsonrpc: '2.0', id: 1, method, params: { instanceId, payload } });
      return { install, restore, runOnNode, request };
    };

    it('runs the listed tools under its own session id, which differs from its parent', async () => {
      const { install, restore, request } = buildRestricted(['install_test_browser_extension', 'restore_test_browser_extension']);
      await request('orchestrator_tools.install_test_browser_extension', { node: 'pc', sourceDir: 'build/ext' }, 'child');
      await request('orchestrator_tools.restore_test_browser_extension', { node: 'pc' }, 'child');
      await request('orchestrator_tools.install_test_browser_extension', { node: 'pc', sourceDir: 'build/ext' }, 'parent');
      expect(install.mock.calls.map(([args]) => args.instanceId)).toEqual(['child', 'parent']);
      expect(restore).toHaveBeenCalledWith({ node: 'pc', instanceId: 'child' });
    });

    it('refuses every tool that is not listed, whatever the route', async () => {
      const { install, restore, runOnNode, request } = buildRestricted(['restore_test_browser_extension']);
      await expect(request('orchestrator_tools.install_test_browser_extension', { node: 'pc', sourceDir: 'x' }, 'child')).rejects.toThrow('may call only restore_test_browser_extension');
      await expect(request('orchestrator_tools.run_on_node', { node: 'pc', task: 'x' }, 'child')).rejects.toThrow('may call only');
      await expect(request('orchestrator_tools.list_remote_nodes', {}, 'child')).rejects.toThrow('may call only');
      await expect(request('orchestrator_tools.settings.set', { key: 'a', value: 1 }, 'child')).rejects.toThrow('may call only');
      await expect(request('connectors.list', {}, 'child')).rejects.toThrow('may call only');
      expect(install).not.toHaveBeenCalled();
      expect(runOnNode).not.toHaveBeenCalled();
      await request('orchestrator_tools.restore_test_browser_extension', { node: 'pc' }, 'child');
      expect(restore).toHaveBeenCalledTimes(1);
    });

    it('stops at once when the child has ended: the session check comes before any tool', async () => {
      const { install, request } = buildRestricted(['install_test_browser_extension']);
      await expect(request('orchestrator_tools.install_test_browser_extension', { node: 'pc', sourceDir: 'x' }, 'ended-child'))
        .rejects.toThrow('unknown orchestrator-tools instance');
      expect(install).not.toHaveBeenCalled();
    });

    it('leaves a session without a limit, and the parent, unrestricted', async () => {
      const { install, request } = buildRestricted(undefined);
      await request('orchestrator_tools.install_test_browser_extension', { node: 'pc', sourceDir: 'x' }, 'child');
      await request('orchestrator_tools.install_test_browser_extension', { node: 'pc', sourceDir: 'x' }, 'parent');
      expect(install).toHaveBeenCalledTimes(2);
    });
  });
});
