/**
 * The one rule for "this session is unattended work": a Plan Queue run, a loop, an automation, or anything started on
 * their behalf. Observation capture skips such sessions, and the spare-usage service does not count them as James using
 * an account, so both ask here instead of keeping their own copy.
 *
 * Unattended means: the event or the session (or any parent of it) carries one of the machine metadata keys, or an
 * account route origin other than `interactive`, or the caller's own check says so (the observation runtime passes
 * "this chat is an active loop").
 */
import type { Instance } from '../../shared/types/instance.types';

/** Metadata keys only machine-started sessions carry. */
export const MACHINE_METADATA_KEYS = ['planQueueRunId', 'planQueueRole', 'loopRunId', 'loopId', 'automationId', 'automationRunId'] as const;

export interface UnattendedSessionLookup {
  /** The session, or undefined once it is gone. */
  getInstance(id: string): Pick<Instance, 'accountRouteOrigin' | 'metadata' | 'parentId'> | undefined;
  /** An extra "this session is a machine's" check, such as an active loop chat. */
  isMachineSession?(id: string): boolean;
}

/** `metadata` is what the event itself carries, if anything; the session's own metadata is read through `lookup`. */
export function isUnattendedSession(
  instanceId: string | undefined,
  metadata: Record<string, unknown>,
  lookup: UnattendedSessionLookup,
): boolean {
  if (MACHINE_METADATA_KEYS.some(key => metadata[key] !== undefined)) return true;
  const visited = new Set<string>();
  let id = instanceId;
  while (id && !visited.has(id)) {
    visited.add(id);
    if (lookup.isMachineSession?.(id)) return true;
    const instance = lookup.getInstance(id);
    if (!instance) break;
    if ((instance.accountRouteOrigin && instance.accountRouteOrigin !== 'interactive')
      || MACHINE_METADATA_KEYS.some(key => instance.metadata?.[key] !== undefined)) return true;
    id = instance.parentId ?? undefined;
  }
  return false;
}
