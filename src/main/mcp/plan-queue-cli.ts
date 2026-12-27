/**
 * `aio-mcp plan-queue` — see who owns each Plan Queue run, move one to another session,
 * resume a run or job, list or discard set-aside jobs, and read Queue health.
 *
 * `move` acts with James's authority, like Move on the Plan Queue page, so a session can take
 * over a run whose owner is asleep or will not answer a handover request. The MCP
 * `plan_queue_control` handover stays owner-only. `discard` is that tool's `discard-item` for
 * each job, under the same rules. `start-tickets` starts a run of tickets from James's issue tracker, as Start does
 * on the Plan Queue page, with the page's checks. Kept free of coordinator imports for the SEA.
 */
import { z } from 'zod';
import { OrchestratorToolsRpcClient, type OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';
import path from 'node:path';
import { planQueueIsDiscarded } from '../../shared/utils/plan-queue-discarded';
import { planQueueRunCanMove } from '../../shared/utils/plan-queue-run-movable';
import {
  PLAN_QUEUE_CLI_DISCARD_BATCH, PLAN_QUEUE_CLI_METHODS, PlanQueueCliDiscardPayloadSchema, PlanQueueCliDiscardResultSchema,
  PlanQueueCliMovePayloadSchema, PlanQueueCliMoveResultSchema, PlanQueueCliStartTicketsPayloadSchema, PlanQueueCliStartTicketsResultSchema,
} from './plan-queue-cli-contracts';

/** `list` reads the existing status tool rather than a second listing of the same runs. */
const STATUS_METHOD = 'orchestrator_tools.plan_queue_status';
/** A batch waits its turn behind other git work, so it can outlast the usual 30 seconds. */
const DISCARD_TIMEOUT_MS = 120_000;
/**
 * Loading the folder's ticket list (up to 200 calls to the issue tracker) and each ticket's text can take minutes. The
 * start keeps going in Harness if the command stops waiting, so a timeout says the run may have started.
 */
const START_TICKETS_TIMEOUT_MS = 300_000;

const StatusSchema = z.object({
  runs: z.array(z.object({
    runId: z.string(),
    parentInstanceId: z.string(),
    kind: z.string(),
    status: z.enum(['running', 'paused', 'completed', 'cancelled']),
    workspace: z.string(),
    items: z.array(z.object({ state: z.string(), discardedAt: z.number().optional() })),
  })),
});

/** Queue health as `plan_queue_status` gives it: the page's heading, its notice when there is one, then one key per line. */
const HealthSchema = z.object({
  queueHealth: z.object({ heading: z.string(), notice: z.string().optional() }).catchall(z.string()),
});

const JobsSchema = z.object({
  runs: z.array(z.object({
    runId: z.string(),
    workspace: z.string(),
    items: z.array(z.object({ itemId: z.string(), document: z.string(), state: z.string(), parkReason: z.string().optional(), discardedAt: z.number().optional() })),
  })),
});

export async function runPlanQueueCli(argv: readonly string[], deps: {
  client?: OrchestratorToolsRpcClientLike; stdout?: (text: string) => void; env?: Record<string, string | undefined>; cwd?: string;
} = {}): Promise<void> {
  const stdout = deps.stdout ?? (text => { process.stdout.write(text); });
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    stdout(HELP);
    return;
  }
  const json = rest.includes('--json');
  const args = rest.filter(arg => arg !== '--json');
  const client = (timeoutMs = 30_000) => deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs });
  if (command === 'list') {
    if (args.some(arg => arg !== '--all')) throw new Error('The list options are --all and --json.');
    const self = (deps.env ?? process.env)['AI_ORCHESTRATOR_INSTANCE_ID'];
    const movable = StatusSchema.parse(await client().call(STATUS_METHOD, {})).runs.flatMap(run => {
      const { items } = run;
      if (!planQueueRunCanMove({ status: run.status, items })) return [];
      return [{ runId: run.runId, kind: run.kind, status: run.status, workspace: run.workspace, documents: run.items.length,
        setAside: items.filter(item => item.state === 'parked' && !planQueueIsDiscarded(item)).length,
        ownedByThisSession: run.parentInstanceId === self, ownerInstanceId: run.parentInstanceId === self ? null : run.parentInstanceId }];
    });
    // Finished runs keep their set-aside jobs indefinitely; elsewhere they are noise for this session.
    const cwd = deps.cwd ?? process.cwd();
    const shown = args.includes('--all') ? movable
      : movable.filter(run => run.status === 'running' || run.status === 'paused' || sameFolderTree(run.workspace, cwd));
    const hidden = movable.length - shown.length;
    stdout(json ? `${JSON.stringify({ runs: shown, hiddenElsewhere: hidden }, null, 2)}\n` : formatList(shown, hidden));
    return;
  }
  if (command === 'move') {
    const payload = PlanQueueCliMovePayloadSchema.parse(parseMoveArgs(args));
    const result = PlanQueueCliMoveResultSchema.parse(await client().call(PLAN_QUEUE_CLI_METHODS.move, payload));
    stdout(json ? `${JSON.stringify(result, null, 2)}\n`
      : `Moved Plan Queue run ${result.runId} to ${sessionName(result.ownerInstanceId)}.\n`);
    return;
  }
  if (command === 'start-tickets') {
    const option = args.find(arg => arg.startsWith('-'));
    if (option) throw new Error(`Unknown plan-queue start-tickets option: ${option}`);
    if (args.length === 0) throw new Error('plan-queue start-tickets requires at least one ticket, for example ORC-2.');
    const payload = PlanQueueCliStartTicketsPayloadSchema.parse({ identifiers: args });
    const answer = await client(START_TICKETS_TIMEOUT_MS).call(PLAN_QUEUE_CLI_METHODS.startTickets, payload).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(/timed out/i.test(message)
        ? `${message}. The run may still have started: run \`aio-mcp plan-queue list\` before trying again.` : message);
    });
    const result = PlanQueueCliStartTicketsResultSchema.parse(answer);
    stdout(json ? `${JSON.stringify(result, null, 2)}\n` : [
      `Started Plan Queue run ${result.runId} for ${result.started.join(', ')}. This session owns it: questions the queue cannot settle come here, and a summary when the run ends. plan_queue_status shows its progress.\n`,
      ...(result.alreadyInARun.length > 0 ? [`Already in a run, so left out: ${result.alreadyInARun.join(', ')}.\n`] : []),
      ...result.notes.map(note => `${note}\n`),
    ].join(''));
    return;
  }
  if (command === 'resume' || command === 'resume-item') {
    const run = command === 'resume';
    if (args.length !== 1 || args[0].startsWith('-')) throw new Error(`plan-queue ${command} requires one ${run ? '<run-id>' : '<item-id>'}.`);
    const id = z.string().trim().min(1).max(200).parse(args[0]);
    const payload = run ? { action: command, run_id: id } : { action: command, item_id: id };
    const result = z.object({ done: z.literal(true) }).parse(await client().call('orchestrator_tools.plan_queue_control', payload));
    stdout(json ? `${JSON.stringify(result)}\n` : `Resume accepted for ${run ? 'run' : 'job'} ${id}.\n`);
    return;
  }
  if (command === 'recheck-readiness') {
    if (args.length !== 1 || args[0].startsWith('-')) throw new Error('plan-queue recheck-readiness requires one <item-id>.');
    const itemId = z.string().trim().min(1).max(200).parse(args[0]);
    const result = z.object({ done: z.literal(true) }).parse(await client().call('orchestrator_tools.plan_queue_control', {
      action: 'recheck-readiness', item_id: itemId,
    }));
    stdout(json ? `${JSON.stringify(result)}\n` : 'Readiness will be investigated again; no answer or permission was supplied. A paused run stays paused.\n');
    return;
  }
  if (command === 'jobs') {
    if (args.some(arg => arg !== '--all')) throw new Error('The jobs options are --all and --json.');
    const cwd = deps.cwd ?? process.cwd();
    const jobs = JobsSchema.parse(await client().call(STATUS_METHOD, {})).runs
      .filter(run => args.includes('--all') || sameFolderTree(run.workspace, cwd))
      .flatMap(run => run.items.filter(item => item.state === 'parked' && !planQueueIsDiscarded(item))
        .map(item => ({ itemId: item.itemId, runId: run.runId, document: item.document, reason: item.parkReason ?? null })));
    if (json) stdout(`${JSON.stringify({ jobs }, null, 2)}\n`);
    else if (jobs.length === 0) stdout('No set-aside jobs here. Add --all to look in other folders.\n');
    else stdout(jobs.map(job => `${job.itemId} | ${job.reason ?? 'no reason recorded'} | ${job.document}\n`).join(''));
    return;
  }
  if (command === 'health') {
    if (args.length > 0) throw new Error('The health option is --json.');
    const { heading, notice, ...lines } = HealthSchema.parse(await client().call(STATUS_METHOD, {})).queueHealth;
    stdout(json ? `${JSON.stringify({ heading, notice: notice ?? null, lines }, null, 2)}\n`
      : [heading, ...(notice ? [notice] : []), ...Object.entries(lines).map(([label, value]) => `${label}: ${value}`)].join('\n') + '\n');
    return;
  }
  if (command === 'discard') {
    const itemIds = parseDiscardArgs(args);
    const rpc = client(DISCARD_TIMEOUT_MS);
    const discarded: string[] = [];
    const leftInPlace: { itemId: string; what: string[] }[] = [];
    const failed: { itemId: string; error: string }[] = [];
    for (let start = 0; start < itemIds.length; start += PLAN_QUEUE_CLI_DISCARD_BATCH) {
      const batch = itemIds.slice(start, start + PLAN_QUEUE_CLI_DISCARD_BATCH);
      try {
        const result = PlanQueueCliDiscardResultSchema.parse(await rpc.call(PLAN_QUEUE_CLI_METHODS.discard, PlanQueueCliDiscardPayloadSchema.parse({ itemIds: batch })));
        discarded.push(...result.discarded);
        leftInPlace.push(...result.leftInPlace);
        failed.push(...result.failed);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failed.push(...batch.map(itemId => ({ itemId, error: message })));
      }
    }
    stdout(json ? `${JSON.stringify({ discarded, leftInPlace, failed }, null, 2)}\n` : [
      ...discarded.map(itemId => `Discarded job ${itemId}.\n`),
      ...leftInPlace.map(({ itemId, what }) => `Left in place for job ${itemId}: ${what.join(', ')}\n`),
      ...failed.map(({ itemId, error }) => `Could not discard job ${itemId}: ${error}\n`),
    ].join(''));
    if (failed.length > 0) throw new Error(`${failed.length} of ${itemIds.length} job(s) failed or timed out. It is safe to run the same command again.`);
    return;
  }
  throw new Error(`Unknown plan-queue command: ${command}. Use list, resume, resume-item, move, jobs, discard, health, recheck-readiness or start-tickets.`);
}

function parseDiscardArgs(args: readonly string[]): string[] {
  const option = args.find(arg => arg.startsWith('-'));
  if (option) throw new Error(`Unknown plan-queue discard option: ${option}`);
  if (args.length === 0) throw new Error('plan-queue discard requires at least one <item-id>; run `aio-mcp plan-queue jobs` to find them.');
  return [...new Set(args)];
}

function parseMoveArgs(args: readonly string[]): { runId?: string; targetInstanceId?: string } {
  let runId: string | undefined;
  let targetInstanceId: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--to') { targetInstanceId = args[index + 1] ?? ''; index += 1; }
    else if (arg.startsWith('--to=')) targetInstanceId = arg.slice('--to='.length);
    else if (arg.startsWith('-')) throw new Error(`Unknown plan-queue move option: ${arg}`);
    else if (runId === undefined) runId = arg;
    else throw new Error(`Unexpected plan-queue move argument: ${arg}`);
  }
  if (!runId) throw new Error('plan-queue move requires <run-id>; run `aio-mcp plan-queue list` to find it.');
  if (targetInstanceId !== undefined && !targetInstanceId.trim()) throw new Error('--to needs a session id.');
  return { runId, ...(targetInstanceId !== undefined ? { targetInstanceId } : {}) };
}

function sessionName(id: string | null): string {
  return id === null ? 'this session' : `session ${id}`;
}

/** The run's folder is this folder, inside it, or contains it. */
function sameFolderTree(workspace: string, cwd: string): boolean {
  const inside = (child: string, parent: string) => {
    const relative = path.relative(parent, child);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  };
  return inside(workspace, cwd) || inside(cwd, workspace);
}

function formatList(runs: readonly { runId: string; kind: string; status: string; workspace: string; documents: number; setAside: number; ownedByThisSession: boolean; ownerInstanceId: string | null }[], hidden: number): string {
  const more = hidden > 0 ? `${hidden} finished run(s) in other folders still hold set-aside jobs; add --all to list them.\n` : '';
  if (runs.length === 0) return `No Plan Queue runs to move here.\n${more}`;
  return `${runs.map(run => [
    `${run.runId} | ${run.status} | ${run.kind} | ${run.documents} document(s)${run.setAside ? `, ${run.setAside} set aside` : ''} | owner: ${sessionName(run.ownerInstanceId)}`,
    `  workspace: ${run.workspace}`,
    ...(run.ownedByThisSession ? [] : [`  take over: aio-mcp plan-queue move ${run.runId}`]),
  ].join('\n')).join('\n\n')}\n${more ? `\n${more}` : ''}`;
}

const HELP = [
  'Usage:',
  '  aio-mcp plan-queue list [--all] [--json]',
  '  aio-mcp plan-queue resume <run-id> [--json]',
  '  aio-mcp plan-queue resume-item <item-id> [--json]',
  '  aio-mcp plan-queue move <run-id> [--to <session-id>] [--json]',
  '  aio-mcp plan-queue jobs [--all] [--json]',
  '  aio-mcp plan-queue discard <item-id> [<item-id>...] [--json]',
  '  aio-mcp plan-queue health [--json]',
  '  aio-mcp plan-queue recheck-readiness <item-id> [--json]',
  '  aio-mcp plan-queue start-tickets <ticket> [<ticket>...] [--json]',
  '',
  'list  Plan Queue runs that can be moved, and the session that owns each: every',
  '      running and paused run, and finished runs in this folder that still hold',
  '      set-aside jobs. --all adds finished runs in other folders.',
  'resume  Continue a paused run. resume-item puts a set-aside job back in the queue.',
  '      A paused run stays paused when you resume a job. Find ids with list or jobs --all.',
  '      Any ordinary session can resume work across folders and providers, even after',
  '      a restart. The owner and notifications stay the same. Queue sessions and',
  '      runs reserved for Harness are excluded.',
  'move  Make another session the owner of a run: this session, or --to <session-id>.',
  '      It acts for James, like Move on the Plan Queue page, so the current owner does',
  '      not have to agree. Use it only for work James has asked you to do, and say',
  '      which run you moved and why.',
  '      No document may be being worked on or checked; pause the run first if one is.',
  '      The new owner gets the run\'s questions and summary, and is woken if it is',
  '      asleep. The previous owner is told, unless it is asleep. A session the queue',
  '      started cannot move a run, and a finished run with no set-aside jobs left',
  '      cannot be moved.',
  'jobs  Set-aside jobs in this folder, with the id, why each stopped and its document.',
  '      --all adds other folders.',
  'discard  Remove set-aside jobs and delete their branches, like Discard on the Plan',
  '      Queue page. You do not need to own the run. Any work a branch held is kept for',
  '      30 days; restore-discarded on plan_queue_control brings a job back. A job that',
  '      fails does not stop the others, and it is safe to run the same command again.',
  '      If git will not release a branch or worktree, the job still leaves the list, and',
  '      what was left in place is listed. A session the queue started cannot discard.',
  'health  Queue health, in the same words as the Plan Queue page: how much work lands,',
  '      how long checks take, where full test runs happened, and the notice the page',
  '      shows when tests have moved to this Mac because the test machine can\'t be reached.',
  'recheck-readiness  Investigate an unanswered readiness question again. Owner only;',
  '      the item must not have started. No answer or permission is supplied, and',
  '      a paused run stays paused. Find item ids with plan_queue_status.',
  'start-tickets  Start a run of tickets from James\'s issue tracker, named like ORC-2,',
  '      as Start does on the Plan Queue page. The tickets must be waiting in this',
  '      session\'s folder\'s list on that page, and this session owns the run. The page\'s',
  '      rules all apply: the team\'s settings, the providers it allows, and one run per',
  '      ticket. Use it only for work James has asked you to do. A session working on a',
  '      ticket, and a session the queue started, cannot start one. It replaces a list',
  '      the page has loaded for the same folder.',
  '',
].join('\n');
