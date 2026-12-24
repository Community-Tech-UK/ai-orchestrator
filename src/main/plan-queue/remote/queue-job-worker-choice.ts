import { mergePlanQueueAccountRules } from '../plan-queue-account-rules';
import { chooseQueueWorker, queueWorkerChoices } from '../plan-queue-routing';
import { defaultPlanQueueRouteUsage } from '../plan-queue-route-usage';
import type { PlanQueueRun, PlanQueueItem } from '../plan-queue.types';
import type { PlanQueueAccountRules, PlanQueueRouteChoice } from '@contracts/schemas/plan-queue';

/** Resolve a run's ordinary ranked choices once per pass. Step-up and usage moves
 * each have their own single choice, handled by queueWorkerChoices at dispatch. */
export async function rankedQueueWorker(run: PlanQueueRun, rules: PlanQueueAccountRules): Promise<PlanQueueRouteChoice | null> {
  const usage = defaultPlanQueueRouteUsage();
  const choices = queueWorkerChoices({ workingDirectory: run.workspaceCwd, metadata: { planQueueRole: 'worker' } }, run);
  const accountRules = mergePlanQueueAccountRules(rules, run.config.capabilityRepairAccountRules);
  return chooseQueueWorker(choices, (choice, origin, options) => usage(choice, origin, { ...options, accountRules }),
    run.id, run.workspaceCwd);
}

export function workerRun(item: PlanQueueItem, run: PlanQueueRun, chosen: PlanQueueRouteChoice | undefined): PlanQueueRun {
  const routing = run.config.routing;
  if (!routing || routing.workers.length < 2 || item.usageMove?.worker || item.steppedUpAt && routing.stepUp) return run;
  if (!chosen || !routing.workers.some(choice => JSON.stringify(choice) === JSON.stringify(chosen))) {
    throw new Error('Waiting for the current worker choice.');
  }
  return { ...run, config: { ...run.config, routing: { ...routing, workers: [chosen] } } };
}
