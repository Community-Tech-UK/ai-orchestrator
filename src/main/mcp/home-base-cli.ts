import * as os from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import { requestHomeBaseCode, type HomeBaseCodeReply } from '../home-base/home-base-control';
import { OrchestratorToolsRpcClient, type OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';

export const HOME_BASE_CLI_METHODS = {
  list: 'orchestrator_tools.home_base.list',
  pair: 'orchestrator_tools.home_base.pair',
  start: 'orchestrator_tools.home_base.start',
  status: 'orchestrator_tools.home_base.status',
  revoke: 'orchestrator_tools.home_base.revoke',
  invitePhone: 'orchestrator_tools.home_base.invite_phone',
} as const;

const name = z.string().min(1).max(64);
export const HOME_BASE_CLI_PAYLOADS = {
  [HOME_BASE_CLI_METHODS.list]: z.object({}).strict(),
  [HOME_BASE_CLI_METHODS.pair]: z.object({ name, baseUrl: z.string().min(1).max(300), code: z.string().min(1).max(200) }).strict(),
  [HOME_BASE_CLI_METHODS.start]: z.object({
    name,
    workingDirectory: z.string().min(1).max(1000),
    provider: z.string().max(40).optional(),
    model: z.string().max(100).optional(),
    initialPrompt: z.string().max(20_000).optional(),
  }).strict(),
  [HOME_BASE_CLI_METHODS.status]: z.object({ name, instanceId: z.string().min(1).max(200).optional() }).strict(),
  [HOME_BASE_CLI_METHODS.revoke]: z.object({ name }).strict(),
  [HOME_BASE_CLI_METHODS.invitePhone]: z.object({ name }).strict(),
} as const;

const USAGE = [
  'Usage: aio-mcp home-base <command> [--json]',
  '',
  'Run on this Harness (needs "Let agents here use my other Harnesses" turned on in Settings):',
  '  list                                       Home bases this Harness is paired with',
  '  pair --name <n> --url <address> --code <c> Pair with a home base using its one-time code',
  '  start --name <n> --dir <folder> [--provider <p>] [--model <m>] [--prompt <text>]',
  '                                             Start a session on a home base',
  '  status --name <n> [--instance <id>]        Show sessions on a home base',
  '  revoke --name <n>                          Remove the pairing (always allowed)',
  '  invite-phone --name <n>                    Send your phone a one-tap invitation to pair with it',
  '',
  'Run on the home base itself, for example over SSH (needs "Let another of my Harnesses control this one" on):',
  '  code [--data <folder>]                     Print an address and a one-time pairing code',
  '',
].join('\n');

type FlagKind = 'value' | 'switch';

function parseFlags(args: readonly string[], allowed: Record<string, FlagKind>): Record<string, string | true> {
  const found: Record<string, string | true> = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const kind = arg.startsWith('--') ? allowed[arg.slice(2)] : undefined;
    if (!kind) throw new Error(`Unknown option ${arg}. Run aio-mcp home-base --help.`);
    const flag = arg.slice(2);
    if (kind === 'switch') { found[flag] = true; continue; }
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${flag} needs a value.`);
    found[flag] = value;
    index += 1;
  }
  return found;
}

function required(flags: Record<string, string | true>, flag: string): string {
  const value = flags[flag];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`--${flag} is required.`);
  return value;
}

function optional(flags: Record<string, string | true>, flag: string): string | undefined {
  const value = flags[flag];
  return typeof value === 'string' ? value : undefined;
}

/** Where this computer's Harness keeps its data, unless told otherwise. */
export function defaultHarnessDataDir(env: Record<string, string | undefined> = process.env, platform = process.platform): string {
  const configured = env['AIO_USER_DATA_PATH'];
  if (configured) return configured;
  const home = os.homedir();
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'harness');
  if (platform === 'linux') return path.join(env['XDG_CONFIG_HOME'] || path.join(home, '.config'), 'harness');
  throw new Error('Give the Harness data folder with --data <folder>.');
}

export async function runHomeBaseCli(argv: readonly string[], deps: {
  client?: OrchestratorToolsRpcClientLike;
  stdout?: (text: string) => void;
  requestCode?: (dataDir: string) => Promise<HomeBaseCodeReply>;
  env?: Record<string, string | undefined>;
} = {}): Promise<void> {
  const stdout = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') {
    stdout(USAGE);
    return;
  }
  const rest = argv.slice(1);

  if (command === 'code') {
    const flags = parseFlags(rest, { data: 'value', json: 'switch' });
    const reply = await (deps.requestCode ?? requestHomeBaseCode)(optional(flags, 'data') ?? defaultHarnessDataDir(deps.env));
    stdout(flags['json'] ? `${JSON.stringify(reply, null, 2)}\n` : [
      `Home base address: ${reply.baseUrl}`,
      `One-time code: ${reply.pairingToken}`,
      `The code works once and runs out at ${new Date(reply.expiresAt).toLocaleTimeString()}.`,
      'On the other Harness: aio-mcp home-base pair --name <a name> --url <address above> --code <code above>',
      '',
    ].join('\n'));
    return;
  }

  let method: (typeof HOME_BASE_CLI_METHODS)[keyof typeof HOME_BASE_CLI_METHODS];
  let payload: Record<string, unknown>;
  let flags: Record<string, string | true>;
  switch (command) {
    case 'list':
      flags = parseFlags(rest, { json: 'switch' });
      method = HOME_BASE_CLI_METHODS.list; payload = {};
      break;
    case 'pair':
      flags = parseFlags(rest, { name: 'value', url: 'value', code: 'value', json: 'switch' });
      method = HOME_BASE_CLI_METHODS.pair;
      payload = { name: required(flags, 'name'), baseUrl: required(flags, 'url'), code: required(flags, 'code') };
      break;
    case 'start':
      flags = parseFlags(rest, { name: 'value', dir: 'value', provider: 'value', model: 'value', prompt: 'value', json: 'switch' });
      method = HOME_BASE_CLI_METHODS.start;
      payload = {
        name: required(flags, 'name'),
        workingDirectory: required(flags, 'dir'),
        ...(optional(flags, 'provider') ? { provider: optional(flags, 'provider') } : {}),
        ...(optional(flags, 'model') ? { model: optional(flags, 'model') } : {}),
        ...(optional(flags, 'prompt') ? { initialPrompt: optional(flags, 'prompt') } : {}),
      };
      break;
    case 'status':
      flags = parseFlags(rest, { name: 'value', instance: 'value', json: 'switch' });
      method = HOME_BASE_CLI_METHODS.status;
      payload = { name: required(flags, 'name'), ...(optional(flags, 'instance') ? { instanceId: optional(flags, 'instance') } : {}) };
      break;
    case 'revoke':
      flags = parseFlags(rest, { name: 'value', json: 'switch' });
      method = HOME_BASE_CLI_METHODS.revoke; payload = { name: required(flags, 'name') };
      break;
    case 'invite-phone':
      flags = parseFlags(rest, { name: 'value', json: 'switch' });
      method = HOME_BASE_CLI_METHODS.invitePhone; payload = { name: required(flags, 'name') };
      break;
    default:
      throw new Error(`Unknown home-base command ${command}. Run aio-mcp home-base --help.`);
  }
  HOME_BASE_CLI_PAYLOADS[method].parse(payload);
  const client = deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs: 30_000 });
  const result = await client.call(method, payload);
  stdout(flags['json'] ? `${JSON.stringify(result, null, 2)}\n` : `${describe(method, result)}\n`);
}

function describe(method: string, result: unknown): string {
  const value = result as Record<string, unknown>;
  switch (method) {
    case HOME_BASE_CLI_METHODS.list: {
      const bases = (value['homeBases'] as { name: string; baseUrl: string; pairedAt: number }[] | undefined) ?? [];
      return bases.length === 0
        ? 'No home bases are paired.'
        : bases.map(base => `${base.name}  ${base.baseUrl}  paired ${new Date(base.pairedAt).toLocaleString()}`).join('\n');
    }
    case HOME_BASE_CLI_METHODS.pair:
      return `Paired with ${String(value['name'])}.`;
    case HOME_BASE_CLI_METHODS.start:
      return `Started session ${String((value['session'] as { instanceId?: string })?.instanceId)} on ${String(value['homeBase'])}.`;
    case HOME_BASE_CLI_METHODS.status: {
      const sessions = (value['sessions'] as { instanceId: string; displayName: string | null; status: string | null }[] | undefined) ?? [];
      return sessions.length === 0
        ? `${String(value['homeBase'])} has no sessions.`
        : sessions.map(session => `${session.instanceId}  ${session.status ?? 'unknown'}  ${session.displayName ?? ''}`.trimEnd()).join('\n');
    }
    case HOME_BASE_CLI_METHODS.revoke:
      return value['revokedOnHomeBase']
        ? `Removed the pairing with ${String(value['homeBase'])}, here and there.`
        : `Removed the pairing with ${String(value['homeBase'])} here. The home base could not be reached, so also remove this Harness from its paired devices.`;
    default:
      return `Invited your phone to pair with ${String(value['homeBase'])}. The invitation runs out at ${new Date(Number(value['expiresAt'])).toLocaleTimeString()}.`;
  }
}
