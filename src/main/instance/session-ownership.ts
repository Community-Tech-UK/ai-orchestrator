import type { Instance, SessionOwnership } from '../../shared/types/instance.types';
import type { AccountInvocationOrigin } from '../../shared/types/provider-account.types';
import type { LifecycleDependencies } from './instance-lifecycle.types';

/** A fork can reuse the history thread and a provider switch can change the provider session. */
export function sessionOwnerId(instance: Instance): string {
  return instance.sessionOriginId ?? instance.id;
}

/** Apply automatic account rules without marking an ordinary chat as unattended.
 * A trial names its leased account at startup. A provider swap clears that choice. */
export function sessionAccountOrigin(
  session?: Pick<Instance, 'agentOpenedBy' | 'accountProfileId' | 'accountRouteOrigin' | 'metadata'>,
): AccountInvocationOrigin {
  const origin = session?.accountRouteOrigin ?? (session?.metadata?.['automationId'] ? 'automation' : 'interactive');
  if (origin !== 'interactive' || !session?.agentOpenedBy) return origin;
  return session.agentOpenedBy.kind === 'trial' && session.accountProfileId ? 'interactive' : 'internal';
}

/** All restore paths register here, including recovery instances still hidden from public lookup. */
export function claimSessionOwnership(
  instance: Instance, ownership: SessionOwnership, forEachInstance: LifecycleDependencies['forEachInstance'],
): void {
  if (ownership.sessionOriginId) {
    let claimed = false;
    // Even a failed or terminated instance can restart in place until it is removed.
    forEachInstance(other => {
      if (sessionOwnerId(other) === ownership.sessionOriginId) claimed = true;
    });
    // A second copy can neither act as the original opener nor be controlled by its opener.
    if (claimed) return;
  }
  attachSessionOwnership(instance, ownership);
}

/** Keep these main-process fields out of object spreads, including IPC and copies of live instances. */
export function attachSessionOwnership(instance: Instance, ownership: SessionOwnership): void {
  if (ownership.sessionOriginId) {
    Object.defineProperty(instance, 'sessionOriginId', { value: ownership.sessionOriginId });
  }
  if (ownership.agentOpenedBy) {
    Object.defineProperty(instance, 'agentOpenedBy', { value: Object.freeze({ ...ownership.agentOpenedBy }) });
  }
}

/** A trial lease ends at restart. Never restore the lease's authority from a saved chat. */
export function ownershipForRestart(instance: Instance): SessionOwnership {
  return {
    sessionOriginId: sessionOwnerId(instance),
    ...(instance.agentOpenedBy?.kind === 'project' ? { agentOpenedBy: instance.agentOpenedBy } : {}),
  };
}

/** Only read our own explicit fields. Never pass a stored object wholesale as creation options. */
export function restoredOwnership(saved?: SessionOwnership): SessionOwnership {
  if (typeof saved?.sessionOriginId !== 'string' || !saved.sessionOriginId.trim()) return {};
  const opener = saved.agentOpenedBy;
  return {
    sessionOriginId: saved.sessionOriginId,
    ...(opener?.kind === 'project' && typeof opener.ownerId === 'string' && opener.ownerId.trim()
      ? { agentOpenedBy: { kind: opener.kind, ownerId: opener.ownerId } } : {}),
  };
}
