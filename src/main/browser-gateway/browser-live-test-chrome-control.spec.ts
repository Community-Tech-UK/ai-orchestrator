import { describe, expect, it, vi } from 'vitest';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import { BrowserLiveTestChromeControl, ChromeControlRefused, LIVE_TEST_STAND_IN_VALUE } from './browser-live-test-chrome-control';

const TAB = { nodeId: 'n1', url: 'http://127.0.0.1:8123/fixture' };

function node(overrides: Partial<WorkerNodeInfo> & { testBrowser?: 'running' | 'stopped' | 'none' } = {}): WorkerNodeInfo {
  const { testBrowser = 'running', ...rest } = overrides;
  return {
    id: 'n1',
    name: 'ct-test-mac',
    status: 'connected',
    activeInstances: 0,
    capabilities: {
      extensionRelay: { enabled: true, running: true, ...(testBrowser === 'none' ? {} : { testBrowser: { state: testBrowser } }) },
    },
    ...rest,
  } as WorkerNodeInfo;
}

type FillStandIn = (profileId: string, targetId: string, selector: string, value: string, assertOrigin: (origin: string) => void) => Promise<void>;

function make(options: { tab?: { nodeId?: string; url: string } | undefined; node?: WorkerNodeInfo | undefined; rpc?: (...args: unknown[]) => Promise<unknown>; fill?: FillStandIn } = {}) {
  const sendRpc = vi.fn(options.rpc ?? (async () => ({ action: 'close_tab', closed: true })));
  const hasTab = 'tab' in options;
  const hasNode = 'node' in options;
  const fillStandIn = vi.fn(options.fill ?? (async (_p: string, _t: string, _s: string, _v: string, assertOrigin: (origin: string) => void) => { assertOrigin('http://127.0.0.1:8123'); }));
  const control = new BrowserLiveTestChromeControl({
    getTab: () => (hasTab ? options.tab : TAB),
    getNode: () => (hasNode ? options.node : node()),
    sendRpc: sendRpc as never,
    fillStandIn,
  });
  return { control, sendRpc, fillStandIn };
}

const closeRequest = { profileId: 'p', targetId: 't' };

describe('BrowserLiveTestChromeControl.closeTab', () => {
  it('sends the tab\'s own address to the worker that owns the test browser, and reports no address back', async () => {
    const { control, sendRpc } = make();
    const outcome = await control.closeTab(closeRequest);
    expect(outcome).toEqual({ action: 'close-tab', nodeId: 'n1', closed: true });
    expect(sendRpc).toHaveBeenCalledWith('n1', 'browser.testBrowser.control', { action: 'close_tab', url: TAB.url }, expect.any(Number));
    expect(JSON.stringify(outcome)).not.toContain('127.0.0.1');
  });

  it.each([
    ['an unknown tab', { tab: undefined }, 'target_not_found'],
    ['a tab with no remote node (this Mac\'s own browser)', { tab: { url: TAB.url } }, 'target_not_on_remote_node'],
    ['a node the registry no longer has', { node: undefined }, 'node_not_found'],
    ['a node that is not connected', { node: node({ status: 'disconnected' }) }, 'node_not_connected'],
    ['a node with no test browser (a person\'s own Chrome)', { node: node({ testBrowser: 'none' }) }, 'browser_not_test_owned'],
    ['a node whose test browser stopped (stale ownership)', { node: node({ testBrowser: 'stopped' }) }, 'browser_not_test_owned'],
    ['a real site', { tab: { nodeId: 'n1', url: 'https://portal.example.com/login' } }, 'tab_not_loopback_fixture'],
    ['a loopback lookalike host', { tab: { nodeId: 'n1', url: 'http://127.0.0.1.evil.example/' } }, 'tab_not_loopback_fixture'],
    ['a non-web address', { tab: { nodeId: 'n1', url: 'file:///etc/passwd' } }, 'tab_not_loopback_fixture'],
    ['an unparseable address', { tab: { nodeId: 'n1', url: 'nonsense' } }, 'tab_not_loopback_fixture'],
  ])('refuses %s and sends nothing', async (_name, options, reason) => {
    const { control, sendRpc } = make(options as never);
    await expect(control.closeTab(closeRequest)).rejects.toMatchObject({ reason });
    expect(sendRpc).not.toHaveBeenCalled();
  });

  it('accepts localhost and IPv6 loopback fixtures', async () => {
    for (const url of ['http://localhost:3000/a', 'https://[::1]:9/b']) {
      const { control } = make({ tab: { nodeId: 'n1', url } });
      await expect(control.closeTab(closeRequest)).resolves.toMatchObject({ closed: true });
    }
  });

  it('passes the worker\'s own refusal through by code', async () => {
    const { control } = make({ rpc: async () => { throw new Error('browser.testBrowser.control failed: test_browser_control_refused:test_browser_page_ambiguous'); } });
    await expect(control.closeTab(closeRequest)).rejects.toMatchObject({ reason: 'worker_refused', detail: 'test_browser_page_ambiguous' });
  });

  it('reports any other failure without its text', async () => {
    const { control } = make({ rpc: async () => { throw new Error('RPC timeout after 20000ms: secret-looking text'); } });
    const error = await control.closeTab(closeRequest).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChromeControlRefused);
    expect(error).toMatchObject({ reason: 'worker_rpc_failed' });
    expect((error as Error).message).not.toContain('secret-looking');
  });

  it('refuses a worker result that does not match the contract', async () => {
    const { control } = make({ rpc: async () => ({ action: 'close_tab', closed: false }) });
    await expect(control.closeTab(closeRequest)).rejects.toMatchObject({ reason: 'worker_rpc_failed' });
  });
});

describe('BrowserLiveTestChromeControl.stopServiceWorker', () => {
  const stopped = { action: 'stop_service_worker', stopped: true, runningStatus: 'stopped' };

  it('stops the worker of a node that owns a running test browser', async () => {
    const { control, sendRpc } = make({ rpc: async () => stopped });
    await expect(control.stopServiceWorker({ nodeId: 'n1' })).resolves.toEqual({ action: 'stop-service-worker', nodeId: 'n1', stopped: true, runningStatus: 'stopped' });
    expect(sendRpc).toHaveBeenCalledWith('n1', 'browser.testBrowser.control', { action: 'stop_service_worker' }, expect.any(Number));
  });

  it.each([
    ['an unknown node', { node: undefined }, 'node_not_found'],
    ['a disconnected node', { node: node({ status: 'degraded' }) }, 'node_not_connected'],
    ['a node with no test browser', { node: node({ testBrowser: 'none' }) }, 'browser_not_test_owned'],
    ['a node whose test browser is not running', { node: node({ testBrowser: 'stopped' }) }, 'browser_not_test_owned'],
  ])('refuses %s and sends nothing', async (_name, options, reason) => {
    const { control, sendRpc } = make(options as never);
    await expect(control.stopServiceWorker({ nodeId: 'n1' })).rejects.toMatchObject({ reason });
    expect(sendRpc).not.toHaveBeenCalled();
  });

  it('refuses a close result returned for a stop', async () => {
    const { control } = make();
    await expect(control.stopServiceWorker({ nodeId: 'n1' })).rejects.toMatchObject({ reason: 'worker_rpc_failed' });
  });
});

describe('BrowserLiveTestChromeControl.standInFill', () => {
  const request = { profileId: 'p', targetId: 't', selector: '#password' };

  it('writes the fixed stand-in into the named field of a fixture tab and reports no value or address', async () => {
    const { control, fillStandIn, sendRpc } = make();
    const outcome = await control.standInFill(request);
    expect(outcome).toEqual({ action: 'stand-in-fill', nodeId: 'n1', filled: true });
    expect(fillStandIn).toHaveBeenCalledWith('p', 't', '#password', LIVE_TEST_STAND_IN_VALUE, expect.any(Function));
    expect(sendRpc).not.toHaveBeenCalled();
    expect(JSON.stringify(outcome)).not.toContain(LIVE_TEST_STAND_IN_VALUE);
    expect(JSON.stringify(outcome)).not.toContain('127.0.0.1');
  });

  it('always writes the constant: the request has no value to choose', async () => {
    const { control, fillStandIn } = make();
    await control.standInFill({ ...request, value: 'hunter2' } as never);
    expect(fillStandIn.mock.calls[0]?.[3]).toBe(LIVE_TEST_STAND_IN_VALUE);
  });

  it.each([
    ['an unknown tab', { tab: undefined }, 'target_not_found'],
    ['a tab with no remote node', { tab: { url: TAB.url } }, 'target_not_on_remote_node'],
    ['a node the registry no longer has', { node: undefined }, 'node_not_found'],
    ['a node that is not connected', { node: node({ status: 'disconnected' }) }, 'node_not_connected'],
    ['a node with no test browser (a person\'s own Chrome)', { node: node({ testBrowser: 'none' }) }, 'browser_not_test_owned'],
    ['a node whose test browser stopped', { node: node({ testBrowser: 'stopped' }) }, 'browser_not_test_owned'],
    ['a real site', { tab: { nodeId: 'n1', url: 'https://portal.example.com/login' } }, 'tab_not_loopback_fixture'],
    ['a loopback lookalike host', { tab: { nodeId: 'n1', url: 'http://127.0.0.1.evil.example/' } }, 'tab_not_loopback_fixture'],
  ])('refuses %s and types nothing', async (_name, options, reason) => {
    const { control, fillStandIn } = make(options as never);
    await expect(control.standInFill(request)).rejects.toMatchObject({ reason });
    expect(fillStandIn).not.toHaveBeenCalled();
  });

  it('refuses when the live page origin is no longer loopback (the tab navigated after it was listed)', async () => {
    const { control } = make({ fill: async (_p, _t, _s, _v, assertOrigin) => { assertOrigin('https://portal.example.com'); } });
    await expect(control.standInFill(request)).rejects.toMatchObject({ reason: 'tab_not_loopback_fixture', detail: 'live_origin' });
  });

  it('refuses a field whose frame is on another site, even when the page itself is a loopback fixture', async () => {
    const { control } = make({ fill: async (_p, _t, _s, _v, assertOrigin) => { assertOrigin('http://127.0.0.1:8123'); assertOrigin('https://login.example.com'); } });
    await expect(control.standInFill(request)).rejects.toMatchObject({ reason: 'tab_not_loopback_fixture', detail: 'live_origin' });
  });

  it('accepts a field in a frame served from a second loopback origin', async () => {
    const { control } = make({ fill: async (_p, _t, _s, _v, assertOrigin) => { assertOrigin('http://localhost:8123'); assertOrigin('http://127.0.0.1:8124'); } });
    await expect(control.standInFill(request)).resolves.toEqual({ action: 'stand-in-fill', nodeId: 'n1', filled: true });
  });

  it('maps an extension that cannot do the secure write to fill_unavailable', async () => {
    const { control } = make({ fill: async () => { throw new Error('shared_tab_secure_credential_fill_unavailable'); } });
    await expect(control.standInFill(request)).rejects.toMatchObject({ reason: 'fill_unavailable' });
  });

  it('passes only a fixed snake_case failure code through and drops any other text', async () => {
    const coded = make({ fill: async () => { throw new Error('credential_origin_mismatch'); } });
    await expect(coded.control.standInFill(request)).rejects.toMatchObject({ reason: 'fill_failed', detail: 'credential_origin_mismatch' });
    const noisy = make({ fill: async () => { throw new Error('Could not type into "#password": page text leaked'); } });
    const error = await noisy.control.standInFill(request).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'fill_failed' });
    expect((error as Error).message).toBe('chrome_control_refused:fill_failed');
  });
});
