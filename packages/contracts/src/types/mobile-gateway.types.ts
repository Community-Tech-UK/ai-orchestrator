/**
 * Dependency-free wire contract shared by the desktop Mobile Gateway and the
 * standalone phone app. Keep host-only persistence/settings types out of this
 * module so either application can compile it without importing the other.
 */

export type * from './mobile-gateway-approvals.types';
export type * from './mobile-gateway-projects.types';

export const MOBILE_ATTENTION_LEVELS = [
  'blocked',
  'failed',
  'review',
  'waiting',
  'working',
  'idle',
] as const;

export type MobileAttentionLevel = (typeof MOBILE_ATTENTION_LEVELS)[number];

export type MobileReasoningEffort =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultra'
  | 'workflow';

/** Request body for POST /pair. */
export interface MobilePairRequest {
  pairingToken: string;
  label?: string;
}

/** Response from POST /pair. */
export interface MobilePairResponse {
  deviceId: string;
  token: string;
  expiresAt: number;
  hostName: string;
}

/** A single instance/agent as the phone sees it. */
export interface MobileInstanceDto {
  id: string;
  displayName: string;
  status: string;
  attentionLevel: MobileAttentionLevel;
  provider: string;
  model?: string;
  workingDirectory: string;
  projectName: string;
  createdAt: number;
  lastActivity: number;
  parentId?: string;
  historyThreadId?: string;
  /** Current session setting, excluding any pending change. */
  autoApprove?: boolean;
  pendingApprovalCount: number;
  hasUnreadCompletion: boolean;
  isLooping?: boolean;
  /** What the session waits for when `status` alone does not say, in the desktop's words. Absent from older hosts. */
  waiting?: { needsYou: boolean; label: string; tone: string; line: string; since?: number };
  contextPercentage?: number;
  queuedMessages?: MobileQueuedMessageDto[];
}

export interface MobileQueuedMessageDto {
  id: string;
  message: string;
  hasAttachments: boolean;
  enqueuedAt: number;
  attempts: number;
  error?: string;
}

export interface MobileModelDto {
  id: string;
  name: string;
  tier: 'fast' | 'balanced' | 'powerful';
  pinned?: boolean;
  family?: string;
}

export type MobileModelCatalog = Record<string, MobileModelDto[]>;

export interface MobileSessionPlan {
  provider: string;
  providerLabel: string;
  model: string | null;
  modelLabel: string | null;
  reasoningEffort: MobileReasoningEffort | null;
  reasoningEffortLabel: string | null;
  /**
   * Claude, Codex or MiMo accounts the person can pick for this session.
   * Absent when fewer than two can be chosen, and from hosts that predate it.
   */
  account?: MobileSessionAccountPlan;
}

export interface MobileSessionAccountOption {
  id: string;
  label: string;
}

export interface MobileSessionAccountPlan {
  /** Accounts in the host's priority order. */
  options: MobileSessionAccountOption[];
  /** "ClaudeSUAS · chosen automatically", or why no account can be used. */
  summary: string;
}

export interface MobileProjectDto {
  key: string;
  path: string;
  name: string;
  sessionCount: number;
  busyCount: number;
  pendingApprovalCount: number;
  needsAttentionCount: number;
  lastActivity: number;
}

/** A transcript message as the phone renders it (a subset of OutputMessage). */
export interface MobileMessageDto {
  id: string;
  timestamp: number;
  type: 'assistant' | 'user' | 'system' | 'tool_use' | 'tool_result' | 'error';
  content: string;
  metadata?: Record<string, unknown>;
  hasAttachments?: boolean;
  /** 0-based buffer index used as a resume cursor for `?fromSeq=N` replay. */
  seq?: number;
}

/** Response envelope for GET /api/instances/:id/messages?fromSeq=N. */
export interface MobileMessagesResumeDto {
  messages: MobileMessageDto[];
  meta: {
    fromSeq: number;
    returned: number;
    hasMore: boolean;
    maxSeq: number;
    /** Exclusive cursor for the next older page, including filtered buffer entries. */
    nextBeforeSeq?: number;
    /** Changes when the gateway detects that the live buffer was replaced. */
    bufferGeneration?: number;
    /** Changes whenever the gateway's process-local stream cursor state restarts. */
    cursorEpoch?: string;
    /** True when `fromSeq` no longer names the retained buffer generation/window. */
    bufferReset?: boolean;
    /** Current adapter-listener generation, when the provider reports one. */
    adapterGeneration?: number;
    /** Last output-only WebSocket sequence included in this HTTP snapshot. */
    streamSeq?: number;
  };
}

export type MobileUserActionRequestType =
  | 'switch_mode'
  | 'approve_action'
  | 'confirm'
  | 'select_option'
  | 'ask_questions';

export interface MobilePromptOptionDto {
  id: string;
  label: string;
  description?: string;
}

/** Browser action risk classes mirrored from the Browser Gateway contract. `credential` covers sign-in steps. */
export type MobileBrowserActionClass =
  | 'read'
  | 'navigate'
  | 'input'
  | 'credential'
  | 'file-upload'
  | 'file-download'
  | 'submit'
  | 'destructive'
  | 'financial_identity'
  | 'sensitive_identity'
  | 'payment'
  | 'unknown';

export interface MobilePromptDto {
  id: string;
  instanceId: string;
  requestId: string;
  kind: 'permission' | 'user-action' | 'browser' | 'protected';
  requestType?: MobileUserActionRequestType;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  title: string;
  message: string;
  options?: MobilePromptOptionDto[];
  questions?: string[];
  createdAt: number;
  /** Present when `kind` is 'browser': the Browser Gateway approval request id. */
  browserRequestId?: string;
  /**
   * Set on a 'browser' prompt only when the phone can't allow it. Phone apps installed before `allowLabel` existed
   * hide Allow and Deny for credential, payment and identity classes, so an allowable one must not carry its class.
   */
  actionClass?: MobileBrowserActionClass;
  /** 'browser' prompts: the allow button's words, or null when the phone can only deny. Absent from older hosts. */
  allowLabel?: string | null;
  /** 'browser' prompts: the refuse button's words. Absent from older hosts. */
  denyLabel?: string;
  /** Present when `kind` is 'browser': matched origin or target URL, for display. */
  site?: string;
  /**
   * Present when `kind` is 'protected': what the agent asks to change, as labelled lines, for example the setting
   * with its exact before and after. The phone shows them as they are.
   */
  protectedDetails?: MobileProtectedDetailDto[];
}

/** One labelled line of a protected-change approval card, for example a setting's exact before or after. */
export interface MobileProtectedDetailDto { label: string; value: string }

export interface MobilePauseDto {
  isPaused: boolean;
  reasons: string[];
  pausedAt: number | null;
  lastChange: number;
}

/**
 * Usage only: no sign-in identities, probe errors, credentials, or spend data.
 * Accounts are named with the operator's own labels for them.
 */
export interface MobileQuotaWindowDto {
  id: string;
  label: string;
  percentUsed: number | null;
  resetsAt: number | null;
  exhausted: boolean;
}

/** Usage for one sign-in to a provider. */
export interface MobileQuotaAccountDto {
  /** `legacy` for the provider's existing sign-in, otherwise the account-pool profile id. */
  id: string;
  /** Null when the existing sign-in is the provider's only account. */
  label: string | null;
  /** Switched off in the account pool, so new sessions never use it. */
  disabled?: true;
  /** Plan tier when the probe knows it, e.g. "max". */
  plan?: string;
  /** The sign-in has expired; any windows are last-known numbers. */
  needsReauth?: true;
  /** The window a one-number summary shows (the desktop quota strip's choice). */
  summaryWindowId?: string;
  freshness: 'fresh' | 'stale' | 'unavailable';
  updatedAt: number | null;
  validUntil: number | null;
  exhausted: boolean;
  windows: MobileQuotaWindowDto[];
}

/** Provider-level fields describe the existing sign-in. */
export interface MobileQuotaProviderDto {
  provider: string;
  freshness: 'fresh' | 'stale' | 'unavailable';
  updatedAt: number | null;
  /** Expiry of the authoritative evidence, independent of the phone clock. */
  validUntil: number | null;
  exhausted: boolean;
  windows: MobileQuotaWindowDto[];
  /** Every sign-in, existing sign-in first. Absent from hosts built before account usage. */
  accounts?: MobileQuotaAccountDto[];
}

export interface MobileQuotaStateDto {
  serverTime: number;
  providers: MobileQuotaProviderDto[];
}

/** Safe automation schedule projection. Automation action/body data is never mobile-visible. */
export type MobileAutomationScheduleDto =
  | { type: 'cron'; expression: string; timezone: string }
  | { type: 'oneTime'; runAt: number; timezone?: string };

export interface MobileAutomationDto {
  id: string;
  name: string;
  schedule: MobileAutomationScheduleDto;
  enabled: boolean;
  active?: boolean;
  nextRunAt: number | null;
  /** Effective job limit; absent from hosts built before home-base monitoring. */
  maxRunMinutes?: number;
  lastRun: {
    status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled' | 'needs-attention';
    at: number;
    /** Agent-reported result, deliberately excluding prompt and output content. */
    result?: { outcome: 'no_change' | 'done' | 'needs_attention'; notify: boolean } | null;
    /** The limit saved with this run, which later job edits do not change. */
    maxRunMinutes?: number | null;
    paused?: boolean;
    /** Includes time spent paused; null until running or after completion. */
    deadlineAt?: number | null;
    failureReason?: string | null; // Plain words for a failed or skipped run; null when the error is not recognised.
  } | null;
  provider: string | null;
  model: string | null;
}

export interface MobileAutomationRunRequest {
  idempotencyKey: string;
}

export type MobileAutomationRunResponse =
  | { status: 'started' | 'queued'; runId: string }
  | { status: 'skipped'; runId?: string; reason: string };

export interface MobileSnapshot {
  /**
   * False when this phone belongs to a person other than the owner of the Mac,
   * who sees only their own sessions. Absent from older gateways, which have
   * only an owner.
   */
  isOwner?: boolean;
  hostName: string;
  serverTime: number;
  instances: MobileInstanceDto[];
  projects: MobileProjectDto[];
  prompts: MobilePromptDto[];
  pause: MobilePauseDto;
}

export type MobileServerEvent =
  | { type: 'pong'; data: { sentAt: number } }
  | { type: 'snapshot'; data: MobileSnapshot }
  | { type: 'instance-created'; data: MobileInstanceDto }
  | { type: 'instance-removed'; data: { instanceId: string } }
  | { type: 'instance-state'; data: MobileInstanceDto[] }
  | {
      type: 'instance-output';
      data: {
        instanceId: string;
        /** Legacy provider-event counter, retained for one release. */
        seq: number;
        /** Gateway-owned output-only counter used to detect missed WS frames. */
        streamSeq?: number;
        /** Absolute retained-buffer cursor shared with `?fromSeq=` replay. */
        bufferIndex?: number;
        /** Changes when the gateway detects that the live buffer was replaced. */
        bufferGeneration?: number;
        /** Changes whenever the gateway's process-local stream cursor state restarts. */
        cursorEpoch?: string;
        /** Provider adapter-listener generation, used to detect respawns. */
        adapterGeneration?: number;
        message: MobileMessageDto;
      };
    }
  | { type: 'permission-prompt'; data: MobilePromptDto }
  | { type: 'permission-cleared'; data: { requestId: string; instanceId?: string } }
  | { type: 'pause-state'; data: MobilePauseDto }
  | { type: 'quota-state'; data: MobileQuotaStateDto }
  | { type: 'loop-state'; data: { runId: string; run: MobileLoopRunDto | null } }
  | {
      type: 'plan-queue-state';
      data: { runId: string; itemId?: string; run: MobilePlanQueueRunDto | null };
    };

export type MobileClientEvent =
  | { type: 'view'; instanceId: string | null }
  | { type: 'ping'; sentAt: number };

export interface MobileAttachmentDto {
  name: string;
  type: string;
  size: number;
  data: string;
}

export interface MobileInputRequest {
  message: string;
  attachments?: MobileAttachmentDto[];
}

export interface MobileInputResponse {
  ok: true;
  queued?: boolean;
  queueId?: string;
  duplicate?: boolean;
}

/** Steer delegates active-turn/compaction decisions to the host instance manager. */
export type MobileSteerRequest = MobileInputRequest;
export interface MobileSteerResponse {
  ok: true;
}

export interface MobileCancelledInputDto {
  message: string;
  attachments?: MobileAttachmentDto[];
}

export interface MobileCreateInstanceRequest {
  workingDirectory: string;
  provider?: string;
  model?: string;
  reasoningEffort?: MobileReasoningEffort;
  /** Claude, Codex or MiMo account to start on; omitted lets Harness choose. */
  accountProfileId?: string;
  initialPrompt?: string;
  attachments?: MobileAttachmentDto[];
}

export interface MobileRenameRequest {
  displayName: string;
}

export interface MobileApnsTokenRequest {
  apnsToken: string;
}

export interface MobileHistorySessionDto {
  id: string;
  name: string;
  provider: string | null;
  model: string | null;
  workingDirectory: string;
  projectName: string;
  createdAt: number;
  lastActiveAt: number;
  archived: boolean;
  live: boolean;
  instanceId?: string;
  originalInstanceId?: string;
  parentId?: string;
  historyThreadId?: string;
  /**
   * Kept out of the Projects list, as the desktop project rail does: archived
   * sessions and chats, helper and hidden-automation sessions, and finished
   * Plan Queue runs. It still shows in History. Absent from hosts that predate it.
   */
  hiddenFromProjects?: boolean;
  /** From a Claude Code transcript; a project of only these is listed only if pinned. Absent from older hosts. */
  importedFromClaudeCode?: boolean;
}

/** Result of POST /api/history/:id/continue — a restored (new) instance. */
export interface MobileHistoryContinueResponse {
  instanceId: string;
  sessionId: string;
  historyThreadId: string;
  restoreMode: 'native-resume' | 'resume-unconfirmed' | 'replay-fallback' | 'fresh';
}

/** Result of POST /api/instances/:id/wake — revives a hibernated instance in place. */
export interface MobileWakeResponse {
  ok: true;
}

/* ------------------------------------------------------------------ */
/* M4.a Loop runs                                                      */
/* ------------------------------------------------------------------ */

export const MOBILE_LOOP_STATUSES = [
  'running',
  'paused',
  'completed',
  'completed-needs-review',
  'attempt-failed',
  'cancelled',
  'failed',
  'error',
  'no-progress',
  'cap-reached',
  'provider-limit',
  'cost-exceeded',
  'needs-human-arbitration',
  'reviewer-unreliable',
  'reviewer-unavailable',
  'builder-unreliable',
] as const;

export type MobileLoopStatus = (typeof MOBILE_LOOP_STATUSES)[number];

export type MobileLoopStage = 'PLAN' | 'REVIEW' | 'IMPLEMENT';

export type MobileLoopVerdict = 'OK' | 'WARN' | 'CRITICAL';

export interface MobileLoopIterationDto {
  seq: number;
  stage: MobileLoopStage;
  startedAt: number;
  endedAt: number | null;
  verdict: MobileLoopVerdict;
  testPassCount: number | null;
  testFailCount: number | null;
  filesChanged: number;
  /** Short output excerpt for the iteration card. */
  summary: string;
}

export interface MobileLoopRunDto {
  id: string;
  chatId: string;
  status: MobileLoopStatus;
  currentStage: MobileLoopStage;
  /** Completed iterations so far (the loop's own counter, not the cap). */
  iteration: number;
  maxIterations: number | null;
  startedAt: number;
  endedAt: number | null;
  totalTokens: number;
  totalCostCents: number;
  workspaceCwd: string;
  endReason: string | null;
  pausedForInput: boolean;
  statusLabel?: string; // The desktop's words for a pause that needs the user or a run they accepted; else absent.
  lastIteration?: MobileLoopIterationDto;
}

export interface MobileLoopOutstandingItemDto {
  id: string;
  kind: 'needs-human' | 'decision-applied' | 'for-information' | 'open-question';
  text: string;
  status: 'open' | 'resolved' | 'dismissed';
  userResponse: string | null;
  recommendedAnswer: string | null;
}

export interface MobileLoopDetailDto {
  run: MobileLoopRunDto;
  iterations: MobileLoopIterationDto[];
  outstanding: MobileLoopOutstandingItemDto[];
}

export type MobileLoopControlResponse =
  | { ok: true; run: MobileLoopRunDto | null }
  | { ok: false; error: string };

/* ------------------------------------------------------------------ */
/* M4.g Plan Queue                                                     */
/* ------------------------------------------------------------------ */

export const MOBILE_PLAN_QUEUE_ITEM_STATES = [
  'discovered',
  'needs-answer',
  'queued',
  'preparing',
  'working',
  'fixing',
  'awaiting-slot',
  'verifying',
  'landing',
  'landed',
  'parked',
  'skipped',
] as const;

export type MobilePlanQueueItemState =
  (typeof MOBILE_PLAN_QUEUE_ITEM_STATES)[number];

export const MOBILE_PLAN_QUEUE_RUN_STATUSES = [
  'running',
  'paused',
  'completed',
  'cancelled',
] as const;

export type MobilePlanQueueRunStatus =
  (typeof MOBILE_PLAN_QUEUE_RUN_STATUSES)[number];

export interface MobilePlanQueueOptionDto {
  id: string;
  label: string;
}

export interface MobilePlanQueueQuestionDto {
  question: string;
  options: MobilePlanQueueOptionDto[];
  /** Only James can answer it, on the Plan Queue page: the phone's answer route refuses it. */
  jamesOnly?: boolean;
}

/** Safe projection of a plan-queue item: no worktree or branch internals. */
export interface MobilePlanQueueItemDto {
  id: string;
  runId: string;
  /** Display name of the plan document. */
  title: string;
  /** The source's reference for the work: the absolute path of the document for markdown. */
  sourceRef: string;
  state: MobilePlanQueueItemState;
  round: number;
  question: MobilePlanQueueQuestionDto | null;
  answer: string | null;
  parkReason: string | null;
  /** Only hosts supporting resume-item set this, for jobs eligible for a plain resume. */
  canResume?: boolean;
  detail: string | null;
  verdict: 'PASS' | 'FAIL' | null;
  workerInstanceId: string | null;
  updatedAt: number;
}

export interface MobilePlanQueueRunDto {
  id: string;
  kind: 'plans' | 'livetests' | 'tickets';
  status: MobilePlanQueueRunStatus;
  workspaceCwd: string;
  startedAt: number;
  endedAt: number | null;
  workerProvider: string | null;
  workerModel: string | null;
  items: MobilePlanQueueItemDto[];
}

export interface MobilePlanQueueAnswerRequest { optionId: string }

/** The URL names a job for resume-item and a run for all other controls. */
export interface MobilePlanQueueControlRequest {
  action: 'pause' | 'resume' | 'cancel' | 'resume-item';
}

/** The park reason of a job that would undo a change made directly on the base branch. */
export const MOBILE_PLAN_QUEUE_DIRECT_CHANGE_PARK_REASON = 'undoes-direct-change';
export const MOBILE_PLAN_QUEUE_DIRECT_CHANGE_CHOICES = ['keep-change', 'take-job-version'] as const;
export const waitsForDirectChangeChoice = (item: { state: string; parkReason: string | null }): boolean =>
  item.state === 'parked' && item.parkReason === MOBILE_PLAN_QUEUE_DIRECT_CHANGE_PARK_REASON;
export type MobilePlanQueueDirectChangeChoice = (typeof MOBILE_PLAN_QUEUE_DIRECT_CHANGE_CHOICES)[number];
/** James's choice for that park reason only: keep the change (the job resumes) or take the job's version (it lands). */
export interface MobilePlanQueueDirectChangeRequest { choice: MobilePlanQueueDirectChangeChoice }

export interface MobilePlanQueueDiffstatDto {
  diffstat: string;
}

/* ------------------------------------------------------------------ */
/* M4.h Doc review                                                     */
/* ------------------------------------------------------------------ */

export type MobileDocReviewStatus =
  | 'pending'
  | 'approved'
  | 'changes_requested'
  | 'rejected';

export interface MobileDocReviewOptionDto {
  id: string;
  label: string;
  /** false = radio (single choice), true = checkbox (multiple). */
  multi: boolean;
  isDefault: boolean;
}

export interface MobileDocReviewItemDto {
  id: string;
  title: string;
  decisionId: string | null;
  options: MobileDocReviewOptionDto[];
}

export interface MobileDocReviewSummaryDto {
  id: string;
  title: string;
  status: MobileDocReviewStatus;
  instanceId: string;
  createdAt: number;
  decidedAt: number | null;
}

export interface MobileDocReviewDetailDto {
  review: MobileDocReviewSummaryDto;
  items: MobileDocReviewItemDto[];
}

/** Mirrors the canonical DocReviewItemDecision feedback entry. */
export interface MobileDocReviewItemDecisionDto {
  itemId: string;
  title?: string;
  decisionId?: string | null;
  decision: 'approve' | 'reject' | null;
  comment?: string;
  choice?: string | null;
  choices?: string[];
}

/** Mirrors DocReviewSubmitDecisionPayload; must match the canonical block. */
export interface MobileDocReviewDecisionRequest {
  overall: 'approved' | 'changes_requested' | 'rejected';
  decisions: MobileDocReviewItemDecisionDto[];
  generalComment?: string;
}

export interface MobileDocReviewDecisionResponse {
  ok: true;
  status: MobileDocReviewStatus;
}
