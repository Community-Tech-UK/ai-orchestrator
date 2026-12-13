/**
 * Plan Queue verifier selection.
 *
 * The verifier runs on a DIFFERENT provider from the worker (spec decision 4),
 * and its model is chosen by `resolveCheckerPlan`, which adds model-family
 * diversity and Copilot licence containment on top. When the plan yields no
 * usable candidate the item parks as `no-diverse-verifier`; it never falls back
 * to the worker's own provider silently.
 */

import type { PlanQueueAccountRules, PlanQueueRouteChoice } from '@contracts/schemas/plan-queue';
import { sameFamily } from '../../shared/models/model-family';
import { sameProviderCheckerCanDiffer } from '../../shared/models/multi-maker-providers';
import type { ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import { detectAvailableClis } from '../cli/cli-detection';
import { getProviderQuotaService } from '../core/system/provider-quota-service';
import { resolveAntigravityReviewModelPlan } from '../orchestration/antigravity-review-model-routing';
import { getLogger } from '../logging/logger';
import { filterProvidersForAutomation, isProviderExcludedFromAutomation } from '../providers/automation-provider-exclusions';
import { normalizeAgenticReviewerCliList, normalizeReviewerCli } from '../orchestration/cross-model-review-service.constants';
import { classifyCheckerScope, modelOverrideOptionFor, resolveCheckerPlan, type CheckerPlanDeps } from '../review/checker-plan';
import { defaultPlanQueueRouteUsage, pickRouteChoice, type PlanQueueRouteUsageCheck } from './plan-queue-route-usage';
import { defaultPlanQueueRoutingDeps, type PlanQueueRoutingDeps } from './plan-queue-routing';
import { accountRuleTier, choiceBlockedByNeverUse, copilotLabel, choiceWithoutNeverUse, mergePlanQueueAccountRules } from './plan-queue-account-rules';

const logger = getLogger('PlanQueueVerifierSelect');

/** Strongest general-purpose reviewers first; the rest follow in detection order. */
const VERIFIER_PREFERENCE: readonly string[] = ['codex', 'claude', 'copilot'];

export interface VerifierChoice {
  provider: string;
  reasoningEffort?: PlanQueueRouteChoice['reasoningEffort'];
  modelOverride?: string;
  copilotProfileId?: string;
  /** Pool accounts the verifier may use (James's checker choice). */
  accountProfileIds?: string[];
}

export type VerifierSelection =
  | { ok: true; choice: VerifierChoice }
  | { ok: false; reason: string };

export interface VerifierSelectInput {
  workerProvider: string;
  workerModel?: string | null;
  workingDirectory: string;
  /** The run's checker choices, in order. Empty/absent = automatic selection. */
  choices?: readonly PlanQueueRouteChoice[];
  /**
   * True when the choices are James's saved setting, which may replace the
   * licence-pinned work Copilot seat in a protected folder. A per-run list
   * (an agent's tool call) may not: there the seat still checks the work.
   */
  choicesOverrideLicence?: boolean;
  /** Original restrictions inherited by a derived repair; current global rules still apply. */
  accountRules?: PlanQueueAccountRules;
  /** Provider exclusions frozen by the source run; current exclusions still apply. */
  excludedProviders?: readonly string[];
  /** Why a provider in `excludedProviders` is left out, in words for James, when it is not the "never auto-pick" list. */
  excludedBecause?: Readonly<Record<string, string>>;
}

export interface VerifierSelectDeps extends CheckerPlanDeps {
  listInstalledProviders?: () => Promise<string[]>;
  isProviderExcluded?: (provider: string) => boolean;
  /** Usage left for a chosen checker; defaults to the account pools and the limit ledger. */
  routeUsage?: PlanQueueRouteUsageCheck;
  /** James's account lists and the Copilot seats they apply to; defaults to the settings. */
  accountRules?: Pick<PlanQueueRoutingDeps, 'readAccountRules' | 'poolProfiles' | 'copilotProfiles' | 'copilotProfileFor'>;
  /** Antigravity's latest quota reading, for its review model plan; defaults to the quota service. */
  antigravityQuota?: () => ProviderQuotaSnapshot | null;
}

type CheckerCandidate = ReturnType<typeof resolveCheckerPlan>['candidates'][number];

/**
 * A verifier is a full session, so the review host's fallback to James's configured
 * reviewer model (`dispatchReviewerPrompt`) never reaches it. Pass an unchanged
 * checker's configured model explicitly, choosing it the way that host does
 * (Antigravity's quota-aware plan included); without it the session inherits
 * whatever model was last remembered for that provider.
 */
function verifierModelOption(candidate: CheckerCandidate, input: VerifierSelectInput, deps: VerifierSelectDeps): { modelOverride?: string } {
  const changed = modelOverrideOptionFor(candidate);
  if (changed.modelOverride || !candidate.model) return changed;
  const model = candidate.provider === 'antigravity'
    ? antigravityVerifierModel(candidate.model, input.workerModel, deps)
    : candidate.model;
  return { modelOverride: model };
}

/**
 * Antigravity's review model plan, but never a quota fallback from the worker's own
 * model family: the plan step already judged the configured model diverse.
 */
function antigravityVerifierModel(configured: string, workerModel: string | null | undefined, deps: VerifierSelectDeps): string {
  const plan = resolveAntigravityReviewModelPlan(configured, (deps.antigravityQuota ?? defaultAntigravityQuota)());
  return plan.find((model): model is string => !!model && !sameFamily(model, workerModel)) ?? configured;
}

function defaultAntigravityQuota(): ProviderQuotaSnapshot | null {
  return getProviderQuotaService().getSnapshot('antigravity');
}

/** The installed providers left out for a stated reason (`excludedBecause`), grouped by reason, for a "no reviewer" message. */
function leftOutBecause(input: VerifierSelectInput, installed: readonly string[], worker: string): string {
  const byReason = new Map<string, string[]>();
  for (const [provider, reason] of Object.entries(input.excludedBecause ?? {})) {
    if (provider !== worker && installed.includes(provider)) byReason.set(reason, [...(byReason.get(reason) ?? []), provider]);
  }
  return [...byReason].map(([reason, providers]) => `; ${providers.join(', ')} ${reason}`).join('');
}

async function installedProviders(): Promise<string[]> {
  const clis = await detectAvailableClis();
  return clis.filter((cli) => cli.installed).map((cli) => cli.name);
}

export async function selectPlanQueueVerifier(
  input: VerifierSelectInput,
  deps: VerifierSelectDeps = {},
): Promise<VerifierSelection> {
  const worker = normalizeReviewerCli(input.workerProvider);
  let installed: string[];
  try {
    installed = normalizeAgenticReviewerCliList(await (deps.listInstalledProviders ?? installedProviders)());
  } catch (error) {
    return { ok: false, reason: `provider detection failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (input.choices?.length) {
    const scope = input.choicesOverrideLicence ? null : classifyCheckerScope(input.workingDirectory, deps);
    if (!scope || scope.kind === 'none') return selectFromChoices(input, worker, installed, deps);
    // A protected (or unresolvable) work scope keeps its own rule below.
    logger.info('Plan queue checker choices set aside: this run\'s list cannot override the work Copilot scope', { scope: scope.kind });
  }
  const isExcluded = (provider: string) => input.excludedProviders?.includes(provider)
    || (deps.isProviderExcluded ?? isProviderExcludedFromAutomation)(provider);
  const eligible = filterProvidersForAutomation(installed, 'planQueueVerifier').filter((p) => p !== worker && !isExcluded(p));
  const ordered = [
    ...VERIFIER_PREFERENCE.filter((p) => eligible.includes(p)),
    ...eligible.filter((p) => !VERIFIER_PREFERENCE.includes(p)),
  ];

  const plan = resolveCheckerPlan(ordered, {
    implementerProvider: worker,
    ...(input.workerModel ? { implementerModel: input.workerModel } : {}),
    workingDirectory: input.workingDirectory,
    context: 'planQueueVerifier',
    // Inside a protected Copilot scope the plan replaces the list with a
    // same-seat, different-family checker; ask for at least one.
    minCheckers: 1,
  }, deps);

  if (plan.blockedReason) return { ok: false, reason: plan.blockedReason };
  const accounts = deps.accountRules ?? defaultPlanQueueRoutingDeps();
  const ruled = await applyAccountRules(plan.candidates.filter(candidate => !isExcluded(candidate.provider)), input, accounts, verifierUsage(input, deps));
  const candidate = ruled.candidates.find(
    (c) => c.rationale === 'licence-pinned' || normalizeReviewerCli(c.provider) !== worker,
  );
  if (!candidate) {
    if (ruled.seatOnNeverList !== null) {
      return { ok: false, reason: `no reviewer can check this: the work Copilot seat "${ruled.seatOnNeverList}" is tied to ${input.workingDirectory} and is on your never-use list. Take it off that list, or choose other reviewers on the Plan Queue page.` };
    }
    return {
      ok: false,
      reason: `no installed provider other than ${worker} is available for verification`
        + (installed.length ? ` (installed: ${installed.join(', ')})` : '')
        + leftOutBecause(input, installed, worker)
        + (ruled.passedOver.length ? `; passed over because no account can start there: ${ruled.passedOver.map(({ provider, reason }) => `${provider} (${reason})`).join('; ')}` : ''),
    };
  }
  logger.info('Plan queue verifier selected', {
    workerProvider: worker,
    provider: candidate.provider,
    model: candidate.model ?? null,
    rationale: candidate.rationale,
  });
  return {
    ok: true,
    choice: {
      provider: candidate.provider,
      ...verifierModelOption(candidate, input, deps),
      ...(candidate.copilotProfileId ? { copilotProfileId: candidate.copilotProfileId } : {}),
    },
  };
}

/**
 * Automatic checkers under James's account rules and usage. A checker whose
 * every account is on the never-use list is dropped, and so is a Copilot
 * checker on a never-use seat (`seatOnNeverList` is that seat's label when that was the
 * reason). A checker whose account cannot start a session at all (signed out,
 * removed, not allowed) is passed over, with the reason logged and returned. A
 * checker with no usage left, or left only with use-last accounts, moves behind
 * the others: it runs only when nothing else can.
 */
async function applyAccountRules(
  candidates: readonly CheckerCandidate[],
  input: VerifierSelectInput,
  accounts: NonNullable<VerifierSelectDeps['accountRules']>,
  usage: PlanQueueRouteUsageCheck,
): Promise<{ candidates: CheckerCandidate[]; seatOnNeverList: string | null; passedOver: { provider: string; reason: string }[] }> {
  const rules = mergePlanQueueAccountRules(accounts.readAccountRules(), input.accountRules);
  const kept: CheckerCandidate[] = [];
  const lastOnly: CheckerCandidate[] = [];
  const passedOver: { provider: string; reason: string }[] = [];
  let seatOnNeverList: string | null = null;
  for (const candidate of candidates) {
    const choice = {
      provider: candidate.provider,
      ...(candidate.model ? { model: candidate.model } : {}),
      ...(candidate.copilotProfileId ? { copilotProfileId: candidate.copilotProfileId } : {}),
    };
    if (candidate.provider === 'copilot') {
      const seat = candidate.copilotProfileId ?? (input.workingDirectory ? accounts.copilotProfileFor(input.workingDirectory, 'verification') : null);
      const tier = seat ? accountRuleTier(rules, 'copilot', seat) : null;
      if (seat && tier === 'never') {
        seatOnNeverList = copilotLabel(accounts.copilotProfiles(), seat);
        continue;
      }
      // A licence-pinned seat cannot be moved: it is the work seat the folder's rule requires.
      if (candidate.rationale === 'licence-pinned') {
        kept.push(candidate);
        continue;
      }
      if (tier === 'last') {
        lastOnly.push(candidate);
        continue;
      }
    } else if (choiceBlockedByNeverUse(choice, candidate.provider, rules, accounts.poolProfiles(), accounts.copilotProfiles())) {
      continue;
    }
    const preferred = await usage(choice, 'verification', { allowLast: false, ...(input.workingDirectory ? { workingDirectory: input.workingDirectory } : {}) });
    if (preferred.blocked) {
      logger.info('Plan queue checker passed over: no account can start a session there', { provider: candidate.provider, reason: preferred.blocked });
      passedOver.push({ provider: candidate.provider, reason: preferred.blocked });
      continue;
    }
    (preferred.usable ? kept : lastOnly).push(candidate);
  }
  return { candidates: [...kept, ...lastOnly], seatOnNeverList, passedOver };
}

/**
 * The run names its checkers: use the first one that can run and has usage
 * left; with none left, the one whose known limit lifts soonest. Honoured as
 * given (in a protected work folder only when the list is James's saved
 * choice), but never on the worker's own provider unless the models are from
 * different families, and never on a provider since added to the "never
 * auto-pick" list.
 */
async function selectFromChoices(
  input: VerifierSelectInput,
  worker: string,
  installed: readonly string[],
  deps: VerifierSelectDeps,
): Promise<VerifierSelection> {
  const isExcluded = deps.isProviderExcluded ?? isProviderExcludedFromAutomation;
  const accounts = deps.accountRules ?? defaultPlanQueueRoutingDeps();
  const rules = mergePlanQueueAccountRules(accounts.readAccountRules(), input.accountRules);
  const skipped: string[] = [];
  const eligible: PlanQueueRouteChoice[] = [];
  for (const choice of input.choices ?? []) {
    const provider = normalizeReviewerCli(choice.provider);
    if (!installed.includes(provider)) { skipped.push(`${provider} is not installed`); continue; }
    if (isExcluded(provider) || input.excludedProviders?.includes(provider)) {
      const because = !isExcluded(provider) ? input.excludedBecause?.[provider] : undefined;
      skipped.push(because ? `${provider} ${because}` : `${provider} is on the "never auto-pick" list`);
      continue;
    }
    // The same rule the run's start check applied (multi-maker-providers.ts), so a list accepted there is not skipped here.
    if (provider === worker && !sameProviderCheckerCanDiffer(provider, choice.model, input.workerModel, (a, b) => !sameFamily(a, b))) {
      skipped.push(`${provider} is the worker's provider and no different-family model was chosen`);
      continue;
    }
    const usable = choiceWithoutNeverUse({ ...choice, provider }, provider, rules, accounts.poolProfiles(), accounts.copilotProfiles());
    if ('blocked' in usable) { skipped.push(`${provider}: ${usable.blocked}`); continue; }
    if (provider === 'copilot' && !choice.copilotProfileId && input.workingDirectory) {
      const seat = accounts.copilotProfileFor(input.workingDirectory, 'verification');
      if (seat && accountRuleTier(rules, 'copilot', seat) === 'never') { skipped.push(`this folder's Copilot account "${copilotLabel(accounts.copilotProfiles(), seat)}" is on the never-use list`); continue; }
    }
    eligible.push({ ...usable.choice, provider });
  }
  const picked = eligible.length > 1
    ? await pickRouteChoice(eligible, 'verification', verifierUsage(input, deps), input.workingDirectory)
    : null;
  const choice = picked?.choice ?? eligible[0];
  if (!choice) return { ok: false, reason: `none of the reviewers chosen for this run can check it: ${skipped.join('; ')}` };
  const model = choice.model
    ? { modelOverride: choice.model }
    : checkerModelFor(choice.provider, input, worker, deps);
  logger.info('Plan queue verifier selected from James\'s choices', {
    workerProvider: worker, provider: choice.provider, model: model.modelOverride ?? null, ...(picked ? { usageLeft: picked.usable } : {}),
  });
  return {
    ok: true,
    choice: {
      provider: choice.provider,
      ...model,
      ...(choice.reasoningEffort !== undefined ? { reasoningEffort: choice.reasoningEffort } : {}),
      ...(choice.copilotProfileId ? { copilotProfileId: choice.copilotProfileId } : {}),
      ...(choice.accountProfileIds?.length ? { accountProfileIds: [...choice.accountProfileIds] } : {}),
    },
  };
}

function verifierUsage(input: VerifierSelectInput, deps: VerifierSelectDeps): PlanQueueRouteUsageCheck {
  const usage = deps.routeUsage ?? defaultPlanQueueRouteUsage();
  return (choice, origin, options) => usage(choice, origin, {
    ...options, ...(input.accountRules ? { accountRules: input.accountRules } : {}),
  });
}

/** The configured checker model, re-modelled away from the worker's family where the provider can. */
function checkerModelFor(
  provider: string,
  input: VerifierSelectInput,
  worker: string,
  deps: VerifierSelectDeps,
): { modelOverride?: string } {
  const plan = resolveCheckerPlan([provider], {
    implementerProvider: worker,
    ...(input.workerModel ? { implementerModel: input.workerModel } : {}),
    workingDirectory: input.workingDirectory,
    context: 'planQueueVerifier',
  // Copilot keeps its real scope so a work seat gets one of its own models;
  // other providers are James's choice and are only re-modelled for family.
  }, provider === 'copilot' ? deps : { ...deps, classifyScope: () => ({ kind: 'none' }) });
  const candidate = plan.candidates[0];
  return candidate ? verifierModelOption(candidate, input, deps) : {};
}
