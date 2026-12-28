import { WebSocket } from 'ws';
import { EventEmitter } from 'events';
import * as os from 'os';
import * as path from 'path';
import { reportCapabilities, type ReportCapabilitiesExtras } from './capability-reporter';
import { DiscoveryClient } from './discovery-client';
import { LocalInstanceManager } from './local-instance-manager';
import { LocalModelSessionManager } from './local-model-session-manager';
import { nextReconnectDelayMs, shouldResetReconnectAttempt } from './reconnect-backoff';
import { applyAdvertisedCoordinatorUrls, buildDiscoveredCoordinatorUrl, parseCoordinatorAddressesNotification } from './worker-coordinator-addresses';
import type {
  WorkerAndroidAutomationConfig,
  WorkerBrowserAutomationConfig,
  WorkerConfig,
  WorkerExtensionRelayConfig,
  WorkerFileTransferConfig,
} from './worker-config';
import {
  DEFAULT_CONFIG_PATH,
  defaultExtensionRelaySocketPath,
  ensureExtensionRelayDefaults,
  normalizeFileTransferConfig,
  persistConfig,
} from './worker-config';
import type {
  WorkerNodeBrowserAutomationSummary,
  WorkerNodeAndroidAutomationSummary,
  WorkerNodeCapabilities,
  WorkerNodeExtensionRelaySummary,
  WorkerNodeFileTransferSummary,
} from '../shared/types/worker-node.types';
import type { FsEventNotification } from '../shared/types/remote-fs.types';
import { NODE_TO_COORDINATOR } from '../main/remote-node/worker-node-rpc';
import type { EnrollmentResult } from '../main/remote-node/worker-node-rpc';
import {
  WORKER_NODE_WS_MAX_PAYLOAD_BYTES,
} from '../main/remote-node/rpc-schemas';
import { NodeFilesystemHandler } from '../main/remote-node/node-filesystem-handler';
import { getFileWatchRevival } from '../main/util/file-watch-revival';
import { SyncHandler } from './sync-handler';
import { WorkerTerminalHandler } from './worker-terminal-handler';
import { WorkerInstanceNotifier } from './worker-instance-notifier';
import { WorkerStreamDurability } from './worker-stream-durability';
import { WorkerRpcDispatcher } from './worker-rpc-dispatcher';
import { QueueJobHost } from './queue-jobs/queue-job-host';
import { WorkerBrowserManager } from './worker-browser-manager';
import { WorkerCdpTunnel } from './worker-cdp-tunnel';
import { wireCdpTunnelEvents, wireInstanceEvents } from './worker-event-wiring';
import { WorkerAndroidManager } from './android/worker-android-manager';
import { WorkerExtensionRelay } from './worker-extension-relay';
import { WorkerAutomationResultRelay } from './worker-automation-result';
import { WorkerActivity } from './worker-activity';
import { WorkerNodeExecutor } from './worker-node-executor';
import { buildWorkerFileTransferSummary } from './worker-file-transfer-summary';
import { configuredNodeExecRoots } from './worker-node-exec-policy';
import { recoverWorkerExtensionRelay } from './worker-extension-relay-recovery';
import {
  ExtensionRelayNativeRegistration,
  prepareLegacyExtensionRelayNativeHostRuntime,
} from './extension-relay-native-registration';
import type { RpcMessage } from './worker-rpc-types';
import { INTERNAL_CONNECT_ERROR_MESSAGE, NO_SAVED_ADDRESS_MESSAGE, certificateMismatchMessage, noAnswerMessage, SILENT_COORDINATOR_MESSAGE, type WorkerConnectionReporter } from './worker-connection-status';
import { resolveWorkerChildCommand } from './worker-supervisor';
import { blocksWorkerRestart } from './worker-exec-turn';
import { WorkerKeepAwake } from './worker-keep-awake';
import { createWorkerExtensionTestInstall, type WorkerExtensionTestInstall } from './worker-extension-test-install';
import {
  buildCoordinatorCandidates,
  firstReachableCoordinatorCandidate,
  probeCoordinatorCandidate,
  COORDINATOR_PROBE_TIMEOUT_MS,
} from './coordinator-network-readiness';
import { LocalNetworkEvidence } from './local-network-evidence';
import { isDefaultWorkerHome, applyWorkerProviderStateEnv, workerRelayHostName } from './worker-home';
import { setSharedClaudeAccountHomes } from '../main/cli/adapters/account-pool/provider-account-home-resolver';
import { WorkerTestBrowser } from './worker-test-browser';
import { WorkerClaudeToken } from './worker-claude-token';
import { WorkerProviderKey } from './worker-provider-key';
import { WorkerCodexDeviceLogin } from './worker-codex-device-login';

export { buildCoordinatorCandidates } from './coordinator-network-readiness';

const CONNECT_TIMEOUT_MS = 8_000;
/** Matches the connection report's silence budget for an established link. */
const REGISTRATION_ANSWER_TIMEOUT_MS = 45_000;
const REDISCOVERY_TIMEOUT_MS = 4_000;
const EXTENSION_RELAY_REGISTRATION_CHECK_INTERVAL_MS = 60_000;

interface PendingCoordinatorRequest { resolve: (value: unknown) => void; reject: (error: Error) => void; timeout: ReturnType<typeof setTimeout>; method: string }

/**
 * Worker node agent — connects to coordinator, handles RPC commands,
 * manages local CLI instances, sends heartbeats.
 */
export class WorkerAgent extends EventEmitter {
  private ws: WebSocket | null = null;
  private readonly instanceManager: LocalInstanceManager;
  private readonly localModelSessionManager: LocalModelSessionManager;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private capabilities: WorkerNodeCapabilities | null = null;
  private isShuttingDown = false;
  private connecting = false;
  /** Addresses that answered during this connect attempt but whose certificate is for another name. */
  private certificateMismatchUrls = new Set<string>();
  private reconnectAttempt = 0;
  private connectedAt = 0;
  private pendingRegistrationId: string | number | null = null;
  private registrationAccepted = false;
  private requestCounter = 0;
  private readonly pendingRequests = new Map<string | number, PendingCoordinatorRequest>();
  private discoveryClient: DiscoveryClient | null = null;
  private fsHandler: NodeFilesystemHandler | null = null;
  private syncHandler: SyncHandler | null = null;
  private terminalHandler: WorkerTerminalHandler | null = null;
  private readonly notifier: WorkerInstanceNotifier;
  private readonly streamDurability: WorkerStreamDurability;
  private readonly rpcDispatcher: WorkerRpcDispatcher;
  private readonly codexDeviceLogin: WorkerCodexDeviceLogin;
  private readonly claudeToken: WorkerClaudeToken;
  private readonly providerKey: WorkerProviderKey;
  private readonly keepAwake = new WorkerKeepAwake();
  private readonly browserManager: WorkerBrowserManager;
  private readonly androidManager: WorkerAndroidManager;
  private readonly cdpTunnel: WorkerCdpTunnel;
  private readonly extensionRelay: WorkerExtensionRelay;
  private readonly automationResult = new WorkerAutomationResultRelay((method, params, timeoutMs) => this.sendRequest(method, params, timeoutMs));
  private readonly extensionTestInstall: WorkerExtensionTestInstall;
  private readonly extensionRelayRegistration: ExtensionRelayNativeRegistration;
  private readonly testBrowser: WorkerTestBrowser;
  private readonly nodeExecutor: WorkerNodeExecutor;
  private lastExtensionRelayRegistrationCheckAt: number | null = null;
  private readonly legacyNativeHostWarnedFailures = new Set<string>();
  private activeCoordinatorUrl: string | null = null;
  /** Whether macOS Local Network privacy is blocking the home-network route. */
  private readonly localNetwork = new LocalNetworkEvidence();
  private retryRegistrationWithRecovery = false;
  /** EnrollmentResult.sleepsIdleSessionsOnWorkerRestart from the coordinator that accepted us. */
  private coordinatorSleepsIdleSessions = false;
  /** Read by the self-updater, which must never restart over live work, including idle sessions nobody would resume. */
  readonly activity = new WorkerActivity(() => (this.registrationAccepted && this.coordinatorSleepsIdleSessions
    ? this.instanceManager.getAllInstanceIds().filter((id) => blocksWorkerRestart(this.instanceManager.getInstance(id))).length
    : this.instanceManager.getInstanceCount()) + this.localModelSessionManager.getSessionCount()
    + (this.terminalHandler?.sessionCount() ?? 0) + this.cdpTunnel.activeSessionCount() + this.codexDeviceLogin.activeCount() + this.claudeToken.activeCount()
    + (this.extensionTestInstall?.isActive() ? 1 : 0), () => this.extensionRelay.getLastCommandActivityAt());

  constructor(
    private readonly config: WorkerConfig,
    private readonly configPath = DEFAULT_CONFIG_PATH,
    private readonly connectionStatus?: WorkerConnectionReporter,
    serviceMode = false,
  ) {
    super();
    // Always construct the manager (even when disabled) so browser automation
    // can be turned on at runtime via a coordinator `config.update` without
    // recreating the instance manager's reference.
    this.browserManager = new WorkerBrowserManager({
      config: config.browserAutomation ?? { enabled: false },
      homeDir: path.dirname(this.configPath),
    });
    this.androidManager = new WorkerAndroidManager({
      config: config.androidAutomation ?? { enabled: false },
      homeDir: path.dirname(this.configPath),
    });
    this.cdpTunnel = new WorkerCdpTunnel({ browserManager: this.browserManager });
    this.extensionRelay = new WorkerExtensionRelay({
      config: config.extensionRelay ?? { enabled: false },
      ownsExtension: isDefaultWorkerHome(path.dirname(this.configPath)),
      sendRequest: (method, params, timeoutMs) => this.sendRequest(method, params, timeoutMs),
    });
    this.extensionTestInstall = createWorkerExtensionTestInstall(path.dirname(this.configPath), this.extensionRelay);
    this.testBrowser = new WorkerTestBrowser({ home: path.dirname(this.configPath), executablePath: config.extensionRelay?.testBrowserPath, sharedTab: config.extensionRelay?.testBrowserSharedTab });
    const testRelayHostName = this.testBrowser.relayHostName();
    this.extensionRelayRegistration = new ExtensionRelayNativeRegistration({
      userDataPath: path.dirname(this.configPath),
      hostName: testRelayHostName ?? workerRelayHostName(path.dirname(this.configPath)),
      chromeNativeMessagingDir: this.testBrowser.nativeMessagingDir(),
      allowTemporaryWindowsRegistration: testRelayHostName !== undefined,
      hostCommand: resolveWorkerChildCommand(['native-host']),
    });
    this.nodeExecutor = new WorkerNodeExecutor(() => configuredNodeExecRoots(config));
    // Both user-session workers use this computer's existing provider sign-ins.
    // Service mode retains its separate service account storage.
    applyWorkerProviderStateEnv(path.dirname(this.configPath), serviceMode, config.isolatedProviderState === true);
    setSharedClaudeAccountHomes(config.claudeAccountHomes);
    this.codexDeviceLogin = new WorkerCodexDeviceLogin({ config, getSocket: () => this.ws,
      getRegistered: () => this.registrationAccepted, getToken: () => this.config.nodeToken ?? this.config.authToken });
    this.claudeToken = new WorkerClaudeToken({ config, getSocket: () => this.ws,
      getRegistered: () => this.registrationAccepted, getToken: () => this.config.nodeToken ?? this.config.authToken });
    this.providerKey = new WorkerProviderKey({ config, getSocket: () => this.ws, getRegistered: () => this.registrationAccepted });
    this.instanceManager = new LocalInstanceManager(
      config.workingDirectories,
      config.maxConcurrentInstances,
      this.browserManager,
      this.androidManager,
      this.automationResult,
    );
    this.localModelSessionManager = new LocalModelSessionManager({
      maxSessions: config.maxConcurrentInstances,
    });
    this.streamDurability = new WorkerStreamDurability();
    this.notifier = new WorkerInstanceNotifier({
      getSocket: () => this.ws,
      getToken: () => this.config.nodeToken ?? this.config.authToken,
      getRegistered: () => this.registrationAccepted,
      durability: this.streamDurability,
    });
    this.rpcDispatcher = new WorkerRpcDispatcher({
      config: this.config,
      instanceManager: this.instanceManager,
      // Plan Queue job folders live beside this worker's config (`~/.orchestrator` by default).
      queueJobHost: new QueueJobHost({ root: path.dirname(this.configPath), folders: this.instanceManager }),
      setKeepAwake: enabled => this.keepAwake.setEnabled(enabled && !this.isShuttingDown),
      localModelSessionManager: this.localModelSessionManager,
      getFilesystemHandler: () => this.fsHandler!,
      getSyncHandler: () => this.getSyncHandler(),
      getTerminalHandler: () => this.getTerminalHandler(),
      applyConfigUpdate: (update) => this.applyConfigUpdate(update),
      getCdpTunnel: () => this.cdpTunnel,
      stopManagedBrowser: () => this.browserManager.shutdown(),
      executeNodeCommand: (params) => this.nodeExecutor.execute(params),
      recoverExtensionRelay: () => recoverWorkerExtensionRelay({
        config: this.config.extensionRelay,
        relay: this.extensionRelay,
        forceRegistrationCheck: () => this.checkExtensionRelayRegistration({ force: true }),
        sendHeartbeat: () => this.sendHeartbeat(),
      }),
      extensionTestInstall: this.extensionTestInstall,
      testBrowser: this.testBrowser,
      sendResult: (id, result) => this.notifier.sendResult(id, result),
      sendError: (id, code, message) => this.notifier.sendError(id, code, message),
      replayDurableEvents: (cursors) => this.notifier.replayDurableEvents(cursors),
      ackDurableEvents: (cursors) => {
        for (const cursor of cursors) this.streamDurability.ack(cursor.instanceId, cursor.seq);
      },
    });
    wireCdpTunnelEvents(this.cdpTunnel, this.notifier, this.config);
    wireInstanceEvents(this.instanceManager, this.localModelSessionManager, this.notifier);
    // Safety net: WorkerAgent is an EventEmitter. A Node EventEmitter that emits
    // 'error' with no listener THROWS synchronously and crashes the process. This
    // no-op listener guarantees a stray 'error' emit (from anywhere) is never
    // fatal — the worker must survive its own bugs and reconnect, not exit.
    this.on('error', (err) => {
      console.warn(
        '[WorkerAgent] Non-fatal internal error event',
        err instanceof Error ? err.message : String(err),
      );
    });
  }

  async connect(): Promise<void> {
    if (this.connecting) return; // Prevent concurrent connect() calls
    // A live socket already exists (e.g. a reconnect timer armed by discovery
    // while the first connect was in flight). Opening another would make the
    // coordinator replace the live one — the 2026-09-15 stale-close loop.
    if (this.hasLiveSocket()) return;
    this.connecting = true;
    this.isShuttingDown = false;
    getFileWatchRevival().start();
    this.connectionStatus?.set('connecting');

    try {
      // A test browser asked for in the installed home is refused below; until then nothing may start the relay or repair its registration.
      if (!this.testBrowser.refusesDefaultHome()) await this.runExtensionRelayStep('startup', () => this.extensionRelay.start());
      this.checkExtensionRelayRegistration({ force: true });
      if (this.config.extensionRelay?.enabled) await this.testBrowser.start(); // after the relay and its manifest exist
      this.capabilities = await reportCapabilities(
        this.config.workingDirectories,
        this.config.maxConcurrentInstances,
        this.browserManager.getSummary(),
        await this.androidManager.getSummary(),
        this.testBrowser.addTo(this.extensionRelay.getSummary()),
        this.fileTransferSummary(),
        this.capabilityExtras(),
      );
      this.rebuildFilesystemHandler();
      this.startContinuousDiscovery();

      // Resolve the addresses to try. Prefer the configured/discovered
      // candidates; only fall back to a blocking mDNS lookup when nothing is
      // configured at all (first run before pairing has persisted a URL).
      let candidates = this.getCandidateUrls();
      if (candidates.length === 0) {
        if (this.config.discoveryEnabled === false) {
          this.connectionStatus?.set('unreachable', { message: NO_SAVED_ADDRESS_MESSAGE });
          this.scheduleReconnect();
          return;
        }
        const found = await new DiscoveryClient().discover(this.config.namespace, 10_000);
        if (!found) {
          console.warn(
            `mDNS discovery found no coordinator for namespace "${this.config.namespace}" — will retry`
          );
          this.connectionStatus?.set('unreachable', { message: NO_SAVED_ADDRESS_MESSAGE });
          this.scheduleReconnect();
          return;
        }
        candidates = [buildDiscoveredCoordinatorUrl(found, this.activeCoordinatorUrl ?? this.config.coordinatorUrl)];
      }

      const token = this.config.nodeToken ?? this.config.authToken;

      // Probe routes concurrently before authenticating. A stale LAN address
      // must not add its full socket timeout to every startup retry.
      let remainingCandidates = candidates;
      this.certificateMismatchUrls.clear();
      while (remainingCandidates.length > 0) {
        const readyCandidate = await firstReachableCoordinatorCandidate(
          remainingCandidates,
          (url, signal) => probeCoordinatorCandidate(url, signal, COORDINATOR_PROBE_TIMEOUT_MS, {
            failed: (failedUrl, error) => this.localNetwork.noteFailure(failedUrl, error),
            reached: (reachedUrl, address) => this.localNetwork.noteReachable(reachedUrl, address),
          }),
        );
        if (!readyCandidate) {
          await this.localNetwork.settle();
          const notice = this.localNetwork.notice();
          console.log(`Coordinator network not ready; deferring WebSocket connection${notice ? `. ${notice}` : ''}`);
          break;
        }
        // Connected another way (say Tailscale) while a home-network address
        // failed: settle it in the background; the next heartbeat carries it.
        void this.localNetwork.settle();
        if (await this.tryConnect(readyCandidate, token)) {
          return;
        }
        console.warn(`Coordinator candidate unreachable: ${readyCandidate}`);
        remainingCandidates = remainingCandidates.filter((url) => url !== readyCandidate);
      }

      // Every known address failed — re-probe mDNS in case the host moved and
      // is advertising a fresh address, then retry on the usual backoff.
      this.connectionStatus?.set('unreachable', {
        coordinatorUrl: candidates[0],
        message: this.localNetwork.notice()
          ?? (this.certificateMismatchUrls.size > 0
            ? certificateMismatchMessage([...this.certificateMismatchUrls])
            : noAnswerMessage(candidates)),
      });
      const rediscovered = this.config.discoveryEnabled === false ? null : await new DiscoveryClient().discover(
        this.config.namespace,
        REDISCOVERY_TIMEOUT_MS
      );
      if (rediscovered) {
        this.activeCoordinatorUrl = buildDiscoveredCoordinatorUrl(rediscovered, this.activeCoordinatorUrl ?? this.config.coordinatorUrl);
      }
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  /** What the worker knows about its own connection, for the capability report. */
  private capabilityExtras(): ReportCapabilitiesExtras {
    return {
      ...(this.codexDeviceLogin.enabledFor('codex') ? { codexDeviceLogin: 1 as const } : {}),
      ...(this.codexDeviceLogin.enabledFor('copilot') ? { copilotDeviceLogin: 1 as const } : {}),
      ...(this.claudeToken.enabled() ? { claudeToken: 1 as const } : {}),
      ...(this.providerKey.enabled() ? { providerKey: 1 as const } : {}),
      ...(this.config.omitCapabilities ? { omitCapabilities: this.config.omitCapabilities } : {}),
      connectionNotice: this.localNetwork.notice(),
      localNetwork: this.localNetwork.current,
      configDir: path.dirname(this.configPath),
    };
  }

  private getCandidateUrls(): string[] {
    return buildCoordinatorCandidates(
      this.activeCoordinatorUrl,
      this.config.coordinatorUrl,
      [...(this.config.coordinatorUrls ?? []), ...(this.config.advertisedCoordinatorUrls ?? [])]
    );
  }

  /**
   * Attempt a single coordinator connection. Resolves `true` once the socket
   * opens (registration is sent synchronously on `open`), or `false` on
   * error/close/timeout so the caller can fail over to the next candidate.
   * Never rejects.
   */
  private tryConnect(url: string, token: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let opened = false;
      const ws = new WebSocket(url, {
        headers: { Authorization: `Bearer ${token}` },
        maxPayload: WORKER_NODE_WS_MAX_PAYLOAD_BYTES,
      });

      const timer = setTimeout(() => {
        if (opened) return;
        console.warn(`Connection to ${url} timed out after ${CONNECT_TIMEOUT_MS}ms`);
        const closable = ws as unknown as { terminate?: () => void; close?: () => void };
        if (typeof closable.terminate === 'function') {
          closable.terminate();
        } else if (typeof closable.close === 'function') {
          closable.close();
        }
        resolve(false);
      }, CONNECT_TIMEOUT_MS);

      ws.on('open', () => {
        opened = true;
        clearTimeout(timer);
        const previous = this.ws;
        // Detach the previous socket BEFORE closing it so its close handler
        // sees `ws !== this.ws` and leaves this new connection alone.
        this.ws = ws;
        if (previous && previous !== ws) {
          this.resetCoordinatorSession('coordinator_disconnected');
          this.retireSupersededSocket(previous);
        }
        this.registrationAccepted = false;
        this.activeCoordinatorUrl = url;
        console.log(`Connected to coordinator at ${url}`);
        this.connectionStatus?.set('registering', { coordinatorUrl: url });
        this.armRegistrationWatchdog(ws);
        this.sendRegistration();
        this.startContinuousDiscovery();
        resolve(true);
      });

      ws.on('message', (data: Buffer | string) => {
        if (ws === this.ws) this.connectionStatus?.noteContact();
        this.handleMessage(data.toString(), ws);
      });
      ws.on('pong', () => { if (ws === this.ws) this.connectionStatus?.noteContact(); });

      ws.on('close', (code?: number, reason?: Buffer) => {
        if (!opened) {
          clearTimeout(timer);
          resolve(false);
          return;
        }
        const closeDetails = { url, code, reason: reason?.toString?.() || undefined };
        // Handlers are per socket. The coordinator closes a socket it replaced
        // (1001) after the replacement is already this.ws; tearing down here
        // would wipe the healthy connection and schedule yet another socket.
        if (ws !== this.ws) {
          console.log('[WorkerAgent] Stale coordinator socket closed; ignoring', closeDetails);
          return;
        }
        console.warn('[WorkerAgent] Coordinator socket closed', closeDetails);
        this.ws = null;
        this.resetCoordinatorSession('coordinator_disconnected');
        if (!this.isShuttingDown) {
          this.connectionStatus?.set('reconnecting', { coordinatorUrl: url });
          this.scheduleReconnect();
        }
      });

      ws.on('error', (err) => {
        if (!opened) {
          console.warn(
            `Connection to ${url} failed: ${err instanceof Error ? err.message : err}`
          );
          if ((err as NodeJS.ErrnoException).code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
            this.certificateMismatchUrls.add(url);
          }
          clearTimeout(timer);
          resolve(false);
          return;
        }
        if (ws !== this.ws) {
          console.log(
            `[WorkerAgent] Stale coordinator socket error; ignoring: ${err instanceof Error ? err.message : String(err)}`,
          );
          this.forceCloseSocket(ws);
          return;
        }
        // Post-open socket error. Under network saturation this fires when the
        // link resets, and when the coordinator rejects an oversized frame with
        // WS 1009 it fires here too. Previously this re-emitted 'error' on the
        // WorkerAgent EventEmitter — with no 'error' listener that THREW and
        // crashed the whole worker with nothing to restart it (the root cause of
        // the 2026-07-03 "never re-registered" incident). Log it and tear the
        // socket down; the paired 'close' event re-enters the reconnect loop.
        console.warn(
          `[WorkerAgent] Coordinator socket error after connect: ${err instanceof Error ? err.message : String(err)}`,
        );
        this.forceCloseSocket(ws);
      });
    });
  }

  /**
   * A main Harness that accepts the socket but never answers the registration
   * is as dead as one that went silent later: say so and reconnect, rather than
   * sit on "Connecting..." with no retry (heartbeats only start once accepted).
   */
  private armRegistrationWatchdog(ws: WebSocket): void {
    const timer = setTimeout(() => {
      if (ws !== this.ws || this.registrationAccepted || this.isShuttingDown) return;
      console.warn('[WorkerAgent] Coordinator never answered registration; reconnecting');
      this.connectionStatus?.set('unreachable', { message: SILENT_COORDINATOR_MESSAGE });
      this.forceCloseSocket(ws);
    }, REGISTRATION_ANSWER_TIMEOUT_MS);
    ws.on('close', () => clearTimeout(timer));
  }

  async disconnect(): Promise<void> {
    this.isShuttingDown = true;
    this.codexDeviceLogin.shutdown();
    this.claudeToken.shutdown();
    this.providerKey.shutdown();
    this.keepAwake.shutdown();
    this.connectionStatus?.set('stopped'); // first: cleanup below can take a while, and Harness reads this
    this.stopHeartbeat();
    this.stopContinuousDiscovery();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.notifier.flushOutputBuffer();
    this.rejectPendingRequests('worker_shutting_down');
    await this.instanceManager.terminateAll();
    await this.localModelSessionManager.terminateAll();
    this.fsHandler?.cleanupAllWatchers();
    getFileWatchRevival().stop();
    this.terminalHandler?.killAll();
    this.cdpTunnel.closeAll();
    this.extensionTestInstall.dispose();
    await this.testBrowser.stop();
    await this.extensionRelay.stop();
    await this.automationResult.stop();
    await this.browserManager.shutdown();
    await this.androidManager.shutdown();
    if (this.ws) {
      this.ws.close(1000, 'Worker shutting down');
      this.ws = null;
    }
  }

  // -- Registration & heartbeat -----------------------------------------------

  /** Exposed for testing. */
  buildRegistrationMessage(): RpcMessage {
    const id = `reg-${Date.now()}`;
    this.pendingRegistrationId = id;
    const params: Record<string, unknown> = {
      nodeId: this.config.nodeId,
      name: this.config.name,
      capabilities: this.capabilities,
      token: this.config.nodeToken ?? this.config.authToken,
    };
    if (this.retryRegistrationWithRecovery && this.config.nodeToken && this.config.recoveryToken) {
      params['recoveryToken'] = this.config.recoveryToken;
    }
    return {
      jsonrpc: '2.0',
      id,
      method: NODE_TO_COORDINATOR.REGISTER,
      params,
    };
  }

  private sendRegistration(): void {
    this.notifier.send(this.buildRegistrationMessage());
  }

  sendRequest<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30_000,
  ): Promise<T> {
    if (!this.registrationAccepted) {
      return Promise.reject(new Error('worker_not_registered'));
    }
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('coordinator_not_connected'));
    }

    const id = `worker-${++this.requestCounter}`;
    const token = this.config.nodeToken ?? this.config.authToken;
    const request: RpcMessage = {
      jsonrpc: '2.0',
      id,
      method,
      params: {
        ...params,
        ...(token ? { token } : {}),
      },
    };

    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`worker_request_timeout:${method}`));
      }, timeoutMs);
      this.pendingRequests.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timeout,
        method,
      });
      ws.send(JSON.stringify(request), (err) => {
        if (!err) {
          return;
        }
        const pending = this.pendingRequests.get(id);
        if (!pending) {
          return;
        }
        clearTimeout(pending.timeout);
        this.pendingRequests.delete(id);
        reject(err);
      });
    });
  }

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      // The heartbeat refreshes capabilities (memory/browser probes) which can
      // reject. An unhandled rejection here would surface as a process-level
      // `unhandledRejection` — fatal for a worker with no supervision. Swallow
      // and log: a missed heartbeat is recoverable, a dead process is not.
      this.sendHeartbeat().catch((err) => {
        console.warn(
          '[WorkerAgent] Heartbeat failed (non-fatal)',
          err instanceof Error ? err.message : String(err),
        );
      });
    }, this.config.heartbeatIntervalMs);
  }

  private hasLiveSocket(): boolean {
    if (!this.ws) return false;
    return this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING;
  }

  /** Drop per-connection state. Callers decide what happens to `this.ws`. */
  private resetCoordinatorSession(reason: string): void {
    this.codexDeviceLogin.shutdown();
    this.claudeToken.shutdown();
    this.providerKey.shutdown();
    this.stopHeartbeat();
    this.keepAwake.shutdown();
    this.registrationAccepted = false;
    this.rejectPendingRequests(reason);
    this.cdpTunnel.closeAll();
  }

  /** Close a socket that a newer connection replaced; its close event is ignored. */
  private retireSupersededSocket(previous: WebSocket): void {
    console.warn('[WorkerAgent] Closing superseded coordinator socket');
    try {
      previous.close(1000, 'Superseded by worker');
    } catch {
      this.forceCloseSocket(previous);
    }
  }

  /**
   * Terminate a coordinator socket without letting a throw escape. Used by the
   * post-open error handler and by the process-level fatal-error handler. The
   * socket's own 'close' event re-enters the reconnect loop.
   */
  private forceCloseSocket(ws: WebSocket | null): void {
    if (!ws) return;
    const closable = ws as unknown as { terminate?: () => void; close?: (code?: number, reason?: string) => void };
    try {
      if (typeof closable.terminate === 'function') {
        closable.terminate();
      } else if (typeof closable.close === 'function') {
        closable.close();
      }
    } catch {
      /* already closing */
    }
  }

  /**
   * Recover from a process-level `uncaughtException` / `unhandledRejection`
   * instead of exiting. Tears down the current socket (its 'close' schedules a
   * reconnect) and, if no socket is live, schedules a reconnect directly. The
   * worker survives its own bugs; only unrecoverable config errors should exit.
   */
  handleFatalProcessError(): void {
    if (this.isShuttingDown) return;
    const ws = this.ws;
    if (ws) {
      this.forceCloseSocket(ws);
    } else {
      this.scheduleReconnect();
    }
  }

  private async sendHeartbeat(): Promise<void> {
    if (this.connectionStatus?.heartbeat(() => this.ws?.ping())) return this.forceCloseSocket(this.ws); // silent link: reconnect
    this.checkExtensionRelayRegistration();
    const socket = this.ws;
    const capabilities = await reportCapabilities(
      this.config.workingDirectories,
      this.config.maxConcurrentInstances,
      this.browserManager.getSummary(),
      await this.androidManager.getSummary(),
      this.testBrowser.addTo(this.extensionRelay.getSummary()),
      this.fileTransferSummary(),
      this.capabilityExtras(),
    );
    if (socket !== this.ws) return; // Never send an old connection's pending report after reconnect.
    this.capabilities = {
      ...capabilities,
      processorSampleAt: Date.now(),
      heartbeatIntervalMs: this.config.heartbeatIntervalMs,
    };
    this.notifier.send({
      jsonrpc: '2.0',
      method: NODE_TO_COORDINATOR.HEARTBEAT,
      params: {
        nodeId: this.config.nodeId,
        capabilities: this.capabilities,
        activeInstances: this.instanceManager.getInstanceCount(),
        token: this.config.nodeToken ?? this.config.authToken
      }
    });
  }

  async applyConfigUpdate(update: {
    browserAutomation?: WorkerBrowserAutomationConfig;
    androidAutomation?: WorkerAndroidAutomationConfig;
    extensionRelay?: WorkerExtensionRelayConfig;
    fileTransfer?: WorkerFileTransferConfig;
  }): Promise<{
    browserAutomation?: WorkerNodeBrowserAutomationSummary;
    androidAutomation?: WorkerNodeAndroidAutomationSummary;
    extensionRelay?: WorkerNodeExtensionRelaySummary;
    fileTransfer?: WorkerNodeFileTransferSummary;
  }> {
    if (update.browserAutomation) {
      const merged: WorkerBrowserAutomationConfig = {
        ...this.config.browserAutomation,
        ...update.browserAutomation,
      };
      this.config.browserAutomation = merged;
      persistConfig(this.configPath, this.config);
      await this.browserManager.reconfigure(merged);
      this.rebuildFilesystemHandler();
    }
    if (update.androidAutomation) {
      const merged: WorkerAndroidAutomationConfig = {
        ...this.config.androidAutomation,
        ...update.androidAutomation,
      };
      this.config.androidAutomation = merged;
      persistConfig(this.configPath, this.config);
      await this.androidManager.reconfigure(merged);
    }
    if (update.extensionRelay) {
      const merged = ensureExtensionRelayDefaults(
        {
          ...this.config.extensionRelay,
          ...update.extensionRelay,
        },
        () => defaultExtensionRelaySocketPath(path.dirname(this.configPath)),
      ) ?? { enabled: false };
      this.config.extensionRelay = merged;
      persistConfig(this.configPath, this.config);
      if (!this.testBrowser.refusesDefaultHome()) await this.runExtensionRelayStep('reconfigure', () => this.extensionRelay.reconfigure(merged));
      this.checkExtensionRelayRegistration({ force: true });
    }
    if (update.fileTransfer) {
      this.config.fileTransfer = normalizeFileTransferConfig(update.fileTransfer, os.homedir(), path.dirname(this.configPath));
      persistConfig(this.configPath, this.config);
      this.rebuildFilesystemHandler();
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      await this.sendHeartbeat();
    }
    return {
      browserAutomation: this.browserManager.getSummary(),
      androidAutomation: await this.androidManager.getSummary(),
      extensionRelay: this.testBrowser.addTo(this.extensionRelay.getSummary()),
      fileTransfer: this.fileTransferSummary(),
    };
  }

  private fileTransferSummary(): WorkerNodeFileTransferSummary | undefined {
    return buildWorkerFileTransferSummary(this.config.fileTransfer, this.browserManager.getSummary());
  }

  private fileTransferRoots(): WorkerNodeFileTransferSummary['roots'] {
    const summary = this.fileTransferSummary();
    return summary?.enabled ? summary.roots : [];
  }

  /**
   * Rebuild every handler whose allowlist derives from the file-transfer roots.
   * Called whenever the transfer roots can change (fileTransfer config, and
   * browser automation — which contributes the browser-downloads root).
   */
  private rebuildFilesystemHandler(): void {
    this.fsHandler?.cleanupAllWatchers();
    this.fsHandler = new NodeFilesystemHandler(
      this.config.workingDirectories,
      { onFsEvent: (event) => this.sendFsEvent(event) },
      this.fileTransferRoots(),
    );
    // Drop the memoized sync handler so it picks up the new roots too;
    // a stale allowlist here is exactly the LT-010 failure mode.
    this.syncHandler = null;
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private scheduleReconnect(): void {
    if (this.isShuttingDown) return;

    // Don't stack multiple reconnect timers
    if (this.reconnectTimer) return;

    if (shouldResetReconnectAttempt(this.connectedAt, Date.now())) {
      this.reconnectAttempt = 0;
    }
    this.connectedAt = 0;

    const delay = nextReconnectDelayMs(this.reconnectAttempt);
    this.reconnectAttempt++;
    console.log(
      `Reconnecting in ${delay}ms (attempt ${this.reconnectAttempt})...`
    );

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = undefined;
      try {
        await this.connect();
      } catch {
        this.connectionStatus?.set('unreachable', { message: INTERNAL_CONNECT_ERROR_MESSAGE }); this.scheduleReconnect(); // threw before any socket existed: no close handler retries
      }
    }, delay);
  }

  // -- Continuous discovery ----------------------------------------------------

  /**
   * Keep mDNS browser running so the worker detects coordinator restarts
   * or IP changes. Reuses the existing DiscoveryClient if already running.
   */
  private startContinuousDiscovery(): void {
    if (this.config.discoveryEnabled === false || this.discoveryClient) return;

    this.discoveryClient = new DiscoveryClient();
    this.discoveryClient.startContinuous(
      this.config.namespace,
      (coordinator) => {
        const discoveredUrl = buildDiscoveredCoordinatorUrl(coordinator, this.activeCoordinatorUrl ?? this.config.coordinatorUrl);
        const currentUrl = this.activeCoordinatorUrl ?? this.config.coordinatorUrl;
        if (discoveredUrl !== currentUrl) {
          this.activeCoordinatorUrl = discoveredUrl;
          console.log(
            `Coordinator discovered at ${discoveredUrl}; future reconnects will use it`
          );
        }

        // Coordinator re-appeared or changed IP — reconnect if we're disconnected.
        // An in-flight connect() either opens a socket or schedules its own
        // retry; arming a second timer here would open a duplicate socket.
        if (!this.connecting && !this.hasLiveSocket()) {
          console.log(
            `Coordinator re-discovered at ${coordinator.host}:${coordinator.port}, reconnecting...`
          );
          this.scheduleReconnect();
        }
      },
      (name) => {
        console.warn(`Coordinator ${name} disappeared from mDNS`);
      }
    );
  }

  private stopContinuousDiscovery(): void {
    this.discoveryClient?.stopContinuous();
    this.discoveryClient = null;
  }

  // -- Message handling -------------------------------------------------------

  /** `source` is the socket the frame arrived on; omitted only by unit tests. */
  private handleMessage(raw: string, source?: WebSocket): void {
    let msg: RpcMessage;
    try {
      msg = JSON.parse(raw) as RpcMessage;
    } catch {
      console.error('Invalid JSON from coordinator');
      return;
    }

    if (this.codexDeviceLogin.handleMessage(msg, source)) return;
    if (this.claudeToken.handleMessage(msg, source)) return;
    if (this.providerKey.handleMessage(msg, source)) return;
    // Response to one of our requests
    if (msg.result !== undefined || msg.error !== undefined) {
      const isRegistrationResponse = msg.id !== undefined && msg.id === this.pendingRegistrationId;
      if (isRegistrationResponse && source !== undefined && source !== this.ws) {
        // A superseded socket must not accept or reject the active socket's registration.
        console.log('[WorkerAgent] Ignoring registration response from a superseded socket');
        return;
      }
      if (msg.id !== undefined && msg.id === this.pendingRegistrationId && msg.error) {
        this.handleRegistrationError(msg.error);
        return;
      }

      // Enrollment token is only issued on first registration. Subsequent
      // reconnects reuse the persisted nodeToken, and the coordinator
      // responds with { ok: true } — no new token is issued.
      if (
        msg.id !== undefined &&
        msg.id === this.pendingRegistrationId &&
        msg.result !== null &&
        typeof msg.result === 'object'
      ) {
        const enrollment = msg.result as EnrollmentResult;
        let changed = false;
        if (enrollment.token) {
          this.config.nodeToken = enrollment.token;
          changed = true;
        }
        if (enrollment.recoveryToken) {
          this.config.recoveryToken = enrollment.recoveryToken;
          changed = true;
        }
        if (changed) {
          persistConfig(this.configPath, this.config);
        }
        this.retryRegistrationWithRecovery = false;
        this.pendingRegistrationId = null;
        this.registrationAccepted = true;
        this.coordinatorSleepsIdleSessions = enrollment.sleepsIdleSessionsOnWorkerRestart === true;
        // Record when this connection became stable. Do NOT reset
        // `reconnectAttempt` here: that would defeat the stable-connection gate
        // in scheduleReconnect() and let a flapping link (drops seconds after
        // registering) hammer the coordinator instead of backing off. The
        // counter is reset in exactly one place — scheduleReconnect(), and only
        // after ≥stableConnectionResetMs of continuous uptime.
        this.connectedAt = Date.now();
        console.log('[WorkerAgent] Registration accepted', {
          nodeId: this.config.nodeId,
          coordinator: this.activeCoordinatorUrl ?? this.config.coordinatorUrl,
          enrolled: changed,
        });
        this.notifier.flushCriticalQueue(); // Deliver queued state changes only after registration is accepted.
        this.connectionStatus?.set('connected', { coordinatorUrl: this.activeCoordinatorUrl ?? this.config.coordinatorUrl });
        this.startHeartbeat();
      }
      if (msg.id !== undefined && this.resolvePendingRequest(msg)) {
        return;
      }
      return;
    }

    // RPC request from coordinator
    if (msg.method && msg.id !== undefined) {
      this.handleRpcRequest(msg);
      return;
    }

    // RPC notification from coordinator
    if (msg.method) {
      this.handleRpcNotification(msg);
    }
  }

  private handleRegistrationError(error: unknown): void {
    const message = error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : 'registration rejected';
    this.pendingRegistrationId = null;
    this.registrationAccepted = false;
    const justTriedRecovery = this.retryRegistrationWithRecovery;
    if (justTriedRecovery) {
      this.retryRegistrationWithRecovery = false;
      console.warn(
        `Registration recovery rejected (${message}); falling back to pairing token if available`
      );
    }

    if (!justTriedRecovery && this.config.nodeToken && this.config.recoveryToken) {
      console.warn(
        `Registration rejected (${message}); retrying with same-node recovery token`
      );
      this.retryRegistrationWithRecovery = true;
      this.ws?.close(4001, 'Retry registration with recovery token');
      return;
    }

    if (this.config.nodeToken && this.config.authToken) {
      console.warn(
        `Registration rejected (${message}); clearing persisted node credentials and retrying with pairing token`
      );
      delete this.config.nodeToken;
      delete this.config.recoveryToken;
      persistConfig(this.configPath, this.config);
      this.ws?.close(4001, 'Retry registration with pairing token');
      return;
    }

    console.warn(`Registration rejected (${message})`);
    this.connectionStatus?.set('rejected', { message });
  }

  private async handleRpcRequest(msg: RpcMessage): Promise<void> {
    return this.activity.track(msg.method, this.rpcDispatcher.handleRpcRequest(msg));
  }

  private resolvePendingRequest(msg: RpcMessage): boolean {
    if (msg.id === undefined) {
      return false;
    }
    const pending = this.pendingRequests.get(msg.id);
    if (!pending) {
      return false;
    }
    clearTimeout(pending.timeout);
    this.pendingRequests.delete(msg.id);
    if (msg.error) {
      pending.reject(new Error(`RPC error ${msg.error.code}: ${msg.error.message}`));
      return true;
    }
    pending.resolve(msg.result);
    return true;
  }

  private rejectPendingRequests(reason: string): void {
    for (const [id, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timeout);
      this.pendingRequests.delete(id);
      pending.reject(new Error(`${reason}:${pending.method}`));
    }
  }

  private handleRpcNotification(msg: RpcMessage): void {
    const advertised = parseCoordinatorAddressesNotification(msg);
    if (advertised) {
      if (applyAdvertisedCoordinatorUrls(this.config, advertised)) persistConfig(this.configPath, this.config);
      return;
    }
    this.rpcDispatcher.handleRpcNotification(msg);
  }

  private async runExtensionRelayStep(label: string, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      console.warn(`[WorkerAgent] Browser extension relay ${label} failed`, error instanceof Error ? error.message : String(error));
    }
  }

  private checkExtensionRelayRegistration(options: { force?: boolean } = {}): void {
    if (!this.config.extensionRelay?.enabled || this.testBrowser.refusesDefaultHome()) {
      this.lastExtensionRelayRegistrationCheckAt = null;
      this.extensionRelay.setRegistrationSummary(undefined);
      return;
    }
    const now = Date.now();
    if (
      options.force !== true
      && this.lastExtensionRelayRegistrationCheckAt !== null
      && now - this.lastExtensionRelayRegistrationCheckAt < EXTENSION_RELAY_REGISTRATION_CHECK_INTERVAL_MS
    ) {
      return;
    }
    this.lastExtensionRelayRegistrationCheckAt = now;
    const summary = this.extensionRelayRegistration.checkAndRepair(this.config.extensionRelay);
    this.extensionRelay.setRegistrationSummary(summary);
    this.prepareLegacyExtensionNativeHostRuntime();
  }

  private prepareLegacyExtensionNativeHostRuntime(): void {
    const token = this.extensionRelay.getExtensionToken();
    if (
      !this.extensionRelay.isEnabled()
      || !isDefaultWorkerHome(path.dirname(this.configPath))
      || !token
      || this.config.extensionRelay?.legacyNameRegistration === false
    ) {
      return;
    }
    prepareLegacyExtensionRelayNativeHostRuntime({
      userDataPath: path.dirname(this.configPath),
      socketPath: this.extensionRelay.getSocketPath(),
      extensionToken: token,
      hostCommand: resolveWorkerChildCommand(['native-host']),
      warnedFailures: this.legacyNativeHostWarnedFailures,
    });
  }

  private getSyncHandler(): SyncHandler {
    if (!this.syncHandler) {
      // Sync must share the file-transfer allowlist with upload/download, not
      // just the working directories — otherwise the sync tools reject the very
      // roots `upload_to_node` accepts (LT-010). Read-only roots stay readable
      // and are refused on write as read-only.
      const workingDirectories = this.config.workingDirectories ?? [];
      const transferRoots = this.fileTransferRoots();
      this.syncHandler = new SyncHandler({
        readRoots: [...workingDirectories, ...transferRoots.map((root) => root.path)],
        writeRoots: [
          ...workingDirectories,
          ...transferRoots.filter((root) => root.write).map((root) => root.path),
        ],
      });
    }
    return this.syncHandler;
  }

  private getTerminalHandler(): WorkerTerminalHandler {
    if (!this.terminalHandler) {
      this.terminalHandler = new WorkerTerminalHandler(
        this.config.workingDirectories ?? [],
        {
          onOutput: (sessionId, data) => this.sendTerminalOutput(sessionId, data),
          onExit: (sessionId, exitCode, signal) =>
            this.sendTerminalExit(sessionId, exitCode, signal)
        }
      );
    }
    return this.terminalHandler;
  }

  private sendTerminalOutput(sessionId: string, data: string): void {
    this.notifier.send({
      jsonrpc: '2.0',
      method: NODE_TO_COORDINATOR.TERMINAL_OUTPUT,
      params: {
        sessionId,
        data,
        token: this.config.nodeToken ?? this.config.authToken
      }
    });
  }

  private sendTerminalExit(
    sessionId: string,
    exitCode: number | null,
    signal: string | null
  ): void {
    this.notifier.send({
      jsonrpc: '2.0',
      method: NODE_TO_COORDINATOR.TERMINAL_EXIT,
      params: {
        sessionId,
        exitCode,
        signal,
        token: this.config.nodeToken ?? this.config.authToken
      }
    });
  }

  private sendFsEvent(event: FsEventNotification): void {
    this.notifier.send({
      jsonrpc: '2.0',
      method: NODE_TO_COORDINATOR.FS_EVENT,
      params: {
        ...event,
        token: this.config.nodeToken ?? this.config.authToken
      }
    });
  }
}
