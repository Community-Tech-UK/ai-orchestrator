/**
 * The Browser Gateway's own door for a live-test child started with browser tools: only the grant, only the test
 * computers, and refused before the router can choose a computer. Every other session is untouched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const registry = vi.hoisted(() => ({
  nodes: [] as Array<{ id: string; name: string; capabilities?: object }>,
  targets: [] as Array<{ id: string; profileId: string; nodeId?: string }>,
}));
vi.mock('../remote-node/worker-node-registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('../remote-node/worker-node-registry')>(),
  getWorkerNodeRegistry: () => ({
    getSharedNodes: () => registry.nodes,
    getAllNodes: () => registry.nodes,
    getNode: (id: string) => registry.nodes.find((node) => node.id === id),
  }),
}));
vi.mock('./browser-target-registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('./browser-target-registry')>(),
  getBrowserTargetRegistry: () => ({ listTargets: () => registry.targets }),
}));

import { BrowserComputerBalancer } from './browser-computer-balancer';
import { resolveBrowserComputerTarget } from './browser-computer-target';
import { BrowserGatewayRpcServer } from './browser-gateway-rpc-server';
import { makeService, makeTarget } from './browser-gateway-service.test-helpers';
import { routeBrowserGatewayRequest, type BrowserRemoteOffloadPolicyDeps } from './browser-remote-offload-policy';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import {
  _resetLivetestBrowserToolsScopingForTesting, setInstanceLivetestBrowserTools,
} from '../instance/lifecycle/livetest-child-browser-tools-scoping';
import { LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY, type LivetestChildBrowserTool } from '../mcp/livetest-child-tool-approval';

const CHILD = 'child-1';
const GRANT: readonly LivetestChildBrowserTool[] = ['browser.find_or_open', 'browser.list_targets', 'browser.query_elements', 'browser.request_credential_access', 'browser.fill_credential'];

function build(
  routeBrowserRequest = vi.fn((_method: string, payload: Record<string, unknown>, _instanceId?: string) => payload),
) {
  const service = {
    findOrOpen: vi.fn().mockResolvedValue({ decision: 'allowed' }),
    listTargets: vi.fn().mockResolvedValue({ decision: 'allowed', data: [] }),
    fillCredential: vi.fn().mockResolvedValue({ decision: 'allowed' }),
    evaluate: vi.fn().mockResolvedValue({ decision: 'allowed' }),
    queryElements: vi.fn().mockResolvedValue({ decision: 'allowed' }),
  };
  const server = new BrowserGatewayRpcServer({
    service, userDataPath: '/tmp', isKnownLocalInstance: () => true, registerCleanup: vi.fn(), routeBrowserRequest,
  });
  const call = (instanceId: string, method: string, payload: Record<string, unknown>) =>
    server.handleRequest({ jsonrpc: '2.0', id: 1, method, params: { instanceId, provider: 'claude', payload } });
  return { service, routeBrowserRequest, call };
}

afterEach(() => _resetLivetestBrowserToolsScopingForTesting());

describe('BrowserGatewayRpcServer with a live-test child grant', () => {
  beforeEach(() => {
    setInstanceLivetestBrowserTools(CHILD, { [LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY]: GRANT });
    registry.nodes = [{ id: 'n-pc', name: 'windows-pc' }, { id: 'n-mac', name: 'ct-test-mac' }, { id: 'n-other', name: 'noah-laptop' }];
    registry.targets = [{ id: 't-pc', profileId: 'p-t-pc', nodeId: 'n-pc' }, { id: 't-other', profileId: 'p-t-other', nodeId: 'n-other' }, { id: 't-local', profileId: 'p-t-local' }];
  });

  it('lets the child open a site on windows-pc and passes the request on to the gateway', async () => {
    const { call, service, routeBrowserRequest } = build();
    await expect(call(CHILD, 'browser.find_or_open', { url: 'https://example.test/login', computer: 'windows-pc' })).resolves.toEqual({ decision: 'allowed' });
    expect(routeBrowserRequest).toHaveBeenCalled();
    expect(service.findOrOpen).toHaveBeenCalledWith(expect.objectContaining({ instanceId: CHILD, nodeId: 'n-pc' }));
  });

  it.each([
    ['this Mac by name', { computer: 'local' }],
    ['no computer, which the router would fill in', {}],
    ['another worker', { computer: 'noah-laptop' }],
  ])('refuses an open on %s before routing or the gateway sees it', async (_name, payload) => {
    const { call, service, routeBrowserRequest } = build();
    await expect(call(CHILD, 'browser.find_or_open', { url: 'https://example.test/login', ...payload })).rejects.toThrow(/browser_livetest_child_scope/);
    expect(routeBrowserRequest).not.toHaveBeenCalled();
    expect(service.findOrOpen).not.toHaveBeenCalled();
  });

  it('refuses a method outside the grant, even on a test computer tab', async () => {
    const { call, service } = build();
    await expect(call(CHILD, 'browser.evaluate', { profileId: 'p-t-pc', targetId: 't-pc', expression: '1' })).rejects.toThrow(/not available to it/);
    expect(service.evaluate).not.toHaveBeenCalled();
  });

  it('refuses a granted method on a tab that is not on a test computer', async () => {
    const { call, service } = build();
    await expect(call(CHILD, 'browser.query_elements', { profileId: 'p-t-other', targetId: 't-other' })).rejects.toThrow(/not on windows-pc or ct-test-mac/);
    await expect(call(CHILD, 'browser.query_elements', { profileId: 'p-t-local', targetId: 't-local' })).rejects.toThrow(/not on windows-pc or ct-test-mac/);
    expect(service.queryElements).not.toHaveBeenCalled();
  });

  it('refuses a test computer tab named with another profile, which the gateway would look up instead', async () => {
    const { call, service } = build();
    await expect(call(CHILD, 'browser.query_elements', { profileId: 'p-t-local', targetId: 't-pc' })).rejects.toThrow(/browser_livetest_child_scope/);
    expect(service.queryElements).not.toHaveBeenCalled();
  });

  // The real router gives this computer's own name priority over a worker's, and the gateway's discovery looks a name up
  // among every paired worker, including one kept for a phone-app member. Neither may change which computer was approved.
  describe.each([
    ['remote offload on', { enabled: true, autoOffloadBrowser: true }],
    ['remote offload off', { enabled: false, autoOffloadBrowser: false }],
  ])('through the real router with %s and overlapping computer names', (_name, config) => {
    const testPc = { id: 'n-pc', name: 'windows-pc', capabilities: { platform: 'win32', hasBrowserMcp: true } } as unknown as WorkerNodeInfo;
    const reservedTwin = { ...testPc, id: 'n-reserved' };
    const routerDeps: BrowserRemoteOffloadPolicyDeps = {
      getConfig: () => config,
      getConnectedNodes: () => [testPc],
      getLocalComputer: () => ({ id: 'local', name: 'windows-pc', capabilities: { platform: 'darwin', hasBrowserMcp: true } }),
      getKnownBrowserComputers: () => [],
      listTargets: () => [],
      getProfile: () => null,
      getComputerChoices: () => [],
      balancer: new BrowserComputerBalancer(),
      now: () => 0,
    };

    it.each([
      ['browser.find_or_open', 'findOrOpen', { url: 'https://example.test/login', computer: 'windows-pc' }],
      ['browser.list_targets', 'listTargets', { computer: 'windows-pc' }],
    ] as const)('sends %s to the approved worker and nowhere else', async (method, operation, payload) => {
      registry.nodes = [testPc];
      const { call, service } = build(vi.fn((m: string, p: Record<string, unknown>, instanceId = '') => routeBrowserGatewayRequest(m, p, instanceId, routerDeps)));

      await call(CHILD, method, payload);

      const received = service[operation].mock.calls[0]![0] as { computer?: string; nodeId?: string };
      // What the gateway's discovery then does with what it was given.
      expect(resolveBrowserComputerTarget(received, { connectedNodes: [reservedTwin, testPc], localComputerName: 'windows-pc' }))
        .toMatchObject({ ok: true, target: { nodeId: 'n-pc', localOnly: false } });
    });
  });

  // The listing itself, not a stand-in: a profile named beside the computer must not send the gateway to this Mac's own
  // managed browser, which re-reads and keeps awake every page it lists.
  describe('through the real gateway listing', () => {
    function buildReal() {
      registry.nodes = [{ id: 'n-pc', name: 'windows-pc', capabilities: {} }];
      const { service, driver } = makeService({ targets: [makeTarget()] });
      const server = new BrowserGatewayRpcServer({
        service, userDataPath: '/tmp', isKnownLocalInstance: () => true, registerCleanup: vi.fn(),
        routeBrowserRequest: (_method, payload) => payload,
      });
      const list = (instanceId: string, payload: Record<string, unknown>) => server.handleRequest(
        { jsonrpc: '2.0', id: 1, method: 'browser.list_targets', params: { instanceId, provider: 'claude', payload } });
      return { driver, list };
    }

    it('never asks this Mac\'s managed browser for a child, whatever profile it names', async () => {
      const { driver, list } = buildReal();

      await expect(list(CHILD, { computer: 'windows-pc', profileId: 'profile-1' })).resolves.toMatchObject({ decision: 'allowed', data: [] });

      expect(driver.listTargets).not.toHaveBeenCalled();
    });

    it('still reads the managed browser for a listing that is not pinned to another computer', async () => {
      const { driver, list } = buildReal();

      await expect(list('ordinary-session', { profileId: 'profile-1' })).resolves.toMatchObject({
        decision: 'allowed', data: [expect.objectContaining({ targetId: 'target-1' })],
      });

      expect(driver.listTargets).toHaveBeenCalledWith('profile-1');
    });
  });

  it('refuses everything once the test computers are not connected', async () => {
    registry.nodes = [];
    const { call, service } = build();
    await expect(call(CHILD, 'browser.find_or_open', { url: 'https://example.test', computer: 'windows-pc' })).rejects.toThrow(/browser_livetest_child_scope/);
    expect(service.findOrOpen).not.toHaveBeenCalled();
  });

  it('leaves every other session as it was: no grant, no extra rule', async () => {
    const { call, service } = build();
    await expect(call('ordinary-session', 'browser.find_or_open', { url: 'https://example.test', computer: 'local' })).resolves.toEqual({ decision: 'allowed' });
    await expect(call('ordinary-session', 'browser.evaluate', { targetId: 't-local', profileId: 'p', expression: '1' })).resolves.toBeDefined();
    expect(service.findOrOpen).toHaveBeenCalledTimes(1);
  });
});
