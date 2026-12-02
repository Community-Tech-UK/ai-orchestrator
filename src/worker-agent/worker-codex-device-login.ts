import { randomUUID } from 'node:crypto';
import { TLSSocket } from 'node:tls';
import { isDeepStrictEqual } from 'node:util';
import { WebSocket } from 'ws';
import { CodexDeviceLoginService, type CodexDeviceLoginDependencies } from '../main/providers/account-pool/codex-device-login';
import { NATIVE_LOGIN_FLOWS, type NativeLoginProvider } from '../main/providers/account-pool/native-login-flows';
import { discoverCodexDeviceLoginExecutable, probeCodexDeviceLoginIdentity } from '../main/providers/account-pool/codex-device-login-native';
import { prepareCodexDeviceLoginHome, spawnCodexDeviceLogin } from '../main/providers/account-pool/codex-device-login-runtime';
import { discoverCopilotLoginExecutable, prepareCopilotDeviceLoginHome, probeCopilotDeviceLoginIdentity, spawnCopilotDeviceLogin } from '../main/providers/account-pool/copilot-device-login-native';
import { COORDINATOR_TO_NODE, NODE_TO_COORDINATOR, RPC_ERROR_CODES } from '../main/remote-node/worker-node-rpc';
import {
  CodexDeviceLoginPolicySchema, CopilotDeviceLoginPolicySchema, CodexDeviceLoginStartParamsSchema, CodexDeviceLoginOwnedParamsSchema,
  CodexDeviceLoginHandoffParamsSchema, CodexDeviceLoginDeliverAckSchema, CodexDeviceLoginViewSchema,
  type CodexDeviceLoginHandoffParams,
} from '../main/remote-node/codex-device-login-rpc';
import type { RpcMessage } from './worker-rpc-types';
import type { WorkerConfig } from './worker-config';

interface Dependencies {
  config: Pick<WorkerConfig, 'nodeId' | 'codexDeviceLogin' | 'copilotDeviceLogin'>;
  getSocket: () => WebSocket | null;
  getRegistered: () => boolean;
  getToken: () => string;
  createService?: (deps: CodexDeviceLoginDependencies) => CodexDeviceLoginService;
}
interface Transfer {
  params: CodexDeviceLoginHandoffParams;
  current: () => boolean;
  socket: WebSocket;
}
interface PendingAck {
  socket: WebSocket;
  current: () => boolean;
  settle: (ok: boolean) => void;
}
/** What differs between tools on this computer: the policy that allows it, and how each step runs. */
interface ProviderRuntime {
  policy(config: Dependencies['config']): { enabled: true; expectedIdentity: string } | undefined;
  discover(): string;
  prepareHome(profileId: string): string;
  spawn(executable: string, home: string): ReturnType<typeof spawnCodexDeviceLogin>;
  probeIdentity(executable: string, home: string, signal: AbortSignal): Promise<string | null>;
}
const RUNTIMES: Record<NativeLoginProvider, ProviderRuntime> = {
  codex: {
    policy: config => CodexDeviceLoginPolicySchema.safeParse(config.codexDeviceLogin).data,
    discover: discoverCodexDeviceLoginExecutable, prepareHome: prepareCodexDeviceLoginHome, spawn: spawnCodexDeviceLogin,
    probeIdentity: probeCodexDeviceLoginIdentity,
  },
  copilot: {
    policy: config => CopilotDeviceLoginPolicySchema.safeParse(config.copilotDeviceLogin).data,
    discover: discoverCopilotLoginExecutable, prepareHome: prepareCopilotDeviceLoginHome, spawn: spawnCopilotDeviceLogin,
    probeIdentity: (_executable, home, signal) => probeCopilotDeviceLoginIdentity(home, signal),
  },
};
const PROVIDERS = Object.keys(RUNTIMES) as NativeLoginProvider[];
const METHODS = new Set<string>([COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_START, COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_READ,
  COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_CANCEL, COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_HANDOFF]);

/** Dedicated private dispatcher. Neither codes nor validation errors enter the ordinary RPC notifier. */
export class WorkerCodexDeviceLogin {
  private readonly services = new Map<NativeLoginProvider, CodexDeviceLoginService>();
  private readonly transfers = new Map<string, Transfer>();
  private readonly spentTransfers = new Set<string>();
  private readonly pending = new Map<string, PendingAck>();
  constructor(private readonly deps: Dependencies) {}

  /** Whether any tool's native sign-in is allowed on this computer. */
  enabled(): boolean { return PROVIDERS.some(provider => this.enabledFor(provider)); }

  enabledFor(provider: NativeLoginProvider): boolean { return RUNTIMES[provider].policy(this.deps.config) !== undefined; }

  handleMessage(message: RpcMessage, source: WebSocket | undefined): boolean {
    if (typeof message.id === 'string' && message.id.startsWith('codex-device-private-') && !message.method) {
      const ack = this.pending.get(message.id);
      if (ack && source === ack.socket && ack.current()) ack.settle(!message.error && CodexDeviceLoginDeliverAckSchema.safeParse(message.result).success);
      return true;
    }
    if (!message.method?.startsWith('provider.codexDevice.')) return false;
    // Notifications and unknown device methods never reach generic logging or execution.
    if (message.id === undefined) return true;
    void this.dispatch(message, source);
    return true;
  }

  shutdown(): void {
    for (const service of this.services.values()) service.shutdown();
    this.services.clear();
    for (const ack of this.pending.values()) ack.settle(false);
    this.pending.clear(); this.transfers.clear(); this.spentTransfers.clear();
  }

  activeCount(): number {
    return [...this.services.values()].reduce((total, service) => total + service.activeCount(), 0);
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
      let result;
      if (message.method === COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_START) {
        const params = CodexDeviceLoginStartParamsSchema.parse(message.params);
        const policy = RUNTIMES[params.provider].policy(this.deps.config);
        if (!policy || !current()) throw new Error();
        result = this.getService(params.provider).start({ profileId: params.profileId, expectedIdentity: policy.expectedIdentity }, params.owner);
      } else if (message.method === COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_HANDOFF) {
        const params = CodexDeviceLoginHandoffParamsSchema.parse(message.params);
        if (!this.enabledFor(params.provider)) throw new Error();
        const service = this.getService(params.provider);
        if (this.spentTransfers.has(params.transferId) || this.spentTransfers.size >= 256 || this.transfers.has(params.handle)) throw new Error();
        service.read(params.handle, params.owner);
        this.spentTransfers.add(params.transferId);
        this.transfers.set(params.handle, { params, current, socket: source! });
        try {
          const reservation = service.reserveHandoff(params.handle, params.owner, params.binding);
          await service.deliverHandoff(reservation, params.owner, params.binding);
          result = service.read(params.handle, params.owner);
        } finally { this.transfers.delete(params.handle); }
      } else {
        const params = CodexDeviceLoginOwnedParamsSchema.parse(message.params);
        if (!this.enabledFor(params.provider)) throw new Error();
        const service = this.getService(params.provider);
        result = message.method === COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_CANCEL
          ? service.cancel(params.handle, params.owner) : service.read(params.handle, params.owner);
      }
      const safe = CodexDeviceLoginViewSchema.parse(result);
      if (current()) source!.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: safe }));
    } catch {
      // Fixed, code-free failure even for schema errors, spawn failures or malicious ACK bodies.
      if (source === this.deps.getSocket() && source?.readyState === WebSocket.OPEN) {
        try { source.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: RPC_ERROR_CODES.UNAUTHORIZED, message: 'device_login_request_refused' } })); } catch { /* disconnected */ }
      }
    }
  }

  private getService(provider: NativeLoginProvider): CodexDeviceLoginService {
    const existing = this.services.get(provider);
    if (existing) return existing;
    const runtime = RUNTIMES[provider];
    const policy = runtime.policy(this.deps.config);
    if (!policy) throw new Error();
    // Discovery is deferred until a policy-enabled request on a verified TLS connection.
    let executable: string | undefined;
    const deps: CodexDeviceLoginDependencies = {
      flow: NATIVE_LOGIN_FLOWS[provider], expectedIdentity: policy.expectedIdentity, nodeId: this.deps.config.nodeId,
      prepareHome: profileId => { executable ??= runtime.discover(); return runtime.prepareHome(profileId); },
      spawn: home => runtime.spawn(executable!, home),
      probeIdentity: (home, signal) => runtime.probeIdentity(executable!, home, signal),
      authorizeHandoff: (binding, view, owner) => {
        const transfer = this.transfers.get(view.handle);
        return Boolean(transfer?.current() && transfer.params.provider === provider && isDeepStrictEqual(transfer.params.binding, binding)
          && isDeepStrictEqual(transfer.params.owner, owner) && binding.expectedIdentity === policy.expectedIdentity);
      },
      deliver: (code, binding, signal) => this.deliver(code, binding.operationHandle, signal),
    };
    const service = (this.deps.createService ?? (options => new CodexDeviceLoginService(options)))(deps);
    this.services.set(provider, service);
    return service;
  }

  private deliver(code: string, handle: string, signal: AbortSignal): Promise<void> {
    const transfer = this.transfers.get(handle);
    if (!transfer || !transfer.current() || signal.aborted) return Promise.reject(new Error('private_delivery_failed'));
    const view = this.getService(transfer.params.provider).read(handle, transfer.params.owner);
    return new Promise((resolve, reject) => {
      const id = `codex-device-private-${randomUUID()}`;
      const settle = (ok: boolean) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer); signal.removeEventListener('abort', abort);
        if (ok && transfer.current() && !signal.aborted && Date.now() < view.expiresAt) resolve();
        else reject(new Error('private_delivery_failed'));
      };
      const abort = () => settle(false);
      const timer = setTimeout(abort, Math.max(1, Math.min(60_000, view.expiresAt - Date.now()))); timer.unref();
      this.pending.set(id, { socket: transfer.socket, current: transfer.current, settle });
      signal.addEventListener('abort', abort, { once: true });
      try {
        if (!transfer.current() || signal.aborted) { settle(false); return; }
        const frame = JSON.stringify({ jsonrpc: '2.0', id, method: NODE_TO_COORDINATOR.CODEX_DEVICE_LOGIN_DELIVER,
          token: this.deps.getToken(), scope: 'service', params: { ...transfer.params, expiresAt: view.expiresAt, code } });
        if (!transfer.current() || signal.aborted) { settle(false); return; }
        transfer.socket.send(frame, error => { if (error) settle(false); });
      } catch { settle(false); }
    });
  }
}
