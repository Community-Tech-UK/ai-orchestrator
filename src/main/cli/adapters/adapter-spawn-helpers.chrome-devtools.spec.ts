import { afterEach, describe, expect, it } from 'vitest';
import {
  _resetLeanToolGuidanceScopingForTesting,
  setInstanceLeanToolGuidance,
} from '../../instance/lifecycle/lean-tool-guidance-scoping';
import {
  buildClaudeMcpConfig,
  getAdapterGuidanceBlocks,
  withBrowserGatewaySystemPrompt,
} from './adapter-spawn-helpers';
import { COMPUTER_USE_MCP_SERVER_NAME } from '../../desktop-gateway/desktop-mcp-config';
import type { UnifiedSpawnOptions } from './adapter-factory.types';

/**
 * Integration-level guard: the array `buildClaudeMcpConfig` returns IS what the
 * Claude adapter passes to `--mcp-config`. On Windows the chrome-devtools server
 * must spawn via `cmd /c npx …` (bare `npx`/`.cmd` fail shell-less), or the MCP
 * server silently never registers its tools — the exact failure seen live.
 */
function chromeDevtoolsServer(): { command: string; args: string[] } {
  const configs = buildClaudeMcpConfig({
    chromeDevtoolsMcp: { browserUrl: 'http://127.0.0.1:9222' },
  } as UnifiedSpawnOptions);
  expect(configs).toBeDefined();
  const entry = configs!
    .map((c) => JSON.parse(c) as { mcpServers?: Record<string, { command: string; args: string[] }> })
    .find((p) => p.mcpServers?.['chrome-devtools']);
  expect(entry).toBeDefined();
  return entry!.mcpServers!['chrome-devtools'];
}

describe('buildClaudeMcpConfig — chrome-devtools --mcp-config spawn safety', () => {
  const originalPlatform = process.platform;
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  });

  it('emits `cmd /c npx …` on win32 so the MCP server actually launches', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    const server = chromeDevtoolsServer();
    expect(server.command).toBe('cmd');
    expect(server.args[0]).toBe('/c');
    expect(server.args).toContain('npx');
    expect(server.args).toContain('http://127.0.0.1:9222');
  });

  it('emits bare `npx` off-Windows (unchanged)', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const server = chromeDevtoolsServer();
    expect(server.command).toBe('npx');
    expect(server.args[0]).toBe('-y');
  });

  it('dedupes inline MCP configs by mcpServers key, not incidental string content', () => {
    const existingConfig = JSON.stringify({
      mcpServers: {
        other: {
          command: 'node',
          args: ['browser-gateway'],
        },
      },
    });
    const configs = buildClaudeMcpConfig({
      mcpConfig: [existingConfig],
      browserGatewayMcp: {
        aioMcpCliPath: '/tmp/aio-mcp',
        socketPath: '/tmp/browser.sock',
        instanceId: 'inst-1',
        exists: () => true,
      },
    } as UnifiedSpawnOptions);

    expect(configs).toHaveLength(2);
    expect(configs?.[0]).toBe(existingConfig);
    expect(JSON.parse(configs![1]!).mcpServers).toHaveProperty('browser-gateway');
  });
});

describe('withBrowserGatewaySystemPrompt', () => {
  it('adds the mobile-mcp section even when the prompt already contains browser-gateway guidance', () => {
    const result = withBrowserGatewaySystemPrompt({
      systemPrompt: 'Existing guidance mentions browser.find_or_open already.',
      mobileMcp: {
        serial: 'emulator-5554',
        sdkPath: '/android/sdk',
      },
    } as UnifiedSpawnOptions);

    expect(result.systemPrompt).toContain('browser.find_or_open');
    expect(result.systemPrompt).toContain('[mobile-mcp attached to a leased Android device]');
  });

  /**
   * A wedged extension channel fails every command with a transport error while
   * health can still look green. Observed live 2026-09-20: a Codex session hit
   * `browser_extension_command_timeout` on both the remote node and the local
   * channel, then asked the user to open and share a tab by hand — the remedy
   * for a tab the gateway genuinely cannot see, not for a dead channel. The
   * prompt has to route transport failures at recovery, not at the user.
   */
  it('routes browser transport failures to health/recovery, not a manual tab share', () => {
    const result = withBrowserGatewaySystemPrompt({
      browserGatewayMcp: {
        aioMcpCliPath: '/tmp/aio-mcp',
        socketPath: '/tmp/browser-gateway.sock',
        instanceId: 'instance-browser',
        exists: () => true,
      },
    } as UnifiedSpawnOptions);

    expect(result.systemPrompt).toContain('browser_extension_command_timeout');
    expect(result.systemPrompt).toContain('browser.recover_extension');
    expect(result.systemPrompt).toContain(
      'A transport failure is never a reason to ask the user to open or share a tab.',
    );
    // The share-tab handoff survives for its real case: a working channel with
    // an already-authenticated tab that must not be reopened.
    expect(result.systemPrompt).toContain('Only ask the user to share the current tab');
  });

  it('tells every agent to remove throwaway copies, even with no tool bridges attached', () => {
    const result = withBrowserGatewaySystemPrompt({ systemPrompt: 'Base instructions' } as UnifiedSpawnOptions);

    expect(result.systemPrompt).toMatch(/^Base instructions\n\n---\n\n\[Disk Hygiene\]/);
    expect(result.systemPrompt).toContain('Make one copy per task and reuse it');
    expect(result.systemPrompt).toContain('Where your instructions allow worktrees');
    expect(result.systemPrompt).toContain('whether the check passed or failed');
    expect(getAdapterGuidanceBlocks({} as UnifiedSpawnOptions).map((block) => block.kind)).toEqual([
      'adapter-disk-hygiene',
      'adapter-process-hygiene',
    ]);
  });

  it('tells every agent to stop the background programs it starts, in a way that works in zsh', () => {
    const result = withBrowserGatewaySystemPrompt({ systemPrompt: 'Base instructions' } as UnifiedSpawnOptions);

    expect(result.systemPrompt).toContain('[Process Hygiene]');
    expect(result.systemPrompt).toContain('without CPU or memory stress');
    expect(result.systemPrompt).toContain('kill "${pids[@]}"');
    expect(result.systemPrompt).toContain('`pkill -P` can no longer find them');
    const prompt = result.systemPrompt ?? '';
    expect(prompt.indexOf('[Process Hygiene]')).toBeGreaterThan(prompt.indexOf('[Disk Hygiene]'));
  });

  it('appends disk hygiene after tool guidance and only once', () => {
    const options = {
      browserGatewayMcp: {
        aioMcpCliPath: '/tmp/aio-mcp',
        socketPath: '/tmp/browser-gateway.sock',
        instanceId: 'instance-browser',
        exists: () => true,
      },
    } as UnifiedSpawnOptions;

    expect(getAdapterGuidanceBlocks(options).map((block) => block.kind)).toEqual([
      'adapter-browser-gateway',
      'adapter-disk-hygiene',
      'adapter-process-hygiene',
    ]);
    const once = withBrowserGatewaySystemPrompt(options);
    const twice = withBrowserGatewaySystemPrompt(once);
    expect(twice.systemPrompt).toBe(once.systemPrompt);
  });

  it('steers Computer Use input through accessibility targets and escalation', () => {
    const result = withBrowserGatewaySystemPrompt({
      mcpConfig: [JSON.stringify({
        mcpServers: {
          [COMPUTER_USE_MCP_SERVER_NAME]: { command: '/tmp/aio-mcp', args: ['computer-use'] },
        },
      })],
    } as UnifiedSpawnOptions);

    expect(result.systemPrompt).toContain('[Harness Computer Use]');
    expect(result.systemPrompt).toContain('computer.accessibility_snapshot');
    expect(result.systemPrompt).toContain('coordinates inside observed app bounds');
    expect(result.systemPrompt).toContain('computer.raise_escalation');
  });

  describe('lean sessions', () => {
    afterEach(() => _resetLeanToolGuidanceScopingForTesting());

    const toolOptions = (instanceId: string) => ({
      instanceId,
      browserGatewayMcp: {
        aioMcpCliPath: '/tmp/aio-mcp',
        socketPath: '/tmp/browser-gateway.sock',
        instanceId,
        exists: () => true,
      },
      mcpConfig: [JSON.stringify({
        mcpServers: { [COMPUTER_USE_MCP_SERVER_NAME]: { command: '/tmp/aio-mcp', args: ['computer-use'] } },
      })],
    } as UnifiedSpawnOptions);

    it('leaves out the browser and desktop text for a lean instance only', () => {
      setInstanceLeanToolGuidance('lean-1', 'quiet-automation');

      expect(getAdapterGuidanceBlocks(toolOptions('lean-1')).map((block) => block.kind)).toEqual([
        'adapter-disk-hygiene',
        'adapter-process-hygiene',
      ]);
      expect(getAdapterGuidanceBlocks(toolOptions('other-1')).map((block) => block.kind)).toEqual([
        'adapter-browser-gateway',
        'adapter-computer-use',
        'adapter-disk-hygiene',
        'adapter-process-hygiene',
      ]);
    });
  });
});
