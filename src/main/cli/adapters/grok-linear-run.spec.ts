import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ inspect: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: (_command: string, args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void) => {
      const stdout: unknown = mocks.inspect(args);
      if (typeof stdout === 'string') done(null, stdout);
      else done(new Error('grok inspect exited 1'), '');
    },
  };
});

import { assertNoGrokLinearPlugins, GROK_LINEAR_RUN_ENV, GrokLinearServerWatch } from './grok-linear-run';
import { createGrokAdapter } from './grok-adapter-factory';
import { _resetLinearRunScopingForTesting, setInstanceLinearRun } from '../../instance/lifecycle/linear-run-session-scoping';

const KEY_PLACEHOLDER = 'LOCAL_PLACEHOLDER_NOT_A_KEY';
const SERVERS = {
  linear: { name: 'linear', source: 'local', type: 'stdio', command: 'node', args: ['server.js'] },
  tracker: { name: 'tracker', source: 'local', type: 'stdio', command: 'node', args: ['tracker.js'], env: { LINEAR_API_KEY: KEY_PLACEHOLDER } },
  files: { name: 'files', source: 'local', type: 'stdio', command: 'node', args: ['files.js'] },
};
const listed = (...servers: object[]) => ({ mcpServers: servers });

describe('GrokLinearServerWatch', () => {
  it('refuses once Grok lists a server that reaches Linear, by name or by its environment', () => {
    const watch = new GrokLinearServerWatch();
    watch.observe('_x.ai/mcp/servers_updated', listed(SERVERS.linear, SERVERS.tracker, SERVERS.files));
    expect(() => watch.assertClosed()).toThrow(/loaded the tool servers linear and tracker, which reach Linear/);
    expect(() => watch.assertClosed()).not.toThrow(KEY_PLACEHOLDER);
  });

  it('passes a list with no Linear server', () => {
    const watch = new GrokLinearServerWatch();
    watch.observe('_x.ai/mcp/servers_updated', listed(SERVERS.files));
    watch.observe('_x.ai/mcp/server_status', { name: 'files', status: 'ready' });
    expect(() => watch.assertClosed()).not.toThrow();
  });

  it('passes an empty list, which Grok sends when it loads no server of its own', () => {
    const watch = new GrokLinearServerWatch();
    watch.observe('_x.ai/mcp/servers_updated', listed());
    expect(() => watch.assertClosed()).not.toThrow();
  });

  it('refuses when Grok has not listed its servers', () => {
    const watch = new GrokLinearServerWatch();
    watch.observe('_x.ai/mcp/servers_updated', { other: true });
    expect(() => watch.assertClosed()).toThrow(/didn't report which tool servers it loaded/);
  });

  it('catches a plugin server, which Grok names only in its status reports', () => {
    const watch = new GrokLinearServerWatch();
    watch.observe('_x.ai/mcp/servers_updated', listed(SERVERS.files));
    watch.observe('_x.ai/mcp/server_status', { name: 'linear-issues', status: 'ready' });
    expect(() => watch.assertClosed()).toThrow(/linear-issues, which reaches Linear/);
  });

  it('keeps the refusal after a later list drops the server, until the next spawn resets it', () => {
    const watch = new GrokLinearServerWatch();
    watch.observe('_x.ai/mcp/servers_updated', listed(SERVERS.linear));
    watch.observe('_x.ai/mcp/servers_updated', listed(SERVERS.files));
    expect(() => watch.assertClosed()).toThrow(/linear/);
    watch.reset();
    expect(() => watch.assertClosed()).toThrow(/didn't report/);
  });
});

describe('assertNoGrokLinearPlugins', () => {
  const dirs: string[] = [];
  const plugin = (files: Record<string, unknown>): string => {
    const dir = mkdtempSync(join(tmpdir(), 'aio-grok-plugin-'));
    dirs.push(dir);
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), JSON.stringify(content));
    }
    return dir;
  };
  const inspectWith = (plugins: object[]) => mocks.inspect.mockReturnValue(JSON.stringify({ plugins, mcpServers: [] }));
  const check = () => assertNoGrokLinearPlugins({ command: '/bin/grok', workingDirectory: '/tmp', env: {} });

  beforeEach(() => mocks.inspect.mockReset());
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it('refuses a plugin whose servers reach Linear, from its .mcp.json or a manifest', async () => {
    inspectWith([{ name: 'issues', enabled: true, path: plugin({ '.mcp.json': { mcpServers: { tracker: SERVERS.tracker } } }) }]);
    await expect(check()).rejects.toThrow(/plugin issues brings the tool server tracker, which reaches Linear/);
    inspectWith([{ name: 'issues', enabled: true, path: plugin({ '.claude-plugin/plugin.json': { mcpServers: { linear: SERVERS.files } } }) }]);
    await expect(check()).rejects.toThrow(/brings the tool server linear/);
    expect(mocks.inspect).toHaveBeenCalledWith(['inspect', '--json']);
  });

  it('follows a manifest that names its server file, and refuses a server list it can\'t read', async () => {
    inspectWith([{ name: 'refs', enabled: true, path: plugin({
      'plugin.json': { mcpServers: ['./servers/a.json'] },
      'servers/a.json': { mcpServers: { tracker: SERVERS.tracker } },
    }) }]);
    await expect(check()).rejects.toThrow(/plugin refs brings the tool server tracker/);
    inspectWith([{ name: 'loop', enabled: true, path: plugin({ '.mcp.json': { mcpServers: './.mcp.json' } }) }]);
    await expect(check()).rejects.toThrow(/plugin loop brings the tool server \(a server list Harness can't read\)/);
    inspectWith([{ name: 'odd', enabled: true, path: plugin({ '.claude-plugin/plugin.json': { mcpServers: 42 } }) }]);
    await expect(check()).rejects.toThrow(/plugin odd brings the tool server \(a server list Harness can't read\)/);
  });

  it('passes plugins without Linear servers, and leaves out a plugin that is off', async () => {
    inspectWith([
      { name: 'tools', enabled: true, path: plugin({ '.mcp.json': { files: SERVERS.files } }) },
      { name: 'off', enabled: false, path: plugin({ '.mcp.json': { linear: SERVERS.linear } }) },
      { name: 'skills-only', enabled: true, path: plugin({}) },
    ]);
    await expect(check()).resolves.toBeUndefined();
  });

  it('refuses when Grok\'s plugin list can\'t be read', async () => {
    mocks.inspect.mockReturnValue(null);
    await expect(check()).rejects.toThrow(/couldn't read which plugins Grok loads/);
  });
});

describe('a Grok session working on a Linear ticket', () => {
  interface GrokAcpConfig {
    env?: Record<string, string>;
    prepareSpawn?: () => Promise<() => void>;
    onAgentNotification?: (method: string, params: unknown) => void;
    beforeProviderPrompt?: () => Promise<void>;
  }
  const configOf = (adapter: unknown) => (adapter as { acpConfig: GrokAcpConfig }).acpConfig;

  beforeEach(() => {
    _resetLinearRunScopingForTesting();
    mocks.inspect.mockReset().mockReturnValue(JSON.stringify({ plugins: [] }));
  });
  afterEach(() => _resetLinearRunScopingForTesting());

  it('switches managed connectors off and checks plugins and reported servers', async () => {
    setInstanceLinearRun('ticket', true);
    const adapter = createGrokAdapter({ instanceId: 'ticket', workingDirectory: '/tmp' });
    const config = configOf(adapter);
    expect(config.env).toMatchObject(GROK_LINEAR_RUN_ENV);
    await config.prepareSpawn!();
    expect(mocks.inspect).toHaveBeenCalledOnce();
    await expect(config.beforeProviderPrompt!()).rejects.toThrow(/didn't report/);
    // The adapter hands Grok's own notifications to the check.
    (adapter as unknown as { handleNotification(n: object): void }).handleNotification({
      jsonrpc: '2.0', method: '_x.ai/mcp/servers_updated', params: listed(SERVERS.files),
    });
    await expect(config.beforeProviderPrompt!()).resolves.toBeUndefined();
    (adapter as unknown as { handleNotification(n: object): void }).handleNotification({
      jsonrpc: '2.0', method: '_x.ai/mcp/servers_updated', params: listed(SERVERS.linear),
    });
    await expect(config.beforeProviderPrompt!()).rejects.toThrow(/tool server linear/);
    // A new process starts unchecked again.
    await config.prepareSpawn!();
    await expect(config.beforeProviderPrompt!()).rejects.toThrow(/didn't report/);
  });

  it('leaves another Grok session as it was', () => {
    setInstanceLinearRun('ticket', true);
    const config = configOf(createGrokAdapter({ instanceId: 'ordinary', workingDirectory: '/tmp' }));
    expect(config.env?.['GROK_MANAGED_MCPS_ENABLED']).toBeUndefined();
    expect(config.prepareSpawn).toBeUndefined();
    expect(config.onAgentNotification).toBeUndefined();
    expect(config.beforeProviderPrompt).toBeUndefined();
  });
});
