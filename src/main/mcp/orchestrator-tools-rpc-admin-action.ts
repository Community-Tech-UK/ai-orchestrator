import { ADMIN_ACTION_CLI_METHODS, AdminActionCliPayloadSchema } from './admin-action-cli';
import { defaultAdminActionOperations, runAdminAction, type AdminActionOperations } from '../admin-actions/admin-action-service';

export function isAdminActionCliRpcMethod(method: string): boolean {
  return Object.values(ADMIN_ACTION_CLI_METHODS).some(value => value === method);
}

/**
 * Agents may ask for an allow-listed administrator action. The allow-list, the Settings switch and James's approval
 * are all checked before anything is elevated or any machine is contacted; see `runAdminAction`.
 */
export async function dispatchAdminActionCliRpc(
  method: string,
  instanceId: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
  injected?: AdminActionOperations,
): Promise<unknown> {
  if (method !== ADMIN_ACTION_CLI_METHODS.run) throw new Error('Unknown admin-action command');
  // The shape is checked here; the allow-list inside runAdminAction does the real refusing, and logs it.
  const shaped = AdminActionCliPayloadSchema.safeParse(payload);
  return runAdminAction(instanceId, shaped.success ? shaped.data : null, signal, injected ?? await defaultAdminActionOperations());
}
