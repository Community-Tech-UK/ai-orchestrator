/**
 * The `--disallowedTools` entries that take every Linear server away from a Claude session working on a Linear ticket
 * (`linear-run-session.ts`). A server-level entry (`mcp__<server>`) removes all of that server's tools: proved with
 * Claude Code 2.1.337 on 5 December 2026, where `mcp__claude_ai_Linear` removed all 84 tools of the claude.ai Linear
 * connector and left the other 288 (`scripts/probe-linear-tools.ts`).
 *
 * Claude gets servers from James's claude.ai account, from the profile's `.claude.json` (user-wide and per project),
 * from the project's `.mcp.json` and from installed plugins. Account connectors have no address Harness can read, so
 * Claude's connector is denied by the name it reports ("claude.ai Linear"); the others by name or address
 * (`cliServerReachesLinear`). Harness's own connectors never reach a Linear run session (`connector-access.ts`).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { cliServerReachesLinear } from '../../../shared/utils/linear-reach';

/** The name Claude reports for the Linear connector on James's claude.ai account. */
export const CLAUDE_ACCOUNT_LINEAR_SERVER = 'claude.ai Linear';

/** Claude's tool-name prefix for a server: every character outside `[A-Za-z0-9_-]` becomes `_`. */
export function claudeServerDenyRule(serverName: string): string {
  return `mcp__${serverName.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

export interface ClaudeConfigLocation {
  /** The profile folder the session runs under (`CLAUDE_CONFIG_DIR`), if any. */
  configDir?: string;
  homeDir: string;
  workingDirectory?: string;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    // Missing or unreadable: Claude reads nothing from it either.
    return undefined;
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/**
 * Claude in Chrome drives James's own Chrome, which is signed in to Linear as him. Like the Browser Gateway
 * (`mcp-role-policy.ts`), it cannot refuse one address, so a Linear ticket session does not get it.
 */
const CLAUDE_IN_CHROME_SERVER = 'claude-in-chrome';

export function claudeLinearDenyRules(location: ClaudeConfigLocation): string[] {
  const rules = new Set<string>([
    claudeServerDenyRule(CLAUDE_ACCOUNT_LINEAR_SERVER),
    claudeServerDenyRule(CLAUDE_IN_CHROME_SERVER),
  ]);
  const addLinear = (servers: unknown, namePrefix = '') => {
    for (const [name, server] of Object.entries(recordOf(servers))) {
      if (cliServerReachesLinear(name, server)) rules.add(claudeServerDenyRule(`${namePrefix}${name}`));
    }
  };
  const claudeDir = location.configDir ?? join(location.homeDir, '.claude');
  const claudeJson = recordOf(readJson(location.configDir
    ? join(location.configDir, '.claude.json')
    : join(location.homeDir, '.claude.json')));
  addLinear(claudeJson['mcpServers']);
  if (location.workingDirectory) {
    addLinear(recordOf(recordOf(claudeJson['projects'])[location.workingDirectory])['mcpServers']);
    addLinear(recordOf(readJson(join(location.workingDirectory, '.mcp.json')))['mcpServers']);
  }
  // A plugin's server is named `plugin:<plugin>:<server>` (Claude Code 2.1.337). Its `.mcp.json` holds the servers
  // either at the top level or under `mcpServers`. Every installed plugin counts, switched on or not, since the switch can change between spawns.
  const installed = recordOf(recordOf(readJson(join(claudeDir, 'plugins', 'installed_plugins.json')))['plugins']);
  for (const [pluginId, installs] of Object.entries(installed)) {
    const pluginName = pluginId.split('@')[0];
    for (const install of Array.isArray(installs) ? installs : [installs]) {
      const installPath = recordOf(install)['installPath'];
      if (typeof installPath !== 'string') continue;
      const mcp = recordOf(readJson(join(installPath, '.mcp.json')));
      addLinear('mcpServers' in mcp ? mcp['mcpServers'] : mcp, `plugin:${pluginName}:`);
      // A plugin may also list its servers in its manifest instead.
      addLinear(recordOf(readJson(join(installPath, '.claude-plugin', 'plugin.json')))['mcpServers'], `plugin:${pluginName}:`);
    }
  }
  return [...rules];
}
