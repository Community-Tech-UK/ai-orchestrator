/** Run controls serialize status changes, so Resume cannot overtake a Pause checkpoint. */
import type { PlanQueueControlPayload } from '@contracts/schemas/plan-queue';
import { getLogger } from '../logging/logger';
import { changeRunRouting, type PlanQueueRunRoutingChangeHost } from './plan-queue-run-routing-change';
import type { PlanQueueRoutingDeps } from './plan-queue-routing';
import { noteCapabilityControl } from './plan-queue-capability-control';
import { HARNESS_ACTOR } from './plan-queue-state';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';

const logger = getLogger('PlanQueueRunControl');
type RunPayload = Extract<PlanQueueControlPayload, { runId: string }>;
export interface PlanQueueRunControlHost extends PlanQueueRunRoutingChangeHost {
  /** Routing, the folder's branch and the start checks, before a paused run carries on. */
  preflightResume(run: PlanQueueRun): Promise<void>;
  resumeRun(run: PlanQueueRun, actor: string): void;
  getRun(id: string): PlanQueueRun;
  authorize(run: PlanQueueRun, action: RunPayload['action'], caller?: string): string;
  cancel(run: PlanQueueRun, actor: string): Promise<void>;
  adopt(run: PlanQueueRun, caller?: string): void;
  requestHandover(run: PlanQueueRun, caller?: string): Promise<void>;
  handover(run: PlanQueueRun, targetInstanceId: string, caller?: string): void;
  routing?: PlanQueueRoutingDeps;
}

/** Record one run event on its first job. A same-state event does not count as a job restarting. */
export function saveResumedRun(host: PlanQueueFlowHost & { announceRun(id: string): void }, run: PlanQueueRun, actor: string): void {
  host.store.inTransaction(() => {
    const item = host.store.listItems(run.id)[0];
    if (item) host.history.recordEvent({
      runId: run.id, itemId: item.id, fromState: item.state, toState: item.state,
      reason: 'run-resumed', detailHead: `Run resumed by ${actor}.`, round: item.round, tokens: 0,
    });
    host.store.upsertRun({ ...run, status: 'running', holdReason: null });
    if (actor !== HARNESS_ACTOR) noteCapabilityControl(host, run.id, 'resume', null);
  });
  host.announceRun(run.id);
}

export class PlanQueueRunControl {
  private readonly locks = new Map<string, Promise<void>>();
  isControlling(runId: string): boolean { return this.locks.has(runId); }

  control(payload: RunPayload, caller: string | undefined, host: PlanQueueRunControlHost): Promise<void> {
    const previous = this.locks.get(payload.runId) ?? Promise.resolve();
    // sendInput may await the owner's whole turn, including its handover call.
    // Wait earlier controls, but never hold this run's lock while notifying it.
    if (payload.action === 'request-handover') return previous.then(async () => {
      const run = host.getRun(payload.runId);
      host.authorize(run, payload.action, caller);
      await host.requestHandover(run, caller);
    });
    const result = previous.then(async () => {
      const run = host.getRun(payload.runId);
      const actor = host.authorize(run, payload.action, caller);
      switch (payload.action) {
        case 'pause':
          if (run.status !== 'running' && run.status !== 'paused') break;
          host.upsertRun({ ...run, status: 'paused' });
          await host.holdRun(host.getRun(run.id));
          logger.info('Plan queue run paused', { runId: run.id, actor });
          break;
        case 'resume':
          if (run.status === 'running' && run.holdReason) { host.resumeRun(run, actor); break; }
          if (run.status !== 'paused') break;
          await host.preflightResume(run);
          // Retry an interrupted checkpoint/revert before allowing the scheduler to run.
          await host.holdRun(run);
          // The session may have lost its right to while the run was being checked.
          host.authorize(host.getRun(run.id), payload.action, caller);
          host.resumeRun(host.getRun(run.id), actor);
          logger.info('Plan queue run resumed', { runId: run.id, actor });
          break;
        case 'set-routing':
          await changeRunRouting(host, run, payload.routing, caller ? 'parent' : 'panel', payload.moveInProgress, host.routing);
          break;
        case 'cancel': await host.cancel(run, actor); break;
        case 'adopt': host.adopt(run, caller); break;
        case 'handover': host.handover(run, payload.targetInstanceId, caller); break;
      }
      host.requestPump();
    });
    const tail = result.then(() => undefined, () => undefined);
    this.locks.set(payload.runId, tail);
    void tail.then(() => {
      if (this.locks.get(payload.runId) === tail) { this.locks.delete(payload.runId); host.requestPump(); }
    });
    return result;
  }
}
