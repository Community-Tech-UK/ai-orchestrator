import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import {
  TEST_BROWSER_PROBE_RPC_TIMEOUT_MS,
  TestBrowserProbeParamsSchema,
  TestBrowserProbeResultSchema,
  type TestBrowserProbeResult,
} from './test-browser-probe-rpc';
import type { WorkerNodeConnectionControlDeps } from './worker-node-connection-control';
import { COORDINATOR_TO_NODE } from './worker-node-rpc';

export interface TestBrowserProbeDeps {
  nodeControl: WorkerNodeConnectionControlDeps;
  /** One service RPC to a node; the worker re-validates everything it is sent. */
  sendRpc: (nodeId: string, method: string, params: unknown, timeoutMs: number) => Promise<unknown>;
}

export type TestBrowserProbeToolResult = TestBrowserProbeResult & { nodeId: string; nodeName: string };

/**
 * Exact name or id only. The node must report a RUNNING test-owned browser: that browser exists only on a disposable
 * worker (non-default home), so a real browser computer's shared Chrome is never a target of this probe.
 */
function resolveTestBrowserNode(deps: TestBrowserProbeDeps, requested: string): WorkerNodeInfo {
  const want = requested.trim().toLowerCase();
  const node = deps.nodeControl.registry.getAllNodes().find(
    (candidate) => candidate.id.toLowerCase() === want || candidate.name?.toLowerCase() === want,
  );
  if (!node) {
    throw new Error(`No worker node with name or id "${requested}"; call list_remote_nodes for exact names.`);
  }
  if (!deps.nodeControl.server.isNodeConnected(node.id)) {
    throw new Error(`Node is not connected: ${node.name}`);
  }
  const state = node.capabilities.extensionRelay?.testBrowser?.state;
  if (state !== 'running') {
    throw new Error(
      `${node.name} has no running test-owned browser (extensionRelay.testBrowser is ${state ?? 'absent'} in list_remote_nodes); `
      + 'this probe never touches a real browser computer\'s Chrome',
    );
  }
  return node;
}

export async function probeTestBrowserUnsharedTab(
  deps: TestBrowserProbeDeps,
  args: { node: string; url: string; waitMs?: number },
): Promise<TestBrowserProbeToolResult> {
  const node = resolveTestBrowserNode(deps, args.node);
  const params = TestBrowserProbeParamsSchema.parse({ url: args.url, ...(args.waitMs !== undefined ? { waitMs: args.waitMs } : {}) });
  const result = TestBrowserProbeResultSchema.parse(
    await deps.sendRpc(node.id, COORDINATOR_TO_NODE.BROWSER_TEST_BROWSER_PROBE, params, TEST_BROWSER_PROBE_RPC_TIMEOUT_MS),
  );
  return { nodeId: node.id, nodeName: node.name, ...result };
}
