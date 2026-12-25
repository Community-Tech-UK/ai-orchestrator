import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BrowserAttachExistingTabRequestSchema,
  BrowserWorkflowCheckpointResumeRequestSchema,
  BrowserWorkflowCheckpointSaveRequestSchema,
} from '@contracts/schemas/browser';
import { app } from 'electron';
import { registerCleanup as registerGlobalCleanup } from '../util/cleanup-registry';
import { OrchestratorToolsRpcInstanceCapability } from '../mcp/orchestrator-tools-rpc-capability';
import {
  BrowserGatewayService,
  getBrowserGatewayService,
} from './browser-gateway-service';
import {
  getBrowserExtensionCommandStore,
  type BrowserExtensionCommandStore,
  type BrowserExtensionQueuedCommand,
} from './browser-extension-command-store';
import {
  BROWSER_LOCAL_EXTENSION_CHANNEL_ID,
  getBrowserExtensionContactState,
  type BrowserExtensionContactState,
  type BrowserExtensionRuntimeRecord,
} from './browser-extension-contact-state';
import {
  BrowserEmptyTabInventoryRequestSchema,
  browserExtensionInstanceIdFromPayload,
  validateExtensionCommandResultPayload,
  validateExtensionPollPayload,
} from './browser-extension-rpc-payloads';
import {
  browserExtensionCommandId,
  browserExtensionRuntimeFromPayload,
  recordCompatibleBrowserExtensionRuntime,
  withoutBrowserExtensionRuntimeEvidence,
  supportsBrowserExtensionHoldCheckedReceipt,
  supportsBrowserExtensionSessionClaims,
} from './browser-extension-credential-compatibility';
import {
  handleUnattendedRpcMethod,
  isUnattendedRpcMethod,
} from './browser-unattended-rpc-operations';
import {
  BrowserWorkflowCheckpointStore,
  getBrowserWorkflowCheckpointStore,
} from './browser-workflow-checkpoint-store';
import {
  handleReportToolSurface,
  parseBoundedNameList,
  parseBrowserRpcParams,
  validateBrowserRpcPayload,
} from './browser-rpc-server-support';
import { redactLoopbackCallbacks } from './browser-redaction';
import {
  getBrowserToolRevealStore,
  type BrowserToolRevealStore,
} from './browser-tool-reveal-store';
import { routeBrowserGatewayRequest } from './browser-remote-offload-policy';
import { compactAgentTargetListing } from './browser-agent-target-listing';
import { withBrowserSession } from './browser-session-context';
import { isBrowserDeviceLoginMethod } from './browser-device-login-capability';
import { enforceLivetestChildBrowserScope } from './browser-livetest-child-scope';
import { dispatchBrowserDeviceLoginRpc, type BrowserDeviceLoginRpcController } from './browser-device-login-rpc';

interface BrowserGatewayRpcRequest {
  jsonrpc?: '2.0';
  id?: number | string | null;
  method: string;
  params?: unknown;
}

interface BrowserGatewayExtensionRpcParams {
  extensionToken: string;
  extensionOrigin?: string;
  payload: Record<string, unknown>;
}

export interface BrowserGatewayRpcServerOptions {
  service?: Partial<BrowserGatewayService>;
  deviceLoginController?: BrowserDeviceLoginRpcController;
  extensionCommandStore?: Pick<
    BrowserExtensionCommandStore,
    'pollCommand' | 'resolveCommand' | 'markReceived' | 'validateCommandHandoff'
  >;
  checkpointStore?: Pick<BrowserWorkflowCheckpointStore, 'saveStep' | 'get'>;
  toolRevealStore?: BrowserToolRevealStore;
  resolveCheckpointOwner?: (instanceId: string) => string;
  onExtensionDisconnected?: (reason: string) => void;
  /**
   * Called on every authenticated inbound message from the LOCAL Chrome
   * extension (via the native host). Defaults to recording contact + build
   * evidence against the reserved local channel id.
   */
  onExtensionContact?: (runtime: BrowserExtensionRuntimeRecord) => void;
  extensionContactState?: BrowserExtensionContactState;
  userDataPath?: string;
  isKnownLocalInstance?: (instanceId: string) => boolean;
  /** Mint-time check (default `isKnownLocalInstance`). Must also accept unpublished
   *  crash-recovery instances, whose CLI spawns first; requests still use `isKnownLocalInstance`. */
  canMintInstanceCapability?: (instanceId: string) => boolean;
  extensionToken?: string;
  registerCleanup?: (cleanup: () => void | Promise<void>) => void | (() => void);
  maxPayloadBytes?: number;
  rateLimit?: {
    maxRequests: number;
    maxBytes?: number;
    windowMs: number;
  };
  routeBrowserRequest?: BrowserRequestRouter;
}

/** Chooses where a request runs, given the session asking; see routeBrowserGatewayRequest. */
type BrowserRequestRouter =
  (method: string, payload: Record<string, unknown>, instanceId: string) => Record<string, unknown>;

const DEFAULT_MAX_PAYLOAD_BYTES = 1024 * 1024;
const MAX_RPC_ENVELOPE_BYTES = 16 * 1024;
const MAX_UNIX_SOCKET_PATH_BYTES = 100;
// Per profile per window: three full 40-tab inventories, so tab-event reports
// on top of the 30s inventory alarm never lose a tab. Bytes are still capped.
const LOCAL_EXTENSION_BULK_MAX_REQUESTS = 120;
// Live rate buckets (per instance, per Chrome profile and class): far above real use.
const MAX_RATE_BUCKETS = 256;
const EXTENSION_RPC_METHODS = new Set([
  'browser.extension_attach_tab',
  'browser.extension_poll_command',
  'browser.extension_command_result',
  'browser.extension_command_received',
  'browser.extension_disconnected',
]);

interface BrowserGatewayRateBucketEntry {
  timestamp: number;
  bytes: number;
}

export class BrowserGatewayRpcServer {
  private readonly service: Partial<BrowserGatewayService>;
  private readonly deviceLoginController?: BrowserDeviceLoginRpcController;
  private readonly extensionCommandStore: Pick<
    BrowserExtensionCommandStore,
    'pollCommand' | 'resolveCommand' | 'markReceived' | 'validateCommandHandoff'
  >;
  private readonly checkpointStore?: Pick<BrowserWorkflowCheckpointStore, 'saveStep' | 'get'>;
  private readonly toolRevealStore?: BrowserToolRevealStore;
  private readonly resolveCheckpointOwner: (instanceId: string) => string;
  private readonly onExtensionDisconnected: (reason: string) => void;
  private readonly onExtensionContact: (runtime: BrowserExtensionRuntimeRecord) => void;
  private readonly extensionContactState: BrowserExtensionContactState;
  private readonly userDataPath: string;
  private readonly isKnownLocalInstance: (instanceId: string) => boolean;
  private readonly canMintInstanceCapability: (instanceId: string) => boolean;
  private readonly extensionToken: string;
  private readonly maxPayloadBytes: number;
  private readonly rateLimit: { maxRequests: number; maxBytes: number; windowMs: number };
  private readonly routeBrowserRequest: BrowserRequestRouter;
  private readonly buckets = new Map<string, BrowserGatewayRateBucketEntry[]>();
  // Separate from orchestrator-tools: browser startup and injection need not
  // depend on that server's lifecycle. Reuse its instance-bound crypto policy.
  private readonly instanceCapabilities = new OrchestratorToolsRpcInstanceCapability();
  private server: net.Server | null = null;
  private socketPath: string | null = null;
  private socketDirToCleanup: string | null = null;

  constructor(options: BrowserGatewayRpcServerOptions = {}) {
    this.service = options.service ?? getBrowserGatewayService();
    this.deviceLoginController = options.deviceLoginController;
    this.extensionCommandStore =
      options.extensionCommandStore ?? getBrowserExtensionCommandStore();
    this.checkpointStore = options.checkpointStore;
    this.toolRevealStore = options.toolRevealStore;
    this.resolveCheckpointOwner = options.resolveCheckpointOwner ?? ((instanceId) => instanceId);
    this.extensionContactState = options.extensionContactState
      ?? getBrowserExtensionContactState();
    this.onExtensionDisconnected = options.onExtensionDisconnected ?? (() => undefined);
    this.onExtensionContact = options.onExtensionContact ?? (() => undefined);
    this.userDataPath = options.userDataPath ?? app.getPath('userData');
    this.isKnownLocalInstance = options.isKnownLocalInstance ?? (() => false);
    this.canMintInstanceCapability = options.canMintInstanceCapability ?? this.isKnownLocalInstance;
    this.extensionToken = options.extensionToken ?? crypto.randomBytes(32).toString('hex');
    this.maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
    this.rateLimit = {
      maxRequests: options.rateLimit?.maxRequests ?? 30,
      maxBytes: options.rateLimit?.maxBytes ?? this.maxPayloadBytes * 10,
      windowMs: options.rateLimit?.windowMs ?? 10_000,
    };
    this.routeBrowserRequest = options.routeBrowserRequest ?? routeBrowserGatewayRequest;
    const register = options.registerCleanup ?? registerGlobalCleanup;
    register(() => this.stop());
  }

  async start(): Promise<void> {
    if (this.server) {
      return;
    }
    this.socketPath = this.createSocketPath();

    this.server = net.createServer((socket) => this.handleSocket(socket));
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.socketPath!, () => resolve());
    });
    if (process.platform !== 'win32' && this.socketPath) {
      fs.chmodSync(this.socketPath, 0o600);
    }
  }

  async stop(): Promise<void> {
    const server = this.server;
    const socketPath = this.socketPath;
    const socketDirToCleanup = this.socketDirToCleanup;
    this.server = null;
    this.socketPath = null;
    this.socketDirToCleanup = null;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (socketPath && process.platform !== 'win32' && fs.existsSync(socketPath)) {
      fs.unlinkSync(socketPath);
    }
    if (socketDirToCleanup && fs.existsSync(socketDirToCleanup)) {
      fs.rmdirSync(socketDirToCleanup);
    }
  }

  getSocketPath(): string | null {
    return this.socketPath;
  }

  getExtensionToken(): string {
    return this.extensionToken;
  }

  getInstanceCapability(instanceId: string): string | null {
    return this.instanceCapabilities.mint(instanceId, this.canMintInstanceCapability);
  }

  async handleRequest(request: BrowserGatewayRpcRequest): Promise<unknown> {
    if (request.method === 'browser.extension_attach_tab') {
      return this.handleExtensionAttachTab(request);
    }
    if (request.method === 'browser.extension_poll_command') {
      return this.handleExtensionPollCommand(request);
    }
    if (request.method === 'browser.extension_command_result') {
      return this.handleExtensionCommandResult(request);
    }
    if (request.method === 'browser.extension_command_received') {
      return this.handleExtensionCommandReceived(request);
    }
    if (request.method === 'browser.extension_disconnected') {
      return this.handleExtensionDisconnected(request);
    }

    const params = parseBrowserRpcParams(request.params);
    if (!this.isKnownLocalInstance(params.instanceId)) {
      throw new Error('unknown browser gateway instance');
    }
    const payloadBytes = this.enforcePayloadSize(params.payload);
    this.enforceRateLimit(params.instanceId, payloadBytes);
    // A live-test child given browser tools reaches only those, and only on the test computers (before any routing).
    const scopedPayload = enforceLivetestChildBrowserScope(params.instanceId, request.method, params.payload);
    if (isBrowserDeviceLoginMethod(request.method)) {
      return withBrowserSession(this.userDataPath, params.instanceId,
        () => dispatchBrowserDeviceLoginRpc(this.deviceLoginController, request.method, params));
    }
    const routedPayload = this.routeBrowserRequest(request.method, scopedPayload, params.instanceId);

    // Unattended-layer runtime methods (escalations, campaign leases, session
    // sentinel) validate their own payloads and dispatch to the unattended
    // singletons rather than per-tool service methods.
    if (isUnattendedRpcMethod(request.method)) {
      const method = request.method;
      return withBrowserSession(this.userDataPath, params.instanceId,
        () => handleUnattendedRpcMethod(method, routedPayload, {
          instanceId: params.instanceId,
          ...(params.provider ? { provider: params.provider } : {}),
          service: this.service,
        }));
    }

    // Forwarder tool-surface continuity (reliability hardening): lets a
    // restarted MCP forwarder restore its pre-reconnect revealed tool set and
    // report its contract version + surface hash for parity/health checks.
    if (request.method === 'browser.tool_reveal_get') {
      return {
        revealedNames: this.getToolRevealStore().getRevealed(params.instanceId),
      };
    }
    if (request.method === 'browser.tool_reveal_record') {
      this.getToolRevealStore().recordRevealed(
        params.instanceId,
        parseBoundedNameList(routedPayload['names']),
      );
      return { ok: true };
    }
    if (request.method === 'browser.report_tool_surface') {
      return handleReportToolSurface(
        this.getToolRevealStore(),
        params.instanceId,
        routedPayload,
      );
    }

    const payload = validateBrowserRpcPayload(request.method, routedPayload);
    const withContext = {
      ...payload,
      instanceId: params.instanceId,
      ...(params.provider ? { provider: params.provider } : {}),
    };

    switch (request.method) {
      case 'browser.list_profiles':
        return this.requireMethod('listProfiles')(withContext);
      case 'browser.create_profile':
        return this.requireMethod('createProfile')(withContext);
      case 'browser.list_targets':
        return Promise.resolve(this.requireMethod('listTargets')(withContext)).then(compactAgentTargetListing);
      case 'browser.preflight_target':
        return this.requireMethod('preflightTarget')(withContext);
      case 'browser.find_or_open':
        return this.requireMethod('findOrOpen')(withContext);
      case 'browser.close_tab':
        return this.requireMethod('closeTab')(withContext);
      case 'browser.close_matching':
        return this.requireMethod('closeMatching')(withContext);
      case 'browser.open_profile':
        return this.requireMethod('openProfile')(withContext);
      case 'browser.close_profile':
        return this.requireMethod('closeProfile')(withContext);
      case 'browser.select_target':
        return this.requireMethod('selectTarget')(withContext);
      case 'browser.navigate':
        return this.requireMethod('navigate')(withContext);
      case 'browser.reload':
        return this.requireMethod('reload')(withContext);
      case 'browser.recover_extension':
        return this.requireMethod('recoverExtension')(withContext);
      case 'browser.click':
        return this.requireMethod('click')(withContext);
      case 'browser.type':
        return this.requireMethod('type')(withContext);
      case 'browser.fill_form':
        return this.requireMethod('fillForm')(withContext);
      case 'browser.select':
        return this.requireMethod('select')(withContext);
      case 'browser.press_key': return this.requireMethod('pressKey')(withContext);
      case 'browser.set_viewport': return this.requireMethod('setViewport')(withContext);
      case 'browser.set_zoom': return this.requireMethod('setZoom')(withContext);
      case 'browser.handle_dialog': return this.requireMethod('handleDialog')(withContext);
      case 'browser.recover_secret_observation': return this.requireMethod('recoverSecretObservation')(withContext);
      case 'browser.execute_fill_plan':
        return this.requireMethod('executeFillPlan')(withContext);
      case 'browser.fill_credential':
        return this.requireMethod('fillCredential')(withContext);
      case 'browser.fill_http_auth':
        return this.requireMethod('fillHttpAuth')(withContext);
      case 'browser.fill_secret':
        return this.requireMethod('fillSecret')(withContext);
      case 'browser.create_agent_credential':
        return this.requireMethod('createAgentCredential')(withContext);
      case 'browser.upload_file':
        return this.requireMethod('uploadFile')(withContext);
      case 'browser.download_file':
        return this.requireMethod('downloadFile')(withContext);
      case 'browser.request_user_login':
        return this.requireMethod('requestUserLogin')(withContext);
      case 'browser.pause_for_manual_step':
        return this.requireMethod('pauseForManualStep')(withContext);
      case 'browser.request_grant':
        return this.requireMethod('requestGrant')(withContext);
      case 'browser.get_approval_status':
        return this.requireMethod('getApprovalStatus')(withContext);
      case 'browser.list_grants':
        return this.requireMethod('listGrants')(withContext);
      case 'browser.revoke_grant':
        return this.requireMethod('revokeGrant')(withContext);
      case 'browser.snapshot':
        return this.requireMethod('snapshot')(withContext);
      case 'browser.accessibility_snapshot':
        return this.requireMethod('accessibilitySnapshot')(withContext);
      case 'browser.evaluate':
        return this.requireMethod('evaluate')(withContext);
      case 'browser.screenshot':
        return this.requireMethod('screenshot')(withContext);
      case 'browser.console_messages':
        return this.requireMethod('consoleMessages')(withContext);
      case 'browser.network_requests':
        return this.requireMethod('networkRequests')(withContext);
      case 'browser.wait_for':
        return this.requireMethod('waitFor')(withContext);
      case 'browser.query_elements':
        return this.requireMethod('queryElements')(withContext);
      case 'browser.assert_persisted':
        return this.requireMethod('assertPersisted')(withContext);
      case 'browser.write_journal':
        return this.requireMethod('writeJournalList')(withContext);
      case 'browser.health':
        return this.requireMethod('getHealth')(withContext);
      case 'browser.get_audit_log':
        return this.requireMethod('getAuditLog')(withContext);
      case 'browser.checkpoint_save':
        return this.handleCheckpointSave(this.resolveCheckpointOwner(params.instanceId), payload);
      case 'browser.checkpoint_resume':
        return this.handleCheckpointResume(this.resolveCheckpointOwner(params.instanceId), payload);
      default:
        throw new Error(`Unknown Browser Gateway RPC method: ${request.method}`);
    }
  }

  private handleCheckpointSave(ownerId: string, payload: Record<string, unknown>): unknown {
    const result = BrowserWorkflowCheckpointSaveRequestSchema.safeParse(payload);
    if (!result.success) {
      throw new Error('Invalid browser gateway RPC payload');
    }
    return this.getCheckpointStore().saveStep({ ownerId, ...result.data });
  }

  private handleCheckpointResume(ownerId: string, payload: Record<string, unknown>): unknown {
    const result = BrowserWorkflowCheckpointResumeRequestSchema.safeParse(payload);
    if (!result.success) {
      throw new Error('Invalid browser gateway RPC payload');
    }
    return this.getCheckpointStore().get(ownerId, result.data.workflowId);
  }

  private getCheckpointStore(): Pick<BrowserWorkflowCheckpointStore, 'saveStep' | 'get'> {
    return this.checkpointStore ?? getBrowserWorkflowCheckpointStore();
  }

  private getToolRevealStore(): BrowserToolRevealStore {
    return this.toolRevealStore ?? getBrowserToolRevealStore();
  }

  /**
   * Every authenticated local-extension message is proof the channel is alive.
   * Recorded against the reserved local channel id so `browser.health`,
   * freshness prechecks and error messages can describe the local channel with
   * the same fidelity as a worker node's.
   */
  private recordLocalExtensionContact(payload: Record<string, unknown>): boolean {
    return recordCompatibleBrowserExtensionRuntime(
      this.extensionContactState, BROWSER_LOCAL_EXTENSION_CHANNEL_ID,
      payload, this.onExtensionContact,
    );
  }

  private handleExtensionAttachTab(request: BrowserGatewayRpcRequest): unknown {
    const params = this.parseAuthorizedExtensionParams(request.params, 'bulk');
    if (!this.recordLocalExtensionContact(params.payload)) {
      throw new Error('browser_extension_runtime_incompatible');
    }
    const payload = withoutBrowserExtensionRuntimeEvidence(params.payload);
    const extensionInstanceId = browserExtensionInstanceIdFromPayload(params.payload);
    if (BrowserEmptyTabInventoryRequestSchema.safeParse(payload).success) {
      return this.requireMethod('reconcileEmptyTabInventory')({
        ...(extensionInstanceId ? { extensionInstanceId } : {}),
      });
    }
    const result = BrowserAttachExistingTabRequestSchema.safeParse(payload);
    if (!result.success) {
      throw new Error('Invalid browser gateway RPC payload');
    }
    return this.requireMethod('attachExistingTab')({
      ...result.data,
      provider: 'orchestrator',
      ...(params.extensionOrigin ? { extensionOrigin: params.extensionOrigin } : {}),
      ...(extensionInstanceId ? { extensionInstanceId } : {}),
    });
  }

  private handleExtensionPollCommand(
    request: BrowserGatewayRpcRequest,
  ): Promise<BrowserExtensionQueuedCommand | null> {
    const params = this.parseAuthorizedExtensionParams(request.params);
    const allowBrowserCommands = this.recordLocalExtensionContact(params.payload);
    const extensionInstanceId = browserExtensionInstanceIdFromPayload(params.payload);
    return this.extensionCommandStore.pollCommand(
      {
        ...validateExtensionPollPayload(params.payload),
        ...(extensionInstanceId ? { extensionInstanceId } : {}),
        allowBrowserCommands,
        allowSecureCredentialCommands: allowBrowserCommands,
        ...(supportsBrowserExtensionSessionClaims(browserExtensionRuntimeFromPayload(params.payload)) ? { allowSessionClaims: true } : {}),
        ...(supportsBrowserExtensionHoldCheckedReceipt(browserExtensionRuntimeFromPayload(params.payload))
          ? { receiptConfirmsTabHold: true } : {}),
      },
    );
  }

  private handleExtensionCommandResult(request: BrowserGatewayRpcRequest): { ok: true } {
    const params = this.parseAuthorizedExtensionParams(request.params);
    if (!this.recordLocalExtensionContact(params.payload)) {
      this.extensionCommandStore.resolveCommand({
        commandId: browserExtensionCommandId(params.payload),
        ok: false,
        error: 'browser_extension_runtime_incompatible',
      });
      return { ok: true };
    }
    this.extensionCommandStore.resolveCommand(
      validateExtensionCommandResultPayload(params.payload),
    );
    return { ok: true };
  }

  private handleExtensionCommandReceived(request: BrowserGatewayRpcRequest): { ok: true } {
    const params = this.parseAuthorizedExtensionParams(request.params);
    const commandId = browserExtensionCommandId(params.payload);
    if (!this.recordLocalExtensionContact(params.payload)) {
      return { ok: true };
    }
    this.extensionCommandStore.markReceived(BROWSER_LOCAL_EXTENSION_CHANNEL_ID, commandId);
    return { ok: true };
  }

  private handleExtensionDisconnected(request: BrowserGatewayRpcRequest): { ok: true } {
    const params = this.parseAuthorizedExtensionParams(request.params);
    const reason = params.payload['reason'];
    const normalizedReason = typeof reason === 'string' && reason ? reason : 'unknown';
    this.extensionContactState.markExtensionDisconnect(
      BROWSER_LOCAL_EXTENSION_CHANNEL_ID,
      normalizedReason,
      undefined,
      browserExtensionInstanceIdFromPayload(params.payload),
    );
    this.onExtensionDisconnected(normalizedReason);
    return { ok: true };
  }

  private handleSocket(socket: net.Socket): void {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      if (
        Buffer.byteLength(buffer, 'utf-8') >
        this.maxPayloadBytes + MAX_RPC_ENVELOPE_BYTES
      ) {
        this.writeError(socket, null, 'Browser Gateway RPC request too large');
        return;
      }
      const newline = buffer.indexOf('\n');
      if (newline === -1) {
        return;
      }
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      void this.handleSocketLine(socket, line);
    });
  }

  private async handleSocketLine(socket: net.Socket, line: string): Promise<void> {
    let request: BrowserGatewayRpcRequest | null = null;
    try {
      request = JSON.parse(line) as BrowserGatewayRpcRequest;
      this.assertSocketRequestCapability(request);
      let result = await this.handleRequest(request);
      if (request.method === 'browser.extension_poll_command' && result) {
        const command = result as BrowserExtensionQueuedCommand;
        if (!this.extensionCommandStore.validateCommandHandoff?.('local', command.id)) result = null;
      }
      const body = JSON.stringify({ jsonrpc: '2.0', id: request.id, result });
      socket.end(`${EXTENSION_RPC_METHODS.has(request.method) ? body : redactLoopbackCallbacks(body)}\n`);
    } catch (error) {
      this.writeError(
        socket,
        request?.id ?? null,
        request && isBrowserDeviceLoginMethod(request.method)
          ? 'device_login_request_refused'
          : error instanceof SyntaxError
          ? 'Invalid Browser Gateway RPC request JSON'
          : redactLoopbackCallbacks(error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * Authenticate every agent socket request before routing or dispatch. Direct
   * in-process handleRequest calls remain the trusted unit-test seam, matching
   * orchestrator-tools. Native-host extension routes verify their own token.
   */
  private assertSocketRequestCapability(request: BrowserGatewayRpcRequest): void {
    if (EXTENSION_RPC_METHODS.has(request.method)) return;
    const params = parseBrowserRpcParams(request.params);
    if (!this.isKnownLocalInstance(params.instanceId)) {
      throw new Error('unknown browser gateway instance');
    }
    if (!this.instanceCapabilities.verify(params.instanceId, params.capabilityToken)) {
      throw new Error('invalid or missing browser gateway capability token');
    }
  }

  private writeError(
    socket: net.Socket,
    id: BrowserGatewayRpcRequest['id'],
    message: string,
  ): void {
    socket.end(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32000,
          message,
        },
      })}\n`,
    );
  }

  private parseExtensionParams(params: unknown): BrowserGatewayExtensionRpcParams {
    if (!params || typeof params !== 'object') {
      throw new Error('Browser Gateway extension RPC params are required');
    }
    const value = params as Partial<BrowserGatewayExtensionRpcParams>;
    if (typeof value.extensionToken !== 'string' || !value.extensionToken) {
      throw new Error('Browser Gateway extension token is required');
    }
    if (!value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) {
      throw new Error('Browser Gateway RPC payload is required');
    }
    return {
      extensionToken: value.extensionToken,
      ...(typeof value.extensionOrigin === 'string' && value.extensionOrigin
        ? { extensionOrigin: value.extensionOrigin }
        : {}),
      payload: value.payload,
    };
  }

  /**
   * Budgets are per Chrome profile (every profile shares one extension origin)
   * and per traffic class: tab reports arrive one RPC per tab, up to 40 per
   * inventory, and must never spend the budget polls and results need.
   */
  private parseAuthorizedExtensionParams(
    params: unknown,
    trafficClass: 'control' | 'bulk' = 'control',
  ): BrowserGatewayExtensionRpcParams {
    const parsed = this.parseExtensionParams(params);
    if (parsed.extensionToken !== this.extensionToken) {
      throw new Error('invalid browser extension host token');
    }
    const payloadBytes = this.enforcePayloadSize(parsed.payload);
    const instanceId = browserExtensionInstanceIdFromPayload(parsed.payload) ?? 'unknown';
    this.enforceRateLimit(
      `extension:${(parsed.extensionOrigin ?? 'unknown').slice(0, 200)}:${instanceId}:${trafficClass}`,
      payloadBytes,
      trafficClass === 'bulk'
        ? Math.max(this.rateLimit.maxRequests, LOCAL_EXTENSION_BULK_MAX_REQUESTS)
        : this.rateLimit.maxRequests,
    );
    return parsed;
  }

  private enforcePayloadSize(payload: Record<string, unknown>): number {
    const payloadBytes = Buffer.byteLength(JSON.stringify(payload), 'utf-8');
    if (payloadBytes > this.maxPayloadBytes) {
      throw new Error('Browser Gateway RPC payload too large');
    }
    return payloadBytes;
  }

  private enforceRateLimit(
    instanceId: string,
    payloadBytes: number,
    maxRequests = this.rateLimit.maxRequests,
  ): void {
    const now = Date.now();
    if (!this.buckets.has(instanceId) && this.buckets.size >= MAX_RATE_BUCKETS) {
      // Keys are per caller, per Chrome profile and per traffic class. Drop the
      // idle ones; if a caller is still minting keys, refuse rather than grow.
      for (const [key, entries] of this.buckets) {
        if (!entries.some((entry) => now - entry.timestamp < this.rateLimit.windowMs)) this.buckets.delete(key);
      }
      if (this.buckets.size >= MAX_RATE_BUCKETS) throw new Error('Browser Gateway RPC rate limit exceeded');
    }
    const bucket = (this.buckets.get(instanceId) ?? []).filter(
      (entry) => now - entry.timestamp < this.rateLimit.windowMs,
    );
    if (bucket.length >= maxRequests) {
      throw new Error('Browser Gateway RPC rate limit exceeded');
    }
    const bytesInWindow = bucket.reduce((total, entry) => total + entry.bytes, 0);
    if (bytesInWindow + payloadBytes > this.rateLimit.maxBytes) {
      throw new Error('Browser Gateway RPC byte rate limit exceeded');
    }
    bucket.push({ timestamp: now, bytes: payloadBytes });
    this.buckets.set(instanceId, bucket);
  }

  private createSocketPath(): string {
    if (process.platform === 'win32') {
      return `\\\\.\\pipe\\browser-gateway-${crypto.randomUUID()}`;
    }

    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const userDataSocketPath = path.join(this.userDataPath, `bg-${id}.sock`);
    if (Buffer.byteLength(userDataSocketPath, 'utf-8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
      return userDataSocketPath;
    }

    const fallbackDir = path.join(os.tmpdir(), `aio-bg-${process.pid}-${id}`);
    fs.mkdirSync(fallbackDir, {
      recursive: true,
      mode: 0o700,
    });
    fs.chmodSync(fallbackDir, 0o700);
    this.socketDirToCleanup = fallbackDir;
    return path.join(fallbackDir, 'bg.sock');
  }

  private requireMethod(name: keyof BrowserGatewayService): (payload: Record<string, unknown>) => unknown {
    const method = this.service[name];
    if (typeof method !== 'function') {
      throw new Error(`Browser Gateway service method unavailable: ${String(name)}`);
    }
    const invoke = method.bind(this.service) as (payload: Record<string, unknown>) => unknown;
    return payload => typeof payload['instanceId'] === 'string'
      ? withBrowserSession(this.userDataPath, payload['instanceId'], () => invoke(payload)) : invoke(payload);
  }
}

let browserGatewayRpcServer: BrowserGatewayRpcServer | null = null;

export function getBrowserGatewayRpcServer(
  options: BrowserGatewayRpcServerOptions = {},
): BrowserGatewayRpcServer {
  if (!browserGatewayRpcServer) {
    browserGatewayRpcServer = new BrowserGatewayRpcServer(options);
  }
  return browserGatewayRpcServer;
}

export async function initializeBrowserGatewayRpcServer(
  options: BrowserGatewayRpcServerOptions = {},
): Promise<BrowserGatewayRpcServer> {
  const server = getBrowserGatewayRpcServer(options);
  await server.start();
  return server;
}

export function getBrowserGatewayRpcSocketPath(): string | null {
  return browserGatewayRpcServer?.getSocketPath() ?? null;
}

export function getBrowserGatewayRpcInstanceCapability(instanceId: string): string | null {
  return browserGatewayRpcServer?.getInstanceCapability(instanceId) ?? null;
}
