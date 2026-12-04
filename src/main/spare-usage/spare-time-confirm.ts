/**
 * Confirming a "Spare time" ticket, and noticing that one changed. This is the only place a ticket's text becomes
 * something a spare job may be given, and it only ever happens on James's own click:
 *
 * - `showTicket` reads the ticket, builds the brief and returns it for the page, with a one-use token that lives ten
 *   minutes. What James reads is, character for character, what an AI will be given.
 * - `confirmTicket` stores exactly the brief that was shown. It reads nothing from Linear and sends nothing to anyone.
 * - `unconfirmTicket` takes the confirmation back.
 * - `checkBeforeStart` is the last look before a job is made: the ticket must still be the one James confirmed.
 *
 * Reachable from the page's IPC handler and the spare-usage service only. No MCP tool, `aio-mcp` command or session RPC
 * method may call it (a test scans the tool and RPC code for that), so an agent can never confirm a ticket for James.
 *
 * Ticket text is other people's text. It goes to the caller and into the ticket table, and nowhere else: no log line,
 * and no reason sentence here holds any of it.
 */
import type { PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import { getLogger } from '../logging/logger';
import type { LiveTicketRead } from '../plan-queue/plan-queue-ticket-guard';
import { buildTicketBrief, isBriefOverLimit } from '../plan-queue/plan-queue-ticket-brief';
import type { SpareTimeReader, SpareTimeRow } from './spare-time-reader';
import { SPARE_TIME_LABEL_NAME, ticketMayRunOnProvider } from './spare-time-reader';
import type { SpareTimeTicket, SpareTimeTicketStore } from './spare-time-ticket-store';

const logger = getLogger('SpareTimeConfirm');

/** How long a shown ticket can be confirmed. After this James reads it again. */
export const SPARE_TIME_TOKEN_LIFE_MS = 10 * 60 * 1000;

export const BRIEF_TOO_LONG_MESSAGE = 'This ticket is too long to send. Shorten it in Linear.';

export interface SpareTimeConfirmDependencies {
  reader: Pick<SpareTimeReader, 'list'>;
  /** Null when the loop-store database is not available. */
  store(): SpareTimeTicketStore | null;
  /** One ticket as Linear holds it now (short identifier). Throws when Linear cannot be read. */
  readTicket(identifier: string): Promise<LiveTicketRead>;
  /** Tells the Linear connection a read failed, so it checks itself again. */
  noteReadFailure(): void;
  /** James's saved team rules, read live. */
  readTeams(): readonly PlanQueueLinearTeam[];
  now(): number;
  newToken(): string;
}

export type ShowTicketResult =
  /** The brief to show, and the one-use token that confirms exactly it. */
  | { kind: 'shown'; token: string; title: string; brief: string; expiresAt: number }
  /** Shown so James can see why, but it cannot be confirmed. No token. */
  | { kind: 'too-long'; title: string; brief: string; message: string }
  | { kind: 'refused'; reason: string };

export type ConfirmTicketResult =
  | { kind: 'confirmed'; linearId: string }
  | { kind: 'refused'; reason: string };

export type UnconfirmTicketResult =
  | { kind: 'taken-back' }
  | { kind: 'refused'; reason: string };

export type StartCheckResult =
  /** Still the ticket James confirmed, and this provider may see it. */
  | { kind: 'ok' }
  /** The text, the team or the project differs from what was confirmed: the row is now `changed` and waits for James. */
  | { kind: 'changed' }
  /** The label is off, someone started it, or it is gone: the row is now `removed`. */
  | { kind: 'removed' }
  /** The team's rules do not let this provider see the ticket. Nothing changed; another account may take it. */
  | { kind: 'not-on-this-account' }
  /** The ticket cannot be confirmed right now (its team is not ready or is not James's own). Nothing changed. */
  | { kind: 'not-allowed'; reason: string }
  /** Linear cannot be read for a plain reason. Nothing changed. */
  | { kind: 'unavailable'; reason: string }
  /** The row is not waiting to start (it was taken back, or is already running). Nothing changed. */
  | { kind: 'not-confirmed' };

interface PendingConfirmation {
  linearId: string;
  identifier: string;
  address: string;
  teamId: string;
  projectId: string | null;
  priority: number;
  title: string;
  brief: string;
  hash: string;
  expiresAt: number;
}

const FINISHED_REASON = 'This ticket is finished. Its result stays.';
const NO_STORE_REASON = 'Harness cannot save confirmations right now. Restart it and try again.';

export class SpareTimeConfirmService {
  private readonly pending = new Map<string, PendingConfirmation>();

  constructor(private readonly deps: SpareTimeConfirmDependencies) {}

  async showTicket(linearId: string): Promise<ShowTicketResult> {
    this.dropExpired();
    const listing = await this.deps.reader.list();
    if (listing.status === 'held') return refused(listing.reason);
    if (listing.status === 'label-problem') return refused(listing.note);
    const row = listing.rows.find((entry) => entry.ticket.id === linearId);
    if (!row) return refused('This ticket is not on the Spare time list. Refresh the list.');
    if (!row.verdict.canConfirm) return refused(row.verdict.reason);

    const read = await this.readLive(row.ticket.identifier);
    if (read.kind === 'gone') return refused('Linear no longer has this ticket. Refresh the list.');
    const live = read.ticket;
    if (live.teamId !== row.ticket.team.id || !live.text.labels.includes(SPARE_TIME_LABEL_NAME)) {
      return refused('This ticket changed in Linear since the list was read. Refresh the list.');
    }

    const brief = buildTicketBrief({ identifier: row.ticket.identifier, title: live.title, text: live.text });
    if (isBriefOverLimit(brief)) return { kind: 'too-long', title: live.title, brief, message: BRIEF_TOO_LONG_MESSAGE };

    // One shown ticket at a time: showing it again replaces the earlier token, so only the latest text can be confirmed.
    for (const [token, entry] of this.pending) if (entry.linearId === row.ticket.id) this.pending.delete(token);
    const token = this.deps.newToken();
    const expiresAt = this.deps.now() + SPARE_TIME_TOKEN_LIFE_MS;
    this.pending.set(token, {
      linearId: row.ticket.id,
      identifier: row.ticket.identifier,
      address: row.ticket.url,
      teamId: live.teamId,
      projectId: live.projectId,
      priority: row.ticket.priority,
      title: live.title,
      brief,
      hash: live.hash,
      expiresAt,
    });
    return { kind: 'shown', token, title: live.title, brief, expiresAt };
  }

  /** Stores exactly what `showTicket` returned for this token. Nothing is read from Linear here. */
  confirmTicket(token: string): ConfirmTicketResult {
    const entry = this.pending.get(token);
    // A token is good for one try, whatever the outcome.
    this.pending.delete(token);
    if (!entry || this.deps.now() >= entry.expiresAt) {
      return refused('This confirmation has expired or was already used. Read the ticket again.');
    }
    const store = this.deps.store();
    if (!store) return refused(NO_STORE_REASON);
    const stored = store.confirm({
      linearId: entry.linearId,
      identifier: entry.identifier,
      address: entry.address,
      teamId: entry.teamId,
      projectId: entry.projectId,
      priority: entry.priority,
      title: entry.title,
      brief: entry.brief,
      hash: entry.hash,
      at: this.deps.now(),
    });
    if (!stored) {
      return refused(store.get(entry.linearId)?.state === 'done' ? FINISHED_REASON : 'This ticket is running now. Stop it first.');
    }
    logger.info('Spare time ticket confirmed', { linearId: entry.linearId });
    return { kind: 'confirmed', linearId: entry.linearId };
  }

  /** Back to waiting for an OK. Refused while the ticket is running, and for a finished one, whose result is kept. */
  unconfirmTicket(linearId: string): UnconfirmTicketResult {
    const store = this.deps.store();
    if (!store) return refused(NO_STORE_REASON);
    const row = store.get(linearId);
    if (!row) return refused('This ticket is not confirmed.');
    if (row.state === 'running') return refused('This ticket is running now. Stop it first.');
    if (row.state === 'done') return refused(FINISHED_REASON);
    store.unconfirm(linearId);
    for (const [token, entry] of this.pending) if (entry.linearId === linearId) this.pending.delete(token);
    return { kind: 'taken-back' };
  }

  /**
   * The last look before a job is made for `row` on `provider`. The provider's own team rules first (no Linear read, no
   * change), then a fresh read of the list, then the ticket itself. Throws when Linear cannot be read, so the caller
   * starts nothing.
   */
  async checkBeforeStart(row: SpareTimeTicket, provider: string): Promise<StartCheckResult> {
    const store = this.deps.store();
    if (!store) return { kind: 'unavailable', reason: NO_STORE_REASON };
    if (row.state !== 'confirmed' || row.approvedBrief === null) return { kind: 'not-confirmed' };
    const team = this.deps.readTeams().find((entry) => entry.teamId === row.teamId);
    if (!ticketMayRunOnProvider(team, provider)) return { kind: 'not-on-this-account' };

    const listing = await this.deps.reader.list({ refresh: true });
    if (listing.status === 'held') return { kind: 'unavailable', reason: listing.reason };
    if (listing.status === 'label-problem') return { kind: 'unavailable', reason: listing.note };

    const at = () => this.deps.now();
    const listed: SpareTimeRow | undefined = listing.rows.find((entry) => entry.ticket.id === row.linearId);
    // Off the list: the label is off, it was started (by someone else), or it was deleted.
    if (!listed) {
      store.markRemoved(row.linearId, at());
      return { kind: 'removed' };
    }
    if (listed.ticket.team.id !== row.teamId) {
      store.markChanged(row.linearId, at());
      return { kind: 'changed' };
    }
    if (!listed.verdict.canConfirm) return { kind: 'not-allowed', reason: listed.verdict.reason };

    const read = await this.readLive(row.identifier);
    if (read.kind === 'gone') {
      store.markRemoved(row.linearId, at());
      return { kind: 'removed' };
    }
    const live = read.ticket;
    if (live.hash !== row.approvedHash || live.teamId !== row.teamId || live.projectId !== row.projectId) {
      store.markChanged(row.linearId, at());
      return { kind: 'changed' };
    }
    return { kind: 'ok' };
  }

  private async readLive(identifier: string): Promise<LiveTicketRead> {
    try {
      return await this.deps.readTicket(identifier);
    } catch (error) {
      this.deps.noteReadFailure();
      throw error;
    }
  }

  private dropExpired(): void {
    const now = this.deps.now();
    for (const [token, entry] of this.pending) if (now >= entry.expiresAt) this.pending.delete(token);
  }
}

function refused(reason: string): { kind: 'refused'; reason: string } {
  return { kind: 'refused', reason };
}
