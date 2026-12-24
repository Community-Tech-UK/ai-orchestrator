import { requireOwnWorkFolder } from './plan-queue-spawn-guard';
import type { InstanceProvider } from '../../shared/types/instance.types';
import { PLAN_QUEUE_WORKSPACE_KEY } from '../../shared/utils/worktree-project-path';
import { workSourceFor } from './plan-queue-work-sources';
import { forRemoteJob } from './plan-queue-prompts';
import type { PlanQueueFlowHost, PlanQueueInstancePort } from './plan-queue-host';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { QueueLiveMismatch, QueueLiveWait } from './remote/queue-live';
import { recordWorkerReport } from './plan-queue-worker-report';
import { getLogger } from '../logging/logger';

export async function launchQueueWorker(host: PlanQueueFlowHost, item: PlanQueueItem, run: PlanQueueRun, prompt: string, continuePrompt?: string) {
  const workingDirectory = await requireOwnWorkFolder(item, run.workspaceCwd);
  // A job on another computer works in its folder there, and has no Harness tools, so its prompts name a report file.
  host.remote?.assertDestination(item, item.remote?.nodeId);
  const far = host.remote?.spawnConfig(item, run.workerProvider ?? undefined);
  if (far) { prompt = forRemoteJob(prompt); continuePrompt = continuePrompt === undefined ? undefined : forRemoteJob(continuePrompt); }
  const instance = await host.instances.createInstance({
    displayName: `Queue · ${workSourceFor(item.sourceKind).displayName(item)}`,
    isRenamed: true,
    parentId: host.liveParentId(run),
    workingDirectory,
    ...far,
    initialPrompt: prompt,
    ...(run.workerProvider ? { provider: run.workerProvider as InstanceProvider } : {}),
    ...(run.workerModel ? { modelOverride: run.workerModel } : {}),
    yoloMode: true,
    // A handed-over document's every later worker takes the run's step-up choice (`queueWorkerChoices`).
    metadata: { planQueueLargeDocument: workSourceFor(item.sourceKind).isLarge(item), planQueueRunId: run.id, planQueueItemId: item.id, planQueueRole: 'worker', planQueueRound: item.round, ...(run.kind === 'livetests' || run.config.capabilityRepairId ? { planQueueLiveChecks: true } : {}), ...(continuePrompt ? { planQueueContinuePrompt: continuePrompt } : {}), ...(far ? { [PLAN_QUEUE_WORKSPACE_KEY]: run.workspaceCwd } : {}), ...(item.steppedUpAt ? { planQueueSteppedUp: true } : {}) },
  });
  return { instance, sent: { prompt, continuePrompt } };
}

/** Dispatch after registration, outside the item lock. A stopped or superseded assignment cannot publish evidence. */
export function watchLiveResult(host: PlanQueueFlowHost, item: PlanQueueItem,
  instance: Awaited<ReturnType<PlanQueueInstancePort['createInstance']>>, complete: (id: string) => Promise<void>,
  lock: (action: () => Promise<void>) => Promise<void>, stop: (id: string) => Promise<void>, backOff: () => void,
  park: (current: PlanQueueItem, reason: string) => Promise<void>): void {
  const { id } = instance;
  void instance.queueReadOnly!().then(report => {
    if (!report || report.item_id !== item.id) throw new Error('The test computer did not return a matching report.');
    if (!host.roleOf(id) || host.getRun(item.runId).status !== 'running') return;
    recordWorkerReport(host, id, report);
    return complete(id);
  }).catch((error: unknown) => lock(async () => {
    const current = host.getItem(item.id);
    if (current.workerInstanceId !== id || !host.roleOf(id) || current.round !== item.round) return;
    if (error instanceof QueueLiveMismatch) return park(current, error.message);
    await stop(id);
    backOff();
    host.remote!.waitForComputer(current, error instanceof QueueLiveWait ? error.message : 'Waiting for a disposable test copy and a confirmed report from the selected computer.');
    host.requestPump();
  })).finally(() => host.remote?.finishLive(item.id, id))
    .catch(() => getLogger('QueueLive').warn('Could not finish a live check. Its folder has been kept.'));
}
