import type { MailCommand, MailRuleDraft } from '@contracts/schemas/mail-watch';
import type { MailCommandReply, MailFolderView } from '../../shared/types/mail-watch.types';
import { getLogger } from '../logging/logger';
import { includesAutomated } from './mail-matcher';
import { MailRefusal } from './mail-refusal';
import { matchedParts, requireMailWatchControl, type MailStanding, type MailWatchControl } from './mail-watch-control';
import { DEFAULT_GROUPING_SECONDS } from './mail-watch-store';

const logger = getLogger('MailWatchCommand');
const IN_THE_WINDOW = 'Use Harness\'s own window on this computer: Automations, then Email.';

/**
 * What `aio-mcp email-watch` may do, decided here and not in that program, because anything the same person runs can
 * reach the socket. Nobody can be asked to approve a request that comes from no session, so whatever needs James's yes
 * is refused. `MailWatchControl` refuses the rest: a change to a folder that is On, other than turning it off.
 */
export async function runMailCommand(command: MailCommand, find: () => MailWatchControl = requireMailWatchControl): Promise<MailCommandReply> {
  const asked = forLog(command);
  try {
    const control = find();
    if (command.action === 'look') {
      const overview = await control.overview();
      return { message: null, connections: overview.connections, isPaused: control.isPaused(), ...viewOf(overview) };
    }
    const message = await carryOut(control, command);
    if (command.action !== 'try-message') logger.info('Email watching was changed from the command line', asked);
    return { message, connections: null, isPaused: control.isPaused(), ...viewOf(await control.standing()) };
  } catch (error) {
    if (error instanceof MailRefusal) {
      logger.info('Email watching refused a request from the command line', asked);
      throw error;
    }
    logger.error('An email watching request from the command line failed', withoutAddresses(error), asked);
    throw new MailRefusal('Something went wrong in Harness, and its log has the details. List the folders and rules before trying again.', { cause: error });
  }
}

async function carryOut(control: MailWatchControl, command: Exclude<MailCommand, { action: 'look' }>): Promise<string> {
  switch (command.action) {
    case 'try-message': {
      const { summary, matched } = await control.preview(command.message);
      const would = [summary, ...matched.map(({ label, because }) => `${label} matched on ${because.length > 0 ? because.join(' and ') : 'every email'}.`)].join(' ');
      const { mode } = (await control.standing()).folders.find(({ scopeRef }) => scopeRef === command.message.scopeRef)!;
      if (mode === 'live' || matched.length === 0) return would;
      return `If this folder were on: ${would} ${mode === 'trial' ? 'It is on trial, so a real email like this is only counted.' : 'It is off, so a real email like this isn\'t read.'}`;
    }
    case 'add-counting-job': {
      const { id, added } = await control.addCountingJob(command.name);
      return `${added ? 'Added' : 'There is already'} the counting job "${command.name}", which is switched off and never runs. Its id is ${id}.`;
    }
    case 'add-folder': {
      const { scopeRef, label, added } = await control.addFolder(command.connectorId, command.folder);
      return `${added ? `Added ${label}. It is off, so nothing is read yet.` : `${label} was already listed. Nothing was changed.`} Its id is ${scopeRef}.`;
    }
    case 'set-folder-mode':
      if (command.mode === 'live') throw new MailRefusal(`Turning a folder On lets an email start work, so only James can do it. ${IN_THE_WINDOW}`);
      return setMode(control, command.scopeRef, command.mode);
    case 'save-rule': {
      const { rule } = command;
      if (rule.route === 'digest' && rule.groupingSeconds !== undefined) throw new MailRefusal('Only a rule that starts a job can group emails. Leave the grouping out.');
      if (rule.route === 'project' && rule.skipWhenEmpty) throw new MailRefusal('Only a rule that collects can skip a review with nothing new. Leave that out.');
      const released = await namesReleased(control, rule.watchId, () => control.act(command, 'command-line'));
      return [`Saved the rule. ${describeRule(rule)}`, ...released].join(' ');
    }
    case 'cancel': {
      const released = await namesReleased(control, command.watchId, () => control.act(command, 'command-line'));
      return ['Deleted the rule.', ...released].join(' ');
    }
    default: throw new MailRefusal(`That can't be done from the command line. ${IN_THE_WINDOW}`);
  }
}

async function setMode(control: MailWatchControl, scopeRef: string, mode: 'off' | 'trial'): Promise<string> {
  const before = await control.standing();
  const folder = before.folders.find((entry) => entry.scopeRef === scopeRef);
  const rules = before.rules.filter((rule) => rule.scopeRef === scopeRef);
  const started = await control.jobsStartedBy(rules.map(({ watchId }) => watchId));
  const emails = control.emailsIn(scopeRef);
  await control.act({ action: 'set-folder-mode', scopeRef, mode }, 'command-line');
  const { label } = folder!;
  if (folder!.mode === mode) return `${label} was already ${mode === 'off' ? 'off' : 'on trial'}. Nothing was changed.`;
  if (mode === 'trial') return `${label} is on trial. Harness counts the emails that match a rule, and starts nothing.`;
  const after = await control.standing();
  const going = new Set(after.rules.map(({ watchId }) => watchId));
  const waiting = new Set(after.waits.map(({ watchId }) => watchId));
  const waits = before.waits.filter((wait) => wait.mailbox === label && !waiting.has(wait.watchId)).length;
  const jobs = rules.filter((rule) => going.has(rule.watchId) && started.includes(rule.jobId)).map((rule) => `"${rule.jobName}"`);
  const total = (counts: number[]) => counts.reduce((sum, count) => sum + count, 0);
  const given = total(emails.map((entry) => entry.given));
  const kept = total(emails.filter(({ watchId }) => going.has(watchId)).map((entry) => entry.kept));
  const toJames = total(emails.filter(({ watchId }) => !going.has(watchId)).map((entry) => entry.kept));
  return [
    `${label} is off, so Harness no longer reads it.`,
    folder!.mode === 'trial' ? 'It was only counting, and the counts are kept.' : 'Emails it hasn\'t read yet, and any that arrive while it is off, are not picked up later.',
    ...(jobs.length > 0 ? [`${jobs.join(' and ')} won't start until it is on again.`] : []),
    // A rule stays past its last day until its folder has been read up to then, which now never happens.
    ...rules.filter((rule) => !going.has(rule.watchId)).map(({ jobId, jobName }) => `The rule for "${jobName}" was past its last day, so it has ended.${started.includes(jobId) ? ` "${jobName}" goes back to its earlier schedule, switched off.` : ''}`),
    ...(waits > 0 ? [`${waits} ${waits === 1 ? 'wait for an email in it has' : 'waits for an email in it have'} ended, and whoever was waiting is told.`] : []),
    ...(kept > 0 ? [`${kept} ${kept === 1 ? 'email' : 'emails'} already found won't be handed over until it is on again.`] : []),
    ...(toJames > 0 ? [`${toJames} ${toJames === 1 ? 'email already found for a rule that has ended goes' : 'emails already found for rules that have ended go'} to James to decide.`] : []),
    ...(given > 0 ? [`${given} ${given === 1 ? 'email' : 'emails'} already given to a job or session can't be opened while it is off, so that work may not finish.`] : []),
  ].join(' ');
}

/** Ending the rule that starts a job switches that job off, so the reply has to say so. */
async function namesReleased(control: MailWatchControl, watchId: string | undefined, change: () => Promise<void>): Promise<string[]> {
  const rule = watchId === undefined ? undefined : (await control.standing()).rules.find((entry) => entry.watchId === watchId);
  const started = rule ? await control.jobsStartedBy([rule.watchId]) : [];
  await change();
  if (!rule || started.length === 0 || (await control.jobsStartedBy([rule.watchId])).length > 0) return [];
  return [`"${rule.jobName}" no longer starts from an email. It has its earlier schedule back and is switched off.`];
}

/** Everything the rule now has, so that a setting left out of an edit is noticed. */
function describeRule({ filters, route, purpose, hours, groupingSeconds = DEFAULT_GROUPING_SECONDS, expiresAt, skipWhenEmpty }: MailRuleDraft): string {
  const parts = matchedParts(filters);
  return [
    `It matches on ${parts.length > 0 ? parts.join(' and ') : 'every email'}.`,
    `Automatic emails are ${includesAutomated({ filters, route }) ? 'included' : 'left out'}. Its purpose is ${purpose}.`,
    ...(hours ? [`Its hours are ${hours.start} to ${hours.end} (${hours.timezone}).`] : []),
    ...(route === 'project' ? [groupingSeconds === 0 ? 'It doesn\'t group emails.' : `It groups emails for ${groupingSeconds} seconds.`] : []),
    ...(expiresAt === undefined ? [] : [`It ends ${new Date(expiresAt).toLocaleString()}.`]),
    ...(skipWhenEmpty ? ['A review with nothing new is skipped.'] : []),
  ].join(' ');
}

function viewOf({ folders, rules, faults }: MailStanding): Omit<MailCommandReply, 'message' | 'connections' | 'isPaused'> {
  return {
    folders: folders.map(({ scopeRef, label, readBy, mode, paused, health, coveredThrough, activeWatches, observedMatches, waiting }: MailFolderView) => (
      { scopeRef, label, readBy, mode, paused, health, coveredThrough, activeWatches, observedMatches, waiting })),
    rules: rules.map(({ watchId, jobId, jobName, route, scopeRef, purpose, mode, paused, expiresAt, observedMatches, waiting }) => (
      { watchId, jobId, jobName, route, scopeRef, purpose, mode, paused, expiresAt, observedMatches, waiting })),
    problems: faults.map(({ message, since }) => ({ message, since })),
  };
}

const plain = (text: string): string => text.replace(/\S+@\S+/g, '[address]');

function withoutAddresses(error: unknown): Error {
  const { message, stack } = error instanceof Error ? error : new Error(String(error));
  return Object.assign(new Error(plain(message)), { stack: plain(stack ?? '') });
}

/** Ids are Harness's own. Anything else in their place could be an address or a domain. */
const id = (text: string | undefined): string | undefined => (text === undefined || /^[\w-]+$/.test(text) ? text : '[not an id]');

/** What was asked, without an address, a domain or any words a rule looks for. */
function forLog(command: MailCommand): Record<string, unknown> {
  switch (command.action) {
    case 'look': case 'try-message': return { action: command.action };
    case 'add-counting-job': return { action: command.action, name: plain(command.name) };
    case 'add-folder': return { action: command.action, connection: plain(command.connectorId), folder: plain(command.folder ?? 'Inbox') };
    case 'save-rule': {
      const { watchId, jobId, route, scopeRef, purpose, filters } = command.rule;
      return { action: command.action, watchId: id(watchId), jobId: id(jobId), route, scopeRef: id(scopeRef), purpose, matchesOn: matchedParts(filters) };
    }
    case 'settle-message': return { action: command.action, matchId: id(command.matchId) };
    case 'cancel': return { action: command.action, watchId: id(command.watchId) };
    case 'pause-rule': return { ...command, watchId: id(command.watchId) };
    case 'device-access': return { ...command, deviceId: id(command.deviceId), scopeRef: id(command.scopeRef) };
    default: return { ...command, scopeRef: id(command.scopeRef) };
  }
}
