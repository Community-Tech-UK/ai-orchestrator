import { z } from 'zod';
import { OrchestratorToolsRpcClient, type OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';
import { ADMIN_ACTIONS, ADMIN_ACTION_NODES, AdminActionResultSchema } from '../admin-actions/admin-action-allow-list';

export const ADMIN_ACTION_CLI_METHODS = {
  run: 'orchestrator_tools.admin_action.run',
} as const;

/** The CLI only passes the words through; the app checks them against the allow-list and logs every refusal. */
export const AdminActionCliPayloadSchema = z.object({
  node: z.string(),
  action: z.string(),
  path: z.string().optional(),
}).strict();

/** Approval (5 min, which James can extend), then up to a minute or two on the machine itself. */
const RUN_TIMEOUT_MS = 10 * 60_000;
const TIMEOUT_MESSAGE = 'Stopped waiting after 10 minutes. Ask James whether he approved it, and check the machine, before trying again.';

const USAGE = [
  'Usage: aio-mcp admin-action <computer> <action> [<folder>] [--json]',
  '',
  'Asks James in Harness to approve one administrator action on one of his own computers, then runs it.',
  'Only these combinations are allowed; anything else is refused with no approval request:',
  ...ADMIN_ACTION_NODES.map(node => `  ${node}: ${ADMIN_ACTIONS.filter(action => (node === 'ct-test-mac') === action.startsWith('macos-')).join(', ')}`),
  'macos-spotlight-exclude-path needs a full folder path inside /Users/suas/remote-checks, /Users/suas/remote-ios or /Users/suas/work.',
  'macos-restart-log only reads: recent boot times and restart and FileVault log lines, printed back to you.',
  'macos-authrestart restarts the test Mac with a FileVault authenticated restart, so it comes back signed in. It refuses, without restarting, if the Mac cannot do one.',
  'It stays off until James turns on "Administrator actions" in Harness Settings. Each action asks him first and is logged.',
  'Passwords are never shown to you. It waits for his answer (up to 10 minutes), so use your longest command timeout.',
  '',
].join('\n');

export async function runAdminActionCli(argv: readonly string[], deps: {
  client?: OrchestratorToolsRpcClientLike; stdout?: (text: string) => void; deadline?: AbortSignal;
} = {}): Promise<void> {
  const stdout = deps.stdout ?? (text => { process.stdout.write(text); });
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    stdout(USAGE);
    return;
  }
  const json = argv.includes('--json');
  const words = argv.filter(arg => arg !== '--json');
  const flag = words.find(arg => arg.startsWith('-'));
  if (flag) throw new Error(`Unknown option ${flag}.\n${USAGE}`);
  const [node, action, path, ...extra] = words;
  if (!node || !action || extra.length > 0) throw new Error(`Give a computer and an action, and a folder only where the action needs one.\n${USAGE}`);
  const payload = AdminActionCliPayloadSchema.parse({ node, action, ...(path === undefined ? {} : { path }) });
  const client = deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs: RUN_TIMEOUT_MS + 60_000 });
  const deadline = deps.deadline ?? AbortSignal.timeout(RUN_TIMEOUT_MS);
  let response: unknown;
  try {
    response = await client.call(ADMIN_ACTION_CLI_METHODS.run, payload, { signal: deadline });
  } catch (error) {
    if (deadline.aborted) throw new Error(TIMEOUT_MESSAGE, { cause: error });
    throw error;
  }
  const result = AdminActionResultSchema.parse(response);
  stdout(json ? `${JSON.stringify(result, null, 2)}\n` : `${result.summary}\n${result.output === undefined ? '' : `${result.output}\n`}`);
}
