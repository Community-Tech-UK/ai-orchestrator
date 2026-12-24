import { randomUUID } from 'node:crypto';
import { QueueReadOnlyRequest, QueueReadOnlyResponse, type ReadOnlyRequest } from '../../remote-node/queue-read-only-rpc';
import { COORDINATOR_TO_NODE } from '../../remote-node/worker-node-rpc';
import { getWorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { sendServiceRpc } from '../../remote-node/service-rpc-client';

export async function requestQueueReadOnly(args: Omit<ReadOnlyRequest, 'version' | 'requestId'>): Promise<string> {
  const node = getWorkerNodeRegistry().getNode(args.nodeId);
  if (node?.status !== 'connected' || node.capabilities.queueReadOnly !== 1 || node.capabilities.queueJobs !== 1) {
    throw new Error('Waiting for an updated worker that can run a session without tools.');
  }
  const request = QueueReadOnlyRequest.safeParse({ ...args, requestId: randomUUID(), version: 1 });
  if (!request.success) throw new Error('This request does not fit a read-only session.');
  const sent = request.data;
  let raw: unknown;
  try { raw = await sendServiceRpc(args.nodeId, COORDINATOR_TO_NODE.QUEUE_READ_ONLY, sent, 6 * 60_000); }
  catch { throw new Error('The selected computer could not finish the read-only session. Check its connection and Claude sign-in.'); }
  const reply = QueueReadOnlyResponse.safeParse(raw);
  if (!reply.success || reply.data.requestId !== sent.requestId || reply.data.nodeId !== sent.nodeId
    || reply.data.role !== sent.role || reply.data.binding !== sent.binding
    || reply.data.profileId !== sent.profileId || reply.data.model !== sent.model) {
    throw new Error('The answer did not match this read-only session.');
  }
  return reply.data.output;
}
