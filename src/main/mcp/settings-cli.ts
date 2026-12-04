import {
  OrchestratorToolsRpcClient,
  type OrchestratorToolsRpcClientLike,
} from './orchestrator-tools-rpc-client';
import { isCheckedChannelOnlySettingKey } from '../core/config/settings-privileged-keys';
import type {
  SettingsToolGetResult,
  SettingsToolListResult,
  SettingsToolSetResult,
} from './orchestrator-settings-tools';

export interface SettingsCliDeps {
  client?: OrchestratorToolsRpcClientLike;
  stdout?: (text: string) => void;
}

interface ParsedCommand<TPayload extends Record<string, unknown>> {
  json: boolean;
  payload: TPayload;
}

const SETTINGS_METHODS = {
  list: 'orchestrator_tools.settings.privileged_list',
  get: 'orchestrator_tools.settings.privileged_get',
  set: 'orchestrator_tools.settings.privileged_set',
  reset: 'orchestrator_tools.settings.privileged_reset',
  propose: 'orchestrator_tools.settings.propose',
} as const;

/** A proposal waits for James's answer, so it outlasts the 10 minute card by a minute. */
const PROPOSE_TIMEOUT_MS = 11 * 60_000;
/**
 * A set of a list saved only after a check (`isCheckedChannelOnlySettingKey`) waits for that check's calls to an outside
 * service, each allowed 30 seconds. Every other command, and a set of any other key, gets the usual 10 seconds.
 */
const CHECKED_SET_TIMEOUT_MS = 2 * 60_000;

export async function runSettingsCli(
  argv: readonly string[],
  deps: SettingsCliDeps = {},
): Promise<void> {
  const stdout = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') {
    stdout(formatSettingsHelp());
    return;
  }

  const timeoutMs = command === 'propose' ? PROPOSE_TIMEOUT_MS
    : command === 'set' && isCheckedChannelOnlySettingKey(argv.slice(1).find((arg) => arg !== '--json') ?? '')
      ? CHECKED_SET_TIMEOUT_MS
      : 10_000;
  const client = deps.client ?? new OrchestratorToolsRpcClient({ timeoutMs });
  switch (command) {
    case 'list': {
      const parsed = parseListArgs(argv.slice(1));
      const result = await client.call(SETTINGS_METHODS.list, parsed.payload);
      const checked = assertSettingsListResult(result);
      stdout(parsed.json
        ? `${JSON.stringify(checked, null, 2)}\n`
        : formatSettingsListTable(checked));
      return;
    }
    case 'get': {
      const parsed = parseKeyArgs(argv.slice(1), 'get');
      const result = await client.call(SETTINGS_METHODS.get, parsed.payload);
      const checked = assertSettingsGetResult(result);
      stdout(parsed.json
        ? `${JSON.stringify(checked, null, 2)}\n`
        : formatSettingsGet(checked));
      return;
    }
    case 'set': {
      const parsed = parseSetArgs(argv.slice(1));
      const result = await client.call(SETTINGS_METHODS.set, parsed.payload);
      const checked = assertSettingsMutationResult(result);
      stdout(parsed.json
        ? `${JSON.stringify(checked, null, 2)}\n`
        : formatSettingsMutation(checked));
      return;
    }
    case 'propose': {
      const parsed = parseSetArgs(argv.slice(1), 'propose');
      const result = await client.call(SETTINGS_METHODS.propose, parsed.payload);
      const checked = assertSettingsMutationResult(result);
      stdout(parsed.json
        ? `${JSON.stringify(checked, null, 2)}\n`
        : `James approved the change.\n${formatSettingsMutation(checked)}`);
      return;
    }
    case 'reset': {
      const parsed = parseKeyArgs(argv.slice(1), 'reset');
      const result = await client.call(SETTINGS_METHODS.reset, parsed.payload);
      const checked = assertSettingsMutationResult(result);
      stdout(parsed.json
        ? `${JSON.stringify(checked, null, 2)}\n`
        : formatSettingsMutation(checked));
      return;
    }
    default:
      throw new Error(`Unknown settings command: ${command}`);
  }
}

export function formatSettingsListTable(result: SettingsToolListResult): string {
  if (result.settings.length === 0) {
    return 'No settings matched.\n';
  }
  const rows = result.settings.map((setting) => [
    String(setting.key),
    formatCliValue(setting.value),
    setting.policyTier,
    formatCliWritable(setting.cliWritable),
    setting.restartRequired ? 'yes' : 'no',
    setting.category,
  ]);
  return [
    `Settings: ${result.count}`,
    formatTable(['Key', 'Value', 'Policy', 'CLI-Write', 'Restart', 'Category'], rows),
    '',
    'Policy is the safe MCP tool tier. CLI-Write is whether this CLI can change '
      + 'the key; read-only-tier keys are usually CLI-writable.',
    '',
  ].join('\n');
}

function formatSettingsGet(result: SettingsToolGetResult): string {
  return [
    `${String(result.key)}: ${formatCliValue(result.value)}`,
    `policy=${result.policyTier} cliWritable=${formatCliWritable(result.cliWritable)} `
      + `toolWritable=${result.writable ? 'yes' : 'no'} `
      + `restartRequired=${result.restartRequired ? 'yes' : 'no'}`,
    '',
  ].join('\n');
}

/**
 * `cliWritable` is absent when the parent Harness app predates it (the app and
 * this SEA are built by separate steps). Report that honestly rather than
 * falling back to the narrower tool-tier flag, which would understate what the
 * CLI can change — the exact confusion this column exists to remove.
 */
function formatCliWritable(cliWritable: boolean | undefined): string {
  if (cliWritable === undefined) {
    return 'unknown';
  }
  return cliWritable ? 'yes' : 'no';
}

function formatSettingsMutation(result: SettingsToolSetResult): string {
  return [
    `ok key=${String(result.key)} restartRequired=${result.restartRequired ? 'yes' : 'no'}`,
    `oldValue=${formatCliValue(result.oldValue)}`,
    `newValue=${formatCliValue(result.newValue)}`,
    '',
  ].join('\n');
}

function parseListArgs(argv: readonly string[]): ParsedCommand<{
  category?: string;
  all?: boolean;
}> {
  let json = false;
  let all = false;
  let category: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--all') {
      all = true;
    } else if (arg === '--category') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--category requires a value');
      }
      category = value;
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      throw new Error('Use `aio-mcp settings --help` for settings command help');
    } else if (arg?.startsWith('--')) {
      throw new Error(`Unknown settings option: ${arg}`);
    } else {
      throw new Error(`Unexpected settings list argument: ${arg}`);
    }
  }
  return { json, payload: { ...(category ? { category } : {}), ...(all ? { all } : {}) } };
}

function parseKeyArgs(
  argv: readonly string[],
  command: 'get' | 'reset',
): ParsedCommand<{ key: string }> {
  let json = false;
  let key: string | undefined;
  for (const arg of argv) {
    if (arg === '--json') {
      json = true;
    } else if (arg === '--help' || arg === '-h') {
      throw new Error('Use `aio-mcp settings --help` for settings command help');
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown settings option: ${arg}`);
    } else if (!key) {
      key = arg;
    } else {
      throw new Error(`Unexpected settings ${command} argument: ${arg}`);
    }
  }
  if (!key) {
    throw new Error(`settings ${command} requires <key>`);
  }
  return { json, payload: { key } };
}

function parseSetArgs(argv: readonly string[], command: 'set' | 'propose' = 'set'): ParsedCommand<{
  key: string;
  value: unknown;
}> {
  let json = false;
  const positionals: string[] = [];
  for (const arg of argv) {
    if (arg === '--json') {
      json = true;
    } else if (arg === '--help' || arg === '-h') {
      throw new Error('Use `aio-mcp settings --help` for settings command help');
    } else if (arg.startsWith('--') && positionals.length !== 1) {
      throw new Error(`Unknown settings option: ${arg}`);
    } else if (positionals.length < 2) {
      positionals.push(arg);
    } else {
      throw new Error(`Unexpected settings ${command} argument: ${arg}`);
    }
  }
  const [key, rawValue] = positionals;
  if (!key || rawValue === undefined) {
    throw new Error(`settings ${command} requires <key> <json-value>`);
  }
  return { json, payload: { key, value: parseJsonFirst(rawValue) } };
}

function parseJsonFirst(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function assertSettingsListResult(value: unknown): SettingsToolListResult {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { settings?: unknown }).settings)) {
    throw new Error('privileged_list returned an invalid result');
  }
  const result = value as Partial<SettingsToolListResult>;
  for (const item of result.settings ?? []) {
    assertSettingsListItem(item);
  }
  return {
    count: typeof result.count === 'number' ? result.count : result.settings?.length ?? 0,
    settings: result.settings ?? [],
  };
}

function assertSettingsGetResult(value: unknown): SettingsToolGetResult {
  if (!isObjectRecord(value) ||
    typeof value['key'] !== 'string' ||
    !hasOwn(value, 'value') ||
    typeof value['restartRequired'] !== 'boolean' ||
    typeof value['writable'] !== 'boolean' ||
    !isSettingsPolicyTier(value['policyTier']) ||
    !isOptionalBoolean(value['cliWritable'])) {
    throw new Error('privileged_get returned an invalid result');
  }
  return {
    key: value['key'] as SettingsToolGetResult['key'],
    value: value['value'],
    restartRequired: value['restartRequired'],
    writable: value['writable'],
    policyTier: value['policyTier'],
    ...(typeof value['cliWritable'] === 'boolean'
      ? { cliWritable: value['cliWritable'] }
      : {}),
  };
}

function assertSettingsMutationResult(value: unknown): SettingsToolSetResult {
  if (!isObjectRecord(value) ||
    value['ok'] !== true ||
    typeof value['key'] !== 'string' ||
    !hasOwn(value, 'oldValue') ||
    !hasOwn(value, 'newValue') ||
    typeof value['restartRequired'] !== 'boolean') {
    throw new Error('settings mutation returned an invalid result');
  }
  return {
    ok: true,
    key: value['key'] as SettingsToolSetResult['key'],
    oldValue: value['oldValue'],
    newValue: value['newValue'],
    restartRequired: value['restartRequired'],
  };
}

function assertSettingsListItem(value: unknown): asserts value is SettingsToolListResult['settings'][number] {
  if (!isObjectRecord(value) ||
    typeof value['key'] !== 'string' ||
    !hasOwn(value, 'value') ||
    !hasOwn(value, 'defaultValue') ||
    typeof value['type'] !== 'string' ||
    typeof value['category'] !== 'string' ||
    typeof value['writable'] !== 'boolean' ||
    typeof value['restartRequired'] !== 'boolean' ||
    typeof value['description'] !== 'string' ||
    !isSettingsPolicyTier(value['policyTier']) ||
    !isOptionalBoolean(value['cliWritable'])) {
    throw new Error('privileged_list returned an invalid result');
  }
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function isSettingsPolicyTier(value: unknown): value is SettingsToolListResult['settings'][number]['policyTier'] {
  return value === 'open' || value === 'read-only' || value === 'secret';
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function formatCliValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  const json = JSON.stringify(value);
  return json === undefined ? String(value) : json;
}

function formatSettingsHelp(): string {
  return [
    'Usage: aio-mcp settings <command>',
    '',
    'Commands:',
    '  list [--json] [--category <category>]',
    '  get <key> [--json]',
    '  set <key> <json-value> [--json]',
    '  reset <key> [--json]',
    '  propose <key> <json-value> [--json]',
    '',
    'This CLI is a trusted local repair surface. It can set and reset almost',
    'every setting, including read-only-tier and secret-tier keys that the safe',
    'set_setting MCP tool refuses. The exceptions are a small set of',
    'operator-only authorization anchors, which report CLI-Write=no and fail',
    'with an "operator-only" error.',
    '',
    'Read the CLI-Write column (cliWritable in --json) to decide whether this',
    'CLI can change a key. Policy/policyTier describes the safe MCP tool surface',
    'instead, so a read-only tier there does not mean read-only here.',
    '',
    'The Plan Queue team rules and folder links are saved only after the checks the',
    'Plan Queue page makes. set refuses the whole list, with a reason per row, when',
    'a check fails, and stores nothing.',
    '',
    'propose asks James to approve a change to an operator-only setting. It waits',
    'for his answer, shows him the exact before and after, and changes nothing if',
    'he declines or the request expires. It is off until he turns on "Let agents',
    'propose changes to protected settings".',
    '',
  ].join('\n');
}

function formatTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index]?.length ?? 0)));
  const lines = [
    formatRow(headers, widths),
    widths.map((width) => '-'.repeat(width)).join('  '),
    ...rows.map((row) => formatRow(row, widths)),
  ];
  return lines.join('\n');
}

function formatRow(values: string[], widths: number[]): string {
  return values
    .map((value, index) => value.padEnd(widths[index] ?? value.length))
    .join('  ');
}
