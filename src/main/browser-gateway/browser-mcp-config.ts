import { existsSync } from 'node:fs';
import type { AcpMcpServerConfig } from '../../shared/types/cli.types';
import { BROWSER_TOOL_DEFERRAL_ENV } from './browser-mcp-deferral';
import { BROWSER_TOOL_EXECUTE_NAME, BROWSER_TOOL_STABLE_ENV } from './browser-mcp-stable-tools';
import { tomlArray, tomlBareKey, tomlString } from './mcp-config-toml-helpers';
import type { ClaudeNativeToolSearchState } from '../cli/adapters/claude-native-tool-search';

/**
 * MCP config writer for the browser-gateway stdio forwarder.
 *
 * The forwarder is dispatched via the shared `aio-mcp` Node SEA binary:
 *
 *   command: <resources>/aio-mcp-cli/aio-mcp
 *   args:    ['browser-gateway']
 *   env:     {
 *     AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET:     <parent RPC socket path>,
 *     AI_ORCHESTRATOR_BROWSER_INSTANCE_ID:        <auth handle for the parent>,
 *     AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN:   <instance-bound capability>,
 *     AI_ORCHESTRATOR_BROWSER_PROVIDER:           <optional provider override>,
 *     AI_ORCHESTRATOR_BROWSER_FORWARDER_LOG_DIR:  <optional persistent log directory>,
 *   }
 *
 * The forwarder talks to `BrowserGatewayRpcServer` running in the parent
 * over the Unix socket — no `better-sqlite3` dependency in the spawned
 * binary, compatible with the `RunAsNode=false` Electron hardening fuse.
 */
export interface BrowserGatewayMcpConfigOptions {
  aioMcpCliPath: string;
  socketPath: string;
  instanceId: string;
  /** Minted by the parent browser RPC server; absent bridges fail closed. */
  capabilityToken?: string;
  /** Prepared once per spawn; serialization must never mint or rotate it. */
  deviceLoginCapabilityToken?: string;
  provider?: string;
  /**
   * Request a compact surface: Codex uses fixed search/describe/execute wrappers;
   * dynamic clients reveal tools on demand. Unsupported clients remain eager.
   */
  toolDeferral?: boolean;
  nativeToolSearch?: ClaudeNativeToolSearchState;
  /**
   * Persistent directory for the forwarder's own file log sink (LT-543).
   * Passed through as `AI_ORCHESTRATOR_BROWSER_FORWARDER_LOG_DIR`; the
   * forwarder's `LogManager` reads it because outside Electron there is no
   * userData path and its file sink would otherwise be disabled.
   */
  logDirectory?: string;
  exists?: (candidatePath: string) => boolean;
}

interface BrowserGatewayBridgeSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/**
 * Whether a provider's MCP client installs tools revealed after an initial
 * deferred tools/list response. Keep this policy shared with spawn telemetry:
 * claiming a deferred surface while injecting an eager one (or vice versa)
 * makes diagnostics actively misleading.
 */
export function supportsDeferredBrowserGatewayTools(provider?: string): boolean {
  const normalized = provider?.trim().toLowerCase();
  return normalized !== 'codex' && normalized !== 'cursor';
}

export type BrowserGatewayToolMode = 'eager' | 'deferred' | 'stable';

/** Shared by config injection and schema telemetry; Codex 0.153.4 MCP discovery
 * and invocation verified without inference. Cursor has no invocation evidence.
 */
export function resolveBrowserGatewayToolMode(provider?: string, toolDeferral = false, options: { nativeToolSearch?: ClaudeNativeToolSearchState } = {}): BrowserGatewayToolMode {
  if (provider?.trim().toLowerCase() === 'claude' && options.nativeToolSearch === 'on') return 'eager';
  if (!toolDeferral) return 'eager';
  if (provider?.trim().toLowerCase() === 'codex') return 'stable';
  return supportsDeferredBrowserGatewayTools(provider) ? 'deferred' : 'eager';
}

export function resolveBrowserGatewayBridgeSpec(
  options: BrowserGatewayMcpConfigOptions,
): BrowserGatewayBridgeSpec | null {
  const exists = options.exists ?? existsSync;
  if (!exists(options.aioMcpCliPath)) {
    return null;
  }

  // Snapshotting clients require fixed callable wrappers. Never enable dynamic
  // list changes for them; Cursor retains eager mode until independently proven.
  const toolMode = resolveBrowserGatewayToolMode(options.provider, options.toolDeferral, options);
  const env = {
    AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET: options.socketPath,
    AI_ORCHESTRATOR_BROWSER_INSTANCE_ID: options.instanceId,
    ...(options.capabilityToken
      ? { AI_ORCHESTRATOR_BROWSER_CAPABILITY_TOKEN: options.capabilityToken }
      : {}),
    ...(options.deviceLoginCapabilityToken
      ? { AI_ORCHESTRATOR_BROWSER_DEVICE_LOGIN_CAPABILITY_TOKEN: options.deviceLoginCapabilityToken }
      : {}),
    ...(options.provider ? { AI_ORCHESTRATOR_BROWSER_PROVIDER: options.provider } : {}),
    ...(options.logDirectory
      ? { AI_ORCHESTRATOR_BROWSER_FORWARDER_LOG_DIR: options.logDirectory }
      : {}),
    ...(toolMode === 'stable'
      ? { [BROWSER_TOOL_STABLE_ENV]: '1' }
      : toolMode === 'deferred' ? { [BROWSER_TOOL_DEFERRAL_ENV]: '1' } : {}),
  };

  return {
    command: options.aioMcpCliPath,
    args: ['browser-gateway'],
    env,
  };
}

export function buildBrowserGatewayMcpConfigJson(
  options: BrowserGatewayMcpConfigOptions,
): string | null {
  const bridge = resolveBrowserGatewayBridgeSpec(options);
  if (!bridge) {
    return null;
  }
  return JSON.stringify({
    mcpServers: {
      'browser-gateway': bridge,
    },
  });
}

export function buildBrowserGatewayCodexConfigToml(
  options: BrowserGatewayMcpConfigOptions,
): string | null {
  const bridge = resolveBrowserGatewayBridgeSpec(options);
  if (!bridge) {
    return null;
  }
  // Codex exec mode (the only mode a hardened session can use) cannot ask for
  // approval and refuses any MCP tool not marked read-only. The stable
  // `tool_execute` wrapper is the only route to health and preflight, and it
  // cannot be marked read-only by name, so Codex-side approval is pre-granted.
  // The gateway still enforces its own instance, argument, approval and
  // credential checks on every wrapped call.
  const stable = bridge.env[BROWSER_TOOL_STABLE_ENV] === '1';
  return [
    '[mcp_servers."browser-gateway"]',
    `command = ${tomlString(bridge.command)}`,
    `args = ${tomlArray(bridge.args)}`,
    'enabled = true',
    'required = false',
    'startup_timeout_sec = 10',
    // Browser tools can intentionally wait (wait_for ≤120s, downloads ≤60s);
    // keep the host tool timeout above those budgets so slow-but-valid calls
    // are not cut off with a misleading failure.
    'tool_timeout_sec = 130',
    '',
    '[mcp_servers."browser-gateway".env]',
    ...Object.entries(bridge.env).map(([name, value]) =>
      `${tomlBareKey(name)} = ${tomlString(value)}`,
    ),
    ...(stable
      ? ['', `[mcp_servers."browser-gateway".tools.${tomlString(BROWSER_TOOL_EXECUTE_NAME)}]`, 'approval_mode = "approve"']
      : []),
  ].join('\n');
}

export function buildBrowserGatewayGeminiSettingsJson(
  options: BrowserGatewayMcpConfigOptions,
): string | null {
  const bridge = resolveBrowserGatewayBridgeSpec(options);
  if (!bridge) {
    return null;
  }
  return JSON.stringify({
    mcpServers: {
      'browser-gateway': {
        command: bridge.command,
        args: bridge.args,
        env: bridge.env,
        // Above wait_for (≤120s) / download (≤60s) budgets — see Codex config.
        timeout: 130_000,
        trust: false,
      },
    },
  });
}

export function buildBrowserGatewayAcpMcpServers(
  options: BrowserGatewayMcpConfigOptions,
): AcpMcpServerConfig[] {
  const bridge = resolveBrowserGatewayBridgeSpec(options);
  if (!bridge) {
    return [];
  }
  return [
    {
      name: 'browser-gateway',
      command: bridge.command,
      args: bridge.args,
      env: Object.entries(bridge.env).map(([name, value]) => ({ name, value })),
    },
  ];
}
