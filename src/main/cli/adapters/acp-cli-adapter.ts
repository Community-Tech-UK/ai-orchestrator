/** Translates ACP over stdio into Harness adapter events, including OpenCode native metadata. */

import { selectAcpPermissionOutcome } from './acp-permission-outcome';
import { existsSync } from 'fs';
import { isAbsolute } from 'node:path';
import { spawnSync } from 'child_process';
import {
  BaseCliAdapter,
  type AdapterInputDispatch,
  type AdapterRuntimeCapabilities,
  type CliAdapterConfig,
  type CliAttachment as AdapterCliAttachment,
  type CliCapabilities,
  type InterruptResult,
  type CliMessage,
  type CliResponse,
  type CliSpawnMode,
  type CliStatus,
  type CliToolCall,
  type ResumeAttemptResult,
  type ProviderRuntimeSnapshot,
  ndjsonSafeStringify,
} from './base-cli-adapter';
import { buildAcpErrorOutput } from './acp-error-output';
import { buildAcpSystemPromptBlock, type AcpSystemPromptDelivery } from './acp-system-prompt-delivery';
import { StderrTailBuffer } from './acp-stderr-tail';
import { AcpNdjsonFramer } from './acp-ndjson-framer';
import { acpTextDiagnostic, safeAcpProtocolDetails } from './acp-protocol-diagnostics';
import { assertAdapterInputCurrent } from './adapter-input-dispatch';
import { createAcpInputLifecycle, createAcpInterruptResult, createAcpLifecycleDispatch } from './acp-prompt-lifecycle';
import { isStdinWriteProcessError } from './child-stdin-write';
import { applyAcpStartupSessionConfig } from './acp-startup-session-config';
import { reduceAcpSessionConfigResponse } from './acp-session-config-response';
import { ACP_PROMPT_CANCELLED_BY_CLIENT_MESSAGE, isAcpPromptRequestTimeout, isAcpPromptCancelledByClient, isAcpPromptPermissionRejection, isAcpPromptContextOverflow,
  isAcpActiveTurnCollision, isAcpAgentExitRejection, isAcpInputWriteFailure, markAcpInputWriteFailure, normalizeAcpInputWriteError } from './acp-prompt-errors';
import { AcpDelegatedTaskLiveness, type AcpChildProgressSource } from './acp-delegated-task-liveness';
import { DOOM_LOOP_BLOCKED_NOTICE, resolveAcpAutomaticPermission } from './acp-doom-loop-permission';
import { filterSessionMcpServers } from './acp-session-mcp-servers';
import { getLogger } from '../../logging/logger';
import { safeDiagnosticNumber } from '../turn-ending-diagnostic-fields';
import { generateId } from '../../../shared/utils/id-generator';
import { buildAcpContextUsageEvent, estimateAcpCliUsage, toAcpCliUsage, type AcpContextUsageEvent } from './acp-usage-estimator';
import type { FileAttachment, OutputMessage } from '../../../shared/types/instance.types';
import type {
  AcpAgentCapabilities,
  AcpClientCapabilities,
  AcpContentBlock,
  AcpElicitationCompleteParams,
  AcpElicitationCreateParams,
  AcpImplementationInfo,
  AcpInitializeParams,
  AcpInitializeResult,
  AcpJsonRpcErrorResponse,
  AcpJsonRpcId,
  AcpJsonRpcMessage,
  AcpJsonRpcNotification,
  AcpJsonRpcRequest,
  AcpJsonRpcSuccessResponse,
  AcpMcpServerConfig,
  AcpPermissionOption,
  AcpPlanUpdate,
  AcpPromptUsage,
  AcpSessionLoadParams,
  AcpSessionNewParams,
  AcpSessionNewResult,
  AcpSessionPromptParams,
  AcpSessionPromptResult,
  AcpSessionRequestPermissionParams,
  AcpSessionUpdate,
  AcpSessionUpdateNotificationParams,
  AcpToolCallDeltaUpdate,
  AcpToolCallOutputItem,
  AcpToolCallStatus,
  AcpToolKind,
} from '../../../shared/types/cli.types';
import {
  isAcpJsonRpcErrorResponse,
  isAcpJsonRpcNotification,
  isAcpJsonRpcRequest,
  isAcpJsonRpcSuccessResponse,
} from '../../../shared/types/cli.types';
import type { PermissionRegistry } from '../../orchestration/permission-registry';
import type { PermissionDecision, PermissionRequest } from '../../../shared/types/permission-registry.types';
import { buildCliSpawnOptions } from '../cli-environment';
import { wrapRtkAwareness } from '../rtk/rtk-awareness';
import type { ProviderConcurrencyLimiter } from '../provider-concurrency-limiter';
import { toAcpPromptBlockFromAttachment } from './acp-attachment-blocks';
import { withPersistedAcpImageAttachments } from './acp-attachment-store';
import {
  appendAcpAssistantDelta,
  collectAcpAssistantFlushes,
  createAcpAssistantTurn,
  normalizeAcpAssistantDelta,
  resolveAcpChunkTurn,
  type AcpAssistantTurnState,
} from './acp-assistant-stream';
import {
  AcpStallWatchdog,
  buildAcpStallContext,
  buildAcpStallOutputMessage,
  type AcpStallReport,
} from './acp-stall-watchdog';
import {
  DEFAULT_ACTIVE_TOOL_TIMEOUT_MS,
  DEFAULT_DELEGATED_TASK_TIMEOUT_MS,
  classifyAcpTurnWait,
  describeAcpPromptTimeoutCause,
  hasActiveAcpToolCall,
  isDelegatedAcpTask,
  isBackgroundAcpTask,
  resolveAcpPromptLeaseMs,
  selectCurrentTurnPermissions,
  type AcpTurnWaitKind,
  type AcpTurnWait,
} from './acp-prompt-timeout-policy';
import { classifyMissingUsage } from './acp-transport-failure';
import { buildRetryAttemptingMessage, buildRetryRecoveredMessage, buildRetryStateMessage } from './acp-retry-state';
import { AcpNativeCompactionOperation, bareAcpCommandPrompt, buildAcpThreadCompactedNotice, classifyAcpBareCommand, resolveAcpContextCapabilities, type AcpNativeCompactionConfig } from './acp-native-compaction';
import { dispatchOpenCodeSessionInfoMarker } from './opencode-acp-markers';
import { buildAcpElicitationResponse } from './acp-elicitation-response';
import { cancelAcpElicitations } from './acp-elicitation-cleanup';
import type { AcpSessionConfigRequest } from './acp-session-config-options';
import { applyConfirmedAcpLiveSessionConfig, assertAcpLiveSessionConfigReady } from './acp-session-config-confirmation';
import { AcpCumulativePromptUsageLedger } from './acp-prompt-usage-ledger';
import { AcpSessionCostLedger, buildAcpMeasuredContextEvent, parseAcpUsageUpdate } from './acp-usage-update';
import { appendAcpThoughtDelta, buildAcpTurnThinking } from './acp-thought-stream';
import { buildAcpTurnCompletion } from './acp-turn-completion';
import { classifyTurnEnding } from '../turn-ending-classifier';
import { settleAcpErrorResponse } from './acp-jsonrpc-errors';
import type { AcpStartupGate } from './acp-startup-gate';
import { tagAcpProviderLimit } from './acp-provider-limit';
import { normalizeAcpAvailableCommands, renderAcpPlan } from './acp-session-update-normalizers';
import { OpenCodeAcpUpdates } from './opencode-acp-updates';
import { OpenCodeBackgroundWork } from './opencode-background-work';
import { acpElicitationQuestions, isQuestionToolPermission } from './acp-elicitation-questions';
import type { AcpPendingRequest } from './acp-pending-request.types';
import { forkAcpSession } from './acp-session-fork';
import { AcpSessionReplay, acpResumeCursor, openCodeNativeCursor, withOpenCodeNativeCursor } from './acp-session-replay';
import {
  AcpNamedPaths, acpToolOutcomeMetadata, buildAcpMinableInput, buildAcpToolCallArguments, buildAcpToolOutcomeFallback, buildAcpToolResultMessage,
  isAcpTerminalToolStatus, renderAcpRawOutput,
} from './acp-tool-call-material';
import type { ProviderContextCapabilities } from '@contracts/types/context-evidence';
import type { ResumeCursor } from '../../session/session-continuity.types';
const logger = getLogger('AcpCliAdapter');

const ACP_PROTOCOL_VERSION = 1;
const JSON_RPC_METHOD_NOT_FOUND = -32601;
const JSON_RPC_INVALID_REQUEST = -32600;

/**
 * Normalize an ACP `currentModelId` (attribute form) to a bare model id.
 *
 * Cursor reports models like `composer-2.5[fast=true]` or
 * `claude-opus-5[thinking=true,effort=high]`; strip the `[...]` attribute
 * block. Cursor's Auto sentinel is reported as `default` — map it back to our
 * `auto` id. Returns undefined for empty/missing input.
 *
 * NOTE: the stripped form (`claude-opus-5`) intentionally does NOT always
 * equal a `--list-models` id (`claude-opus-5-thinking-high`); callers must
 * only apply it where that divergence is acceptable (see the cursor `model`
 * handler, which reconciles only the `auto` case).
 */
export function normalizeAcpModelId(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const stripped = raw.replace(/\[.*\]\s*$/, '').trim();
  if (!stripped) return undefined;
  return stripped === 'default' ? 'auto' : stripped;
}

/**
 * Default per-request timeout for ACP JSON-RPC calls. Without a timeout the
 * `pendingRequests` Map entries accumulate forever when the agent stops
 * responding (observed in the wild: Copilot ACP sessions hanging mid-turn
 * after an orphaned `session/request_permission` round-trip).
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/**
 * Prompt turns can legitimately take many minutes (long agentic loops with
 * sub-tool calls), so they get a generous ceiling separate from the default.
 * Still bounded so a truly hung agent produces a visible timeout error
 * instead of silently eating input forever.
 */
const DEFAULT_PROMPT_TIMEOUT_MS = 10 * 60_000;

/**
 * The activity-aware prompt timeout is still the authoritative ACP liveness
 * owner; the stall watchdog only narrates the wait. Off unless a caller opts
 * in — `adapter-factory` supplies the real interval via
 * `resolveAcpStallWarningMs`, so this default only covers direct construction
 * and tests.
 *
 * The old reason for leaving it off everywhere was that legitimate
 * remote/browser work can stay quiet for minutes and a transcript error would
 * tell users to cancel healthy work. That is now addressed by what the warning
 * *says* rather than by staying silent: it names the tool call or permission
 * request being waited on, and only claims the turn may be stuck when nothing
 * owns the silence. Suppressing instead would hide an agent that died holding
 * a `pending` tool call until the 60-minute `activeToolTimeoutMs` lease.
 */
const DEFAULT_STALL_WARNING_MS = 0;

const DEFAULT_CLIENT_INFO: AcpImplementationInfo = {
  name: 'ai-orchestrator',
  title: 'Harness',
  version: 'dev',
};

const DEFAULT_CLIENT_CAPABILITIES: AcpClientCapabilities = {};

const ACP_CAPABILITIES: CliCapabilities = {
  streaming: true,
  toolUse: true,
  fileAccess: true,
  shellExecution: true,
  multiTurn: true,
  vision: true,
  codeExecution: true,
  contextWindow: 200_000,
  outputFormats: ['jsonrpc', 'text'],
};
interface AcpObservedToolCall {
  id: string;
  title: string;
  kind: AcpToolKind;
  status: AcpToolCallStatus;
  delegatedTask?: boolean;
  rawInput?: Record<string, unknown>;
  paths: AcpNamedPaths;
  /** Latest output snapshot of an unsettled call, emitted once it settles. */
  pendingOutput?: string;
  /** Position of this call's output in the turn's `toolActivityChunks`. */
  outputChunkIndex?: number;
}
type AcpPendingPromptTurn = AcpAssistantTurnState & { writePhase?: { accepted: boolean; cancelledByClient?: boolean } };
interface AcpPendingPermissionRequest {
  key: string;
  rpcId: AcpJsonRpcId;
  sessionId: string;
  toolCallId?: string;
  title: string;
  kind: AcpToolKind;
  options: AcpPermissionOption[];
  /** Arrival time for turn diagnosis; stale leaked requests belong to earlier turns. */
  createdAt: number;
}
interface AcpPendingElicitationRequest {
  key: string;
  rpcId: AcpJsonRpcId;
  params?: AcpElicitationCreateParams;
}
export interface AcpCliAdapterConfig extends Omit<CliAdapterConfig, 'command' | 'cwd'> {
  adapterName?: string;
  contextCapabilityProfile?: 'copilot-acp' | 'opencode-acp';
  nativeCompaction?: AcpNativeCompactionConfig;
  /** Optional provider authentication method, invoked before opening a session. */
  authMethodId?: string;
  command?: string;
  /** Resolve provider-selected installs before every availability check. */
  resolveCommand?: () => Promise<string>;
  model?: string;
  systemPrompt?: string;
  systemPromptMaxChars?: number;
  /** Prepend RTK shell guidance on the first turn; ACP agents have no Claude hook. */
  rtkEnabled?: boolean;
  workingDirectory: string;
  sessionId?: string;
  resume?: boolean;
  preferSessionResume?: boolean;
  forkSessionId?: string;
  additionalDirectories?: string[];
  mcpServers?: AcpMcpServerConfig[];
  clientCapabilities?: AcpClientCapabilities;
  clientInfo?: AcpImplementationInfo;
  permissionRequestTimeoutMs?: number;
  permissionRegistry?: Pick<PermissionRegistry, 'requestPermission'> & Partial<Pick<PermissionRegistry, 'resolve'>>;
  permissionContext?: {
    instanceId: string;
    childId?: string;
    yoloMode?: boolean;
  };
  /** Non-prompt JSON-RPC timeout; defaults to {@link DEFAULT_REQUEST_TIMEOUT_MS}. */
  requestTimeoutMs?: number;
  /** Startup slot deadline prevents a stale slot from holding a child in `initializing`. */
  concurrencyAcquireTimeoutMs?: number;
  /** Timeout for `session/prompt` RPCs. Prompt turns are long-running so
   *  this is intentionally looser than `requestTimeoutMs`. Defaults to
   *  {@link DEFAULT_PROMPT_TIMEOUT_MS}. */
  promptTimeoutMs?: number;
  /** Inactivity timeout while an ACP tool call is pending or in progress. */
  activeToolTimeoutMs?: number;
  delegatedTaskTimeoutMs?: number;
  childProgressSource?: AcpChildProgressSource;
  /** Provider concurrency gate. When set, `spawn()` will block until a
   *  slot keyed on `concurrencyKey` is available. Prevents unbounded
   *  ACP fan-out (observed: 5+ Copilot children spawned simultaneously,
   *  amplifying the orphaned-tool-call hang). */
  concurrencyLimiter?: Pick<ProviderConcurrencyLimiter, 'acquire'>;
  /** Limiter key — typically the provider name (`'copilot'`, `'cursor'`). */
  concurrencyKey?: string;
  /** `'overflow'` takes reserved extra slots once the interactive cap is full. */
  concurrencyPriority?: 'normal' | 'overflow';
  /** Emit a `stall_warning` event + a `system` OutputMessage if a prompt turn
   *  goes this long without any `session/update` notification. All three ACP
   *  factories set it (`resolveAcpStallWarningMs`); 0 opts out. The
   *  activity-aware prompt timeout remains authoritative — this only narrates
   *  the wait so a long silence is visible before the turn fails. */
  stallWarningMs?: number;
  /** Model/effort applied with `session/set_config_option` once the session
   *  opens (agents with no model flag, e.g. OpenCode). Best effort unless model
   *  confirmation is required for an account route or generation budget. */
  sessionConfig?: AcpSessionConfigRequest;
  /** Refuse startup unless native model selection confirms the routed account. */
  requireSessionModelConfirmation?: boolean;
  /** Held from process spawn until `initialize` answers (see acp-startup-gate.ts). */
  startupGate?: AcpStartupGate;
  /** Gated discovery that must finish before acquiring the non-reentrant startup gate. */
  beforeStartupGate?: () => Promise<void>;
  /** The agent's reported cost is the only cost: a turn without one records
   *  $0 instead of pricing its tokens from a static table (OpenCode fronts
   *  flat-fee and free backends that no price row describes). */
  reportedCostOnly?: boolean;
  promptUsageReporting?: 'per-turn' | 'session-cumulative-gross';
  /** Materialize provider-specific private launch files and return that spawn's cleanup. */
  prepareSpawn?: () => (() => void) | Promise<() => void>;
  beforeProviderPrompt?: () => Promise<void>;
  /** Sees each agent notification this adapter does not handle itself (Grok's `_x.ai/mcp/*` reports). */
  onAgentNotification?: (method: string, params: unknown) => void;
  prepareContentFilterRecovery?: (sessionId: string, toolCallId: string, signal?: AbortSignal) => Promise<boolean>;
  generationBudget?: { model: string; combinedOutputTokens: number; reasoningBudgetSupported: false };
  /** Keep a durable copy of each inline image and send its file:// URI. For
   *  agents (Copilot) that otherwise delete their temp copy when the session
   *  closes, which strands the transcript's image paths after hibernation. */
  persistImageAttachments?: boolean;
}
type InputRequiredResolvedReason = 'timeout' | 'auto_approved' | 'decided' | 'cancelled' | 'exited';
function toError(value: unknown, fallback: string): Error {
  if (value instanceof Error) {
    return value;
  }
  return new Error(typeof value === 'string' ? value : fallback);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
function isAcpPermissionOptionKind(value: unknown): value is AcpPermissionOption['kind'] {
  return value === 'allow_once' || value === 'allow_always' || value === 'reject_once'
    || value === 'reject_always' || value === 'other';
}
export class AcpCliAdapter extends BaseCliAdapter {
  /** B9: ACP speaks JSON-RPC over stdio (Agent Client Protocol). */
  protected override spawnMode: CliSpawnMode = 'acp';
  protected override readonly defersInputDispatch = true;
  private readonly acpConfig: AcpCliAdapterConfig;
  private readonly pendingRequests = new Map<string, AcpPendingRequest>();
  private readonly toolCalls = new Map<string, AcpObservedToolCall>();
  private readonly pendingPermissionRequests = new Map<string, AcpPendingPermissionRequest>();
  private readonly pendingElicitationRequests = new Map<string, AcpPendingElicitationRequest>();
  private readonly stdoutFramer = new AcpNdjsonFramer();
  private get stdoutBuffer(): string { return this.stdoutFramer.pendingText; }
  private requestCounter = 0;
  private initialized = false;
  private agentCapabilities: AcpAgentCapabilities | null = null;
  private currentPrompt: AcpPendingPromptTurn | null = null;
  /** Survives `session/prompt` returning so late `agent_message_chunk` tokens
   *  still upsert the same assistant bubble instead of minting one per token. */
  private recentAssistantTurn: AcpPendingPromptTurn | null = null;
  private currentPromptRequestId: string | null = null;
  private lastResumeAttemptResult: ResumeAttemptResult | undefined;
  private systemPromptSent = false;
  /** Whether RTK awareness has been injected on this session (first turn only). */
  private rtkAwarenessSent = false;
  /** Release function returned by `ProviderConcurrencyLimiter.acquire`.
   *  Set in `spawn()` when concurrency gating is configured, invoked
   *  exactly once on the first of {terminate, exit, spawn-failure}. */
  private concurrencyRelease: (() => void) | null = null;
  /** Stall watchdog timer — fires if a prompt turn receives no
   *  `session/update` for longer than `stallWarningMs`. Rearmed on
   *  every inbound update; cleared when the turn settles. */
  private stallWatchdog: AcpStallWatchdog | null = null;
  /** Wait kinds already surfaced to the transcript for the current turn. */
  private readonly stallKindsNoticed = new Set<AcpTurnWaitKind>();
  private protocolErrorOutputCount = 0;
  /** Latest authoritative options from session responses and configuration notifications. */
  private sessionConfigOptions: unknown;
  private readonly nextPromptContext: string[] = [];
  /** Bounded stderr tail, logged at exit/error so a silent CLI self-shutdown
   *  keeps its trigger (e.g. the raw " Exiting… " signal marker). */
  private readonly stderrTail = new StderrTailBuffer();
  private readonly costLedger = new AcpSessionCostLedger();
  private readonly promptUsageLedger = new AcpCumulativePromptUsageLedger();
  /** True once the agent reported measured occupancy via `usage_update`. */
  private measuredOccupancy = false;
  private lastMeasured: AcpContextUsageEvent | null = null;
  private spawnCleanup: (() => void) | null = null;
  private readonly delegatedLiveness: AcpDelegatedTaskLiveness;
  private outputBlockedNoticed = false;
  private recentReadToolCallId: string | null = null;
  private openCodeV2 = false;
  private openCodeResumeCursor: ResumeCursor | null = null;
  private nativeForkInProgress = false;
  private readonly nativeCompaction = new AcpNativeCompactionOperation<AcpPendingPromptTurn>();
  private readonly openCodeUpdates = new OpenCodeAcpUpdates(() => this.nativeCompaction.fail(this.currentPrompt));
  private readonly backgroundWork = new OpenCodeBackgroundWork({ onBusy: () => this.emit('status', 'busy'), onSettled: () => this.emit('status', 'idle') });
  private availableCommands: { name: string; description?: string }[] = [];
  private openingReplay: AcpSessionReplay | null = null;
  private promptLifecycleEpoch = 0;
  constructor(config: AcpCliAdapterConfig) {
    super({
      command: config.command ?? 'acp-agent',
      args: config.args,
      cwd: config.workingDirectory,
      timeout: config.timeout,
      env: config.env,
      // Must be forwarded: this field-pick silently dropped it, and since the
      // config type accepts it nothing failed to compile while Copilot's
      // ambient-token strip was a no-op on its default path.
      envRemove: config.envRemove,
      providerKey: config.providerKey,
      maxRetries: config.maxRetries,
      sessionPersistence: true,
    });
    this.acpConfig = {
      permissionRequestTimeoutMs: 60_000,
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      promptTimeoutMs: DEFAULT_PROMPT_TIMEOUT_MS,
      activeToolTimeoutMs: DEFAULT_ACTIVE_TOOL_TIMEOUT_MS,
      delegatedTaskTimeoutMs: DEFAULT_DELEGATED_TASK_TIMEOUT_MS,
      stallWarningMs: DEFAULT_STALL_WARNING_MS,
      ...config,
    };
    this.delegatedLiveness = new AcpDelegatedTaskLiveness(config.childProgressSource, () => {
      this.refreshCurrentPromptTimeout();
      this.emit('heartbeat');
    });
  }
  getName(): string {
    return this.acpConfig.adapterName?.trim() || 'ACP';
  }
  configureOpenCodeV2(enabled: boolean): void { this.openCodeV2 = enabled; }
  getAvailableCommands(): readonly { name: string; description?: string }[] { return this.availableCommands; }

  async forkNativeSession(): Promise<string> {
    return forkAcpSession({ ready: this.initialized, active: Boolean(this.currentPrompt || this.nativeForkInProgress), supported: this.openCodeV2 && Boolean(this.agentCapabilities?.sessionCapabilities?.fork), sessionId: this.sessionId,
      params: { cwd: this.acpConfig.workingDirectory, mcpServers: this.sessionMcpServers(), additionalDirectories: this.acpConfig.additionalDirectories } },
    (active) => { this.nativeForkInProgress = active; if (this.initialized) this.emit('status', active ? 'busy' : 'idle'); },
    (params) => this.sendRequest('session/fork', params));
  }

  async prepareContentFilterRecovery(signal?: AbortSignal): Promise<boolean> {
    return !signal?.aborted && this.sessionId !== null && this.currentPrompt === null && this.recentReadToolCallId !== null
      && await this.acpConfig.prepareContentFilterRecovery?.(this.sessionId, this.recentReadToolCallId, signal) === true;
  }

  getStderrTail(): string | undefined {
    return this.stderrTail.dump();
  }

  getCapabilities(): CliCapabilities {
    return ACP_CAPABILITIES;
  }
  override getAdapterCapabilities() { return { residentSession: true, liveInterrupt: false, liveSteer: false }; }
  override getRuntimeCapabilities(): AdapterRuntimeCapabilities {
    return {
      supportsResume: this.agentCapabilities?.loadSession === true,
      supportsForkSession: this.openCodeV2 && Boolean(this.agentCapabilities?.sessionCapabilities?.fork),
      supportsNativeCompaction: Boolean(this.acpConfig.nativeCompaction),
      supportsPermissionPrompts: true, supportsDeferPermission: false,
    };
  }

  override getContextCapabilities(): ProviderContextCapabilities {
    return resolveAcpContextCapabilities(super.getContextCapabilities(), this.acpConfig.contextCapabilityProfile, this.measuredOccupancy);
  }

  override compactContext(): Promise<boolean> {
    return this.nativeCompaction.run({
      config: this.acpConfig.nativeCompaction,
      currentTurn: () => this.currentPrompt,
      isPromptInFlight: () => this.currentPrompt !== null || this.currentPromptRequestId !== null,
      send: message => this.sendMessage(message),
      observe: listener => {
        this.on('output', listener);
        return () => this.removeListener('output', listener);
      },
      emit: message => this.emit('output', message),
    });
  }

  override getRuntimeSnapshot(): ProviderRuntimeSnapshot {
    return this.openCodeV2 ? withOpenCodeNativeCursor(super.getRuntimeSnapshot(), this.openCodeResumeCursor, this.initialized) : super.getRuntimeSnapshot();
  }

  getResumeAttemptResult(): ResumeAttemptResult | undefined {
    return this.lastResumeAttemptResult;
  }

  async checkStatus(): Promise<CliStatus> {
    let command = this.getConfig().command;
    if (this.acpConfig.resolveCommand) {
      try { command = await this.acpConfig.resolveCommand(); this.setSpawnCommand(command); }
      catch (error) { return { available: false, error: error instanceof Error ? error.message : 'Unable to resolve ACP agent command.' }; }
    }
    if (!command) {
      return {
        available: false,
        error: 'ACP adapter requires a command path or binary name.',
      };
    }

    if ((command.includes('/') || command.includes('\\')) && existsSync(command)) {
      return { available: true, path: command };
    }

    const env = { ...process.env, ...this.getConfig().env };
    const pathResolver = process.platform === 'win32' ? 'where' : 'which';
    const whichResult = spawnSync(pathResolver, [command], {
      encoding: 'utf8',
      ...buildCliSpawnOptions(env),
    });
    if (whichResult.status === 0) {
      return {
        available: true,
        path: whichResult.stdout.trim() || undefined,
      };
    }

    return {
      available: false,
      error: `ACP agent command '${command}' was not found on PATH.`,
    };
  }

  async spawn(): Promise<number> {
    if (this.process && this.initialized) {
      return this.getPid() ?? -1;
    }

    this.openCodeResumeCursor = null;
    await super.initialize();

    // Acquire a provider concurrency slot BEFORE creating the subprocess.
    // Blocks (FIFO) when the per-provider cap is saturated. On any spawn
    // failure path below, release via releaseConcurrencySlot() so we don't
    // leak slots and stall future spawns indefinitely.
    if (this.acpConfig.concurrencyLimiter && this.acpConfig.concurrencyKey) {
      const key = this.acpConfig.concurrencyKey;
      const startedAt = Date.now();
      const deadlineAt = this.acpConfig.concurrencyAcquireTimeoutMs !== undefined
        ? startedAt + this.acpConfig.concurrencyAcquireTimeoutMs
        : undefined;
      this.emit('slot:wait-start', { provider: key, startedAt, deadlineAt });
      try {
        this.concurrencyRelease = await this.acpConfig.concurrencyLimiter.acquire(key, {
          timeoutMs: this.acpConfig.concurrencyAcquireTimeoutMs,
          priority: this.acpConfig.concurrencyPriority,
        });
        this.emit('slot:wait-end', { provider: key });
      } catch (error) {
        this.emit('slot:wait-end', { provider: key });
        logger.warn('ACP concurrency acquire failed; refusing ungated spawn', {
          adapter: this.getName(),
          key,
          ...safeAcpProtocolDetails({ error }),
        });
        throw error;
      }
    }

    let releaseStartupGate: (() => void) | undefined;
    try {
      await this.acpConfig.beforeStartupGate?.();
      releaseStartupGate = await this.acpConfig.startupGate?.();
      this.spawnCleanup = await this.acpConfig.prepareSpawn?.() ?? null;
      await this.prepareHandedInKey();
      this.process = this.spawnProcess([]);
    } catch (error) {
      try { this.spawnCleanup?.(); }
      catch (cleanupError) { logger.warn('ACP failed-spawn cleanup failed', safeAcpProtocolDetails({ error: cleanupError })); }
      finally {
        this.spawnCleanup = null;
        releaseStartupGate?.();
        this.releaseConcurrencySlot();
      }
      throw error;
    }
    this.attachProcessListeners();

    try {
      const initializeParams: AcpInitializeParams = {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: this.openCodeV2 ? {
          ...this.acpConfig.clientCapabilities,
          elicitation: { ...this.acpConfig.clientCapabilities?.elicitation, form: {} }, session: { compaction: {} },
        } : this.acpConfig.clientCapabilities ?? DEFAULT_CLIENT_CAPABILITIES,
        clientInfo: this.acpConfig.clientInfo ?? DEFAULT_CLIENT_INFO,
      };
      const initializeResult = await this.sendRequest<AcpInitializeResult>('initialize', initializeParams)
        .finally(() => releaseStartupGate?.());
      this.agentCapabilities = initializeResult.agentCapabilities ?? null;

      if ((initializeResult.authMethods?.length ?? 0) > 0) {
        logger.debug('ACP agent advertised auth methods during initialize', {
          adapter: this.getName(),
          authMethodCount: initializeResult.authMethods?.length ?? 0,
        });
      }

      if (initializeResult.protocolVersion !== ACP_PROTOCOL_VERSION) {
        throw new Error(
          `Unsupported ACP protocol version ${initializeResult.protocolVersion}; expected ${ACP_PROTOCOL_VERSION}.`,
        );
      }

      await this.authenticateIfConfigured(initializeResult.authMethods);

      const sessionId = await this.openSession();
      this.setSessionId(sessionId);
      await this.applySessionConfig(sessionId);
      this.initialized = true;
      if (this.openCodeV2) this.openCodeResumeCursor = openCodeNativeCursor(sessionId, this.acpConfig.workingDirectory);
      this.emit('status', 'ready');

      return this.getPid() ?? -1;
    } catch (error) {
      await this.terminate(false);
      throw error;
    }
  }

  private async authenticateIfConfigured(
    authMethods: AcpInitializeResult['authMethods'],
  ): Promise<void> {
    const methodId = this.acpConfig.authMethodId?.trim();
    if (!methodId) {
      return;
    }

    const advertised = authMethods?.some((method) => method['id'] === methodId) ?? false;
    if (!advertised) {
      throw new Error(
        `ACP agent did not advertise configured authentication method '${methodId}'.`,
      );
    }

    await this.sendRequest<unknown>('authenticate', { methodId });
  }

  protected override async sendInputImpl(message: string, attachments?: FileAttachment[], _metadata?: CliMessage['metadata'], dispatch?: AdapterInputDispatch): Promise<void> {
    const lifecycle = createAcpInputLifecycle(dispatch, () => this.promptLifecycleEpoch, () => this.clearStreamIdleWatchdog());
    const writePhase = { accepted: false, cancelledByClient: false };
    const cliAttachments: AdapterCliAttachment[] | undefined = attachments?.map((attachment) => ({
      type: attachment.type.startsWith('image/') ? 'image' : 'file',
      content: attachment.data,
      mimeType: attachment.type,
      name: attachment.name,
    }));

    try {
      await this.sendMessage({
        role: 'user',
        content: message,
        attachments: cliAttachments,
      }, lifecycle.admission, writePhase);
    } catch (error) {
      // Surface provider/runtime failures as an `error` OutputMessage plus
      // `status: error` (matching the CopilotCliAdapter contract). Scheduling
      // collisions are handled separately below so the live turn stays owned
      // by the adapter and the renderer can park the follow-up message.
      const err = error instanceof Error ? error : new Error(String(error));
      if (!writePhase.accepted && writePhase.cancelledByClient && isAcpInputWriteFailure(err)) {
        lifecycle.clearWatchdog();
        throw Object.assign(new Error(ACP_PROMPT_CANCELLED_BY_CLIENT_MESSAGE, { cause: err }), { name: 'AbortError' });
      }
      if (!writePhase.accepted) {
        try { assertAdapterInputCurrent(dispatch); }
        catch (cancelled) { lifecycle.clearWatchdog(); throw cancelled; }
      }
      if (err.name === 'AbortError' || isStdinWriteProcessError(err) || (isAcpInputWriteFailure(err) && (err as NodeJS.ErrnoException).code === 'EPIPE')) {
        lifecycle.clearWatchdog(); throw err;
      }
      if (!isAcpInputWriteFailure(err) && isAcpPromptCancelledByClient(err)) {
        lifecycle.clearWatchdog();
        if (lifecycle.isCurrent()) this.emit('status', 'idle');
        return;
      }
      // The process already exited — its `exit` event owns the aftermath
      // (auto-respawn with resend, or the terminal crash error). Emitting
      // `status: 'error'`/`error` here races that handling exactly like the
      // EPIPE case guarded in instance-communication.ts, marking the instance
      // unrecoverable before auto-respawn's abort check runs (plan 2026-09-26).
      if (!isAcpInputWriteFailure(err) && isAcpAgentExitRejection(err)) {
        lifecycle.clearWatchdog();
        logger.info('ACP prompt rejected by agent exit — deferring to exit recovery', { adapter: this.getName(), ...safeAcpProtocolDetails({ error: err }) });
        if (!writePhase.accepted) throw err;
        return;
      }
      // This is a scheduling collision, not a provider/runtime failure. Let
      // the caller return it through IPC so the renderer can park the message
      // behind the authoritative active turn without poisoning the adapter.
      if (isAcpActiveTurnCollision(err)) {
        throw err;
      }
      if (!lifecycle.isCurrent() && (writePhase.accepted || isAcpInputWriteFailure(err))) throw err;
      const isRecoverablePromptTimeout = isAcpPromptRequestTimeout(err);
      // A refused permission or an over-long prompt ends this turn only; the agent and its conversation are intact.
      const turnOnlyFailure = isRecoverablePromptTimeout || isAcpPromptPermissionRejection(err.message) || isAcpPromptContextOverflow(err);
      this.emit('output', buildAcpErrorOutput(err, this.acpConfig.concurrencyKey, isRecoverablePromptTimeout, this.getName()));
      this.emit('status', turnOnlyFailure ? 'idle' : 'error');
      this.emit('error', err);
      // A post-write provider failure still owns its turn through events. A
      // rejected native write never delivered input and must fail its receipt.
      if (!writePhase.accepted || isAcpInputWriteFailure(err)) throw err;
    }
  }

  async sendMessage(message: CliMessage, dispatch?: AdapterInputDispatch, writePhase = { accepted: false, cancelledByClient: false }): Promise<CliResponse> {
    const admission = createAcpLifecycleDispatch(dispatch, () => this.promptLifecycleEpoch);
    assertAdapterInputCurrent(admission);
    if (message.role !== 'user') {
      throw new Error('ACP adapter only supports user-initiated prompt turns.');
    }

    if (!this.initialized || !this.process) {
      await this.spawn();
    }
    assertAdapterInputCurrent(admission);

    if (!this.sessionId) {
      throw new Error('ACP session has not been initialized.');
    }

    // Persist before synchronous busy/turn setup; admission fences retirement across this await.
    if (this.acpConfig.persistImageAttachments && message.attachments?.length) {
      message = {
        ...message,
        attachments: await withPersistedAcpImageAttachments(this.sessionId, message.attachments),
      };
    }

    assertAdapterInputCurrent(admission);
    if (this.currentPrompt || this.currentPromptRequestId || this.nativeForkInProgress) {
      throw new Error(
        'Cannot send message: the previous turn is still running. ' +
        'Wait for it to finish, or cancel/interrupt the current turn first.',
      );
    }

    // A native command must lead the prompt text, so queued context and first-turn blocks wait.
    const bareCommand = classifyAcpBareCommand(message, this.openCodeV2 ? this.availableCommands : undefined, this.acpConfig.nativeCompaction);
    const isCompactionCommand = message.content === this.acpConfig.nativeCompaction?.command && !message.attachments?.length;
    const queuedContext = bareCommand ? [] : this.nextPromptContext.slice();
    const previousPromptFlags = { system: this.systemPromptSent, rtk: this.rtkAwarenessSent };
    const preparedPrompt = bareCommand ? bareAcpCommandPrompt(message.content) : this.toPromptBlocks(message);
    const promptParams: AcpSessionPromptParams = {
      sessionId: this.sessionId,
      prompt: [...queuedContext.map((text) => ({ type: 'text' as const, text })), ...preparedPrompt.prompt],
    };

    const responseId = this.generateResponseId();
    this.toolCalls.clear();
    this.delegatedLiveness.clear();
    this.openCodeUpdates.clear();
    this.outputBlockedNoticed = false;
    this.stallKindsNoticed.clear();
    // Keep the local turn: exit clears currentPrompt before rejecting its RPC.
    // The resumed microtask still needs the crashed turn's buffered usage.
    const turn: AcpPendingPromptTurn = createAcpAssistantTurn(responseId);
    turn.writePhase = writePhase;
    this.currentPrompt = turn;
    if (this.openCodeV2) this.backgroundWork.promptStarted();
    this.nativeCompaction.bindTurn(turn, message.content, this.acpConfig.nativeCompaction?.command);
    const promptProcess = this.process;
    let preparing = true;

    try {
      this.emit('status', 'busy');
      assertAdapterInputCurrent(admission);
      this.armStallWatchdog();
      if (this.acpConfig.beforeProviderPrompt) await this.acpConfig.beforeProviderPrompt();
      assertAdapterInputCurrent(admission);
      if (this.currentPrompt !== turn) throw Object.assign(new Error(ACP_PROMPT_CANCELLED_BY_CLIENT_MESSAGE), { name: 'AbortError' });
      if (bareCommand === 'catalog' && classifyAcpBareCommand(message, this.availableCommands, undefined) !== 'catalog') throw new Error('The selected native command is no longer available in this session.');
      preparing = false;
      const result = await this.sendRequest<AcpSessionPromptResult>('session/prompt', promptParams, admission, writePhase, preparedPrompt.systemPromptDelivery);
      const duration = Date.now() - turn.startedAt;
      const responseText = turn.chunks.join('');
      const cumulative = this.acpConfig.promptUsageReporting === 'session-cumulative-gross';
      const turnUsage = cumulative ? this.promptUsageLedger.settle(result.usage) : result.usage;
      const unchanged = cumulative && result.usage !== undefined && turnUsage === undefined;
      if (cumulative && turnUsage) this.cumulativeTokens = this.promptUsageLedger.sessionTotalTokens - (turnUsage.totalTokens ?? 0);
      const usage = unchanged ? undefined : toAcpCliUsage(
        turnUsage,
        duration,
        message.content,
        responseText,
        turn.toolActivityChunks.join('\n'),
      );
      const turnCostUsd = this.costLedger.settleTurn();
      if (usage && turnCostUsd !== undefined) usage.cost = turnCostUsd;
      else if (usage && usage.cost === undefined && this.acpConfig.reportedCostOnly) usage.cost = 0;
      // LT-018: publish the raw ACP usage aggregate (not the LT-100 estimate
      // above) so occupancy stays honest ("no usage ⇒ no event") even when
      // cost falls back to an estimate.
      const providerUsageReported = unchanged || this.publishContextUsageFromTurn(turnUsage, duration);
      const { response, truncated, logFields } = buildAcpTurnCompletion({
        result, turn, usage, toolCalls: this.toolCalls.values(), adapter: this.getName(),
        model: this.acpConfig.model, providerUsageReported, generationBudget: this.acpConfig.generationBudget,
        leaseMs: turn.leaseMs ?? this.acpConfig.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS, usageIsAggregate: this.openCodeV2,
      });
      logger.info('ACP turn completed', logFields);
      // LT-1047: a native compaction turn carries no answer text, so it must not read as an empty reply.
      if (isCompactionCommand) response.metadata = { ...response.metadata, compactionTurn: true };

      this.resolveRetryNotice(turn);
      this.emitFinalAssistantFlushes(turn);
      this.flushUnsettledToolResults();
      if (truncated) {
        logger.warn(truncated.logMessage, truncated.logFields);
        this.emit('output', truncated.notice);
      }
      if (!this.openCodeV2 || !this.backgroundWork.promptEnded()) this.emit('status', 'idle');
      this.completeResponse(response);
      return response;
    } catch (error) {
      this.backgroundWork.cancel();
      if (this.currentPrompt !== turn && preparing) {
        assertAdapterInputCurrent(admission);
        throw error;
      }
      this.resolveRetryNotice(turn, false);
      if (error instanceof Error && error.name === 'AbortError') {
        if (this.currentPrompt !== turn) throw error;
        this.systemPromptSent = previousPromptFlags.system; this.rtkAwarenessSent = previousPromptFlags.rtk;
        this.emit('status', 'idle'); throw error;
      }
      const failure = tagAcpProviderLimit(toError(error, 'ACP prompt turn failed.'));
      // Read by presentError, so the turn says a tool call was refused rather than "try again".
      if (isAcpPromptPermissionRejection(failure.message)) Object.assign(failure, { code: 'permission-refused' });
      if (this.currentPrompt === turn && (!writePhase.accepted || isAcpInputWriteFailure(failure))) {
        this.systemPromptSent = previousPromptFlags.system;
        this.rtkAwarenessSent = previousPromptFlags.rtk;
      }
      Object.assign(failure, { turnEnding: classifyTurnEnding({ kind: 'error', error: failure, metadata: failure }) });
      this.emitFinalAssistantFlushes(turn);
      if (this.currentPrompt === turn || (!this.currentPrompt && this.process === promptProcess)) this.flushUnsettledToolResults();
      const partialText = turn.chunks.join('');
      const partialToolActivity = turn.toolActivityChunks.join('\n');
      // The prompt alone is not "partial material". `estimateAcpCliUsage()`
      // counts `message.content` as input, so a turn that died before the agent
      // said or did anything would still estimate a positive total purely from
      // the prompt we sent — and a transport failure that never reached the
      // provider would be charged for tokens nobody spent. Require observed
      // assistant text or tool activity first; only then is the prompt fair to
      // count as the input side of a real, partially-served turn.
      const partialUsage = partialText || partialToolActivity
        ? estimateAcpCliUsage(
            message.content,
            partialText,
            partialToolActivity,
            Date.now() - turn.startedAt,
          )
        : undefined;
      if (partialUsage?.totalTokens) {
        if (this.acpConfig.reportedCostOnly) partialUsage.cost = 0;
        Object.assign(failure, {
          partialUsage,
          ...(this.acpConfig.model ? { partialModel: this.acpConfig.model } : {}),
        });
        logger.info('ACP failed turn retained estimated partial usage', {
          adapter: this.getName(),
          totalTokens: partialUsage.totalTokens,
          durationMs: partialUsage.duration,
        });
      }
      throw failure;
    } finally {
      if (writePhase.accepted) this.nextPromptContext.splice(0, queuedContext.length);
      if (this.currentPrompt === turn || (!this.currentPrompt && this.process === promptProcess)) {
        this.recentAssistantTurn = this.currentPrompt ?? this.recentAssistantTurn;
        const lastTool = [...this.toolCalls.values()].at(-1);
        this.recentReadToolCallId = lastTool?.kind === 'read' && lastTool.status === 'completed' ? lastTool.id : null;
        this.currentPrompt = null;
        this.currentPromptRequestId = null;
        this.toolCalls.clear();
        this.delegatedLiveness.clear();
        this.clearStallWatchdog();
      }
    }
  }

  queueNextPromptContext(text: string): void {
    if (text.trim()) this.nextPromptContext.push(text);
  }

  async *sendMessageStream(message: CliMessage): AsyncIterable<string> {
    const response = await this.sendMessage(message);
    if (response.content) {
      yield response.content;
    }
  }

  parseOutput(raw: string): CliResponse {
    return {
      id: this.generateResponseId(),
      role: 'assistant',
      content: raw,
      metadata: { transport: 'acp' },
    };
  }

  // ACP agents are launched without a message-specific argv contract.
  // Prompt turns are delivered over JSON-RPC once the stdio transport is up.
  protected buildArgs(message: CliMessage): string[] {
    void message;
    return [];
  }

  override async terminate(graceful = true): Promise<void> {
    this.promptLifecycleEpoch++;
    this.backgroundWork.cancel();
    // Retire preparation before cleanup yields; no prompt RPC exists to cancel yet.
    if (!this.currentPromptRequestId) this.currentPrompt = null;
    if (this.sessionId && this.currentPromptRequestId) {
      await this.cancelCurrentPrompt();
    }

    await this.cancelPendingPermissionRequests();
    await this.cancelPendingElicitationRequests();
    this.rejectPendingRequests(new Error('ACP adapter terminated before the request completed.'));
    this.clearStallWatchdog();
    this.initialized = false;
    this.currentPrompt = null;
    this.recentAssistantTurn = null;
    this.currentPromptRequestId = null;
    this.systemPromptSent = false;
    this.rtkAwarenessSent = false;
    // Usage telemetry is per-session state like the flags above. Carrying it
    // into a re-spawned session would suppress the first missing-usage warning
    // of the new one, and would let a stale `hasReportedUsage` report a usage
    // *regression* against a session that never reported any.
    this.hasReportedUsage = false;
    this.loggedMissingUsageWarning = false;
    this.loggedMissingUsage = false;
    this.cumulativeTokens = 0;
    this.measuredOccupancy = false;
    this.toolCalls.clear();
    this.delegatedLiveness.clear();
    this.stdoutFramer.clear();
    this.availableCommands = [];
    try {
      await super.terminate(graceful);
    } finally {
      this.spawnCleanup?.();
      this.spawnCleanup = null;
    }
    // Release after super.terminate so ordering is: cancel → drain → kill →
    // free slot for the next queued spawn. Safe to call even without a
    // prior acquire (it's idempotent + null-guarded).
    this.releaseConcurrencySlot();
  }

  private releaseConcurrencySlot(): void {
    if (!this.concurrencyRelease) return;
    try {
      this.concurrencyRelease();
    } catch (error) {
      logger.warn('ACP concurrency release threw; ignoring', {
        adapter: this.getName(),
        ...safeAcpProtocolDetails({ error }),
      });
    }
    this.concurrencyRelease = null;
  }

  /** Start the stall watchdog for the current turn. No-op when `stallWarningMs`
   *  is 0 (opt-out) or no prompt is in flight. Timer mechanics live in
   *  AcpStallWatchdog; this owns what a stall *says*. */
  private armStallWatchdog(): void {
    this.clearStallWatchdog();
    const timeoutMs = this.acpConfig.stallWarningMs ?? DEFAULT_STALL_WARNING_MS;
    if (timeoutMs <= 0) return;

    this.stallWatchdog = new AcpStallWatchdog(timeoutMs, {
      isTurnActive: () => this.currentPromptRequestId !== null,
      turnStartedAt: () => this.currentPrompt?.startedAt ?? null,
      // Same observation the `session/prompt` timeout reports from, so a
      // warning and the failure that may follow it never disagree.
      classifyWait: () => this.classifyCurrentTurnWait(),
      report: (report) => this.reportStall(report),
    });
    this.stallWatchdog.arm();
  }

  private reportStall(report: AcpStallReport): void {
    const context = buildAcpStallContext(
      report,
      this.getName(),
      this.sessionId,
      this.currentPromptRequestId,
    );
    // Always logged and always emitted as an event — the diagnostic record of a
    // stall should be complete.
    logger.warn('ACP prompt turn appears stalled', context);
    this.emit('stall_warning', context);

    // The transcript gets one notice per wait kind per turn. `system` messages
    // are NOT covered by the output buffer's repeated-content suppression
    // (which is gated on `type === 'error'`, instance-communication.ts) nor by
    // the renderer's identical-message collapse, so without this latch a long
    // legitimate tool run would append a notice every interval and evict real
    // evidence from the 20-message window child-diagnostics reads. Matches the
    // app's own stuck-process watchdog, which latches per state.
    if (this.stallKindsNoticed.has(report.wait.kind)) return;
    this.stallKindsNoticed.add(report.wait.kind);
    this.emit('output', buildAcpStallOutputMessage(report, this.getName(), generateId()));
  }

  /** Provider updates re-arm silence; the notice latch remains scoped to the turn. */
  private resetStallWatchdog(): void {
    if (!this.currentPromptRequestId) return;
    this.armStallWatchdog();
  }

  /** Turn completion and termination clear the silence timer. */
  private clearStallWatchdog(): void {
    this.stallWatchdog?.clear();
    this.stallWatchdog = null;
  }

  override interrupt(): InterruptResult {
    this.clearStreamIdleWatchdog();
    if (this.sessionId && !this.currentPromptRequestId && this.backgroundWork.isHolding()) {
      // Stop while only background sub-agents hold the session busy; idle follows the completion, once the caller marked it interrupting.
      this.backgroundWork.cancel();
      return createAcpInterruptResult('background-work', () => this.sendNotification('session/cancel', { sessionId: this.sessionId }).finally(() => { this.emit('status', 'idle'); }));
    }
    if (!this.sessionId || !this.currentPromptRequestId) {
      return { status: 'no-active-turn', reason: 'No ACP prompt is in flight' };
    }

    return createAcpInterruptResult(String(this.currentPromptRequestId), () => this.cancelCurrentPrompt());
  }

  async sendRaw(response: string, permissionKey?: string): Promise<void> {
    const pending = this.resolvePendingPermissionRequest(permissionKey);
    if (pending) {
      const outcome = selectAcpPermissionOutcome(pending.options, response);
      await this.sendResponse(pending.rpcId, { outcome });
      this.pendingPermissionRequests.delete(pending.key);
      // Close the registry entry with the user's real decision; left open, it
      // reads as "blocked on approval" and is later recorded as a timeout denial.
      const chosen = outcome.outcome === 'selected' ? pending.options.find((o) => o.optionId === outcome.optionId) : undefined;
      const granted = chosen?.kind === 'allow_once' || chosen?.kind === 'allow_always';
      this.acpConfig.permissionRegistry?.resolve?.(this.buildRegistryPermissionId(pending.key), granted, 'user');
      this.emit('status', 'busy');
      return;
    }

    const pendingElicitation = this.resolvePendingElicitationRequest(permissionKey);
    if (!pendingElicitation) {
      // Coded so the respond handler can tell the renderer the card is stale, not failed.
      throw Object.assign(new Error('No pending ACP permission or elicitation request is waiting for a response.'), {
        code: 'INPUT_REQUIRED_NOT_PENDING',
      });
    }

    await this.sendResponse(
      pendingElicitation.rpcId,
      buildAcpElicitationResponse(pendingElicitation.params, response),
    );
    this.pendingElicitationRequests.delete(pendingElicitation.key);
    this.emit('status', 'busy');
  }

  private attachProcessListeners(): void {
    if (!this.process) {
      return;
    }
    const proc = this.process;

    this.process.stdout?.setEncoding('utf8');
    this.process.stderr?.setEncoding('utf8');

    this.process.stdout?.on('data', (chunk: string) => {
      if (chunk.length > 0) this.refreshCurrentPromptTimeout();
      this.handleStdoutChunk(chunk);
    });

    this.process.stderr?.on('data', (chunk: string) => {
      this.stderrTail.push(chunk);
      if (!this.outputBlockedNoticed && /(?:ACP.*(?:write|flush).*?(?:EAGAIN|temporarily unavailable)|stdout.*(?:EAGAIN|backpressure))/i.test(chunk)) {
        this.outputBlockedNoticed = true;
        this.emitStructuredOutput('system', 'Provider output is blocked. The transport is waiting for its output pipe to drain.', { source: 'acp-output-blocked', watchdogWarning: true });
      }
      logger.debug('ACP stderr', acpTextDiagnostic(chunk));
    });

    this.process.on('error', (error) => {
      logger.info('ACP process error', { adapter: this.getName(), ...safeAcpProtocolDetails({ error }), ...acpTextDiagnostic(this.stderrTail.dump() ?? '') });
      this.rejectPendingRequests(toError(error, 'ACP transport error'));
      this.emit('error', toError(error, 'ACP transport error'));
    });

    this.process.on('exit', (code, signal) => {
      if (this.process !== proc) return;
      this.promptLifecycleEpoch++;
      logger.info('ACP process exited', { adapter: this.getName(), code, signal, ...acpTextDiagnostic(this.stderrTail.dump() ?? '') });
      this.stdoutFramer.clear();
      this.initialized = false;
      this.systemPromptSent = false;
      this.rtkAwarenessSent = false;
      this.availableCommands = [];
      this.currentPromptRequestId = null;
      this.currentPrompt = null;
      this.backgroundWork.cancel();
      this.delegatedLiveness.clear();
      this.recentAssistantTurn = null;
      this.rejectPendingRequests(new Error(`ACP agent exited (${code ?? 'null'}${signal ? `/${signal}` : ''}).`));
      for (const key of this.pendingPermissionRequests.keys()) this.withdrawInputRequired(key, 'exited');
      this.pendingPermissionRequests.clear();
      for (const key of this.pendingElicitationRequests.keys()) this.emitInputRequiredResolved(key, 'exited');
      this.pendingElicitationRequests.clear();
      this.clearStallWatchdog();
      // Free the concurrency slot so queued spawns can proceed even when the
      // agent dies without us calling terminate() (crash, EXC_BAD_ACCESS,
      // parent SIGKILL, etc.).
      this.releaseConcurrencySlot();
      this.emit('exit', code, signal);
    });
    const cleanup = this.spawnCleanup;
    this.process.once('close', () => {
      cleanup?.();
      if (this.spawnCleanup === cleanup) this.spawnCleanup = null;
    });
  }

  /** session/new + session/load servers, HTTP/SSE gated on `mcpCapabilities`. */
  private sessionMcpServers(): AcpMcpServerConfig[] {
    const { servers, dropped } = filterSessionMcpServers(this.acpConfig.mcpServers ?? [], this.agentCapabilities);
    if (dropped.length > 0) {
      logger.warn('ACP agent lacks mcpCapabilities for remote MCP servers — skipping them', { adapter: this.getName(), dropped });
    }
    return servers;
  }

  private async openSession(): Promise<string> {
    if (this.openCodeV2 && !isAbsolute(this.acpConfig.workingDirectory)) throw new Error('OpenCode requires an absolute working directory.');
    const additionalDirectories = this.openCodeV2 ? this.acpConfig.additionalDirectories : undefined;
    if (additionalDirectories?.some((directory) => !isAbsolute(directory) || /[*?]/.test(directory))) throw new Error('OpenCode additional directories must be absolute paths without wildcards.');
    const sessionParams = { cwd: this.acpConfig.workingDirectory, mcpServers: this.sessionMcpServers(), ...(additionalDirectories ? { additionalDirectories } : {}) };
    if (this.acpConfig.forkSessionId) {
      if (!this.agentCapabilities?.sessionCapabilities?.fork) throw new Error('ACP agent does not advertise session/fork support.');
      const fork = await this.sendRequest<AcpSessionNewResult>('session/fork', { ...sessionParams, sessionId: this.acpConfig.forkSessionId });
      this.costLedger.reset(false);
      return fork.sessionId;
    }
    if (this.acpConfig.resume) {
      if (!this.acpConfig.sessionId) {
        this.lastResumeAttemptResult = {
          source: 'native',
          confirmed: false,
          reason: 'ACP resume requires a sessionId.',
        };
        throw new Error('ACP resume requires a sessionId.');
      }
      if (!this.agentCapabilities?.loadSession) {
        this.lastResumeAttemptResult = {
          source: 'native',
          confirmed: false,
          requestedSessionId: this.acpConfig.sessionId,
          requestedCursor: this.buildResumeCursor(this.acpConfig.sessionId),
          reason: 'ACP agent does not advertise loadSession support.',
        };
        throw new Error('ACP agent does not advertise loadSession support.');
      }
      const loadParams: AcpSessionLoadParams = {
        sessionId: this.acpConfig.sessionId,
        ...sessionParams,
      };
      const priorSessionId = this.sessionId;
      const priorConfigOptions = this.sessionConfigOptions;
      try {
        const method = this.openCodeV2 && this.acpConfig.preferSessionResume && this.agentCapabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
        this.openingReplay = this.openCodeV2 ? new AcpSessionReplay(this.acpConfig.sessionId, method === 'session/load') : null;
        await this.sendRequest<{ configOptions?: unknown } | null>(method, loadParams);
        this.costLedger.reset(false);
        const replay = this.openingReplay?.finish();
        this.openingReplay = null;
        if (replay?.history) this.emit('history_replay', replay.history);
        for (const update of replay?.metadata ?? []) this.handleSessionUpdate({ sessionId: this.acpConfig.sessionId, update: update as unknown as AcpSessionUpdate });
      } catch (error) {
        this.openingReplay = null;
        this.sessionId = priorSessionId;
        this.sessionConfigOptions = priorConfigOptions;
        this.lastResumeAttemptResult = {
          source: 'native',
          confirmed: false,
          requestedSessionId: this.acpConfig.sessionId,
          requestedCursor: this.buildResumeCursor(this.acpConfig.sessionId),
          reason: error instanceof Error ? error.message : String(error),
        };
        throw error;
      }
      this.lastResumeAttemptResult = {
        source: 'native',
        confirmed: true,
        requestedSessionId: this.acpConfig.sessionId,
        actualSessionId: this.acpConfig.sessionId,
        requestedCursor: this.buildResumeCursor(this.acpConfig.sessionId),
        actualCursor: this.buildResumeCursor(this.acpConfig.sessionId),
      };
      return this.acpConfig.sessionId;
    }

    const newParams: AcpSessionNewParams = {
      ...sessionParams,
    };
    const result = await this.sendRequest<AcpSessionNewResult>('session/new', newParams);
    this.costLedger.reset(true);
    this.promptUsageLedger.reset();
    this.lastResumeAttemptResult = undefined;
    this.reportResolvedModel(result.models?.currentModelId);
    return result.sessionId;
  }

  /** Apply startup settings; routed accounts must confirm their native model selection. */
  private async applySessionConfig(sessionId: string): Promise<void> {
    const warnings = await applyAcpStartupSessionConfig(this.acpConfig.sessionConfig,
      this.acpConfig.generationBudget, this.acpConfig.requireSessionModelConfirmation,
      (configId, value) => this.sendRequest('session/set_config_option', { sessionId, configId, value }),
      () => this.sessionConfigOptions,
    );
    if (warnings.length === 0) return;
    logger.warn('ACP session config not fully applied', { adapter: this.getName(), warningCount: warnings.length });
    this.emitStructuredOutput('system', `${warnings.join(' ')} The agent's own default is used instead.`, {
      source: 'acp-session-config',
    });
  }

  /**
   * Apply new session settings to the OPEN session without a restart — the
   * MiMo multi-account live switch (plan 2026-10-10 phase 4, probe 0.2).
   *
   * An in-flight turn is cancelled first: a turn stuck retrying a 429 keeps
   * retrying the OLD account after the model is switched (probe 0.2b), and the
   * cancelled prompt settles locally as a client-cancelled error, never as a
   * completed turn. The model and explicitly requested effort must be confirmed
   * here, so the caller cannot report an unapplied handoff. Startup effort
   * remains best effort; routed-account startup requires model confirmation.
   */
  async applyLiveSessionConfig(request: AcpSessionConfigRequest): Promise<void> {
    assertAcpLiveSessionConfigReady(Boolean(this.process && this.initialized && this.sessionId),
      Boolean(this.currentPrompt && !this.currentPromptRequestId));
    if (this.currentPromptRequestId) {
      await this.cancelCurrentPrompt();
    }
    this.acpConfig.sessionConfig = await applyConfirmedAcpLiveSessionConfig(
      () => this.acpConfig.sessionConfig, request,
      (configId, value) => this.sendRequest('session/set_config_option', { sessionId: this.sessionId!, configId, value }),
      () => this.sessionConfigOptions,
      this.getName(),
    );
  }

  /** Report the native model to reconcile the UI model chip. */
  private reportResolvedModel(rawModelId: string | undefined): void {
    const normalized = normalizeAcpModelId(rawModelId);
    if (!normalized) return;
    this.emit('model', normalized);
  }

  private buildResumeCursor(sessionId: string): Record<string, unknown> {
    return acpResumeCursor(sessionId, this.getName(), this.acpConfig.workingDirectory);
  }

  private async cancelCurrentPrompt(): Promise<void> {
    if (!this.sessionId || !this.currentPromptRequestId) {
      return;
    }

    const cancelledRequestId = this.currentPromptRequestId;
    // Retain client intent on this write's owner before the cancel packet queues behind it.
    if (this.currentPrompt?.writePhase) this.currentPrompt.writePhase.cancelledByClient = true;
    // A compaction row still pending finishes now; the provider's own marker can arrive after a fallback replaced this adapter.
    if (this.openCodeV2) for (const row of this.openCodeUpdates.cancelPending()) this.emit('output', row);

    // Notify the agent so it can tear down cleanly if it's still alive.
    // Best-effort: if stdin is already closed, we still want to reject the
    // local promise below so the caller unblocks.
    try {
      await this.sendNotification('session/cancel', { sessionId: this.sessionId });
    } catch (error) {
      logger.debug('ACP session/cancel notification failed; continuing with local cleanup', {
        adapter: this.getName(),
        ...safeAcpProtocolDetails({ error }),
      });
    }

    await this.cancelPendingPermissionRequests();
    await this.cancelPendingElicitationRequests();

    // Locally reject the in-flight session/prompt promise and purge it from
    // pendingRequests. Previously cancel was a fire-and-forget notification —
    // if the agent ignored it, `sendMessage` stayed pending forever.
    const pending = this.pendingRequests.get(cancelledRequestId);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingRequests.delete(cancelledRequestId);
      pending.reject(new Error(ACP_PROMPT_CANCELLED_BY_CLIENT_MESSAGE));
    }
    if (this.currentPromptRequestId === cancelledRequestId) {
      this.currentPromptRequestId = null;
    }
  }

  private async cancelPendingPermissionRequests(): Promise<void> {
    const pending = [...this.pendingPermissionRequests.values()];
    await Promise.all(
      pending.map(async (request) => {
        try {
          await this.sendResponse(request.rpcId, { outcome: { outcome: 'cancelled' } });
        } catch (error) {
          logger.debug('Failed to cancel ACP permission request during cleanup', safeAcpProtocolDetails({ key: request.key, error }));
        }
      }),
    );
    // Live keys, not the pre-await snapshot: an exit during the await already withdrew them.
    const stillOpen = [...this.pendingPermissionRequests.keys()];
    this.pendingPermissionRequests.clear();
    for (const key of stillOpen) this.withdrawInputRequired(key, 'cancelled');
  }

  private async cancelPendingElicitationRequests(retireBeforeWrite = false): Promise<void> {
    await cancelAcpElicitations(this.pendingElicitationRequests,
      async (request) => {
        try {
          await this.sendResponse(request.rpcId, { action: 'cancel' });
        } catch (error) {
          logger.debug('Failed to cancel ACP elicitation request during cleanup', safeAcpProtocolDetails({ key: request.key, error }));
        }
      },
      (key) => this.emitInputRequiredResolved(key, retireBeforeWrite ? 'timeout' : 'cancelled'), retireBeforeWrite,
    );
  }

  private rejectPendingRequests(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutFramer.push(chunk, (rawLine) => {
      try {
        this.handleMessageLine(rawLine);
      } catch (error) {
        this.emitRecoverableProtocolError('ACP message handler failed', { error, line: rawLine });
      }
    }, (limitChars) => this.emitRecoverableProtocolError('Oversized ACP JSON-RPC record discarded', { limitChars }));
  }

  private handleMessageLine(rawLine: string): void {
    let parsed: AcpJsonRpcMessage;

    try {
      parsed = JSON.parse(rawLine) as AcpJsonRpcMessage;
    } catch (error) {
      this.emitRecoverableProtocolError('Failed to parse ACP JSON-RPC line', {
        error,
        line: rawLine,
      });
      return;
    }

    if (isAcpJsonRpcSuccessResponse(parsed)) {
      this.handleSuccessResponse(parsed);
      return;
    }

    if (isAcpJsonRpcErrorResponse(parsed)) {
      this.handleErrorResponse(parsed);
      return;
    }

    if (isAcpJsonRpcRequest(parsed)) {
      void this.handleInboundRequest(parsed).catch((error) => {
        this.emitRecoverableProtocolError('ACP request handler failed', {
          id: parsed.id,
          method: parsed.method,
          error,
        });
        void this.sendErrorResponse(parsed.id, JSON_RPC_INVALID_REQUEST, 'Failed to handle ACP request.')
          .catch((error) => this.emitRecoverableProtocolError('ACP error response write failed', { error }));
      });
      return;
    }

    if (isAcpJsonRpcNotification(parsed)) {
      this.handleNotification(parsed);
      return;
    }

    void this.sendErrorResponse(null, JSON_RPC_INVALID_REQUEST, 'Invalid ACP JSON-RPC message.')
      .catch((error) => this.emitRecoverableProtocolError('ACP error response write failed', { error }));
  }

  private handleSuccessResponse(response: AcpJsonRpcSuccessResponse): void {
    const key = String(response.id);
    const pending = this.pendingRequests.get(key);
    if (!pending) {
      logger.debug('Ignoring ACP success response for unknown id', safeAcpProtocolDetails({ id: key }));
      return;
    }

    clearTimeout(pending.timer);
    this.pendingRequests.delete(key);
    try {
      const state = pending.preserveSessionIdentity ? { configOptions: this.sessionConfigOptions } : reduceAcpSessionConfigResponse(this.sessionConfigOptions, pending, response.result);
      if (state.sessionId !== undefined) this.setSessionId(state.sessionId);
      this.sessionConfigOptions = state.configOptions;
    } catch (error) {
      pending.reject(toError(error, 'Invalid ACP session response.'));
      return;
    }
    pending.resolve(response.result);
  }

  private handleErrorResponse(response: AcpJsonRpcErrorResponse): void {
    settleAcpErrorResponse(response, this.pendingRequests, (error) => this.emit('error', error));
  }

  private async handleInboundRequest(request: AcpJsonRpcRequest): Promise<void> {
    switch (request.method) {
      case 'session/request_permission':
        await this.handlePermissionRequest(request as AcpJsonRpcRequest<AcpSessionRequestPermissionParams>);
        return;
      case 'elicitation/create':
        this.handleElicitationRequest(request as AcpJsonRpcRequest<AcpElicitationCreateParams>);
        return;
      default:
        await this.sendErrorResponse(request.id, JSON_RPC_METHOD_NOT_FOUND, `Unsupported ACP client method '${request.method}'.`);
    }
  }

  private handleNotification(notification: AcpJsonRpcNotification): void {
    switch (notification.method) {
      case 'session/update':
        this.handleSessionUpdate(notification.params as AcpSessionUpdateNotificationParams);
        return;
      case '_x.ai/session_notification':
        // Grok wraps lifecycle updates in a vendor notification whose params
        // match `session/update`; route them through the shared handler.
        this.handleSessionUpdate(notification.params as AcpSessionUpdateNotificationParams);
        return;
      case 'elicitation/complete':
        this.handleElicitationComplete(notification.params as AcpElicitationCompleteParams);
        return;
      default:
        this.acpConfig.onAgentNotification?.(notification.method, notification.params);
        logger.debug('Ignoring ACP notification', safeAcpProtocolDetails({ method: notification.method }));
    }
  }

  private handleSessionUpdate(params: AcpSessionUpdateNotificationParams): void {
    if (!isRecord(params)) {
      this.emitRecoverableProtocolError('Malformed ACP session/update params', {
        expected: 'object',
      });
      return;
    }

    const sessionId = optionalString(params['sessionId']);
    if (this.openingReplay?.observe(params)) return;
    if (!this.sessionId || sessionId !== this.sessionId) {
      return;
    }

    // Any inbound session/update resets the stall watchdog — the agent is
    // clearly still alive even if individual updates take a while. We do
    // this up front so the reset applies even to updates we don't have a
    // specific handler branch for below. Heartbeat keeps Loop Mode's
    // iteration timeout from treating metadata-only updates as silence.
    this.refreshCurrentPromptTimeout();
    this.resetStallWatchdog();
    this.emit('heartbeat');

    const rawUpdate = params['update'];
    if (!isRecord(rawUpdate)) {
      this.emitRecoverableProtocolError('Malformed ACP session update payload', {
        sessionId,
        expected: 'object',
      });
      return;
    }

    const sessionUpdate = optionalString(rawUpdate['sessionUpdate']);
    if (!sessionUpdate) {
      this.emitRecoverableProtocolError('Malformed ACP session update payload', {
        sessionId,
        missing: 'sessionUpdate',
      });
      return;
    }

    const update = rawUpdate as unknown as AcpSessionUpdate;
    let compact: OutputMessage | false | undefined;
    if (this.openCodeV2) {
      const child = this.openCodeUpdates.child(rawUpdate, sessionId);
      if (child !== undefined) {
        if (child && this.currentPrompt) this.delegatedLiveness.observeNativeChild(child);
        if (child) this.backgroundWork.observeChild(child.sessionId, rawUpdate);
        return;
      }
      this.backgroundWork.observeParent(rawUpdate, this.currentPrompt !== null || this.currentPromptRequestId !== null);
      const retry = sessionUpdate === 'session_info_update' ? undefined : this.openCodeUpdates.retry(rawUpdate);
      if (retry) this.handleRetryState(retry);
      else if (retry === null && this.currentPrompt?.retryNoticeId) this.markRetryAttempting(this.currentPrompt);
      compact = this.openCodeUpdates.compaction(rawUpdate, generateId);
      if (compact) {
        this.emit('output', compact);
      }
    }
    switch (sessionUpdate) {
      case 'agent_message_chunk':
      case 'user_message_chunk':
        this.handleMessageChunk(update as Extract<AcpSessionUpdate, { sessionUpdate: 'agent_message_chunk' | 'user_message_chunk' }>);
        break;
      case 'tool_call':
        this.handleToolCallCreated(update as Extract<AcpSessionUpdate, { sessionUpdate: 'tool_call' }>);
        break;
      case 'tool_call_update':
        this.handleToolCallDelta(update as AcpToolCallDeltaUpdate);
        break;
      case 'plan':
        {
          const entries = this.normalizePlanEntries(rawUpdate);
          this.emitStructuredOutput('system', renderAcpPlan(entries), {
            sessionUpdate,
            entries,
          });
        }
        break;
      case 'available_commands_update':
        {
          // The command IPC reads this silent metadata catalog.
          const commands = normalizeAcpAvailableCommands(rawUpdate);
          this.availableCommands = commands;
          this.emit('available_commands', commands);
          logger.debug('ACP available_commands_update', { ...safeAcpProtocolDetails({ sessionId }), commandCount: commands.length });
        }
        break;
      case 'retry_state':
        this.handleRetryState(update as Extract<AcpSessionUpdate, { sessionUpdate: 'retry_state' }>);
        break;
      case 'agent_thought_chunk': {
        // Reasoning, never answer text. Replayed history (no live turn) is dropped.
        const turn = this.currentPrompt ?? this.recentAssistantTurn;
        const text = this.extractContentText(rawUpdate['content'] as AcpContentBlock | undefined);
        if (turn) appendAcpThoughtDelta(turn, optionalString(rawUpdate['messageId']), text);
        break;
      }
      case 'usage_update':
        this.handleUsageUpdate(rawUpdate);
        break;
      case 'config_option_update':
        if (Array.isArray(rawUpdate['configOptions'])) this.sessionConfigOptions = rawUpdate['configOptions'];
        break;
      case 'session_info_update':
        if (this.openCodeV2 && dispatchOpenCodeSessionInfoMarker(rawUpdate, {
          onRetry: update => this.handleRetryState(update),
          onRetryCleared: () => { if (this.currentPrompt) this.markRetryAttempting(this.currentPrompt); }, onCompactionCompleted: () => {
            // Keyed markers already use the status row and its completion dedup.
            if (compact === undefined) this.emit('output', buildAcpThreadCompactedNotice('opencode-compaction'));
          },
        })) break;
        // Titles and summaries remain silent metadata.
        logger.debug('ACP session metadata update', safeAcpProtocolDetails({ sessionId, sessionUpdate }));
        break;
      default:
        logger.debug('Ignoring ACP session update variant', safeAcpProtocolDetails({ sessionUpdate }));
    }
    this.refreshCurrentPromptTimeout();
  }

  private handleMessageChunk(update: Extract<AcpSessionUpdate, { sessionUpdate: 'agent_message_chunk' | 'user_message_chunk' }>): void {
    if (update.sessionUpdate === 'user_message_chunk' && this.currentPrompt) {
      // In-flight user chunks are Grok prompt echoes. Suppress duplicates and
      // injected sentinels; replayed history outside a turn still flows.
      return;
    }
    const rawContent = this.extractContentText(update.content);
    const content = update.sessionUpdate === 'agent_message_chunk'
      ? normalizeAcpAssistantDelta(rawContent)
      : rawContent;
    if (!content) {
      return;
    }

    const messageType = update.sessionUpdate === 'agent_message_chunk' ? 'assistant' : 'user';
    const turn = resolveAcpChunkTurn(
      this.currentPrompt,
      this.recentAssistantTurn,
      update.sessionUpdate,
    );
    const rawMessageId = update.messageId;
    const messageId = update.sessionUpdate === 'agent_message_chunk'
      ? (turn?.responseId ?? rawMessageId ?? generateId())
      : (rawMessageId ?? turn?.responseId ?? generateId());
    let accumulatedContent = content;
    if (turn && update.sessionUpdate === 'agent_message_chunk') {
      accumulatedContent = appendAcpAssistantDelta(turn, messageId, content);
    }

    if (!this.currentPrompt && turn && update.sessionUpdate === 'agent_message_chunk') {
      this.emitFinalAssistantFlushes(turn);
      return;
    }

    this.emit('output', {
      id: messageId,
      timestamp: Date.now(),
      type: messageType,
      content: accumulatedContent,
      metadata: {
        sessionUpdate: update.sessionUpdate,
        transport: 'acp',
        streaming: true,
        accumulatedContent,
        ...(rawMessageId && rawMessageId !== messageId ? { acpMessageId: rawMessageId } : {}),
      },
    } satisfies OutputMessage);
  }

  private handleRetryState(update: Extract<AcpSessionUpdate, { sessionUpdate: 'retry_state' }>): void {
    const turn = this.currentPrompt;
    const messageId = turn ? (turn.retryNoticeId ??= generateId()) : generateId();
    this.emit('output', buildRetryStateMessage(update, messageId));
    if (turn && update.type === 'exhausted') turn.retryNoticeId = undefined;
  }
  private handleUsageUpdate(rawUpdate: Record<string, unknown>): void {
    const update = parseAcpUsageUpdate(rawUpdate);
    this.costLedger.observe(update.sessionCostUsd, this.currentPrompt !== null);
    const event = buildAcpMeasuredContextEvent(update, this.cumulativeTokens);
    if (!event) return;
    this.measuredOccupancy = true;
    this.emit('context', this.lastMeasured = event);
  }
  private resolveRetryNotice(turn: AcpPendingPromptTurn, recovered = true): void {
    if (turn.retryNoticeId) this.emit('output', buildRetryRecoveredMessage(turn.retryNoticeId, recovered));
  }
  /** A cleared OpenCode retry marker means the next attempt is starting, not that it succeeded. */
  private markRetryAttempting(turn: AcpPendingPromptTurn): void {
    if (turn.retryNoticeId) this.emit('output', buildRetryAttemptingMessage(turn.retryNoticeId));
  }
  private emitFinalAssistantFlushes(turn: AcpPendingPromptTurn): void {
    const thinking = buildAcpTurnThinking(turn);
    const flushes = collectAcpAssistantFlushes(turn);
    // A turn that only reasoned (no answer text) still shows its thinking.
    if (flushes.length === 0 && thinking) flushes.push({ id: turn.responseId, content: '' });
    for (const flush of flushes) {
      this.emit('output', {
        id: flush.id,
        timestamp: Date.now(),
        type: 'assistant',
        content: flush.content,
        metadata: {
          transport: 'acp',
          streaming: false,
          accumulatedContent: flush.content,
        },
        ...(thinking ? { thinking, thinkingExtracted: true } : {}),
      } satisfies OutputMessage);
    }
  }

  private handleToolCallCreated(update: Extract<AcpSessionUpdate, { sessionUpdate: 'tool_call' }>): void {
    const toolCallId = optionalString((update as unknown as Record<string, unknown>)['toolCallId']) ?? generateId();
    const title = optionalString((update as unknown as Record<string, unknown>)['title']) ?? toolCallId;
    const kind = (optionalString((update as unknown as Record<string, unknown>)['kind']) as AcpToolKind | undefined) ?? 'other';
    const status = (optionalString((update as unknown as Record<string, unknown>)['status']) as AcpToolCallStatus | undefined) ?? 'pending';
    if (toolCallId !== update.toolCallId || title !== update.title) {
      this.emitRecoverableProtocolError('Malformed ACP tool_call update', {
        sessionUpdate: 'tool_call',
        missing: !update.toolCallId ? 'toolCallId' : 'title',
      });
    }

    const paths = new AcpNamedPaths().add(update);
    const observed: AcpObservedToolCall = {
      id: toolCallId,
      title,
      kind,
      status,
      rawInput: update.rawInput,
      paths,
      delegatedTask: isDelegatedAcpTask({ kind, title, rawInput: update.rawInput }),
    };
    this.toolCalls.set(toolCallId, observed);
    this.delegatedLiveness.observe(toolCallId, observed, this.sessionId);
    // LT-100 estimate material only (see estimateAcpCliUsage()); never sent anywhere.
    this.currentPrompt?.toolActivityChunks.push(
      `${title} ${update.rawInput ? JSON.stringify(update.rawInput) : ''}`,
    );

    const toolCall: CliToolCall = {
      id: toolCallId,
      name: title,
      arguments: buildAcpToolCallArguments(observed.kind, update.rawInput),
    };
    this.emit('tool_use', toolCall);
    this.emit('output', {
      id: generateId(),
      timestamp: Date.now(),
      type: 'tool_use',
      content: title,
      metadata: {
        toolCallId,
        kind: observed.kind,
        // Expose `name` so the renderer's ActivityDebouncer
        // (instance.store.ts) picks up the tool and shows the "Searching the
        // codebase", "Making edits", etc. progress indicator for ACP agents
        // (Copilot, Cursor) the same way it does for Claude. We surface the
        // ACP `kind` as the name because it's a stable enum that the
        // TOOL_ACTIVITY_MAP can key on — `title` is a free-form human
        // description that changes per call.
        name: observed.kind,
        title: observed.title,
        status: observed.status,
        transport: 'acp',
        ...buildAcpMinableInput(update.rawInput),
        ...paths.takeNew(),
      },
    } satisfies OutputMessage);
  }

  private handleToolCallDelta(update: AcpToolCallDeltaUpdate): void {
    const toolCallId = optionalString((update as unknown as Record<string, unknown>)['toolCallId']) ?? generateId();
    const observed = this.toolCalls.get(toolCallId);
    const title = optionalString((update as unknown as Record<string, unknown>)['title']) ?? observed?.title ?? toolCallId;
    const kind = (optionalString((update as unknown as Record<string, unknown>)['kind']) as AcpToolKind | undefined) ?? observed?.kind ?? 'other';
    const status = (optionalString((update as unknown as Record<string, unknown>)['status']) as AcpToolCallStatus | undefined) ?? observed?.status ?? 'pending';
    if (toolCallId !== update.toolCallId) {
      this.emitRecoverableProtocolError('Malformed ACP tool_call_update update', {
        sessionUpdate: 'tool_call_update',
        missing: 'toolCallId',
      });
    }

    // Cursor never populates `content`; its results arrive in `rawOutput` only (see acp-tool-call-material.ts).
    const renderedOutput = this.extractToolOutputText(update.content) || renderAcpRawOutput(update.rawOutput);
    // LT-100 estimate material too (see handleToolCallCreated above). A newer
    // snapshot replaces the call's earlier one, or the estimate would count the
    // same output once per update.
    let outputChunkIndex = observed?.outputChunkIndex;
    const chunks = this.currentPrompt?.toolActivityChunks;
    if (renderedOutput && chunks) {
      if (outputChunkIndex !== undefined && outputChunkIndex < chunks.length) chunks[outputChunkIndex] = renderedOutput;
      else outputChunkIndex = chunks.push(renderedOutput) - 1;
    }
    // Each update carries a whole snapshot, so only the latest is kept and it is
    // emitted once (see buildAcpToolResultMessage). A settling update without
    // content keeps the last snapshot seen.
    const output = renderedOutput || observed?.pendingOutput || '';
    const terminal = isAcpTerminalToolStatus(status);
    const rawInput = update.rawInput ?? observed?.rawInput;
    const paths = (observed?.paths ?? new AcpNamedPaths()).add(update);
    this.toolCalls.set(toolCallId, {
      id: toolCallId,
      title,
      kind,
      status,
      rawInput,
      paths,
      delegatedTask: !isBackgroundAcpTask(rawInput) && (observed?.delegatedTask === true || isDelegatedAcpTask({ kind, title, rawInput })),
      ...(!terminal && output ? { pendingOutput: output } : {}),
      ...(outputChunkIndex !== undefined ? { outputChunkIndex } : {}),
    });
    this.delegatedLiveness.observe(toolCallId, { status, kind, title, rawInput }, this.sessionId);
    if (!terminal) return;

    if (output) {
      this.emit('output', buildAcpToolResultMessage(
        { toolCallId, title, status, sessionUpdate: update.sessionUpdate, output, rawOutput: update.rawOutput, kind, rawInput, where: paths.takeNew() },
        generateId(), Date.now(),
      ));
    }
    const toolCall: CliToolCall = {
      id: toolCallId,
      name: title,
      arguments: buildAcpToolCallArguments(kind, update.rawInput ?? observed?.rawInput),
      ...acpToolOutcomeMetadata({ status, kind, rawInput, rawOutput: update.rawOutput }),
      // No `result` key when nothing was captured: downstream hashing fails open on absent, not on ''.
      ...(output ? { result: output } : {}),
    };
    this.emit('tool_result', toolCall);
    // LT-196: covers a terminal call that rendered no output (see helper).
    const fallback = buildAcpToolOutcomeFallback(
      { toolCallId, status, title, hasRenderedOutput: Boolean(output), rawOutput: update.rawOutput, kind, rawInput, where: paths.takeNew() },
      generateId(), Date.now(),
    );
    if (fallback) this.emit('output', fallback);
  }

  /**
   * Surface the last output of calls the turn ended before they settled. Runs
   * as the turn ends, before idle or the failure is reported; not on
   * `terminate()`, whose callers detach listeners first.
   */
  private flushUnsettledToolResults(): void {
    for (const call of this.toolCalls.values()) {
      const output = call.pendingOutput;
      if (!output) continue;
      call.pendingOutput = undefined;
      this.emit('output', buildAcpToolResultMessage(
        { toolCallId: call.id, title: call.title, status: call.status, sessionUpdate: 'tool_call_update', output, where: call.paths.takeNew() },
        generateId(), Date.now(),
      ));
    }
  }

  private async handlePermissionRequest(
    request: AcpJsonRpcRequest<AcpSessionRequestPermissionParams>,
  ): Promise<void> {
    const params = request.params;
    if (!isRecord(params)) {
      await this.sendErrorResponse(request.id, JSON_RPC_INVALID_REQUEST, 'Missing params for session/request_permission.');
      return;
    }

    const toolCall = params['toolCall'];
    if (!isRecord(toolCall)) {
      await this.sendErrorResponse(request.id, JSON_RPC_INVALID_REQUEST, 'Missing toolCall for session/request_permission.');
      return;
    }

    const toolCallId = optionalString(toolCall['toolCallId']);
    if (!toolCallId) {
      await this.sendErrorResponse(request.id, JSON_RPC_INVALID_REQUEST, 'Missing toolCall.toolCallId for session/request_permission.');
      return;
    }

    const options = this.normalizePermissionOptions(params['options']);
    if (!options) {
      await this.sendErrorResponse(request.id, JSON_RPC_INVALID_REQUEST, 'Malformed options for session/request_permission.');
      return;
    }

    const key = this.buildPermissionKey(request.id);
    const pending: AcpPendingPermissionRequest = {
      key,
      rpcId: request.id,
      sessionId: optionalString(params['sessionId']) ?? this.sessionId ?? '',
      toolCallId,
      title: optionalString(toolCall['title']) ?? toolCallId,
      kind: (optionalString(toolCall['kind']) as AcpToolKind | undefined) ?? 'other',
      options,
      createdAt: Date.now(),
    };
    this.pendingPermissionRequests.set(key, pending);

    const automatic = this.openCodeV2 && isQuestionToolPermission(toolCall)
      ? true
      : resolveAcpAutomaticPermission(this.getName(), this.acpConfig.permissionContext?.yoloMode, toolCall);
    if (automatic !== undefined) {
      if (!automatic) this.emitStructuredOutput('system', DOOM_LOOP_BLOCKED_NOTICE, { doomLoopBlocked: true, transport: 'acp' });
      await this.resolvePermissionDecision(key, {
        requestId: key,
        granted: automatic,
        decidedBy: 'auto_approve',
        decidedAt: Date.now(),
      }, { cardShown: false });
      return;
    }

    this.emit('status', 'waiting_for_permission');
    this.emit('input_required', {
      id: key,
      prompt: this.buildPermissionPrompt(pending),
      timestamp: Date.now(),
      metadata: {
        type: 'acp_permission_request',
        expiresAt: pending.createdAt + (this.acpConfig.permissionRequestTimeoutMs ?? 60_000),
        action: 'acp_permission',
        path: String(request.id),
        toolCallId: pending.toolCallId,
        toolName: pending.title,
        options: pending.options,
        transport: 'acp',
      },
    });

    const permissionContext = this.acpConfig.permissionContext;
    if (this.acpConfig.permissionRegistry && permissionContext?.instanceId) {
      const permissionRequest: PermissionRequest = {
        id: this.buildRegistryPermissionId(key),
        instanceId: permissionContext.instanceId,
        childId: permissionContext.childId,
        action: pending.kind,
        description: this.buildPermissionPrompt(pending),
        toolName: pending.title,
        details: {
          toolCallId: pending.toolCallId,
          options: pending.options,
          transport: 'acp',
        },
        createdAt: Date.now(),
        timeoutMs: this.acpConfig.permissionRequestTimeoutMs ?? 60_000,
      };

      void this.acpConfig.permissionRegistry.requestPermission(permissionRequest)
        .then(async (decision) => {
          await this.resolvePermissionDecision(pending.key, decision);
        })
        .catch((error) => {
          logger.warn('ACP permission registry resolution failed', safeAcpProtocolDetails({ key: pending.key, error }));
        });
    }
  }

  private handleElicitationRequest(request: AcpJsonRpcRequest<AcpElicitationCreateParams>): void {
    const params = request.params;
    const questions = this.openCodeV2 && params ? acpElicitationQuestions(params) : undefined;
    const key = this.buildElicitationKey(request.id);
    this.pendingElicitationRequests.set(key, {
      key,
      rpcId: request.id,
      params,
    });
    const prompt = [
      params?.message,
      params?.title,
      params?.description,
      params?.url ? `Open in browser: ${params.url}` : undefined,
      !questions && (params?.requestedSchema || params?.schema)
        ? `Schema: ${JSON.stringify(params.requestedSchema ?? params.schema)}`
        : undefined,
    ].filter(Boolean).join('\n\n');

    this.emit('input_required', {
      id: key,
      prompt: prompt || 'ACP elicitation request received.',
      timestamp: Date.now(),
      metadata: {
        type: 'acp_elicitation', ...(questions ? { questions } : {}),
        transport: 'acp',
        mode: params?.mode,
        schema: params?.requestedSchema ?? params?.schema,
        url: params?.url,
        elicitationId: params?.elicitationId,
      },
    });
  }

  private handleElicitationComplete(params: AcpElicitationCompleteParams): void {
    if (!isRecord(params)) {
      this.emitRecoverableProtocolError('Malformed ACP elicitation/complete params', {
        expected: 'object',
      });
      return;
    }

    const elicitationId = optionalString(params['elicitationId']) ?? 'unknown';
    this.emitStructuredOutput('system', `ACP elicitation completed: ${elicitationId}`, {
      transport: 'acp',
      elicitationId,
      type: 'acp_elicitation_complete',
    });
  }

  private async resolvePermissionDecision(
    key: string,
    decision: PermissionDecision,
    { cardShown = true }: { cardShown?: boolean } = {},
  ): Promise<void> {
    const pending = this.pendingPermissionRequests.get(key);
    if (!pending) {
      return;
    }

    const optionKind = decision.granted ? 'allow' : 'reject';
    const selectedOption = pending.options.find((option) => option.kind === `${optionKind}_once`)
      ?? pending.options.find((option) => option.kind === `${optionKind}_always`);
    const outcome = selectedOption
      ? { outcome: 'selected', optionId: selectedOption.optionId }
      : { outcome: 'cancelled' };
    await this.sendResponse(pending.rpcId, { outcome });
    // Settled without the user (timeout, auto-approve, parent decision): the
    // renderer card for this request must go, or it stays up answering nothing.
    // Only if still ours: an exit during the await has already withdrawn it.
    if (this.pendingPermissionRequests.delete(key) && cardShown) {
      this.emitInputRequiredResolved(key, decision.decidedBy === 'timeout' ? 'timeout'
        : decision.decidedBy === 'auto_approve' ? 'auto_approved' : 'decided');
    }
    this.emit('status', 'busy');
  }

  private emitInputRequiredResolved(id: string, reason: InputRequiredResolvedReason): void {
    this.emit('input_required_resolved', { id, reason });
  }

  /** A permission request nobody answered: close its registry entry (banner, audit) and its card. */
  private withdrawInputRequired(key: string, reason: Extract<InputRequiredResolvedReason, 'cancelled' | 'exited'>): void {
    this.acpConfig.permissionRegistry?.resolve?.(this.buildRegistryPermissionId(key), false, 'cancelled');
    this.emitInputRequiredResolved(key, reason);
  }

  private emitStructuredOutput(
    type: OutputMessage['type'],
    content: string,
    metadata?: Record<string, unknown>,
  ): void {
    if (!content) {
      return;
    }

    this.emit('output', {
      id: generateId(),
      timestamp: Date.now(),
      type,
      content,
      metadata,
    } satisfies OutputMessage);
  }

  private emitRecoverableProtocolError(reason: string, details: Record<string, unknown> = {}): void {
    const safeDetails = safeAcpProtocolDetails(details);
    logger.warn(reason, safeDetails);

    this.protocolErrorOutputCount += 1;
    if (this.protocolErrorOutputCount > 3) {
      if (this.protocolErrorOutputCount === 4) {
        this.emitStructuredOutput('error', 'Additional malformed ACP protocol messages are being suppressed.', {
          transport: 'acp',
          source: 'acp-protocol-error',
          recoverable: true,
          suppressed: true,
        });
      }
      return;
    }

    this.emitStructuredOutput('error', `${reason}. The malformed ACP message was ignored and the session remains active.`, {
      ...safeDetails,
      transport: 'acp',
      source: 'acp-protocol-error',
      recoverable: true,
    });
  }

  private extractContentText(content: AcpContentBlock | undefined): string {
    if (!isRecord(content)) {
      return '';
    }

    const type = content['type'];
    if (type === 'text') {
      return optionalString(content['text']) ?? '';
    }

    if (type === 'image') {
      const uri = optionalString(content['uri']);
      return uri ? `[Image attachment: ${uri}]` : '[Image attachment]';
    }

    const resource = content['resource'];
    if (isRecord(resource)) {
      return optionalString(resource['text'])
        ?? optionalString(resource['title'])
        ?? optionalString(resource['uri'])
        ?? '';
    }

    return '';
  }

  private extractToolOutputText(items?: AcpToolCallOutputItem[]): string {
    if (!Array.isArray(items) || items.length === 0) {
      return '';
    }

    return items
      .map((item) => isRecord(item) ? this.extractContentText(item['content'] as AcpContentBlock | undefined) : '')
      .filter(Boolean)
      .join('\n');
  }

  private normalizePlanEntries(update: Record<string, unknown>): AcpPlanUpdate['entries'] {
    const entries = update['entries'];
    if (!Array.isArray(entries)) {
      this.emitRecoverableProtocolError('Malformed ACP plan update', {
        sessionUpdate: 'plan',
        field: 'entries',
        expected: 'array',
      });
      return [];
    }

    return entries.flatMap((entry) => {
      if (!isRecord(entry)) {
        return [];
      }

      const content = optionalString(entry['content']);
      if (!content) {
        return [];
      }

      return [{
        content,
        priority: optionalString(entry['priority']),
        status: optionalString(entry['status']),
      }];
    });
  }

  private normalizePermissionOptions(options: unknown): AcpPermissionOption[] | undefined {
    const malformed = (field: string) => {
      this.emitRecoverableProtocolError('Malformed ACP permission request options', {
        method: 'session/request_permission',
        field,
      });
      return undefined;
    };
    if (!Array.isArray(options)) return malformed('options');

    const normalized: AcpPermissionOption[] = [];
    const optionIds = new Set<string>();
    for (const option of options) {
      if (!isRecord(option)) return malformed('options[]');

      const optionId = optionalString(option['optionId']);
      const name = optionalString(option['name']);
      const kind = option['kind'];
      if (!optionId?.trim() || !name?.trim() || !isAcpPermissionOptionKind(kind) || optionIds.has(optionId)) {
        return malformed('options[]');
      }

      optionIds.add(optionId);
      normalized.push({
        optionId,
        name,
        kind,
      });
    }

    return normalized;
  }

  private buildPermissionPrompt(pending: AcpPendingPermissionRequest): string {
    const lines = pending.options.length > 0
      ? pending.options.map((option) => `- ${option.name}`)
      : ['- No explicit options advertised.'];
    return [
      `ACP agent requests permission to continue tool execution.`,
      `Tool: ${pending.title}`,
      `Kind: ${pending.kind}`,
      'Options:',
      ...lines,
    ].join('\n');
  }

  private resolvePendingPermissionRequest(permissionKey?: string): AcpPendingPermissionRequest | undefined {
    if (permissionKey) {
      if (this.pendingPermissionRequests.has(permissionKey)) {
        return this.pendingPermissionRequests.get(permissionKey);
      }

      const derived = this.buildPermissionKey(permissionKey);
      if (this.pendingPermissionRequests.has(derived)) {
        return this.pendingPermissionRequests.get(derived);
      }
      return undefined;
    }

    if (this.pendingPermissionRequests.size === 1) {
      return this.pendingPermissionRequests.values().next().value;
    }

    return undefined;
  }

  private buildPermissionKey(id: AcpJsonRpcId | string): string {
    return `acp_permission:${String(id)}`;
  }

  /**
   * Shared-registry id for an adapter-local permission key. ACP rpc ids are
   * connection-local (every session has `acp_permission:1`) while
   * `PermissionRegistry` is a singleton keyed by request id alone, so registry
   * registration, resolution, cancellation and timeout ids are namespaced by
   * the owning instance — one session's answer must never settle another
   * session's pending promise. The adapter-local key stays connection-local:
   * downstream request state is keyed by (instanceId, requestId).
   */
  private buildRegistryPermissionId(key: string): string {
    const instanceId = this.acpConfig.permissionContext?.instanceId;
    return instanceId ? `${instanceId}:${key}` : key;
  }

  private buildElicitationKey(id: AcpJsonRpcId | string): string {
    return `acp_elicitation:${String(id)}`;
  }

  private resolvePendingElicitationRequest(permissionKey?: string): AcpPendingElicitationRequest | undefined {
    if (permissionKey) {
      if (this.pendingElicitationRequests.has(permissionKey)) {
        return this.pendingElicitationRequests.get(permissionKey);
      }

      const derived = this.buildElicitationKey(permissionKey);
      if (this.pendingElicitationRequests.has(derived)) {
        return this.pendingElicitationRequests.get(derived);
      }
      return undefined;
    }

    if (this.pendingElicitationRequests.size === 1) {
      return this.pendingElicitationRequests.values().next().value;
    }

    return undefined;
  }

  private toPromptBlocks(message: CliMessage): { prompt: AcpContentBlock[]; systemPromptDelivery?: AcpSystemPromptDelivery } {
    const prompt: AcpContentBlock[] = [];
    // Diagnostics belong to these blocks, never to a later prompt that bypasses them.
    let systemPromptDelivery: AcpSystemPromptDelivery | undefined;

    if (!this.acpConfig.resume && !this.systemPromptSent && this.acpConfig.systemPrompt?.trim()) {
      systemPromptDelivery = buildAcpSystemPromptBlock(this.acpConfig.systemPrompt, this.acpConfig.systemPromptMaxChars);
      prompt.push({ type: 'text', text: systemPromptDelivery.block });
      this.systemPromptSent = true;
    }

    if (!this.acpConfig.resume && !this.rtkAwarenessSent && this.acpConfig.rtkEnabled) {
      prompt.push({ type: 'text', text: wrapRtkAwareness(this.sessionId ?? undefined) });
      this.rtkAwarenessSent = true;
    }

    if (message.content) {
      prompt.push({ type: 'text', text: message.content });
    }

    for (const attachment of message.attachments ?? []) {
      const block = toAcpPromptBlockFromAttachment(attachment);
      if (block) {
        prompt.push(block);
      }
    }

    return { prompt, systemPromptDelivery };
  }

  /** Per-turn providers accumulate; Copilot differences gross counters first. */
  private cumulativeTokens = 0;

  /** One "no usage reported" log line per session, not one per turn (LT-018). */
  private loggedMissingUsage = false;

  /**
   * True once any turn in this session reported real provider usage. Most
   * agents either always report usage or never do; the interesting case is a
   * session that reported it and then stopped, which means a usage frame went
   * missing rather than the agent not supporting usage at all.
   */
  private hasReportedUsage = false;

  /** One missing-usage warning per session, not one per turn. */
  private loggedMissingUsageWarning = false;

  /**
   * Emit a `context` event from a turn's ACP usage (LT-018). The actual
   * shaping (aggregate math, "is there anything to report") lives in
   * {@link buildAcpContextUsageEvent}; this method only owns the session
   * state (`cumulativeTokens`, the once-per-session missing-usage log) and
   * the `emit`/`logger` side effects.
   *
   * Returns whether the agent reported usable usage for this turn, which the
   * caller records alongside a truncated turn as diagnostic context — it is
   * NOT a gate on that path.
   *
   * Missing usage is escalated here, on its own terms, via
   * {@link classifyMissingUsage}: a session that reported usage and then stops
   * has dropped a frame, and a session that never reports usage still warns
   * once its first substantial turn goes unaccounted for. A short turn from an
   * agent that simply does not support usage stays at one info line, because
   * that is unremarkable and warning about it every session would be noise.
   */
  private publishContextUsageFromTurn(
    usage: AcpPromptUsage | undefined,
    durationMs: number,
  ): boolean {
    const { event, cumulativeTokensAfter, usageKeys } = buildAcpContextUsageEvent(
      usage,
      this.cumulativeTokens,
      ACP_CAPABILITIES.contextWindow,
    );

    if (!event) {
      const missingUsageReason = classifyMissingUsage({
        hasReportedUsage: this.hasReportedUsage,
        durationMs,
      });
      if (missingUsageReason && !this.loggedMissingUsageWarning) {
        this.loggedMissingUsageWarning = true;
        logger.warn('ACP turn reported no token usage where usage was expected', {
          adapter: this.getName(),
          reason: missingUsageReason,
          durationMs,
          profile: this.acpConfig.contextCapabilityProfile ?? 'none',
          usageKeyCount: usageKeys?.length ?? 0,
          cumulativeTokens: safeDiagnosticNumber(this.cumulativeTokens),
        });
        return false;
      }
      if (this.loggedMissingUsage) return false;
      this.loggedMissingUsage = true;
      logger.info('ACP turn reported no token usage; context bar stays empty for this session', {
        profile: this.acpConfig.contextCapabilityProfile ?? 'none',
        usageKeyCount: usageKeys?.length ?? 0,
      });
      return false;
    }

    this.hasReportedUsage = true;
    this.cumulativeTokens = cumulativeTokensAfter;
    // Measured occupancy (usage_update) already drives the meter; the turn
    // aggregate would overwrite it with a summed, overstated figure.
    // LT-1048: usage_update lands before the prompt result, so a measured meter re-reports once the turn total is known.
    if (!this.measuredOccupancy) this.emit('context', event);
    else if (this.lastMeasured) this.emit('context', { ...this.lastMeasured, cumulativeTokens: this.cumulativeTokens });
    return true;
  }

  private async sendRequest<TResult>(method: string, params?: unknown, dispatch?: AdapterInputDispatch, writePhase?: { accepted: boolean }, delivery?: AcpSystemPromptDelivery): Promise<TResult> {
    if (!this.process) {
      throw new Error(`Cannot send ACP request '${method}' before the process is spawned.`);
    }

    const id = String(++this.requestCounter);
    const request: AcpJsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    const line = `${ndjsonSafeStringify(request)}\n`;
    assertAdapterInputCurrent(dispatch);
    dispatch?.beforeProviderDispatch?.();
    assertAdapterInputCurrent(dispatch);

    // Per-method timeout: prompt turns get a loose ceiling; all other RPCs
    // use the default. Without a timeout, a silently dead agent would leave
    // this promise pending forever (root cause of the "Processing…" hang).
    const timeoutMs = method === 'session/prompt'
      ? this.acpConfig.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS
      : this.acpConfig.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    const responsePromise = new Promise<TResult>((resolve, reject) => {
      this.pendingRequests.set(id, {
        method,
        ...(method === 'session/fork' && this.nativeForkInProgress ? { preserveSessionIdentity: true } : {}),
        ...(['session/load', 'session/resume'].includes(method) && isRecord(params) && typeof params['sessionId'] === 'string'
          ? { loadSessionId: params['sessionId'] } : {}),
        ...(method === 'session/set_config_option' && isRecord(params)
          && typeof params['configId'] === 'string' && typeof params['value'] === 'string'
          ? { configOption: { configId: params['configId'], value: params['value'] } } : {}),
        resolve: (value) => resolve(value as TResult),
        reject,
        timer: this.createRequestTimeout(id, method, timeoutMs),
        timeoutMs,
      });
    });

    // The response can reject while the native write callback is still pending.
    void responsePromise.catch(() => undefined);
    if (method === 'session/prompt') {
      this.currentPromptRequestId = id;
      if (this.currentPrompt) this.currentPrompt.leaseMs = timeoutMs;
    }

    try {
      await this.writeAcpLine(line, method, dispatch, writePhase);
      if (method === 'session/prompt' && delivery) {
        const { block: _block, ...diagnostics } = delivery;
        this.emit('system_prompt_delivered', diagnostics);
        logger.info('ACP system prompt delivered', { adapter: this.getName(), chars: delivery.block.length });
        if (delivery.truncated) logger.warn('ACP system prompt excerpted', { adapter: this.getName(), originalChars: delivery.originalChars, deliveredChars: delivery.deliveredChars, omittedHeadings: delivery.omittedHeadings });
      }
    } catch (error) {
      const err = normalizeAcpInputWriteError(error);
      if (method === 'session/prompt' && err.name !== 'AbortError') markAcpInputWriteFailure(err);
      const pending = this.pendingRequests.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(id);
        pending.reject(err);
      }
      if (this.currentPromptRequestId === id) {
        this.currentPromptRequestId = null;
      }
      throw err;
    }
    return responsePromise;
  }

  private createRequestTimeout(
    id: string,
    method: string,
    timeoutMs: number,
  ): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      // Only act if this pending entry is still the live one; resolve()
      // and reject() paths both clear the timer before settling.
      const entry = this.pendingRequests.get(id);
      if (!entry) return;
      this.pendingRequests.delete(id);
      if (this.currentPromptRequestId === id) {
        this.currentPromptRequestId = null;
      }
      const promptInactivityText = method === 'session/prompt'
        ? ' without a session/update'
        : '';
      // Report what was actually outstanding when the lease expired. The old
      // fixed text asserted an orphaned tool call or permission request even
      // when both had completed and the agent had simply gone quiet, which
      // pointed every later investigation at the wrong subsystem.
      const cause = method === 'session/prompt'
        ? describeAcpPromptTimeoutCause(this.classifyCurrentTurnWait())
        : 'The agent never answered this request.';
      const error = new Error(
        `ACP ${method} request timed out after ${timeoutMs}ms${promptInactivityText} (id=${id}). ${cause}`,
      );
      if (method === 'session/prompt') {
        const activeToolTimeoutMs = this.acpConfig.activeToolTimeoutMs ?? DEFAULT_ACTIVE_TOOL_TIMEOUT_MS;
        const delegatedTaskTimeoutMs = this.acpConfig.delegatedTaskTimeoutMs ?? DEFAULT_DELEGATED_TASK_TIMEOUT_MS;
        if (this.delegatedLiveness.describe(activeToolTimeoutMs, delegatedTaskTimeoutMs)) {
          // A child that was still working when the absolute ceiling hit did not go quiet: say so.
          Object.assign(error, this.delegatedLiveness.reachedCeiling(activeToolTimeoutMs, delegatedTaskTimeoutMs)
            ? { delegatedTimeLimit: true }
            : { parentSilent: true });
        }
      }
      logger.warn('ACP request timeout', {
        adapter: this.getName(),
        method,
        id,
        timeoutMs,
        cause: acpTextDiagnostic(cause),
      });
      if (method === 'session/prompt') {
        this.cancelTimedOutPrompt(id, timeoutMs);
      }
      entry.reject(error);
    }, timeoutMs);
    // Let the event loop exit even if this timer is still armed (e.g.,
    // during process shutdown); terminate() also explicitly clears it.
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    return timer;
  }

  /** Attribute the wait to current-turn permissions and observed work only. */
  private classifyCurrentTurnWait(): AcpTurnWait {
    const turnStartedAt = this.currentPrompt?.startedAt ?? null;
    const wait = classifyAcpTurnWait({
      toolCalls: this.toolCalls.values(),
      permissions: selectCurrentTurnPermissions(
        this.pendingPermissionRequests.values(),
        turnStartedAt,
      ),
    });
    return wait.kind === 'tool' ? { ...wait, ...this.delegatedLiveness.describe(
      this.acpConfig.activeToolTimeoutMs ?? DEFAULT_ACTIVE_TOOL_TIMEOUT_MS,
      this.acpConfig.delegatedTaskTimeoutMs ?? DEFAULT_DELEGATED_TASK_TIMEOUT_MS,
    ) } : wait;
  }

  /** Parallel tools settle independently; the generic stuck detector reads this. */
  hasActiveToolCalls(): boolean {
    return this.currentPromptRequestId !== null && hasActiveAcpToolCall(this.toolCalls.values());
  }

  /** ACP owns liveness while its prompt RPC is in flight. */
  hasActiveTurn(): boolean {
    return this.currentPromptRequestId !== null;
  }

  private refreshCurrentPromptTimeout(): void {
    const id = this.currentPromptRequestId;
    if (!id) return;

    const pending = this.pendingRequests.get(id);
    if (!pending || pending.method !== 'session/prompt') return;

    const timeoutMs = this.delegatedLiveness.leaseMs(resolveAcpPromptLeaseMs(
      this.toolCalls.values(),
      pending.timeoutMs,
      this.acpConfig.activeToolTimeoutMs ?? DEFAULT_ACTIVE_TOOL_TIMEOUT_MS,
      this.acpConfig.delegatedTaskTimeoutMs ?? DEFAULT_DELEGATED_TASK_TIMEOUT_MS,
    ), this.acpConfig.activeToolTimeoutMs ?? DEFAULT_ACTIVE_TOOL_TIMEOUT_MS,
      this.acpConfig.delegatedTaskTimeoutMs ?? DEFAULT_DELEGATED_TASK_TIMEOUT_MS);
    clearTimeout(pending.timer);
    if (this.currentPrompt) this.currentPrompt.leaseMs = timeoutMs;
    pending.timer = this.createRequestTimeout(id, pending.method, timeoutMs);
  }

  private cancelTimedOutPrompt(id: string, timeoutMs: number): void {
    // Retire forms synchronously before either cancellation write can yield or fail.
    void this.cancelPendingElicitationRequests(true).catch((error) => {
      logger.debug('ACP elicitation cancellation after prompt timeout failed; continuing recovery', safeAcpProtocolDetails({ error }));
    });
    if (!this.sessionId || !this.process) {
      return;
    }

    void this.sendNotification('session/cancel', { sessionId: this.sessionId })
      .catch((error) => {
        logger.debug('ACP session/cancel after prompt timeout failed; continuing recovery', {
          adapter: this.getName(),
          promptRequestId: id,
          timeoutMs,
          ...safeAcpProtocolDetails({ error }),
        });
      });

    void this.cancelPendingPermissionRequests()
      .catch((error) => {
        logger.debug('ACP permission cancellation after prompt timeout failed; continuing recovery', {
          adapter: this.getName(),
          promptRequestId: id,
          timeoutMs,
          ...safeAcpProtocolDetails({ error }),
        });
      });
  }

  private async sendNotification(method: string, params?: unknown): Promise<void> {
    const notification: AcpJsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    };
    await this.writeAcpLine(`${ndjsonSafeStringify(notification)}\n`, method);
  }

  private async sendResponse(id: AcpJsonRpcId, result: unknown): Promise<void> {
    const response: AcpJsonRpcSuccessResponse = {
      jsonrpc: '2.0',
      id,
      result,
    };
    await this.writeAcpLine(`${ndjsonSafeStringify(response)}\n`, `response:${String(id)}`);
  }

  private async sendErrorResponse(id: AcpJsonRpcId | null, code: number, message: string): Promise<void> {
    const response: AcpJsonRpcErrorResponse = {
      jsonrpc: '2.0',
      id,
      error: { code, message },
    };
    await this.writeAcpLine(`${ndjsonSafeStringify(response)}\n`, `error-response:${String(id)}`);
  }

  private async writeAcpLine(line: string, label: string, dispatch?: AdapterInputDispatch, writePhase?: { accepted: boolean }): Promise<void> {
    if (!this.isRealPipe()) {
      throw new Error(`ACP agent stdin closed before '${label}' could be sent.`);
    }
    assertAdapterInputCurrent(dispatch);
    await this.safeStdinWrite(line, () => { if (writePhase) writePhase.accepted = true; });
  }
}
