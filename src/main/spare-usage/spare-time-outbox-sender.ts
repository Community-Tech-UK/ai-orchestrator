/**
 * Sends the spare-time outbox (`spare-time-outbox-store.ts`) to Linear, one ticket's rows at a time and in order.
 *
 * The Linear calls are injected: this file names no Linear module, so it can be tested with plain fakes and the one wiring
 * file (`spare-time-outbox-sender-singleton.ts`) is the only importer of the Linear write.
 *
 * What it guarantees:
 * - Own teams only, never Done (plan decision 4). Before every row it reads the saved teams again. A row whose team is not
 *   one of James's own teams is dropped, unsent. A move is made only to that team's started, landed or hand-back status; any
 *   other target is dropped, unsent. There is no path to the done status.
 * - Read before move. A move is made only while the ticket's current status (read just before) is one of the row's allowed
 *   statuses. In any other status a person has moved it since, so the fallback comment is posted and the ticket is not moved.
 * - Saved before sent. A row is marked `sending` before its call and `sent` after. A call that throws may still have been
 *   applied (the answer is only parsed afterwards), so a failed call is never taken as "not done": the row goes back to
 *   `pending` with a delay, and its next try starts from Linear's current state, as a restart does for a `sending` row.
 *   A move is looked at again through the status read (already in the target status: nothing to send). A comment is looked
 *   for by its `Harness ref:` line and posted only when it is not there.
 * - Linear unreachable: the row waits with a growing delay, and the ticket's later rows wait behind it. Other tickets go on.
 *   After `OUTBOX_MAX_FAILURES` failures (about a day) the row is dropped as `gave-up`, so the ticket's later rows go on, and
 *   the page says Harness could not update the ticket.
 * - A deleted or archived ticket drops the row.
 *
 * Nothing here logs ticket text or puts it in a result.
 */
import type { PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import { harnessRefLine } from './spare-time-comments';
import type { SpareTimeOutboxResult, SpareTimeOutboxRow, SpareTimeOutboxStore } from './spare-time-outbox-store';
import { OUTBOX_MAX_FAILURES } from './spare-usage-constants';
import { getLogger } from '../logging/logger';

const logger = getLogger('SpareTimeOutboxSender');

/** What Linear says about a ticket's status: its id, or that the ticket no longer exists. A failed read throws. */
export type SpareTimeTicketStatusRead = { kind: 'status'; statusId: string } | { kind: 'gone' };

export interface SpareTimeOutboxSenderDependencies {
  store: SpareTimeOutboxStore;
  readTicketStatus(identifier: string): Promise<SpareTimeTicketStatusRead>;
  moveTicket(identifier: string, statusId: string): Promise<void>;
  postComment(identifier: string, body: string): Promise<void>;
  listComments(identifier: string): Promise<readonly { body: string }[]>;
  /** The saved team rules, read on every row. */
  readTeams(): readonly PlanQueueLinearTeam[];
  now(): number;
}

export const OUTBOX_BACKOFF_BASE_MS = 60_000;
export const OUTBOX_BACKOFF_MAX_MS = 10 * 60_000;

/** One minute after the first failure, doubling, never more than ten minutes. `failures` is how often the row has failed. */
export function outboxBackoffMs(failures: number): number {
  return Math.min(OUTBOX_BACKOFF_BASE_MS * 2 ** Math.max(failures - 1, 0), OUTBOX_BACKOFF_MAX_MS);
}

/** `done`: the row is finished (sent or dropped). `waiting`: it backed off, so the ticket's later rows wait. */
type RowOutcome = 'done' | 'waiting';

export class SpareTimeOutboxSender {
  private running: Promise<void> | null = null;

  constructor(private readonly deps: SpareTimeOutboxSenderDependencies) {}

  /**
   * Sends every write that is due. A pass that is still going is joined, not started twice. It does not throw for a Linear
   * failure: that is a delay on the row.
   */
  sendDue(): Promise<void> {
    this.running ??= this.pass().finally(() => { this.running = null; });
    return this.running;
  }

  private async pass(): Promise<void> {
    const tickets = new Set(this.deps.store.dueHeads(this.deps.now()).map((row) => row.linearId));
    await Promise.all([...tickets].map((linearId) => this.sendTicket(linearId)));
  }

  /** The ticket's rows in order, until one waits or none are due. */
  private async sendTicket(linearId: string): Promise<void> {
    for (;;) {
      const row = this.deps.store.nextRow(linearId);
      if (!row || row.nextTryAt > this.deps.now()) return;
      if ((await this.sendRow(row)) === 'waiting') return;
    }
  }

  private async sendRow(row: SpareTimeOutboxRow): Promise<RowOutcome> {
    const { store } = this.deps;
    const team = this.deps.readTeams().find((candidate) => candidate.teamId === row.teamId);
    if (team?.ownership !== 'own') return this.drop(row, 'refused-team');
    if (row.op === 'move' && !this.mayMoveTo(team, row.targetStatusId)) return this.drop(row, 'refused-target');
    if (row.afterMoveId) {
      const move = store.get(row.afterMoveId);
      if (move?.result !== 'moved' && move?.result !== 'already-there') return this.drop(row, 'move-not-made');
    }

    let status: SpareTimeTicketStatusRead;
    try {
      status = await this.deps.readTicketStatus(row.identifier);
    } catch {
      return this.backOff(row);
    }
    if (status.kind === 'gone') return this.drop(row, 'ticket-gone');

    return row.op === 'move' ? this.sendMove(row, status.statusId) : this.postOnce(row, row.commentText ?? '', 'posted');
  }

  /** The statuses Harness may move one of James's own tickets to. The done status is not among them. */
  private mayMoveTo(team: PlanQueueLinearTeam, statusId: string | null): boolean {
    return statusId !== null && [team.startedStatus.id, team.landedStatus.id, team.handBackStatus.id].includes(statusId);
  }

  private async sendMove(row: SpareTimeOutboxRow, currentStatusId: string): Promise<RowOutcome> {
    const { store } = this.deps;
    if (currentStatusId === row.targetStatusId) {
      store.markSent(row.id, 'already-there', this.deps.now());
      return 'done';
    }
    if (!row.allowedStatusIds.includes(currentStatusId)) {
      // A person moved the ticket since Harness last set it. Say so, and leave it where they put it.
      return this.postOnce(row, row.fallbackComment ?? '', 'person-moved');
    }
    store.markSending(row.id, this.deps.now());
    try {
      await this.deps.moveTicket(row.identifier, row.targetStatusId ?? '');
    } catch {
      return this.backOff(row);
    }
    store.markSent(row.id, 'moved', this.deps.now());
    return 'done';
  }

  /**
   * Posts a comment once. A row that was ever marked `sending` may already have posted it, so Linear's comments are searched
   * for the row's `Harness ref:` line first, and the text is only sent when the line is absent.
   */
  private async postOnce(row: SpareTimeOutboxRow, body: string, posted: 'posted' | 'person-moved'): Promise<RowOutcome> {
    const { store } = this.deps;
    if (row.attempts > 0) {
      let existing: readonly { body: string }[];
      try {
        existing = await this.deps.listComments(row.identifier);
      } catch {
        return this.backOff(row);
      }
      const marker = harnessRefLine(row.id);
      if (existing.some((comment) => comment.body.includes(marker))) {
        store.markSent(row.id, posted === 'person-moved' ? 'person-moved' : 'found', this.deps.now());
        return 'done';
      }
    }
    store.markSending(row.id, this.deps.now());
    try {
      await this.deps.postComment(row.identifier, body);
    } catch {
      return this.backOff(row);
    }
    store.markSent(row.id, posted, this.deps.now());
    return 'done';
  }

  private drop(row: SpareTimeOutboxRow, result: SpareTimeOutboxResult): RowOutcome {
    this.deps.store.markDropped(row.id, result, this.deps.now());
    return 'done';
  }

  private backOff(row: SpareTimeOutboxRow): RowOutcome {
    const at = this.deps.now();
    const failures = row.failures + 1;
    if (failures >= OUTBOX_MAX_FAILURES) {
      logger.warn('A spare time Linear write failed too many times and was given up', { op: row.op, failures });
      return this.drop(row, 'gave-up');
    }
    this.deps.store.markBackoff(row.id, at + outboxBackoffMs(failures), at);
    return 'waiting';
  }
}
