import { parseArgs } from 'node:util';
import { MailCommandSchema, type MailCommand } from '@contracts/schemas/mail-watch';
import type { MailCommandReply } from '../../shared/types/mail-watch.types';
import { NO_COMMANDS_HERE, requestEmailWatch } from '../home-base/home-base-control';
import { defaultHarnessDataDir } from './home-base-cli';

const USAGE = [
  'Usage: aio-mcp email-watch <command> [--json] [--data <Harness data folder>]',
  '',
  'Run on the computer that reads the mail, as the person who runs Harness there, for example over SSH.',
  '  list                                              Mail connections, folders, rules and match counts',
  '  add-folder --connection <id> [--folder <name>]    Add a folder (Inbox unless named). It starts off',
  '  set-mode --folder <id> --mode trial|off           Trial counts matches and starts nothing',
  '  add-counting-job --name <name>                    A job that is switched off and never runs, for a rule to count for',
  '  save-rule --folder <id> --job <id> --kind collect|start <what to match> [options]',
  '      What to match (every kind given must match; repeat --sender, --domain and --to for alternatives):',
  '        --sender <address>  --domain <domain>  --to <address>  --subject <words>  --reference <exact reference>',
  '      Options: --automatic include|exclude  --purpose build|reply|application|support|digest|other  --until <date and time>',
  '        For collect: --skip-when-empty    For start: --hours 08:00-18:00 --timezone <zone>  --group-seconds <n>',
  '        Automatic replies and no-reply senders are included for collect and excluded for start, unless --automatic says',
  '      --rule <id> replaces that rule, so give every part again',
  '  delete-rule --rule <id>                           Delete a rule',
  '  try --folder <id> --from <address> --subject <words> [--to <address>]',
  '                                                    What the rules would do with an invented email',
  '',
  'A folder that is On can only be turned off here. Turning one On, removing one, letting another computer use one and',
  'settling an email are done in Harness\'s own window: Automations, then Email.',
  '',
].join('\n');

interface Option { type: 'string' | 'boolean'; multiple?: boolean }
const text: Option = { type: 'string' };
const COMMANDS: Record<string, Record<string, Option>> = {
  list: {},
  'add-folder': { connection: text, folder: text },
  'set-mode': { folder: text, mode: text },
  'add-counting-job': { name: text },
  'save-rule': {
    rule: text, folder: text, job: text, kind: text, purpose: text, sender: { ...text, multiple: true }, domain: { ...text, multiple: true }, to: { ...text, multiple: true }, subject: text, reference: text,
    automatic: text, hours: text, timezone: text, 'group-seconds': text, until: text, 'skip-when-empty': { type: 'boolean' },
  },
  'delete-rule': { rule: text },
  try: { folder: text, from: text, to: text, subject: text },
};

type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;

function parse(command: string, args: readonly string[]): Values {
  const options = { ...COMMANDS[command], json: { type: 'boolean' } as Option, data: text };
  const { values, tokens } = parseArgs({ args: [...args], options, strict: true, allowPositionals: false, tokens: true });
  const given = tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : []));
  const twice = given.find((name, index) => given.indexOf(name) !== index && !(options as Record<string, Option>)[name].multiple);
  if (twice) throw new Error(`--${twice} can only be given once.`);
  return values;
}

function optional(values: Values, name: string): string | undefined {
  const value = values[name];
  return typeof value === 'string' ? value : undefined;
}

function required(values: Values, name: string): string {
  const value = optional(values, name);
  if (!value?.trim()) throw new Error(`--${name} is required.`);
  return value;
}

function chosen<T>(values: Values, name: string, choices: Record<string, T>): T {
  const value = required(values, name);
  if (!Object.prototype.hasOwnProperty.call(choices, value)) {
    const names = Object.keys(choices);
    throw new Error(`--${name} must be ${names.slice(0, -1).join(', ')} or ${names.at(-1)}.`);
  }
  return choices[value];
}

/** Undefined parts are left out by JSON, so an absent option is never sent. */
function toCommand(command: string, values: Values): unknown {
  switch (command) {
    case 'list': return { action: 'look' };
    case 'add-folder': return { action: 'add-folder', connectorId: required(values, 'connection'), folder: optional(values, 'folder') };
    // Harness refuses "on" itself, with the reason.
    case 'set-mode': return { action: 'set-folder-mode', scopeRef: required(values, 'folder'), mode: chosen(values, 'mode', { trial: 'trial', off: 'off', on: 'live' }) };
    case 'add-counting-job': return { action: 'add-counting-job', name: required(values, 'name') };
    case 'delete-rule': return { action: 'cancel', watchId: required(values, 'rule') };
    case 'try': return { action: 'try-message', message: { scopeRef: required(values, 'folder'), from: required(values, 'from'), to: optional(values, 'to'), subject: required(values, 'subject') } };
    default: return { action: 'save-rule', rule: toRule(values) };
  }
}

function toRule(values: Values): Record<string, unknown> {
  const hours = optional(values, 'hours');
  const [start, end, ...rest] = hours?.split('-') ?? [];
  if (hours !== undefined && (!end || rest.length > 0)) throw new Error('--hours must look like 08:00-18:00.');
  if (hours === undefined && values['timezone'] !== undefined) throw new Error('--timezone needs --hours.');
  const until = optional(values, 'until');
  if (until !== undefined && Number.isNaN(Date.parse(until))) throw new Error('--until must be a date and time, like 2027-03-31T18:00:00Z.');
  return {
    watchId: optional(values, 'rule'), scopeRef: required(values, 'folder'), jobId: required(values, 'job'), route: chosen(values, 'kind', { collect: 'digest', start: 'project' }),
    purpose: optional(values, 'purpose') ?? 'other',
    filters: {
      senders: values['sender'], senderDomains: values['domain'], recipients: values['to'], subjectPhrase: optional(values, 'subject'), reference: optional(values, 'reference'),
      includeAutomated: values['automatic'] === undefined ? undefined : chosen(values, 'automatic', { include: true, exclude: false }),
    },
    hours: hours === undefined ? undefined : { start, end, timezone: required(values, 'timezone') },
    groupingSeconds: values['group-seconds'] === undefined ? undefined : Number(required(values, 'group-seconds')), expiresAt: until === undefined ? undefined : Date.parse(until), skipWhenEmpty: values['skip-when-empty'],
  };
}

const OPTION_OF: Record<string, string> = {
  senders: 'sender', senderDomains: 'domain', recipients: 'to', subjectPhrase: 'subject', timezone: 'timezone', hours: 'hours', start: 'hours', end: 'hours', groupingSeconds: 'group-seconds', connectorId: 'connection',
  scopeRef: 'folder', jobId: 'job', watchId: 'rule', expiresAt: 'until', skipWhenEmpty: 'skip-when-empty',
};

export async function runEmailWatchCli(argv: readonly string[], deps: {
  stdout?: (text: string) => void;
  request?: (dataDir: string, command: MailCommand) => Promise<MailCommandReply>;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
} = {}): Promise<void> {
  const stdout = deps.stdout ?? ((output: string) => { process.stdout.write(output); });
  const [command, ...rest] = argv;
  if (!command || argv.includes('--help') || argv.includes('-h')) {
    stdout(USAGE);
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(COMMANDS, command)) throw new Error(`Unknown email-watch command ${command}. Run aio-mcp email-watch --help.`);
  if ((deps.platform ?? process.platform) === 'win32') throw new Error(NO_COMMANDS_HERE);
  const values = parse(command, rest);
  const checked = MailCommandSchema.safeParse(JSON.parse(JSON.stringify(toCommand(command, values))));
  if (!checked.success) {
    const { path, message } = checked.error.issues[0];
    const part = String(path.filter((step) => typeof step === 'string').at(-1) ?? '');
    throw new Error(`--${OPTION_OF[part] ?? part} isn't right: ${message}.`);
  }
  const reply = await (deps.request ?? requestEmailWatch)(optional(values, 'data') ?? defaultHarnessDataDir(deps.env), checked.data);
  stdout(values['json'] ? `${JSON.stringify(reply, null, 2)}\n` : describe(reply));
}

const MODES = { off: 'Off', trial: 'Trial', live: 'On' };
const UNREADABLE: Partial<Record<MailCommandReply['folders'][number]['health'], string>> = {
  retrying: 'can\'t be reached, and is tried again', 'permission-lost': 'can\'t be read: permission lost', 'folder-missing': 'can\'t be found', 'storage-blocked': 'can\'t be saved',
};

/** Only a trial counts matches, so a folder that has been on since shows the trial's count and no other. */
const counted = ({ mode, observedMatches }: { mode: string; observedMatches: number }): string | null => (mode === 'trial' || observedMatches > 0 ? `${observedMatches} matched on trial` : null);

/** Harness reads a folder only while neither is paused and something needs it, so only then is one it can't reach tried again. */
function checks({ mode, paused, readBy, activeWatches, health, coveredThrough }: MailCommandReply['folders'][number], isPaused: boolean): (string | null)[] {
  if (mode === 'off') return [];
  if (activeWatches === 0 && readBy === null) return ['not checked, as no rule or session needs it'];
  return [paused || isPaused ? null : UNREADABLE[health] ?? null, coveredThrough === null ? 'no complete check yet' : `last complete check ${new Date(coveredThrough).toLocaleString()}`];
}

function describe({ message, isPaused, connections, folders, rules, problems }: MailCommandReply): string {
  const section = (title: string, lines: (string | null)[][]): string => [title, ...(lines.length > 0 ? lines.map((line) => `  ${line.filter(Boolean).join('  ')}`) : ['  None.']), ''].join('\n');
  const waiting = (count: number) => (count > 0 ? `${count} waiting` : null);
  return [
    ...(message === null ? [] : [`${message}\n`]),
    ...(isPaused ? ['Harness is paused, so it reads no email and hands none over until it is resumed.\n'] : []),
    ...(connections === null ? [] : [section('Mail connections', connections.map(({ connectorId, name }) => [name, `(connection ${connectorId})`]))]),
    section('Folders', folders.map((folder) => [
      folder.label, `${MODES[folder.mode]}${folder.paused ? ', paused' : ''}`, folder.readBy && `read by ${folder.readBy}`,
      ...checks(folder, isPaused), counted(folder), waiting(folder.waiting), `(folder ${folder.scopeRef})`,
    ])),
    section('Rules', rules.map((rule) => [
      rule.jobName ?? 'A deleted job', rule.route === 'digest' ? 'collects' : 'starts the job', `in ${folders.find(({ scopeRef }) => scopeRef === rule.scopeRef)?.label ?? 'a removed folder'}`,
      rule.paused ? 'paused' : null, counted(rule), waiting(rule.waiting), rule.expiresAt === null ? null : `ends ${new Date(rule.expiresAt).toLocaleString()}`, `(rule ${rule.watchId}, job ${rule.jobId})`,
    ])),
    ...(problems.length > 0 ? [section('Problems', problems.map(({ message: problem }) => [problem]))] : []),
  ].join('\n');
}
