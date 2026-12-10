/** Checker selection can yield; repeat it if James edits routing meanwhile. */
import type { PlanQueueFlowHost } from './plan-queue-host';
import { excludedProvidersForRun } from './plan-queue-linear-providers';
import { PlanQueueSpawnRunPaused } from './plan-queue-run-hold';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import type { VerifierSelectInput, VerifierSelection } from './plan-queue-verifier-select';

export class PlanQueueSpawnRoutingChanged extends Error {
  constructor() { super('Plan Queue routing changed while this checker was starting.'); }
}

/** Said of a reviewer this job's review moved off, in a "no reviewer" message that names it. */
export const REVIEW_MOVED_OFF_REASON = 'has no usage left, so this job\'s review moved off it';

/**
 * What a reviewer is chosen against: the provider and model the work ran on, the folder, the run's checker choices and
 * the providers left out, which include the ones this job's review moved off (`usageMove.avoidCheckers`) plus `avoid`.
 */
export function verifierSelectInput(host: Pick<PlanQueueFlowHost, 'instances'>, run: PlanQueueRun, item: PlanQueueItem, avoid: readonly string[] = []): VerifierSelectInput {
  const worker = item.workerInstanceId ? host.instances.getInstance(item.workerInstanceId) : undefined;
  // Provider and model always come from one source: the live worker session, else (after a
  // restart or pause) what the item's worker ran on, else the run's worker.
  const ranOn = worker?.provider ? { provider: worker.provider, model: worker.currentModel ?? null }
    : item.workerProvider ? { provider: item.workerProvider, model: item.workerModel ?? null }
      : { provider: run.workerProvider ?? 'claude', model: run.workerModel };
  const moved = [...new Set([...(item.usageMove?.avoidCheckers ?? []), ...avoid])];
  // A Linear run's automatic choice leaves out every provider its teams do not all allow.
  const excludedProviders = [...new Set([...(excludedProvidersForRun(run) ?? []), ...moved])];
  return {
    workerProvider: ranOn.provider,
    workerModel: ranOn.model,
    workingDirectory: item.worktreePath ?? run.workspaceCwd,
    choices: run.config.routing?.verifiers,
    choicesOverrideLicence: run.config.routing?.checkersChosenBy === 'saved',
    ...(excludedProviders.length > 0 ? { excludedProviders } : {}),
    ...(moved.length > 0 ? { excludedBecause: Object.fromEntries(moved.map(provider => [provider, REVIEW_MOVED_OFF_REASON])) } : {}),
    ...(run.config.capabilityRepairAccountRules ? { accountRules: run.config.capabilityRepairAccountRules } : {}),
  };
}

export async function selectCurrentQueueVerifier(host: PlanQueueFlowHost, item: PlanQueueItem) {
  while (true) {
    const run = host.getRun(item.runId);
    if (run.status === 'paused') throw new PlanQueueSpawnRunPaused();
    // A failed lookup (the run's teams, usage, provider detection) parks the item with the reason; it must never stay "verifying" with no checker.
    const selection: VerifierSelection = await (async () => host.selectVerifier(verifierSelectInput(host, run, item)))()
      .catch((error: unknown) => ({ ok: false, reason: `could not choose a checker: ${error instanceof Error ? error.message : String(error)}` }));
    const current = host.getRun(item.runId);
    if (current.status === 'paused') throw new PlanQueueSpawnRunPaused();
    if (JSON.stringify(current.config.routing) === JSON.stringify(run.config.routing)) return { run: current, selection };
  }
}
