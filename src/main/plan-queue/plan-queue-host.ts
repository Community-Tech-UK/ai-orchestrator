/**
 * The contracts between the Plan Queue coordinator, its item flow and the
 * instance manager. Kept apart so each side can be read (and faked) alone.
 */

import type { PlanQueueItemState, PlanQueueReportReadyArgs } from '@contracts/schemas/plan-queue';
import type { InstanceStatus, InterruptOrigin } from '@contracts/types/instance-events';
import type { AccountPreferences, ContextUsage, InstanceCreateConfig } from '../../shared/types/instance.types';
import type { PlanQueueInstanceTracker } from './plan-queue-instance-tracker';
import type { VerifierSelectInput, VerifierSelection } from './plan-queue-verifier-select';
import type { PlanQueueWorktreeService } from './plan-queue-worktree';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import type { InternalInputSource } from '../../shared/types/input-provenance.types';
import type { TurnCostTag } from '../instance/turn-cost-tag';
import type { PlanQueueHistoryStore } from './plan-queue-history-store';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueRemoteTurns } from './remote/plan-queue-remote-turns';
import type { PlanQueueRoutingDeps } from './plan-queue-routing';

export interface PlanQueueInstanceRecord {
  id: string;
  status: InstanceStatus;
  outputBuffer: readonly { id?: string; type: string; content: string; metadata?: Record<string, unknown> }[];
  provider?: string;
  currentModel?: string;
  providerSessionId?: string;
  /** What another computer calls this session when it starts there. The provider can replace it with its own id later. */
  sessionId?: string;
  contextUsage?: Pick<ContextUsage, 'copilotUsage'>;
  /** The session's pool account / Copilot account, inherited by a run's workers. */
  accountProfileId?: string;
  copilotAccountProfileId?: string;
  /** Failover preferences from James's account rules; see `Instance.accountPreferences`. */
  accountPreferences?: AccountPreferences;
  workingDirectory?: string;
  /** Running inside the macOS Seatbelt jail. */
  hardened?: boolean;
  executionLocation?: { type: string; nodeId?: string };
  metadata?: Record<string, unknown>;
  parentId?: string | null;
  /** App-owned conversation identity; survives a restart that changes the id. */
  historyThreadId?: string;
  createdAt?: number;
  /** Set while the session is starting, which can include its first turn; settles when that start succeeds or fails. */
  readyPromise?: Promise<unknown>;
  /** Harness is holding the session, such as until its provider's usage limit resets, and carries it on by itself. */
  waitReason?: { kind: string };
}

/** The slice of InstanceManager that keeps a run's sessions nested under its parent. */
export interface PlanQueueSessionTreePort {
  getAllInstances(): PlanQueueInstanceRecord[];
  /** Refused while the child's current parent is live and not superseded. */
  adoptOrphanInstance(childId: string, parentId: string): boolean;

}

/** Only a stopped Set aside follow-up uses this, and only on the turn it started. */
export interface PlanQueueInterruptPort {
  /** Stops the turn under way; the session stays. False when there was none to stop. */
  interruptInstance(instanceId: string, origin: InterruptOrigin): boolean;
}

/** The slice of InstanceManager the queue drives. */
export interface PlanQueueInstancePort {
  createInstance(config: InstanceCreateConfig & { queueInput?: import('./remote/queue-review').QueueReviewInput }): Promise<{
    id: string; readyPromise?: Promise<unknown>; queueResumed?: boolean;
    /** Registered first, then dispatched without opening an interactive session here. */
    queueReadOnly?: () => Promise<void | PlanQueueReportReadyArgs>;
    queueProvider?: string; queueModel?: string; queueComputer?: string;
  }>;
  sendInput(
    instanceId: string,
    message: string,
    attachments?: undefined,
    options?: { automatedInput?: boolean; internalSource?: InternalInputSource; userMessageId?: string; turnCostTag?: TurnCostTag },
  ): Promise<void>;
  terminateInstance(instanceId: string, graceful?: boolean): Promise<void>;
  /** Archive the provider conversation and start fresh while keeping the same owning instance ID. */
  restartFreshInstance(instanceId: string): Promise<string | undefined>;
  getInstance(instanceId: string): PlanQueueInstanceRecord | undefined;
  getAllInstances(): PlanQueueInstanceRecord[];
}

export type PlanQueueRoleRecord =
  | { role: 'worker' | 'verifier'; runId: string; itemId: string }
  | { role: 'triage'; runId: string };

/** What the flow needs from the coordinator. */
export interface PlanQueueFlowHost {
  readonly store: PlanQueueStore;
  readonly history: PlanQueueHistoryStore;
  checksAdmitted(run: PlanQueueRun, otherComputer?: boolean, phase?: 'landing'): boolean;
  /** Stops new starts on a run, or clears that. Live work is not touched. */
  setRunHold(runId: string, holdReason: string | null): void;
  readonly instances: PlanQueueInstancePort;
  readonly worktrees: PlanQueueWorktreeService;
  /** Present when jobs may run on other computers; absent means every job runs here. */
  readonly remote?: PlanQueueRemoteTurns;
  readonly tracker: PlanQueueInstanceTracker;
  selectVerifier(input: VerifierSelectInput): Promise<VerifierSelection>;
  /** The saved-routing overrides the app was given; absent means the app's own usage check and never-auto-pick list. */
  readonly routing?: Pick<PlanQueueRoutingDeps, 'routeUsage' | 'isProviderExcluded' | 'listInstalledProviders'>;
  /** Throws while the job still waits for a capability repair or a retried check lacks evidence; a PASS is refused then. */
  assertCanPass(item: PlanQueueItem): void;
  getRun(runId: string): PlanQueueRun;
  getItem(itemId: string): PlanQueueItem;
  /** Persist and announce. Throws on a failed write. */
  save(item: PlanQueueItem): PlanQueueItem;
  /** Assert the transition, then persist and announce. The history line says `historyDetail` when given, else the job's new note. */
  transition(item: PlanQueueItem, to: PlanQueueItemState, patch?: Partial<PlanQueueItem>, historyDetail?: string): PlanQueueItem;
  registerRole(instanceId: string, record: PlanQueueRoleRecord): void;
  unregisterRole(instanceId: string): void;
  roleOf(instanceId: string): PlanQueueRoleRecord | undefined;
  /** Quiet by default: a status line in the parent chat that starts no turn. Questions go only where James chose; `modelVisible` is for the one run-end summary. */
  notifyParent(run: PlanQueueRun, message: string, questions?: readonly PlanQueueItem[], modelVisible?: boolean): void;
  /** The run's parent session, followed across a restart; undefined while it is gone. */
  liveParentId(run: PlanQueueRun): string | undefined;
  resolveRunParent(run: PlanQueueRun): string | undefined;

  /** Dev-app ports recorded on other items still in play (livetest port allocation). */
  livetestPortsInUse(exceptItemId: string): readonly number[];
  requestPump(): void;
  consumeUserClose?(instanceId: string): boolean;
}
