import type { PlanQueueItemDto, PlanQueueRunDto, PlanQueueStateChangedEvent } from '@contracts/schemas/plan-queue';
import { getPlanQueueCoordinator } from '../plan-queue/plan-queue-coordinator';
import type { MobilePlanQueueItemDto, MobilePlanQueueRunDto } from '../../shared/types/mobile-gateway.types';
import { waitsForDirectChangeChoice } from '../../shared/types/mobile-gateway.types';
import { isSpareTimeRun } from '../../shared/utils/spare-time-run';
import { MobileRouteError } from './mobile-gateway-http-utils';
import type { GatewayPlanQueueSource } from './mobile-gateway-plan-queue-handlers';

function titleOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

function canResume(item: Pick<PlanQueueItemDto, 'state' | 'parkReason' | 'discardedAt' | 'question'>): boolean {
  return item.state === 'parked' && item.discardedAt == null && !item.question?.jamesOnly && !waitsForDirectChangeChoice(item);
}

export function projectPlanQueueItem(item: PlanQueueItemDto): MobilePlanQueueItemDto {
  return {
    id: item.id,
    runId: item.runId,
    title: item.title ?? titleOf(item.sourceRef),
    sourceRef: item.sourceRef,
    state: item.state,
    round: item.round,
    question: item.question,
    answer: item.answer,
    parkReason: item.parkReason,
    detail: item.detail,
    verdict: item.verdict?.verdict ?? null,
    workerInstanceId: item.workerInstanceId,
    updatedAt: item.updatedAt,
  };
}

export function projectPlanQueueRun(run: PlanQueueRunDto): MobilePlanQueueRunDto {
  return {
    id: run.id,
    kind: run.kind,
    status: run.status,
    workspaceCwd: run.workspaceCwd,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    workerProvider: run.workerProvider,
    workerModel: null,
    items: run.items.map(item => ({
      ...projectPlanQueueItem(item),
      canResume: !isSpareTimeRun(run) && canResume(item),
    })),
  };
}

export function createLivePlanQueueSource(): GatewayPlanQueueSource {
  const coordinator = getPlanQueueCoordinator();
  const resumeItem = (itemId: string) => coordinator.control({ action: 'resume-item', itemId }, undefined, 'mobile');
  const list = () => coordinator.isInitialized() ? coordinator.listRunDtos(50).map(projectPlanQueueRun) : [];
  return {
    list,
    async answer(itemId, optionId) {
      await coordinator.answer(itemId, { optionId });
    },
    async control(id, action) {
      if (action === 'resume-item') {
        if (!canResume(coordinator.getItem(id))) {
          throw new MobileRouteError('This job cannot be resumed here. Check the Plan Queue page.', 409);
        }
        await resumeItem(id);
      } else {
        await coordinator.control({ action, runId: id });
      }
    },
    async chooseDirectChange(itemId, choice) {
      if (!waitsForDirectChangeChoice(coordinator.getItem(itemId))) {
        throw new MobileRouteError('This job is not waiting for a choice about a direct change', 409);
      }
      // No caller, as from the Plan Queue page: only James's own controls may take the job's version.
      if (choice === 'take-job-version') await coordinator.control({ action: 'land-anyway', itemId });
      else await resumeItem(itemId);
    },
    diffstat(itemId) {
      return coordinator.diffstat(itemId);
    },
    // Kept even with no phone connected: the item states it tracks decide the "needs an answer" push notifications.
    subscribe(listener) {
      const onChange = (event: PlanQueueStateChangedEvent) => {
        listener(event.runId, event.run ? projectPlanQueueRun(event.run) : null);
      };
      coordinator.on('state-changed', onChange);
      return () => coordinator.removeListener('state-changed', onChange);
    },
  };
}
