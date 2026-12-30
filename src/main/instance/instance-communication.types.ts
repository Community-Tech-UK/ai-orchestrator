import type {
  ContextUsage,
  Instance,
  InstanceStatus,
  InstanceWaitReason,
  OutputMessage,
  SessionDiffStats,
} from '../../shared/types/instance.types';
import type { ErrorInfo } from '../../shared/types/ipc.types';
import type { CliMcpServerStatus } from '../../shared/types/cli.types';
import type {
  ProviderName,
  ProviderRuntimeEvent,
  ProviderRuntimeEventRaw,
} from '@contracts/types/provider-runtime-events';
import type { TokenBudgetTracker } from '../context/token-budget-tracker.js';
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import type { SessionDiffTracker } from './session-diff-tracker';
import type { ProviderId } from '../../shared/types/provider-quota.types';
import type { RuntimeToolResultEvidenceCaptureInput } from '../context-evidence/context-evidence-coordinator';
import type { AuthRepairTurn } from './instance-auth-repair-handler';
import type { ContextEvidenceMode } from '../../shared/types/settings.types';
import type { OverflowCompactionOutcome, OverflowResumeTurn } from './overflow-compaction-route';

/**
 * Dependencies required by the communication manager.
 */
export interface CommunicationDependencies {
  getInstance: (id: string) => Instance | undefined;
  isInstancePublished?: (id: string) => boolean;
  getAdapter: (id: string) => CliAdapter | undefined;
  getQueuedInputReadyId?: (id: string) => string | undefined;
  setAdapter: (id: string, adapter: CliAdapter) => void;
  deleteAdapter: (id: string) => boolean;
  transitionState?: (instance: Instance, status: InstanceStatus) => void;
  queueUpdate: (
    instanceId: string,
    status: InstanceStatus,
    contextUsage?: ContextUsage,
    diffStats?: SessionDiffStats | null,
    displayName?: string,
    error?: ErrorInfo,
    executionLocation?: import('../../shared/types/worker-node.types').ExecutionLocation,
    sessionState?: {
      providerSessionId?: string;
      restartEpoch?: number;
      adapterGeneration?: number;
      activeTurnId?: string;
      interruptRequestId?: string;
      interruptRequestedAt?: number;
      interruptPhase?: Instance['interruptPhase'];
      lastTurnOutcome?: Instance['lastTurnOutcome'];
      supersededBy?: string;
      cancelledForEdit?: boolean;
      recoveryMethod?: Instance['recoveryMethod'];
      archivedUpToMessageId?: string;
      historyThreadId?: string;
    },
    activityState?: import('../../shared/types/activity.types').ActivityState,
    currentModel?: string,
    waitReason?: InstanceWaitReason | null,
  ) => void;
  getDiffTracker?: (id: string) => SessionDiffTracker | undefined;
  processOrchestrationOutput: (instanceId: string, content: string) => void;
  onInterruptedExit: (instanceId: string) => Promise<void>;
  onUnexpectedExit?: (instanceId: string) => Promise<void>;
  /**
   * Invoked when the adapter reports a settled status (idle/ready/
   * waiting_for_input) while the instance is still in an in-place interrupt
   * state ('interrupting'/'cancelling'). Lets the interrupt machinery disarm
   * its force-abort net instead of force-cancelling a session the CLI already
   * settled. See InterruptRespawnHandler.noteInterruptSettled().
   */
  onInterruptSettled?: (instanceId: string) => void;
  /**
   * Claude `init` reported per-server MCP connection outcomes for this adapter
   * generation. See HarnessMcpStartupRecovery.
   */
  onMcpServersStatus?: (
    instanceId: string,
    adapterGeneration: number,
    servers: CliMcpServerStatus[],
  ) => void;
  /** The adapter moved the instance to a settled status (idle/ready/waiting_for_input). */
  onStatusSettled?: (instanceId: string) => void;
  onChildExit?: (childId: string, instance: Instance, exitCode: number | null) => void | Promise<void>;
  ingestContext?: (instance: Instance, message: OutputMessage) => void;
  ingestToRLM: (instanceId: string, message: OutputMessage) => void;
  ingestToUnifiedMemory: (instance: Instance, message: OutputMessage) => void;
  compactContext?: (instanceId: string, resumeTurn?: OverflowResumeTurn) => Promise<OverflowCompactionOutcome | void>;
  refreshAdapterRuntimeConfig?: (instanceId: string) => Promise<void>;
  onOutput?: (instanceId: string, content?: string) => void;
  onToolStateChange?: (instanceId: string, state: 'generating' | 'tool_executing' | 'idle') => void;
  /**
   * Invoked when a turn stops on a provider rate/session limit. Lets the
   * (opt-in) regular-session auto-resume machinery park the instance and
   * schedule a resume after the quota window resets. Returns `'parked'` when it
   * took ownership of the stopped turn (the caller should leave the instance
   * idle instead of marking it errored), `'already-parked'` when a turn
   * arrived while the instance was already parked (e.g. from a path that
   * bypasses the renderer's quota-park gate), `'switching-account'` when an
   * account pool is moving the conversation to another account (the turn is
   * re-sent after the switch), or `'skipped'` to fall through to normal handling.
   */
  onProviderLimitTurn?: (params: {
    instanceId: string;
    resetAtHint: number | null;
    quotaBlind?: boolean;
    reason: string;
    resumePrompt: string | null;
    resumeTurn?: AuthRepairTurn | null;
  }) => 'parked' | 'already-parked' | 'skipped' | 'switching-account';
  /**
   * Invoked when a turn fails with provider-credential phrasing (an expired
   * OAuth session, a rejected API key). Fire-and-forget: the error still
   * reaches the transcript and the instance still errors — this only lets the
   * auth-repair handler confirm the sign-out with a live probe, attach the
   * `auth-required` waitReason, and watch for the user signing back in.
   */
  onAuthFailureTurn?: (params: {
    instanceId: string;
    reason: string;
    resumeTurn: AuthRepairTurn | null;
    authoritative: boolean;
  }) => void;
  /** Clears the hidden retry guard after an auth-repair replay really completes. */
  onAuthRepairReplayComplete?: (instanceId: string) => void;
  /**
   * Consults the durable provider-limit ledger before a new adapter dispatch.
   * A known active gate is parked before it can consume another provider turn.
   */
  checkKnownProviderLimitBeforeSend?: (params: {
    instanceId: string;
    provider: Instance['provider'];
    model: string | null;
    prompt: string;
    /** Whoever sent it keeps it and sends it again, unlike a turn that is only being repeated. */
    autoContinuation?: boolean;
    resumeTurn?: AuthRepairTurn | null;
  }) => 'parked' | 'already-parked' | 'skipped' | 'switching-account' | 'held';
  /** Clears an expired provider-limit gate after a verified non-limit completion. */
  clearProviderLimitAfterSuccessfulTurn?: (params: {
    provider: ProviderId;
    model: string | null;
    /** Account-pool profile the turn ran on; null/undefined is the legacy profile. */
    accountProfileId?: string | null;
    now: number;
  }) => void;
  createSnapshot?: (instanceId: string, name: string, description: string | undefined, trigger: 'checkpoint' | 'auto') => void;
  getBudgetTracker?: (instanceId: string) => TokenBudgetTracker | undefined;
  getContextUsage?: (instanceId: string) => ContextUsage | undefined;
  emitProviderRuntimeEvent?: (
    instanceId: string,
    event: ProviderRuntimeEvent,
    options?: {
      provider?: ProviderName;
      sessionId?: string;
      timestamp?: number;
      raw?: ProviderRuntimeEventRaw;
    },
  ) => void;
  captureProviderRuntimeEvent?: (
    instanceId: string,
    event: ProviderRuntimeEvent,
    options: {
      provider?: ProviderName;
      sessionId?: string;
      timestamp?: number;
      raw: ProviderRuntimeEventRaw;
    },
  ) => void;
  captureContextEvidenceToolResult?: (
    input: RuntimeToolResultEvidenceCaptureInput,
  ) => Promise<unknown>;
  /** Re-read per capture so a provider kill switch applies without a restart. */
  getContextEvidenceMode?: (provider: string) => ContextEvidenceMode;
  drainContextEvidence?: (instanceId: string) => Promise<void>;
}
