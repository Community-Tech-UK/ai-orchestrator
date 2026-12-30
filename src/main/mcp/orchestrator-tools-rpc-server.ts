import { assertToolAllowed } from './livetest-child-tool-approval';
import { SESSION_READ_RPC_SPECS } from './orchestrator-session-read-tools';
import { parseOrchestratorToolsRpcParams, type OrchestratorToolsRpcParams } from './orchestrator-tools-rpc-params';
/**
 * Parent-side RPC server for the orchestrator-tools MCP surface. Thin stdio
 * forwarders in `aio-mcp` call this socket so native DB modules stay in the
 * Electron parent process.
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import { dispatchConnectorRpc } from './connector-rpc';
import { isConnectorSetupLookup } from './connector-rpc-rate-limit';
import type { ConnectorCallGuard } from './connector-agent-tools';
import { automationInvocations } from '../automations/automation-invocation-context';
import { app } from 'electron';
import { registerCleanup as registerGlobalCleanup } from '../util/cleanup-registry';
import { getLogger } from '../logging/logger';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import type { SqliteDriver } from '../db/sqlite-driver';
import { getConversationLedgerService, type ConversationLedgerService } from '../conversation-ledger';
import { createOperatorTables } from '../operator/operator-schema';
import { createSessionMessagesTables } from '../instance/session-messages-schema';
import { defaultOperatorDbPath } from '../operator/operator-database';
import {
  createOrchestratorToolDefinitions,
  CreateAutomationArgsSchema,
  DeleteAutomationArgsSchema,
  ExecOnNodeArgsSchema,
  GitBatchPullArgsSchema,
  ListAutomationsArgsSchema,
  ListRemoteNodesArgsSchema,
  PostponeAutomationArgsSchema,
  ReadNodeOutputArgsSchema,
  TerminateNodeInstanceArgsSchema,
  RunOnNodeArgsSchema,
  UpdateAutomationArgsSchema,
  type CreateAutomationFn,
  type DeleteAutomationFn,
  type ExecOnNodeFn,
  type FileTransferToolContext,
  type ListAutomationsFn,
  type ListRemoteNodesFn,
  type OrchestratorToolRuntimeContext,
  type PostponeAutomationFn,
  type ReadInstanceOutputFn,
  type TerminateNodeInstancesFn,
  type SpawnRemoteInstanceFn,
  type UpdateAutomationFn,
} from './orchestrator-tools';
import type { AutomationToolContext } from './orchestrator-automation-tools';
import type { GetDocReviewResultFn, RequestDocReviewFn } from './doc-review-tools';
import { isPlanQueueRpcMethod, PLAN_QUEUE_TOOL_NAMES, type PlanQueueToolOperations } from './plan-queue-tools';
import { dispatchPlanQueueCliRpc, isPlanQueueCliRpcMethod, readPlanQueueCliStatus } from './orchestrator-tools-rpc-plan-queue';
import { PLAN_QUEUE_CLI_STATUS_METHOD } from './plan-queue-cli-contracts';
import {
  InstallTestBrowserExtensionArgsSchema,
  type ProbeTestBrowserUnsharedTabFn,
  IssueRemoteNodePairingArgsSchema,
  ResetNodeConnectionArgsSchema,
  RestoreTestBrowserExtensionArgsSchema,
  type InstallTestBrowserExtensionFn,
  type IssueRemoteNodePairingFn,
  type NodeConnectionToolContext,
  type ResetNodeConnectionFn,
  type RestoreTestBrowserExtensionFn,
} from './orchestrator-node-connection-tools';
import { SendNodeInputArgsSchema, type SendNodeInputFn } from './orchestrator-node-input-tools';
import type { HostProcessToolContext } from './orchestrator-host-process-tools';
import type { AccountTrialOperations } from '../../shared/types/account-trial.types';
import type { CodexTestProfileOperations } from '../../shared/types/codex-test-profile.types';
import {
  ListMessageableSessionsArgsSchema,
  SendSessionMessageArgsSchema,
  type SessionMessagingToolService,
} from './orchestrator-session-messaging-tools';
import {
  SettingsPrivilegedGetPayloadSchema,
  SettingsPrivilegedListPayloadSchema,
  SettingsPrivilegedResetPayloadSchema,
  SettingsPrivilegedSetPayloadSchema,
  SettingsToolGetPayloadSchema,
  SettingsToolListPayloadSchema,
  SettingsToolResetPayloadSchema,
  SettingsToolSetPayloadSchema,
  SettingsToolUpdateNodeConfigPayloadSchema,
} from '@contracts/schemas/settings';
import type {
  SettingsChangeBroadcaster,
  SettingsManagerForTools,
  SettingsToolContext,
  UpdateNodeConfigFn,
} from './orchestrator-settings-tools';
import {
  privilegedGetSetting,
  privilegedListSettings,
  privilegedResetSetting,
  privilegedSetCheckedSetting,
  privilegedSetSetting,
} from './orchestrator-settings-tools';
import { assertCallerMayChangeSetting, isCheckedChannelOnlySettingKey } from '../core/config/settings-privileged-keys';
import type { McpServerToolDefinition } from './mcp-server-tools';
import { createToolsetRegistry } from '../tools/toolsets';
import {
  FILE_TRANSFER_RPC_SPECS,
  FILE_TRANSFER_TOOL_NAMES,
} from './orchestrator-tools-rpc-file-transfer';
import type { OrchestratorEvidenceToolContext } from './orchestrator-evidence-tools';
import { EVIDENCE_RPC_SPECS } from './orchestrator-tools-rpc-evidence';
import { createOrchestratorToolsSocketPath } from './orchestrator-tools-socket-path';
import { OrchestratorToolsRpcInstanceCapability } from './orchestrator-tools-rpc-capability';
import {
  handleOneShotOrchestratorToolsRpcSocket,
  type OrchestratorToolsRpcSocketRequest,
} from './orchestrator-tools-rpc-socket';
import { dispatchLocalAiCliRpc, isLocalAiCliRpcMethod, type LocalAiCliOperations } from './orchestrator-tools-rpc-local-ai';
import { dispatchLoopCliRpc, isLoopCliMutationMethod, isLoopCliRpcMethod, type LoopCliOperations } from './orchestrator-tools-rpc-loop';
import { dispatchSessionCliRpc, isSessionCliRpcMethod, type SessionCliOperations } from './orchestrator-tools-rpc-session';
import { dispatchPauseCliRpc, isPauseCliRpcMethod } from './orchestrator-tools-rpc-pause';
import { dispatchAppMaintenanceCliRpc, isAppMaintenanceCliRpcMethod } from './orchestrator-tools-rpc-app-maintenance';
import { dispatchMicrosoft365CliRpc, isMicrosoft365CliRpcMethod } from './orchestrator-tools-rpc-microsoft365';
import { dispatchAdminActionCliRpc, isAdminActionCliRpcMethod } from './orchestrator-tools-rpc-admin-action';
import { dispatchHomeBaseCliRpc, isHomeBaseCliRpcMethod } from './orchestrator-tools-rpc-home-base';
import { dispatchCopilotAccountCliRpc, isCopilotAccountCliRpcMethod, type CopilotAccountCliOperations } from './orchestrator-tools-rpc-copilot-account';
import { dispatchBrowserCredentialsCliRpc, isBrowserCredentialsCliRpcMethod } from './orchestrator-tools-rpc-browser-credentials';
import { MAIL_TOOL_NAMES } from './orchestrator-mail-tools';
import { dispatchToolRevealRpc, isToolRevealRpcMethod, OrchestratorToolRevealStore } from './orchestrator-tools-rpc-tool-reveal';

const logger = getLogger('OrchestratorToolsRpcServer');

/** Per-surface tool scoping for spawn-depth defense-in-depth. */
const ORCHESTRATOR_TOOLSETS = createToolsetRegistry([
  { name: 'orchestrator-tools-full', tools: ['git_batch_pull', 'list_remote_nodes', 'run_on_node', 'start_project_session', ...MAIL_TOOL_NAMES, 'exec_on_node', 'account_trial', 'codex_test_profile', 'read_node_output', 'send_node_input', ...FILE_TRANSFER_TOOL_NAMES, 'list_settings', 'get_setting', 'set_setting', 'reset_setting', 'update_node_config', 'automation_result', 'create_automation', 'list_automations', 'delete_automation', 'update_automation', 'postpone_automation', 'request_doc_review', 'get_doc_review_result', ...PLAN_QUEUE_TOOL_NAMES, 'evidence_list', 'evidence_search', 'evidence_read', 'evidence_compare', 'evidence_verify'] },
  { name: 'orchestrator-tools-leaf', includes: ['orchestrator-tools-full'], tools: ['!run_on_node', '!exec_on_node', '!account_trial', '!codex_test_profile', '!start_project_session'] },
]);

const DEFAULT_MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_RPC_ENVELOPE_BYTES = 16 * 1024;

type OrchestratorToolsRpcRequest = OrchestratorToolsRpcSocketRequest;

export interface ReleaseMutationAuthorizationRequest {
  instanceId: string;
  method: 'orchestrator_tools.execute_android_play_release'
    | 'orchestrator_tools.execute_ios_asc_finalization';
  payload: Record<string, unknown>;
}

export interface OrchestratorToolsRpcServerOptions extends FileTransferToolContext, NodeConnectionToolContext, Omit<HostProcessToolContext, 'instanceId'> {
  /** Backs `account_trial`; injected so the lease service and instance manager stay out of this module. */
  accountTrial?: AccountTrialOperations | null;
  /** Backs `codex_test_profile`; injected so the fixture service and account store stay out of this module. */
  codexTestProfile?: CodexTestProfileOperations | null;
  operatorDbPath?: string;
  userDataPath?: string;
  isKnownLocalInstance?: (instanceId: string) => boolean;
  /** The only tools a session may call (a live-test child with `approve_tools`); `undefined` leaves its tools as they are. */
  restrictedTools?: (instanceId: string) => readonly string[] | undefined;
  getInstanceGeneration?: (instanceId: string) => string | undefined;
  /** Mint-time check (default `isKnownLocalInstance`). Must also accept unpublished
   *  crash-recovery instances, whose CLI spawns first; requests still use `isKnownLocalInstance`. */
  canMintInstanceCapability?: (instanceId: string) => boolean;
  registerCleanup?: (cleanup: () => void | Promise<void>) => void | (() => void);
  maxPayloadBytes?: number;
  rateLimit?: {
    maxRequests: number;
    windowMs: number;
  };
  /** Backs `list_remote_nodes`; injected to avoid importing remote-node singletons. */
  listRemoteNodes?: ListRemoteNodesFn | null;
  /** Backs `run_on_node`; injected to avoid importing instance/remote-node singletons. */
  spawnRemoteInstance?: SpawnRemoteInstanceFn | null;
  startProjectSession?: OrchestratorToolRuntimeContext['startProjectSession'];
  mail?: OrchestratorToolRuntimeContext['mail'];
  /** Backs `exec_on_node`; service-scoped worker node.exec only. */
  execOnNode?: ExecOnNodeFn | null;
  readInstanceOutput?: ReadInstanceOutputFn | null;
  /** Backs `terminate_node_instance`. */
  terminateNodeInstances?: TerminateNodeInstancesFn | null;
  /** Backs `send_node_input`. */
  sendNodeInput?: SendNodeInputFn | null;
  /** SettingsManager used by settings_* MCP tools. */
  settingsManager?: SettingsManagerForTools | null;
  /** Renderer broadcast hook used after tool-initiated settings writes. */
  broadcastSettingsChange?: SettingsChangeBroadcaster | null;
  /** Sends service-scoped config.update RPCs for update_node_config. */
  updateNodeConfig?: UpdateNodeConfigFn | null;
  /** The account ids live sessions use; the privileged settings write of the account list must not remove one. */
  accountProfilesInUse?: SettingsToolContext['accountProfilesInUse'];
  /** The Copilot account ids live sessions use; the privileged settings write of the Copilot accounts must not remove one. */
  copilotProfilesInUse?: SettingsToolContext['copilotProfilesInUse'];
  /** The connected Microsoft 365 account emails; the privileged settings write of "Always allow" is checked against them. */
  connectedGraphAccountEmails?: SettingsToolContext['connectedGraphAccountEmails'];
  automationResult?: AutomationToolContext['automationResult'];
  beforeExternalMutation?: (instanceId: string) => void;
  /** Backs `create_automation`. */
  createAutomation?: CreateAutomationFn | null;
  /** Backs `list_automations`. */
  listAutomations?: ListAutomationsFn | null;
  /** Backs `delete_automation`. */
  deleteAutomation?: DeleteAutomationFn | null;
  /** Backs `update_automation`. */
  updateAutomation?: UpdateAutomationFn | null;
  /** Backs `postpone_automation`. */
  postponeAutomation?: PostponeAutomationFn | null;
  /** Back `request_doc_review` / `get_doc_review_result`. */
  requestDocReview?: RequestDocReviewFn | null; getDocReviewResult?: GetDocReviewResultFn | null;
  /** Backs the plan_queue_* tools (caller-checked by the coordinator). */
  planQueueTools?: PlanQueueToolOperations | null;
  /** Backs cross-session messaging MCP tools. */
  sessionMessagingService?: SessionMessagingToolService | null;
  /**
   * Returns whether the given instance may still spawn (i.e. is below the
   * configured spawn-depth limit). When it returns false, tools that start
   * new work are stripped from that instance's tool list (#18a). When
   * omitted, every instance keeps the full toolset.
   */
  resolveSpawnEligibility?: (instanceId: string) => boolean;
  resolveContextEvidence?: (
    instanceId: string,
  ) => Omit<OrchestratorEvidenceToolContext, 'instanceId'> | null;
  /** Drains real provider source messages before enforced tool execution. */
  prepareEvidenceSource?: (instanceId: string) => Promise<void>;
  authorizeReleaseMutation?: (
    request: ReleaseMutationAuthorizationRequest,
  ) => Promise<boolean>;
  /** Backs the privileged Local AI Guard CLI without importing native runtime code into the SEA. */
  localAiGuardOperations?: LocalAiCliOperations | null;
  copilotAccountOperations?: CopilotAccountCliOperations | null;
  loopOperations?: LoopCliOperations | null;
  sessionOperations?: SessionCliOperations | null;
  toolFactory?: (deps: OrchestratorToolRuntimeContext) => McpServerToolDefinition[];
}

export class OrchestratorToolsRpcServer {
  private readonly operatorDbPath: string;
  private readonly userDataPath: string;
  private readonly isKnownLocalInstance: (instanceId: string) => boolean;
  private readonly restrictedTools: (instanceId: string) => readonly string[] | undefined;
  private readonly getInstanceGeneration: (instanceId: string) => string | undefined;
  private readonly canMintInstanceCapability: (instanceId: string) => boolean;
  private readonly maxPayloadBytes: number;
  private readonly rateLimit: { maxRequests: number; windowMs: number };
  private readonly listRemoteNodes: ListRemoteNodesFn | null;
  private readonly fileTransferTools: FileTransferToolContext;
  private readonly spawnRemoteInstance: SpawnRemoteInstanceFn | null;
  private readonly startProjectSession: OrchestratorToolRuntimeContext['startProjectSession'];
  private readonly mail: OrchestratorToolRuntimeContext['mail'];
  private readonly execOnNode: ExecOnNodeFn | null;
  private readonly readInstanceOutput: ReadInstanceOutputFn | null;
  private readonly terminateNodeInstances: TerminateNodeInstancesFn | null;
  private readonly sendNodeInput: SendNodeInputFn | null;
  private readonly resetNodeConnection: ResetNodeConnectionFn | null;
  private readonly issueRemoteNodePairing: IssueRemoteNodePairingFn | null;
  private readonly installTestBrowserExtension: InstallTestBrowserExtensionFn | null;
  private readonly restoreTestBrowserExtension: RestoreTestBrowserExtensionFn | null;
  private readonly probeTestBrowserUnsharedTab: ProbeTestBrowserUnsharedTabFn | null;
  private readonly hostProcessTools: Omit<HostProcessToolContext, 'instanceId'>;
  private readonly accountTrial: AccountTrialOperations | null;
  private readonly codexTestProfile: CodexTestProfileOperations | null;
  private readonly settingsManager: SettingsManagerForTools | null;
  private readonly broadcastSettingsChange: SettingsChangeBroadcaster | null;
  private readonly updateNodeConfig: UpdateNodeConfigFn | null;
  private readonly accountProfilesInUse: SettingsToolContext['accountProfilesInUse'];
  private readonly copilotProfilesInUse: SettingsToolContext['copilotProfilesInUse'];
  private readonly connectedGraphAccountEmails: SettingsToolContext['connectedGraphAccountEmails'];
  private readonly automationResult: AutomationToolContext['automationResult'];
  private readonly beforeExternalMutation: OrchestratorToolsRpcServerOptions['beforeExternalMutation'];
  private readonly createAutomation: CreateAutomationFn | null;
  private readonly listAutomations: ListAutomationsFn | null;
  private readonly deleteAutomation: DeleteAutomationFn | null;
  private readonly updateAutomation: UpdateAutomationFn | null;
  private readonly postponeAutomation: PostponeAutomationFn | null;
  private readonly requestDocReview: RequestDocReviewFn | null;
  private readonly getDocReviewResult: GetDocReviewResultFn | null;
  private readonly planQueueTools: PlanQueueToolOperations | null;
  private readonly sessionMessagingService: SessionMessagingToolService | null;
  private readonly resolveSpawnEligibility: ((instanceId: string) => boolean) | null;
  private readonly resolveContextEvidence: NonNullable<
    OrchestratorToolsRpcServerOptions['resolveContextEvidence']
  >;
  private readonly prepareEvidenceSource: OrchestratorToolsRpcServerOptions['prepareEvidenceSource'];
  private readonly authorizeReleaseMutation: NonNullable<
    OrchestratorToolsRpcServerOptions['authorizeReleaseMutation']
  >;
  private readonly localAiGuardOperations: LocalAiCliOperations | null;
  private readonly copilotAccountOperations: CopilotAccountCliOperations | null;
  private readonly loopOperations: LoopCliOperations | null;
  private readonly sessionOperations: SessionCliOperations | null;
  private readonly instanceCapabilities = new OrchestratorToolsRpcInstanceCapability();
  private readonly toolReveals = new OrchestratorToolRevealStore();
  private readonly buckets = new Map<string, number[]>();
  private readonly toolFactory: NonNullable<OrchestratorToolsRpcServerOptions['toolFactory']>;
  /** True when callers provided their own toolFactory — usually tests that
   *  don't need (or want) the real operator DB to be opened. */
  private readonly toolFactoryInjected: boolean;
  private server: net.Server | null = null;
  private socketPath: string | null = null;
  private socketDirToCleanup: string | null = null;
  private db: SqliteDriver | null = null;
  private ledger: ConversationLedgerService | null = null;

  constructor(options: OrchestratorToolsRpcServerOptions = {}) {
    this.operatorDbPath = options.operatorDbPath ?? defaultOperatorDbPath();
    this.userDataPath = options.userDataPath ?? app.getPath('userData');
    this.isKnownLocalInstance = options.isKnownLocalInstance ?? (() => false);
    this.restrictedTools = options.restrictedTools ?? (() => undefined);
    this.getInstanceGeneration = options.getInstanceGeneration ?? (() => undefined);
    this.canMintInstanceCapability = options.canMintInstanceCapability ?? this.isKnownLocalInstance;
    this.maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
    this.rateLimit = options.rateLimit ?? { maxRequests: 30, windowMs: 10_000 };
    this.listRemoteNodes = options.listRemoteNodes ?? null;
    this.fileTransferTools = {
      listNodeFiles: options.listNodeFiles ?? null,
      findNodeFiles: options.findNodeFiles ?? null,
      getNodeFileInfo: options.getNodeFileInfo ?? null,
      downloadFromNode: options.downloadFromNode ?? null,
      uploadToNode: options.uploadToNode ?? null,
      syncToNode: options.syncToNode ?? null,
      syncFromNode: options.syncFromNode ?? null,
      collectBrowserDownload: options.collectBrowserDownload ?? null,
    };
    this.spawnRemoteInstance = options.spawnRemoteInstance ?? null;
    this.startProjectSession = options.startProjectSession;
    this.mail = options.mail;
    this.execOnNode = options.execOnNode ?? null;
    this.readInstanceOutput = options.readInstanceOutput ?? null;
    this.terminateNodeInstances = options.terminateNodeInstances ?? null;
    this.sendNodeInput = options.sendNodeInput ?? null;
    this.resetNodeConnection = options.resetNodeConnection ?? null;
    this.issueRemoteNodePairing = options.issueRemoteNodePairing ?? null;
    this.installTestBrowserExtension = options.installTestBrowserExtension ?? null;
    this.restoreTestBrowserExtension = options.restoreTestBrowserExtension ?? null;
    this.probeTestBrowserUnsharedTab = options.probeTestBrowserUnsharedTab ?? null;
    this.hostProcessTools = { listHostProcesses: options.listHostProcesses ?? null, stopLeftoverProcesses: options.stopLeftoverProcesses ?? null };
    this.accountTrial = options.accountTrial ?? null;
    this.codexTestProfile = options.codexTestProfile ?? null;
    this.settingsManager = options.settingsManager ?? null;
    this.broadcastSettingsChange = options.broadcastSettingsChange ?? null;
    this.updateNodeConfig = options.updateNodeConfig ?? null;
    this.accountProfilesInUse = options.accountProfilesInUse ?? null;
    this.copilotProfilesInUse = options.copilotProfilesInUse ?? null;
    this.connectedGraphAccountEmails = options.connectedGraphAccountEmails ?? null;
    this.automationResult = options.automationResult;
    this.beforeExternalMutation = options.beforeExternalMutation;
    this.createAutomation = options.createAutomation ?? null;
    this.listAutomations = options.listAutomations ?? null;
    this.deleteAutomation = options.deleteAutomation ?? null;
    this.updateAutomation = options.updateAutomation ?? null;
    this.postponeAutomation = options.postponeAutomation ?? null;
    this.requestDocReview = options.requestDocReview ?? null; this.getDocReviewResult = options.getDocReviewResult ?? null;
    this.planQueueTools = options.planQueueTools ?? null;
    this.sessionMessagingService = options.sessionMessagingService ?? null;
    this.resolveSpawnEligibility = options.resolveSpawnEligibility ?? null;
    this.resolveContextEvidence = options.resolveContextEvidence ?? (() => null);
    this.prepareEvidenceSource = options.prepareEvidenceSource;
    this.authorizeReleaseMutation = options.authorizeReleaseMutation ?? (async () => false);
    this.localAiGuardOperations = options.localAiGuardOperations ?? null;
    this.copilotAccountOperations = options.copilotAccountOperations ?? null;
    this.loopOperations = options.loopOperations ?? null;
    this.sessionOperations = options.sessionOperations ?? null;
    this.toolFactoryInjected = options.toolFactory !== undefined;
    this.toolFactory = options.toolFactory ?? createOrchestratorToolDefinitions;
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
    logger.info('Orchestrator-tools RPC server listening', { socketPath: this.socketPath });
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
    this.ledger = null;
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  getSocketPath(): string | null {
    return this.socketPath;
  }

  async handleRequest(request: OrchestratorToolsRpcRequest, abortSignal?: AbortSignal): Promise<unknown> {
    const params = parseOrchestratorToolsRpcParams(request.params);
    const invocation = automationInvocations.get(params.instanceId);
    if (!this.isKnownLocalInstance(params.instanceId) && !invocation) {
      throw new Error('unknown orchestrator-tools instance');
    }
    if (invocation && request.method !== 'orchestrator_tools.automation_result') throw new Error('This scheduled invocation is scoped to automation_result');
    const cliStatus = request.method === PLAN_QUEUE_CLI_STATUS_METHOD;
    assertToolAllowed(this.restrictedTools(params.instanceId), cliStatus ? 'orchestrator_tools.plan_queue_status' : request.method);
    if (!isConnectorSetupLookup(request.method, params.payload)) this.enforceRateLimit(params.instanceId);
    this.enforcePayloadSize(params.payload);
    if (request.method.startsWith('connectors.')) {
      const guard = this.connectorCallGuard(params.instanceId);
      return dispatchConnectorRpc(request.method, params.instanceId, params.payload, undefined, {
        signal: abortSignal,
        beforeMutation: guard.beforeCall,
        assertActive: guard.assertActive,
      });
    }
    if (isToolRevealRpcMethod(request.method)) return dispatchToolRevealRpc(this.toolReveals, request.method, params.instanceId, params.payload);
    if (isPauseCliRpcMethod(request.method)) return dispatchPauseCliRpc(request.method, params.payload, params.instanceId);
    if (isAppMaintenanceCliRpcMethod(request.method)) return dispatchAppMaintenanceCliRpc(request.method, params.payload, params.instanceId);
    if (isHomeBaseCliRpcMethod(request.method)) return dispatchHomeBaseCliRpc(request.method, params.instanceId, params.payload);
    if (isMicrosoft365CliRpcMethod(request.method)) return dispatchMicrosoft365CliRpc(request.method, params.instanceId, params.payload, abortSignal);
    if (isAdminActionCliRpcMethod(request.method)) return dispatchAdminActionCliRpc(request.method, params.instanceId, params.payload, abortSignal);
    const fileTransferSpec = FILE_TRANSFER_RPC_SPECS.find((spec) => spec.method === request.method);
    if (fileTransferSpec) {
      return this.dispatchValidatedTool(fileTransferSpec.toolName, fileTransferSpec.schema, params, abortSignal);
    }
    const evidenceSpec = [...EVIDENCE_RPC_SPECS, ...SESSION_READ_RPC_SPECS].find((spec) => spec.method === request.method);
    if (evidenceSpec) {
      return this.dispatchValidatedTool(evidenceSpec.toolName, evidenceSpec.schema, params, abortSignal);
    }
    if (isBrowserCredentialsCliRpcMethod(request.method)) return dispatchBrowserCredentialsCliRpc(request.method, params.payload, undefined, { instanceId: params.instanceId });
    if (isCopilotAccountCliRpcMethod(request.method)) {
      return dispatchCopilotAccountCliRpc(request.method, params.payload, this.copilotAccountOperations);
    }
    if (isLocalAiCliRpcMethod(request.method)) {
      return dispatchLocalAiCliRpc(request.method, params.payload, this.localAiGuardOperations);
    }
    if (isLoopCliRpcMethod(request.method)) {
      this.enforceLoopMutationEligibility(request.method, params.instanceId);
      return dispatchLoopCliRpc(request.method, params.payload, this.loopOperations);
    }
    if (isSessionCliRpcMethod(request.method)) return dispatchSessionCliRpc(request.method, params.instanceId, params.payload, this.sessionOperations);
    if (cliStatus) return readPlanQueueCliStatus(params.payload, this.planQueueTools, queue =>
      this.dispatchSameNameTool('orchestrator_tools.plan_queue_status', { ...params, payload: {} }, abortSignal, queue));
    // Each plan_queue_* handler validates its own payload (plan-queue-tools.ts).
    if (isPlanQueueRpcMethod(request.method)) return this.dispatchSameNameTool(request.method, params, abortSignal);
    if (isPlanQueueCliRpcMethod(request.method)) return dispatchPlanQueueCliRpc(request.method, params.instanceId, params.payload, this.planQueueTools);

    switch (request.method) {
      case 'orchestrator_tools.git_batch_pull': {
        const validated = GitBatchPullArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'git_batch_pull');
        if (!tool) {
          throw new Error('git_batch_pull tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.list_remote_nodes': {
        const validated = ListRemoteNodesArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'list_remote_nodes');
        if (!tool) {
          throw new Error('list_remote_nodes tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.run_on_node': {
        const validated = RunOnNodeArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'run_on_node');
        if (!tool) {
          throw new Error('run_on_node tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.exec_on_node': {
        const validated = ExecOnNodeArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'exec_on_node');
        if (!tool) throw new Error('exec_on_node tool unavailable');
        return tool.handler(validated);
      }
      case 'orchestrator_tools.read_node_output': {
        const validated = ReadNodeOutputArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'read_node_output');
        if (!tool) {
          throw new Error('read_node_output tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.send_node_input': {
        const validated = SendNodeInputArgsSchema.parse(params.payload);
        const tool = this.getToolsForInstance(params.instanceId, abortSignal).find((t) => t.name === 'send_node_input');
        if (!tool) throw new Error('send_node_input tool unavailable');
        return tool.handler(validated);
      }
      case 'orchestrator_tools.terminate_node_instance': {
        const validated = TerminateNodeInstanceArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'terminate_node_instance');
        if (!tool) {
          throw new Error('terminate_node_instance tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.reset_node_connection': {
        const validated = ResetNodeConnectionArgsSchema.parse(params.payload);
        const tool = this.getToolsForInstance(params.instanceId, abortSignal).find((t) => t.name === 'reset_node_connection');
        if (!tool) throw new Error('reset_node_connection tool unavailable');
        return tool.handler(validated);
      }
      case 'orchestrator_tools.issue_remote_node_pairing': {
        const validated = IssueRemoteNodePairingArgsSchema.parse(params.payload);
        const tool = this.getToolsForInstance(params.instanceId, abortSignal).find((t) => t.name === 'issue_remote_node_pairing');
        if (!tool) throw new Error('issue_remote_node_pairing tool unavailable');
        return tool.handler(validated);
      }
      case 'orchestrator_tools.install_test_browser_extension':
        return this.dispatchValidatedTool('install_test_browser_extension', InstallTestBrowserExtensionArgsSchema, params, abortSignal);
      case 'orchestrator_tools.restore_test_browser_extension':
        return this.dispatchValidatedTool('restore_test_browser_extension', RestoreTestBrowserExtensionArgsSchema, params, abortSignal);
      case 'orchestrator_tools.list_host_processes':
      case 'orchestrator_tools.probe_test_browser_unshared_tab':
      case 'orchestrator_tools.stop_leftover_processes':
      case 'orchestrator_tools.account_trial':
      case 'orchestrator_tools.codex_test_profile':
      case 'orchestrator_tools.start_project_session':
      case 'orchestrator_tools.mail_wait':
      case 'orchestrator_tools.mail_wait_status':
      case 'orchestrator_tools.mail_wait_cancel':
      case 'orchestrator_tools.mail_matches':
      case 'orchestrator_tools.mail_read_match':
      case 'orchestrator_tools.mail_acknowledge':
      case 'orchestrator_tools.connector_status':
      case 'orchestrator_tools.connector_sign_in':
      case 'orchestrator_tools.connector_sign_in_status':
      case 'orchestrator_tools.connector_sign_in_cancel':
      case 'orchestrator_tools.connector_add':
      case 'orchestrator_tools.connector_call':
        return this.dispatchSameNameTool(request.method, params, abortSignal);
      case 'orchestrator_tools.send_session_message': {
        const validated = SendSessionMessageArgsSchema.parse(params.payload);
        const tool = this.getToolsForInstance(params.instanceId, abortSignal).find((t) => t.name === 'send_session_message');
        if (!tool) {
          throw new Error('send_session_message tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.list_messageable_sessions': {
        const validated = ListMessageableSessionsArgsSchema.parse(params.payload);
        const tool = this.getToolsForInstance(params.instanceId, abortSignal).find((t) => t.name === 'list_messageable_sessions');
        if (!tool) {
          throw new Error('list_messageable_sessions tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.settings.privileged_list': {
        const validated = SettingsPrivilegedListPayloadSchema.parse(params.payload);
        return privilegedListSettings(this.getSettingsContext(), validated);
      }
      case 'orchestrator_tools.settings.privileged_get': {
        const validated = SettingsPrivilegedGetPayloadSchema.parse(params.payload);
        return privilegedGetSetting(this.getSettingsContext(), validated);
      }
      case 'orchestrator_tools.settings.privileged_set': {
        const validated = SettingsPrivilegedSetPayloadSchema.parse(params.payload);
        assertCallerMayChangeSetting(params.instanceId, validated.key);
        // A setting saved only after a check goes through that check, never the ordinary write.
        return isCheckedChannelOnlySettingKey(validated.key)
          ? privilegedSetCheckedSetting(this.getSettingsContext(), validated)
          : privilegedSetSetting(this.getSettingsContext(), validated);
      }
      case 'orchestrator_tools.settings.privileged_reset': {
        const validated = SettingsPrivilegedResetPayloadSchema.parse(params.payload);
        assertCallerMayChangeSetting(params.instanceId, validated.key);
        return privilegedResetSetting(this.getSettingsContext(), validated);
      }
      case 'orchestrator_tools.settings.list': {
        const validated = SettingsToolListPayloadSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'list_settings');
        if (!tool) {
          throw new Error('list_settings tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.settings.get': {
        const validated = SettingsToolGetPayloadSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'get_setting');
        if (!tool) {
          throw new Error('get_setting tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.settings.set': {
        const validated = SettingsToolSetPayloadSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'set_setting');
        if (!tool) {
          throw new Error('set_setting tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.settings.reset': {
        const validated = SettingsToolResetPayloadSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'reset_setting');
        if (!tool) {
          throw new Error('reset_setting tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.node_config.update': {
        const validated = SettingsToolUpdateNodeConfigPayloadSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'update_node_config');
        if (!tool) {
          throw new Error('update_node_config tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.create_automation': {
        const validated = CreateAutomationArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'create_automation');
        if (!tool) {
          throw new Error('create_automation tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.list_automations': {
        const validated = ListAutomationsArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'list_automations');
        if (!tool) {
          throw new Error('list_automations tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.delete_automation': {
        const validated = DeleteAutomationArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'delete_automation');
        if (!tool) {
          throw new Error('delete_automation tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.update_automation': {
        const validated = UpdateAutomationArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'update_automation');
        if (!tool) {
          throw new Error('update_automation tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.postpone_automation': {
        const validated = PostponeAutomationArgsSchema.parse(params.payload);
        const tools = this.getToolsForInstance(params.instanceId, abortSignal);
        const tool = tools.find((t) => t.name === 'postpone_automation');
        if (!tool) {
          throw new Error('postpone_automation tool unavailable');
        }
        return tool.handler(validated);
      }
      case 'orchestrator_tools.automation_result':
      case 'orchestrator_tools.request_doc_review':
      case 'orchestrator_tools.get_doc_review_result':
        // Each tool validates its payload in its scoped definition.
        return this.dispatchSameNameTool(request.method, params, abortSignal);
      case 'orchestrator_tools.build_release_operational_readiness_report':
      case 'orchestrator_tools.build_ios_release_plan':
      case 'orchestrator_tools.build_android_release_plan':
      case 'orchestrator_tools.build_new_app_setup_plan':
      case 'orchestrator_tools.generate_play_data_safety_csv':
        return this.dispatchSameNameTool(request.method, params, abortSignal);
      case 'orchestrator_tools.execute_android_play_release':
      case 'orchestrator_tools.execute_ios_asc_finalization': {
        const authorized = await this.authorizeReleaseMutation({
          instanceId: params.instanceId,
          method: request.method,
          payload: params.payload,
        });
        if (!authorized) {
          throw new Error('release_operator_authorization_required');
        }
        return this.dispatchSameNameTool(request.method, params, abortSignal);
      }
      default:
        throw new Error(`Unknown orchestrator-tools RPC method: ${request.method}`);
    }
  }

  private async dispatchSameNameTool(
    method: string,
    params: OrchestratorToolsRpcParams,
    abortSignal?: AbortSignal,
    planQueueTools = this.planQueueTools,
  ): Promise<unknown> {
    const toolName = method.slice('orchestrator_tools.'.length);
    const tool = this.getToolsForInstance(params.instanceId, abortSignal, planQueueTools).find((candidate) => candidate.name === toolName);
    if (!tool) {
      throw new Error(`${toolName} tool unavailable`);
    }
    return tool.handler(params.payload);
  }

  private getSettingsContext(): SettingsToolContext {
    return {
      settingsManager: this.settingsManager,
      broadcastSettingsChange: this.broadcastSettingsChange,
      updateNodeConfig: this.updateNodeConfig,
      accountProfilesInUse: this.accountProfilesInUse,
      copilotProfilesInUse: this.copilotProfilesInUse,
      connectedGraphAccountEmails: this.connectedGraphAccountEmails,
    };
  }

  private async dispatchValidatedTool(
    toolName: string,
    schema: { parse(value: unknown): Record<string, unknown> },
    params: OrchestratorToolsRpcParams,
    abortSignal?: AbortSignal,
  ): Promise<unknown> {
    const validated = schema.parse(params.payload);
    const tool = this.getToolsForInstance(params.instanceId, abortSignal).find((candidate) => candidate.name === toolName);
    if (!tool) {
      throw new Error(`${toolName} tool unavailable`);
    }
    return tool.handler(validated);
  }

  /**
   * Real socket traffic (the only way an `aio-mcp orchestrator-tools` child
   * ever reaches this server) is authenticated by BOTH the instance id
   * checked in `handleRequest` AND a per-spawn capability token checked here.
   * `handleRequest` itself stays callable without a token so the large
   * pre-existing direct-call test surface for tool dispatch is unaffected —
   * this method is the only production entry point that requires one.
   */
  private handleSocket(socket: net.Socket): void {
    handleOneShotOrchestratorToolsRpcSocket(socket, {
      maxMessageBytes: this.maxPayloadBytes + MAX_RPC_ENVELOPE_BYTES,
      authenticate: (request) => this.assertSocketRequestCapability(request),
      handle: (request, abortSignal) => this.handleRequest(request, abortSignal),
    });
  }

  /** Throws (rejecting the request) unless `params.capability` is a valid, matching capability for `params.instanceId`. Missing or wrong — including a child spawned before this capability existed — is rejected; there is no grandfathering. */
  private assertSocketRequestCapability(request: OrchestratorToolsRpcRequest): void {
    const params = parseOrchestratorToolsRpcParams(request.params);
    if (!this.instanceCapabilities.verify(params.instanceId, params.capability)) {
      throw new Error('invalid or missing orchestrator-tools capability token');
    }
  }

  /** Mints the capability token for a spawned instance, or null if `canMintInstanceCapability` rejects it. */
  getInstanceCapability(instanceId: string): string | null {
    return this.instanceCapabilities.mint(instanceId, id => this.canMintInstanceCapability(id) || !!automationInvocations.get(id));
  }

  private enforcePayloadSize(payload: Record<string, unknown>): void {
    if (Buffer.byteLength(JSON.stringify(payload), 'utf-8') > this.maxPayloadBytes) {
      throw new Error('Orchestrator-tools RPC payload too large');
    }
  }

  private enforceRateLimit(instanceId: string): void {
    const now = Date.now();
    const bucket = (this.buckets.get(instanceId) ?? []).filter(
      (timestamp) => now - timestamp < this.rateLimit.windowMs,
    );
    if (bucket.length >= this.rateLimit.maxRequests) {
      throw new Error('Orchestrator-tools RPC rate limit exceeded');
    }
    bucket.push(now);
    this.buckets.set(instanceId, bucket);
  }

  /** Lazy-open the operator DB the first time a request needs it. */
  private ensureRuntimeReady(): void {
    if (this.db) return;
    const db = defaultDriverFactory(this.operatorDbPath);
    db.pragma('journal_mode = WAL');
    createOperatorTables(db);
    createSessionMessagesTables(db);
    this.db = db;
    this.ledger = getConversationLedgerService();
  }

  private getToolsForInstance(instanceId: string, abortSignal?: AbortSignal, planQueueTools = this.planQueueTools): McpServerToolDefinition[] {
    if (this.toolFactoryInjected) {
      // Tests inject a factory that ignores its `db`/`ledger` args; opening
      // the real operator DB here would defeat the point of injection.
      return this.scopeToolsForInstance(instanceId, this.toolFactory({
        db: null as unknown as SqliteDriver,
        ledger: null,
        instanceId,
        abortSignal,
        listRemoteNodes: this.listRemoteNodes,
        ...this.fileTransferTools,
        spawnRemoteInstance: this.spawnRemoteInstance,
        startProjectSession: this.startProjectSession,
        mail: this.mail,
        execOnNode: this.execOnNode,
        readInstanceOutput: this.readInstanceOutput,
        terminateNodeInstances: this.terminateNodeInstances,
        sendNodeInput: this.sendNodeInput,
        resetNodeConnection: this.resetNodeConnection,
        issueRemoteNodePairing: this.issueRemoteNodePairing,
        installTestBrowserExtension: this.installTestBrowserExtension,
        restoreTestBrowserExtension: this.restoreTestBrowserExtension,
        probeTestBrowserUnsharedTab: this.probeTestBrowserUnsharedTab,
        ...this.hostProcessTools,
        accountTrial: this.accountTrial,
        codexTestProfile: this.codexTestProfile,
        settingsManager: this.settingsManager,
        broadcastSettingsChange: this.broadcastSettingsChange,
        updateNodeConfig: this.updateNodeConfig,
        automationResult: this.automationResult,
        createAutomation: this.createAutomation,
        listAutomations: this.listAutomations,
        deleteAutomation: this.deleteAutomation,
        updateAutomation: this.updateAutomation,
        postponeAutomation: this.postponeAutomation,
        requestDocReview: this.requestDocReview,
        getDocReviewResult: this.getDocReviewResult,
        planQueueTools,
        contextEvidence: this.resolveContextEvidence(instanceId),
        resolveEvidenceConversation: () => this.resolveContextEvidence(instanceId)?.conversationId ?? null,
        prepareEvidenceSource: this.prepareEvidenceSource,
        sessionMessagingService: this.sessionMessagingService,
        connectorCallGuard: this.connectorCallGuard(instanceId),
      }));
    }
    this.ensureRuntimeReady();
    if (!this.db) {
      throw new Error('Orchestrator-tools runtime failed to initialize');
    }
    return this.scopeToolsForInstance(instanceId, this.toolFactory({
      db: this.db,
      ledger: this.ledger,
      instanceId,
      abortSignal,
      listRemoteNodes: this.listRemoteNodes,
      ...this.fileTransferTools,
      spawnRemoteInstance: this.spawnRemoteInstance,
      startProjectSession: this.startProjectSession,
      mail: this.mail,
      execOnNode: this.execOnNode,
      readInstanceOutput: this.readInstanceOutput,
      terminateNodeInstances: this.terminateNodeInstances,
        sendNodeInput: this.sendNodeInput,
      resetNodeConnection: this.resetNodeConnection,
      issueRemoteNodePairing: this.issueRemoteNodePairing,
      installTestBrowserExtension: this.installTestBrowserExtension,
      restoreTestBrowserExtension: this.restoreTestBrowserExtension,
      probeTestBrowserUnsharedTab: this.probeTestBrowserUnsharedTab,
      ...this.hostProcessTools,
      accountTrial: this.accountTrial,
      codexTestProfile: this.codexTestProfile,
      settingsManager: this.settingsManager,
      broadcastSettingsChange: this.broadcastSettingsChange,
      updateNodeConfig: this.updateNodeConfig,
      automationResult: this.automationResult,
      createAutomation: this.createAutomation,
      listAutomations: this.listAutomations,
      deleteAutomation: this.deleteAutomation,
      updateAutomation: this.updateAutomation,
      postponeAutomation: this.postponeAutomation,
      requestDocReview: this.requestDocReview,
      getDocReviewResult: this.getDocReviewResult,
      planQueueTools,
      contextEvidence: this.resolveContextEvidence(instanceId),
      resolveEvidenceConversation: () => this.resolveContextEvidence(instanceId)?.conversationId ?? null,
      prepareEvidenceSource: this.prepareEvidenceSource,
      sessionMessagingService: this.sessionMessagingService,
      connectorCallGuard: this.connectorCallGuard(instanceId),
    }));
  }

  /** The checks for a connector request: from the session's own connector process, or connector_call. */
  private connectorCallGuard(instanceId: string): ConnectorCallGuard {
    const generation = this.getInstanceGeneration(instanceId);
    return {
      assertActive: () => {
        if (!this.isKnownLocalInstance(instanceId)) throw new Error('unknown orchestrator-tools instance');
        if (this.getInstanceGeneration(instanceId) !== generation) throw new Error('Session changed while the connector request was waiting.');
      },
      beforeCall: () => this.beforeExternalMutation?.(instanceId),
    };
  }

  /**
   * Strip launch tools from instances that have reached
   * the spawn-depth limit (#18a/#19). No-op when no eligibility resolver is
   * wired or the instance is still allowed to spawn.
   */
  private scopeToolsForInstance(
    instanceId: string,
    tools: McpServerToolDefinition[],
  ): McpServerToolDefinition[] {
    if (!this.resolveSpawnEligibility || this.resolveSpawnEligibility(instanceId)) {
      return tools;
    }
    // Strip exactly the tools that the leaf toolset removes from the full set.
    const leaf = new Set(ORCHESTRATOR_TOOLSETS.resolve('orchestrator-tools-leaf'));
    const stripped = new Set(
      ORCHESTRATOR_TOOLSETS.resolve('orchestrator-tools-full').filter((t) => !leaf.has(t)),
    );
    return tools.filter((tool) => !stripped.has(tool.name));
  }

  /**
   * Resuming a loop starts a fresh agentic iteration with provider spend and
   * workspace write access — the same class of action as `run_on_node`, which
   * instances at the spawn-depth ceiling deliberately lose (see
   * `resolveSpawnEligibility` in `orchestrator-tools-step.ts`). The CLI-style
   * methods are dispatched before `scopeToolsForInstance` runs, so without
   * this an instance capped precisely to stop it starting more agent work
   * could restart a loop instead. `loop.list` stays available: it is read-only
   * and is how a caller finds the id in the first place.
   */
  private enforceLoopMutationEligibility(method: string, instanceId: string): void {
    if (!isLoopCliMutationMethod(method)) return;
    if (!this.resolveSpawnEligibility || this.resolveSpawnEligibility(instanceId)) return;
    throw new Error(
      'loop resume is unavailable to this session: it has reached the spawn-depth limit, '
      + 'and resuming a loop would start new agent work.',
    );
  }

  private createSocketPath(): string {
    const result = createOrchestratorToolsSocketPath(this.userDataPath);
    this.socketDirToCleanup = result.cleanupDir;
    return result.socketPath;
  }
}

let orchestratorToolsRpcServer: OrchestratorToolsRpcServer | null = null;

export function getOrchestratorToolsRpcServer(
  options: OrchestratorToolsRpcServerOptions = {},
): OrchestratorToolsRpcServer {
  if (!orchestratorToolsRpcServer) {
    orchestratorToolsRpcServer = new OrchestratorToolsRpcServer(options);
  }
  return orchestratorToolsRpcServer;
}

export async function initializeOrchestratorToolsRpcServer(
  options: OrchestratorToolsRpcServerOptions = {},
): Promise<OrchestratorToolsRpcServer> {
  const server = getOrchestratorToolsRpcServer(options);
  await server.start();
  return server;
}

export function getOrchestratorToolsRpcSocketPath(): string | null {
  return orchestratorToolsRpcServer?.getSocketPath() ?? null;
}

/**
 * Mints the AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY value for a spawned
 * instance's env, or null before the parent RPC server exists / the instance
 * is not (yet) known locally. Callers (SpawnConfigBuilder) treat null the
 * same as a missing socket path — skip wiring the orchestrator-tools bridge
 * rather than spawn one that can never authenticate.
 */
export function getOrchestratorToolsRpcInstanceCapability(instanceId: string): string | null {
  return orchestratorToolsRpcServer?.getInstanceCapability(instanceId) ?? null;
}

export function _resetOrchestratorToolsRpcServerForTesting(): void {
  orchestratorToolsRpcServer = null;
}
