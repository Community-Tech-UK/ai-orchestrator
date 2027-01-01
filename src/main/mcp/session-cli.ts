/** Authenticated session commands. The parent process checks the opener and applies the composer's rules. */
import { z } from 'zod';
import { InstanceChangeProviderSchema } from '@contracts/schemas/instance';
import { RequiredModelIdSchema } from '@contracts/schemas/common';
import { OrchestratorToolsRpcClient, type OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';

export const SESSION_CLI_METHODS = {
  setProvider: 'orchestrator_tools.session.set_provider',
  setAccount: 'orchestrator_tools.session.set_account',
  send: 'orchestrator_tools.session.send',
  setAutoApprove: 'orchestrator_tools.session.set_auto_approve',
  closeCheck: 'orchestrator_tools.session.close_check',
  listOpened: 'orchestrator_tools.session.list_opened',
  rehide: 'orchestrator_tools.session.rehide',
} as const;

export const SessionIdPayloadSchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
}).strict();
export const SessionCliRehideResultSchema = SessionIdPayloadSchema.extend({ changed: z.boolean() });

export const SessionSendSchema = SessionIdPayloadSchema.extend({ message: z.string().max(32_768).regex(/\S/) });
export const SessionAutoApproveSchema = SessionIdPayloadSchema.extend({ enabled: z.boolean() });
export const SessionAutoApproveResultSchema = SessionAutoApproveSchema.extend({ waitsForTurn: z.boolean() });
export const SessionListPayloadSchema = z.strictObject({});
export const OpenedSessionsSchema = z.array(SessionIdPayloadSchema.extend({
  openedId: z.string(), kind: z.enum(['project', 'trial']), provider: z.string(), status: z.string(), autoApprove: z.boolean(),
}));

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
  send(callerInstanceId: string, payload: z.infer<typeof SessionSendSchema>): Promise<z.infer<typeof SessionIdPayloadSchema>>;
  setAutoApprove(callerInstanceId: string, payload: z.infer<typeof SessionAutoApproveSchema>): Promise<z.infer<typeof SessionAutoApproveResultSchema>>;
  closeCheck(callerInstanceId: string, payload: z.infer<typeof SessionIdPayloadSchema>): Promise<z.infer<typeof SessionIdPayloadSchema>>;
  listOpened(callerInstanceId: string): Promise<z.infer<typeof OpenedSessionsSchema>>;
  rehide(callerInstanceId: string, payload: z.infer<typeof SessionIdPayloadSchema>): Promise<z.infer<typeof SessionCliRehideResultSchema>>;
  setProvider(callerInstanceId: string, payload: SessionCliSetProviderPayload): Promise<SessionCliSetProviderResult>;
  setAccount(callerInstanceId: string, payload: SessionCliSetAccountPayload): Promise<SessionCliSetAccountResult>;
}

/** Moving an idle session restarts its CLI on the new provider or account before the answer comes back. */
const MOVE_TIMEOUT_MS = 300_000;

const USAGE = 'Usage: aio-mcp session set-provider <session-id> <provider> [--model <model>] [--json]\n'
  + '       aio-mcp session set-account <session-id> <account> [--json]\n'
  + '       aio-mcp session send <session-id> <message> [--json]\n'
  + '       aio-mcp session set-auto-approve <session-id> on|off [--json]\n'
  + '       aio-mcp session list-opened [--json]\n'
  + '       aio-mcp session close-check <session-id> [--json]\n'
  + '       aio-mcp session rehide <session-id> [--json]\n'
  + 'rehide restores the hidden setting on a running temporary check started by an agent. Use only when asked.\n'
  + 'A check stays visible while open or waiting for you. Sessions you took over stay visible.\n'
  + 'set-provider and set-account work on your children and sessions you opened with account_trial or start_project_session.\n'
  + 'Use an ID the user typed here only when they asked for that switch, never for reading or diagnosis.\n'
  + 'The ID alone does not prove permission. Use the account name in Settings > Accounts or its ID.\n'
  + 'list-opened shows your trial and project sessions. Use send for your project sessions and account_trial send for trials.\n'
  + 'Only the opener can set Auto-approve on these sessions. To enable it, your own Auto-approve must be on.\n'
  + 'close-check closes your idle temporary project check only if the user has not taken it over.\n'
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
  if (!['set-provider', 'set-account', 'rehide', 'send', 'close-check', 'list-opened', 'set-auto-approve'].includes(command)) {
    throw new Error(`Unknown session command: ${command}. ${USAGE}`);
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    stdout(USAGE);
    return;
  }
  const connect = (): OrchestratorToolsRpcClientLike => deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs: MOVE_TIMEOUT_MS });
  const args = argv.slice(1).filter(arg => arg !== '--json');
  const asJson = argv.includes('--json');
  if (command === 'list-opened') {
    if (args.length) throw new Error(USAGE);
    const rows = OpenedSessionsSchema.parse(await connect().call(SESSION_CLI_METHODS.listOpened, {}));
    stdout(asJson ? JSON.stringify(rows, null, 2) + '\n' : rows.map(row =>
      [row.sessionId, row.kind, 'opened as', row.openedId, row.provider, row.status, 'Auto-approve', row.autoApprove ? 'on' : 'off'].join(' ') + '\n'
    ).join('') || 'No open sessions.\n');
    return;
  }
  if (command === 'send' || command === 'set-auto-approve' || command === 'close-check') {
    if (args.length !== (command === 'close-check' ? 1 : 2) || args[0]!.startsWith('-')) throw new Error(USAGE);
    const sessionId = args[0];
    if (command === 'set-auto-approve') {
      if (args[1] !== 'on' && args[1] !== 'off') throw new Error(USAGE);
      const input = SessionAutoApproveSchema.parse({ sessionId, enabled: args[1] === 'on' });
      const result = SessionAutoApproveResultSchema.parse(await connect().call(SESSION_CLI_METHODS.setAutoApprove, input));
      stdout(asJson ? JSON.stringify(result) + '\n' : 'Auto-approve ' + (result.waitsForTurn ? 'will be ' : 'is ')
        + (result.enabled ? 'on' : 'off') + (result.waitsForTurn ? ' when the session is free' : '') + '.\n');
      return;
    }
    const result = SessionIdPayloadSchema.parse(command === 'send'
      ? await connect().call(SESSION_CLI_METHODS.send, SessionSendSchema.parse({ sessionId, message: args[1] }))
      : await connect().call(SESSION_CLI_METHODS.closeCheck, SessionIdPayloadSchema.parse({ sessionId })));
    stdout(asJson ? JSON.stringify(result) + '\n' : command === 'send' ? 'Message accepted.\n' : 'Temporary check closed.\n');
    return;
  }
  if (command === 'rehide') {
    if (args.length !== 1 || args[0]!.startsWith('-')) throw new Error(USAGE);
    const payload = SessionIdPayloadSchema.parse({ sessionId: args[0] });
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
