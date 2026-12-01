import { randomUUID } from 'node:crypto';
import { TLSSocket } from 'node:tls';
import { WebSocket } from 'ws';
import { ClaudeSetupTokenService, type ClaudeSetupTokenDependencies } from '../main/providers/account-pool/claude-setup-token';
import { setClaudeTokenSource } from '../main/providers/account-pool/claude-token-source';
import { COORDINATOR_TO_NODE, NODE_TO_COORDINATOR, RPC_ERROR_CODES } from '../main/remote-node/worker-node-rpc';
import {
  ClaudeTokenDeliverAckSchema, ClaudeTokenDropParamsSchema, ClaudeTokenHandInAckSchema, ClaudeTokenHandInParamsSchema, ClaudeTokenMintCodeParamsSchema,
  ClaudeTokenMintOwnedParamsSchema, ClaudeTokenMintStartParamsSchema, ClaudeTokenMintViewSchema, ClaudeTokenPolicySchema,
} from '../main/remote-node/claude-token-rpc';
import { createSetupTokenSpawner } from './worker-claude-setup-token-process';
import type { RpcMessage } from './worker-rpc-types';
import type { WorkerConfig } from './worker-config';

interface Dependencies {
  config: Pick<WorkerConfig, 'claudeToken'>;
  getSocket: () => WebSocket | null;
  getRegistered: () => boolean;
  getToken: () => string;
  now?: () => number;
  createService?: (deps: ClaudeSetupTokenDependencies) => ClaudeSetupTokenService;
}

const METHODS = new Set<string>([
  COORDINATOR_TO_NODE.CLAUDE_TOKEN_HAND_IN, COORDINATOR_TO_NODE.CLAUDE_TOKEN_DROP, COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_START, COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_READ,
  COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CODE, COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CANCEL,
]);
const PRIVATE_PREFIX = 'claude-token-private-';
const MAX_HELD = 16;
/** A hand-in is refreshed by each session start; one that is not does not outlive a day, switched off or not. */
const HELD_LIFETIME_MS = 24 * 60 * 60_000;

interface PendingAck { socket: WebSocket; current: () => boolean; settle: (ok: boolean) => void }

/**
 * This computer's side of the Claude one-year token route: mints a token with `claude setup-token` for the controller,
 * and holds a token the controller hands in so a session started here can use it.
 *
 * Every method needs the explicit local policy, a verified encrypted connection to the controller and the controller's
 * service scope. Anything else gets one fixed, content-free refusal. A held token lives in this process's memory only:
 * it is never written to disk and is gone when the worker stops.
 */
export class WorkerClaudeToken {
  private service?: ClaudeSetupTokenService;
  private readonly held = new Map<string, { token: string; expiresAt: number }>();
  private readonly pending = new Map<string, PendingAck>();
  /** The socket each mint's controller request arrived on: its token may only go back over that same connection. */
  private readonly mintSockets = new Map<string, { socket: WebSocket; current: () => boolean }>();

  constructor(private readonly deps: Dependencies) {
    // A session started here reads the token the controller handed in. Without the policy nothing is ever held.
    setClaudeTokenSource(async (profileId) => this.heldToken(profileId));
  }

  enabled(): boolean { return ClaudeTokenPolicySchema.safeParse(this.deps.config.claudeToken).success; }

  /** True when the message was this class's; the caller then does nothing more with it. */
  handleMessage(message: RpcMessage, source: WebSocket | undefined): boolean {
    if (typeof message.id === 'string' && message.id.startsWith(PRIVATE_PREFIX) && !message.method) {
      const ack = this.pending.get(message.id);
      if (ack && source === ack.socket && ack.current()) ack.settle(!message.error && ClaudeTokenDeliverAckSchema.safeParse(message.result).success);
      return true;
    }
    if (!message.method?.startsWith('provider.claudeToken.')) return false;
    // Notifications and unknown methods never reach generic logging or execution.
    if (message.id === undefined) return true;
    void this.dispatch(message, source);
    return true;
  }

  shutdown(): void {
    this.service?.shutdown();
    this.service = undefined;
    for (const ack of this.pending.values()) ack.settle(false);
    this.pending.clear();
    this.mintSockets.clear();
    this.held.clear();
  }

  activeCount(): number { return this.service?.activeCount() ?? 0; }

  private heldToken(profileId: string): string | null {
    const entry = this.held.get(profileId);
    if (!entry) return null;
    if (entry.expiresAt <= (this.deps.now ?? Date.now)()) { this.held.delete(profileId); return null; }
    return entry.token;
  }

  private lease(source: WebSocket | undefined): () => boolean {
    const socket = source as (WebSocket & { _socket?: unknown }) | undefined;
    const transport = socket?._socket;
    return () => Boolean(socket && this.deps.getSocket() === socket && this.deps.getRegistered()
      && socket.readyState === WebSocket.OPEN && socket._socket === transport && transport instanceof TLSSocket
      && transport.encrypted === true && transport.authorized === true && !transport.destroyed);
  }

  private async dispatch(message: RpcMessage, source: WebSocket | undefined): Promise<void> {
    const current = this.lease(source);
    try {
      if (!METHODS.has(message.method!) || message.scope !== 'service' || !current() || !this.enabled()) throw new Error();
      let result: unknown;
      if (message.method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_HAND_IN) {
        const params = ClaudeTokenHandInParamsSchema.parse(message.params);
        if (params.expiresAt <= (this.deps.now ?? Date.now)() || (!this.held.has(params.profileId) && this.held.size >= MAX_HELD)) throw new Error();
        this.held.set(params.profileId, { token: params.token, expiresAt: Math.min(params.expiresAt, (this.deps.now ?? Date.now)() + HELD_LIFETIME_MS) });
        result = ClaudeTokenHandInAckSchema.parse({ held: true });
      } else if (message.method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_DROP) {
        this.held.delete(ClaudeTokenDropParamsSchema.parse(message.params).profileId);
        result = ClaudeTokenHandInAckSchema.parse({ held: true });
      } else if (message.method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_START) {
        const params = ClaudeTokenMintStartParamsSchema.parse(message.params);
        // The token may only go back over the connection this request arrived on; recorded once the command has started.
        result = ClaudeTokenMintViewSchema.parse(this.getService().start(params.mintId, params.profileId));
        this.mintSockets.set(params.mintId, { socket: source!, current });
      } else if (message.method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CODE) {
        const params = ClaudeTokenMintCodeParamsSchema.parse(message.params);
        result = ClaudeTokenMintViewSchema.parse(this.getService().code(params.mintId, params.code));
      } else {
        const params = ClaudeTokenMintOwnedParamsSchema.parse(message.params);
        result = ClaudeTokenMintViewSchema.parse(message.method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CANCEL
          ? this.getService().cancel(params.mintId) : this.getService().read(params.mintId));
      }
      if (current()) source!.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    } catch {
      // A fixed, content-free failure even for schema errors and spawn failures.
      if (source === this.deps.getSocket() && source?.readyState === WebSocket.OPEN) {
        try { source.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: RPC_ERROR_CODES.UNAUTHORIZED, message: 'claude_token_request_refused' } })); } catch { /* disconnected */ }
      }
    }
  }

  private getService(): ClaudeSetupTokenService {
    if (this.service) return this.service;
    const spawn = createSetupTokenSpawner();
    const deps: ClaudeSetupTokenDependencies = { spawn, deliver: (mintId, token, signal) => this.deliver(mintId, token, signal) };
    this.service = (this.deps.createService ?? ((options) => new ClaudeSetupTokenService(options)))(deps);
    return this.service;
  }

  /** The token goes to the controller as its own request, over the connection the mint arrived on, and only if it is still encrypted. */
  private deliver(mintId: string, token: string, signal: AbortSignal): Promise<void> {
    const route = this.mintSockets.get(mintId);
    if (!route || !route.current() || signal.aborted) return Promise.reject(new Error('private_delivery_failed'));
    return new Promise((resolve, reject) => {
      const id = `${PRIVATE_PREFIX}${randomUUID()}`;
      const settle = (ok: boolean) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.mintSockets.delete(mintId);
        if (ok && route.current() && !signal.aborted) resolve(); else reject(new Error('private_delivery_failed'));
      };
      const abort = () => settle(false);
      const timer = setTimeout(abort, 60_000);
      timer.unref();
      this.pending.set(id, { socket: route.socket, current: route.current, settle });
      signal.addEventListener('abort', abort, { once: true });
      try {
        if (!route.current() || signal.aborted) { settle(false); return; }
        const frame = JSON.stringify({ jsonrpc: '2.0', id, method: NODE_TO_COORDINATOR.CLAUDE_TOKEN_DELIVER,
          token: this.deps.getToken(), scope: 'service', params: { mintId, token } });
        route.socket.send(frame, (error) => { if (error) settle(false); });
      } catch { settle(false); }
    });
  }
}
