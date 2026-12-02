import { TLSSocket } from 'node:tls';
import { WebSocket } from 'ws';
import type { ProviderKeyTool } from '../shared/types/provider-key.types';
import { setProviderKeySource } from '../main/providers/account-pool/provider-key-source';
import { COORDINATOR_TO_NODE, RPC_ERROR_CODES } from '../main/remote-node/worker-node-rpc';
import { ProviderKeyDropParamsSchema, ProviderKeyHandInAckSchema, ProviderKeyHandInParamsSchema, ProviderKeyPolicySchema } from '../main/remote-node/provider-key-rpc';
import type { RpcMessage } from './worker-rpc-types';
import type { WorkerConfig } from './worker-config';

interface Dependencies {
  config: Pick<WorkerConfig, 'providerKey'>;
  getSocket: () => WebSocket | null;
  getRegistered: () => boolean;
  now?: () => number;
}

const METHODS = new Set<string>([COORDINATOR_TO_NODE.PROVIDER_KEY_HAND_IN, COORDINATOR_TO_NODE.PROVIDER_KEY_DROP]);
const MAX_HELD = 32;
/** A hand-in is refreshed by each session start; one that is not does not outlive a day. */
const HELD_LIFETIME_MS = 24 * 60 * 60_000;

/**
 * This computer's side of the Copilot and Cursor key route: holds a key the controller hands in so a session started
 * here can read it from its environment variable.
 *
 * Every method needs the explicit local policy, a verified encrypted connection to the controller and the controller's
 * service scope. Anything else gets one fixed, content-free refusal. A held key lives in this process's memory only: it
 * is never written to disk and is gone when the worker stops.
 */
export class WorkerProviderKey {
  private readonly held = new Map<string, { key: string; until: number }>();

  constructor(private readonly deps: Dependencies) {
    // A session started here reads the key the controller handed in. Without the policy nothing is ever held.
    setProviderKeySource(async (tool, accountId) => this.heldKey(tool, accountId));
  }

  enabled(): boolean { return ProviderKeyPolicySchema.safeParse(this.deps.config.providerKey).success; }

  /** True when the message was this class's; the caller then does nothing more with it. */
  handleMessage(message: RpcMessage, source: WebSocket | undefined): boolean {
    if (!message.method?.startsWith('provider.key.')) return false;
    // Notifications and unknown methods never reach generic logging or execution.
    if (message.id === undefined) return true;
    this.dispatch(message, source);
    return true;
  }

  shutdown(): void {
    this.held.clear();
  }

  private slot(tool: ProviderKeyTool, accountId: string): string { return `${tool}/${accountId}`; }

  private heldKey(tool: ProviderKeyTool, accountId: string): string | null {
    const entry = this.held.get(this.slot(tool, accountId));
    if (!entry) return null;
    if (entry.until <= (this.deps.now ?? Date.now)()) { this.held.delete(this.slot(tool, accountId)); return null; }
    return entry.key;
  }

  private lease(source: WebSocket | undefined): () => boolean {
    const socket = source as (WebSocket & { _socket?: unknown }) | undefined;
    const transport = socket?._socket;
    return () => Boolean(socket && this.deps.getSocket() === socket && this.deps.getRegistered()
      && socket.readyState === WebSocket.OPEN && socket._socket === transport && transport instanceof TLSSocket
      && transport.encrypted === true && transport.authorized === true && !transport.destroyed);
  }

  private dispatch(message: RpcMessage, source: WebSocket | undefined): void {
    const current = this.lease(source);
    try {
      if (!METHODS.has(message.method!) || message.scope !== 'service' || !current() || !this.enabled()) throw new Error();
      if (message.method === COORDINATOR_TO_NODE.PROVIDER_KEY_HAND_IN) {
        const params = ProviderKeyHandInParamsSchema.parse(message.params);
        const slot = this.slot(params.tool, params.accountId);
        if (!this.held.has(slot) && this.held.size >= MAX_HELD) throw new Error();
        this.held.set(slot, { key: params.key, until: (this.deps.now ?? Date.now)() + HELD_LIFETIME_MS });
      } else {
        const params = ProviderKeyDropParamsSchema.parse(message.params);
        this.held.delete(this.slot(params.tool, params.accountId));
      }
      if (current()) source!.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: ProviderKeyHandInAckSchema.parse({ held: true }) }));
    } catch {
      // A fixed, content-free failure even for schema errors.
      if (source === this.deps.getSocket() && source?.readyState === WebSocket.OPEN) {
        try { source.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: RPC_ERROR_CODES.UNAUTHORIZED, message: 'provider_key_request_refused' } })); } catch { /* disconnected */ }
      }
    }
  }
}
