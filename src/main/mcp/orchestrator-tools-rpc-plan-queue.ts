import {
  PLAN_QUEUE_CLI_METHODS, PlanQueueCliDiscardPayloadSchema, PlanQueueCliDiscardResultSchema, PlanQueueCliMovePayloadSchema, PlanQueueCliMoveResultSchema,
  PlanQueueCliStartTicketsPayloadSchema, PlanQueueCliStartTicketsResultSchema, PlanQueueCliStatusPayloadSchema, PlanQueueCliStatusViews,
} from './plan-queue-cli-contracts';
import type { PlanQueueToolOperations } from './plan-queue-tools';

/** The ticket start, loaded on use so the app's services stay out of this module's graph (see that file's header). */
export type TicketCommandStarter = (callerInstanceId: string, identifiers: readonly string[]) => Promise<unknown>;
const defaultTicketStarter: TicketCommandStarter = async (callerInstanceId, identifiers) => {
  const { startTicketsFromCommand } = await import('../plan-queue/plan-queue-ticket-command-start');
  return startTicketsFromCommand(callerInstanceId, identifiers);
};

export function isPlanQueueCliRpcMethod(method: string): boolean {
  return Object.values(PLAN_QUEUE_CLI_METHODS).some(value => value === method);
}

/**
 * The provider may get only a preview. Keep this request's snapshot until the normal
 * status tool finishes its caller checks and evidence capture, then select the CLI
 * fields from that same read. Never parse a preview or fetch a second, newer queue.
 */
export async function readPlanQueueCliStatus(payload: Record<string, unknown>, operations: PlanQueueToolOperations | null,
  invokeStatus: (queue: PlanQueueToolOperations) => Promise<unknown>): Promise<unknown> {
  if (!operations) throw new Error('Plan Queue is unavailable');
  const { view } = PlanQueueCliStatusPayloadSchema.parse(payload);
  let snapshot: unknown;
  await invokeStatus({
    ...operations,
    async status(caller) {
      snapshot = await operations.status(caller);
      return snapshot;
    },
  });
  return PlanQueueCliStatusViews[view].parse(snapshot);
}

/** `callerInstanceId` is the RPC-authenticated session, never a payload field. */
export async function dispatchPlanQueueCliRpc(method: string, callerInstanceId: string, payload: Record<string, unknown>,
  operations: PlanQueueToolOperations | null, startTickets: TicketCommandStarter = defaultTicketStarter): Promise<unknown> {
  if (!operations) throw new Error('Plan Queue is unavailable');
  if (method === PLAN_QUEUE_CLI_METHODS.startTickets) {
    // A queue session may not own a run, and a live-test child is offered no queue controls.
    if (operations.isQueueInstance(callerInstanceId)) throw new Error('Plan Queue workers, checkers and triage cannot start a run.');
    const { identifiers } = PlanQueueCliStartTicketsPayloadSchema.parse(payload);
    return PlanQueueCliStartTicketsResultSchema.parse(await startTickets(callerInstanceId, identifiers));
  }
  if (method === PLAN_QUEUE_CLI_METHODS.discard) {
    const { itemIds } = PlanQueueCliDiscardPayloadSchema.parse(payload);
    return PlanQueueCliDiscardResultSchema.parse(await operations.discardItems(callerInstanceId, itemIds));
  }
  if (method !== PLAN_QUEUE_CLI_METHODS.move) throw new Error('Unknown plan-queue command');
  const { runId, targetInstanceId } = PlanQueueCliMovePayloadSchema.parse(payload);
  const { ownerInstanceId } = await operations.moveRun(callerInstanceId, runId, targetInstanceId ?? callerInstanceId);
  return PlanQueueCliMoveResultSchema.parse({ runId, ownerInstanceId: ownerInstanceId === callerInstanceId ? null : ownerInstanceId });
}
