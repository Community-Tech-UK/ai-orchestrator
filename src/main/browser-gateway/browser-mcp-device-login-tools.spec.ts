import { describe, expect, it, vi } from 'vitest';
import { createBrowserMcpTools } from './browser-mcp-tools';
import { createStableBrowserMcpTools } from './browser-mcp-stable-tools';

const requests = [
  { name: 'browser.start_device_login', args: { nodeId: 'worker-1', profileId: 'codex-campaign' } },
  { name: 'browser.read_device_login', args: { loginHandle: '00000000-0000-4000-8000-000000000001' } },
  { name: 'browser.cancel_device_login', args: { loginHandle: '00000000-0000-4000-8000-000000000001' } },
  { name: 'browser.fill_device_login', args: {
    loginHandle: '00000000-0000-4000-8000-000000000001', profileId: 'browser-profile', targetId: 'tab-1',
  } },
];

describe('device login MCP discovery', () => {
  it('finds the secure Codex sign-in route by task words', async () => {
    const search = createStableBrowserMcpTools({ call: vi.fn() })
      .find(tool => tool.name === 'browser.tool_search')!;
    await expect(search.handler({ query: 'Codex device login', limit: 10 })).resolves.toMatchObject({
      matches: expect.arrayContaining([
        expect.objectContaining({ name: 'browser.start_device_login' }),
        expect.objectContaining({ name: 'browser.fill_device_login' }),
      ]),
    });
  });

  it.each(requests)('advertises only required public references for $name', ({ name, args }) => {
    const tool = createBrowserMcpTools({ call: vi.fn() }).find(candidate => candidate.name === name);
    expect(tool).toBeDefined();
    expect(tool!.inputSchema['additionalProperties']).toBe(false);
    // Start takes either a native node and profile or a command-line tool's provider, so nothing is required by the
    // schema; the request check rejects a start that mixes them or names neither.
    const start = name === 'browser.start_device_login';
    expect(Object.keys(tool!.inputSchema['properties'] as object)).toEqual(start ? ['provider', ...Object.keys(args)] : Object.keys(args));
    expect(tool!.inputSchema['required']).toEqual(start ? [] : Object.keys(args));
  });

  it('starts a command-line sign-in from a provider name alone, and never advertises a code, command or account', async () => {
    const call = vi.fn().mockResolvedValue({ handle: 'h' });
    const tools = createStableBrowserMcpTools({ call });
    const execute = tools.find(tool => tool.name === 'browser.tool_execute')!;
    await execute.handler({ name: 'browser.start_device_login', arguments: { provider: 'github' } });
    expect(call).toHaveBeenCalledExactlyOnceWith('browser.start_device_login', { provider: 'github' });
    const start = createBrowserMcpTools({ call: vi.fn() }).find(candidate => candidate.name === 'browser.start_device_login')!;
    expect(start.inputSchema['properties']).toMatchObject({ provider: { enum: ['codex', 'copilot', 'github'] } });
    for (const field of ['code', 'command', 'account', 'url']) expect(Object.keys(start.inputSchema['properties'] as object)).not.toContain(field);
  });

  it.each(requests)('describes and dispatches $name through the stable authenticated RPC route', async ({ name, args }) => {
    const view = { loginHandle: '00000000-0000-4000-8000-000000000001', status: 'pending' };
    const call = vi.fn().mockResolvedValue(view);
    const tools = createStableBrowserMcpTools({ call });
    const describeTool = tools.find(tool => tool.name === 'browser.tool_describe')!;
    await expect(describeTool.handler({ name })).resolves.toMatchObject({
      name, invocation: { tool: 'browser.tool_execute', name },
      inputSchema: { additionalProperties: false },
    });
    const execute = tools.find(tool => tool.name === 'browser.tool_execute')!;
    await expect(execute.handler({ name, arguments: args })).resolves.toEqual(view);
    expect(call).toHaveBeenCalledExactlyOnceWith(name, args);
  });
});
