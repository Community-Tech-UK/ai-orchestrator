/** Checker selection can yield; repeat it if James edits routing meanwhile. */
import type { PlanQueueFlowHost } from './plan-queue-host';
import { excludedProvidersForRun, LINEAR_OWNER_LEFT_OUT_REASON, providersRefusedUnderOwner } from './plan-queue-linear-providers';
import { CHECKER_HELD_OUT_REASON, CHECKER_LEFT_OUT_REASON, noteCheckersHeld, type TrialClaim } from './plan-queue-checker-health';
import { PlanQueueSpawnRunPaused } from './plan-queue-run-hold';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import type { VerifierSelectInput, VerifierSelection } from './plan-queue-verifier-select';

export class PlanQueueSpawnRoutingChanged extends Error {
  constructor() { super('Plan Queue routing changed while this checker was starting.'); }
}

/** Said of a reviewer this job's review moved off, in a "no reviewer" message that names it. */
export const REVIEW_MOVED_OFF_REASON = 'had no usage left, had no account that could start or refused the work, so this job\'s review moved off it';

/**
 * What a reviewer is chosen against: the provider and model the work ran on, the folder, the run's checker choices and
 * the providers left out, which include the ones this job's review moved off (`usageMove.avoidCheckers`) plus `avoid`.
 */
export function verifierSelectInput(host: Pick<PlanQueueFlowHost, 'instances' | 'liveParentId'>, run: PlanQueueRun, item: PlanQueueItem, avoid: readonly string[] = []): VerifierSelectInput {
  const worker = item.workerInstanceId ? host.instances.getInstance(item.workerInstanceId) : undefined;
  // Provider and model always come from one source: the live worker session, else (after a
  // restart or pause) what the item's worker ran on, else the run's worker.
  const ranOn = worker?.provider ? { provider: worker.provider, model: worker.currentModel ?? null }
    : item.workerProvider ? { provider: item.workerProvider, model: item.workerModel ?? null }
      : { provider: run.workerProvider ?? 'claude', model: run.workerModel };
  const moved = [...new Set([...(item.usageMove?.avoidCheckers ?? []), ...avoid])];
  // A Linear run's automatic choice leaves out every provider its teams do not all allow, and a run a Linear run session
  // owns leaves out every provider the checker's start would refuse under that owner.
  const underOwner = providersRefusedUnderOwner(host, run);
  const excludedProviders = [...new Set([...(excludedProvidersForRun(run) ?? []), ...underOwner, ...moved])];
  const because = { ...Object.fromEntries(underOwner.map(provider => [provider, LINEAR_OWNER_LEFT_OUT_REASON])),
    ...Object.fromEntries(moved.map(provider => [provider, REVIEW_MOVED_OFF_REASON])) };
  return {
    workerProvider: ranOn.provider,
    workerModel: ranOn.model,
    workingDirectory: item.worktreePath ?? run.workspaceCwd,
    choices: run.config.routing?.verifiers,
    choicesOverrideLicence: run.config.routing?.checkersChosenBy === 'saved',
    ...(excludedProviders.length > 0 ? { excludedProviders } : {}),
    ...(Object.keys(because).length > 0 ? { excludedBecause: because } : {}),
    ...(run.config.capabilityRepairAccountRules ? { accountRules: run.config.capabilityRepairAccountRules } : {}),
  };
}

/**
 * The reviewers left out for failing to start (`PlanQueueCheckerHealth`), added to what the choice leaves out, each with its
 * reason. At `trialAt`, a reviewer due its once-a-day trial is let through and its trial is taken on the spot (`claimTrial`),
 * so another job choosing a reviewer while this one waits does not let the same reviewer through too; `trials` holds the
 * claims. With no `trialAt` no trial is offered.
 */
function withReviewersLeftOut(host: Pick<PlanQueueFlowHost, 'store'>, input: VerifierSelectInput, trialAt: number | null): { input: VerifierSelectInput; trials: TrialClaim[] } {
  const health = host.store.checkerHealth;
  const trials: TrialClaim[] = [];
  const because: Record<string, string> = {};
  for (const { provider, held } of health.outProviders()) {
    const claim = trialAt === null ? null : health.claimTrial(provider, trialAt);
    if (claim) trials.push(claim);
    else because[provider] = held ? CHECKER_HELD_OUT_REASON : CHECKER_LEFT_OUT_REASON;
  }
  const out = Object.keys(because);
  if (out.length === 0) return { input, trials };
  return { trials, input: { ...input,
    excludedProviders: [...new Set([...(input.excludedProviders ?? []), ...out])],
    excludedBecause: { ...because, ...input.excludedBecause } } };
}

/**
 * The reviewer the real start would choose, for a move that promises one: the reviewers taken out of service for failing to
 * start are left out as they are there. One due its once-a-day trial is left out too. The trial belongs to whichever job
 * starts a reviewer first, and the moved job starts later, so another job could take it in between and leave the moved job
 * with no reviewer at all; a move only promises a reviewer in service.
 */
export async function selectInServiceVerifier(host: Pick<PlanQueueFlowHost, 'store' | 'selectVerifier'>, input: VerifierSelectInput): Promise<VerifierSelection> {
  return host.selectVerifier(withReviewersLeftOut(host, input, null).input);
}

export async function selectCurrentQueueVerifier(host: PlanQueueFlowHost, item: PlanQueueItem) {
  while (true) {
    const run = host.getRun(item.runId);
    if (run.status === 'paused') throw new PlanQueueSpawnRunPaused();
    const now = Date.now();
    noteCheckersHeld(host, run, item.id, now);
    let trials: TrialClaim[] = [];
    // Trials taken for this choice that its pick does not use go back, whatever way the choice ends.
    const giveBack = (picked?: string) => { for (const claim of trials) if (claim.provider !== picked) host.store.checkerHealth.releaseTrial(claim); };
    // A failed lookup (the run's teams, usage, provider detection) parks the item with the reason; it must never stay "verifying" with no checker.
    const selection: VerifierSelection = await (async () => {
      const left = withReviewersLeftOut(host, verifierSelectInput(host, run, item), now);
      trials = left.trials;
      return host.selectVerifier(left.input);
    })()
      .catch((error: unknown) => ({ ok: false, reason: `could not choose a reviewer: ${error instanceof Error ? error.message : String(error)}` }));
    const current = host.getRun(item.runId);
    if (current.status === 'paused') { giveBack(); throw new PlanQueueSpawnRunPaused(); }
    if (JSON.stringify(current.config.routing) !== JSON.stringify(run.config.routing)) { giveBack(); continue; }
    giveBack(selection.ok ? selection.choice.provider : undefined);
    return { run: current, selection };
  }
}
