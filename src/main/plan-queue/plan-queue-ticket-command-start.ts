/**
 * `aio-mcp plan-queue start-tickets <ORC-2> ...`: starts a Linear run from the command line, for work James has asked a
 * session to do (James, 7 December 2026: "change it so you can do it from the CLI"). Until then a Linear run started only
 * from the Plan Queue page, after James opened each ticket.
 *
 * It does what the page does, through the same pieces (`linear-start-sources.ts`), so every rule of the page's Start
 * holds: it loads the calling session's folder's list, reads the text of each named ticket, then starts the run from that
 * preview with the session as its owner. `createLinearRun` then refuses a client team, a team that is not ready, an
 * unusable connection and a provider a team does not allow, and leaves out a ticket another run holds (refusing only
 * when every named ticket is held), exactly as for the page.
 *
 * Refused before anything is read: a session that works on a Linear ticket (it has no Linear tools, and must not start
 * the work that would give some back), and a Plan Queue worker, checker, triage or live-test child (the RPC handler checks
 * those). Loading the list replaces any list the page holds for the same folder, as a second page load would.
 *
 * The command reaches this file by a lazy import from `orchestrator-tools-rpc-plan-queue.ts`, so nothing under
 * `src/main/mcp/` names Linear (`linear-not-agent-reachable.spec.ts` lists this route on purpose).
 */
import { isInstanceLinearRun } from '../instance/lifecycle/linear-run-session-scoping';
import { getLogger } from '../logging/logger';
import { getPlanQueueCoordinator } from './plan-queue-coordinator';
import { linearStartSources, readPreviewNotingFailure } from './linear/linear-start-sources';
import { linearStartCannotTick } from './plan-queue-linear-run-create';

const logger = getLogger('PlanQueueTicketCommand');

export const TICKET_COMMAND_LINEAR_SESSION = 'This session works on a Linear ticket, so it can\'t start a Linear run.';
export const TICKET_COMMAND_NO_FOLDER = 'This session has no folder, so there is no list of tickets to start from.';
export const ticketCommandBriefCut = (identifier: string): string =>
  `${identifier} is long, so the worker gets the start of its text in its prompt and the full text in a file.`;
export const ticketCommandNotListed = (missing: readonly string[], listed: readonly string[]): string =>
  `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not waiting to start in this session's folder. `
  + (listed.length > 0 ? `Waiting: ${listed.join(', ')}.` : 'No tickets are waiting.');

export interface TicketCommandStartResult {
  runId: string;
  started: string[];
  alreadyInARun: string[];
  notes: string[];
}

export async function startTicketsFromCommand(callerInstanceId: string, identifiers: readonly string[]): Promise<TicketCommandStartResult> {
  if (isInstanceLinearRun(callerInstanceId)) throw new Error(TICKET_COMMAND_LINEAR_SESSION);
  const queue = getPlanQueueCoordinator();
  const folder = queue.sessionFolder(callerInstanceId);
  if (!folder) throw new Error(TICKET_COMMAND_NO_FOLDER);

  const sources = linearStartSources();
  const preview = await readPreviewNotingFailure(() => sources.preview.load(folder));
  const byIdentifier = new Map(preview.rows.map((row) => [row.identifier.toUpperCase(), row]));
  const wanted = [...new Set(identifiers.map((identifier) => identifier.trim().toUpperCase()))];
  const missing = wanted.filter((identifier) => !byIdentifier.has(identifier));
  if (missing.length > 0) throw new Error(ticketCommandNotListed(missing, preview.rows.filter((row) => row.canTick).map((row) => row.identifier)));

  const rows = wanted.map((identifier) => byIdentifier.get(identifier)!);
  // Refused before any text is read, so a ticket that cannot start spends none of the preview's calls.
  const unstartable = rows.find((row) => !row.canTick);
  if (unstartable) throw new Error(linearStartCannotTick(unstartable.identifier, unstartable.reason));
  // The page's Start needs each ticket's text loaded first: the run is written from the text held here.
  // The page warns before Start when a ticket's brief will be cut; the command passes the same warning back.
  const cut: string[] = [];
  for (const row of rows) {
    const text = await readPreviewNotingFailure(() => sources.preview.loadText(preview.previewId, row.id));
    if (text.overLimit) cut.push(ticketCommandBriefCut(row.identifier));
  }
  const result = await queue.startLinearRun({ parentInstanceId: callerInstanceId, previewId: preview.previewId, linearIds: rows.map((row) => row.id) }, sources);
  const started = rows.map((row) => row.identifier).filter((identifier) => !result.excluded.includes(identifier));
  logger.info('Linear run started through aio-mcp', { runId: result.run.id, requestedBy: callerInstanceId, tickets: started });
  return {
    runId: result.run.id,
    started,
    alreadyInARun: result.excluded,
    notes: [...cut, ...result.accountNotes],
  };
}
