/**
 * Which providers may see the tickets of a Linear run. James saves, for each Linear team, the providers allowed to
 * receive its ticket text (`planQueueLinearTeams`). A run's list is the providers that EVERY team with a ticket in the
 * run allows, read live each time it is needed, so a change James makes takes effect at the next session and stops
 * nothing that is running.
 *
 * Only the providers in `LINEAR_RUN_PROVIDERS` can work on a Linear ticket at all: Harness can take Linear's tools away
 * from their sessions and from no other provider's (`linear-run-session.ts`). A team's saved list cannot widen that.
 *
 * Three places enforce it, each with the same fixed-words refusal that names the provider's label and a team key and
 * nothing else from Linear:
 *  1. `assertRoutingAllowed`: when a run's routing is chosen (Start) and when it is changed (`set-routing`);
 *  2. `assertProviderAllowed`: when any session is created (`spawnQueueInstance`), for every role;
 *  3. `checkerExclusions`: automatic checker choice leaves out every provider the list does not hold, so the queue does
 *     not keep choosing a checker the session check would refuse.
 *
 * This file is outside the Linear folder on purpose: it reads the saved settings and the ticket table, never Linear.
 */
import type { PlanQueueRouteChoice, PlanQueueRouting } from '@contracts/schemas/plan-queue';
import { getSettingsManager } from '../core/config/settings-manager';
import { getPlanQueueLinearTicketStore } from './plan-queue-linear-ticket-store-singleton';
import { canonicalProvider } from '../../shared/utils/plan-queue-provider-id';
import { planQueueProviderChoices, PlanQueueRoutingError, type PlanQueueParentRoute } from './plan-queue-routing';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';
import { canRunLinearTickets, isLinearRunSession, LINEAR_RUN_PROVIDERS, linearRunProviderRefusal } from '../../shared/utils/linear-run-session';

/** A Linear team with a ticket in the run. The key is the prefix of the ticket's short address (`COM` in `COM-12`). */
export interface LinearRunTeam {
  teamId: string;
  teamKey: string;
}

export interface LinearProviderDeps {
  /** The saved per-team rules, read live. */
  readTeams(): readonly { teamId: string; providers: readonly string[] }[];
  /** Every team with a ticket in this run. */
  teamsOfRun(runId: string): readonly LinearRunTeam[];
}

/** Thrown when a session or a routing would send a team's ticket text to a provider the team does not allow. */
export class PlanQueueProviderNotAllowed extends PlanQueueRoutingError {
  constructor(message: string) {
    super(message);
    this.name = 'PlanQueueProviderNotAllowed';
  }
}

const NO_TICKETS_REFUSAL = 'This Linear run has no tickets, so no provider is allowed for it.';

const labelOf = (provider: string): string => planQueueProviderChoices().find((choice) => choice.id === provider)?.label ?? provider.slice(0, 50);

const notAllowed = (provider: string, teamKey: string): string =>
  `${labelOf(provider)} is not allowed to see tickets from the ${teamKey} team. Choose another provider, or allow this one for the ${teamKey} team on the Plan Queue page.`;

const notNamed = (teamKey: string): string =>
  `This session has no named provider, so Harness cannot check it against the providers allowed for the ${teamKey} team. Choose a provider for the run on the Plan Queue page.`;

export class LinearProviderPolicy {
  constructor(private readonly deps: LinearProviderDeps) {}

  /** The teams with a ticket in this run, by key. */
  teamsOf(runId: string): LinearRunTeam[] {
    return [...this.deps.teamsOfRun(runId)].sort((a, b) => a.teamKey.localeCompare(b.teamKey) || a.teamId.localeCompare(b.teamId));
  }

  /**
   * The providers one team allows, as ids the routing uses. A team with no entry, or an empty list, allows none, and
   * no team can allow a provider Harness cannot take Linear's tools away from (`canRunLinearTickets`).
   */
  private allowedByTeam(teamId: string): Set<string> {
    const saved = this.deps.readTeams().find((team) => team.teamId === teamId);
    return new Set((saved?.providers ?? []).map(canonicalProvider).filter(canRunLinearTickets));
  }

  /** The providers every team allows, in the order the app lists providers. Empty when there is no team. */
  allowedProviders(teams: readonly LinearRunTeam[]): string[] {
    if (teams.length === 0) return [];
    const perTeam = teams.map((team) => this.allowedByTeam(team.teamId));
    return planQueueProviderChoices().map((choice) => choice.id).filter((id) => perTeam.every((allowed) => allowed.has(id)));
  }

  /**
   * Refuses unless `provider` is a named provider every team allows. `auto` and no provider are refused: with no name
   * there is nothing to compare, and a session must never start on a provider chosen later.
   */
  assertProviderAllowed(teams: readonly LinearRunTeam[], provider: string | null | undefined): void {
    const ordered = [...teams].sort((a, b) => a.teamKey.localeCompare(b.teamKey) || a.teamId.localeCompare(b.teamId));
    const [first] = ordered;
    if (!first) throw new PlanQueueProviderNotAllowed(NO_TICKETS_REFUSAL);
    const named = provider?.trim() ? canonicalProvider(provider) : null;
    if (!named || named === 'auto') throw new PlanQueueProviderNotAllowed(notNamed(first.teamKey));
    if (!canRunLinearTickets(named)) throw new PlanQueueProviderNotAllowed(linearRunProviderRefusal([labelOf(named)]));
    for (const team of ordered) {
      if (!this.allowedByTeam(team.teamId).has(named)) throw new PlanQueueProviderNotAllowed(notAllowed(named, team.teamKey));
    }
  }

  /**
   * Refuses unless every worker choice, the step-up choice and every checker choice is allowed. With no worker choice
   * the run uses the starting session's provider, so that provider must be allowed. No checker choice means automatic
   * choice, which `checkerExclusions` limits.
   */
  assertRoutingAllowed(teams: readonly LinearRunTeam[], routing: PlanQueueRouting, startingSession: PlanQueueParentRoute): void {
    const choices: readonly Pick<PlanQueueRouteChoice, 'provider'>[] = [
      ...(routing.workers.length > 0 ? routing.workers : [{ provider: startingSession.provider ?? '' }]),
      ...(routing.stepUp ? [routing.stepUp] : []),
      ...routing.verifiers,
    ];
    for (const choice of choices) this.assertProviderAllowed(teams, choice.provider);
  }

  /** Every provider the app knows that the run's list does not hold: pass these as the ones automatic choice leaves out. */
  checkerExclusions(teams: readonly LinearRunTeam[]): string[] {
    const allowed = new Set(this.allowedProviders(teams));
    return planQueueProviderChoices().map((choice) => choice.id).filter((id) => !allowed.has(canonicalProvider(id)));
  }
}

function defaultDeps(): LinearProviderDeps {
  return {
    readTeams: () => getSettingsManager().getAll().planQueueLinearTeams ?? [],
    teamsOfRun: (runId) => {
      const store = getPlanQueueLinearTicketStore();
      if (!store) throw new Error('The Linear ticket table is not available, so this run\'s providers cannot be checked.');
      return store.teamsOfRun(runId).map(({ teamId, identifier }) => ({ teamId, teamKey: identifier.slice(0, identifier.lastIndexOf('-')) }));
    },
  };
}

/** Every provider the app knows that cannot work on a Linear ticket (`canRunLinearTickets`). */
export function providersWithoutLinearRun(): string[] {
  return planQueueProviderChoices().map((choice) => choice.id).filter((id) => !canRunLinearTickets(canonicalProvider(id)));
}

/** Said of a provider left out by `providersRefusedUnderOwner`, in a "no reviewer" message that names it. */
export const LINEAR_OWNER_LEFT_OUT_REASON = 'cannot work under the session that owns this run, which works on a Linear ticket';

/**
 * The providers no session of this run may start on because the session that owns it is a Linear run session, such as a
 * Set aside agent that took the run over without starting it (so its config is not marked). The start refuses them for
 * every role (`plan-queue-spawn.ts`), so a checker or triage retry chosen for the run leaves them out.
 */
export function providersRefusedUnderOwner(host: Pick<PlanQueueFlowHost, 'instances' | 'liveParentId'>, run: PlanQueueRun): string[] {
  const ownerId = host.liveParentId(run);
  return isLinearRunSession(ownerId ? host.instances.getInstance(ownerId)?.metadata : undefined) ? providersWithoutLinearRun() : [];
}

function noProviderForLinearRunSession(): string {
  const labels = LINEAR_RUN_PROVIDERS.map(labelOf);
  return 'This run belongs to a session working on a Linear ticket, or was started by one, so each of its sessions needs a named provider: '
    + `${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]}. Choose one for the run on the Plan Queue page.`;
}

/**
 * For a run a Linear run session started (`linearRunSession` in its config) or owns: refuses unless `provider` is one
 * of `LINEAR_RUN_PROVIDERS`, the only providers Harness can take Linear's tools away from. `auto` and no provider are
 * refused.
 */
export function assertLinearRunSessionProvider(provider: string | null | undefined): void {
  const named = provider?.trim() ? canonicalProvider(provider) : null;
  if (!named || named === 'auto') throw new PlanQueueProviderNotAllowed(noProviderForLinearRunSession());
  if (!canRunLinearTickets(named)) throw new PlanQueueProviderNotAllowed(linearRunProviderRefusal([labelOf(named)]));
}

/** `assertLinearRunSessionProvider` for every choice of a run's routing, as `assertRoutingAllowed` reads them. */
export function assertLinearRunSessionRouting(routing: PlanQueueRouting, startingSession: PlanQueueParentRoute): void {
  for (const choice of [
    ...(routing.workers.length > 0 ? routing.workers : [{ provider: startingSession.provider ?? '' }]),
    ...(routing.stepUp ? [routing.stepUp] : []),
    ...routing.verifiers,
  ]) assertLinearRunSessionProvider(choice.provider);
}

/**
 * The Linear teams whose ticket text this run's sessions may hold: a Linear run's teams, from the ticket table, or the
 * teams a capability repair recorded from the ticket runs it repairs (`capabilityRepairLinearTeams`). Null for any other
 * run. Every place that holds a Linear run to its teams' providers reads the teams here.
 */
export function linearTeamsOfRun(run: PlanQueueRun): LinearRunTeam[] | null {
  if (run.kind === 'tickets') return getLinearProviderPolicy().teamsOf(run.id);
  return run.config.capabilityRepairLinearTeams ? [...run.config.capabilityRepairLinearTeams] : null;
}

/**
 * The providers automatic checker choice leaves out for this run: a capability repair's frozen exclusions, for a
 * Linear run or a repair of one every provider its teams do not all allow, and for a run a Linear run session started
 * every provider outside `LINEAR_RUN_PROVIDERS`. Undefined when the run leaves none out.
 */
export function excludedProvidersForRun(run: PlanQueueRun): string[] | undefined {
  const frozen = run.config.capabilityRepairExcludedProviders;
  const teams = linearTeamsOfRun(run);
  if (teams) return [...new Set([...(frozen ?? []), ...getLinearProviderPolicy().checkerExclusions(teams)])];
  if (run.config.linearRunSession) return [...new Set([...(frozen ?? []), ...providersWithoutLinearRun()])];
  return frozen ? [...frozen] : undefined;
}

let current: LinearProviderPolicy | null = null;

/** The app's policy, over the saved settings and the ticket table. */
export function getLinearProviderPolicy(): LinearProviderPolicy {
  current ??= new LinearProviderPolicy(defaultDeps());
  return current;
}

/** Tests put their own policy here; `null` restores the app's. */
export function _setLinearProviderPolicyForTesting(policy: LinearProviderPolicy | null): void {
  current = policy;
}
