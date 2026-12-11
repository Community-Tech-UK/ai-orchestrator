import { describe, expect, it, vi } from 'vitest';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import { probeTestBrowserUnsharedTab, type TestBrowserProbeDeps } from './test-browser-probe-service';
import { COORDINATOR_TO_NODE } from './worker-node-rpc';

const probeResult = {
  origin: 'https://dev.example.test',
  navigation: { status: 401, challengeScheme: 'Basic' },
  extension: { reached: false },
  tabClosed: true,
};

function node(name: string, testBrowser: { state: string } | undefined, connected = true) {
  return {
    connected,
    info: {
      id: `${name}-id`,
      name,
      status: connected ? 'connected' : 'disconnected',
      activeInstances: 0,
      capabilities: { extensionRelay: { enabled: true, running: true, ...(testBrowser ? { testBrowser } : {}) } },
    } as unknown as WorkerNodeInfo,
  };
}

function setup() {
  const nodes = [
    node('disposable', { state: 'running' }),
    node('refused-worker', { state: 'refused' }),
    node('real-browser-computer', undefined),
    node('offline', { state: 'running' }, false),
  ];
  const sendRpc = vi.fn<TestBrowserProbeDeps['sendRpc']>(async () => probeResult);
  const deps: TestBrowserProbeDeps = {
    nodeControl: {
      registry: { getAllNodes: () => nodes.map((entry) => entry.info) },
      server: {
        isNodeConnected: (id: string) => nodes.find((entry) => entry.info.id === id)?.connected === true,
        getConnectedNodeIds: () => [],
        resetNodeConnection: () => false,
      },
    },
    sendRpc,
  };
  return { deps, sendRpc };
}

describe('probeTestBrowserUnsharedTab (coordinator)', () => {
  it('sends the probe to a worker whose test-owned browser is running, by exact name or id', async () => {
    const { deps, sendRpc } = setup();
    const byName = await probeTestBrowserUnsharedTab(deps, { node: 'Disposable', url: 'https://dev.example.test/wp-login.php', waitMs: 5000 });
    expect(byName).toMatchObject({ nodeId: 'disposable-id', nodeName: 'disposable', tabClosed: true });
    expect(sendRpc).toHaveBeenCalledWith(
      'disposable-id',
      COORDINATOR_TO_NODE.BROWSER_TEST_BROWSER_PROBE,
      { url: 'https://dev.example.test/wp-login.php', waitMs: 5000 },
      expect.any(Number),
    );
    await probeTestBrowserUnsharedTab(deps, { node: 'disposable-id', url: 'https://dev.example.test/' });
    expect(sendRpc).toHaveBeenLastCalledWith('disposable-id', expect.any(String), { url: 'https://dev.example.test/' }, expect.any(Number));
  });

  it('refuses a real browser computer, which has no test-owned browser', async () => {
    const { deps, sendRpc } = setup();
    await expect(probeTestBrowserUnsharedTab(deps, { node: 'real-browser-computer', url: 'https://dev.example.test/' }))
      .rejects.toThrow('no running test-owned browser');
    await expect(probeTestBrowserUnsharedTab(deps, { node: 'refused-worker', url: 'https://dev.example.test/' }))
      .rejects.toThrow('refused');
    expect(sendRpc).not.toHaveBeenCalled();
  });

  it('refuses an unknown node, a partial name and a disconnected node', async () => {
    const { deps, sendRpc } = setup();
    await expect(probeTestBrowserUnsharedTab(deps, { node: 'nobody', url: 'https://dev.example.test/' })).rejects.toThrow('No worker node');
    await expect(probeTestBrowserUnsharedTab(deps, { node: 'dispos', url: 'https://dev.example.test/' })).rejects.toThrow('No worker node');
    await expect(probeTestBrowserUnsharedTab(deps, { node: 'offline', url: 'https://dev.example.test/' })).rejects.toThrow('not connected');
    expect(sendRpc).not.toHaveBeenCalled();
  });

  it('refuses a URL that is not plain http(s) before any call', async () => {
    const { deps, sendRpc } = setup();
    await expect(probeTestBrowserUnsharedTab(deps, { node: 'disposable', url: 'file:///etc/passwd' })).rejects.toThrow();
    await expect(probeTestBrowserUnsharedTab(deps, { node: 'disposable', url: 'https://u:p@dev.example.test/' })).rejects.toThrow();
    expect(sendRpc).not.toHaveBeenCalled();
  });

  it('rejects a worker reply that does not match the contract', async () => {
    const { deps, sendRpc } = setup();
    sendRpc.mockResolvedValueOnce({ origin: 'x', unexpected: true });
    await expect(probeTestBrowserUnsharedTab(deps, { node: 'disposable', url: 'https://dev.example.test/' })).rejects.toThrow();
  });
});
