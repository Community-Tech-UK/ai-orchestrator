import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailCommand, MailRuleDraft } from '@contracts/schemas/mail-watch';
import type { AutomationAttachmentService } from '../automations/automation-attachment-service';
import { createCountingJobs } from '../automations/automation-counting-job';
import { createMailJobPort } from '../automations/automation-mail-runs';
import { createMailControlJobs } from '../automations/automation-mail-trigger';
import type { AutomationRunner } from '../automations/automation-runner';
import { computeNextFireAt } from '../automations/automation-schedule';
import { AutomationStore } from '../automations/automation-store';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { homeBaseControlSocketPath } from '../home-base/home-base-control';
import { startHomeBaseControl } from '../home-base/home-base-runtime';
import { runCleanupFunctions } from '../util/cleanup-registry';
import { noteMailWatchStartFailed, MailWatchControl, setActiveMailWatchControl } from './mail-watch-control';
import { runMailCommand } from './mail-watch-command';
import { MailWatchHarness } from './mail-watch-harness.test-helpers';
import { addLiveSource, buildMailWatchTemplate, mail, MINUTE, session, T0, waitRequest } from './mail-watch.test-helpers';

const logged = vi.hoisted(() => [] as unknown[][]);
const userData = vi.hoisted(() => ({ dir: '/unused' }));
vi.mock('electron', () => ({ app: { getPath: () => userData.dir, on: vi.fn() } }));
vi.mock('../logging/logger', () => ({ getLogger: () => {
  const keep = (...args: unknown[]) => { logged.push(args); };
  return { info: keep, warn: keep, error: keep, debug: keep };
} }));
vi.mock('../logging/prompt-injection-log', () => ({ logPromptInjection: vi.fn() }));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({ automationDefaultCli: 'claude' }), get: () => undefined }) }));

const template = useSqliteTemplate(buildMailWatchTemplate);
const HOUR = 60 * MINUTE;

/** The real control, rules, matching, jobs and database. Only the mailboxes, the clock and the starting of a run are invented. */
describe('email watching from the command line', () => {
  let db: SqliteDriver;
  let harness: MailWatchHarness;
  let store: AutomationStore;
  let control: MailWatchControl;
  let paused = false;
  const fire = vi.fn(async () => undefined);
  const listConnections = vi.fn(async () => [{ connectorId: 'c1', name: 'one', provider: 'graph' as const }, { connectorId: 'c2', name: 'two', provider: 'graph' as const }]);
  const resolve = vi.fn(async (connection: { connectorId: string }, folder: string) => ({ accountKey: `account-${connection.connectorId}`, mailboxAddress: `me@${connection.connectorId}.test`, folderId: `id-${folder}` }));

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    logged.length = 0;
    paused = false;
    fire.mockClear();
    listConnections.mockClear();
    db = template.open();
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
    harness = new MailWatchHarness(db);
    harness.connectJobs(createMailJobPort({ db: () => db, store: () => store, runner: () => ({ fire }) as unknown as AutomationRunner }));
    control = new MailWatchControl({
      db, host: harness.host, jobs: createMailControlJobs({ db: () => db, store: () => store }),
      countingJobs: createCountingJobs({ store: () => store, create: (input) => store.create(input, null, Date.now()), workingDirectory: '/home' }),
      connections: { list: listConnections, resolve },
      access: { listDevices: () => [{ deviceId: 'laptop', label: 'Laptop', lastSeenAt: T0, folders: [] }], grant: vi.fn(), revoke: vi.fn() },
      homeBases: () => ({ names: [], fault: null, note: null }), isPaused: () => paused, session: { idOfThread: (id) => `instance-${id}`, threadOf: () => null, stuck: () => null },
    });
    setActiveMailWatchControl(control);
    harness.host.start();
    harness.host.startHandingOver();
  });
  afterEach(async () => { await harness.host.stop(); setActiveMailWatchControl(null); db.close(); vi.useRealTimers(); });

  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const ask = (command: MailCommand) => runMailCommand(command);
  const mode = async (scopeRef: string) => (await control.overview()).folders.find((folder) => folder.scopeRef === scopeRef)!.mode;
  const addFolder = async (connectorId = 'c1') => /Its id is (\S+)\.$/.exec((await ask({ action: 'add-folder', connectorId })).message!)![1];
  const countingJob = async (name = 'Counts') => {
    await ask({ action: 'add-counting-job', name });
    return (await store.list()).find((job) => job.name === name)!.id;
  };
  const addJob = async (name: string, enabled = true) => (await store.create({
    name, enabled, schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'Europe/London' }, action: { prompt: 'Review the support email.', workingDirectory: '/project' },
  }, enabled ? T0 + 20 * HOUR : null, T0)).id;
  const rule = (scopeRef: string, jobId: string, overrides: Partial<MailRuleDraft> = {}): MailCommand => ({
    action: 'save-rule', rule: { scopeRef, jobId, route: 'digest', purpose: 'other', filters: { senderDomains: ['client.test'] }, ...overrides },
  });
  const fromClient = (key: string) => mail({ key, from: `${key}@client.test`, subject: 'Private words' });

  it('adds a folder switched off, reads nothing until it is on trial, and says when it was already listed', async () => {
    const reply = await ask({ action: 'add-folder', connectorId: 'c1' });
    expect(reply.message).toBe(`Added one: Inbox. It is off, so nothing is read yet. Its id is ${reply.folders[0].scopeRef}.`);
    expect(reply.folders).toEqual([{ scopeRef: expect.any(String) as string, label: 'one: Inbox', readBy: null, mode: 'off', paused: false, health: 'starting', coveredThrough: null, activeWatches: 0, observedMatches: 0, waiting: 0 }]);
    const wake = vi.spyOn(harness.runtime, 'wake');
    const again = await ask({ action: 'add-folder', connectorId: 'c1', folder: 'Inbox' });
    // An open window is only told to look again when the reader takes a turn.
    expect(wake).toHaveBeenCalled();
    expect(again).toMatchObject({ message: `one: Inbox was already listed. Nothing was changed. Its id is ${reply.folders[0].scopeRef}.`, folders: [{}] });
    expect(again.folders).toHaveLength(1);
    await expect(ask({ action: 'add-folder', connectorId: 'unknown' })).rejects.toThrow('no longer available');
  });

  it('names the right folder to each of two requests made at once', async () => {
    const [one, two, again] = await Promise.all(['c1', 'c2', 'c1'].map((connectorId) => ask({ action: 'add-folder', connectorId })));
    const idOf = (label: string) => two.folders.find((folder) => folder.label === label)!.scopeRef;
    expect(one.message).toBe(`Added one: Inbox. It is off, so nothing is read yet. Its id is ${idOf('one: Inbox')}.`);
    expect(two.message).toBe(`Added two: Inbox. It is off, so nothing is read yet. Its id is ${idOf('two: Inbox')}.`);
    expect(again.message).toBe(`one: Inbox was already listed. Nothing was changed. Its id is ${idOf('one: Inbox')}.`);
  });

  it('asks the mail servers for their mailboxes only to list them or to add a folder, so a stuck one can\'t hold up anything else', async () => {
    expect((await ask({ action: 'look' })).connections).toEqual([{ connectorId: 'c1', name: 'one' }, { connectorId: 'c2', name: 'two' }]);
    expect(listConnections).toHaveBeenCalledTimes(1);
    const inbox = await addFolder();
    expect(listConnections.mock.calls.length).toBe(2);
    listConnections.mockClear();
    const job = await countingJob();
    const { connections, rules: [{ watchId }] } = await ask(rule(inbox, job));
    expect(connections).toBeNull();
    await ask({ action: 'set-folder-mode', scopeRef: inbox, mode: 'trial' });
    await ask({ action: 'set-folder-mode', scopeRef: inbox, mode: 'off' });
    await ask({ action: 'try-message', message: { scopeRef: inbox, from: 'x@client.test', subject: 'Anything' } });
    await ask({ action: 'cancel', watchId });
    expect(listConnections).not.toHaveBeenCalled();
  });

  it('counts for a switched-off job on trial, and starts nothing whatever the rule', async () => {
    const inbox = await addFolder();
    const counting = await countingJob();
    const support = await addJob('Support');
    await ask(rule(inbox, counting));
    await ask(rule(inbox, support, { route: 'project', purpose: 'support', filters: { subjectPhrase: 'Private words' }, groupingSeconds: 0 }));
    expect((await ask({ action: 'set-folder-mode', scopeRef: inbox, mode: 'trial' })).message).toBe('one: Inbox is on trial. Harness counts the emails that match a rule, and starts nothing.');
    await wait(MINUTE);
    harness.arrive(inbox, fromClient('a'), fromClient('b'), mail({ key: 'c', from: 'c@stranger.test', subject: 'Other' }));
    await wait(2 * HOUR);
    const { folders, rules, problems } = await ask({ action: 'look' });
    expect(folders[0]).toMatchObject({ mode: 'trial', health: 'ok', observedMatches: 2, waiting: 0 });
    expect(rules.map(({ jobName, observedMatches, waiting }) => ({ jobName, observedMatches, waiting })).sort((a, b) => a.jobName!.localeCompare(b.jobName!))).toEqual([
      { jobName: 'Counts', observedMatches: 2, waiting: 0 }, { jobName: 'Support', observedMatches: 2, waiting: 0 },
    ]);
    expect(problems).toEqual([]);
    expect(fire).not.toHaveBeenCalled();
    expect(await store.get(support)).toMatchObject({ enabled: true, trigger: { kind: 'schedule' }, nextFireAt: T0 + 20 * HOUR });
    expect(db.prepare('SELECT COUNT(*) AS n FROM automation_runs').get()).toEqual({ n: 0 });
  });

  it('makes a counting job once, switched off, refused every way of starting, with no run to come even if it is switched on', async () => {
    const id = await countingJob('Dingley urgent');
    expect(await countingJob('Dingley urgent')).toBe(id);
    expect(await store.list()).toHaveLength(1);
    const both = await Promise.all([1, 2].map(() => ask({ action: 'add-counting-job', name: 'Twice at once' })));
    expect(both.map(({ message }) => message!.split(' the counting job')[0])).toEqual(['Added', 'There is already']);
    expect((await store.list()).filter((entry) => entry.name === 'Twice at once')).toHaveLength(1);
    const job = (await store.get(id))!;
    expect(job).toMatchObject({ enabled: false, nextFireAt: null, trigger: { kind: 'schedule' }, destination: { kind: 'newInstance' } });
    for (const [index, trigger] of (['manual', 'scheduled', 'catchUp', 'webhook'] as const).entries()) {
      expect(store.decideAndInsertRun(job, trigger, T0 + index)).toMatchObject({ kind: 'skipped', reason: 'Automation is disabled' });
    }
    await wait(1_000);
    expect(computeNextFireAt(job.schedule, Date.now())).toBeNull();
    await addJob('Taken');
    await expect(ask({ action: 'add-counting-job', name: 'Taken' })).rejects.toThrow('already a job called "Taken"');
  });

  it('edits and deletes a rule on a folder that isn\'t on, and says everything the rule now has', async () => {
    const inbox = await addFolder();
    const job = await countingJob();
    const saved = await ask(rule(inbox, job, { expiresAt: T0 + 48 * HOUR }));
    expect(saved.message).toMatch(/^Saved the rule\. It matches on the sender's domain\. Automatic emails are included\. Its purpose is other\. It ends /);
    const [{ watchId }] = saved.rules;
    const edited = await ask(rule(inbox, job, { watchId, filters: { senders: ['a@client.test'], subjectPhrase: 'invoice' } }));
    expect(edited.message).toBe('Saved the rule. It matches on the sender\'s address and words in the subject. Automatic emails are included. Its purpose is other.');
    expect(edited.rules).toEqual([expect.objectContaining({ watchId, expiresAt: null })]);
    const deleted = await ask({ action: 'cancel', watchId });
    expect(deleted).toMatchObject({ message: 'Deleted the rule.', rules: [] });
    await expect(ask({ action: 'cancel', watchId })).rejects.toThrow('has ended');
  });

  it('says whether a rule includes automatic emails and how it groups them, as it then does', async () => {
    const inbox = await addFolder();
    const counting = await countingJob();
    const saves = async (job: string, overrides: Partial<MailRuleDraft> = {}) => (await ask(rule(inbox, job, overrides))).message;
    const senderDomains = ['client.test'];
    expect(await saves(counting)).toContain('Automatic emails are included.');
    expect(await saves(counting, { filters: { senderDomains, includeAutomated: false } })).toContain('Automatic emails are left out.');
    expect(await saves(await addJob('Support'), { route: 'project' })).toMatch(/Automatic emails are left out\..* It groups emails for 30 seconds\.$/);
    expect(await saves(await addJob('Sales'), { route: 'project', groupingSeconds: 0, filters: { senderDomains, includeAutomated: true } })).toMatch(/Automatic emails are included\..* It doesn't group emails\.$/);
    await ask({ action: 'set-folder-mode', scopeRef: inbox, mode: 'trial' });
    await wait(MINUTE);
    harness.arrive(inbox, mail({ key: 'a', from: 'no-reply@client.test', subject: 'Private words' }));
    await wait(HOUR);
    const { rules } = await ask({ action: 'look' });
    expect(rules.map(({ route, observedMatches }) => [route, observedMatches]).sort()).toEqual([['digest', 0], ['digest', 1], ['project', 0], ['project', 1]]);
  });

  it('refuses an option that the kind of rule has no use for, instead of saying it was saved', async () => {
    const inbox = await addFolder();
    const job = await countingJob();
    await expect(ask(rule(inbox, job, { groupingSeconds: 30 }))).rejects.toThrow('Only a rule that starts a job can group emails');
    await expect(ask(rule(inbox, job, { route: 'project', skipWhenEmpty: true }))).rejects.toThrow('Only a rule that collects can skip');
    expect((await control.overview()).rules).toEqual([]);
    expect((await ask(rule(inbox, job, { skipWhenEmpty: true }))).message).toBe('Saved the rule. It matches on the sender\'s domain. Automatic emails are included. Its purpose is other. A review with nothing new is skipped.');
  });

  it('tries an invented message and keeps nothing of it', async () => {
    const inbox = await addFolder();
    await ask(rule(inbox, await countingJob()));
    const tried = await ask({ action: 'try-message', message: { scopeRef: inbox, from: 'x@client.test', subject: 'Anything' } });
    expect(tried.message).toBe('If this folder were on: It would be collected for "Counts", and start nothing now. "Counts" matched on the sender\'s domain. It is off, so a real email like this isn\'t read.');
    expect((await ask({ action: 'try-message', message: { scopeRef: inbox, from: 'x@other.test', subject: 'Anything' } })).message).toBe('No rule matches, so nothing would happen.');
    expect(tried.rules[0].observedMatches).toBe(0);
  });

  it('says what really happens to an email like the one it tries, in each folder mode', async () => {
    const inbox = await addFolder();
    const support = await addJob('Support');
    await ask(rule(inbox, support, { route: 'project' }));
    const tries = async (scopeRef: string, from = 'x@client.test') => (await ask({ action: 'try-message', message: { scopeRef, from, subject: 'Anything' } })).message;
    const matched = 'It would start "Support". "Support" matched on the sender\'s domain.';
    expect(await tries(inbox)).toBe(`If this folder were on: ${matched} It is off, so a real email like this isn't read.`);
    await ask({ action: 'set-folder-mode', scopeRef: inbox, mode: 'trial' });
    expect(await tries(inbox)).toBe(`If this folder were on: ${matched} It is on trial, so a real email like this is only counted.`);
    await control.act({ action: 'set-folder-mode', scopeRef: inbox, mode: 'live' });
    expect(await tries(inbox)).toBe(matched);
    // The mailbox's own sent copies start no job.
    await control.act({ action: 'save-rule', rule: { watchId: (await control.overview()).rules[0].watchId, scopeRef: inbox, jobId: support, route: 'project', purpose: 'other', filters: { subjectPhrase: 'Anything' } } });
    expect(await tries(inbox, 'me@c1.test')).toBe('No rule matches, so nothing would happen.');
    db.prepare(`UPDATE mail_sources SET remote_ref = 'there' WHERE id = ?`).run(inbox);
    await expect(tries(inbox)).rejects.toThrow('Another computer reads this folder');
  });

  it('refuses to turn a folder on, or to change anything about one that is on', async () => {
    const live = addLiveSource(harness.store);
    const other = await addFolder();
    const job = await countingJob();
    const support = await addJob('Support');
    await control.act({ action: 'save-rule', rule: { scopeRef: live, jobId: support, route: 'project', purpose: 'support', filters: { senderDomains: ['client.test'] } } });
    const [{ watchId }] = (await control.overview()).rules;
    await expect(ask({ action: 'set-folder-mode', scopeRef: other, mode: 'live' })).rejects.toThrow('only James can do it');
    await expect(ask({ action: 'set-folder-mode', scopeRef: live, mode: 'trial' })).rejects.toThrow('can only be turned off');
    await expect(ask(rule(live, job))).rejects.toThrow('can only be turned off');
    await expect(ask({ action: 'cancel', watchId })).rejects.toThrow('can only be turned off');
    // Moving the rule to another folder would take it off the one that is on.
    await expect(ask(rule(other, job, { watchId }))).rejects.toThrow('can only be turned off');
    expect(await mode(live)).toBe('live');
    expect(await mode(other)).toBe('off');
    expect((await control.overview()).rules).toEqual([expect.objectContaining({ watchId, scopeRef: live, jobId: support })]);
    expect(await store.get(support)).toMatchObject({ enabled: true, trigger: { kind: 'mail', watchId } });
  });

  it('refuses a change when James turns the folder on while it is being asked for', async () => {
    const inbox = await addFolder();
    const job = await countingJob();
    await ask(rule(inbox, job));
    const [{ watchId }] = (await control.overview()).rules;
    const list = store.list.bind(store);
    const turnOnDuring = () => vi.spyOn(store, 'list').mockImplementation(async (...args) => {
      const jobs = await list(...args);
      harness.store.setMode(inbox, 'live', Date.now());
      return jobs;
    });
    for (const command of [rule(inbox, job, { filters: { senderDomains: ['new.test'] } }), rule(inbox, job, { watchId }), { action: 'cancel', watchId }] satisfies MailCommand[]) {
      harness.store.setMode(inbox, 'trial', Date.now());
      const slow = turnOnDuring();
      await expect(ask(command)).rejects.toThrow('can only be turned off');
      slow.mockRestore();
    }
    expect((await control.overview()).rules).toEqual([expect.objectContaining({ watchId, scopeRef: inbox })]);
  });

  it('refuses everything else the window can do', async () => {
    const inbox = await addFolder();
    const job = await countingJob();
    const { rules: [{ watchId }] } = await ask(rule(inbox, job));
    const before = await control.overview();
    const commands: MailCommand[] = [
      { action: 'remove-folder', scopeRef: inbox }, { action: 'pause-folder', scopeRef: inbox, paused: true }, { action: 'pause-rule', watchId, paused: true },
      { action: 'folder-looked-through', scopeRef: inbox }, { action: 'settle-message', matchId: 'm1', decision: { action: 'dismiss' } },
      { action: 'device-access', deviceId: 'laptop', scopeRef: inbox, allowed: true }, { action: 'device-access', deviceId: 'laptop', scopeRef: inbox, allowed: false },
    ];
    for (const command of commands) await expect(ask(command)).rejects.toThrow('Use Harness\'s own window');
    expect(await control.overview()).toEqual(before);
  });

  it('leaves a switched-on job and a session\'s own wait alone', async () => {
    const inbox = await addFolder();
    await expect(ask(rule(inbox, await addJob('Daily review')))).rejects.toThrow('"Daily review" is switched on');
    await expect(ask(rule(inbox, 'missing'))).rejects.toThrow('no longer exists');
    const live = addLiveSource(harness.store);
    const { watchId } = harness.store.register(session(), waitRequest(live, { expiresAt: T0 + HOUR }), T0);
    await expect(ask({ action: 'cancel', watchId })).rejects.toThrow('This email rule has ended');
    expect((await control.overview()).waits).toHaveLength(1);
  });

  it('turns off a folder that is on, and says what that ended', async () => {
    const live = addLiveSource(harness.store);
    const support = await addJob('Support', false);
    await control.act({ action: 'save-rule', rule: { scopeRef: live, jobId: support, route: 'project', purpose: 'support', filters: { senderDomains: ['client.test'] }, groupingSeconds: 0 } });
    await wait(1_000);
    harness.arrive(live, fromClient('a'));
    await wait(2 * MINUTE);
    harness.store.register(session(), waitRequest(live, { expiresAt: Date.now() + HOUR }), Date.now());
    const off = await ask({ action: 'set-folder-mode', scopeRef: live, mode: 'off' });
    expect(off.message).toBe('dingley Inbox is off, so Harness no longer reads it. Emails it hasn\'t read yet, and any that arrive while it is off, are not picked up later. '
      + '"Support" won\'t start until it is on again. 1 wait for an email in it has ended, and whoever was waiting is told. 1 email already found won\'t be handed over until it is on again.');
    expect(off.folders[0].mode).toBe('off');
    expect((await ask({ action: 'set-folder-mode', scopeRef: live, mode: 'off' })).message).toContain('was already off');
    // Deleting or replacing its rule would throw that email away. Changing what the rule looks for keeps it.
    const { watchId } = off.rules[0];
    const other = await countingJob();
    const waitingFor = () => db.prepare(`SELECT COUNT(*) AS n FROM mail_deliveries WHERE watch_id = ? AND state = 'pending' AND message_enc IS NOT NULL`).get(watchId);
    await expect(ask({ action: 'cancel', watchId })).rejects.toThrow('1 email is still waiting for this rule');
    await expect(ask(rule(live, other, { watchId }))).rejects.toThrow('1 email is still waiting for this rule');
    expect(waitingFor()).toEqual({ n: 1 });
    await ask(rule(live, support, { watchId, route: 'project', purpose: 'support', filters: { senderDomains: ['client.test', 'new.test'] } }));
    expect(waitingFor()).toEqual({ n: 1 });
    await control.act({ action: 'cancel', watchId });
    expect(waitingFor()).toEqual({ n: 0 });
    await expect(ask({ action: 'set-folder-mode', scopeRef: 'unknown', mode: 'off' })).rejects.toThrow('no longer listed');
  });

  it('keeps an email that is reserved for a run, and doesn\'t count one found for a wait that has ended', async () => {
    const live = addLiveSource(harness.store);
    const support = await addJob('Support');
    await control.act({ action: 'save-rule', rule: { scopeRef: live, jobId: support, route: 'project', purpose: 'support', filters: { senderDomains: ['client.test'] }, groupingSeconds: 0 } });
    harness.store.register(session(), waitRequest(live, { expiresAt: Date.now() + HOUR }), Date.now());
    await wait(1_000);
    harness.arrive(live, fromClient('a'), mail({ key: 'build' }));
    await wait(2 * MINUTE);
    const states = () => db.prepare(`SELECT w.route, d.state FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id WHERE d.purpose != 'timeout' ORDER BY w.route`).all();
    expect(states()).toEqual([{ route: 'project', state: 'claimed' }, { route: 'wait', state: 'pending' }]);
    const off = await ask({ action: 'set-folder-mode', scopeRef: live, mode: 'off' });
    expect(off.message).toContain('1 wait for an email in it has ended');
    expect(off.message).toMatch(/told\. 1 email already found won't be handed over until it is on again\.$/);
    await expect(ask({ action: 'cancel', watchId: off.rules[0].watchId })).rejects.toThrow('1 email is still waiting for this rule');
    await expect(ask(rule(live, await countingJob(), { watchId: off.rules[0].watchId }))).rejects.toThrow('1 email is still waiting for this rule');
    expect(states()).toEqual([{ route: 'project', state: 'claimed' }, { route: 'wait', state: 'cancelled' }]);
  });

  it('says which rules were past their last day when it turns a folder off, and that James decides what happens to their emails', async () => {
    const live = addLiveSource(harness.store);
    const support = await addJob('Support');
    const review = await addJob('Review');
    const other = await addJob('Other');
    const senderDomains = ['client.test'];
    const expiresAt = T0 + HOUR;
    await control.act({ action: 'save-rule', rule: { scopeRef: live, jobId: support, route: 'project', purpose: 'support', filters: { senderDomains }, expiresAt, hours: { start: '01:00', end: '01:05', timezone: 'UTC' } } });
    // Rules are listed in the order they were made.
    await wait(1);
    await control.act({ action: 'save-rule', rule: { scopeRef: live, jobId: review, route: 'digest', purpose: 'other', filters: { senderDomains }, expiresAt } });
    await control.act({ action: 'save-rule', rule: { scopeRef: live, jobId: other, route: 'project', purpose: 'other', filters: { senderDomains: ['other.test'] } } });
    await wait(1_000);
    harness.arrive(live, fromClient('a'));
    await wait(2 * MINUTE);
    // Paused, the folder isn't read past the rules' last day, so neither has ended yet.
    await control.act({ action: 'pause-folder', scopeRef: live, paused: true });
    await wait(2 * HOUR);
    const off = await ask({ action: 'set-folder-mode', scopeRef: live, mode: 'off' });
    expect(off.message).toBe('dingley Inbox is off, so Harness no longer reads it. Emails it hasn\'t read yet, and any that arrive while it is off, are not picked up later. '
      + '"Other" won\'t start until it is on again. The rule for "Support" was past its last day, so it has ended. "Support" goes back to its earlier schedule, switched off. '
      + 'The rule for "Review" was past its last day, so it has ended. 2 emails already found for rules that have ended go to James to decide.');
    await wait(MINUTE);
    expect(off.rules.map(({ jobName }) => jobName)).toEqual(['Other']);
    expect(await store.get(support)).toMatchObject({ enabled: false, trigger: { kind: 'schedule' } });
    expect((await control.overview()).reviews.map(({ reason }) => reason)).toEqual(['rule-ended', 'rule-ended']);
  });

  it('says when a job or a session already has an email that turning the folder off stops it opening', async () => {
    const live = addLiveSource(harness.store);
    const support = await addJob('Support');
    await control.act({ action: 'save-rule', rule: { scopeRef: live, jobId: support, route: 'project', purpose: 'support', filters: { senderDomains: ['client.test'] }, groupingSeconds: 0 } });
    harness.store.register(session(), waitRequest(live, { expiresAt: Date.now() + HOUR }), Date.now());
    await wait(1_000);
    harness.arrive(live, fromClient('a'), mail({ key: 'build' }));
    await wait(2 * MINUTE);
    const [{ batch_id: jobBatch }] = db.prepare(`SELECT d.batch_id FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id WHERE w.route = 'project'`).all<{ batch_id: string }>();
    harness.jobs.bindRun(jobBatch, 'run-1', Date.now());
    const forSession = harness.deliveries.claimForSession('thread-1', false, () => true, Date.now())!;
    harness.deliveries.markDispatched(forSession, Date.now());
    harness.deliveries.confirmReceived(forSession.batchId, Date.now());
    const { message } = await ask({ action: 'set-folder-mode', scopeRef: live, mode: 'off' });
    expect(message).toMatch(/until it is on again\. 2 emails already given to a job or session can't be opened while it is off, so that work may not finish\.$/);
  });

  it('promises James no email of a rule he deleted while a run was waiting to start on it', async () => {
    const live = addLiveSource(harness.store);
    const support = await addJob('Support');
    await control.act({ action: 'save-rule', rule: { scopeRef: live, jobId: support, route: 'project', purpose: 'support', filters: { senderDomains: ['client.test'] }, groupingSeconds: 0 } });
    await wait(1_000);
    harness.arrive(live, fromClient('a'));
    await wait(2 * MINUTE);
    await control.act({ action: 'cancel', watchId: (await control.overview()).rules[0].watchId });
    expect(db.prepare('SELECT state FROM mail_deliveries').all()).toEqual([{ state: 'claimed' }]);
    expect((await ask({ action: 'set-folder-mode', scopeRef: live, mode: 'off' })).message).toMatch(/are not picked up later\.$/);
  });

  it('says when Harness is paused, as nothing is then read or handed over', async () => {
    expect((await ask({ action: 'look' })).isPaused).toBe(false);
    paused = true;
    expect((await ask({ action: 'look' })).isPaused).toBe(true);
  });

  it('says that a job has its schedule back when the rule that started it is deleted', async () => {
    const live = addLiveSource(harness.store);
    const support = await addJob('Support');
    await control.act({ action: 'save-rule', rule: { scopeRef: live, jobId: support, route: 'project', purpose: 'support', filters: { senderDomains: ['client.test'] } } });
    const { rules: [{ watchId }] } = await ask({ action: 'set-folder-mode', scopeRef: live, mode: 'off' });
    expect((await ask({ action: 'cancel', watchId })).message).toBe('Deleted the rule. "Support" no longer starts from an email. It has its earlier schedule back and is switched off.');
    expect(await store.get(support)).toMatchObject({ enabled: false, trigger: { kind: 'schedule' } });
  });

  it('shows and logs no address, domain, subject or filter', async () => {
    const inbox = await addFolder();
    await countingJob('For jim@private.test');
    const job = await countingJob();
    const replies = [
      await ask(rule(inbox, job, { filters: { senders: ['jim@private.test'], senderDomains: ['client.test'], subjectPhrase: 'secret words', reference: 'REF-1234' } })),
      await ask({ action: 'set-folder-mode', scopeRef: inbox, mode: 'trial' }),
    ];
    await wait(1_000);
    harness.arrive(inbox, mail({ key: 'a', from: 'jim@private.test', subject: 'secret words REF-1234' }));
    await wait(2 * MINUTE);
    replies.push(await ask({ action: 'look' }), await ask({ action: 'try-message', message: { scopeRef: inbox, from: 'jim@private.test', subject: 'secret words REF-1234' } }));
    await expect(ask({ action: 'add-folder', connectorId: 'imap:jim@private.test' })).rejects.toThrow();
    await expect(ask({ action: 'set-folder-mode', scopeRef: 'jim@private.test', mode: 'off' })).rejects.toThrow('no longer listed');
    await expect(ask({ action: 'cancel', watchId: 'client.test' })).rejects.toThrow('has ended');
    await expect(ask(rule('client.test', 'jim@private.test'))).rejects.toThrow('no longer exists');
    await expect(ask({ action: 'device-access', deviceId: 'jim@private.test', scopeRef: inbox, allowed: true })).rejects.toThrow('own window');
    for (const reply of replies) expect(JSON.stringify({ ...reply, rules: reply.rules.map(({ jobName: _name, ...rest }) => rest) })).not.toMatch(/@|client\.test|secret|REF-/);
    expect(JSON.stringify(logged)).not.toMatch(/@|client\.test|secret|REF-/);
    expect(logged).toContainEqual(['Email watching was changed from the command line', { action: 'save-rule', watchId: undefined, jobId: job, route: 'digest', scopeRef: inbox, purpose: 'other',
      matchesOn: ['the sender\'s address', 'the sender\'s domain', 'words in the subject', 'the reference in the subject'] }]);
    expect(logged).toContainEqual(['Email watching refused a request from the command line', { action: 'add-folder', connection: '[address]', folder: 'Inbox' }]);
  });

  it('says when email watching has not started, could not start, or fails', async () => {
    vi.spyOn(control, 'overview').mockRejectedValueOnce(new Error('SQLITE_IOERR at jim@private.test'));
    await expect(ask({ action: 'look' })).rejects.toThrow(/^Something went wrong in Harness, and its log has the details\./);
    const [, error] = logged.at(-1) as [string, Error];
    expect(`${error.message} ${error.stack}`).toContain('SQLITE_IOERR at [address]');
    expect(`${error.message} ${error.stack}`).not.toContain('jim@');
    setActiveMailWatchControl(null);
    await expect(ask({ action: 'look' })).rejects.toThrow('has not started yet');
    noteMailWatchStartFailed(T0);
    await expect(ask({ action: 'look' })).rejects.toThrow('could not start email watching');
  });

  it.skipIf(process.platform === 'win32')('gives the same refusals to a request sent straight to the socket, and still does what is allowed', async () => {
    vi.useRealTimers();
    // Unix sockets have a short path limit, so the data folder sits directly under /tmp.
    userData.dir = fs.mkdtempSync(path.join(os.platform() === 'darwin' ? '/tmp' : os.tmpdir(), 'ew-'));
    try {
      await startHomeBaseControl(() => { throw new Error('No phone connection'); });
      const send = (command: MailCommand) => new Promise<{ ok: boolean; error?: string }>((done, fail) => {
        const socket = net.connect(homeBaseControlSocketPath(userData.dir)!);
        let answer = '';
        socket.on('data', (chunk) => { answer += String(chunk); }).on('close', () => done(JSON.parse(answer))).on('error', fail);
        socket.write(`${JSON.stringify({ method: 'email-watch', command })}\n`);
      });
      const live = addLiveSource(harness.store);
      const inbox = await addFolder();
      const job = await countingJob();
      const refused: [MailCommand, string][] = [
        [{ action: 'set-folder-mode', scopeRef: inbox, mode: 'live' }, 'only James can do it'], [{ action: 'set-folder-mode', scopeRef: live, mode: 'trial' }, 'can only be turned off'],
        [rule(live, job), 'can only be turned off'], [{ action: 'remove-folder', scopeRef: inbox }, 'own window'],
        [{ action: 'device-access', deviceId: 'laptop', scopeRef: inbox, allowed: true }, 'own window'],
      ];
      for (const [command, reason] of refused) expect(await send(command)).toEqual({ ok: false, error: expect.stringContaining(reason) as string });
      expect([await mode(inbox), await mode(live), (await control.overview()).rules]).toEqual(['off', 'live', []]);
      expect(await send({ action: 'set-folder-mode', scopeRef: inbox, mode: 'trial' })).toMatchObject({ ok: true });
      expect(await mode(inbox)).toBe('trial');
    } finally {
      await runCleanupFunctions();
      fs.rmSync(userData.dir, { recursive: true, force: true });
    }
  });
});
