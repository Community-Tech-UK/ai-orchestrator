import { describe, expect, it } from 'vitest';
import { redactForSink } from '../diagnostics/redaction';
import {
  buildBrowserGatewayAcpMcpServers,
  buildBrowserGatewayCodexConfigToml,
  buildBrowserGatewayGeminiSettingsJson,
  buildBrowserGatewayMcpConfigJson,
  resolveBrowserGatewayBridgeSpec,
} from './browser-mcp-config';

const AIO_MCP = '/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp';
const SOCKET = '/tmp/browser-gateway.sock';
const options = {
  aioMcpCliPath: AIO_MCP,
  socketPath: SOCKET,
  instanceId: 'instance-1',
  capabilityToken: 'PLACEHOLDER_BROWSER_CAPABILITY',
  exists: () => true,
};

describe('browser-mcp-config', () => {
  it('preserves one prepared device capability across every serialization and redacts its key', () => {
    const prepared = { ...options, deviceLoginCapabilityToken: 'PLACEHOLDER_DEVICE_LOGIN_CAPABILITY' };
    const envName = 'AI_ORCHESTRATOR_BROWSER_DEVICE_LOGIN_CAPABILITY_TOKEN';
    const bridge = resolveBrowserGatewayBridgeSpec(prepared)!;
    expect(bridge.env[envName]).toBe(prepared.deviceLoginCapabilityToken);
    expect(JSON.parse(buildBrowserGatewayMcpConfigJson(prepared)!).mcpServers['browser-gateway'].env[envName])
      .toBe(prepared.deviceLoginCapabilityToken);
    expect(JSON.parse(buildBrowserGatewayGeminiSettingsJson(prepared)!).mcpServers['browser-gateway'].env[envName])
      .toBe(prepared.deviceLoginCapabilityToken);
    expect(buildBrowserGatewayCodexConfigToml(prepared)).toContain(`${envName} = "${prepared.deviceLoginCapabilityToken}"`);
    expect(buildBrowserGatewayAcpMcpServers(prepared)[0].env)
      .toContainEqual({ name: envName, value: prepared.deviceLoginCapabilityToken });
    expect(bridge.args).not.toContain(prepared.deviceLoginCapabilityToken);
    expect(JSON.stringify(redactForSink(bridge.env))).not.toContain(prepared.deviceLoginCapabilityToken);
    expect(redactForSink({ deviceLoginCapabilityToken: prepared.deviceLoginCapabilityToken }))
      .toEqual({ deviceLoginCapabilityToken: '<redacted-secret>' });
  });
  it('builds a bridge pointing at the aio-mcp SEA browser-gateway subcommand', () => {
    const bridge = resolveBrowserGatewayBridgeSpec(options);

    expect(bridge).toEqual({
      command: AIO_MCP,
      args: ['browser-gateway'],
      env: {
        AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET: SOCKET,
        AI_ORCHESTRATOR_BROWSER_INSTANCE_ID: 'instance-1',
      AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN: 'PLACEHOLDER_BROWSER_CAPABILITY',
      },
    });
  });

  it('keeps the capability out of bridge argv and redacts its structured configuration key', () => {
    const bridge = resolveBrowserGatewayBridgeSpec(options)!;
    expect(bridge.args).not.toContain(options.capabilityToken);
    expect(JSON.stringify(redactForSink(bridge.env))).not.toContain(options.capabilityToken);
    expect(redactForSink({ capabilityToken: options.capabilityToken })).toEqual({ capabilityToken: '<redacted-secret>' });
  });

  it('returns null when the aio-mcp SEA is missing', () => {
    expect(
      resolveBrowserGatewayBridgeSpec({ ...options, exists: () => false }),
    ).toBeNull();
  });

  it('builds Claude inline JSON config with record env — no ELECTRON_RUN_AS_NODE', () => {
    const config = JSON.parse(buildBrowserGatewayMcpConfigJson(options)!);
    const server = config.mcpServers['browser-gateway'];

    expect(server.env).toEqual({
      AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET: SOCKET,
      AI_ORCHESTRATOR_BROWSER_INSTANCE_ID: 'instance-1',
      AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN: 'PLACEHOLDER_BROWSER_CAPABILITY',
    });
    expect(server.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
  });

  it('builds ACP config with env array entries — no ELECTRON_RUN_AS_NODE', () => {
    const [server] = buildBrowserGatewayAcpMcpServers(options);

    expect(server.name).toBe('browser-gateway');
    expect(server.env).toEqual([
      { name: 'AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET', value: SOCKET },
      { name: 'AI_ORCHESTRATOR_BROWSER_INSTANCE_ID', value: 'instance-1' },
      { name: 'AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN', value: 'PLACEHOLDER_BROWSER_CAPABILITY' },
    ]);
  });

  it('passes provider identity through the bridge environment when supplied', () => {
    const bridge = resolveBrowserGatewayBridgeSpec({
      ...options,
      provider: 'copilot',
    });

    expect(bridge?.env).toMatchObject({
      AI_ORCHESTRATOR_BROWSER_PROVIDER: 'copilot',
    });
  });

  it('passes a persistent forwarder log directory through the bridge environment', () => {
    const bridge = resolveBrowserGatewayBridgeSpec({
      ...options,
      logDirectory: '/tmp/harness-profile/browser-forwarders/instance-1',
    });

    expect(bridge?.env['AI_ORCHESTRATOR_BROWSER_FORWARDER_LOG_DIR'])
      .toBe('/tmp/harness-profile/browser-forwarders/instance-1');
  });

  it('sets the tool-deferral env flag only when requested (WS9)', () => {
    const withDeferral = resolveBrowserGatewayBridgeSpec({
      ...options,
      provider: 'claude',
      toolDeferral: true,
    });
    expect(withDeferral?.env).toMatchObject({
      AI_ORCHESTRATOR_BROWSER_TOOL_DEFERRAL: '1',
    });

    const withoutDeferral = resolveBrowserGatewayBridgeSpec(options);
    expect(withoutDeferral?.env).not.toHaveProperty('AI_ORCHESTRATOR_BROWSER_TOOL_DEFERRAL');
  });

  it('gives Codex stable wrappers without depending on tool-list changes', () => {
    const bridge = resolveBrowserGatewayBridgeSpec({
      ...options,
      provider: 'codex',
      toolDeferral: true,
    });

    expect(bridge?.env).not.toHaveProperty('AI_ORCHESTRATOR_BROWSER_TOOL_DEFERRAL');
    expect(bridge?.env).toHaveProperty('AI_ORCHESTRATOR_BROWSER_TOOL_STABLE', '1');
  });

  it('keeps the Cursor bridge eager because its MCP client does not install revealed tools', () => {
    const bridge = resolveBrowserGatewayBridgeSpec({
      ...options,
      provider: 'cursor',
      toolDeferral: true,
    });

    expect(bridge?.env).not.toHaveProperty('AI_ORCHESTRATOR_BROWSER_TOOL_DEFERRAL');
  });

  it('keeps the full Codex surface when deferral is disabled', () => {
    const bridge = resolveBrowserGatewayBridgeSpec({ ...options, provider: 'codex', toolDeferral: false });
    expect(bridge?.env).not.toHaveProperty('AI_ORCHESTRATOR_BROWSER_TOOL_STABLE');
    expect(bridge?.env).not.toHaveProperty('AI_ORCHESTRATOR_BROWSER_TOOL_DEFERRAL');
  });

  it('builds Codex TOML config pointing at the aio-mcp SEA', () => {
    const config = buildBrowserGatewayCodexConfigToml({
      ...options,
      provider: 'codex',
    });

    expect(config).toContain('[mcp_servers."browser-gateway"]');
    expect(config).toContain(`command = "${AIO_MCP}"`);
    expect(config).toContain('args = ["browser-gateway"]');
    expect(config).toContain(`AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET = "${SOCKET}"`);
    expect(config).toContain('AI_ORCHESTRATOR_BROWSER_PROVIDER = "codex"');
    expect(config).toContain('AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN = "PLACEHOLDER_BROWSER_CAPABILITY"');
  });

  it('pre-approves only the stable tool_execute wrapper for Codex, and only in stable mode', () => {
    const stable = buildBrowserGatewayCodexConfigToml({ ...options, provider: 'codex', toolDeferral: true })!;
    expect(stable).toContain('AI_ORCHESTRATOR_BROWSER_TOOL_STABLE = "1"');
    expect(stable).toContain('[mcp_servers."browser-gateway".tools."browser.tool_execute"]\napproval_mode = "approve"');
    expect(stable.match(/approval_mode/g)).toHaveLength(1);

    const eager = buildBrowserGatewayCodexConfigToml({ ...options, provider: 'codex', toolDeferral: false })!;
    expect(eager).not.toContain('approval_mode');
  });

  it('builds Gemini settings JSON pointing at the aio-mcp SEA', () => {
    const config = JSON.parse(buildBrowserGatewayGeminiSettingsJson({
      ...options,
      provider: 'gemini',
    })!);

    expect(config.mcpServers['browser-gateway']).toMatchObject({
      command: AIO_MCP,
      args: ['browser-gateway'],
      env: expect.objectContaining({
        AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET: SOCKET,
        AI_ORCHESTRATOR_BROWSER_INSTANCE_ID: 'instance-1',
      AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN: 'PLACEHOLDER_BROWSER_CAPABILITY',
        AI_ORCHESTRATOR_BROWSER_PROVIDER: 'gemini',
      }),
    });
  });
});
