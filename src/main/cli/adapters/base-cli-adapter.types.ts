import type { ClaudeModelUsageSnapshot, ModelUsageDelta } from '../../../shared/types/provider-model-usage.types';
import type { ClaudeSelfWakeupEvent } from './claude-cli-self-wakeup';
import type { DegradedReason } from './degraded-output-classifier';
import type { ContextUsage, NativeHelperSummary } from '../../../shared/types/instance.types';
import type { CliAsyncWorkEvent } from './claude-cli-async-work';
import type { InternalInputSource } from '../../../shared/types/input-provenance.types';
import type { ProviderKeyTool } from '../../../shared/types/provider-key.types';
export type { ProviderContextCapabilities } from '@contracts/types/context-evidence';

/**
 * Configuration for CLI adapters
 */
export interface CliAdapterConfig {
  /** CLI executable command/path */
  command: string;
  /** Default arguments for the CLI */
  args?: string[];
  /** Working directory for the CLI process */
  cwd?: string;
  /** Default timeout in milliseconds */
  timeout?: number;
  /** Environment variables */
  env?: Record<string, string>;
  /**
   * Environment variables to DELETE from the child's environment, applied
   * after `env` is layered over the safe base.
   *
   * `env` can only add or overwrite, so it cannot remove a variable the
   * generic secret filter let through. Copilot needs this: its account
   * selection is defeated by ambient GitHub token variables, and
   * `GITHUB_TOKEN_VARNAME` in particular does not match the generic
   * `_TOKEN$` block pattern.
   */
  envRemove?: readonly string[];
  /**
   * A long-lived key the host hands this tool's spawn (Route A of the sign-in plan: Copilot, Cursor), by account. It is
   * read from the host's key source just before each spawn and set after the strip above, so it is the one credential
   * the child sees.
   */
  providerKey?: { tool: ProviderKeyTool; accountId: string };
  /** Maximum retry count on failure */
  maxRetries?: number;
  /** Support session persistence/resumption */
  sessionPersistence?: boolean;
}

/**
 * Capabilities supported by a CLI tool
 */
export interface CliCapabilities {
  /** Real-time output streaming */
  streaming: boolean;
  /** Can execute tools/functions */
  toolUse: boolean;
  /** Can read/write files */
  fileAccess: boolean;
  /** Can run shell commands */
  shellExecution: boolean;
  /** Supports multi-turn conversations */
  multiTurn: boolean;
  /** Can process images */
  vision: boolean;
  /** Can execute code */
  codeExecution: boolean;
  /** Maximum context window (tokens) */
  contextWindow: number;
  /** Supported output formats */
  outputFormats: string[];
}

/**
 * Steer/interrupt capabilities that determine whether the adapter supports
 * resident-session (no-respawn) interrupt and steer operations.
 *
 * - `residentSession` — the process survives across turns; no respawn between messages.
 * - `liveInterrupt`   — can abort a turn without killing the process (via a protocol
 *                       message rather than SIGINT). Requires `residentSession`.
 * - `liveSteer`       — can deliver a new user message into the running process after
 *                       an interrupt without a spawn cycle. Requires `liveInterrupt`.
 *
 * Defaults: all false (one-shot / SIGINT-based model). Adapters override
 * `getAdapterCapabilities()` when they support resident operation.
 */
export interface AdapterCapabilities {
  residentSession: boolean;
  liveInterrupt: boolean;
  liveSteer: boolean;
  /** Whether the provider can start its own turn when background work completes. */
  supportsAsyncWorkAutoResume?: boolean;
  /**
   * Whether the adapter emits `turn_started` for every turn, including one the provider
   * starts itself (a Claude turn after background work ends, a Codex goal turn). Default
   * false. Plan Queue's "land anyway" from a session is refused for a provider that cannot
   * report this (`src/main/instance/input-turn-registry.ts`).
   */
  reportsTurnStarts?: boolean;
}

/**
 * Payload of an adapter's `turn_started` event. `harness-send` means a message Harness sent started
 * the turn; `provider` means the provider started it itself (a Claude turn after background work
 * ends, a Codex goal turn). An adapter that cannot tell must report `provider`.
 */
export interface TurnStartedEvent {
  source: 'harness-send' | 'provider';
}

/**
 * Runtime orchestration capabilities that influence lifecycle behavior.
 */
export interface AdapterRuntimeCapabilities {
  /** Supports native session resume across adapter spawns */
  supportsResume: boolean;
  /** Supports forking a resumed session into a new session ID */
  supportsForkSession: boolean;
  /**
   * Adapter exposes a programmatic `compactContext()` hook the orchestrator
   * can call to actively trigger a real compaction (e.g. Codex app-server's
   * `thread/compact/start` JSON-RPC call). Adapters MUST implement
   * `compactContext()` when this is true; otherwise the orchestrator has no
   * way to actually compact and will fall through to restart-with-summary.
   *
   * NOTE: this flag is **only** about the existence of a callable hook. It is
   * NOT a statement about whether the adapter auto-compacts on its own — that
   * is `selfManagedAutoCompaction` below.
   */
  supportsNativeCompaction: boolean;
  /** Supports interactive permission/input-required prompts */
  supportsPermissionPrompts: boolean;
  /** Supports defer-based permission flow via PreToolUse hooks (Claude CLI 2.1.90+) */
  supportsDeferPermission: boolean;
  /**
   * Adapter manages its own context-pressure compaction internally — it will
   * compact at the model/CLI's own threshold and surface that on the output
   * stream (e.g. Claude CLI's headless `--input-format stream-json` mode
   * auto-compacts at the model's internal threshold; Codex app-server emits
   * a `contextCompaction` item). This flag gates Harness-side extras such as
   * the 80% delegation-guidance message and the renderer's context banner.
   * The shared safety policy reads `ProviderContextCapabilities` instead;
   * `providerAutoCompaction: 'inline'` is what suspends its occupancy actions.
   *
   * Default: false (orchestrator drives compaction).
   */
  selfManagedAutoCompaction?: boolean;
}

/**
 * Provenance of one `sendInput` turn (LT-657). Adapters with a non-user channel
 * (Codex app-server developer items) use it; the rest receive the text already
 * wrapped in the Harness envelope.
 */
export interface AdapterInputOptions {
  internalSource?: InternalInputSource;
  /** In-process admission controls; never include these in message metadata or RPC params. */
  dispatch?: AdapterInputDispatch;
}

export type AdapterInputRetryReason = 'context-overflow' | 'unsupported-attachments';

export interface AdapterInputDispatch {
  signal?: AbortSignal;
  autoContinuation?: boolean;
  beforeProviderDispatch?: () => void;
  /** The provider acknowledged this input natively; an adapter whose send resolves only after the turn calls it at that point. */
  inputAccepted?: () => void;
  /** Revalidate the committed request before subsequent input RPCs. */
  assertCurrent?: () => void;
  /** Originating logical lifetime, captured before the original send can fail or be superseded. */
  isRecoveryCurrent?: () => boolean;
  /** Caller ownership without the old adapter/session fence, for intentional overflow replacement. */
  assertLogicalCurrent?: (reason: AdapterInputRetryReason) => void;
  /** Narrow original-request recovery scope; remains in-process and preserves cancellation. */
  runInputRetry?: (reason: AdapterInputRetryReason, work: () => Promise<void>) => Promise<void>;
}

/**
 * Message to send to a CLI
 */
export interface CliMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: CliAttachment[];
  metadata?: Record<string, unknown>;
}

/**
 * Attachment for CLI messages
 */
export interface CliAttachment {
  type: 'file' | 'image' | 'code';
  path?: string;
  content?: string;
  mimeType?: string;
  name?: string;
}

/**
 * Response from a CLI
 */
export interface CliResponse {
  id: string;
  content: string;
  role: 'assistant';
  toolCalls?: CliToolCall[];
  usage?: CliUsage;
  metadata?: Record<string, unknown>;
  /** Original CLI output for debugging */
  raw?: unknown;
  /**
   * Set by the adapter-layer degraded-output classifier (A3) when
   * `detectDegradedAdapterOutput` is enabled in settings. Absent when the
   * classifier is off (default) or when no degraded signal was detected.
   * Callers (coordinators, loop supervisors) may use this tag to trigger
   * retries or emit diagnostic events — but the presence of a tag alone does
   * NOT mean the response should be discarded.
   */
  degradedReason?: DegradedReason;
}

/**
 * Tool call made by a CLI
 */
export interface CliToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  result?: string;
}

/**
 * Usage statistics from a CLI
 */
export interface CliUsage {
  /** Raw Claude session total; never a per-turn charge until settlement. */
  providerSessionTotalUsd?: number;
  /** Native cumulative per-model counters, including subagents. */
  providerModelUsage?: ClaudeModelUsageSnapshot;
  /** Settled per-turn differences for model-level attribution. */
  byModel?: ModelUsageDelta[];
  inputTokens?: number;
  outputTokens?: number;
  /**
   * Prompt tokens served from the provider's cache on this turn. Billed at a
   * reduced rate (≈10% of the input rate for Anthropic). Kept separate from
   * `inputTokens` so cost accounting can price the cached portion correctly.
   */
  cacheReadTokens?: number;
  /**
   * Prompt tokens written to the provider's cache on this turn. Billed at (or
   * above) the input rate. Kept separate from `inputTokens` for accurate cost.
   */
  cacheWriteTokens?: number;
  /**
   * Hidden reasoning/thinking tokens reported separately by providers. These
   * are generated output-side tokens and are billed at the output rate.
   */
  reasoningTokens?: number;
  totalTokens?: number;
  cost?: number;
  duration?: number;
  /**
   * True when the token counts above are a heuristic estimate (e.g.
   * {@link estimateTokens} applied to prompt/response text) rather than a
   * provider-reported measurement. Absent/false means measured. Set this
   * whenever a call site fabricates usage instead of receiving it from the
   * CLI/provider — every downstream cost consumer (CostEntry, the cost page,
   * exports) must keep this flag distinguishable rather than blending an
   * estimate into a number that reads as measured (LT-100).
   */
  isEstimated?: boolean;
}

/**
 * B9 — How an adapter is actually talking to its underlying CLI/agent right now.
 * This is a *runtime* fact (decided at spawn, and for some adapters revised on a
 * fallback), distinct from the static capability probe in the Doctor.
 *
 *  - `app-server`       persistent JSON-RPC app-server (Codex `codex app-server`)
 *  - `acp`              persistent JSON-RPC over stdio, Agent Client Protocol
 *                       (Copilot / Cursor via `--acp --stdio`)
 *  - `subprocess-stream` long-lived child process with piped stdio streaming
 *                       (Claude / Gemini headless stream mode) — the default
 *  - `subprocess-exec`  one child process spawned per message (Codex `exec`
 *                       fallback when app-server is unavailable)
 *  - `http`             no local process; REST calls to a server (Ollama)
 *  - `remote`           delegated to a worker node, which owns the real spawn
 *  - `unknown`          not yet spawned / indeterminate
 */
export type CliSpawnMode =
  | 'app-server'
  | 'acp'
  | 'subprocess-stream'
  | 'subprocess-exec'
  | 'http'
  | 'remote'
  | 'unknown';

/**
 * WS4 (loop-convergence plan) — one truthful adapter-level context occupancy
 * observation. `known` requires a CURRENT numerator (what sits in the window
 * right now) and a positive provider-reported or model-resolved window as the
 * denominator. Anything the adapter cannot prove is `unknown` with a reason:
 *  - `not-reported`   no per-turn/session occupancy sample has arrived yet
 *  - `aggregate-only` the mode only exposes cumulative token totals, which
 *                     cannot prove occupancy (e.g. Codex `exec`)
 *  - `invalid-sample` a sample exists but its values are unusable
 * Consumers (loop context discipline) must never substitute aggregate token
 * totals for an unknown observation — aggregates are cost/diagnostics only.
 */
export type ContextUsageObservation =
  | { status: 'known'; used: number; total: number; source: 'provider-turn' | 'provider-session'; conversationTokens?: number; systemTokens?: number; toolDefinitionsTokens?: number; windowTrusted?: boolean }
  | { status: 'unknown'; reason: 'not-reported' | 'aggregate-only' | 'invalid-sample' };

/**
 * B9 — Emitted when an adapter's spawn mode is first established or changes at
 * runtime. The canonical case is Codex silently degrading from `app-server` to
 * `subprocess-exec` when app-server init fails — previously invisible, now a
 * first-class signal the instance layer can surface to the operator.
 */
export interface SpawnModeChange {
  mode: CliSpawnMode;
  /** Previous mode, if this is a runtime transition rather than the initial set. */
  previous?: CliSpawnMode;
  /** Human-readable reason, e.g. the app-server init failure message. */
  reason?: string;
  /** True when this represents a degradation from a preferred mode (e.g. fallback). */
  degraded?: boolean;
}

/**
 * Status of a CLI tool
 */
export interface CliStatus {
  available: boolean;
  version?: string;
  path?: string;
  authenticated?: boolean;
  error?: string;
  /** Adapter-specific metadata (e.g., { appServerAvailable: boolean } for Codex). */
  metadata?: Record<string, unknown>;
}

export interface TurnInterruptCompletion {
  status: 'accepted' | 'interrupted' | 'completed' | 'cancelled' | 'rejected' | 'unknown';
  turnId?: string;
  reason?: string;
}

export interface InterruptResult {
  status: 'accepted' | 'rejected' | 'already-idle' | 'no-active-turn' | 'unsupported' | 'escalated';
  turnId?: string;
  reason?: string;
  completion?: Promise<TurnInterruptCompletion>;
}

export interface ResumeAttemptResult {
  source: 'native' | 'running-adopted' | 'jsonl-scan' | 'fresh-fallback' | 'replay' | 'none';
  confirmed: boolean;
  requestedSessionId?: string;
  actualSessionId?: string;
  /**
   * True when the attempt was a `--fork-session` resume. A fork resumes FROM
   * `requestedSessionId` and the CLI mints a NEW id for the forked branch, so
   * `actualSessionId !== requestedSessionId` is the success shape, not a
   * wrong-session failure. Consumers must not treat the mismatch as proof of
   * failure when this is set (LT-008).
   */
  forked?: boolean;
  requestedCursor?: unknown;
  actualCursor?: unknown;
  restoredTurnCount?: number;
  restoredMessageIds?: string[];
  reason?: string;
}

/**
 * One serializable read of provider-owned runtime identity and lifecycle state.
 * Consumers must prefer this over calling independent adapter getters, which
 * can otherwise observe different native threads during recovery or compaction.
 */
export interface ProviderRuntimeSnapshot {
  revision: number;
  capturedAt: number;
  providerSessionId: string | null;
  nativeThreadId?: string | null;
  activeTurnId?: string | null;
  connectionPhase?: string;
  turnPhase?: string;
  resumeCursor?: unknown | null;
  resumeProof?: ResumeAttemptResult | null;
}

/**
 * Events emitted by CLI adapters
 */
export type CliEvent =
  | 'output'      // Streaming content
  | 'tool_use'    // Tool invocation
  | 'tool_result' // Tool response
  | 'status'      // Status update
  | 'context'     // Context/token usage update
  | 'error'       // Error occurred
  | 'complete'    // Response finished
  | 'usage'       // Partial usage without successful response completion
  | 'exit'        // Process exited
  | 'spawned'     // Process spawned
  | 'spawn_mode'  // B9: spawn mode established or changed at runtime
  | 'self_wakeup'
  | 'async_work' // Provider-owned background task lifecycle
  | 'native_helpers'; // Foreground and background native agents; no shell jobs

/**
 * Event handler types for CLI adapters
 */
export interface CliAdapterEvents {
  'output': (content: string) => void;
  'tool_use': (toolCall: CliToolCall) => void;
  'tool_result': (toolCall: CliToolCall) => void;
  'status': (status: string) => void;
  'context': (usage: ContextUsage) => void;
  'error': (error: Error | string) => void;
  'complete': (response: CliResponse) => void;
  'usage': (usage: CliUsage) => void;
  'exit': (code: number | null, signal: string | null) => void;
  'spawned': (pid: number) => void;
  'spawn_mode': (change: SpawnModeChange) => void;
  'self_wakeup': (event: ClaudeSelfWakeupEvent) => void;
  'async_work': (event: CliAsyncWorkEvent) => void;
  'native_helpers': (summary: NativeHelperSummary) => void;
}
