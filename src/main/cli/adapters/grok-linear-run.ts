/**
 * Keeps Linear's tools away from a Grok session working on a Linear ticket (`linear-run-session.ts`).
 *
 * Grok has no per-session way to switch off a server from its own, a project's or a compatible tool's configuration
 * (`GROK_CONFIG` ignores `disabled_mcp_servers`, and `grok agent` takes no `--deny`; tested with Grok 1.0.104 on
 * 7 December 2026). It does report what it loaded: `_x.ai/mcp/servers_updated` lists every configured server with its
 * program, arguments and environment before it answers `session/new` or `session/load`, and
 * `_x.ai/mcp/server_status` names each server as it starts, plugin servers included. So Harness:
 *  - switches off Grok's account-level managed connectors for the process (`GROK_LINEAR_RUN_ENV`);
 *  - before each start reads Grok's plugin list (`grok inspect --json`) and refuses if a plugin brings a server that
 *    reaches Linear, since plugin servers are reported by name only;
 *  - refuses every prompt once Grok has reported a server that reaches Linear, or has not reported its servers at all.
 * Harness's own servers never reach a Linear run session (`orchestrator-injection-reader.ts`).
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cliServerReachesLinear } from '../../../shared/utils/linear-reach';
import { getSafeEnvForTrustedProcess } from '../../security/env-filter';
import { buildCliSpawnOptions } from '../cli-environment';
import { PosixSpawnCommandResolver } from './posix-spawn-command-resolver';

/** Account-level connectors (xAI's managed gateway), which Harness cannot list, are off for these sessions. */
export const GROK_LINEAR_RUN_ENV: Readonly<Record<string, string>> = {
  GROK_MANAGED_MCPS_ENABLED: 'false',
  GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED: 'false',
};

const SERVERS_UPDATED = '_x.ai/mcp/servers_updated';
const SERVER_STATUS = '_x.ai/mcp/server_status';
const INSPECT_TIMEOUT_MS = 15_000;

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function listOf(names: Iterable<string>): string {
  const all = [...names];
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}` : all[0] ?? '';
}

/** What one Grok process has reported about its tool servers. Reset at each spawn. */
export class GrokLinearServerWatch {
  private listed = false;
  private readonly linear = new Set<string>();

  reset(): void {
    this.listed = false;
    this.linear.clear();
  }

  observe(method: string, params: unknown): void {
    if (method === SERVERS_UPDATED) {
      const servers = recordOf(params)['mcpServers'];
      if (!Array.isArray(servers)) return;
      this.listed = true;
      for (const server of servers) {
        const name = recordOf(server)['name'];
        if (cliServerReachesLinear(typeof name === 'string' ? name : '', server)) this.linear.add(String(name));
      }
    } else if (method === SERVER_STATUS) {
      const name = recordOf(params)['name'];
      if (typeof name === 'string' && cliServerReachesLinear(name, undefined)) this.linear.add(name);
    }
  }

  /** Once a process has reported a Linear server it keeps the refusal: Harness can't tell it has really gone. */
  assertClosed(): void {
    if (this.linear.size > 0) {
      throw new Error(`Grok can't work on a Linear ticket here: it loaded the tool server${this.linear.size > 1 ? 's' : ''} `
        + `${listOf(this.linear)}, which reach${this.linear.size > 1 ? '' : 'es'} Linear, and Harness can't switch a server `
        + 'off for one Grok session. Remove it from Grok\'s, the project\'s or Claude\'s and Cursor\'s settings, or use another provider.');
    }
    if (!this.listed) {
      throw new Error('Grok didn\'t report which tool servers it loaded, so Harness can\'t check that this session has no '
        + 'Linear tools. Use another provider for Linear tickets.');
    }
  }
}

/** A plugin's servers in a shape Harness doesn't know, which it treats as reaching Linear rather than skip. */
const UNREADABLE_SERVERS = '(a server list Harness can\'t read)';

/**
 * The servers a plugin brings: its `.mcp.json` (servers at the top level or under `mcpServers`) and each manifest's
 * `mcpServers`, which may also name another file, or several, in the plugin folder.
 */
function pluginServers(pluginPath: string): [string, unknown][] {
  const read = (file: string): unknown => {
    try {
      return JSON.parse(readFileSync(join(pluginPath, file), 'utf-8'));
    } catch {
      // Missing or unreadable: Grok reads no servers from it either.
      return undefined;
    }
  };
  const serversIn = (value: unknown): [string, unknown][] => {
    if (value === undefined) return [];
    if (typeof value === 'string') return serversOfFile(value);
    if (Array.isArray(value)) return value.flatMap(serversIn);
    if (value && typeof value === 'object') return Object.entries(value as Record<string, unknown>);
    return [[UNREADABLE_SERVERS, value]];
  };
  const seen = new Set<string>();
  const serversOfFile = (file: string): [string, unknown][] => {
    // A file that names itself, or two that name each other, is a list Harness can't read.
    if (seen.has(join(pluginPath, file))) return [[UNREADABLE_SERVERS, file]];
    seen.add(join(pluginPath, file));
    const content = read(file);
    if (content === undefined) return [];
    const record = recordOf(content);
    return serversIn('mcpServers' in record ? record['mcpServers'] : content);
  };
  return [
    ...serversOfFile('.mcp.json'),
    ...['plugin.json', '.grok-plugin/plugin.json', '.claude-plugin/plugin.json']
      .flatMap((manifest) => serversIn(recordOf(read(manifest))['mcpServers'])),
  ];
}

/** Refuses the start when a plugin Grok will load brings a server that reaches Linear. */
export async function assertNoGrokLinearPlugins(params: {
  command: string;
  workingDirectory: string;
  env: NodeJS.ProcessEnv;
}): Promise<void> {
  const spawnOptions = buildCliSpawnOptions({ ...getSafeEnvForTrustedProcess(), ...params.env });
  const command = new PosixSpawnCommandResolver().resolve(params.command, spawnOptions.env);
  let report: Record<string, unknown>;
  try {
    report = recordOf(JSON.parse(await new Promise<string>((resolve, reject) => {
      execFile(command, ['inspect', '--json'], {
        cwd: params.workingDirectory, env: spawnOptions.env, timeout: INSPECT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024,
      }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    })));
  } catch {
    throw new Error('Harness couldn\'t read which plugins Grok loads (`grok inspect`), so it can\'t check that this session '
      + 'has no Linear tools. Use another provider for Linear tickets.');
  }
  const plugins = Array.isArray(report['plugins']) ? report['plugins'].map(recordOf) : [];
  for (const plugin of plugins) {
    if (plugin['enabled'] === false || typeof plugin['path'] !== 'string') continue;
    const linear = pluginServers(plugin['path'])
      .filter(([name, server]) => name === UNREADABLE_SERVERS || cliServerReachesLinear(name, server)).map(([name]) => name);
    if (linear.length > 0) {
      throw new Error(`Grok can't work on a Linear ticket here: its plugin ${String(plugin['name'])} brings the tool `
        + `server${linear.length > 1 ? 's' : ''} ${listOf(linear)}, which reach${linear.length > 1 ? '' : 'es'} Linear. `
        + 'Turn the plugin off or use another provider.');
    }
  }
}
