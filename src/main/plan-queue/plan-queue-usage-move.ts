/**
 * A job that has waited two hours for usage on its provider moves to another one, when it can (list item N3).
 *
 * `chooseUsageMove` picks the worker's new route; `applyUsageMove` saves it (`usageMove`), writes the `usage-moved`
 * line in the job's history and gives the note the job is held with. A check that waits is not moved to a new worker
 * route: its review stays off the provider that ran out (`usageMove.avoidCheckers`, read by `verifierSelectInput`), and only
 * when a reviewer with usage takes it over. A job that cannot be moved keeps waiting, and one waiting for an account is named once.
 */
import type { PlanQueueRouteChoice } from '@contracts/schemas/plan-queue';
import { canRunLinearTickets, isLinearRunSession } from '../../shared/utils/linear-run-session';
import { AUTOMATION_PROVIDER_IDS } from '../../shared/types/automation-provider.types';
import { canonicalProvider } from '../../shared/utils/plan-queue-provider-id';
import { isSpareTimeRun } from '../../shared/utils/spare-time-run';
import { getLogger } from '../logging/logger';
import { assertNoProjectLinearServers } from '../cli/adapters/codex/codex-linear-servers';
import { isProviderExcludedFromAutomation } from '../providers/automation-provider-exclusions';
import { getCopilotAccountRoutingService } from '../providers/copilot/copilot-account-routing-service';
import { selectInServiceVerifier, verifierSelectInput } from './plan-queue-checker-routing';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { excludedProvidersForRun } from './plan-queue-linear-providers';
import { defaultPlanQueueRouteUsage, type PlanQueueRouteUsageCheck } from './plan-queue-route-usage';
import { defaultPlanQueueRoutingDeps } from './plan-queue-routing';
import { usageMoveNote } from './plan-queue-run-hold';
import type { PlanQueueSpawnOutOfUsage } from './plan-queue-spawn';
import { USAGE_MOVED, USAGE_WAIT_ACCOUNT_NONE } from './plan-queue-timings';
import type { VerifierChoice } from './plan-queue-verifier-select';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { workSourceFor } from './plan-queue-work-sources';

const logger = getLogger('PlanQueueUsageMove');

/** The providers tried first, in this order; the rest follow in the app's own order. */
const FIRST_CHOICES = ['claude', 'codex', 'copilot'];

export interface UsageMoveInput {
  host: Pick<PlanQueueFlowHost, 'instances' | 'selectVerifier' | 'liveParentId' | 'store'>;
  run: PlanQueueRun;
  item: PlanQueueItem;
  /** The provider that ran out of usage (`PlanQueueSpawnOutOfUsage.provider`). */
  exhausted: string;
  /** The session that started the run is a Linear run session (`isLinearRunSession`). */
  startedByLinearSession: boolean;
  usage: PlanQueueRouteUsageCheck;
  isExcluded: (provider: string) => boolean;
  installed: () => Promise<readonly string[]>;
  /** True when Copilot's seat for this folder is a personal account, the only kind that may work on a Linear ticket. */
  copilotSeatIsPersonal?: (folder: string) => boolean;
}

function copilotSeatIsPersonal(folder: string): boolean {
  const routing = getCopilotAccountRoutingService();
  const seat = routing.previewProfileFor(folder, 'automation');
  return seat !== null && routing.listProfiles().some(profile => profile.id === seat && profile.accountKind === 'personal');
}

/** Candidates in order: the run's own other worker choices, then Claude, Codex, Copilot and the rest. */
function candidatesFor(run: PlanQueueRun): PlanQueueRouteChoice[] {
  const named = run.config.routing?.workers ?? [];
  const rest = [...FIRST_CHOICES, ...AUTOMATION_PROVIDER_IDS].map((provider): PlanQueueRouteChoice => ({ provider }));
  const seen = new Set<string>();
  return [...named, ...rest].filter(choice => {
    const provider = canonicalProvider(choice.provider);
    return !seen.has(provider) && Boolean(seen.add(provider));
  });
}

/**
 * The route to move the job to, with the reviewer it counts on, or null. In order: a spare-time run is never moved; a
 * candidate is not the provider that ran out, not on the never-auto-pick list (unless the run relaxes it), not left out for
 * this run (a Linear run keeps only providers that can work on a ticket, and Codex only where no project setting adds a
 * Linear server); it has usage now; and the job keeps a reviewer in service (`selectInServiceVerifier`). A candidate whose
 * reviewer also has usage wins over one whose reviewer has none. The caller checks that reviewer is still in service as it
 * saves the move (`reviewerInService`), because the lookups here take a while.
 */
export async function chooseUsageMove(input: UsageMoveInput): Promise<{ choice: PlanQueueRouteChoice; reviewer: string } | null> {
  const { run, item, host, usage } = input;
  // A stepped-up job takes the run's step-up worker, so a saved move would never be read.
  if (isSpareTimeRun(run) || (item.steppedUpAt && run.config.routing?.stepUp)) return null;
  const folder = item.worktreePath ?? run.workspaceCwd;
  const linear = run.kind === 'tickets' || Boolean(run.config.linearRunSession) || input.startedByLinearSession;
  const leftOut = new Set(excludedProvidersForRun(run) ?? []);
  const installed = new Set((await input.installed()).map(canonicalProvider));
  const exhausted = canonicalProvider(input.exhausted);
  let fallback: { choice: PlanQueueRouteChoice; reviewer: string } | null = null;
  for (const choice of candidatesFor(run)) {
    const provider = canonicalProvider(choice.provider);
    if (provider === exhausted || leftOut.has(provider) || !installed.has(provider)) continue;
    if (!run.config.relaxSettings && input.isExcluded(provider)) continue;
    if (linear && !linearProviderMayStart(provider, folder, input)) continue;
    const found = await usage(choice, 'automation', { allowLast: true, workingDirectory: folder, ...(run.config.capabilityRepairAccountRules ? { accountRules: run.config.capabilityRepairAccountRules } : {}) });
    if (!found.usable) continue;
    const review = await selectInServiceVerifier(host, verifierSelectInput(host, run, { ...item, workerInstanceId: null, workerProvider: provider, workerModel: choice.model }));
    if (!review.ok) continue;
    const picked = { choice, reviewer: review.choice.provider };
    if (await reviewerHasUsage(usage, run, folder, review.choice)) return picked;
    fallback ??= picked;
  }
  return fallback;
}

/**
 * Read as a move is saved, with nothing awaited in between: failed starts during the lookups can take the reviewer out of
 * service, and a move that counted on it would leave the job no reviewer at all. One that goes out after the save is the
 * same as any reviewer going out of service later.
 */
function reviewerInService(host: Pick<PlanQueueFlowHost, 'store'>, provider: string): boolean {
  return !host.store.checkerHealth.outProviders().some(out => out.provider === provider);
}

/**
 * True when the chosen reviewer has usage now, asked the way a move's worker is (use-last accounts allowed, in the job's
 * folder), on the accounts its session would be limited to (`spawnQueueChecker` passes the same ones).
 */
async function reviewerHasUsage(usage: PlanQueueRouteUsageCheck, run: PlanQueueRun, folder: string, reviewer: VerifierChoice): Promise<boolean> {
  const found = await usage({ provider: reviewer.provider, ...(reviewer.modelOverride ? { model: reviewer.modelOverride } : {}),
    ...(reviewer.accountProfileIds?.length ? { accountProfileIds: reviewer.accountProfileIds } : {}),
    ...(reviewer.copilotProfileId ? { copilotProfileId: reviewer.copilotProfileId } : {}) }, 'verification',
    { allowLast: true, workingDirectory: folder, ...(run.config.capabilityRepairAccountRules ? { accountRules: run.config.capabilityRepairAccountRules } : {}) });
  return found.usable;
}

/** The test a session of that provider makes when it is created for a Linear ticket, made before the move is saved. */
function linearProviderMayStart(provider: string, folder: string, input: UsageMoveInput): boolean {
  if (!canRunLinearTickets(provider)) return false;
  if (provider === 'codex') {
    try { assertNoProjectLinearServers(folder); } catch { return false; }
  }
  return provider !== 'copilot' || (input.copilotSeatIsPersonal ?? copilotSeatIsPersonal)(folder);
}

export type UsageMoveHost = Pick<PlanQueueFlowHost, 'history' | 'getRun' | 'getItem' | 'save' | 'instances' | 'selectVerifier' | 'notifyParent' | 'liveParentId' | 'routing' | 'store'>;

/**
 * A job whose stretch of waiting is two hours old: moved when it can be, which returns the note it is held with. A check
 * is moved by keeping its review off the provider that ran out. Otherwise null, and the job keeps waiting; a wait for an
 * account that nothing could take over is named once for each stretch, but only when the search finished and found nothing.
 */
export async function applyUsageMove(host: UsageMoveHost, item: PlanQueueItem, error: PlanQueueSpawnOutOfUsage, kind: 'worker' | 'check'): Promise<string | null> {
  const run = host.getRun(item.runId);
  const from = error.provider;
  let to: string | null = null;
  let searchFailed = false;
  try {
    if (from) to = kind === 'worker' ? await moveWorker(host, run, item, from) : await moveCheck(host, run, item, from);
  } catch (error) {
    // Looking for somewhere to move failed (a usage check, the run's teams): the job keeps waiting and asks again at its next try.
    searchFailed = true;
    logger.warn('Plan queue: could not look for another provider for a job waiting on usage', { itemId: item.id, error: error instanceof Error ? error.message : String(error) });
  }
  if (from && to) {
    host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason: USAGE_MOVED, round: item.round, tokens: 0,
      detailHead: `Moved ${kind === 'worker' ? '' : 'its check '}from ${from} to ${to} after waiting for usage` });
    return usageMoveNote(from, to);
  }
  // A search that failed before it finished proves nothing about other providers, so it names nothing; the next try asks again.
  if (error.noAccount && !searchFailed && !host.history.usageStretchHas(item.id, USAGE_WAIT_ACCOUNT_NONE)) {
    const message = `Plan Queue: ${workSourceFor(item.sourceKind).displayName(item)} has waited two hours and no other provider could take it over. ${error.message} It keeps waiting and will start when that is fixed.`;
    host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason: USAGE_WAIT_ACCOUNT_NONE, detailHead: message, round: item.round, tokens: 0 });
    host.notifyParent(run, message, undefined, true);
  }
  return null;
}

async function moveWorker(host: UsageMoveHost, run: PlanQueueRun, item: PlanQueueItem, from: string): Promise<string | null> {
  const parentId = host.liveParentId(run);
  const picked = await chooseUsageMove({
    host, run, item, exhausted: from,
    startedByLinearSession: isLinearRunSession(parentId ? host.instances.getInstance(parentId)?.metadata : undefined),
    usage: host.routing?.routeUsage ?? defaultPlanQueueRouteUsage(),
    isExcluded: host.routing?.isProviderExcluded ?? isProviderExcludedFromAutomation,
    installed: host.routing?.listInstalledProviders ?? defaultPlanQueueRoutingDeps().listInstalledProviders!,
  });
  if (!picked || !reviewerInService(host, picked.reviewer)) return null;
  host.save({ ...host.getItem(item.id), usageMove: { ...item.usageMove, worker: picked.choice } });
  return canonicalProvider(picked.choice.provider);
}

/**
 * A check moves only to a reviewer in service with usage now: one taken out of service for failing to start is left out, even
 * when its daily trial is due (`selectInServiceVerifier`), or the move could promise it and the start then find nobody. The selector
 * falls back to one without usage, and a move there would be refused at its start while keeping the review off `from` for
 * good, even after `from`'s usage returns. A review its provider refused moves the same way (`moveOffRefusal`).
 */
export async function moveCheck(host: UsageMoveHost, run: PlanQueueRun, item: PlanQueueItem, from: string): Promise<string | null> {
  const review = await selectInServiceVerifier(host, verifierSelectInput(host, run, item, [from]));
  if (!review.ok) return null;
  if (!await reviewerHasUsage(host.routing?.routeUsage ?? defaultPlanQueueRouteUsage(), run, item.worktreePath ?? run.workspaceCwd, review.choice)) return null;
  if (!reviewerInService(host, review.choice.provider)) return null;
  host.save({ ...host.getItem(item.id), usageMove: { ...item.usageMove, avoidCheckers: [...new Set([...(item.usageMove?.avoidCheckers ?? []), from])] } });
  return review.choice.provider;
}
