/**
 * Codex App-Server Protocol Types
 *
 * JSON-RPC 2.0 types for the `codex app-server` persistent server protocol.
 * Derived from the codex-plugin-cc reference implementation.
 *
 * The app-server communicates over JSONL (newline-delimited JSON) via stdio
 * pipes or Unix sockets, using a turn-based execution model with streaming
 * notifications.
 */

// ─── JSON-RPC Base Types ────────────────────────────────────────────────────

export interface JsonRpcRequest {
  id: number | string;
  method: string;
  params: Record<string, unknown>;
}

export interface JsonRpcResponse {
  id: number;
  result?: unknown;
  error?: JsonRpcError;
}

export interface JsonRpcNotification {
  method: string;
  params: Record<string, unknown>;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

// ─── Initialize ─────────────────────────────────────────────────────────────

export interface ClientInfo {
  title: string;
  name: string;
  version: string;
}

export interface InitializeCapabilities {
  experimentalApi: boolean;
  /** Advertise support for OpenAI's extended MCP form elicitation envelope. */
  mcpServerOpenaiFormElicitation?: boolean;
  /** Notification methods the client does NOT want to receive. */
  optOutNotificationMethods: string[];
}

export interface InitializeParams {
  clientInfo: ClientInfo;
  capabilities: InitializeCapabilities;
}

export interface InitializeResponse {
  serverInfo?: {
    name?: string;
    version?: string;
  };
}

// ─── Thread Management ──────────────────────────────────────────────────────

export type CodexApprovalPolicy = 'never' | 'unless-allow-listed' | 'always';
export type CodexAskForApproval = 'untrusted' | 'on-failure' | 'on-request' | 'never' | { granular: Record<string, boolean> };
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export type CodexSandboxPolicy =
  | { type: 'dangerFullAccess' }
  | { type: 'readOnly'; networkAccess: boolean }
  | { type: 'workspaceWrite'; writableRoots: string[]; networkAccess: boolean; excludeTmpdirEnvVar: boolean; excludeSlashTmp: boolean }
  | { type: 'externalSandbox'; networkAccess: unknown };
export type CodexReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export type SortDirection = 'asc' | 'desc';
export type ThreadSortKey = 'created_at' | 'updated_at';
export type ThreadSourceKind =
  | 'cli'
  | 'vscode'
  | 'exec'
  | 'appServer'
  | 'subAgent'
  | 'subAgentReview'
  | 'subAgentCompact'
  | 'subAgentThreadSpawn'
  | 'subAgentOther'
  | 'unknown';
export type SessionSource = ThreadSourceKind | { custom: string } | { subAgent: unknown };
export type ThreadStatus = 'running' | 'ready' | 'idle' | 'failed' | 'closed' | 'archived' | string;

export interface ThreadStartParams {
  cwd?: string | null;
  model?: string | null;
  modelProvider?: string | null;
  serviceTier?: string | null;
  approvalPolicy?: CodexApprovalPolicy | CodexAskForApproval | null;
  approvalsReviewer?: 'user';
  sandbox?: CodexSandboxMode;
  serviceName?: string;
  baseInstructions?: string | null;
  developerInstructions?: string | null;
  personality?: string | null;
  ephemeral?: boolean;
  experimentalRawEvents?: boolean;
  sessionStartSource?: string | null;
  config?: Record<string, unknown> | null;
}

export interface ThreadStartResponse {
  threadId: string;
  serviceTier?: string | null;
  thread?: ThreadInfo;
}

export interface ThreadResumeParams {
  config?: Record<string, unknown> | null;
  threadId: string;
  cwd?: string | null;
  model?: string | null;
  approvalPolicy?: CodexApprovalPolicy | CodexAskForApproval | null;
  approvalsReviewer?: 'user';
  sandbox?: CodexSandboxMode;
  /** Resume thread identity without hydrating historical turns into the response. */
  excludeTurns?: boolean;
}

export interface ThreadResumeResponse {
  threadId: string;
  serviceTier?: string | null;
  thread?: ThreadInfo;
}

export interface ThreadSetNameParams {
  threadId: string;
  name: string;
}

export interface ThreadSetNameResponse {
  /** Older app-server builds returned this compatibility flag. */
  success?: boolean;
}

export interface ThreadListParams {
  cursor?: string | null;
  limit?: number;
  sortKey?: ThreadSortKey | null;
  sortDirection?: SortDirection | null;
  modelProviders?: string[] | null;
  sourceKinds?: ThreadSourceKind[] | null;
  archived?: boolean | null;
  cwd?: string | string[] | null;
  useStateDbOnly?: boolean;
  searchTerm?: string | null;
}

export interface ThreadListResponse {
  data: ThreadInfo[];
  nextCursor: string | null;
  backwardsCursor: string | null;
}

export interface ThreadInfo {
  id: string;
  forkedFromId?: string | null;
  preview?: string;
  ephemeral?: boolean;
  modelProvider?: string;
  createdAt?: number | string;
  updatedAt?: number | string;
  status?: ThreadStatus;
  path?: string | null;
  cwd?: string;
  cliVersion?: string;
  source?: SessionSource;
  agentNickname?: string | null;
  agentRole?: string | null;
  gitInfo?: Record<string, unknown> | null;
  name?: string | null;
  turns?: Turn[];
  [key: string]: unknown;
}

export interface ThreadReadParams {
  threadId: string;
  includeTurns: boolean;
}

export interface ThreadReadResponse {
  thread: ThreadInfo;
}

export interface ThreadTurnsListParams {
  threadId: string;
  cursor?: string | null;
  limit?: number | null;
  sortDirection?: SortDirection | null;
}

export interface ThreadTurnsListResponse {
  data: Turn[];
  nextCursor: string | null;
  backwardsCursor: string | null;
}

// ─── Thread Compaction ──────────────────────────────────────────────────────

export interface ThreadCompactStartParams {
  threadId: string;
}

export interface ThreadCompactStartResponse {
  /** Older app-server builds returned this compatibility flag. */
  success?: boolean;
}

// ─── Turn Management ────────────────────────────────────────────────────────

export interface TextUserInput {
  type: 'text';
  text: string;
  text_elements: unknown[];
}

export interface ImageUserInput {
  type: 'image';
  url: string;
}

export interface LocalImageUserInput {
  type: 'localImage';
  path: string;
}

export interface SkillUserInput {
  type: 'skill';
  name: string;
  path: string;
}

export interface MentionUserInput {
  type: 'mention';
  name: string;
  path: string;
}

export type UserInput =
  | TextUserInput
  | ImageUserInput
  | LocalImageUserInput
  | SkillUserInput
  | MentionUserInput;

export interface TurnStartParams {
  threadId: string;
  input: UserInput[];
  cwd?: string | null;
  approvalPolicy?: CodexApprovalPolicy | CodexAskForApproval | null;
  approvalsReviewer?: unknown;
  sandboxPolicy?: CodexSandboxPolicy | null;
  model?: string | null;
  serviceTier?: string | null;
  /** JSON Schema for structured output. */
  outputSchema?: Record<string, unknown>;
  /** Generated turn-level reasoning field. */
  effort?: CodexReasoningEffort | null;
  summary?: unknown;
  personality?: string | null;
}

export interface TurnStartResponse {
  turn?: Turn;
  threadId?: string;
}

export interface TurnInterruptParams {
  threadId: string;
  turnId: string;
}

export interface TurnInterruptResponse {
  /** Older app-server builds returned this compatibility flag. */
  success?: boolean;
}

export interface TurnSteerParams {
  threadId: string;
  expectedTurnId: string;
  input: UserInput[];
  clientUserMessageId?: string | null;
}

export interface TurnSteerResponse {
  turnId?: string;
}

// ─── Thread Goals ───────────────────────────────────────────────────────────

/**
 * A thread goal set by the model's `create_goal` tool. While one is `active`,
 * Codex starts a continuation turn itself whenever the thread goes idle.
 */
export type ThreadGoalStatus = 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';

export interface ThreadGoal {
  threadId: string;
  objective: string;
  status: ThreadGoalStatus;
}

/**
 * A raw Responses API message appended to the thread's model-visible history
 * by `thread/inject_items`. Harness uses the `developer` role so its own
 * instructions are never recorded as a user message (LT-657).
 */
export interface InjectedDeveloperMessageItem {
  type: 'message';
  role: 'developer';
  content: { type: 'input_text'; text: string }[];
}

export interface ThreadInjectItemsParams {
  threadId: string;
  items: InjectedDeveloperMessageItem[];
}

export type ThreadInjectItemsResponse = Record<string, never>;

export interface Turn {
  id: string;
  status: 'inProgress' | 'completed' | 'interrupted' | 'failed' | string;
  items?: ThreadItem[];
  error?: unknown;
  usage?: TurnUsage;
  startedAt?: number | null;
  completedAt?: number | null;
  durationMs?: number | null;
}

export interface TurnUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

// ─── Review ─────────────────────────────────────────────────────────────────

export interface ReviewTarget {
  uncommittedChanges?: boolean;
  baseBranch?: string;
}

export interface ReviewStartParams {
  threadId: string;
  target: ReviewTarget;
  outputSchema?: Record<string, unknown>;
}

export interface ReviewStartResponse {
  turn?: Turn;
}

// ─── Model Catalog ─────────────────────────────────────────────────────────

export interface ModelListParams {
  cursor?: string | null;
  includeHidden?: boolean | null;
  limit?: number | null;
}

export type ModelListInputModality = 'text' | 'image';

export interface ModelListReasoningEffortOption {
  description: string;
  reasoningEffort: string;
}

export interface ModelListServiceTier {
  description: string;
  id: string;
  name: string;
}

export interface ModelListModel {
  additionalSpeedTiers?: string[];
  defaultReasoningEffort: string;
  defaultServiceTier?: string | null;
  description: string;
  displayName: string;
  hidden: boolean;
  id: string;
  inputModalities?: ModelListInputModality[];
  isDefault: boolean;
  model: string;
  serviceTiers?: ModelListServiceTier[];
  supportedReasoningEfforts: ModelListReasoningEffortOption[];
  supportsPersonality?: boolean;
  upgrade?: string | null;
  upgradeInfo?: {
    migrationMarkdown?: string | null;
    model: string;
    modelLink?: string | null;
    upgradeCopy?: string | null;
  } | null;
}

export interface ModelListResponse {
  data: ModelListModel[];
  nextCursor?: string | null;
}

// ─── Thread Items (from Notifications) ──────────────────────────────────────

export interface ThreadItem {
  id?: string;
  type: string;
  // Command execution fields
  command?: string;
  aggregated_output?: string;
  aggregatedOutput?: string | null;
  exit_code?: number;
  exitCode?: number | null;
  status?: string;
  // Agent message fields
  text?: string;
  message?: { content?: string; role?: string };
  content?: string;
  phase?: string;
  /** `"async"` marks a `request_user_input_async` question; see `isAsyncDeliveryAgentMessage`. */
  delivery?: string | null;
  questions?: { title: string; options?: string[] | null }[] | null;
  // File change fields
  path?: string;
  changeType?: string;
  changes?: { path?: string }[];
  description?: string;
  // Tool call fields
  toolId?: string;
  toolName?: string;
  input?: unknown;
  output?: unknown;
  // Collaboration / subagent fields
  tool?: string;
  receiverThreadIds?: string[];
  senderThreadId?: string;
  prompt?: string | null;
  model?: string | null;
  reasoningEffort?: CodexReasoningEffort | null;
  agentsStates?: Record<string, unknown>;
  // Review mode fields
  review?: string;
  // MCP tool call fields
  server?: string;
  // Web search fields
  query?: string;
  // Reasoning fields
  summary?: unknown;
  summaryText?: string;
  // Generated 0.128.x escape hatch for version-specific item fields.
  [key: string]: unknown;
}

// ─── Notification Types ─────────────────────────────────────────────────────

export type AppServerNotification = JsonRpcNotification & {
  method: AppServerNotificationMethod;
  params: Record<string, unknown>;
};

export type AppServerNotificationMethod =
  | 'thread/started'
  | 'thread/name/updated'
  | 'thread/tokenUsage/updated'
  | 'thread/compacted'
  | 'turn/started'
  | 'turn/completed'
  | 'turn/plan/updated'
  | 'item/started'
  | 'item/completed'
  | 'item/agentMessage/delta'
  | 'item/reasoning/summaryTextDelta'
  | 'item/reasoning/summaryPartAdded'
  | 'item/reasoning/textDelta'
  | 'serverRequest/resolved'
  | 'account/rateLimits/updated'
  | 'mcpServer/startupStatus/updated'
  | 'thread/goal/updated'
  | 'thread/goal/cleared'
  | 'error';

// ─── Method Map (for typed request/response) ────────────────────────────────

export interface AppServerMethodMap {
  'initialize': { params: InitializeParams; result: InitializeResponse };
  'thread/start': { params: ThreadStartParams; result: ThreadStartResponse };
  'thread/resume': { params: ThreadResumeParams; result: ThreadResumeResponse };
  'thread/name/set': { params: ThreadSetNameParams; result: ThreadSetNameResponse };
  'thread/list': { params: ThreadListParams; result: ThreadListResponse };
  'thread/read': { params: ThreadReadParams; result: ThreadReadResponse };
  'thread/turns/list': { params: ThreadTurnsListParams; result: ThreadTurnsListResponse };
  'thread/backgroundTerminals/list': { params: { threadId: string; cursor?: string | null; limit?: number }; result: { data: { itemId: string; processId: string; command: string; cwd: string }[]; nextCursor?: string | null } };
  'thread/compact/start': { params: ThreadCompactStartParams; result: ThreadCompactStartResponse };
  'review/start': { params: ReviewStartParams; result: ReviewStartResponse };
  'model/list': { params: ModelListParams; result: ModelListResponse };
  'turn/start': { params: TurnStartParams; result: TurnStartResponse };
  'turn/steer': { params: TurnSteerParams; result: TurnSteerResponse };
  'thread/inject_items': { params: ThreadInjectItemsParams; result: ThreadInjectItemsResponse };
  'turn/interrupt': { params: TurnInterruptParams; result: TurnInterruptResponse };
  'thread/goal/get': { params: { threadId: string }; result: { goal: ThreadGoal | null } };
  'thread/goal/set': { params: { threadId: string; status?: ThreadGoalStatus }; result: { goal: ThreadGoal } };
  /** Identity for the signed-in account. Parsed with `parseCodexAccountRead`. */
  'account/read': { params: { refreshToken?: boolean }; result: unknown };
  /** Current rate-limit windows. Parsed with `parseCodexAccountRateLimitsRead`. */
  'account/rateLimits/read': { params: Record<string, never> | undefined; result: unknown };
  /** Codex 0.163.0+: `threadUsage` carries Codex's own credit estimate for one thread (null without a billing route). */
  'account/usage/read': { params: { threadId?: string | null } | null | undefined; result: unknown };
}

export type AppServerMethod = keyof AppServerMethodMap;
export type AppServerRequestParams<M extends AppServerMethod> = AppServerMethodMap[M]['params'];
export type AppServerResponseResult<M extends AppServerMethod> = AppServerMethodMap[M]['result'];

export type AppServerNotificationHandler = (message: AppServerNotification) => void;
export type AppServerServerRequestHandler = (
  request: JsonRpcRequest,
) => Promise<unknown | undefined> | unknown | undefined;

// ─── Turn Capture State ─────────────────────────────────────────────────────

/** Progress phase for UI feedback during turn execution. */
export type TurnPhase =
  | 'starting'
  | 'running'
  | 'verifying'
  | 'editing'
  | 'investigating'
  | 'reviewing'
  | 'finalizing'
  | 'failed';

/**
 * Codex tags every agent message with the channel it was written for.
 * `commentary` is the running preamble the base prompt requires at least every
 * 60 s during a turn; `final_answer` is the self-contained turn result. The
 * field is optional because older app-server builds omit it — treat an absent
 * phase as a final answer so nothing is ever demoted by accident.
 */
export type CodexMessagePhase = 'commentary' | 'final_answer';

/**
 * Narrow a raw `item.phase` string to a known message phase. Anything absent or
 * unrecognised returns null, which every caller treats as "final answer" — the
 * pre-existing behaviour, so an unknown phase never hides a message.
 */
export function toCodexMessagePhase(phase: unknown): CodexMessagePhase | null {
  return phase === 'commentary' || phase === 'final_answer' ? phase : null;
}

/**
 * Codex's `request_user_input_async` tool surfaces its question as an agent
 * message tagged `phase: "final_answer"` and `delivery: "async"`, then returns
 * `{"accepted":true}` and the model keeps working in the same turn. Such a
 * message is a question for the user, never the end of the turn.
 */
export function isAsyncDeliveryAgentMessage(item: ThreadItem): boolean {
  return item.delivery === 'async';
}

/**
 * Accepted steered input means Codex may still answer after its final answer, so
 * only its own `turn/completed` may end the turn; cancel any inferred completion.
 */
export function markSteeredInputAccepted(state: TurnCaptureState): void {
  state.steeredInputAccepted = true;
  if (state.completionTimer) clearTimeout(state.completionTimer);
  state.completionTimer = null;
}

/** One in-flight streamed assistant message, keyed by Codex item id. */
export interface StreamingAgentMessage {
  outputId: string;
  content: string;
  deltaSeen: boolean;
  /** Resolved from `item/completed`; unknown while deltas are still arriving. */
  phase?: CodexMessagePhase;
}

export interface TurnProgressUpdate {
  message: string;
  phase: TurnPhase | null;
  threadId?: string | null;
  turnId?: string | null;
}

export type ProgressReporter = (update: string | TurnProgressUpdate) => void;

/**
 * Accumulates state from streaming notifications during a single turn.
 * Modeled after the codex-plugin-cc `TurnCaptureState` pattern.
 */
export interface TurnCaptureState {
  /** Root thread ID for this turn. */
  threadId: string;
  /** All thread IDs observed (root + subagents). */
  threadIds: Set<string>;
  /** Maps thread ID → active turn ID for that thread. */
  threadTurnIds: Map<string, string>;
  /** Maps thread ID → human-readable label. */
  threadLabels: Map<string, string>;
  /** The root-level turn ID (set once `turn/started` fires). */
  turnId: string | null;
  /** Notifications received before turnId was known. */
  bufferedNotifications: AppServerNotification[];
  /** Resolves when the turn completes. */
  completion: Promise<TurnCaptureState>;
  resolveCompletion: (state: TurnCaptureState) => void;
  rejectCompletion: (error: unknown) => void;
  /** The final Turn object from turn/completed. */
  finalTurn: Turn | null;
  /** Whether the turn has completed. */
  completed: boolean;
  /** Whether we've seen a final-answer-phase agent message. */
  finalAnswerSeen: boolean;
  /** A turn/steer was accepted, so inferred completion must not close the capture. */
  steeredInputAccepted: boolean;
  /** Pending collaboration tool calls (subagent spawning). */
  pendingCollaborations: Set<string>;
  /** Active turns in subagent threads. */
  activeSubagentTurns: Set<string>;
  /** Timer for inferred completion after final answer + subagent drain. */
  completionTimer: ReturnType<typeof setTimeout> | null;
  /** Last agent message text. */
  lastAgentMessage: string;
  /** Review text captured from exitedReviewMode items. */
  reviewText: string;
  /** Reasoning summary parts (deduplicated). */
  reasoningSummary: string[];
  /** Error captured during the turn. */
  error: unknown;
  /** All agent messages with lifecycle/phase metadata. */
  messages: { lifecycle: string; phase: string | null; text: string }[];
  /** Streaming assistant messages keyed by Codex item id. */
  streamingAgentMessages: Map<string, StreamingAgentMessage>;
  /** Output id used for the final root assistant message, if streamed. */
  finalAgentOutputId: string | null;
  /** File changes from item/completed notifications. */
  fileChanges: ThreadItem[];
  /** Command executions from item/completed notifications. */
  commandExecutions: ThreadItem[];
  /** Progress callback. */
  onProgress: ProgressReporter | null;
}

// ─── Client Options ─────────────────────────────────────────────────────────

export interface CodexAppServerClientOptions {
  env?: NodeJS.ProcessEnv;
  clientInfo?: ClientInfo;
  capabilities?: InitializeCapabilities;
  brokerEndpoint?: string;
  disableBroker?: boolean;
  /** `-c key=value` overrides for an isolated spawn (never sent to a broker). */
  configOverrides?: readonly string[];
  /** `false` spawns the isolated app-server outside the macOS signal fence. */
  signalFence?: boolean;
}

// ─── Constants ──────────────────────────────────────────────────────────────

/** Env var pointing to a running broker endpoint. */
export const BROKER_ENDPOINT_ENV = 'CODEX_COMPANION_APP_SERVER_ENDPOINT';

/** JSON-RPC error code when the broker is processing another stream. */
export const BROKER_BUSY_RPC_CODE = -32001;

/** Methods that claim the streaming session on the broker. */
export const STREAMING_METHODS = new Set([
  'turn/start',
  'review/start',
  'thread/compact/start',
]);

/**
 * Notification methods we opt out of to simplify processing.
 *
 * Keep assistant message deltas enabled so the UI can stream visible Codex
 * responses instead of waiting for the final item/completed event.
 */
export const DEFAULT_OPT_OUT_NOTIFICATIONS = [
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/reasoning/textDelta',
];

/** Service name identifying the orchestrator to the Codex server. */
export const SERVICE_NAME = 'ai-orchestrator';

/** Prefix for persistent task thread names. */
export const TASK_THREAD_PREFIX = 'Harness Task';
