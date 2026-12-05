/**
 * Per-instance registry of sessions that work on a Linear ticket (`isLinearRunSession`).
 *
 * Same shape and reasoning as `contained-execution-scoping.ts`: spawn-time consumers (the adapter factory) hold no
 * instance state, so `createInstance` writes the flag here, every spawn and respawn path reads it back by instance id
 * (`createCliAdapter`), and `InstanceManager` clears it on removal. Unlike that registry it has no size limit: dropping
 * an entry would give a live session Linear's tools at its next respawn.
 */

const linearRunInstances = new Set<string>();

export function setInstanceLinearRun(instanceId: string, linearRun: boolean): void {
  if (linearRun) linearRunInstances.add(instanceId);
  else linearRunInstances.delete(instanceId);
}

export function isInstanceLinearRun(instanceId: string | undefined): boolean {
  return instanceId !== undefined && linearRunInstances.has(instanceId);
}

export function removeInstanceLinearRun(instanceId: string): void {
  linearRunInstances.delete(instanceId);
}

export function _resetLinearRunScopingForTesting(): void {
  linearRunInstances.clear();
}
