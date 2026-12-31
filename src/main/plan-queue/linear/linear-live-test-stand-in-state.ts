/**
 * The stand-in Linear's invented workspace state, and the one record that keeps it across a Quit and reopen of a
 * live-test copy when `start` was asked to (`keepAcrossRestart`). The record sits in the copy's own profile folder and
 * holds the port, the invented tickets, their status history and their comments. It holds no token: that stays in the
 * copy's protected connector storage, and the record has only its hash, to tell whether the saved one is still it.
 *
 * A missing record means nothing was kept. A record that is not a plain file of this user's, is not as the stand-in
 * writes it, or names another profile throws, and is left where it is until `clear` removes it.
 */
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { LINEAR_COMMENT_MAX_CHARS, LINEAR_PAGE_MAX_ITEMS, LINEAR_STATE_HISTORY_MAX_ITEMS } from './linear-ticket-schemas';

export const LIVE_TEST_LINEAR_MAX_TICKETS = 5;
/** The most of each one ticket can hold: what Harness reads in one answer, because the stand-in does not split its lists into pages. */
export const STAND_IN_MAX_COMMENTS = LINEAR_PAGE_MAX_ITEMS;
export const STAND_IN_MAX_STAYS = LINEAR_STATE_HISTORY_MAX_ITEMS;
export const LIVE_TEST_LINEAR_STAND_IN_FILE = 'live-test-linear-stand-in.json';
const UNUSABLE = 'The kept stand-in Linear record is damaged or is not a plain private file.';

export const STAND_IN_STATUSES = [
  { id: 'lt-status-backlog', name: 'Backlog', type: 'backlog' },
  { id: 'lt-status-todo', name: 'Todo', type: 'unstarted' },
  { id: 'lt-status-ready', name: 'Ready for Harness', type: 'unstarted' },
  { id: 'lt-status-progress', name: 'In Progress', type: 'started' },
  { id: 'lt-status-qa', name: 'Ready for QA/Test', type: 'started' },
  { id: 'lt-status-done', name: 'Done', type: 'completed' },
] as const;

/** The comments the stand-in takes, and so the only ones its record can hold: not empty, and no longer than Harness reads. */
export const isStandInCommentBody = (body: string): boolean => body !== '' && body.length <= LINEAR_COMMENT_MAX_CHARS;

/** The id of a ticket's comment at `index` in its list. */
export const standInCommentId = (ticketNumber: number, index: number): string => `lt-comment-${ticketNumber}-${index + 1}`;

const statusId = z.enum(STAND_IN_STATUSES.map((status) => status.id));
/** Only as `Date.toISOString` writes it, so that times compare in order as text. */
const time = z.iso.datetime({ precision: 3 });
const StaySchema = z.object({ statusId, startedAt: time, endedAt: time.nullable() }).strict();
const CommentSchema = z.object({ id: z.string(), body: z.string(), createdAt: time }).strict();
const TicketSchema = z.object({
  number: z.number().int().min(1).max(LIVE_TEST_LINEAR_MAX_TICKETS),
  title: z.string(),
  description: z.string(),
  priority: z.number().int(),
  statusId,
  // `abort`, because `isAsWritten` reads the first stay and would otherwise still run on an empty list.
  stays: z.array(StaySchema).min(1, { abort: true }).max(STAND_IN_MAX_STAYS),
  comments: z.array(CommentSchema).max(STAND_IN_MAX_COMMENTS),
}).strict();
/** A ticket as `start` makes it: invented text fixed by its number, ready for Harness, no comments. */
export const newStandInTicket = (number: number, startedAt: string): z.infer<typeof TicketSchema> => ({
  number,
  title: `Invented scratch ticket ${number}`,
  description: `Add a line saying "live-test ticket ${number}" to the scratch repository's notes file.`,
  priority: 3,
  statusId: 'lt-status-ready',
  stays: [{ statusId: 'lt-status-ready', startedAt, endedAt: null }],
  comments: [],
});
/**
 * What `start` and every write after it keep true. Tickets are numbered from 1 in order and all began together, as
 * `newStandInTicket` makes them. Each stay ends when the next one starts and never before its own start; only the last
 * is open, on the ticket's own status. Comments are numbered in order, each one the stand-in takes, none older than the
 * one before it or than the ticket.
 */
const isAsWritten = (tickets: z.infer<typeof TicketSchema>[]): boolean =>
  tickets.every((ticket, index) => {
    const asMade = newStandInTicket(index + 1, tickets[0].stays[0].startedAt);
    return ticket.number === asMade.number
      && ticket.title === asMade.title
      && ticket.description === asMade.description
      && ticket.priority === asMade.priority
      && ticket.stays[0].statusId === asMade.statusId
      && ticket.stays[0].startedAt === asMade.stays[0].startedAt
      && ticket.stays.every((stay, at) =>
        stay.endedAt === (ticket.stays[at + 1]?.startedAt ?? null) && (stay.endedAt === null || stay.endedAt >= stay.startedAt))
      && ticket.stays.at(-1)?.statusId === ticket.statusId
      && ticket.comments.every((comment, at) =>
        comment.id === standInCommentId(ticket.number, at)
        && isStandInCommentBody(comment.body)
        && comment.createdAt >= (ticket.comments[at - 1]?.createdAt ?? ticket.stays[0].startedAt));
  });
const RecordSchema = z.object({
  schemaVersion: z.literal(1),
  dataPath: z.string(),
  port: z.number().int().min(1).max(65535),
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  tickets: z.array(TicketSchema).max(LIVE_TEST_LINEAR_MAX_TICKETS).refine(isAsWritten),
}).strict();

export type StandInStatusId = z.infer<typeof statusId>;
export type StandInTicket = z.infer<typeof TicketSchema>;
export interface KeptStandIn { port: number; tokenHash: string; tickets: StandInTicket[] }

export interface LiveTestLinearStandInStore {
  load(): KeptStandIn | null;
  save(kept: KeptStandIn): void;
  remove(): void;
}

export function liveTestLinearStandInStoreIn(dataPath: string): LiveTestLinearStandInStore {
  const file = join(dataPath, LIVE_TEST_LINEAR_STAND_IN_FILE);
  // One fixed name, so a write cut off by a quit leaves at most one file, which the next write or `remove` clears.
  const temp = `${file}.tmp`;
  return {
    load() {
      let stat: ReturnType<typeof lstatSync>;
      try {
        stat = lstatSync(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
      // One name only, this user's, with exactly the mode `save` gives it. Windows has no such mode bits.
      const modeChanged = process.platform !== 'win32' && (stat.mode & 0o7777) !== 0o600;
      if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()) || modeChanged) {
        throw new Error(UNUSABLE);
      }
      let json: unknown;
      try {
        json = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        throw new Error(UNUSABLE);
      }
      const record = RecordSchema.safeParse(json);
      if (!record.success) throw new Error(UNUSABLE);
      if (record.data.dataPath !== dataPath) throw new Error('The kept stand-in Linear record belongs to another profile.');
      const { port, tokenHash, tickets } = record.data;
      return { port, tokenHash, tickets };
    },
    save({ port, tokenHash, tickets }) {
      rmSync(temp, { force: true });
      // `wx` will not open a link or an existing file; the rename replaces the name.
      writeFileSync(temp, `${JSON.stringify({ schemaVersion: 1, dataPath, port, tokenHash, tickets })}\n`, { flag: 'wx', mode: 0o600 });
      renameSync(temp, file);
    },
    remove() {
      // Both names are the stand-in's own, so whatever took their place goes too, a folder included. A link loses only
      // its own name.
      rmSync(temp, { recursive: true, force: true });
      rmSync(file, { recursive: true, force: true });
    },
  };
}
