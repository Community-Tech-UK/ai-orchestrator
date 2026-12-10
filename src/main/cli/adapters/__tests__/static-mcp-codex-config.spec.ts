import { afterEach, describe, expect, it } from 'vitest';
import { buildOrchestratorToolsMcpConfig } from '../../../mcp/orchestrator-tools-mcp-config';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildInlineMcpServersCodexConfigToml,
  buildStaticMcpServersCodexConfigToml,
} from '../static-mcp-codex-config';

const tmpDirs: string[] = [];
function writeStaticConfig(contents: string, name = 'mcp-servers.json'): string {
  const dir = mkdtempSync(join(tmpdir(), 'aio-static-mcp-'));
  const path = join(dir, name);
  writeFileSync(path, contents, 'utf8');
  tmpDirs.push(dir);
  return path;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('buildStaticMcpServersCodexConfigToml', () => {
  it('returns null when there are no entries', () => {
    expect(buildStaticMcpServersCodexConfigToml(undefined)).toBeNull();
    expect(buildStaticMcpServersCodexConfigToml([])).toBeNull();
  });

  it('converts stdio servers from config/mcp-servers.json into Codex TOML blocks', () => {
    const path = writeStaticConfig(
      JSON.stringify({
        mcpServers: {
          lsp: { command: 'node', args: ['/x/lsp/dist/index.js'] },
          imap: { command: 'node', args: ['/x/imap/dist/index.js'] },
        },
      }),
    );

    const toml = buildStaticMcpServersCodexConfigToml([path]) ?? '';

    expect(toml).toContain('[mcp_servers.lsp]');
    expect(toml).toContain('[mcp_servers.imap]');
    expect(toml).toContain('command = "node"');
    expect(toml).toContain('args = ["/x/imap/dist/index.js"]');
    expect(toml.match(/startup_timeout_sec = 10/g)).toHaveLength(2);
    // stdio is Codex's default — no transport line for stdio servers.
    expect(toml).not.toContain('transport =');
  });

  it('preserves explicit startup and tool timeouts for stdio servers', () => {
    const path = writeStaticConfig(
      JSON.stringify({
        mcpServers: {
          lsp: {
            command: 'node',
            args: ['server.js'],
            startup_timeout_sec: 25,
            toolTimeoutSec: 90,
          },
        },
      }),
    );

    const toml = buildStaticMcpServersCodexConfigToml([path]) ?? '';
    expect(toml).toContain('startup_timeout_sec = 25');
    expect(toml).toContain('tool_timeout_sec = 90');
    expect(toml).not.toContain('startup_timeout_sec = 10');
  });

  it('ignores inline JSON bridge entries (browser-gateway, etc.)', () => {
    const inline = JSON.stringify({
      mcpServers: { 'browser-gateway': { command: 'node', args: ['bridge.js'] } },
    });
    expect(buildStaticMcpServersCodexConfigToml([inline])).toBeNull();
  });

  it('ignores config files that are not named mcp-servers.json', () => {
    const path = writeStaticConfig(
      JSON.stringify({ mcpServers: { x: { command: 'node' } } }),
      'codemem-bridge.json',
    );
    expect(buildStaticMcpServersCodexConfigToml([path])).toBeNull();
  });

  it('ignores non-existent paths', () => {
    expect(
      buildStaticMcpServersCodexConfigToml(['/no/such/mcp-servers.json']),
    ).toBeNull();
  });

  it('does not throw on malformed JSON', () => {
    const path = writeStaticConfig('{ not valid json');
    expect(buildStaticMcpServersCodexConfigToml([path])).toBeNull();
  });

  it('writes supported Codex HTTP keys and env for non-stdio servers', () => {
    const path = writeStaticConfig(
      JSON.stringify({
        mcpServers: {
          remote: {
            url: 'https://example.com/mcp',
            transport: 'http',
            env: { TOKEN: 'abc' },
          },
        },
      }),
    );

    const toml = buildStaticMcpServersCodexConfigToml([path]) ?? '';
    expect(toml).toContain('[mcp_servers.remote]');
    expect(toml).toContain('url = "https://example.com/mcp"');
    expect(toml).not.toContain('transport =');
    expect(toml).toContain('[mcp_servers.remote.env]');
    expect(toml).toContain('TOKEN = "abc"');
  });
});

describe('buildInlineMcpServersCodexConfigToml', () => {
  it('applies the bounded startup timeout to non-dedicated inline stdio servers', () => {
    const inline = JSON.stringify({
      mcpServers: {
        'orchestrator-tools': { command: 'node', args: ['orchestrator-tools.js'] },
      },
    });

    const toml = buildInlineMcpServersCodexConfigToml([inline]) ?? '';
    expect(toml).toContain('[mcp_servers.orchestrator-tools]');
    expect(toml).toContain('startup_timeout_sec = 10');
  });

  it('pre-approves Harness automation self-management tools for Codex sessions', () => {
    const inline = JSON.stringify({
      mcpServers: {
        orchestrator: {
          command: '/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp',
          args: ['orchestrator-tools'],
          env: {
            AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: '/tmp/harness/orchestrator-tools.sock',
            AI_ORCHESTRATOR_INSTANCE_ID: 'instance-1',
          },
        },
      },
    });

    const toml = buildInlineMcpServersCodexConfigToml([inline]) ?? '';

    expect(toml).toContain('[mcp_servers.orchestrator.tools.list_automations]');
    expect(toml).toContain('[mcp_servers.orchestrator.tools.update_automation]');
    expect(toml.match(/approval_mode = "approve"/g)).toHaveLength(2);
    expect(toml).not.toContain('[mcp_servers.orchestrator.tools.delete_automation]');
  });

  describe('a live-test child started with approve_tools', () => {
    const bridgeFor = (options: { provider: string; toolDeferral?: boolean; preApprovedTools?: readonly ('install_test_browser_extension' | 'restore_test_browser_extension')[] }) =>
      buildOrchestratorToolsMcpConfig({
        aioMcpCliPath: '/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp',
        socketPath: '/tmp/harness/orchestrator-tools.sock',
        instanceId: 'child-1',
        exists: () => true,
        ...options,
      });

    it('approves only the stable wrapper, beside the two automation tools', () => {
      const toml = buildInlineMcpServersCodexConfigToml([bridgeFor({
        provider: 'codex', toolDeferral: true, preApprovedTools: ['install_test_browser_extension', 'restore_test_browser_extension'],
      })!]) ?? '';
      expect(toml).toContain('[mcp_servers.orchestrator.tools."orchestrator.tool_execute"]');
      expect(toml.match(/approval_mode = "approve"/g)).toHaveLength(3);
      expect(toml).not.toContain('tools.install_test_browser_extension');
    });

    it('approves the named tools when they are listed directly (eager mode)', () => {
      const toml = buildInlineMcpServersCodexConfigToml([bridgeFor({ provider: 'codex', preApprovedTools: ['restore_test_browser_extension'] })!]) ?? '';
      expect(toml).toContain('[mcp_servers.orchestrator.tools.restore_test_browser_extension]');
      expect(toml).not.toContain('install_test_browser_extension');
      expect(toml).not.toContain('tool_execute');
    });

    it('adds nothing for an ordinary session', () => {
      const toml = buildInlineMcpServersCodexConfigToml([bridgeFor({ provider: 'codex', toolDeferral: true })!]) ?? '';
      expect(toml.match(/approval_mode = "approve"/g)).toHaveLength(2);
      expect(toml).not.toContain('tool_execute');
    });

    it('ignores names that are not approvable, even if the bridge environment is edited', () => {
      const inline = JSON.stringify({
        mcpServers: {
          orchestrator: {
            command: '/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp',
            args: ['orchestrator-tools'],
            env: {
              AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: '/tmp/harness/orchestrator-tools.sock',
              AI_ORCHESTRATOR_INSTANCE_ID: 'child-1',
              AI_ORCHESTRATOR_ORCHESTRATOR_TOOL_STABLE: '1',
              AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_PREAPPROVED: 'run_on_node,set_setting',
            },
          },
        },
      });
      const toml = buildInlineMcpServersCodexConfigToml([inline]) ?? '';
      expect(toml).not.toContain('tool_execute');
      expect(toml.match(/approval_mode = "approve"/g)).toHaveLength(2);
    });
  });
});
