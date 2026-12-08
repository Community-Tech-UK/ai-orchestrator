import type { InstanceSendInputOptions } from '../instance/instance-input-cancellation';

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
