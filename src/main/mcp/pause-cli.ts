import { z } from 'zod';
import { OWNER_CONTROL_METHODS, requestOwnerControl, type OwnerControlMethod, type OwnerControlReply } from '../global-pause/owner-control';
import { defaultHarnessDataDir } from './home-base-cli';
import { OrchestratorToolsRpcClient, type OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';

/** Deliberately excludes notes and session identities from agent-visible status. */
export const PauseCliStatusSchema = z.object({
  phase: z.enum(['none', 'holding', 'collecting', 'ready', 'resuming']),
  since: z.number().nullable(),
  reason: z.string().nullable(),
});
export const PauseCliRestartSchema = z.object({ accepted: z.literal(true), message: z.string() });
export const PAUSE_CLI_METHODS = {
  status: 'orchestrator_tools.pause.status',
  hold: 'orchestrator_tools.pause.hold',
  release: 'orchestrator_tools.pause.release',
  restart: 'orchestrator_tools.pause.restart',
} as const;

const AGENT_USAGE = 'Usage: aio-mcp pause status|hold|release|restart [--json]\n'
  + 'restart pauses every session and queue run, restarts Harness once nothing is mid-turn, then resumes everything and wakes this session with a note. It is off until James turns it on in Settings.\n'
  + 'Resume and Discard are available in Harness.\n';

const OWNER_USAGE = [
  'Usage: aio-mcp pause <command> [--data <folder>] [--json]',
  '',
  'Run outside a Harness session (a terminal on this Mac, or SSH), as the user who runs Harness:',
  '  status             What is paused now',
  '  pause-for-restart  Stop and save every session and queue run, ready for a restart',
  '  restart            Pause everything, restart Harness, then resume the work',
  '  resume             Start the paused work again',
  '  reload-window      Reload the Harness window, or open one if there is none',
  '',
  'restart and resume ask for Allow in a dialog on the Mac, unless "Let agents restart Harness when it is safe" is on.',
  '',
].join('\n');

/** A Harness session's command line gets the session's RPC environment; anything else is James's own. */
function inHarnessSession(env: Record<string, string | undefined>): boolean {
  return Boolean(env['AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET'] && env['AI_ORCHESTRATOR_INSTANCE_ID']
    && env['AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY']);
}

export async function runPauseCli(argv: readonly string[], deps: {
  client?: OrchestratorToolsRpcClientLike;
  stdout?: (text: string) => void;
  env?: Record<string, string | undefined>;
  requestOwner?: (dataDir: string, method: OwnerControlMethod) => Promise<OwnerControlReply>;
} = {}): Promise<void> {
  const stdout = deps.stdout ?? (text => { process.stdout.write(text); });
  const env = deps.env ?? process.env;
  const session = inHarnessSession(env);
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') {
    stdout(session ? AGENT_USAGE : OWNER_USAGE);
    return;
  }
  if (!session) {
    await runOwnerPauseCli(command, argv.slice(1), env, stdout, deps.requestOwner ?? requestOwnerControl);
    return;
  }
  if (command !== 'status' && command !== 'hold' && command !== 'release' && command !== 'restart') {
    throw new Error('Use pause status, hold, release or restart. Resume and Discard stay with James in Harness.');
  }
  if (argv.slice(1).some(arg => arg !== '--json')) throw new Error('The only pause option is --json.');
  const client = deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs: 10_000, env });
  if (command === 'restart') {
    const accepted = PauseCliRestartSchema.parse(await client.call(PAUSE_CLI_METHODS.restart, {}));
    stdout(argv.includes('--json') ? `${JSON.stringify(accepted, null, 2)}\n` : `${accepted.message}\n`);
    return;
  }
  const result = PauseCliStatusSchema.parse(await client.call(PAUSE_CLI_METHODS[command], {}));
  stdout(argv.includes('--json') ? `${JSON.stringify(result, null, 2)}\n`
    : `${result.phase === 'none' ? 'New work may start.' : result.phase === 'holding' ? 'Holding new work.' : 'Paused for restart. Resume in Harness.'}${result.reason ? ` ${result.reason}` : ''}\n`);
}

async function runOwnerPauseCli(
  command: string,
  rest: readonly string[],
  env: Record<string, string | undefined>,
  stdout: (text: string) => void,
  request: (dataDir: string, method: OwnerControlMethod) => Promise<OwnerControlReply>,
): Promise<void> {
  const method = OWNER_CONTROL_METHODS.find((candidate) => candidate === command);
  if (!method) {
    throw new Error(`Use pause ${OWNER_CONTROL_METHODS.join(', ')}. Run aio-mcp pause --help.`);
  }
  let json = false;
  let dataDir: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] === '--json') { json = true; continue; }
    if (rest[index] === '--data' && rest[index + 1] && !rest[index + 1].startsWith('--')) { dataDir = rest[index + 1]; index += 1; continue; }
    throw new Error('The only pause options are --data <folder> and --json.');
  }
  const reply = await request(dataDir ?? defaultHarnessDataDir(env), method);
  stdout(json ? `${JSON.stringify(reply, null, 2)}\n` : `${reply.message}\n`);
}
