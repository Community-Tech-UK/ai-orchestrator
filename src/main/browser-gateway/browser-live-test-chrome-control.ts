/**
 * Live-test copy only: close a fixture tab inside a disposable worker's own test browser, or stop that browser's
 * extension service worker, so a check can prove what the gateway does when Chrome (not the gateway) closed a tab
 * and what survives a real service worker restart.
 *
 * Why not `browser.close_tab` or an extension reload: `close_tab` makes the gateway drop or mark the row itself, and a
 * reload clears `chrome.storage.session`. These two actions act on the browser, through the worker's private
 * DevTools pipe (see worker-test-browser.ts), and leave the gateway's rows to the extension's own reports.
 *
 * Bounds (checked here and again by the worker, which is the authority):
 *  - only a live-test copy of Harness (the caller registers this only then);
 *  - only a connected remote worker node whose own test browser is running (a test browser exists only on a
 *    disposable worker home, never on stable Chrome or a person's profile);
 *  - closing: only a shared tab on that node with a loopback http(s) address (a fixture server), never a real site;
 *  - nothing else: no navigation, no input, no other page, no other extension.
 */

import type { TestBrowserControlParams, TestBrowserControlResult } from '../remote-node/test-browser-control-rpc';
import { TEST_BROWSER_CONTROL_TIMEOUT_MS, TestBrowserControlResultSchema } from '../remote-node/test-browser-control-rpc';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import { COORDINATOR_TO_NODE } from '../remote-node/worker-node-rpc';

export type ChromeControlRefusal =
  | 'target_not_found'
  | 'target_not_on_remote_node'
  | 'node_not_found'
  | 'node_not_connected'
  | 'browser_not_test_owned'
  | 'tab_not_loopback_fixture'
  | 'worker_refused'
  | 'worker_rpc_failed';

export class ChromeControlRefused extends Error {
  constructor(readonly reason: ChromeControlRefusal, readonly detail?: string) {
    super(`chrome_control_refused:${reason}${detail ? `:${detail}` : ''}`);
    this.name = 'ChromeControlRefused';
  }
}

export interface ChromeControlDeps {
  getTab: (profileId: string, targetId: string) => { nodeId?: string; url: string } | undefined;
  getNode: (nodeId: string) => WorkerNodeInfo | undefined;
  sendRpc: (nodeId: string, method: string, params: unknown, timeoutMs: number) => Promise<unknown>;
}

/** What the control reports. Never carries a URL, page text or a secret. */
export type ChromeControlOutcome =
  | { action: 'close-tab'; nodeId: string; closed: true }
  | { action: 'stop-service-worker'; nodeId: string; stopped: true; runningStatus: string };

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const WORKER_REFUSAL = /test_browser_control_refused:([a-z_]+)/;

function isLoopbackFixture(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export class BrowserLiveTestChromeControl {
  constructor(private readonly deps: ChromeControlDeps) {}

  async closeTab(request: { profileId: string; targetId: string }): Promise<ChromeControlOutcome> {
    const tab = this.deps.getTab(request.profileId, request.targetId);
    if (!tab) throw new ChromeControlRefused('target_not_found');
    if (!tab.nodeId) throw new ChromeControlRefused('target_not_on_remote_node');
    const node = this.testOwnedNode(tab.nodeId);
    if (!isLoopbackFixture(tab.url)) throw new ChromeControlRefused('tab_not_loopback_fixture');
    await this.call(node.id, { action: 'close_tab', url: tab.url });
    return { action: 'close-tab', nodeId: node.id, closed: true };
  }

  async stopServiceWorker(request: { nodeId: string }): Promise<ChromeControlOutcome> {
    const node = this.testOwnedNode(request.nodeId);
    const result = await this.call(node.id, { action: 'stop_service_worker' });
    if (result.action !== 'stop_service_worker') throw new ChromeControlRefused('worker_rpc_failed', 'unexpected_result');
    return { action: 'stop-service-worker', nodeId: node.id, stopped: true, runningStatus: result.runningStatus };
  }

  private testOwnedNode(nodeId: string): WorkerNodeInfo {
    const node = this.deps.getNode(nodeId);
    if (!node) throw new ChromeControlRefused('node_not_found');
    if (node.status !== 'connected') throw new ChromeControlRefused('node_not_connected');
    if (node.capabilities.extensionRelay?.testBrowser?.state !== 'running') throw new ChromeControlRefused('browser_not_test_owned');
    return node;
  }

  private async call(nodeId: string, params: TestBrowserControlParams): Promise<TestBrowserControlResult> {
    let raw: unknown;
    try {
      raw = await this.deps.sendRpc(nodeId, COORDINATOR_TO_NODE.BROWSER_TEST_BROWSER_CONTROL, params, TEST_BROWSER_CONTROL_TIMEOUT_MS);
    } catch (error) {
      const refusal = WORKER_REFUSAL.exec(error instanceof Error ? error.message : String(error));
      if (refusal) throw new ChromeControlRefused('worker_refused', refusal[1]);
      throw new ChromeControlRefused('worker_rpc_failed');
    }
    const parsed = TestBrowserControlResultSchema.safeParse(raw);
    if (!parsed.success) throw new ChromeControlRefused('worker_rpc_failed', 'unexpected_result');
    return parsed.data;
  }
}
