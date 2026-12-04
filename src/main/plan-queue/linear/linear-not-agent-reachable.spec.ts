/**
 * No agent can reach the Linear call. Agents get at the app through MCP tools, the `aio-mcp` command and the session
 * RPC, all of which live under `src/main/mcp/`, plus the Plan Queue's own tool operations. This guard fails if any
 * file outside the Linear folder imports the Linear call modules. A later step that wires the Linear code into
 * the app (never into those routes) adds its file to the list below on purpose.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ORCHESTRATOR_CORE_TOOL_NAMES } from '../../mcp/orchestrator-mcp-deferral';
import { PLAN_QUEUE_TOOL_NAMES } from '../../mcp/plan-queue-tools';

const ROOT = join(__dirname, '..', '..', '..', '..');
const LINEAR_FOLDER = join('src', 'main', 'plan-queue', 'linear') + sep;
/**
 * Files outside the Linear folder that may import it, each on purpose:
 * - the operator's IPC handlers for the Plan Queue page: they answer the page, never an agent;
 * - the checked saves for the team rules and folder links (`plan-queue-checked-saves.ts`): the page's handlers and
 *   the privileged settings command both save those two lists through it, so the command makes the checks the page makes
 *   (2026-12-04). It reads Linear only through the team-rule service's own calls. The command reaches it by a lazy
 *   import of a path that names no Linear folder, and nothing under `src/main/mcp/` names Linear (the second test below
 *   still holds), so no tool, command or RPC method can call the Linear read directly;
 * - the Linear work source (`plan-queue-linear-source.ts`): the queue's own code, run by the app for a Linear run. It
 *   is reached only through `plan-queue-work-sources.ts`, which imports the source file and not the Linear folder, and
 *   nothing under `src/main/mcp/` names it (the second test below), so no tool, command or RPC method can call it;
 * - the "Spare time" reader and its singleton (`src/main/spare-usage/`): read-only list of labelled tickets for the Plan
 *   Queue page. Nothing under `src/main/mcp/` names them (the last test below);
 * - the "Spare time" confirm service's singleton: it reads one ticket for the page's confirm step, on James's click.
 *   Nothing under `src/main/mcp/` names it either, and the last test lists who may import the service.
 * - the "Spare time" service's singleton: the app's own timer asks Linear whether a ticket is still wanted before it
 *   starts one. It is started from the app's late start-up steps and names no tool; the confirm-calls test above fails
 *   if anything under `src/main/mcp/` imports from the spare-usage folder.
 * - the "Spare time" IPC handlers (`spare-time-handlers.ts`): they answer the page only, behind the trusted-sender check.
 *   They tell the connection a Linear read failed and turn a Linear failure into Harness's own words. The confirm-service
 *   importers test below lists this file as the one place outside the folder that may use the confirm calls.
 */
const ALLOWED_IMPORTERS: readonly string[] = [
  join('src', 'main', 'ipc', 'handlers', 'plan-queue-linear-handlers.ts'),
  join('src', 'main', 'ipc', 'handlers', 'spare-time-handlers.ts'),
  join('src', 'main', 'plan-queue', 'plan-queue-checked-saves.ts'),
  join('src', 'main', 'plan-queue', 'plan-queue-linear-source.ts'),
  join('src', 'main', 'spare-usage', 'spare-time-reader.ts'),
  join('src', 'main', 'spare-usage', 'spare-time-reader-singleton.ts'),
  join('src', 'main', 'spare-usage', 'spare-time-confirm-singleton.ts'),
  join('src', 'main', 'spare-usage', 'spare-usage-service-singleton.ts'),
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
    const agentRoutes = sourceFiles(join(ROOT, 'src/main/mcp'))
      .map((path) => relative(ROOT, path))
      .filter((path) => /linear/i.test(readFileSync(join(ROOT, path), 'utf8')));
    expect(agentRoutes).toEqual([]);
  });

  it('reaches the Start preview only from the Plan Queue page\'s own handlers', () => {
    // The preview holds ticket text in memory. No tool, command, RPC method or tool operation may name it.
    const preview = /LinearPreviewService|linear-preview(-singleton)?['"]/;
    const reachers = ['src/main', 'src/preload', 'src/shared', 'packages']
      .flatMap((folder) => sourceFiles(join(ROOT, folder)))
      .map((path) => relative(ROOT, path))
      .filter((path) => !path.startsWith(LINEAR_FOLDER))
      .filter((path) => preview.test(readFileSync(join(ROOT, path), 'utf8')));
    expect(reachers).toEqual([join('src', 'main', 'ipc', 'handlers', 'plan-queue-linear-handlers.ts')]);
    const routes = sourceFiles(join(ROOT, 'src/main/mcp')).filter((path) => preview.test(readFileSync(path, 'utf8')));
    expect(routes).toEqual([]);
  });

  it('starts a Linear run only from the Plan Queue page\'s own handler', () => {
    // Making a run from a preview is the one step that turns ticked tickets into work, so no tool, command, RPC method or
    // tool operation may name it. The coordinator method is called by the page's handler alone.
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
      join('src', 'preload', 'domains', 'plan-queue.preload.ts'),
      join('src', 'preload', 'generated', 'channels.ts'),
    ]);
    const routes = [...sourceFiles(join(ROOT, 'src/main/mcp')), join(ROOT, 'src/main/plan-queue/plan-queue-tool-operations.ts')]
      .filter((path) => start.test(readFileSync(path, 'utf8')));
    expect(routes).toEqual([]);
  });

  it('reaches the "Spare time" reader from no tool, command or RPC method', () => {
    // The reader holds ticket text in memory for the page. Nothing under src/main/mcp/ may name it.
    const reader = /spare-time-reader|SpareTimeReader/;
    const routes = [...sourceFiles(join(ROOT, 'src/main/mcp')), join(ROOT, 'src/main/plan-queue/plan-queue-tool-operations.ts')]
      .filter((path) => reader.test(readFileSync(path, 'utf8')));
    expect(routes).toEqual([]);
  });

  it('reaches the "Spare time" confirm calls from no tool, command or RPC method', () => {
    // Confirming is James's own click. A tool, command or RPC method that could confirm would let an agent approve a
    // ticket's text for him, so nothing under src/main/mcp/ may name the service, import from the spare-usage folder or name the table.
    const confirm = /spare-time-confirm|SpareTimeConfirm|spare_time_tickets|confirmTicket|unconfirmTicket|showTicket|from\s+['"][^'"]*\/spare-usage\//;
    const routes = [...sourceFiles(join(ROOT, 'src/main/mcp')), join(ROOT, 'src/main/plan-queue/plan-queue-tool-operations.ts')]
      .map((path) => relative(ROOT, path))
      .filter((path) => confirm.test(readFileSync(join(ROOT, path), 'utf8')));
    expect(routes).toEqual([]);
    // The registered tool names the agent-facing code lists: none is about spare time or confirming a ticket.
    const names = [...PLAN_QUEUE_TOOL_NAMES, ...ORCHESTRATOR_CORE_TOOL_NAMES];
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => /spare|confirm/i.test(name))).toEqual([]);
    // The RPC methods and tool names written out in the RPC server and the tool files.
    const methods = sourceFiles(join(ROOT, 'src/main/mcp'))
      .flatMap((path) => readFileSync(path, 'utf8').match(/['"]orchestrator_tools\.[a-z0-9_.]+['"]/g) ?? []);
    expect(methods.length).toBeGreaterThan(20);
    expect(methods.filter((method) => /spare|confirm/i.test(method))).toEqual([]);
  });

  it('imports the "Spare time" confirm service only from its own folder and the page\'s handler', () => {
    const service = /spare-time-confirm/;
    const importers = ['src/main', 'src/preload', 'src/shared', 'packages']
      .flatMap((folder) => sourceFiles(join(ROOT, folder)))
      .map((path) => relative(ROOT, path))
      .filter((path) => !path.startsWith(join('src', 'main', 'spare-usage') + sep))
      .filter((path) => service.test(readFileSync(join(ROOT, path), 'utf8')));
    expect(importers.filter((path) => path !== join('src', 'main', 'ipc', 'handlers', 'spare-time-handlers.ts'))).toEqual([]);
  });
});
