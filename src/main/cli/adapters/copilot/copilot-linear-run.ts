/**
 * Keeps Linear's tools away from a Copilot session working on a Linear ticket (`linear-run-session.ts`).
 *
 * Two rules, both James's (8 December 2026):
 *  - Only a personal Copilot account may work on a Linear ticket. The work (enterprise) seats are licensed for that
 *    employer's work alone, so `assertCopilotLinearAccount` refuses any profile not marked `personal`.
 *  - No Linear tool server may load. Copilot loads servers from the account's `mcp-config.json`, the project's
 *    `.mcp.json` or `.github/mcp.json` (trusted folders only) and installed plugins, and `copilot mcp list --json`
 *    lists all three for a given `--config-dir` and folder. `--disable-mcp-server <name>` switches one off for a
 *    single run. Tested with Copilot 1.0.122 on 8 December 2026: an ACP session started stand-in servers from all three
 *    places exactly when the list showed them on, and none once each was named with that switch. Copilot's ACP
 *    session reports no server list, so the list is read before the session starts, the switches are added, and the
 *    list is read again with them; any Linear server still on, or a list Harness can't read, stops the start.
 * Harness's own servers never reach a Linear run session (`orchestrator-injection-reader.ts`).
 */
import { execFile } from 'node:child_process';
import type { CopilotCliLaunchConfig } from '../../copilot-cli-launch';
import { cliServerReachesLinear } from '../../../../shared/utils/linear-reach';
import type { CopilotAccountProfile, ResolvedCopilotAccountRoute } from '../../../../shared/types/copilot-account.types';
import { getSafeEnvForTrustedProcess } from '../../../security/env-filter';
import { buildCliSpawnOptions } from '../../cli-environment';
import { resolveWindowsSpawn } from '../windows-cli-spawn';

const DISABLE_FLAG = '--disable-mcp-server';
const LIST_TIMEOUT_MS = 15_000;

/** Refuses unless the session's Copilot account is a personal one Harness knows. */
export function assertCopilotLinearAccount(
  route: ResolvedCopilotAccountRoute,
  profiles: readonly CopilotAccountProfile[],
): void {
  const profile = profiles.find((candidate) => candidate.id === route.profileId);
  if (profile?.accountKind === 'personal') return;
  const name = profile?.label ?? route.profileLabel ?? route.profileId;
  throw new Error(`Copilot can only work on a Linear ticket with a personal Copilot account, and this session would use `
    + `"${name}"${profile ? ', a work account' : ', which Harness has no record of'}. Choose a personal Copilot account `
    + 'for the run, or another provider.');
}

/** The names of the servers in a `copilot mcp list --json` report whose entry reaches Linear, with each one's state. */
export function linearServersInReport(stdout: string): Map<string, boolean> {
  let servers: unknown;
  try {
    servers = (JSON.parse(stdout) as { mcpServers?: unknown }).mcpServers;
  } catch {
    servers = undefined;
  }
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    throw new Error('Harness couldn\'t read which tool servers Copilot loads (`copilot mcp list`), so it can\'t check '
      + 'that this session has no Linear tools. Use another provider for Linear tickets.');
  }
  const linear = new Map<string, boolean>();
  for (const [name, entry] of Object.entries(servers)) {
    if (!cliServerReachesLinear(name, entry)) continue;
    // Anything but an explicit `false` counts as on.
    linear.set(name, (entry as { enabled?: unknown } | null)?.enabled !== false);
  }
  return linear;
}

export interface CopilotLinearServerParams {
  /** The array the adapter spawns from; the switches are put in it in place of any earlier ones. */
  args: string[];
  launch: CopilotCliLaunchConfig;
  homeDir: string;
  workingDirectory: string;
  /** The session's environment overlay, and the names the adapter removes from the result. */
  env: Record<string, string>;
  envRemove: readonly string[];
}

function listServers(params: CopilotLinearServerParams, disabled: readonly string[]): Promise<string> {
  const spawnOptions = buildCliSpawnOptions({ ...getSafeEnvForTrustedProcess(), ...params.env });
  const env = { ...(spawnOptions.env ?? process.env) };
  for (const key of params.envRemove) delete env[key];
  const target = resolveWindowsSpawn(
    params.launch.command,
    [
      ...params.launch.argsPrefix,
      '--no-auto-update',
      '--config-dir', params.homeDir,
      ...disabled.flatMap((name) => [DISABLE_FLAG, name]),
      'mcp', 'list', '--json',
    ],
    Boolean(spawnOptions.shell),
    env,
  );
  return new Promise((resolve, reject) => {
    const child = execFile(target.command, target.args, {
      ...spawnOptions, env, shell: target.shell, cwd: params.workingDirectory, encoding: 'utf8',
      timeout: LIST_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024,
    }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    // Nothing to answer: a `gh copilot` install prompt must not wait out the timeout.
    child.stdin?.end();
  });
}

async function readLinearServers(params: CopilotLinearServerParams, disabled: readonly string[]): Promise<Map<string, boolean>> {
  let stdout: string;
  try {
    stdout = await listServers(params, disabled);
  } catch {
    stdout = '';
  }
  return linearServersInReport(stdout);
}

/**
 * Switches every Linear server off for this start and checks Copilot agrees. Run at each spawn (respawns and resumes
 * included), since the account's, project's and plugins' servers can change between them.
 */
export async function closeCopilotLinearServers(params: CopilotLinearServerParams): Promise<void> {
  for (let index = params.args.length - 2; index >= 0; index -= 1) {
    if (params.args[index] === DISABLE_FLAG) params.args.splice(index, 2);
  }
  const names = [...(await readLinearServers(params, [])).keys()];
  if (names.length === 0) return;
  const stillOn = [...(await readLinearServers(params, names))].filter(([, on]) => on).map(([name]) => name);
  if (stillOn.length > 0) {
    const named = stillOn.length > 1
      ? `servers ${stillOn.slice(0, -1).join(', ')} and ${stillOn[stillOn.length - 1]}, which reach`
      : `server ${stillOn[0]}, which reaches`;
    throw new Error(`Copilot can't work on a Linear ticket here: it would still load the tool ${named} Linear. `
      + 'Use another provider for Linear tickets.');
  }
  params.args.push(...names.flatMap((name) => [DISABLE_FLAG, name]));
}

/** The adapter's `prepareSpawn` for a Linear run session: Linear servers closed first, then the usual preparation. */
export function withCopilotLinearServersClosed(
  prepare: () => Promise<() => void>,
  params: CopilotLinearServerParams,
): () => Promise<() => void> {
  return async () => {
    await closeCopilotLinearServers(params);
    return prepare();
  };
}
