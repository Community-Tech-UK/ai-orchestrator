/**
 * The accounts a job's next worker could run on. A computer can take the job only if it is signed in to them: the worker's
 * session is refused there otherwise, which parks the job (spec 2026-11-08, "Choosing where a job runs").
 */
import type { PlanQueueAccountRules, PlanQueueRouteChoice } from '@contracts/schemas/plan-queue';
import type { ProviderAccountRoutingService } from '../../providers/account-pool/provider-account-routing-service';
import { resolveModelCandidate } from '../../instance/lifecycle/model-selection-resolver';
import { LEGACY_ACCOUNT_PROFILE_ID } from '../../../shared/types/provider-account.types';
import { canonicalProvider } from '../../../shared/utils/plan-queue-provider-id';
import { accountPreferencesFor, mergePlanQueueAccountRules } from '../plan-queue-account-rules';
import { queueWorkerChoices } from '../plan-queue-routing';
import { continuableWorkerSession } from '../plan-queue-spawn';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';

/** The AI tools a job on another computer can use, whose sign-ins computers report. */
export const isRemoteJobTool = (provider: string): provider is 'claude' | 'codex' => provider === 'claude' || provider === 'codex';

export interface QueueJobAccount {
  /** The AI tool, as its canonical id. */
  provider: string;
  /** The account it would use, or null when none can run it now, or the tool isn't one that jobs elsewhere can use. */
  profileId: string | null;
  /** The tool has several accounts, so the pool could pick another one between this answer and the start. */
  pooled?: true;
  /** Only fresh sessions with one known route can be pinned to a different approved sign-in. */
  chooseSignedIn?: (ids: string[]) => string | null;
}

export interface QueueJobAccountDeps {
  /** James's never-use and use-last lists, read live. */
  accountRules: () => PlanQueueAccountRules;
  peekAccount: ProviderAccountRoutingService['peekNewSessionProfileId'];
  /** Whether the tool has any account besides its default sign-in. */
  isPoolActive: ProviderAccountRoutingService['isPoolActive'];
  isProviderExcluded: (provider: string) => boolean;
}

/**
 * One account per worker choice the spawn could take (`queueWorkerChoices`), each picked as the spawn's account pool
 * would. Which ranked choice has usage left is only settled as the session starts, so all of them count. Empty when the
 * run leaves the tool open. `jobFolder` is the folder a session about to start would work in: a saved conversation it
 * would reopen there keeps its own account. Reads only what is already known, so placement can ask at every decision.
 */
export function queueJobAccounts(item: PlanQueueItem, run: PlanQueueRun, deps: QueueJobAccountDeps, jobFolder?: string): QueueJobAccount[] {
  const metadata = { planQueueRole: 'worker', ...(item.steppedUpAt ? { planQueueSteppedUp: true } : {}) };
  const ranked = queueWorkerChoices({ workingDirectory: run.workspaceCwd, metadata }, run,
    provider => deps.isProviderExcluded(provider) || run.config.capabilityRepairExcludedProviders?.includes(provider) === true, item);
  const choices: PlanQueueRouteChoice[] = run.config.routing || !run.workerProvider ? ranked
    : [{ provider: run.workerProvider, ...(run.workerModel ? { model: run.workerModel } : {}) }];
  if (choices.some(choice => canonicalProvider(choice.provider) === 'auto')) return [];
  const rules = mergePlanQueueAccountRules(deps.accountRules(), run.config.capabilityRepairAccountRules);
  return choices.map((choice) => {
    const provider = canonicalProvider(choice.provider);
    if (!isRemoteJobTool(provider)) return { provider, profileId: null };
    const pooled = deps.isPoolActive(provider) ? { pooled: true as const } : {};
    const allowed = choice.accountProfileIds;
    const reopened = jobFolder === undefined ? null : continuableWorkerSession(item, {
      provider, workingDirectory: jobFolder, ...(choice.model ? { modelOverride: choice.model } : {}), ...(allowed?.length ? { allowedAccountProfileIds: allowed } : {}),
    });
    // One saved without an account ran on the default sign-in, and a resume starts on that, whatever accounts were added since.
    if (reopened) return { provider, profileId: reopened.accountProfileId ?? LEGACY_ACCOUNT_PROFILE_ID, ...pooled };
    const preferences = accountPreferencesFor(rules, provider);
    const request = {
      provider, model: resolveModelCandidate({ provider, configModelOverride: choice.model }).model ?? null, origin: 'automation' as const,
      ...(allowed?.length ? { restrictTo: allowed } : {}),
      ...(preferences ? { avoid: preferences.avoid, useLast: preferences.last } : {}),
    };
    const profileId = deps.peekAccount(request);
    const account: QueueJobAccount = { provider, profileId, ...pooled };
    if (!pooled.pooled || !profileId || choices.length !== 1 || item.workerSession || run.kind !== 'plans') return account;
    // Reuse the queue's pool policy, intersecting the route with this computer's sign-ins.
    // Never advance a use-last account while the pool still has a preferred account.
    // This account preview lives for a single synchronous pass. Do not rescan the
    // pool per waiting item. Reservation and launch both construct fresh previews.
    const alternatives = new Map<string, string | null>();
    account.chooseSignedIn = ids => {
      const restrictTo = ids.filter(id => (!allowed?.length || allowed.includes(id))
        && !preferences?.avoid.includes(id) && (!preferences?.last.includes(id) || preferences.last.includes(profileId)));
      if (!restrictTo.length) return null;
      const key = JSON.stringify(restrictTo);
      if (!alternatives.has(key)) {
        const selected = deps.peekAccount({ ...request, restrictTo, requireUsage: true });
        alternatives.set(key, selected && restrictTo.includes(selected) ? selected : null);
      }
      return alternatives.get(key) ?? null;
    };
    return account;
  });
}
