import { z } from 'zod';
import { OrchestratorToolsRpcClient, type OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';

export const MICROSOFT365_CLI_METHODS = {
  add: 'orchestrator_tools.microsoft365.add',
  rename: 'orchestrator_tools.microsoft365.rename',
} as const;

const ConnectorNameSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, 'Use up to 64 letters, numbers or hyphens for the connector name.');

export const Microsoft365CliAddPayloadSchema = z.object({
  name: ConnectorNameSchema,
  mailEnabled: z.boolean(),
}).strict();

export const Microsoft365CliAddResultSchema = z.object({
  name: z.string(),
  username: z.string(),
  mailEnabled: z.boolean(),
  agentsMayWrite: z.boolean(),
}).strict();

export const Microsoft365CliRenamePayloadSchema = z.object({
  name: ConnectorNameSchema,
  newName: ConnectorNameSchema,
}).strict();

export const Microsoft365CliRenameResultSchema = z.object({
  name: z.string(),
  previousName: z.string(),
  /** Absent when the account is no longer signed in on this Harness. */
  username: z.string().optional(),
}).strict();

/**
 * Approval (5 min, which James can extend), browser sign-in (5 min), then the
 * sign-in code fallback (Microsoft keeps codes for about 15 min). Sign-in is
 * not cancelled when this command stops waiting, so a late finish still adds
 * the connector; the timeout message says so.
 */
const ADD_TIMEOUT_MS = 30 * 60_000;
const ADD_TIMEOUT_MESSAGE = 'Stopped waiting after 30 minutes. If James is still finishing the Microsoft sign-in, '
  + 'the connector appears once he does. Check with him, or the Connectors screen, before trying again.';
/** Approval only (5 min, which James can extend); the rename itself is immediate. */
const RENAME_TIMEOUT_MS = 10 * 60_000;
const RENAME_TIMEOUT_MESSAGE = 'Stopped waiting after 10 minutes, and the request was withdrawn. '
  + 'Check the name on the Connectors screen before trying again.';

const USAGE = [
  'Usage: aio-mcp microsoft365 add <connector-name> [--mail] [--json]',
  '       aio-mcp microsoft365 rename <current-name> <new-name> [--json]',
  '',
  'add asks James in Harness to approve adding a Microsoft 365 account as a connector.',
  'After approval, Microsoft sign-in opens in his browser; he completes it himself.',
  'Use a name such as m365-fortitude. --mail adds email reading and drafting.',
  'It waits until James approves and finishes signing in (up to 30 minutes), so run it in the',
  'background or with your longest command timeout. Stopped before he approves, the request',
  'disappears from Harness; stopped after, a sign-in he finishes still adds the connector.',
  'Whether agents may write (calendar changes, sending mail) stays James\'s choice on the connector.',
  '',
  'rename asks James to approve giving an existing Microsoft 365 connector a new name. No sign-in is',
  'needed: the account, email access and write permission stay as they are. It waits for his answer',
  '(up to 10 minutes). New sessions get its tools under the new name; sessions already running lose',
  'them. Allow rules James saved for a tool by its full name (mcp__<old-name>__...) do not carry over.',
  '',
].join('\n');

interface CliDeps { client?: OrchestratorToolsRpcClientLike; stdout?: (text: string) => void; deadline?: AbortSignal }

export async function runMicrosoft365Cli(argv: readonly string[], deps: CliDeps = {}): Promise<void> {
  const stdout = deps.stdout ?? (text => { process.stdout.write(text); });
  const [command, ...args] = argv;
  if (!command || command === '--help' || command === '-h') {
    stdout(USAGE);
    return;
  }
  if (command === 'add') return runAdd(args, deps, stdout);
  if (command === 'rename') return runRename(args, deps, stdout);
  throw new Error(`Unknown command "${command}".\n${USAGE}`);
}

async function runAdd(args: readonly string[], deps: CliDeps, stdout: (text: string) => void): Promise<void> {
  const [name, ...options] = args;
  if (!name || name.startsWith('-')) throw new Error(`Give the connector a name.\n${USAGE}`);
  assertKnownOptions(options, ['--mail', '--json']);
  const parsed = Microsoft365CliAddPayloadSchema.safeParse({ name, mailEnabled: options.includes('--mail') });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Invalid connector name.');
  const response = await callWithDeadline(MICROSOFT365_CLI_METHODS.add, parsed.data, ADD_TIMEOUT_MS, ADD_TIMEOUT_MESSAGE, deps);
  const result = Microsoft365CliAddResultSchema.parse(response);
  if (options.includes('--json')) {
    stdout(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  stdout(`Added ${result.name} for ${result.username}${result.mailEnabled ? ' with email' : ''}. `
    + (result.agentsMayWrite
      ? 'Agents may write to this account; each change still needs James\'s approval.\n'
      : 'Agents can read only, until James allows writing on the connector.\n')
    + 'New sessions get the connector; sessions already running do not.\n');
}

async function runRename(args: readonly string[], deps: CliDeps, stdout: (text: string) => void): Promise<void> {
  const [name, newName, ...options] = args;
  if (!name || name.startsWith('-') || !newName || newName.startsWith('-')) {
    throw new Error(`Give the connector's current name and its new name.\n${USAGE}`);
  }
  assertKnownOptions(options, ['--json']);
  const parsed = Microsoft365CliRenamePayloadSchema.safeParse({ name, newName });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Invalid connector name.');
  const response = await callWithDeadline(MICROSOFT365_CLI_METHODS.rename, parsed.data, RENAME_TIMEOUT_MS, RENAME_TIMEOUT_MESSAGE, deps);
  const result = Microsoft365CliRenameResultSchema.parse(response);
  if (options.includes('--json')) {
    stdout(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  stdout(`Renamed ${result.previousName} to ${result.name}${result.username ? ` (${result.username})` : ''}. `
    + 'The sign-in and write permission are unchanged.\n'
    + 'New sessions get its tools under the new name; sessions already running lose them.\n');
}

function assertKnownOptions(options: readonly string[], allowed: readonly string[]): void {
  const unknown = options.filter(option => !allowed.includes(option));
  if (unknown.length > 0) throw new Error(`Unknown option ${unknown.join(', ')}.\n${USAGE}`);
}

async function callWithDeadline(
  method: string, payload: Record<string, unknown>, timeoutMs: number, timeoutMessage: string, deps: CliDeps,
): Promise<unknown> {
  // The client's own limit sits beyond the deadline so the plain timeout message always wins.
  const client = deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs: timeoutMs + 60_000 });
  const deadline = deps.deadline ?? AbortSignal.timeout(timeoutMs);
  try {
    return await client.call(method, payload, { signal: deadline });
  } catch (error) {
    if (deadline.aborted) throw new Error(timeoutMessage, { cause: error });
    throw error;
  }
}
