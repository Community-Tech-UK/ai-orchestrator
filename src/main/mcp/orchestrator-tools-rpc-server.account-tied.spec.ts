/** A session marked as an account-tied job gets no Harness tools at all (spare-usage plan, Step 3). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));
vi.mock('../db/better-sqlite3-driver', () => ({
  defaultDriverFactory: vi.fn(() => { throw new Error('better-sqlite3 should not be touched when toolFactory is injected'); }),
}));
vi.mock('../operator/operator-schema', () => ({ createOperatorTables: vi.fn() }));
vi.mock('../operator/operator-database', () => ({ defaultOperatorDbPath: () => '/tmp/never-opened.db' }));

import { OrchestratorToolsRpcServer, _resetOrchestratorToolsRpcServerForTesting } from './orchestrator-tools-rpc-server';
import type { McpServerToolDefinition } from './mcp-server-tools';

const ORDINARY = 'instance-ordinary';
const TIED = 'instance-tied';
const FENCE = 'This job cannot use Harness tools.';

const METHODS = [
  ['a loop start', 'orchestrator_tools.loop.resume'],
  ['a Plan Queue start', 'orchestrator_tools.plan_queue_start'],
  ['run_on_node', 'orchestrator_tools.run_on_node'],
  ['send_session_message', 'orchestrator_tools.send_session_message'],
  ['postpone_automation', 'orchestrator_tools.postpone_automation'],
  ['a settings change', 'orchestrator_tools.set_setting'],
  ['a settings proposal', 'orchestrator_tools.settings.propose'],
  ['a read-only tool (list_automations)', 'orchestrator_tools.list_automations'],
  ['connectors.before_tool_call', 'connectors.before_tool_call'],
] as const;

function makeServer() {
  const toolHandler = vi.fn(async (args: unknown) => ({ echoed: args }));
  const tools: McpServerToolDefinition[] = [{ name: 'git_batch_pull', description: 'test tool', inputSchema: { type: 'object' }, handler: toolHandler }];
  const server = new OrchestratorToolsRpcServer({
    userDataPath: fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rpc-tied-')),
    isKnownLocalInstance: id => id === ORDINARY || id === TIED,
    isAccountTiedInstance: id => id === TIED,
    toolFactory: () => tools,
    registerCleanup: () => undefined,
  });
  const request = (instanceId: string, method: string, payload: Record<string, unknown> = {}) => server.handleRequest({ jsonrpc: '2.0', id: 1, method, params: { instanceId, payload } } as never);
  return { request, toolHandler };
}

async function outcome(call: Promise<unknown>): Promise<string> {
  return call.then(() => 'ok', (error: unknown) => (error instanceof Error ? error.message : String(error)));
}

describe('the Harness tools server and a session marked as an account-tied job', () => {
  afterEach(() => { _resetOrchestratorToolsRpcServerForTesting(); });

  it.each(METHODS)('refuses %s, by name, before anything runs', async (_label, method) => {
    const { request, toolHandler } = makeServer();
    expect(await outcome(request(TIED, method))).toBe(FENCE);
    expect(toolHandler).not.toHaveBeenCalled();
  });

  it('refuses a method it does not know too: there is no allow-list to keep in step with new tools', async () => {
    const { request } = makeServer();
    expect(await outcome(request(TIED, 'orchestrator_tools.some_future_tool'))).toBe(FENCE);
  });

  it.each(METHODS)('does not refuse %s for an ordinary session (it fails or works for its own reasons)', async (_label, method) => {
    const { request } = makeServer();
    expect(await outcome(request(ORDINARY, method))).not.toBe(FENCE);
  });

  it('still runs a tool for an ordinary session', async () => {
    const { request, toolHandler } = makeServer();
    await expect(request(ORDINARY, 'orchestrator_tools.git_batch_pull', { root: '/repo' })).resolves.toEqual({ echoed: { root: '/repo' } });
    expect(toolHandler).toHaveBeenCalledOnce();
  });
});
