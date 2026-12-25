/**
 * What the Browser Gateway lets a Plan Queue live-test child do when it was started with `approve_tools` for browser
 * tools (`plan_queue_livetest_child_start`).
 *
 * The grant is enforced here, not by the model or by Claude's own tool list: a granted child may call only the granted
 * methods, the read tools every Claude session already has, and the tool-list housekeeping the MCP forwarder does for
 * itself. Every request that reaches a page must name one of the test computers (`windows-pc`, `ct-test-mac`), either as
 * the computer to open or list on, or as a tab that is on one. It never reaches this Mac's own browser, an unnamed
 * computer (which the router would choose for it) or any other worker. The gateway's own approvals, credential rules and
 * action policy still apply to what passes.
 *
 * A named computer is passed on as the node id approved here, never as the name: the router gives this computer's own
 * name priority and discovery looks a name up among every paired worker, so either could otherwise pick another one.
 *
 * Electron-free apart from the registry defaults, so it can be tested with plain stand-ins.
 */
import type { BrowserTarget } from '@contracts/types/browser';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import { getWorkerNodeRegistry } from '../remote-node/worker-node-registry';
import { getInstanceLivetestBrowserTools } from '../instance/lifecycle/livetest-child-browser-tools-scoping';
import {
  LIVETEST_CHILD_BROWSER_COMPUTERS, type LivetestChildBrowserTool,
} from '../mcp/livetest-child-tool-approval';
import { getBrowserTargetRegistry } from './browser-target-registry';

export interface LivetestChildBrowserScopeDeps {
  /** The browser tools a session was started with an approval for; none for every ordinary session. */
  getGrant: (instanceId: string) => readonly LivetestChildBrowserTool[];
  getConnectedNodes: () => WorkerNodeInfo[];
  listTargets: () => BrowserTarget[];
}

const defaultDeps: LivetestChildBrowserScopeDeps = {
  getGrant: getInstanceLivetestBrowserTools,
  getConnectedNodes: () => getWorkerNodeRegistry().getSharedNodes(),
  listTargets: () => getBrowserTargetRegistry().listTargets(),
};

/** Methods that choose a computer (the others act on a tab, which already lives on one). */
const COMPUTER_CHOOSING_METHODS: ReadonlySet<string> = new Set(['browser.find_or_open', 'browser.list_targets']);
/** Reads every Claude session already may call, kept for a granted child so the grant does not take them away. */
const READ_METHODS: ReadonlySet<string> = new Set(['browser.health', 'browser.get_audit_log', 'browser.snapshot', 'browser.screenshot']);
/** Methods that name no computer or tab and change nothing a page can see. */
const NO_PAGE_METHODS: ReadonlySet<string> = new Set(['browser.health', 'browser.get_audit_log']);
/** The forwarder's own tool-list bookkeeping. */
const HOUSEKEEPING_METHODS: ReadonlySet<string> = new Set(['browser.tool_reveal_get', 'browser.tool_reveal_record', 'browser.report_tool_surface']);

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function refuse(reason: string): never {
  throw new Error(`browser_livetest_child_scope: ${reason}`);
}

function computerList(): string {
  return LIVETEST_CHILD_BROWSER_COMPUTERS.join(' or ');
}

/** True when this connected computer is one of the test computers the child may use. */
function isTestComputer(node: WorkerNodeInfo | undefined): node is WorkerNodeInfo {
  if (!node || typeof node.name !== 'string') return false;
  const name = normalize(node.name);
  return LIVETEST_CHILD_BROWSER_COMPUTERS.some((computer) => normalize(computer) === name);
}

function stringField(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** The connected test computer a discovery request names, or a refusal. Nothing implicit, nothing local. */
function namedTestComputer(payload: Record<string, unknown>, nodes: WorkerNodeInfo[]): WorkerNodeInfo {
  for (const key of ['computer', 'nodeId']) {
    if (key in payload && payload[key] !== undefined && stringField(payload, key) === undefined) refuse(`${key} must be a name.`);
  }
  const computer = stringField(payload, 'computer');
  const nodeId = stringField(payload, 'nodeId');
  if (!computer && !nodeId) refuse(`name the computer (computer: "${LIVETEST_CHILD_BROWSER_COMPUTERS[0]}" or "${LIVETEST_CHILD_BROWSER_COMPUTERS[1]}"); this session may use only ${computerList()}.`);
  const byName = computer ? nodes.filter((node) => typeof node.name === 'string' && normalize(node.name) === normalize(computer)) : undefined;
  const byId = nodeId ? nodes.find((node) => node.id === nodeId) : undefined;
  if (byName && byName.length > 1) refuse(`"${computer}" matches more than one connected computer; name it by nodeId.`);
  const named = byName?.[0];
  if (computer && byId && named?.id !== byId.id) refuse('computer and nodeId name different computers.');
  const node = byId ?? named;
  if (!isTestComputer(node)) refuse(`this session may use only ${computerList()}, and it must be connected.`);
  return node;
}

/** The tab a request acts on, looked up by profile and tab as the gateway does, must be on a connected test computer. */
function assertTabOnTestComputer(payload: Record<string, unknown>, deps: LivetestChildBrowserScopeDeps, nodes: WorkerNodeInfo[]): void {
  const profileId = stringField(payload, 'profileId');
  const targetId = stringField(payload, 'targetId');
  if (!profileId || !targetId) refuse(`name the tab (profileId and targetId) from browser.find_or_open or browser.list_targets on ${computerList()}.`);
  const target = deps.listTargets().find((candidate) => candidate.profileId === profileId && candidate.id === targetId);
  if (!target?.nodeId) refuse(`that tab is not on ${computerList()}.`);
  if (!isTestComputer(nodes.find((node) => node.id === target.nodeId))) refuse(`that tab is not on ${computerList()}.`);
}

/**
 * The gateway's door: a session with no grant passes untouched; a granted child is held to
 * `scopeLivetestChildBrowserRequest`. Returns the payload the gateway must go on with.
 */
export function enforceLivetestChildBrowserScope(
  instanceId: string,
  method: string,
  payload: Record<string, unknown>,
  deps: LivetestChildBrowserScopeDeps = defaultDeps,
): Record<string, unknown> {
  const granted = deps.getGrant(instanceId);
  return granted.length > 0 ? scopeLivetestChildBrowserRequest(method, payload, granted, deps) : payload;
}

/**
 * Throws when a child granted `granted` may not make this request. For one it may, returns the payload to carry out: a
 * named computer is replaced by the node id approved, and everything else is left as sent.
 */
export function scopeLivetestChildBrowserRequest(
  method: string,
  payload: Record<string, unknown>,
  granted: readonly LivetestChildBrowserTool[],
  deps: LivetestChildBrowserScopeDeps = defaultDeps,
): Record<string, unknown> {
  if (HOUSEKEEPING_METHODS.has(method)) return payload;
  const allowedMethod = (granted as readonly string[]).includes(method) || READ_METHODS.has(method);
  if (!allowedMethod) refuse(`this session was given only ${granted.join(', ')}, so ${method} is not available to it.`);
  if (NO_PAGE_METHODS.has(method)) return payload;
  const nodes = deps.getConnectedNodes();
  if (!COMPUTER_CHOOSING_METHODS.has(method)) {
    assertTabOnTestComputer(payload, deps, nodes);
    return payload;
  }
  const bound: Record<string, unknown> = { ...payload, nodeId: namedTestComputer(payload, nodes).id };
  delete bound['computer'];
  return bound;
}
