/**
 * A live-test child started with `approve_tools` gets that list in its orchestrator bridge; no other session does.
 * Real resolvers; only sockets, the CLI path and the neighbouring gateways are stubbed (as in the native-search spec).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const aioMcp = vi.hoisted(() => ({ path: '' }));
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/harness', isPackaged: false } }));
vi.mock('../../logging/logger', () => ({ getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));
vi.mock('../../browser-gateway', () => ({
  resolveBrowserGatewayToolMode: vi.fn(() => 'off'),
  buildBrowserGatewayMcpConfigJson: vi.fn(() => null),
  buildChromeDevtoolsMcpConfigJson: vi.fn(() => null),
  resolveChromeDevtoolsBrowserUrl: vi.fn(() => null),
  getBrowserGatewayRpcSocketPath: vi.fn(() => null),
  getBrowserGatewayRpcInstanceCapability: vi.fn(() => null),
}));
vi.mock('../../desktop-gateway', () => ({
  buildComputerUseMcpConfigJson: vi.fn(() => null),
  getDesktopGatewayRpcSocketPath: vi.fn(() => null),
  getDesktopGatewayInjectionState: vi.fn(() => ({ supported: false, enabled: false, actionToolsHealthy: false })),
  DESKTOP_DEGRADED_TOOL_NAMES: [],
}));
vi.mock('../../mcp/mcp-multi-provider-singletons', () => ({
  getOrchestratorInjectionReader: () => ({ buildBundle: () => ({ configPaths: [], inlineConfigs: [] }) }),
  getWorkspaceMcpConnectorRepository: () => ({}),
}));
vi.mock('../../mcp/orchestrator-tools-rpc-server', () => ({
  getOrchestratorToolsRpcSocketPath: () => '/tmp/harness/ot-test.sock',
  getOrchestratorToolsRpcInstanceCapability: () => 'PLACEHOLDER_CAPABILITY',
}));
vi.mock('../../codemem/mcp-config', () => ({ buildCodememMcpConfig: vi.fn(() => null) }));
vi.mock('../../codemem/codemem-rpc-server', () => ({ getCodememRpcSocketPath: () => null }));
vi.mock('../../util/aio-mcp-cli-path', () => ({ resolveAioMcpCliPath: () => aioMcp.path }));

import type { SettingsManager } from '../../core/config/settings-manager';
import { LIVETEST_CHILD_APPROVED_TOOLS_KEY, ORCHESTRATOR_TOOLS_PREAPPROVED_ENV } from '../../mcp/livetest-child-tool-approval';
import { SpawnConfigBuilder } from './spawn-config-builder';

const dir = mkdtempSync(join(tmpdir(), 'aio-livetest-approval-'));
aioMcp.path = join(dir, 'aio-mcp');
writeFileSync(aioMcp.path, '');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function bridgeEnvFor(metadata: Record<string, unknown> | undefined): Record<string, string> {
  const settings = {
    getAll: () => ({ browserMcpToolDeferral: true, orchestratorMcpToolDeferral: true, interSessionMessaging: { enabled: false } }),
    get: () => undefined,
  } as unknown as SettingsManager;
  const builder = new SpawnConfigBuilder({ settings, getInstance: () => (metadata ? { metadata } : undefined) });
  const entry = builder.getMcpConfig({ type: 'local' }, 'child-1', 'codex')
    .find((config) => config.startsWith('{') && config.includes('"orchestrator"'));
  return (JSON.parse(entry!) as { mcpServers: { orchestrator: { env: Record<string, string> } } }).mcpServers.orchestrator.env;
}

describe('SpawnConfigBuilder pre-approved tools for a live-test child', () => {
  it('puts the approved tools in the bridge environment of the child that was started with them', () => {
    const env = bridgeEnvFor({ [LIVETEST_CHILD_APPROVED_TOOLS_KEY]: ['install_test_browser_extension', 'restore_test_browser_extension'] });
    expect(env[ORCHESTRATOR_TOOLS_PREAPPROVED_ENV]).toBe('install_test_browser_extension,restore_test_browser_extension');
  });

  it('adds nothing for an ordinary session, an unknown one, or a list of tools that cannot be approved', () => {
    expect(bridgeEnvFor({})).not.toHaveProperty(ORCHESTRATOR_TOOLS_PREAPPROVED_ENV);
    expect(bridgeEnvFor(undefined)).not.toHaveProperty(ORCHESTRATOR_TOOLS_PREAPPROVED_ENV);
    expect(bridgeEnvFor({ [LIVETEST_CHILD_APPROVED_TOOLS_KEY]: ['run_on_node'] })).not.toHaveProperty(ORCHESTRATOR_TOOLS_PREAPPROVED_ENV);
  });
});
