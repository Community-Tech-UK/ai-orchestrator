/**
 * `automation_result` for a scheduled job's session on this worker (LT-1237).
 *
 * The controller gives a remote session no Harness tool servers: theirs are paths and capabilities on the controller.
 * So for a session the controller marks as a scheduled job's own (`sessionKind: 'automation'`), this worker adds one
 * small tool server of its own, named `orchestrator` like the controller's so the tool keeps its usual name. The
 * server is this worker's own program run with `automation-result-mcp`; it hands the result over a local socket to
 * the worker agent, which forwards it to the controller with the session's owning instance id. The controller checks
 * that the instance is placed on this node before it records anything, so the id is not trusted on its own.
 *
 * Each session gets a random token. The socket accepts a result only with a token issued for a live session.
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { AutomationResultSchema, type AutomationResult } from '@contracts/schemas/automation';
import { AUTOMATION_RESULT_TOOL } from '../main/mcp/automation-result-tool';
import { NODE_TO_COORDINATOR } from '../main/remote-node/worker-node-rpc';
import { resolveWorkerChildCommand } from './worker-supervisor';

export const AUTOMATION_RESULT_SUBCOMMAND = 'automation-result-mcp';
const SOCKET_ENV = 'AIO_WORKER_AUTOMATION_RESULT_SOCKET';
const TOKEN_ENV = 'AIO_WORKER_AUTOMATION_RESULT_TOKEN';
const FORWARD_TIMEOUT_MS = 15_000;
const MAX_LINE_BYTES = 16 * 1024;

type SendRequest = (method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

interface RelayReply { ok: boolean; result?: unknown; error?: string }

export class WorkerAutomationResultRelay {
  private server: net.Server | null = null;
  private starting: Promise<void> | null = null;
  /** token -> the controller instance the session belongs to */
  private readonly owners = new Map<string, string>();
  /** worker instance id -> its token */
  private readonly tokens = new Map<string, string>();
  readonly socketPath: string;

  constructor(private readonly sendRequest: SendRequest, platform: NodeJS.Platform = process.platform) {
    // Short: a Unix socket path has a limit of about 100 bytes, and macOS's temp folder already takes half of it.
    const name = `aio-ar-${process.pid}-${randomBytes(6).toString('hex')}`;
    this.socketPath = platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
  }

  /**
   * A session's tool-server configs: a scheduled job's own session also gets this node's `automation_result` server;
   * any other session's are returned unchanged. Older controllers send no owning instance id, and then there is
   * nobody the result could be recorded for.
   */
  async mcpConfigWith(params: { instanceId: string; sessionKind?: string; owningInstanceId?: string; mcpConfig?: string[] }): Promise<string[] | undefined> {
    if (params.sessionKind !== 'automation' || !params.owningInstanceId) return params.mcpConfig;
    await this.start();
    this.release(params.instanceId);
    const token = randomBytes(24).toString('hex');
    this.owners.set(token, params.owningInstanceId);
    this.tokens.set(params.instanceId, token);
    const { exe, args } = resolveWorkerChildCommand([AUTOMATION_RESULT_SUBCOMMAND]);
    return [...(params.mcpConfig ?? []), JSON.stringify({ mcpServers: { orchestrator: {
      command: exe, args, env: { [SOCKET_ENV]: this.socketPath, [TOKEN_ENV]: token },
    } } })];
  }

  /** Forgets a session's token, so its tool server can report nothing more. */
  release(instanceId: string): void {
    const token = this.tokens.get(instanceId);
    if (token === undefined) return;
    this.tokens.delete(instanceId);
    this.owners.delete(token);
  }

  async stop(): Promise<void> {
    this.owners.clear();
    this.tokens.clear();
    const server = this.server;
    this.server = null;
    this.starting = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private start(): Promise<void> {
    if (this.starting) return this.starting;
    const starting = new Promise<void>((resolve, reject) => {
      const server = net.createServer((socket) => this.handleSocket(socket));
      server.once('error', (error) => { if (this.starting === starting) this.starting = null; reject(error); });
      server.listen(this.socketPath, () => {
        // Stopped while it was starting: close it rather than leave a server nobody will close.
        if (this.starting !== starting) {
          server.close();
          reject(new Error('The worker is shutting down.'));
          return;
        }
        this.server = server;
        if (process.platform !== 'win32') fs.chmodSync(this.socketPath, 0o600);
        resolve();
      });
    });
    this.starting = starting;
    return starting;
  }

  private handleSocket(socket: net.Socket): void {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_LINE_BYTES) { socket.destroy(); return; }
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const line = buffer.slice(0, end);
      buffer = '';
      void this.answer(line).then((reply) => socket.end(`${JSON.stringify(reply)}\n`));
    });
  }

  private async answer(line: string): Promise<RelayReply> {
    let request: { token?: unknown; result?: unknown };
    try {
      request = JSON.parse(line) as typeof request;
    } catch {
      return { ok: false, error: 'The request was not valid JSON.' };
    }
    const owner = typeof request.token === 'string' ? this.owners.get(request.token) : undefined;
    if (!owner) return { ok: false, error: 'This session can no longer report a scheduled job result.' };
    const parsed = AutomationResultSchema.safeParse(request.result);
    if (!parsed.success) return { ok: false, error: 'outcome must be no_change, done or needs_attention, and notify must be true or false.' };
    try {
      const result = await this.sendRequest(NODE_TO_COORDINATOR.AUTOMATION_RESULT,
        { owningInstanceId: owner, result: parsed.data }, FORWARD_TIMEOUT_MS);
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

/** Sends one result to the worker agent and returns its answer. */
export function sendAutomationResult(socketPath: string, token: string, result: AutomationResult): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let reply = '';
    socket.setEncoding('utf8');
    socket.setTimeout(FORWARD_TIMEOUT_MS + 5_000, () => socket.destroy(new Error('The worker did not answer in time.')));
    socket.on('connect', () => socket.write(`${JSON.stringify({ token, result })}\n`));
    socket.on('data', (chunk: string) => { reply += chunk; });
    socket.on('error', reject);
    socket.on('end', () => {
      try {
        const parsed = JSON.parse(reply) as RelayReply;
        if (parsed.ok) resolve(parsed.result); else reject(new Error(parsed.error ?? 'The worker refused the result.'));
      } catch {
        reject(new Error('The worker gave no answer.'));
      }
    });
  });
}

/** The stdio tool server a scheduled job's session starts: one tool, `automation_result`. */
export async function runAutomationResultMcp(): Promise<void> {
  const socketPath = process.env[SOCKET_ENV];
  const token = process.env[TOKEN_ENV];
  if (!socketPath || !token) throw new Error(`${AUTOMATION_RESULT_SUBCOMMAND} needs ${SOCKET_ENV} and ${TOKEN_ENV}`);
  const { runStdioMcpForwarder } = await import('../main/mcp/mcp-stdio-forwarder');
  await runStdioMcpForwarder({
    loggerName: 'WorkerAutomationResultMcp',
    tools: [{
      ...AUTOMATION_RESULT_TOOL,
      handler: async (args) => sendAutomationResult(socketPath, token, AutomationResultSchema.parse(args)),
    }],
  });
}
