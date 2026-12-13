import type { PlanQueueTurnOutcome } from './plan-queue-instance-tracker';
import type { PlanQueueCapabilityService } from './plan-queue-capability-service';
import type { PlanQueueItemFlow } from './plan-queue-item-flow';
import { getLogger } from '../logging/logger';

const logger = getLogger('PlanQueueRepairWait');
const FALLBACK = 'Waiting for its linked capability repair. The original acceptance check remains open.';

/**
 * A worker or checker turn ended on a job that waits for a capability repair. The job is set aside saying what is
 * needed. A checker's review is stored first, like any other round, but no fix round or landing follows it.
 */
export async function parkWaitingForRepair(flow: Pick<PlanQueueItemFlow, 'park' | 'onVerifierOutcome'>, capabilities: PlanQueueCapabilityService,
  role: { role: 'worker' | 'verifier'; itemId: string }, instanceId: string, outcome: PlanQueueTurnOutcome): Promise<void> {
  const named = capabilities.waitingDetail(role.itemId);
  if (!named) logger.warn('A job waits for a repair but no reported gap names what is needed', { itemId: role.itemId });
  const detail = named ?? FALLBACK;
  if (role.role === 'verifier') await flow.onVerifierOutcome(instanceId, outcome, detail);
  else await flow.park(role.itemId, 'needs-setup', detail);
}
