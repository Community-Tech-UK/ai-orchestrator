/**
 * A scheduled job's session on a worker reporting its result (LT-1237). The worker's own `automation_result` tool
 * server sends it here through the worker agent; see `src/worker-agent/worker-automation-result.ts`.
 *
 * Remote-node code does not reach the automation runner itself: the app wires a recorder in at startup. The recorder
 * is told which node asked, so it can refuse an instance that is not placed on that node.
 */
import { z } from 'zod/v4';
import { AutomationResultSchema, type AutomationResult } from '@contracts/schemas/automation';
import { createRpcError, createRpcResponse, RPC_ERROR_CODES, type RpcRequest } from './worker-node-rpc';
import type { RpcRequestResponder } from './worker-node-connection';
import type { ExecutionLocation } from '../../shared/types/worker-node.types';

export const AutomationResultRelayParamsSchema = z.object({
  owningInstanceId: z.string().min(1).max(200),
  result: AutomationResultSchema,
});

export type RemoteAutomationResultRecorder = (nodeId: string, owningInstanceId: string, result: AutomationResult) => unknown;

let recorder: RemoteAutomationResultRecorder | null = null;

export function setRemoteAutomationResultRecorder(next: RemoteAutomationResultRecorder | null): void {
  recorder = next;
}

/** Records a worker's report only for an instance placed on that worker; the rest of the checks are the runner's. */
export function placedOnNodeRecorder(
  executionLocationOf: (instanceId: string) => ExecutionLocation | undefined,
  record: (instanceId: string, result: AutomationResult) => unknown,
): RemoteAutomationResultRecorder {
  return (nodeId, instanceId, result) => {
    const location = executionLocationOf(instanceId);
    if (location?.type !== 'remote' || location.nodeId !== nodeId) {
      throw new Error('This session is not placed on this worker, so its result cannot be recorded.');
    }
    return record(instanceId, result);
  };
}

/** Params were validated against `AutomationResultRelayParamsSchema` by the router. */
export function handleRemoteAutomationResult(nodeId: string, request: RpcRequest, respond: RpcRequestResponder): void {
  if (!recorder) {
    respond(createRpcError(request.id, RPC_ERROR_CODES.INTERNAL_ERROR, 'This Harness cannot record scheduled job results yet.'));
    return;
  }
  const params = AutomationResultRelayParamsSchema.parse(request.params);
  respond(createRpcResponse(request.id, recorder(nodeId, params.owningInstanceId, params.result)));
}
