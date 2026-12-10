import { z } from 'zod';
import { AppBuildInfoSchema, type AppBuildInfo } from '@contracts/schemas/observability';
import type {
  CostRestoreInspection,
  CostRestoreRollbackSummary,
  CostRestoreSummary,
} from '../../shared/types/cost-history-restore.types';
import {
  OrchestratorToolsRpcClient,
  OrchestratorToolsUnavailableError,
  type OrchestratorToolsRpcClientLike,
} from './orchestrator-tools-rpc-client';

/**
 * `aio-mcp about` and `aio-mcp cost-history`: what Settings > Health > About
 * and the Costs page's "Cost history restoration" card show and do, for an
 * agent. Both go through the running app, which owns the databases.
 */

export const CostRestoreInspectionSchema: z.ZodType<CostRestoreInspection> = z.object({
  claudeCutoff: z.number().nullable(),
  scopedRows: z.number().int(),
  mismatchedRows: z.number().int(),
  originalUsd: z.number(),
  currentUsd: z.number(),
  unverifiedRows: z.number().int(),
}).strict();
export const CostRestoreSummarySchema: z.ZodType<CostRestoreSummary> = z.object({
  status: z.enum(['restored', 'noop', 'missing-cutoff', 'failed']),
  rows: z.number().int(),
  beforeUsd: z.number(),
  afterUsd: z.number(),
}).strict();
export const CostRestoreRollbackSummarySchema: z.ZodType<CostRestoreRollbackSummary> = z.object({
  status: z.enum(['rolled-back', 'noop', 'failed']),
  rows: z.number().int(),
  beforeUsd: z.number(),
  afterUsd: z.number(),
}).strict();

export const APP_MAINTENANCE_CLI_METHODS = {
  about: 'orchestrator_tools.app.about',
  costHistoryStatus: 'orchestrator_tools.cost_history.status',
  costHistoryRestore: 'orchestrator_tools.cost_history.restore',
  costHistoryUndo: 'orchestrator_tools.cost_history.undo',
} as const;

interface CliDeps { client?: OrchestratorToolsRpcClientLike; stdout?: (text: string) => void }

const usd = (value: number) => `$${value.toFixed(2)}`;

function parseJsonFlag(args: readonly string[], command: string): boolean {
  if (args.some(arg => arg !== '--json')) throw new Error(`The only ${command} option is --json.`);
  return args.includes('--json');
}

/** The same lines as the About tab's "Copy build details". */
export function formatAbout(info: AppBuildInfo): string {
  return [
    `Version: ${info.version}`,
    `Build: ${info.builtAt ?? 'Unverified'}`,
    `Branch: ${info.branch ?? 'Unverified'}`,
    `Commit: ${info.commit ?? 'Unverified'}`,
    `Local changes at build: ${info.dirty === null ? 'Unverified' : info.dirty ? 'Yes' : 'No'}`,
    `Data folder: ${info.dataFolder}`,
    ...info.migrations.map(row => `${row.name}: ${row.level ?? 'Unverified'}`),
  ].join('\n') + '\n';
}

export async function runAboutCli(argv: readonly string[], deps: CliDeps = {}): Promise<void> {
  const stdout = deps.stdout ?? (text => { process.stdout.write(text); });
  if (argv[0] === '--help' || argv[0] === '-h') {
    stdout('Usage: aio-mcp about [--json]\nPrints what Settings > Health > About shows: the running build and each database\'s last applied migration.\n');
    return;
  }
  const json = parseJsonFlag(argv, 'about');
  const client = deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs: 10_000 });
  const info = AppBuildInfoSchema.parse(await client.call(APP_MAINTENANCE_CLI_METHODS.about, {}));
  stdout(json ? `${JSON.stringify(info, null, 2)}\n` : formatAbout(info));
}

export function formatCostHistoryStatus(status: CostRestoreInspection): string {
  const lines = [status.claudeCutoff === null
    ? 'The per-turn booking boundary cannot be resolved on this install, so restoration cannot run.'
    : status.mismatchedRows > 0
      ? `${status.mismatchedRows} of ${status.scopedRows} checked rows differ from their originals: ${usd(status.currentUsd)} recorded versus ${usd(status.originalUsd)} original.`
      : `All ${status.scopedRows} checked rows already match their original values.`];
  if (status.unverifiedRows > 0) {
    lines.push(`${status.unverifiedRows} rows cannot be identified as affected Claude rows with confidence, so they stay as they are.`);
  }
  return `${lines.join('\n')}\n`;
}

const RESTORE_MESSAGES = {
  noop: 'Nothing to restore: recorded history already matches its originals.',
  'missing-cutoff': 'Restoration did not run: the per-turn booking boundary is unavailable.',
  failed: 'Restoration failed and was rolled back; recorded history is unchanged.',
} as const;
const UNDO_MESSAGES = {
  noop: 'No restoration to undo.',
  failed: 'Undo failed and was rolled back; recorded history is unchanged.',
} as const;

/** Socket errors that mean the request never reached Harness. */
const NOT_SENT_CODES = new Set(['ENOENT', 'ECONNREFUSED', 'EACCES']);

/**
 * Restore and undo commit inside the app, so an error once Harness has been reached (a timeout, a lost
 * connection, a failed cache reload, an unreadable answer) does not prove nothing changed. Only the app's own
 * "failed" and "missing-cutoff" outcomes, and a request that never reached Harness, do.
 */
async function callWrite<T>(client: OrchestratorToolsRpcClientLike, method: string, schema: z.ZodType<T>): Promise<T> {
  try {
    return schema.parse(await client.call(method, {}));
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (error instanceof OrchestratorToolsUnavailableError || (typeof code === 'string' && NOT_SENT_CODES.has(code))) throw error;
    const message = (error instanceof Error ? error.message : String(error)).replace(/\.+$/, '');
    throw new Error(`${message}. Recorded history may have changed; run aio-mcp cost-history status to check.`);
  }
}

export async function runCostHistoryCli(argv: readonly string[], deps: CliDeps = {}): Promise<void> {
  const stdout = deps.stdout ?? (text => { process.stdout.write(text); });
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') {
    stdout('Usage: aio-mcp cost-history status|restore|undo [--json]\n'
      + 'The Costs page\'s "Cost history restoration" card: status shows the Claude rows the old history repair changed; restore puts them back from the automatic backup; undo reverses the last restore. Run restore or undo only when James asks.\n');
    return;
  }
  if (command !== 'status' && command !== 'restore' && command !== 'undo') {
    throw new Error('Use cost-history status, restore or undo.');
  }
  const json = parseJsonFlag(argv.slice(1), 'cost-history');
  const client = deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs: 60_000 });
  const print = (result: unknown, text: string) => stdout(json ? `${JSON.stringify(result, null, 2)}\n` : text);
  if (command === 'status') {
    const status = CostRestoreInspectionSchema.parse(await client.call(APP_MAINTENANCE_CLI_METHODS.costHistoryStatus, {}));
    print(status, formatCostHistoryStatus(status));
    return;
  }
  if (command === 'restore') {
    const result = await callWrite(client, APP_MAINTENANCE_CLI_METHODS.costHistoryRestore, CostRestoreSummarySchema);
    if (result.status === 'missing-cutoff' || result.status === 'failed') throw new Error(RESTORE_MESSAGES[result.status]);
    print(result, result.status === 'restored'
      ? `Restored ${result.rows} rows (${usd(result.beforeUsd)} → ${usd(result.afterUsd)}).\n`
      : `${RESTORE_MESSAGES.noop}\n`);
    return;
  }
  const result = await callWrite(client, APP_MAINTENANCE_CLI_METHODS.costHistoryUndo, CostRestoreRollbackSummarySchema);
  if (result.status === 'failed') throw new Error(UNDO_MESSAGES.failed);
  print(result, result.status === 'rolled-back'
    ? `Undid the restoration of ${result.rows} rows (${usd(result.beforeUsd)} → ${usd(result.afterUsd)}).\n`
    : `${UNDO_MESSAGES.noop}\n`);
}
