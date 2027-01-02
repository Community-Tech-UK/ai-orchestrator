import { WindowsJobRequest, WindowsJobResult } from './windows-job';
import { parseBoundedServiceRpcResponse } from './worker-node-connection-helpers';
import { COORDINATOR_TO_NODE } from './worker-node-rpc';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';

interface JobDispatch {
  enabled: boolean;
  trial: boolean;
  thread(instanceId: string): string | undefined;
  resolve(id: string): WorkerNodeInfo;
  send(id: string, method: string, payload: WindowsJobRequest, timeout: number): Promise<unknown>;
}

export async function dispatchWindowsJob(payload: WindowsJobRequest, deps: JobDispatch) {
  // The authenticated instance rotates on restore. The history thread survives it.
  const session = deps.thread(payload.session);
  if (!session) throw new Error('Windows jobs need a saved Harness conversation.');
  const parsed = WindowsJobRequest.parse({ ...payload, session });
  const { request } = parsed;
  if (request.environment !== (deps.trial ? 'trial' : 'production')) throw new Error('Wrong Windows job environment.');
  if (!deps.enabled && ['propose', 'resume'].includes(request.operation)) throw new Error('Administrator actions are off.');
  const worker = deps.resolve(request.node);
  if (worker.id !== request.node) throw new Error('Use the exact worker id from list_remote_nodes.');
  if (worker.capabilities.platform !== 'win32') return { status: 'unsupported', progress: 'Select a Windows worker.' };
  let reply: unknown;
  try {
    reply = await deps.send(worker.id, COORDINATOR_TO_NODE.WINDOWS_JOB, parsed, 15_000);
  } catch (error) {
    if (error instanceof Error && /unknown method|method not found/i.test(error.message)) {
      return { status: 'unsupported', progress: 'This worker build does not support Windows jobs.' };
    }
    throw new Error('Windows did not confirm the result. Reconnect and check the same job before retrying.');
  }
  const result = parseBoundedServiceRpcResponse(WindowsJobResult, reply);
  if (!['unsupported', 'unavailable'].includes(result.status)
    && result.id !== ('id' in request ? request.id : undefined)) throw new Error('Wrong Windows job receipt.');
  return result;
}
