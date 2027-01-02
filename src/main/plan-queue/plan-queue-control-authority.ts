/**
 * Who may answer or control a Plan Queue run.
 *
 * The panel (no caller) and the session that started the run (the parent) act
 * as James. Every other MCP caller is refused, with these exceptions.
 *
 * Resume: a live session the queue did not spawn may resume a paused run
 * or parked job without changing its owner. Authorising new repairs is separate.
 *
 * Discard: any session the queue did not spawn may discard a parked item or undo
 * a discard, whoever owns the run. Discard keeps the work (plan-queue-discard.ts).
 *
 * Stranded-run rescue: session ids are not kept across restarts, so once the
 * parent is gone no MCP caller could stop the run, which would keep its
 * documents locked indefinitely. Any session that the queue did not spawn may
 * then adopt or cancel the run. The audit trail records the
 * rescuer in each affected item's detail and in the log. A missing or
 * edit-superseded source can be rescued after restored-parent resolution.
 * A sleeping, idle or failed retained owner keeps the run; handover requires
 * that owner's explicit control or the operator panel.
 *
 * Spare-time runs have no owner: Harness made them, and their `parentInstanceId` is the constant `spare-time`, which no
 * session ever has. So nothing above applies to them: every action that carries a caller session id is refused (adopt,
 * cancel, handover, the Set aside agent's actions and discard included), and set-routing is refused for every caller, the
 * panel's too, because the run is pinned to one account. Only the panel (no caller) and the spare-time service act.
 * Nothing restarts or lands a spare-time job either, for the panel as well: its claim is handed back and the ticket is back
 * with Linear, so a restarted job would run unreported and block the next approval. Approving again in Linear is the way on.
 *
 * Runs Harness started for named files (`HARNESS_RUN_PARENT_ID`) have no owner session either, so they follow the
 * stranded-run rescue above: any session the queue did not spawn may adopt or cancel one.
 *
 * Set aside agent: the session James starts from the Set aside tab may also skip,
 * resume, retry the merge of, or merge without checks any job, in any folder. A
 * session he told to take the list over may do the same to the list's own jobs,
 * except merge without checks, which keeps its own rule for it (plan-queue-land-anyway-authority.ts).
 * Otherwise it is an ordinary session: it may start runs, adopt a run whose parent
 * session is gone, ask for a handover, and control a run it owns as its owner. It
 * clears empty jobs through plan-queue-set-aside.ts.
 */

import type { PlanQueueControlPayload } from '@contracts/schemas/plan-queue';
import { getLogger } from '../logging/logger';
import { isSpareTimeRun, SPARE_TIME_ACTOR, SPARE_TIME_APPROVE_AGAIN } from '../../shared/utils/spare-time-run';
import { isHarnessRun } from '../../shared/utils/harness-started-run';
import { SET_ASIDE_AGENT_ACTOR } from './plan-queue-state';
import type { PlanQueueRun } from './plan-queue.types';

const logger = getLogger('PlanQueueControlAuthority');

const NOT_PARENT = 'Only the session that started this Plan Queue run may do that';
export const SPARE_TIME_NO_SESSION_CONTROL = 'A spare-time run belongs to Harness and has no session that owns it. Only the Plan Queue page can control it.';
export const SPARE_TIME_NO_REROUTE = 'A spare-time run stays on the one account it was started on, so its routing cannot be changed.';

export type PlanQueueControlAction = PlanQueueControlPayload['action'] | 'authorize-repairs';

/** Control actions that would start a job's work again or merge it. */
const RESTART_OR_LAND_ACTIONS: ReadonlySet<PlanQueueControlAction> = new Set<PlanQueueControlAction>([
  'resume-item',
  'retry-landing',
  'land-anyway',
]);

/** Control actions another session may take once a run's parent session is gone. */
export const STRANDED_RESCUE_ACTIONS: ReadonlySet<PlanQueueControlAction> = new Set<PlanQueueControlAction>([
  'adopt',
  'cancel',
]);

/** Control actions any session the queue did not spawn may take, whoever owns the run. */
const DISCARD_ACTIONS: ReadonlySet<PlanQueueControlAction> = new Set<PlanQueueControlAction>([
  'discard-item',
  'restore-discarded',
]);

/** Control actions the Set aside agent may take on any run, besides those every session may take. */
const SET_ASIDE_AGENT_ACTIONS: ReadonlySet<PlanQueueControlAction> = new Set<PlanQueueControlAction>([
  ...DISCARD_ACTIONS,
  'skip-item',
  'resume-item',
  'retry-landing',
  'land-anyway',
]);

export interface PlanQueueCallerLookup {
  instanceExists(instanceId: string): boolean;
  isQueueInstance(instanceId: string): boolean;
  /** The session is a Set aside agent, or took over the list that holds the job this action is about. */
  sortsSetAside(instanceId: string, action: PlanQueueControlAction): boolean;
}

/** @param callerInstanceId set for MCP callers, who must be the run's parent session. */
export function assertPlanQueueParent(run: PlanQueueRun, callerInstanceId: string | undefined): void {
  if (callerInstanceId !== undefined && callerInstanceId !== run.parentInstanceId) {
    throw new Error(NOT_PARENT);
  }
}

/**
 * Authorise a control action and return the actor named in the items' audit
 * detail. Session resumes always name the caller, including the owner.
 */
export function authorizePlanQueueControl(
  run: PlanQueueRun,
  action: PlanQueueControlAction,
  callerInstanceId: string | undefined,
  lookup: PlanQueueCallerLookup,
): string {
  if (isSpareTimeRun(run)) {
    if (callerInstanceId !== undefined) throw new Error(SPARE_TIME_NO_SESSION_CONTROL);
    if (action === 'set-routing') throw new Error(SPARE_TIME_NO_REROUTE);
    if (RESTART_OR_LAND_ACTIONS.has(action)) throw new Error(SPARE_TIME_APPROVE_AGAIN);
  }
  if (action === 'request-handover') {
    if (!callerInstanceId || !lookup.instanceExists(callerInstanceId) || lookup.isQueueInstance(callerInstanceId)) {
      throw new Error('A handover request requires a live session that the queue did not spawn');
    }
    return `session ${callerInstanceId}`;
  }
  if (action === 'adopt') {
    if (lookup.instanceExists(run.parentInstanceId)) throw new Error('This run still has a live parent; it cannot be adopted');
    if (!callerInstanceId || !lookup.instanceExists(callerInstanceId) || lookup.isQueueInstance(callerInstanceId)) {
      throw new Error('Adopt requires a live session that the queue did not spawn');
    }
  }
  if (callerInstanceId === undefined) return 'James';
  const resume = action === 'resume' || action === 'resume-item';
  if (resume && (!callerInstanceId || !lookup.instanceExists(callerInstanceId) || lookup.isQueueInstance(callerInstanceId))) {
    throw new Error('Resume requires a live Harness session. Plan Queue workers, checkers, triage sessions and live-test children cannot resume work.');
  }
  // Checked before ownership so the audit trail names the agent, not James, on runs it started or adopted too.
  if (SET_ASIDE_AGENT_ACTIONS.has(action) && lookup.sortsSetAside(callerInstanceId, action)) {
    return `${SET_ASIDE_AGENT_ACTOR} (session ${callerInstanceId})`;
  }
  if (resume) {
    if (action === 'resume' && run.status === 'running' && run.holdReason && callerInstanceId !== run.parentInstanceId) {
      throw new Error('Only the owner or the Plan Queue page can clear a hold on a running queue.');
    }
    return `session ${callerInstanceId}`;
  }
  if (callerInstanceId === run.parentInstanceId) return 'James';
  if (DISCARD_ACTIONS.has(action) && !lookup.isQueueInstance(callerInstanceId)) {
    logger.info('Plan queue: a session other than the owner discarded or restored a job', { runId: run.id, action, callerInstanceId });
    return `session ${callerInstanceId}`;
  }
  const strandedRescuer = !lookup.instanceExists(run.parentInstanceId) && !lookup.isQueueInstance(callerInstanceId);
  if (strandedRescuer && STRANDED_RESCUE_ACTIONS.has(action)) {
    logger.warn('Plan queue: stranded-run rescue authorised for a session other than the parent', {
      runId: run.id,
      action,
      callerInstanceId,
      parentInstanceId: run.parentInstanceId,
    });
    return `session ${callerInstanceId}, because ${isHarnessRun(run) ? 'Harness started this run' : `the session that started the run (${run.parentInstanceId}) no longer exists`}`;
  }
  throw new Error(strandedRescuer
    ? `${NOT_PARENT}. ${isHarnessRun(run) ? 'Harness started this run' : 'That session no longer exists'}. Use action "adopt" to take over owner duties. Resume needs no takeover. Cancel only if James asked you to stop it.`
    : NOT_PARENT);
}

/** The service's own stop of a spare-time run, named in the items' audit detail. Any other run or action is refused. */
export function authorizeSpareTimeStop(run: PlanQueueRun, action: PlanQueueControlAction): string {
  if (!isSpareTimeRun(run) || action !== 'cancel') throw new Error('The spare-time service may only stop a spare-time run.');
  return SPARE_TIME_ACTOR;
}
