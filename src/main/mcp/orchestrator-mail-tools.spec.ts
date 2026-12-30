import { describe, expect, it, vi } from 'vitest';
import { MAIL_TRIAGE_HARNESS_TOOLS } from '../mail-watch/mail-triage-tools';
import { createMailTools, MAIL_TOOL_NAMES, type MailToolOperations } from './orchestrator-mail-tools';
import { createDeferredOrchestratorTools, ORCHESTRATOR_CORE_TOOL_NAMES } from './orchestrator-mcp-deferral';
import { createStableOrchestratorTools } from './orchestrator-mcp-stable-tools';
import { createOrchestratorToolsForwarderTools } from './orchestrator-tools-mcp-forwarder';
import { OrchestratorToolsRpcServer } from './orchestrator-tools-rpc-server';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }));

const operations = () => ({
  wait: vi.fn(() => ({ state: 'watching' })), status: vi.fn(() => ({})), cancel: vi.fn(() => ({})), matches: vi.fn(() => ({ matches: [] })),
  readMatch: vi.fn(async () => ({})), acknowledge: vi.fn(() => ({ recorded: 0 })),
}) satisfies MailToolOperations;
const request = { mailbox: 'Comtech: Inbox', purpose: 'build', requestKey: 'build-request-1', filters: { reference: 'web-4821' }, waitMinutes: 60 };

describe('email tools for sessions', () => {
  it.each(['stable', 'deferred'])('can be found, described and run in %s mode without being core tools', async (mode) => {
    const call = vi.fn(async () => ({ state: 'watching' }));
    const all = createOrchestratorToolsForwarderTools({ call });
    const tools = mode === 'stable' ? createStableOrchestratorTools(all) : createDeferredOrchestratorTools(all, { onReveal: () => undefined });
    const run = (name: string, args: Record<string, unknown>) => tools.find((tool) => tool.name === name)!.handler(args);
    const { matches } = await run('orchestrator.tool_search', { query: 'wait for an email to arrive' }) as { matches: { name: string }[] };
    expect(matches.slice(0, 3).map((match) => match.name)).toContain('mail_wait');
    expect(JSON.stringify(await run('orchestrator.tool_describe', { name: 'mail_wait' }))).toContain('waitMinutes');
    const execute = tools.find((tool) => tool.name === 'orchestrator.tool_execute') ?? tools.find((tool) => tool.name === 'mail_wait');
    if (execute) {
      await execute.handler(execute.name === 'mail_wait' ? request : { name: 'mail_wait', arguments: request });
      expect(call).toHaveBeenCalledWith('orchestrator_tools.mail_wait', expect.objectContaining({ requestKey: 'build-request-1' }));
    }
    for (const name of MAIL_TOOL_NAMES) expect(ORCHESTRATOR_CORE_TOOL_NAMES).not.toContain(name);
  });

  it('takes the session from the authenticated call, never from the request', async () => {
    const mail = operations();
    const server = new OrchestratorToolsRpcServer({ userDataPath: '/tmp', isKnownLocalInstance: () => true, registerCleanup: () => undefined, mail });
    const send = (payload: Record<string, unknown>) => server.handleRequest({ jsonrpc: '2.0', id: 1, method: 'orchestrator_tools.mail_wait', params: { instanceId: 'caller', payload } });
    expect(await send(request)).toEqual({ state: 'watching' });
    expect(mail.wait).toHaveBeenCalledWith('caller', expect.objectContaining({ requestKey: 'build-request-1' }));
    for (const extra of [{ instanceId: 'other' }, { owner: 'other' }, { route: 'project' }, { purpose: 'support' }, { waitMinutes: 0 }]) {
      await expect(send({ ...request, ...extra })).rejects.toThrow();
    }
    expect(mail.wait).toHaveBeenCalledTimes(1);
  });

  it('gives a session an email started its own matches and nothing else', async () => {
    const mail = operations();
    const server = new OrchestratorToolsRpcServer({ userDataPath: '/tmp', isKnownLocalInstance: () => true, registerCleanup: () => undefined, mail, restrictedTools: () => MAIL_TRIAGE_HARNESS_TOOLS });
    const send = (method: string, payload: Record<string, unknown> = {}) => server.handleRequest({ jsonrpc: '2.0', id: 1, method: `orchestrator_tools.${method}`, params: { instanceId: 'caller', payload } });
    await expect(send('mail_matches')).resolves.toEqual({ matches: [] });
    for (const [method, payload] of [['mail_wait', request], ['create_automation', {}], ['run_on_node', {}], ['connector_call', {}], ['send_session_message', {}]] as const) {
      await expect(send(method, payload)).rejects.toThrow();
    }
    expect(mail.wait).not.toHaveBeenCalled();
  });

  it('is absent when nobody is identified or email watching is not there', () => {
    expect(createMailTools({ mail: operations() })).toEqual([]);
    expect(createMailTools({ instanceId: 'caller' })).toEqual([]);
  });
});
