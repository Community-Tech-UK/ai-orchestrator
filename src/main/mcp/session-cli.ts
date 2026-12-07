/**
 * `aio-mcp session set-provider <session-id> <provider> [--model <model>]`: moves a session this session started to
 * another provider, as the provider picker in that session's composer does (James, 7 December 2026: "why can't you add
 * a command line way of doing this"). It goes through the same step as the picker, so every refusal the picker gets
 * comes back here in the same words (`session-cli-operations.ts` lists them).
 *
 * Only a session whose parent is the calling session can be moved. A Plan Queue worker, checker or triage session is
 * refused, because its run chose its provider.
 */
import { z } from 'zod';
import { InstanceChangeProviderSchema } from '@contracts/schemas/instance';
import { RequiredModelIdSchema } from '@contracts/schemas/common';
import { OrchestratorToolsRpcClient, type OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';

export const SESSION_CLI_METHODS = {
  setProvider: 'orchestrator_tools.session.set_provider',
} as const;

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

export type SessionCliSetProviderPayload = z.infer<typeof SessionCliSetProviderPayloadSchema>;
export type SessionCliSetProviderResult = z.infer<typeof SessionCliSetProviderResultSchema>;

/** Parent-process side, injected into the RPC server so the CLI bundle never imports the instance manager. */
export interface SessionCliOperations {
  setProvider(callerInstanceId: string, payload: SessionCliSetProviderPayload): Promise<SessionCliSetProviderResult>;
}

/** Moving an idle session restarts its CLI on the new provider before the answer comes back. */
const SET_PROVIDER_TIMEOUT_MS = 300_000;

const USAGE = 'Usage: aio-mcp session set-provider <session-id> <provider> [--model <model>] [--json]\n'
  + 'Moves a session this session started to another provider, as the provider picker in its message box does.\n'
  + 'A busy session moves when its turn ends. Plan Queue sessions are refused: change the run\'s providers instead.\n'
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
  if (command !== 'set-provider') throw new Error(`Unknown session command: ${command}. ${USAGE}`);
  if (argv.includes('--help') || argv.includes('-h')) {
    stdout(USAGE);
    return;
  }
  const { json, payload } = parseSetProviderArgs(argv.slice(1));
  const client = deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs: SET_PROVIDER_TIMEOUT_MS });
  const result = SessionCliSetProviderResultSchema.parse(await client.call(SESSION_CLI_METHODS.setProvider, payload));
  stdout(json ? `${JSON.stringify(result, null, 2)}\n` : `${result.waitsForTurn
    ? `Session ${result.sessionId} is busy; it moves to ${result.provider} when its turn ends.`
    : `Session ${result.sessionId} now runs on ${result.provider}.`}\n`);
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
