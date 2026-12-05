/**
 * The one function that makes a spare-time run: Harness took a ready Linear ticket up on its own, on exactly one account,
 * with no session owning the run. Called only by `PlanQueueCoordinator.startSpareTimeRun`, which only the spare-usage
 * service calls: no tool, command or RPC method reaches it (`linear-not-agent-reachable.spec.ts` lists who may name it).
 *
 * There is no preview and no page. The service reads the ticket live and hands it over; this file reads nothing from Linear.
 * What was read is written exactly as the page path writes a preview's text: the text and its hash go into the ticket table,
 * and the hash is pinned in `run.config.linear.tickets[].previewHash`, so the brief and the check before every session need
 * no new input. The run is marked `linear.spareTime`, which is what turns off every question to James about the ticket
 * (`plan-queue-ticket-guard.ts`) and every session's control of the run (`plan-queue-control-authority.ts`).
 *
 * It refuses, in fixed words and before writing anything, for each of: a client team (or a team not set up as James's own
 * with a Ready and a started status); a team that is not ready now; an unusable connection; a provider the team does not
 * allow; a folder that is not on a git branch; and a ticket an unfinished job already holds. These are the page path's
 * refusals, made by the same helpers (`plan-queue-linear-run-create.ts`). Then, in one database transaction with no await
 * inside, it writes the run, its one queued job, the ticket row, the claim and the claim's Linear writes (the outbox rows).
 */
import type { PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import { getLogger } from '../logging/logger';
import { SPARE_TIME_PARENT_ID } from '../../shared/utils/spare-time-run';
import { claimedComment } from '../spare-usage/spare-time-comments';
import type { SpareTimeClaimStore } from '../spare-usage/spare-time-claim-store';
import {
  LINEAR_START_TABLE_MISSING, linearStartAlreadyInARun, prepareTicketRunConfig, refuseClientTeam, refuseTeamsNotReady, writeTicketRun,
  type LinearStartSources,
} from './plan-queue-linear-run-create';
import { getPlanQueueLinearTicketStore } from './plan-queue-linear-ticket-store-singleton';
import { locateFolder, type RunCreateHost } from './plan-queue-run-create';
import type { StartRunResult } from './plan-queue-start.types';
import type { LiveTicket } from './plan-queue-ticket-guard';
import type { PlanQueueRun } from './plan-queue.types';

const logger = getLogger('PlanQueueSpareTimeRun');

export const spareTimeTeamNotSetUp = (identifier: string): string =>
  `${identifier} is not in a team set up for spare time. Mark the team as your own and choose its Ready status on the Plan Queue page.`;
export const spareTimeNoProject = (identifier: string): string => `${identifier} is not in a project, so it cannot be started in spare time.`;

export interface SpareTimeRunInput {
  identifier: string;
  linearId: string;
  /** The ticket as it was read live just now: the text the run is built from, and the hash every later check compares with. */
  ticket: LiveTicket;
  /** The project's folder: it must be a git repository on a branch, which is where the work lands. */
  folder: string;
  provider: string;
  /** The one account the run's sessions may use. */
  accountProfileId: string;
  claim: {
    /** The account as people know it: the start comment names it. */
    accountLabel: string;
  };
}

/** What the service hands over. Each is the real service in the app and a stand-in in a test. */
export interface SpareTimeRunSources extends Pick<LinearStartSources, 'readTeams' | 'isTeamReady' | 'connectionReason'> {
  /** The claim store: written in the run's own transaction. */
  claims: Pick<SpareTimeClaimStore, 'claimTicket'>;
}

/** The team's own, with the two statuses a claim moves between; refuses otherwise. Read from the rules saved now. */
function ownTeamOf(identifier: string, teamId: string, sources: SpareTimeRunSources): PlanQueueLinearTeam & Required<Pick<PlanQueueLinearTeam, 'readyStatus'>> {
  const team = sources.readTeams().find((candidate) => candidate.teamId === teamId);
  refuseClientTeam(identifier, [team?.ownership]);
  if (team?.ownership !== 'own' || !team.readyStatus) throw new Error(spareTimeTeamNotSetUp(identifier));
  return { ...team, readyStatus: team.readyStatus };
}

export async function createSpareTimeRun(
  input: SpareTimeRunInput,
  sources: SpareTimeRunSources,
  host: RunCreateHost,
): Promise<Omit<StartRunResult, 'run'> & { run: PlanQueueRun }> {
  const { identifier, linearId, ticket } = input;
  // Everything that can be refused without a wait is refused first.
  const connection = sources.connectionReason();
  if (connection) throw new Error(connection);
  if (ticket.projectId === null) throw new Error(spareTimeNoProject(identifier));
  const projectId = ticket.projectId;
  const team = ownTeamOf(identifier, ticket.teamId, sources);
  const place = await locateFolder(input.folder);
  const teams = [{ teamId: ticket.teamId, teamKey: team.teamKey }];
  await refuseTeamsNotReady(teams, sources.isTeamReady);
  const configured = await prepareTicketRunConfig(place, teams, host, { provider: input.provider, accountProfileId: input.accountProfileId });

  // No await from here to the end: what is read and what is written cannot be separated by another start.
  const claimTeam = ownTeamOf(identifier, ticket.teamId, sources);
  const table = getPlanQueueLinearTicketStore();
  if (!table) throw new Error(LINEAR_START_TABLE_MISSING);
  if (table.findUnfinishedItem(linearId) !== undefined) throw new Error(linearStartAlreadyInARun([identifier]));

  const accountLabel = input.claim.accountLabel;
  const run = writeTicketRun({
    host, table, place, configured, parentInstanceId: SPARE_TIME_PARENT_ID, loadedAt: host.now(), spareTime: true,
    tickets: [{ linearId, identifier, address: ticket.address, teamId: ticket.teamId, projectId, priority: ticket.priority, title: ticket.title, text: ticket.text, hash: ticket.hash }],
    alsoWrite: (written, [itemId]) => {
      sources.claims.claimTicket(
        { linearId, identifier, teamId: ticket.teamId, projectId, priority: ticket.priority, provider: input.provider, accountProfileId: input.accountProfileId, runId: written.id, itemId: itemId!, at: written.startedAt },
        {
          readyStatusId: claimTeam.readyStatus.id,
          startedStatusId: claimTeam.startedStatus.id,
          comment: (ref) => claimedComment({ ref, accountLabel }),
          fallbackComment: (ref) => claimedComment({ ref, accountLabel, notMoved: true }),
        },
      );
    },
  });
  logger.info('Spare-time run started', { runId: run.id, provider: input.provider });
  return { run, excluded: [], routingSetAside: configured.setAside, accountNotes: configured.accountNotes, checklistSetAside: configured.checklistSetAside };
}
