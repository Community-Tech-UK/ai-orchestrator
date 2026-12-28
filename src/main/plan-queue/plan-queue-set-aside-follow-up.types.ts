/** What the Set aside follow-up needs from the queue and its sessions, and how it reads a session's status. */
import type { PlanQueueSetAsideProgress } from '@contracts/schemas/plan-queue';
import type { InstanceStatus } from '@contracts/types/instance-events';
import type { PersonTurnCheck } from '../instance/input-turn-registry';
import type { CapabilityRepair } from './plan-queue-capability-store';
import type { PlanQueueInstancePort, PlanQueueInstanceRecord, PlanQueueInterruptPort } from './plan-queue-host';
import type { PlanQueueSetAsideAgents } from './plan-queue-set-aside';
import type { SetAsideRequest, SetAsideRequestRecord } from './plan-queue-set-aside-store';
import type { PlanQueueStore } from './plan-queue-store';

export type Problem = NonNullable<SetAsideRequestRecord['problem']>;
export type AgentState = PlanQueueSetAsideProgress['agent']['status'];
export const IDLE: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['idle', 'ready', 'hibernated']);
/** It stopped mid-turn for a person's answer or permission, and carries on once it has it. */
export const ASKING: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['waiting_for_input', 'waiting_for_permission']);
export const BUSY_AGAIN: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['busy', 'processing', 'thinking_deeply']);
/** A second interruption goes through the last two. */
export const STOPPING: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['interrupting', 'cancelling', 'interrupt-escalating', 'cancelled']);
export const isLiveSession = (instance: PlanQueueInstanceRecord | undefined): instance is PlanQueueInstanceRecord => instance !== undefined && instance.status !== 'superseded' && instance.status !== 'terminated';
/**
 * The turns the follow-up's own messages started in an ordinary session that took a list over. Only those may be ended when
 * the list moves or stops: anything else the session is doing is work James gave it.
 */
export class ListTurns {
  private readonly turns = new Map<string, 'due' | 'begun'>();
  sent(id: string): void { this.turns.set(id, 'due'); }
  over(id: string): void { this.turns.delete(id); }
  note(id: string, begun: boolean, idle: boolean): void {
    if (begun && this.turns.has(id)) this.turns.set(id, 'begun');
    else if (idle && this.turns.get(id) === 'begun') this.turns.delete(id);
  }
  has(id: string): boolean { return this.turns.has(id); }
}

export const inTurn = (state: AgentState): boolean => state === 'starting' || state === 'working' || state === 'asking';
export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 1500);

export interface SetAsideBegun { folder: string; request: SetAsideRequest | null; jobs: number; added: number; fresh: boolean; error: string | null }

export interface SetAsideFollowUpDeps {
  store: PlanQueueStore;
  agents: Pick<PlanQueueSetAsideAgents, 'folderOf' | 'working' | 'launch' | 'handing' | 'mayHandle'>;
  instances: Pick<PlanQueueInstancePort, 'getInstance' | 'getAllInstances' | 'sendInput'> & PlanQueueInterruptPort;
  findRestoredSession?: (instanceId: string) => string | undefined;
  /** An idle session still waiting for a command or helper it started. */
  hasBackgroundWork(instanceId: string): boolean;
  checkPersonTurn(instanceId: string): PersonTurnCheck;
  /** Lets the runs of these jobs build what the jobs are missing, the agent adopting any whose owner has gone. */
  authoriseRepairs(itemIds: string[], agentId: string): Promise<void>;
  withdrawRepairAuthority(itemIds: string[]): void;
  /** Resumes a repair's own job through the queue's ordinary control path; `allowed` is asked again after each wait. */
  resumeRepair(itemId: string, allowed: () => boolean): Promise<void>;
  releaseRepair(repair: CapabilityRepair): void;
  /** False while Harness is shutting down or paused: nothing may start a session's turn. */
  mayDispatch(): boolean;
  requestPump(): void;
  /** The page has something new to show. */
  wake(): void;
  now(): number;
}
