/**
 * Which live-test queue item a session works for, for tools that must be limited to one (`codex_test_profile`).
 * A queue worker or checker whose run is still running and is a live-test run, a capability repair run, or an ordinary
 * plans run whose own item a repair was linked to (`repairItemId`, when the repository's owner queues the repair plan in
 * their own run). In that last case only the linked item's sessions get a scope, not the rest of the run. A triage
 * agent, an ordinary session and a finished run have no scope.
 */

import type { PlanQueueRun } from './plan-queue.types';

export interface LivetestScope {
  runId: string;
  itemId: string;
}

export interface LivetestScopeHost {
  getInstance(instanceId: string): { metadata?: Record<string, unknown> } | undefined;
  /** Null when the run does not exist. */
  findRun(runId: string): Pick<PlanQueueRun, 'status' | 'kind' | 'config'> | null | undefined;
  /** Whether a capability repair names this item as its own (`repairItemId`). */
  isRepairItem(itemId: string): boolean;
}

export function livetestScopeOf(host: LivetestScopeHost, instanceId: string): LivetestScope | null {
  const metadata = host.getInstance(instanceId)?.metadata;
  const role = metadata?.['planQueueRole'];
  const runId = metadata?.['planQueueRunId'];
  const itemId = metadata?.['planQueueItemId'];
  if ((role !== 'worker' && role !== 'verifier') || typeof runId !== 'string' || typeof itemId !== 'string') return null;
  const run = host.findRun(runId);
  if (!run || run.status !== 'running') return null;
  if (run.kind !== 'livetests' && !run.config.capabilityRepairId && !host.isRepairItem(itemId)) return null;
  return { runId, itemId };
}
