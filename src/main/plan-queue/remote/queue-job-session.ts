import { COORDINATOR_TO_NODE } from '../../remote-node/worker-node-rpc';
import { sendServiceRpc } from '../../remote-node/service-rpc-client';
import type { RemoteCliAdapter } from '../../cli/adapters/remote-cli-adapter';
import type { PlanQueueFlowHost } from '../plan-queue-host';
import type { PlanQueueStore } from '../plan-queue-store';

/** Stop a session that may still run on a computer (a restart here lost track of it), by the id that computer gave it. The caller catches. */
export async function terminateRemoteSession(nodeId: string, sessionId: string): Promise<void> {
  await sendServiceRpc(nodeId, COORDINATOR_TO_NODE.INSTANCE_TERMINATE, { instanceId: sessionId }, 15_000);
}

/**
 * Keep the id the other computer uses for a worker's session up to date: moving a session to another account or model
 * restarts it there under a new id. Neither this Mac's id nor the provider's own id for the conversation has to match it.
 */
export function noteSessionThere(host: { store: Pick<PlanQueueStore, 'getItem'> } & Pick<PlanQueueFlowHost, 'roleOf' | 'save'>,
  instanceId: string, adapter: object | undefined): void {
  const role = host.roleOf(instanceId);
  if (role?.role !== 'worker' || !adapter || !('getRemoteInstanceId' in adapter)) return;
  const sessionId = (adapter as RemoteCliAdapter).getRemoteInstanceId();
  const item = host.store.getItem(role.itemId);
  if (!sessionId || !item?.remote || item.remote.instanceId !== instanceId || item.remote.sessionId === sessionId) return;
  host.save({ ...item, remote: { ...item.remote, sessionId } });
}
