/**
 * Takes Linear's tool servers away from an OpenCode session working on a Linear ticket (`linear-run-session.ts`).
 *
 * OpenCode reads servers from its global, project and `.opencode` configuration. Harness's own layer
 * (`OPENCODE_CONFIG_CONTENT`) merges over those for this one process, so each server that reaches Linear
 * (`cliServerReachesLinear`, projected in `opencode-config-shapes.ts`) is switched off there with `enabled: false`.
 * Proved with OpenCode 1.19.6 on 7 December 2026: `GET /mcp` on `opencode serve` reported a project server named
 * `linear` as `connected` without the layer and `disabled` with it (`scripts/probe-linear-tools.ts`). A system or
 * managed configuration outranks the layer, so the start is refused if the final read still has one switched on.
 *
 * A plugin is code that can add tools Harness cannot list, so one whose name or path mentions Linear refuses the
 * start, as Claude's plugins are matched by name (`claude-linear-denials.ts`). OpenCode 2 reads configuration through
 * another API whose server entries are not proved, so these sessions run on OpenCode 1.
 */
import { openCodeRecord } from './opencode-config-shapes';

export const OPENCODE_LINEAR_RUN_NEEDS_V1 =
  'A session working on a Linear ticket runs on OpenCode 1, so it can\'t fork a session or add folders, '
  + 'which need OpenCode 2. Harness has not yet proved it can take Linear\'s tools away on OpenCode 2.';

/** Switches off, in this session's own configuration layer, every server the effective configuration has at Linear. */
export function closeOpenCodeLinearServers(config: Record<string, unknown>, effective: Record<string, unknown>): void {
  const names = Object.keys(openCodeRecord(effective['linearServers']));
  if (names.length === 0) return;
  const servers = openCodeRecord(config['mcp']);
  config['mcp'] = {
    ...servers,
    ...Object.fromEntries(names.map((name) => [name, { ...openCodeRecord(servers[name]), enabled: false }])),
  };
}

/** Refuses the start when the final configuration still gives the session a way to Linear. */
export function assertOpenCodeLinearClosed(verified: Record<string, unknown>): void {
  const open = Object.entries(openCodeRecord(verified['linearServers']))
    .filter(([, server]) => openCodeRecord(server)['enabled'] !== false)
    .map(([name]) => name);
  if (open.length > 0) {
    throw new Error(`OpenCode can't work on a Linear ticket here: a system or managed OpenCode configuration keeps `
      + `${open.length === 1 ? 'the tool server' : 'the tool servers'} ${open.join(', ')} switched on, `
      + 'and Harness can\'t switch it off for one session. Remove it there or use another provider.');
  }
  if (verified['linearPlugin'] === true) {
    throw new Error('OpenCode can\'t work on a Linear ticket here: its configuration loads a plugin that names Linear, '
      + 'and Harness can\'t take a plugin\'s tools away. Remove the plugin or use another provider.');
  }
}
