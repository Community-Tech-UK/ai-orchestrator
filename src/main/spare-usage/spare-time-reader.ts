/**
 * Reads the "Spare time" tickets from Linear and says, for each, whether James can confirm it. Reads only: nothing here
 * writes to Linear, starts a job or sends ticket text to an AI.
 *
 * - The label must exist once. None, or two of that name, gives a plain note and no tickets.
 * - A ticket can be confirmed only when its team is set up in Harness, is ready, and is one of James's own. A client
 *   team's tickets are listed but wait until client teams are switched on, in a later stage.
 * - The last list is kept for 15 minutes and comes back with its age; `refresh` reads again. While Linear work is
 *   held for the connection's own reason, nothing is read and nothing kept is shown.
 * - Ticket text is other people's text. It goes to the caller and nowhere else: the log lines hold counts only.
 */
import type { PlanQueueLinearLinkReading, PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import { getLogger } from '../logging/logger';
import type { LinearCallDependencies } from '../plan-queue/linear/linear-call';
import type { LinearTeamReadiness } from '../plan-queue/linear/linear-team-rules';
import { isProviderAllowedForTeam } from '../plan-queue/linear/linear-team-checks';
import {
  LinearCallCounter,
  countLinearLabelsNamed,
  listLinearTicketsByLabel,
  type LinearListedTicket,
} from '../plan-queue/linear/linear-tickets';

const logger = getLogger('SpareTimeReader');

export const SPARE_TIME_LABEL_NAME = 'Spare time';
/** How long the last list is kept before a read is made again. */
export const SPARE_TIME_LIST_MAX_AGE_MS = 15 * 60 * 1000;
/** One list read makes at most this many connector calls: the label check, both states, every page, and the team checks. */
export const SPARE_TIME_CALL_LIMIT = 60;

export const NO_SPARE_TIME_LABEL_NOTE = `Linear has no label called "${SPARE_TIME_LABEL_NAME}". Create one and add it to a ticket.`;
export const SEVERAL_SPARE_TIME_LABELS_NOTE =
  `Linear has more than one label called "${SPARE_TIME_LABEL_NAME}", so Harness cannot tell which one to use. Keep one.`;

export type SpareTimeRefusalCode = 'team-not-set-up' | 'team-not-ready' | 'team-client';

/** A ticket James can confirm, or the one reason he cannot. */
export type SpareTimeVerdict =
  | { canConfirm: true }
  | { canConfirm: false; code: SpareTimeRefusalCode; reason: string };

export interface SpareTimeCandidate {
  ticket: LinearListedTicket;
  verdict: SpareTimeVerdict;
}

/** A listed ticket with its verdict and the folder its Linear project is linked to (null: no linked folder). */
export interface SpareTimeRow extends SpareTimeCandidate {
  folder: string | null;
}

/** Whether each listed ticket can be confirmed. The first reason that applies is the one given. */
export function spareTimeCandidates(
  tickets: readonly LinearListedTicket[],
  teams: readonly Pick<PlanQueueLinearTeam, 'teamId' | 'ownership'>[],
  readyTeamIds: ReadonlySet<string>,
): SpareTimeCandidate[] {
  return tickets.map((ticket) => {
    const team = teams.find((entry) => entry.teamId === ticket.team.id);
    if (!team) return refused(ticket, 'team-not-set-up', 'This ticket\'s team is not set up in Harness yet.');
    if (team.ownership === 'client') return refused(ticket, 'team-client', 'Client-team tickets are switched on later.');
    if (!readyTeamIds.has(team.teamId)) return refused(ticket, 'team-not-ready', 'This ticket\'s team is not ready. Check its rules on the Plan Queue page.');
    return { ticket, verdict: { canConfirm: true } };
  });
}

function refused(ticket: LinearListedTicket, code: SpareTimeRefusalCode, reason: string): SpareTimeCandidate {
  return { ticket, verdict: { canConfirm: false, code, reason } };
}

/** Whether the team's rules let this provider see its ticket text. A team with no saved rules allows none. */
export function ticketMayRunOnProvider(team: Pick<PlanQueueLinearTeam, 'providers'> | null | undefined, provider: string): boolean {
  return team !== null && team !== undefined && isProviderAllowedForTeam(team, provider);
}

/** Each linked Linear project's folder. A broken link is not used; a project linked twice keeps the first folder. */
export function spareTimeFolders(readings: readonly PlanQueueLinearLinkReading[]): Map<string, string> {
  const folders = new Map<string, string>();
  for (const { link, broken } of readings) {
    if (broken !== null) continue;
    for (const project of link.privateProject ? [link.privateProject, ...link.clientProjects] : link.clientProjects) {
      if (!folders.has(project.id)) folders.set(project.id, link.folder);
    }
  }
  return folders;
}

export interface SpareTimeReaderDependencies {
  /** Why Linear work may not start now (the connection's own sentence), or null. */
  connectionReason(): string | null;
  /** James's saved team rules, read live. */
  readTeams(): readonly PlanQueueLinearTeam[];
  /** Its connector calls count against `counter`, the same limit as the ticket reads. */
  isTeamReady(teamId: string, counter: LinearCallCounter): Promise<LinearTeamReadiness>;
  readLinks(): Promise<PlanQueueLinearLinkReading[]>;
  now(): number;
  /** Tests pass the fake connector's call dependencies; the app leaves it out. */
  call?: LinearCallDependencies;
}

export type SpareTimeListing =
  /** Linear work is held; `reason` is the connection's own sentence. Nothing was read. */
  | { status: 'held'; reason: string }
  /** The label is missing or ambiguous; `note` says so in plain words. No tickets. */
  | { status: 'label-problem'; note: string }
  | { status: 'listed'; rows: SpareTimeRow[]; readAt: number; ageMs: number };

interface KeptList {
  rows: SpareTimeRow[];
  readAt: number;
}

export class SpareTimeReader {
  private kept: KeptList | null = null;
  private inFlight: Promise<SpareTimeListing> | null = null;

  constructor(private readonly deps: SpareTimeReaderDependencies) {}

  /** The list, from the last read when it is under 15 minutes old, or from a new read. `refresh` always reads again. */
  list(options: { refresh?: boolean } = {}): Promise<SpareTimeListing> {
    const reason = this.deps.connectionReason();
    if (reason) return Promise.resolve({ status: 'held', reason });
    if (!options.refresh) {
      const age = this.kept ? this.deps.now() - this.kept.readAt : Infinity;
      if (this.kept && age >= 0 && age < SPARE_TIME_LIST_MAX_AGE_MS) {
        return Promise.resolve({ status: 'listed', rows: this.kept.rows, readAt: this.kept.readAt, ageMs: age });
      }
      if (this.inFlight) return this.inFlight;
    }
    const read = this.read().finally(() => {
      if (this.inFlight === read) this.inFlight = null;
    });
    this.inFlight = read;
    return read;
  }

  private async read(): Promise<SpareTimeListing> {
    const counter = new LinearCallCounter(SPARE_TIME_CALL_LIMIT);
    const labels = await countLinearLabelsNamed(SPARE_TIME_LABEL_NAME, counter, this.deps.call);
    if (labels !== 1) {
      this.kept = null;
      return { status: 'label-problem', note: labels === 0 ? NO_SPARE_TIME_LABEL_NOTE : SEVERAL_SPARE_TIME_LABELS_NOTE };
    }
    const { value } = await listLinearTicketsByLabel(SPARE_TIME_LABEL_NAME, counter, this.deps.call);
    // The label is asked for by name, so a ticket the connector sent without it is not one of ours.
    const tickets = value.filter((ticket) => ticket.labels.includes(SPARE_TIME_LABEL_NAME));

    const readyTeamIds = new Set<string>();
    for (const teamId of new Set(tickets.map((ticket) => ticket.team.id))) {
      if ((await this.deps.isTeamReady(teamId, counter)).ready) readyTeamIds.add(teamId);
    }
    const folders = spareTimeFolders(await this.deps.readLinks());
    const rows = spareTimeCandidates(tickets, this.deps.readTeams(), readyTeamIds).map((candidate): SpareTimeRow => ({
      ...candidate,
      folder: (candidate.ticket.project?.id ? folders.get(candidate.ticket.project.id) : undefined) ?? null,
    }));

    const readAt = this.deps.now();
    this.kept = { rows, readAt };
    logger.info('Spare time list read', {
      tickets: rows.length,
      canConfirm: rows.filter((row) => row.verdict.canConfirm).length,
      calls: counter.calls,
    });
    return { status: 'listed', rows, readAt, ageMs: 0 };
  }
}
