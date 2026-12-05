import { parseTOML } from 'toml-eslint-parser';
import { cliServerReachesLinear } from '../../../../shared/utils/linear-reach';
import { collectServers, stringArray, stringValue } from './codex-claude-mcp-policy';
import { removeCodexMcpServers } from './codex-mcp-config-merge';

/**
 * Codex's app connectors (its `codex_apps` server) carry Linear's tools from James's ChatGPT account: 91 of its 776
 * tools on 5 December 2026. Switching the single Linear app off does not remove them (Codex 0.174.0), so a Linear
 * ticket session runs with no app connectors (`scripts/probe-linear-tools.ts`).
 */
export const CODEX_APPS_OFF_OVERRIDE = 'features.apps=false';

/**
 * Leaves every Linear server out of the configuration Harness writes for a Codex session working on a Linear ticket
 * (`linear-run-session.ts`): a server named for Linear, or one whose address or program arguments are Linear's
 * (`cliServerReachesLinear`). Harness's own connectors never reach such a session; Codex's app connectors are switched
 * off separately (`features.apps=false` in `adapter-factory.ts`).
 */
export function dropLinearMcpServers(config: string): string {
  const linear = new Set<string>();
  for (const [name, properties] of collectServers(parseTOML(config, { tomlVersion: '1.1' }))) {
    const server = {
      url: stringValue(properties.get('url')?.node.value),
      command: stringValue(properties.get('command')?.node.value),
      args: stringArray(properties.get('args')?.node.value),
    };
    if (cliServerReachesLinear(name, server)) linear.add(name);
  }
  return linear.size === 0 ? config : removeCodexMcpServers(config, (name) => linear.has(name));
}
