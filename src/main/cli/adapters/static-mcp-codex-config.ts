/**
 * Converts the static, user-managed `config/mcp-servers.json` into Codex
 * `[mcp_servers.<name>]` TOML blocks so that Codex workers expose the same
 * custom MCP servers (lsp, imap, …) that Claude/Copilot workers already get via
 * `--mcp-config`.
 *
 * Codex does not accept `--mcp-config`; its MCP servers are injected through a
 * synthetic CODEX_HOME built from `mcpServersConfigToml` (see
 * codex-cli-adapter). Static config files and selected inline bridge configs
 * need separate handling so dedicated Codex bridge channels are not duplicated.
 */

import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { approvableToolsIn, ORCHESTRATOR_TOOLS_PREAPPROVED_ENV } from '../../mcp/livetest-child-tool-approval';
import { ORCHESTRATOR_TOOL_STABLE_ENV, ORCHESTRATOR_TOOL_EXECUTE_NAME } from '../../mcp/orchestrator-mcp-stable-tools';
import { CodexTomlEditor, type CodexTomlServer } from '../../mcp/adapters/codex-toml-editor';

/**
 * Basename of the static MCP config file (`config/mcp-servers.json`). The same
 * file is passed to Claude/Copilot via `--mcp-config`; matching on basename
 * lets us pick it out of the spawn's mcpConfig list without importing
 * spawn-config-builder (which pulls in electron `app`).
 */
const STATIC_MCP_CONFIG_BASENAME = 'mcp-servers.json';
const DEFAULT_STDIO_STARTUP_TIMEOUT_SEC = 10;
const DEDICATED_CODEX_BRIDGE_SERVERS = new Set([
  'browser-gateway',
  'chrome-devtools',
  'mobile-mcp',
  'maestro',
]);
const ORCHESTRATOR_SELF_MANAGEMENT_TOOL_APPROVALS = {
  list_automations: 'approve',
  update_automation: 'approve',
} as const;

interface JsonMcpServer {
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  /** Some configs use `type`, others `transport`; both are accepted. */
  type?: string;
  transport?: string;
  startupTimeoutSec?: number;
  startup_timeout_sec?: number;
  toolTimeoutSec?: number;
  tool_timeout_sec?: number;
}

function positiveTimeout(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function toCodexServer(server: JsonMcpServer): CodexTomlServer {
  const startupTimeoutSec = positiveTimeout(
    server.startupTimeoutSec ?? server.startup_timeout_sec,
  );
  const toolTimeoutSec = positiveTimeout(
    server.toolTimeoutSec ?? server.tool_timeout_sec,
  );
  return {
    command: server.command,
    args: server.args,
    url: server.url,
    headers: server.headers,
    env: server.env,
    ...(startupTimeoutSec !== undefined
      ? { startupTimeoutSec }
      : server.command
        ? { startupTimeoutSec: DEFAULT_STDIO_STARTUP_TIMEOUT_SEC }
        : {}),
    ...(toolTimeoutSec !== undefined ? { toolTimeoutSec } : {}),
  };
}

function isHarnessOrchestratorBridge(name: string, server: JsonMcpServer): boolean {
  const commandName = server.command ? basename(server.command).toLowerCase() : '';
  return (
    name === 'orchestrator' &&
    (commandName === 'aio-mcp' || commandName === 'aio-mcp.exe') &&
    server.args?.length === 1 &&
    server.args[0] === 'orchestrator-tools' &&
    Boolean(server.env?.['AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET']) &&
    Boolean(server.env?.['AI_ORCHESTRATOR_INSTANCE_ID'])
  );
}

/**
 * Approvals for a live-test child started with `approve_tools`. In stable mode every non-core tool runs through the one
 * `orchestrator.tool_execute` wrapper, so the wrapper is approved; the app then refuses every call but the named tools
 * (`OrchestratorToolsRpcServer`), so this is not a wider grant. In eager mode the tools are approved by name.
 */
function livetestChildToolApprovals(env: Record<string, string> | undefined): Record<string, 'approve'> {
  const tools = approvableToolsIn(env?.[ORCHESTRATOR_TOOLS_PREAPPROVED_ENV]?.split(','));
  if (tools.length === 0) return {};
  return env?.[ORCHESTRATOR_TOOL_STABLE_ENV] === '1'
    ? { [ORCHESTRATOR_TOOL_EXECUTE_NAME]: 'approve' }
    : Object.fromEntries(tools.map((tool) => [tool, 'approve' as const]));
}

/**
 * Builds the combined Codex TOML for every server in the static config file(s)
 * found in `mcpConfigEntries`. Returns null when there is nothing to inject.
 *
 * @param mcpConfigEntries The spawn's `mcpConfig` list — a mix of file paths
 *   (static config + bridge temp files) and inline JSON strings. Only the
 *   static `mcp-servers.json` file is converted.
 */
export function buildStaticMcpServersCodexConfigToml(
  mcpConfigEntries: string[] | undefined,
): string | null {
  if (!mcpConfigEntries?.length) {
    return null;
  }

  const editor = new CodexTomlEditor();
  let toml = '';

  for (const entry of mcpConfigEntries) {
    const trimmed = entry.trim();
    // Skip inline JSON bridges (browser-gateway, chrome-devtools, codemem,
    // orchestrator-tools) — Codex receives those through dedicated channels.
    if (trimmed.startsWith('{')) {
      continue;
    }
    if (basename(trimmed) !== STATIC_MCP_CONFIG_BASENAME || !existsSync(trimmed)) {
      continue;
    }

    let parsed: { mcpServers?: Record<string, JsonMcpServer> };
    try {
      parsed = JSON.parse(readFileSync(trimmed, 'utf8')) as {
        mcpServers?: Record<string, JsonMcpServer>;
      };
    } catch {
      continue; // a malformed static config shouldn't break the spawn
    }

    for (const [name, server] of Object.entries(parsed.mcpServers ?? {})) {
      toml = editor.upsertMcpServer(toml, name, toCodexServer(server));
    }
  }

  const result = toml.trim();
  return result.length > 0 ? result : null;
}

/**
 * Converts inline JSON MCP bridge configs that do not have a dedicated Codex
 * TOML channel. This carries orchestrator-tools (`run_on_node`) and any other
 * orchestrator-scoped inline servers through to Codex without duplicating
 * Browser Gateway / Chrome / Mobile blocks already built elsewhere.
 */
export function buildInlineMcpServersCodexConfigToml(
  mcpConfigEntries: string[] | undefined,
): string | null {
  if (!mcpConfigEntries?.length) {
    return null;
  }

  const editor = new CodexTomlEditor();
  let toml = '';

  for (const entry of mcpConfigEntries) {
    const trimmed = entry.trim();
    if (!trimmed.startsWith('{')) {
      continue;
    }

    let parsed: { mcpServers?: Record<string, JsonMcpServer> };
    try {
      parsed = JSON.parse(trimmed) as { mcpServers?: Record<string, JsonMcpServer> };
    } catch {
      continue;
    }

    for (const [name, server] of Object.entries(parsed.mcpServers ?? {})) {
      if (DEDICATED_CODEX_BRIDGE_SERVERS.has(name)) {
        continue;
      }
      const codexServer = toCodexServer(server);
      if (isHarnessOrchestratorBridge(name, server)) {
        codexServer.toolApprovalModes = {
          ...ORCHESTRATOR_SELF_MANAGEMENT_TOOL_APPROVALS,
          ...livetestChildToolApprovals(server.env),
        };
      }
      toml = editor.upsertMcpServer(toml, name, codexServer);
    }
  }

  const result = toml.trim();
  return result.length > 0 ? result : null;
}
