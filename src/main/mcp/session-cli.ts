/**
 * `aio-mcp session set-provider <session-id> <provider> [--model <model>]`: moves a session this session started to
 * another provider, as the provider picker in that session's composer does (James, 7 December 2026: "why can't you add
 * a command line way of doing this"). It goes through the same step as the picker, so every refusal the picker gets
 * comes back here in the same words (`session-cli-operations.ts` lists them).
 *
 * Only a session whose parent is the calling session can be moved. A Plan Queue worker, checker or triage session is
 * refused, because its run chose its provider.
 *
 * `aio-mcp session set-account <session-id> <account>` moves a session to another account of the provider it is on, as
 * the account picker does (James, 29 December 2026: "cant you swap the account yourself using CLI or something"). It
 * also takes a session James named by its id in a message he typed in the calling session.
 */
import { z } from 'zod';
import { InstanceChangeProviderSchema } from '@contracts/schemas/instance';
import { RequiredModelIdSchema } from '@contracts/schemas/common';
import { OrchestratorToolsRpcClient, type OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';

export const SESSION_CLI_METHODS = {
  setProvider: 'orchestrator_tools.session.set_provider',
  setAccount: 'orchestrator_tools.session.set_account',
  rehide: 'orchestrator_tools.session.rehide',
} as const;

export const SessionCliRehidePayloadSchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
}).strict();
export const SessionCliRehideResultSchema = SessionCliRehidePayloadSchema.extend({ changed: z.boolean() });

export const SessionCliSetProviderPayloadSchema = z.object({
  sessionId: z.string().min(1).max(200),
  provider: InstanceChangeProviderSchema,
  model: RequiredModelIdSchema.optional(),
}).strict();

export const SessionCliSetProviderResultSchema = z.object({
  sessionId: z.string(),
  provider: z.string(),
  /** True when the session was busy, so the move waits for its turn to end. */
  waitsForTurn: z.boolean(),
}).strict();

export const SessionCliSetAccountPayloadSchema = z.object({
  sessionId: z.string().min(1).max(200),
  /** The account's name on the Accounts page, or its id. */
  account: z.string().trim().min(1).max(200),
}).strict();

export const SessionCliSetAccountResultSchema = z.object({
  sessionId: z.string(),
  /** The account's name on the Accounts page. */
  account: z.string(),
  /** True when the session is busy, asleep or used by a loop, so the move waits until it is free. */
  waits: z.boolean(),
}).strict();

export type SessionCliSetProviderPayload = z.infer<typeof SessionCliSetProviderPayloadSchema>;
export type SessionCliSetProviderResult = z.infer<typeof SessionCliSetProviderResultSchema>;
export type SessionCliSetAccountPayload = z.infer<typeof SessionCliSetAccountPayloadSchema>;
export type SessionCliSetAccountResult = z.infer<typeof SessionCliSetAccountResultSchema>;

/** Parent-process side, injected into the RPC server so the CLI bundle never imports the instance manager. */
export interface SessionCliOperations {
  rehide(callerInstanceId: string, payload: z.infer<typeof SessionCliRehidePayloadSchema>): Promise<z.infer<typeof SessionCliRehideResultSchema>>;
  setProvider(callerInstanceId: string, payload: SessionCliSetProviderPayload): Promise<SessionCliSetProviderResult>;
  setAccount(callerInstanceId: string, payload: SessionCliSetAccountPayload): Promise<SessionCliSetAccountResult>;
}

/** Moving an idle session restarts its CLI on the new provider or account before the answer comes back. */
const MOVE_TIMEOUT_MS = 300_000;

const USAGE = 'Usage: aio-mcp session set-provider <session-id> <provider> [--model <model>] [--json]\n'
  + '       aio-mcp session set-account <session-id> <account> [--json]\n'
  + '       aio-mcp session rehide <session-id> [--json]\n'
  + 'rehide restores the hidden setting on a running temporary check started by an agent. Use only when asked.\n'
  + 'A check stays visible while open or waiting for you. Sessions you took over stay visible.\n'
  + 'set-provider moves a session this session started to another provider, as the provider picker in its message box does.\n'
  + 'set-account moves a session to another account of the same provider, as the account picker does. It works on a session\n'
  + 'this session started, or one the user named by its id in a message here. <account> is its name in Settings > Accounts.\n'
  + 'A busy session moves when its turn ends. Plan Queue sessions are refused: change the run\'s routing instead.\n'
  + `Providers: ${InstanceChangeProviderSchema.options.join(', ')}.\n`;

export async function runSessionCli(argv: readonly string[], deps: {
  client?: OrchestratorToolsRpcClientLike; stdout?: (text: string) => void;
} = {}): Promise<void> {
  const stdout = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') {
    stdout(USAGE);
    return;
  }
  if (command !== 'set-provider' && command !== 'set-account' && command !== 'rehide') throw new Error(`Unknown session command: ${command}. ${USAGE}`);
  if (argv.includes('--help') || argv.includes('-h')) {
    stdout(USAGE);
    return;
  }
  const connect = (): OrchestratorToolsRpcClientLike => deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs: MOVE_TIMEOUT_MS });
  if (command === 'rehide') {
    const ids = argv.slice(1).filter(arg => arg !== '--json');
    if (ids.length !== 1 || ids[0]!.startsWith('-')) throw new Error(USAGE);
    const payload = SessionCliRehidePayloadSchema.parse({ sessionId: ids[0] });
    const result = SessionCliRehideResultSchema.parse(await connect().call(SESSION_CLI_METHODS.rehide, payload));
    stdout(argv.includes('--json') ? `${JSON.stringify(result, null, 2)}\n`
      : `Session ${result.sessionId} ${result.changed ? 'is now' : 'was already'} marked hidden.\n`);
    return;
  }
  if (command === 'set-account') {
    const { json, payload } = parseSetAccountArgs(argv.slice(1));
    const result = SessionCliSetAccountResultSchema.parse(await connect().call(SESSION_CLI_METHODS.setAccount, payload));
    stdout(json ? `${JSON.stringify(result, null, 2)}\n` : `${result.waits
      ? `Session ${result.sessionId} hasn't moved yet. It is set to move to ${result.account} once it is free, or after it next wakes if it is asleep. `
        + 'If it can\'t start again on its current account first, the move is dropped.'
      : `Session ${result.sessionId} is now on ${result.account}.`}\n`);
    return;
  }
  const { json, payload } = parseSetProviderArgs(argv.slice(1));
  const result = SessionCliSetProviderResultSchema.parse(await connect().call(SESSION_CLI_METHODS.setProvider, payload));
  stdout(json ? `${JSON.stringify(result, null, 2)}\n` : `${result.waitsForTurn
    ? `Session ${result.sessionId} is busy; it moves to ${result.provider} when its turn ends.`
    : `Session ${result.sessionId} now runs on ${result.provider}.`}\n`);
}

function parseSetAccountArgs(argv: readonly string[]): { json: boolean; payload: SessionCliSetAccountPayload } {
  const positional = argv.filter((arg) => arg !== '--json');
  const option = positional.find((arg) => arg.startsWith('-'));
  if (option) throw new Error(`Unknown session set-account option: ${option}`);
  if (positional.length !== 2) throw new Error(USAGE);
  return { json: argv.includes('--json'), payload: SessionCliSetAccountPayloadSchema.parse({ sessionId: positional[0], account: positional[1] }) };
}

function parseSetProviderArgs(argv: readonly string[]): { json: boolean; payload: SessionCliSetProviderPayload } {
  let json = false;
  let model: string | undefined;
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--json') json = true;
    else if (arg === '--model') {
      model = argv[index + 1];
      if (!model) throw new Error('--model needs a model id.');
      index += 1;
    } else if (arg.startsWith('-')) throw new Error(`Unknown session set-provider option: ${arg}`);
    else positional.push(arg);
  }
  if (positional.length !== 2) throw new Error(USAGE);
  if (!InstanceChangeProviderSchema.safeParse(positional[1]).success) throw new Error(`${positional[1]} is not a provider Harness knows. ${USAGE}`);
  return { json, payload: SessionCliSetProviderPayloadSchema.parse({ sessionId: positional[0], provider: positional[1], ...(model ? { model } : {}) }) };
}
