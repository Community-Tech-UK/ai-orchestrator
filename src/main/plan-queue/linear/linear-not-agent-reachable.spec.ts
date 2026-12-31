/**
 * No agent can reach the Linear call. Agents get at the app through MCP tools, the `aio-mcp` command and the session
 * RPC, all of which live under `src/main/mcp/`, plus the Plan Queue's own tool operations. This guard fails if any
 * file outside the Linear folder imports the Linear call modules. A later step that wires the Linear code into
 * the app (never into those routes) adds its file to the list below on purpose.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PlanQueueStartArgsSchema } from '@contracts/schemas/plan-queue';
import { ORCHESTRATOR_CORE_TOOL_NAMES } from '../../mcp/orchestrator-mcp-deferral';
import { PLAN_QUEUE_TOOL_NAMES } from '../../mcp/plan-queue-tools';
import type { PlanQueueCoordinator } from '../plan-queue-coordinator';
import { createPlanQueueRun, LINEAR_RUN_NOT_HERE_MESSAGE, type RunCreateHost } from '../plan-queue-run-create';
import { createPlanQueueToolOperations } from '../plan-queue-tool-operations';

const ROOT = join(__dirname, '..', '..', '..', '..');
const LINEAR_FOLDER = join('src', 'main', 'plan-queue', 'linear') + sep;
/**
 * Files outside the Linear folder that may import it, each on purpose:
 * - the operator's IPC handlers for the Plan Queue page: they answer the page, never an agent;
 * - the checked saves for the team rules, folder links and connection (`plan-queue-checked-saves.ts`): the page's
 *   handlers and the privileged settings command both save them through it, so the command makes the checks the page
 *   makes (2026-12-04; the connection 2026-12-06). It reads Linear only through the team-rule and connection services'
 *   own calls (the connection's is "who am I"). The command reaches it by a lazy
 *   import of a path that names no Linear folder, and nothing under `src/main/mcp/` names Linear (the second test below
 *   still holds), so no tool, command or RPC method can call the Linear read directly;
 * - the Linear work source (`plan-queue-linear-source.ts`): the queue's own code, run by the app for a Linear run. It
 *   is reached only through `plan-queue-work-sources.ts`, which imports the source file and not the Linear folder, and
 *   nothing under `src/main/mcp/` names it (the second test below), so no tool, command or RPC method can call it;
 * - the spare-time queue and its singleton (`spare-time-queue*.ts`): a read-only list of the tickets in a team's ready status for
 *   the app's own claim step and the Plan Queue page. Nothing under `src/main/mcp/` names them.
 * - the "Spare time" service's singleton: the app's own timer reads a ticket live, and its status, before it starts one and
 *   while it runs. It is started from the app's late start-up steps and names no tool; the approval test below fails if
 *   anything under `src/main/mcp/` names the spare-usage folder, the spare-time files or the Stop call. There is no confirm
 *   call at all (a ticket is approved by a person's move in Linear), and the same test fails if one is added.
 * - the Linear write (`linear-write.ts`) is inside the Linear folder, so the first test does not list it; the write test
 *   at the end names every file that may mention the write tools or that file, on purpose. `spare-time-comments.ts` only
 *   makes text and imports nothing from the Linear folder, so it is not an importer either.
 * - the spare-time outbox sender's wiring (`spare-time-outbox-sender-singleton.ts`): the one file outside the Linear folder
 *   that names `linear-write`. It hands the sender plain functions for the move, the comment and the comment list, so
 *   `spare-time-outbox-sender.ts` itself imports nothing from the Linear folder, and it is on both lists on purpose.
 * - the spare-time run's own file (`plan-queue-spare-time-run.ts`) imports nothing from the Linear folder: the service hands it the
 *   team rules, the readiness check and the connection's reason, as the page's handler does for the page's run. It is not an
 *   importer, but it imports `plan-queue-linear-run-create.ts` for the helpers both starts share, so it is on the
 *   "starts a Linear run" list below on purpose, and the spare-time start test names who may call it.
 * - the command-line Linear start (`plan-queue-ticket-command-start.ts`, James 2026-12-07): `aio-mcp plan-queue start-tickets`
 *   starts a run from the calling session's folder's list, through the same start sources as the page
 *   (`linear/linear-start-sources.ts`), so the page's checks all apply. The command reaches it by a lazy import of a path that
 *   names no Linear folder, and it refuses a session working on a Linear ticket and a queue session;
 * - the "Spare time" IPC handlers (`spare-time-handlers.ts`): they answer the page only, behind the trusted-sender check.
 *   They tell the connection a Linear read failed and turn a Linear failure into Harness's own words. Their one action is Stop,
 *   which only the app's own window can send.
 * - the live-test stand-in Linear's IPC handler (`live-test-linear-stand-in-handlers.ts`): registered only in a live-test copy
 *   (it returns before `ipcMain.handle` otherwise), behind the trusted-sender check. It starts and clears a loopback server of
 *   invented tickets; it calls no real Linear and nothing under `src/main/mcp/` names it.
 * - the app's start-up steps (`initialization-steps.ts`): in a live-test copy only, they restore that same stand-in's kept
 *   invented tickets after a Quit and reopen.
 */
const ALLOWED_IMPORTERS: readonly string[] = [
  join('src', 'main', 'app', 'initialization-steps.ts'),
  join('src', 'main', 'ipc', 'handlers', 'plan-queue-linear-handlers.ts'),
  join('src', 'main', 'ipc', 'handlers', 'live-test-linear-stand-in-handlers.ts'),
  join('src', 'main', 'ipc', 'handlers', 'spare-time-handlers.ts'),
  join('src', 'main', 'plan-queue', 'plan-queue-checked-saves.ts'),
  join('src', 'main', 'plan-queue', 'plan-queue-linear-source.ts'),
  join('src', 'main', 'plan-queue', 'plan-queue-ticket-command-start.ts'),
  join('src', 'main', 'spare-usage', 'spare-time-queue.ts'),
  join('src', 'main', 'spare-usage', 'spare-time-queue-singleton.ts'),
  join('src', 'main', 'spare-usage', 'spare-usage-service-singleton.ts'),
  join('src', 'main', 'spare-usage', 'spare-time-outbox-sender-singleton.ts'),
];
const IMPORT = /from\s+['"][^'"]*\/linear\/[^'"]*['"]|from\s+['"]\.\/linear\/|linear-call['"]|linear-connector-address['"]/;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (entry === 'node_modules' || entry === 'dist') return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(path) ? [path] : [];
  });
}

describe('the Linear call is not reachable by agents', () => {
  it('is imported by nothing outside its own folder', () => {
    const importers = ['src/main', 'src/preload', 'src/shared', 'packages']
      .flatMap((folder) => sourceFiles(join(ROOT, folder)))
      .map((path) => relative(ROOT, path))
      .filter((path) => !path.startsWith(LINEAR_FOLDER))
      .filter((path) => IMPORT.test(readFileSync(join(ROOT, path), 'utf8')))
      .filter((path) => !ALLOWED_IMPORTERS.includes(path));
    expect(importers).toEqual([]);
  });

  it('registers no tool, command or RPC method named for it', () => {
    // Two connector builders name Linear only to leave its connectors out of a session working on a Linear ticket
    // (2026-12-05), and the agent connector service only to refuse adding one there (2026-12-13). They import no
    // Linear call; the connector list names Linear only to refuse giving a live-test copy's stand-in to AI sessions
    // (2026-12-31); the service's tools add and sign in connectors and never call Linear themselves. The `plan-queue start-tickets` command exists on
    // purpose (2026-12-07); it names no Linear call or folder, and the start test below pins its one route.
    const takesLinearAway = [
      join('src', 'main', 'mcp', 'orchestrator-injection-reader.ts'),
      join('src', 'main', 'mcp', 'workspace-mcp-connector-materialize.ts'),
      join('src', 'main', 'mcp', 'connector-agent-service.ts'),
      join('src', 'main', 'mcp', 'orchestrator-mcp-repository.ts'),
    ];
    const agentRoutes = sourceFiles(join(ROOT, 'src/main/mcp'))
      .map((path) => relative(ROOT, path))
      .filter((path) => /linear/i.test(readFileSync(join(ROOT, path), 'utf8')))
      .filter((path) => !takesLinearAway.includes(path));
    expect(agentRoutes).toEqual([]);
  });

  it('reaches the Start preview only through the start sources, from the page\'s handlers and the command-line start', () => {
    // The preview holds ticket text in memory. Outside the Linear folder nothing names it; the page's handlers and the
    // command-line start reach it through `linear-start-sources.ts` alone, and no tool, command or RPC method names either.
    const preview = /LinearPreviewService|linear-preview(-singleton)?['"]/;
    const sources = /linear-start-sources['"]/;
    const outsideLinear = ['src/main', 'src/preload', 'src/shared', 'packages']
      .flatMap((folder) => sourceFiles(join(ROOT, folder)))
      .map((path) => relative(ROOT, path))
      .filter((path) => !path.startsWith(LINEAR_FOLDER));
    expect(outsideLinear.filter((path) => preview.test(readFileSync(join(ROOT, path), 'utf8')))).toEqual([]);
    expect(outsideLinear.filter((path) => sources.test(readFileSync(join(ROOT, path), 'utf8'))).sort()).toEqual([
      join('src', 'main', 'ipc', 'handlers', 'plan-queue-linear-handlers.ts'),
      join('src', 'main', 'plan-queue', 'plan-queue-ticket-command-start.ts'),
    ]);
    const routes = sourceFiles(join(ROOT, 'src/main/mcp')).filter((path) => preview.test(readFileSync(path, 'utf8')) || sources.test(readFileSync(path, 'utf8')));
    expect(routes).toEqual([]);
  });

  it('starts a Linear run only from the Plan Queue page\'s own handler and the one start-tickets command', () => {
    // Making a run from a preview is the one step that turns tickets into work. The coordinator method is called by the
    // page's handler and by the command-line start (James, 2026-12-07); no tool, RPC method or tool operation names it,
    // and the command reaches it only through `plan-queue-ticket-command-start.ts`, named by one RPC file below.
    const start = /startLinearRun|createLinearRun|PLAN_QUEUE_LINEAR_START|plan-queue-linear-run-create['"]/;
    const reachers = ['src/main', 'src/preload', 'src/shared', 'packages']
      .flatMap((folder) => sourceFiles(join(ROOT, folder)))
      .map((path) => relative(ROOT, path))
      .filter((path) => !path.endsWith('.test-helpers.ts'))
      .filter((path) => start.test(readFileSync(join(ROOT, path), 'utf8')))
      .sort();
    expect(reachers).toEqual([
      join('packages', 'contracts', 'src', 'channels', 'plan-queue.channels.ts'),
      join('src', 'main', 'ipc', 'handlers', 'plan-queue-linear-handlers.ts'),
      join('src', 'main', 'plan-queue', 'plan-queue-coordinator.ts'),
      join('src', 'main', 'plan-queue', 'plan-queue-linear-run-create.ts'),
      join('src', 'main', 'plan-queue', 'plan-queue-spare-time-run.ts'),
      join('src', 'main', 'plan-queue', 'plan-queue-ticket-command-start.ts'),
      join('src', 'preload', 'domains', 'plan-queue.preload.ts'),
      join('src', 'preload', 'generated', 'channels.ts'),
    ]);
    const routes = [...sourceFiles(join(ROOT, 'src/main/mcp')), join(ROOT, 'src/main/plan-queue/plan-queue-tool-operations.ts')]
      .filter((path) => start.test(readFileSync(path, 'utf8')));
    expect(routes).toEqual([]);
    // The command-line start is reached from one file anywhere: the plan-queue command's RPC handler.
    const commandRoutes = ['src/main', 'src/preload', 'src/shared', 'packages']
      .flatMap((folder) => sourceFiles(join(ROOT, folder)))
      .map((path) => relative(ROOT, path))
      .filter((path) => path !== join('src', 'main', 'plan-queue', 'plan-queue-ticket-command-start.ts'))
      .filter((path) => /plan-queue-ticket-command-start['"]|startTicketsFromCommand/.test(readFileSync(join(ROOT, path), 'utf8')));
    expect(commandRoutes).toEqual([join('src', 'main', 'mcp', 'orchestrator-tools-rpc-plan-queue.ts')]);
  });

  it('starts and stops a spare-time run only from the coordinator and its own file, and from no tool, command, RPC method or page route', () => {
    // Making a run with no preview and no owner is the step that turns a ticket into work without a person. Nothing under
    // src/main/mcp/ (the tools, the aio-mcp command, the session RPC and the tools server), no tool operation, no IPC handler,
    // preload or renderer-facing contract may name it. The spare-usage service's wiring is the one caller outside the Plan Queue.
    const spare = /createSpareTimeRun|startSpareTimeRun|stopSpareTimeRun|plan-queue-spare-time-run['"]/;
    const reachers = ['src/main', 'src/preload', 'src/shared', 'packages']
      .flatMap((folder) => sourceFiles(join(ROOT, folder)))
      .map((path) => relative(ROOT, path))
      .filter((path) => !path.endsWith('.test-helpers.ts'))
      .filter((path) => spare.test(readFileSync(join(ROOT, path), 'utf8')))
      .sort();
    expect(reachers).toEqual([
      join('src', 'main', 'plan-queue', 'plan-queue-coordinator.ts'),
      join('src', 'main', 'plan-queue', 'plan-queue-spare-time-run.ts'),
      join('src', 'main', 'spare-usage', 'spare-usage-service-singleton.ts'),
      join('src', 'main', 'spare-usage', 'spare-usage-service-types.ts'),
    ]);
    const routes = [...sourceFiles(join(ROOT, 'src/main/mcp')), join(ROOT, 'src/main/plan-queue/plan-queue-tool-operations.ts')]
      .filter((path) => spare.test(readFileSync(path, 'utf8')) || /spare-time-run|spareTime/.test(readFileSync(path, 'utf8')));
    expect(routes).toEqual([]);
  });

  it('still refuses plan_queue_start for kind tickets, so no tool starts a Linear or spare-time run through the ordinary Start', async () => {
    // The tool operation ends in `createPlanQueueRun`, which refuses the kind before it reads anything (the host is never touched).
    const coordinator = { startRun: (input: Parameters<PlanQueueCoordinator['startRun']>[0]) => createPlanQueueRun(input, {} as RunCreateHost), setAside: { scope: { prepareStart: () => null } } } as unknown as PlanQueueCoordinator;
    const operations = createPlanQueueToolOperations(() => coordinator);
    await expect(operations.start('session-1', PlanQueueStartArgsSchema.parse({ kind: 'tickets' }))).rejects.toThrow(LINEAR_RUN_NOT_HERE_MESSAGE);
    // A spare-time marker smuggled into a plans run's config is refused the same way.
    await expect(createPlanQueueRun({ parentInstanceId: 'session-1', kind: 'plans', config: { linear: { projects: [{ projectId: 'p', teamId: 't' }], previewLoadedAt: 1, tickets: [], spareTime: true } } }, {} as RunCreateHost))
      .rejects.toThrow(LINEAR_RUN_NOT_HERE_MESSAGE);
  });

  it('reaches the "Spare time" queue from no tool, command or RPC method', () => {
    // The queue holds ticket titles in memory for the page. Nothing under src/main/mcp/ may name it.
    const queue = /spare-time-queue|SpareTimeQueue|readSpareQueue/;
    const routes = [...sourceFiles(join(ROOT, 'src/main/mcp')), join(ROOT, 'src/main/plan-queue/plan-queue-tool-operations.ts')]
      .filter((path) => queue.test(readFileSync(path, 'utf8')));
    expect(routes).toEqual([]);
  });

  it('lets no agent route name spare time, approve a ticket for a person, or stop a run', () => {
    // A ticket is approved by a person's move in Linear and stopped by the page's own Stop. A tool, an `aio-mcp` command
    // (including the privileged settings command), a session RPC method or the tools server that could name spare time would
    // let an agent do either, so nothing under src/main/mcp/ may name the folder, its files, its calls or its channels.
    const spareTime = /spare-usage\/|spare-time|SpareTime|spare_time|SPARE_TIME|getSpareUsageService|stopTicket|spareTimeAccounts/;
    const routes = [...sourceFiles(join(ROOT, 'src/main/mcp')), join(ROOT, 'src/main/plan-queue/plan-queue-tool-operations.ts')]
      .map((path) => relative(ROOT, path))
      .filter((path) => spareTime.test(readFileSync(join(ROOT, path), 'utf8')));
    expect(routes).toEqual([]);
    // The registered tool names the agent-facing code lists: none is about spare time.
    const names = [...PLAN_QUEUE_TOOL_NAMES, ...ORCHESTRATOR_CORE_TOOL_NAMES];
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => /spare|confirm/i.test(name))).toEqual([]);
    // The RPC methods and tool names written out in the RPC server and the tool files.
    const methods = sourceFiles(join(ROOT, 'src/main/mcp'))
      .flatMap((path) => readFileSync(path, 'utf8').match(/['"]orchestrator_tools\.[a-z0-9_.]+['"]/g) ?? []);
    expect(methods.length).toBeGreaterThan(20);
    expect(methods.filter((method) => /spare|confirm/i.test(method))).toEqual([]);
  });

  it('has no confirm channel, call or table anywhere, so nothing can approve a ticket but a person in Linear', () => {
    const confirm = /spare-time-confirm|SpareTimeConfirm|spare_time_tickets|SPARE_TIME_(CONFIRM|UNCONFIRM|SHOW)|confirmTicket|unconfirmTicket|spare-time:(confirm|unconfirm|show)/;
    // The renderer is scanned too: the page is read-only and has no confirm, take-back or read-and-confirm call.
    const found = ['src/main', 'src/preload', 'src/shared', 'src/renderer', 'packages']
      .flatMap((folder) => sourceFiles(join(ROOT, folder)))
      .map((path) => relative(ROOT, path))
      // The migration that drops the old table has to name it.
      .filter((path) => !path.endsWith('spare-time-ticket-drop-migration.ts'))
      .filter((path) => confirm.test(readFileSync(join(ROOT, path), 'utf8')));
    expect(found).toEqual([]);
  });

  it('names the Linear write tools only in the call and the write file, and in no tool, command or RPC method', () => {
    // A write changes a ticket in James's name. Only Harness's own code may do it, one file at a time: the outbox sender's
    // wiring file is on this list on purpose, and the sender itself is given the functions and names none of these.
    const write = /callLinearWriteTool|LINEAR_WRITE_TOOLS|save_issue|save_comment|moveLinearTicket|postLinearComment|linear-write['"]/;
    const reachers = ['src/main', 'src/preload', 'src/shared', 'packages']
      .flatMap((folder) => sourceFiles(join(ROOT, folder)))
      .map((path) => relative(ROOT, path))
      .filter((path) => write.test(readFileSync(join(ROOT, path), 'utf8')))
      .sort();
    // `linear-live-test-stand-in.ts` is the live-test copy's loopback server: it answers these two tools from invented
    // tickets and calls nothing, so it is a listener of the write names, not a caller of them.
    expect(reachers).toEqual([
      join('src', 'main', 'plan-queue', 'linear', 'linear-call.ts'),
      join('src', 'main', 'plan-queue', 'linear', 'linear-live-test-stand-in.ts'),
      join('src', 'main', 'plan-queue', 'linear', 'linear-write.ts'),
      join('src', 'main', 'spare-usage', 'spare-time-outbox-sender-singleton.ts'),
    ]);
    const routes = [...sourceFiles(join(ROOT, 'src/main/mcp')), join(ROOT, 'src/main/plan-queue/plan-queue-tool-operations.ts')]
      .filter((path) => write.test(readFileSync(path, 'utf8')) || /spare-time-(comments|claim|outbox)|SpareTime(Claim|Outbox)/.test(readFileSync(path, 'utf8')));
    expect(routes).toEqual([]);
  });

  it('keeps the read call read-only and the comment wording free of the Linear folder', () => {
    const call = readFileSync(join(ROOT, 'src/main/plan-queue/linear/linear-call.ts'), 'utf8');
    const listed = /export const LINEAR_TOOLS = \[([^\]]*)\]/.exec(call)?.[1] ?? '';
    expect(listed).toContain('whoami');
    expect(listed).not.toMatch(/save_|delete_|create_|update_/);
    const comments = readFileSync(join(ROOT, 'src/main/spare-usage/spare-time-comments.ts'), 'utf8');
    expect(IMPORT.test(comments)).toBe(false);
  });
});
