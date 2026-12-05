/**
 * The spare-time queue: the tickets a person has approved by moving them to a team's "ready" status, in the order they
 * should be built, each with the folder its Linear project is linked to. Reads only: nothing here writes to Linear,
 * starts a run or sends ticket text to an AI.
 *
 * - Only James's own teams with a saved ready status are read, and only when `isTeamReady` says the team is ready now
 *   (private, and every member is James or someone he named). The tickets of a team that is not ready are not read at
 *   all; the team and its reasons are listed instead. A client team is never read, and a ticket the connector sends from
 *   any team other than the one asked for is dropped.
 * - A ticket whose Linear project has no linked folder is listed as skipped, with that reason.
 * - Order: Urgent, High, Medium, Low, no priority; then the ticket that has been in the ready status longest (read from
 *   its state history, only for tickets that tie on priority; one whose history cannot be read comes last in its
 *   priority); then ticket number. Skipped tickets follow the queued ones in the same order, without the history reads.
 * - The last read is kept for 15 minutes and comes back with its age; `refresh` reads again. While Linear work is held for
 *   the connection's own reason, nothing is read and nothing kept is shown.
 * - Ticket text is other people's text. A title goes to the caller and nowhere else: the log lines hold counts only.
 */
import type { PlanQueueLinearLinkReading, PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import { getLogger } from '../logging/logger';
import type { LinearCallDependencies } from '../plan-queue/linear/linear-call';
import { readReadySince } from '../plan-queue/linear/linear-ready-since';
import type { LinearTeamReadiness } from '../plan-queue/linear/linear-team-rules';
import { LinearCallCounter, listLinearTicketsByTeamStatus, type LinearListedTicket } from '../plan-queue/linear/linear-tickets';

const logger = getLogger('SpareTimeQueue');

/** How long the last read is kept before a read is made again. */
export const SPARE_QUEUE_MAX_AGE_MS = 15 * 60 * 1000;
/** One read makes at most this many connector calls: each team's checks, every page of tickets, and the history reads. */
export const SPARE_QUEUE_CALL_LIMIT = 200;

export const NO_LINKED_FOLDER_REASON = 'This ticket\'s Linear project is not linked to a folder on the Plan Queue page.';

/** A ticket in the queue. Its title is Linear's text: it is shown, never logged. */
export interface SpareQueueTicket {
  /** The short address, such as `ORC-12`. */
  identifier: string;
  /** Linear's long id. */
  linearId: string;
  team: { id: string; key: string };
  project: { id: string; name: string } | null;
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority: number;
  title: string;
  /** The folder the ticket's project is linked to; null when there is none. */
  folder: string | null;
  /** When it last went into the ready status (milliseconds); null when it was not read or could not be. */
  readySince: number | null;
}

/** Queued, at this place (1 is next), or skipped for the one reason given. */
export type SpareQueueVerdict =
  | { queued: true; position: number }
  | { queued: false; code: 'no-folder'; reason: string };

export interface SpareQueueRow {
  ticket: SpareQueueTicket;
  verdict: SpareQueueVerdict;
}

/** An own team with a ready status, and whether its tickets could be read. `reasons` are Harness's own sentences. */
export interface SpareQueueTeam {
  teamId: string;
  teamKey: string;
  teamName: string;
  ready: boolean;
  reasons: string[];
}

export type SpareQueue =
  /** Linear work is held; `reason` is the connection's own sentence. Nothing was read. */
  | { status: 'held'; reason: string }
  /** Queued rows first, in order, then skipped rows. `teams` lists each own team with a ready status. */
  | { status: 'read'; rows: SpareQueueRow[]; teams: SpareQueueTeam[]; readAt: number; ageMs: number };

/** Each linked Linear project's folder. A broken link is not used; a project linked twice keeps the first folder. */
export function spareQueueFolders(readings: readonly PlanQueueLinearLinkReading[]): Map<string, string> {
  const folders = new Map<string, string>();
  for (const { link, broken } of readings) {
    if (broken !== null) continue;
    for (const project of link.privateProject ? [link.privateProject, ...link.clientProjects] : link.clientProjects) {
      if (!folders.has(project.id)) folders.set(project.id, link.folder);
    }
  }
  return folders;
}

/** Urgent first, then High, Medium, Low, and no priority (0) last. */
const priorityRank = (priority: number): number => (priority === 0 ? 5 : priority);

const ticketNumber = (identifier: string): number => Number(identifier.slice(identifier.lastIndexOf('-') + 1));

/** The order of two tickets of the same priority, once `readySince` is known: longest waiting first, unknown last, then number. */
function waitedLongerFirst(a: SpareQueueTicket, b: SpareQueueTicket): number {
  if (a.readySince !== b.readySince) {
    if (a.readySince === null) return 1;
    if (b.readySince === null) return -1;
    return a.readySince - b.readySince;
  }
  return ticketNumber(a.identifier) - ticketNumber(b.identifier) || a.identifier.localeCompare(b.identifier);
}

const byPriority = (a: SpareQueueTicket, b: SpareQueueTicket): number => priorityRank(a.priority) - priorityRank(b.priority);

export interface SpareTimeQueueDependencies {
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

interface KeptQueue {
  rows: SpareQueueRow[];
  teams: SpareQueueTeam[];
  readAt: number;
}

export class SpareTimeQueue {
  private kept: KeptQueue | null = null;
  private inFlight: Promise<SpareQueue> | null = null;

  constructor(private readonly deps: SpareTimeQueueDependencies) {}

  /** The queue, from the last read when it is under 15 minutes old, or from a new read. `refresh` always reads again. */
  read(options: { refresh?: boolean } = {}): Promise<SpareQueue> {
    const reason = this.deps.connectionReason();
    if (reason) return Promise.resolve({ status: 'held', reason });
    if (!options.refresh) {
      const age = this.kept ? this.deps.now() - this.kept.readAt : Infinity;
      if (this.kept && age >= 0 && age < SPARE_QUEUE_MAX_AGE_MS) {
        return Promise.resolve({ status: 'read', rows: this.kept.rows, teams: this.kept.teams, readAt: this.kept.readAt, ageMs: age });
      }
      if (this.inFlight) return this.inFlight;
    }
    const read = this.readNow().finally(() => {
      if (this.inFlight === read) this.inFlight = null;
    });
    this.inFlight = read;
    return read;
  }

  private async readNow(): Promise<SpareQueue> {
    const counter = new LinearCallCounter(SPARE_QUEUE_CALL_LIMIT);
    const candidates = this.deps.readTeams().filter((team) => team.ownership === 'own' && team.readyStatus !== undefined);
    const teams: SpareQueueTeam[] = [];
    const listed: { team: PlanQueueLinearTeam; readyStatusId: string; tickets: LinearListedTicket[] }[] = [];
    for (const team of candidates) {
      const readiness = await this.deps.isTeamReady(team.teamId, counter);
      teams.push({ teamId: team.teamId, teamKey: team.teamKey, teamName: team.teamName, ready: readiness.ready, reasons: readiness.ready ? [] : readiness.reasons });
      if (!readiness.ready || !team.readyStatus) continue;
      const { value } = await listLinearTicketsByTeamStatus(team.teamId, team.readyStatus.id, counter, this.deps.call);
      listed.push({ team, readyStatusId: team.readyStatus.id, tickets: value });
    }

    const folders = spareQueueFolders(await this.deps.readLinks());
    const all = listed.flatMap(({ team, readyStatusId, tickets }) => tickets.map((ticket) => ({
      readyStatusId,
      ticket: toQueueTicket(ticket, team, ticket.project?.id ? folders.get(ticket.project.id) ?? null : null),
    })));
    const withFolder = all.filter((entry) => entry.ticket.folder !== null);
    const queued = await this.order(withFolder, counter);
    const skipped = all.filter((entry) => entry.ticket.folder === null).map((entry) => entry.ticket)
      .sort((a, b) => byPriority(a, b) || waitedLongerFirst(a, b));

    const rows: SpareQueueRow[] = [
      ...queued.map((ticket, index): SpareQueueRow => ({ ticket, verdict: { queued: true, position: index + 1 } })),
      ...skipped.map((ticket): SpareQueueRow => ({ ticket, verdict: { queued: false, code: 'no-folder', reason: NO_LINKED_FOLDER_REASON } })),
    ];
    const readAt = this.deps.now();
    this.kept = { rows, teams, readAt };
    logger.info('Spare time queue read', {
      teams: teams.length,
      teamsReady: teams.filter((team) => team.ready).length,
      queued: queued.length,
      skipped: skipped.length,
      calls: counter.calls,
    });
    return { status: 'read', rows, teams, readAt, ageMs: 0 };
  }

  /** Sorts by priority, then reads "in the ready status since" only for the tickets that share a priority with another. */
  private async order(entries: { readyStatusId: string; ticket: SpareQueueTicket }[], counter: LinearCallCounter): Promise<SpareQueueTicket[]> {
    const perPriority = new Map<number, typeof entries>();
    for (const entry of entries) perPriority.set(entry.ticket.priority, [...(perPriority.get(entry.ticket.priority) ?? []), entry]);
    const sorted: SpareQueueTicket[] = [];
    for (const priority of [...perPriority.keys()].sort((a, b) => priorityRank(a) - priorityRank(b))) {
      const tied = perPriority.get(priority) ?? [];
      if (tied.length > 1) {
        for (const entry of tied) entry.ticket.readySince = await readReadySince(entry.ticket.identifier, entry.readyStatusId, counter, this.deps.call);
      }
      sorted.push(...tied.map((entry) => entry.ticket).sort(waitedLongerFirst));
    }
    return sorted;
  }
}

function toQueueTicket(ticket: LinearListedTicket, team: PlanQueueLinearTeam, folder: string | null): SpareQueueTicket {
  return {
    identifier: ticket.identifier,
    linearId: ticket.id,
    team: { id: team.teamId, key: team.teamKey },
    project: ticket.project?.id ? { id: ticket.project.id, name: ticket.project.name } : null,
    priority: ticket.priority,
    title: ticket.title,
    folder,
    readySince: null,
  };
}
