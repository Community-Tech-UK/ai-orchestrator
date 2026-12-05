/**
 * The only two things Harness does to a Linear ticket: move it to a status and post a comment. Nothing else calls the
 * write tool (`linear-not-agent-reachable.spec.ts` lists who may name this file).
 *
 * Each function sends exactly the arguments the connector's tool takes and nothing else (read from its tool list on
 * 5 December 2026): `save_issue` takes the ticket's short address as `id` and a status id as `state`; `save_comment`
 * takes the address as `issueId` and the Markdown text as `body`. The caller decides which tickets may be written to
 * (own teams only) and what the words are (`spare-time-comments.ts`); this file only refuses an argument of the wrong
 * shape. `listLinearComments` is a read, here so the outbox's three Linear operations sit together.
 */
import { z } from 'zod';
import { callLinearWriteTool, type LinearCallDependencies } from './linear-call';
import { LINEAR_MAX_PAGES } from './linear-paging';
import { LINEAR_COMMENT_MAX_CHARS, LINEAR_IDENTIFIER_PATTERN } from './linear-ticket-schemas';
import { LinearCallCounter, listLinearTicketComments } from './linear-tickets';

/** Linear's answer to a write is not read: a write that went through is a success whatever it says back. */
const AnyResult = z.unknown();

function requireIdentifier(identifier: string): void {
  if (!LINEAR_IDENTIFIER_PATTERN.test(identifier)) throw new Error('A ticket is written to by its short address, such as COM-123.');
}

/** Moves a ticket to a status, named by Linear's id for it. */
export async function moveLinearTicket(
  identifier: string,
  statusId: string,
  dependencies?: LinearCallDependencies,
): Promise<void> {
  requireIdentifier(identifier);
  if (!statusId.trim()) throw new Error('A ticket is moved to a status by its id.');
  await callLinearWriteTool('save_issue', { id: identifier, state: statusId }, AnyResult, dependencies);
}

/** Posts a comment on a ticket. The text is written by `spare-time-comments.ts`, never by a session or from a ticket. */
export async function postLinearComment(
  identifier: string,
  body: string,
  dependencies?: LinearCallDependencies,
): Promise<void> {
  requireIdentifier(identifier);
  if (!body.trim()) throw new Error('A comment needs text.');
  if (body.length > LINEAR_COMMENT_MAX_CHARS) throw new Error('A comment is too long to post.');
  await callLinearWriteTool('save_comment', { issueId: identifier, body }, AnyResult, dependencies);
}

export interface ListedLinearComment {
  id: string;
  body: string;
  createdAt: string;
}

/** Every comment on a ticket, every page, in Linear's creation order, so the outbox can look for a comment's `Harness ref:` line. */
export async function listLinearComments(
  identifier: string,
  dependencies?: LinearCallDependencies,
): Promise<ListedLinearComment[]> {
  const read = await listLinearTicketComments(identifier, new LinearCallCounter(LINEAR_MAX_PAGES), dependencies);
  return read.value.map(({ id, body, createdAt }) => ({ id, body, createdAt }));
}
