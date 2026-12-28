import { generateId } from '../../shared/utils/id-generator';
import type { InstanceSendInputOptions } from '../instance/instance-input-cancellation';
import { getInputTurnRegistry } from '../instance/input-turn-registry';
import type { PlanQueueInstancePort } from './plan-queue-host';

/** Cost-log purpose of a turn the queue starts in the chat that owns a run (a notice, question or run summary). */
export const PLAN_QUEUE_PARENT_PURPOSE = 'plan-queue-parent';

/** Send options for any queue message to a run's owner: the turn it starts is costed as queue reporting, not as that chat's own work. */
export function planQueueParentSendOptions(
  extra: Pick<InstanceSendInputOptions, 'userMessageId'> = {},
): InstanceSendInputOptions {
  return {
    automatedInput: true,
    internalSource: 'plan-queue',
    ...extra,
    turnCostTag: { purpose: PLAN_QUEUE_PARENT_PURPOSE, internalSource: 'plan-queue' },
  };
}

/** Sends a session a queue report, which does not take the place of the last message James typed there (`InputTurnRegistry.expectNotice`). */
export async function sendQueueNotice(instances: Pick<PlanQueueInstancePort, 'sendInput'>, instanceId: string, text: string): Promise<void> {
  const userMessageId = generateId();
  getInputTurnRegistry().expectNotice(instanceId, userMessageId);
  try { await instances.sendInput(instanceId, text, undefined, planQueueParentSendOptions({ userMessageId })); }
  catch (error) { getInputTurnRegistry().dropNotice(instanceId, userMessageId); throw error; }
}
