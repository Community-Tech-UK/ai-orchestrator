import type { RetrievedContextDeliveries, RetrievedContextMetadata } from '../../shared/types/input-context-delivery.types';
import type { ExecutionLocation, NodePlacementPrefs } from '../../shared/types/worker-node.types';
import type { AccountInvocationOrigin, AccountRouteSource } from '../../shared/types/provider-account.types';
import type { AccountPreferences, CrossSessionMessageMetadata, InstanceProvider, InstanceStatus, SessionOwnership, ThinkingContent } from '../../shared/types/instance.types';
import type { CopilotRouteSource } from '../../shared/types/copilot-account.types';
import type { InternalInputMetadata, PersonInputOrigin } from '../../shared/types/input-provenance.types';
import type { RequestReceiptMetadata } from '../../shared/utils/request-receipt-message';
import type { PresentedError } from '../../shared/present-error';
import type {
  SystemMessageAudience,
  SystemMessagePresentationKind,
  SystemMessageSeverity,
} from '../../shared/utils/system-message-audience';

export interface SessionSnapshot {
  id: string;
  instanceId: string;
  sessionId?: string;
  historyThreadId?: string;
  timestamp: number;
  name?: string;
  description?: string;
  state: SessionState;
  schemaVersion?: number;
  metadata: {
    messageCount: number;
    tokensUsed: number;
    duration: number;
    trigger: 'auto' | 'manual' | 'checkpoint';
  };
}

export interface ResumeCursor {
  /** Provider type that owns this thread */
  provider: string;
  /** Provider-specific thread/session ID for resume */
  threadId: string;
  /** Workspace path for filesystem-based discovery fallback */
  workspacePath: string;
  /** Epoch ms when cursor was captured — used for staleness check */
  capturedAt: number;
  /** How this cursor was obtained */
  scanSource: 'native' | 'jsonl-scan' | 'thread-list' | 'replay';
  /**
   * Fingerprint of the resume-affecting config (provider/model/cwd) at capture
   * time (§6.2). On resume, if the live config differs, native resume is skipped
   * in favour of replay. Optional for backwards-compatibility with cursors
   * persisted before this field existed.
   */
  configFingerprint?: string;
}

/** Temporary agent sessions use the same visibility rules but have no owning automation. */
export type ContinuityAutomationProvenance = { throwaway: true; revealed?: boolean } | {
  automationId: string;
  automationRunId?: string;
  /** Historical run after James takes over; does not confer engine ownership. */
  automationSourceRunId?: string;
  /** The automation was hidden when this run fired. */
  hidden?: boolean;
  /** The runner recorded a clean finish (hidden automations only). */
  runSucceeded?: boolean;
  /** The operator took the session over, or hiding stopped being safe. */
  revealed?: boolean;
};

export interface SessionState {
  sessionOwnership?: SessionOwnership;
  instanceId: string;
  sessionId?: string;
  historyThreadId?: string;
  /**
   * The owning parent instance. `null` marks a top-level session, a string marks
   * a child (sub-agent, Plan Queue worker), and absent means the record predates
   * this field. Children are never archived to History, so recovery uses this to
   * tell "not in history" apart from "never belonged in history".
   */
  parentId?: string | null;
  /**
   * An internal worker/probe session the project rail never shows (see
   * `isProjectRailHiddenSession`). `instance.metadata` is not persisted here,
   * so without this recovery would offer these back as the user's own work and
   * archive them to History unhidden. Absent on records written before it.
   */
  hideFromProjectRail?: boolean;
  /**
   * Set for automation runs and temporary agent sessions. Without it, an autosave filed
   * into History after a crash loses its automation identity, and runs of a
   * hidden automation land in the project rail. Absent on older records.
   */
  automation?: ContinuityAutomationProvenance;
  /** Preserve a failure or unanswered request for History without making a temporary chat permanently visible. */
  throwawayAttentionStatus?: InstanceStatus;
  nativeResumeFailedAt?: number | null;
  displayName: string;
  isRenamed?: boolean;
  /** The user turned "Keep this session going without me" off for this session; see `Instance.watcherMuted`. */
  watcherMuted?: boolean;
  agentId: string;
  modelId: string;
  provider?: InstanceProvider;
  workingDirectory: string;
  /** Explicit additional workspace roots; preserved across restart and recovery. */
  additionalDirectories?: string[];
  executionLocation?: ExecutionLocation;
  nodePlacement?: NodePlacementPrefs;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  conversationHistory: ConversationEntry[];
  /** Full origin was captured and no entry has ever been lost; never inferred from retained length. */
  conversationHistoryOriginKnown?: boolean;
  /** First prompt binding is explicit, never inferred from an empty or short transcript. */
  conversationHistoryTurnStarted?: boolean;
  /** A settled, durably saved checkpoint; invalidated on disk before the next provider prompt. */
  conversationHistoryComplete?: boolean;
  contextUsage: {
    used: number;
    total: number;
    costEstimate?: number;
    /**
     * LT-018: whether these numbers are a real measurement rather than the
     * create-time placeholder. Persisted so a hibernate/wake round trip does not
     * regress a reporting provider's context ring to "no data".
     *
     * Absent on records written before this field existed. Those are NOT simply
     * treated as unreported — `restoreContextUsage()`
     * (`src/main/instance/lifecycle/context-usage-restore.ts`) additionally
     * infers a real measurement from a non-zero `used`, because every path that
     * writes a placeholder or a reset writes `used: 0`. See that file for the
     * full argument; do not re-derive the rule here.
     */
    occupancyReported?: boolean;
    /**
     * LT-034: whether `used` is cumulative spend rather than context-window
     * occupancy. Persisted alongside `occupancyReported` so a hibernate/wake
     * round trip does not re-fabricate a window percentage for an
     * aggregate-only provider. Narrowing this type without the field is exactly
     * how the flag gets silently dropped with no compiler error.
     */
    occupancyIsAggregate?: boolean;
  };
  pendingTasks: PendingTask[];
  environmentVariables: Record<string, string>;
  activeFiles: string[];
  gitBranch?: string;
  customInstructions?: string;
  skillsLoaded: string[];
  hooksActive: string[];
  lastWriteTimestamp?: number;
  lastWriteSource?: string;
  /** Persisted resume cursor for crash-resilient session restore */
  resumeCursor?: ResumeCursor | null;
  /**
   * The GitHub Copilot account profile this session was created under.
   *
   * A FIRST-CLASS field, not an entry in a metadata bag: `instanceToState()`
   * below builds this object field-by-field and does not copy
   * `instance.metadata`, so a profile stamped there would vanish across
   * hibernate/wake — and a woken session with no profile is a session that
   * could resume under the wrong GitHub account. Absent on records written
   * before this field existed; those restore as `undefined` and resolve to the
   * migration-created legacy profile.
   */
  copilotAccountProfileId?: string;
  /** How that profile was chosen, for display after restore. */
  copilotRoutingSource?: CopilotRouteSource;
  /** The routing rule that decided it, when a rule did. */
  copilotRoutingRuleId?: string;
  /**
   * The Claude/Codex account-pool profile this session runs on. First-class
   * for the same reason as `copilotAccountProfileId`. Absent on records written
   * before pools; those resume on the legacy profile.
   */
  accountProfileId?: string;
  accountRoutingSource?: AccountRouteSource;
  accountSwitches?: number;
  /** Routing origin and account fence (Plan Queue sessions); see the matching `Instance` fields. */
  accountRouteOrigin?: AccountInvocationOrigin;
  allowedAccountProfileIds?: string[];
  /** The phone-app member this session belongs to; absent for the owner's. A revived session stays theirs. */
  mobileProfileId?: string;
  /** The folder this session sorts out as the Plan Queue's Set aside agent; a revived agent keeps its tools. */
  planQueueSetAsideFolder?: string;
  /** The session works on a Linear ticket, so a revived session still gets no Linear tools (`linear-run-session.ts`). */
  linearRunSession?: boolean;
  /** An email started the session, so a revived one may still only read (`mail-triage-tools.ts`). */
  mailTriage?: boolean;
  /** Failover preferences (Plan Queue account rules); see `Instance.accountPreferences`. */
  accountPreferences?: AccountPreferences;
  /**
   * Helper agents (Claude subagents) that were still running when the CLI
   * process was torn down. Persisted so the next prompt after resume can tell
   * the model which helpers stopped and where their transcripts are, instead
   * of silently losing them. Absent on records written before this field.
   */
  stoppedHelpers?: StoppedHelper[];
}

/**
 * A Claude helper agent captured at runtime teardown. The model-authored
 * description is deliberately excluded; only scalar identifiers and counters
 * are kept.
 */
export interface StoppedHelper {
  /** The tool_use id that spawned the helper. */
  toolUseId: string;
  /** The helper's agent id (names its transcript and meta files). */
  agentId?: string;
  /** The parent CLI session id (the directory the helper files live under). */
  sessionId: string;
  /** Absolute path to the helper's transcript file, when it can be located. */
  transcriptPath?: string;
  /** Last reported tool-use count from the helper's task_progress frames. */
  toolUseCount?: number;
  /** Unix timestamp of the last observed activity (registry `startedAt` or now). */
  lastActivityAt: number;
}

export interface ConversationEntry {
  retrievedContextDeliveries?: RetrievedContextDeliveries;
  retrievedContextMetadata?: RetrievedContextMetadata;
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: number;
  tokens?: number;
  tokenUsage?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    reasoning?: number;
    total?: number;
  };
  toolUse?: {
    kind?: 'call' | 'result';
    toolName: string;
    input: unknown;
    callId?: string;
    resultForCallId?: string;
    output?: string;
    /** The tool could not run to its own end. A command that ran and exited non-zero is not this. */
    isError?: boolean;
    /** A command's own exit status; neutral by itself (a search that found nothing exits 1). */
    exitCode?: number;
    /** The command was a check: tests, lint, a build or a typecheck. */
    isCheck?: boolean;
    /** A check that did not pass. Kept apart from `isError` so a red check is still red after a restore. */
    checkFailed?: boolean;
  };
  thinking?: string;
  thinkingBlocks?: ThinkingContent[];
  isCompacted?: boolean;
  compaction?: {
    boundary: boolean;
    markerId?: string;
    method?: string;
  };
  /**
   * The session restart divider `createSessionBoundaryMessage` writes
   * (`metadata.kind === 'session-boundary'`). It is a transcript reset:
   * `read_session`'s before-last-compaction read (`isTranscriptReset`), the
   * compaction-tail filter and `isSessionBoundaryMessage` all key on the kind,
   * and hibernate/wake rebuilds the visible buffer from these entries through
   * `continuityEntryToOutputMessage` — dropping the kind there erased the
   * reset. `archived` rides along exactly as written. Absent on records
   * written before this field existed.
   */
  sessionBoundary?: { archived?: boolean };
  /** Harness authored this entry (LT-657); it is never the user's message. */
  internalInput?: InternalInputMetadata;
  /**
   * Another session relayed this entry (delivered by CrossSessionMessagingService);
   * it is never the user's own words. Provenance must survive the continuity round
   * trip so a restored relay cannot grant `@session` read scope or land in prompt
   * retention as a user prompt.
   */
  crossSessionMessage?: CrossSessionMessageMetadata;
  /**
   * A person typed this entry in this session. Only such entries grant
   * `@session` read scope, so it must survive hibernate, wake and crash
   * revival. Absent on records written before this field existed.
   */
  inputOrigin?: PersonInputOrigin;
  /** How a system notice is shown. A closed set; see `continuity-notice-metadata.ts`. */
  notice?: ContinuityNoticeMetadata;
}

/**
 * The presentation facts of a system notice that survive a restore. Absent on an
 * entry saved before these were kept, and on any notice that never carried them: a
 * missing `audience` still reads as `attention`.
 */
export interface ContinuityNoticeMetadata {
  /** Routine notices and explicit receipt audiences survive restore. */
  audience?: SystemMessageAudience;
  severity?: SystemMessageSeverity;
  /** A purpose-built presentation, e.g. the quiet one-line receipt left after a request is answered. */
  presentationKind?: SystemMessagePresentationKind;
  /** The request a `request-receipt` belongs to. */
  requestId?: RequestReceiptMetadata['requestId'];
  outcome?: RequestReceiptMetadata['outcome'];
  subject?: RequestReceiptMetadata['subject'];
  requestedAt?: RequestReceiptMetadata['requestedAt'];
  /** The notice reports that a native resume failed. */
  resumeFailed?: true;
  /** Plain-language error details, with `rawDetail` redacted and bounded. */
  errorPresentation?: PresentedError;
}

export interface PendingTask {
  id: string;
  type: 'completion' | 'tool_execution' | 'approval_required';
  description: string;
  createdAt: number;
  context?: unknown;
}

export interface ContinuityConfig {
  autoSaveEnabled: boolean;
  autoSaveIntervalMs: number;
  maxSnapshots: number;
  /** Global cap across ALL sessions. Oldest snapshots pruned first. */
  maxTotalSnapshots: number;
  snapshotRetentionDays: number;
  compressOldSnapshots: boolean;
  resumeOnStartup: boolean;
  preserveToolResults: boolean;
  /**
   * Hard cap on retained conversation entries. `addConversationEntry` keeps the
   * newest N and drops the rest. This was previously only a soft sizing hint
   * fed to a context-pressure policy that trimmed to 51 entries once the
   * session passed 80% context; that policy is gone.
   */
  maxConversationEntries: number;
  /** Number of newest state files to load into the resumable-session index at startup. 0 means unlimited. */
  maxLoadedStateFiles: number;
  encryptOnDisk: boolean;
  persistSessionContent: boolean;
  redactToolOutputs: boolean;
}

export interface ResumeOptions {
  restoreMessages?: boolean;
  restoreContext?: boolean;
  restoreTasks?: boolean;
  restoreEnvironment?: boolean;
  fromSnapshot?: string;
  /**
   * When true, validates that all parallel tool results are present in the
   * conversation history before completing resume. Logs warnings for any
   * tool_result entries that appear to have placeholders or missing content.
   */
  validateParallelToolResults?: boolean;
}
