import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MailCommandReply } from '../../shared/types/mail-watch.types';
import { requestEmailWatch } from '../home-base/home-base-control';
import { runEmailWatchCli } from './email-watch-cli';

const looked: MailCommandReply = {
  message: null, isPaused: false, connections: [{ connectorId: 'c1', name: 'one' }],
  folders: [
    { scopeRef: 'f1', label: 'one: Inbox', readBy: null, mode: 'trial', paused: false, health: 'ok', coveredThrough: Date.UTC(2027, 0, 11, 10), activeWatches: 1, observedMatches: 3, waiting: 0 },
    { scopeRef: 'f2', label: 'two: Inbox', readBy: 'Home base', mode: 'live', paused: false, health: 'permission-lost', coveredThrough: null, activeWatches: 1, observedMatches: 1, waiting: 2 },
    { scopeRef: 'f3', label: 'three: Inbox', readBy: null, mode: 'trial', paused: false, health: 'retrying', coveredThrough: null, activeWatches: 0, observedMatches: 0, waiting: 0 },
    { scopeRef: 'f4', label: 'four: Inbox', readBy: null, mode: 'live', paused: true, health: 'retrying', coveredThrough: null, activeWatches: 1, observedMatches: 0, waiting: 0 },
    { scopeRef: 'f5', label: 'five: Inbox', readBy: null, mode: 'live', paused: false, health: 'retrying', coveredThrough: null, activeWatches: 1, observedMatches: 0, waiting: 0 },
  ],
  rules: [{ watchId: 'r1', jobId: 'j1', jobName: 'Counts', route: 'digest', scopeRef: 'f1', purpose: 'other', mode: 'trial', paused: false, expiresAt: null, observedMatches: 3, waiting: 0 },
    { watchId: 'r2', jobId: 'j2', jobName: 'Support', route: 'project', scopeRef: 'f2', purpose: 'other', mode: 'live', paused: false, expiresAt: null, observedMatches: 0, waiting: 2 }],
  problems: [{ message: 'Harness may no longer read two: Inbox.', since: 1 }],
};

function run(argv: string[], reply: MailCommandReply = looked) {
  const out: string[] = [];
  const request = vi.fn(async () => reply);
  return { done: runEmailWatchCli(argv, { stdout: (text) => out.push(text), request, env: { AIO_USER_DATA_PATH: '/data' }, platform: 'darwin' }), request, text: () => out.join('') };
}
const asked = async (...argv: string[]) => {
  const { done, request } = run(argv);
  await done;
  return (request.mock.calls as unknown[][])[0];
};

describe('aio-mcp email-watch', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('prints help without asking Harness', async () => {
    for (const argv of [['--help'], ['save-rule', '--help'], ['list', '-h']]) {
      const { done, request, text } = run(argv);
      await done;
      expect(text()).toContain('save-rule --folder');
      expect(request).not.toHaveBeenCalled();
    }
  });

  it('lists connections, folders, rules and problems, as text or JSON', async () => {
    const { done, request, text } = run(['list']);
    await done;
    expect(request).toHaveBeenCalledWith('/data', { action: 'look' });
    expect(text()).toMatch(/one {2}\(connection c1\)/);
    expect(text()).toMatch(/one: Inbox {2}Trial {2}last complete check .+ {2}3 matched on trial {2}\(folder f1\)/);
    expect(text()).toMatch(/two: Inbox {2}On {2}read by Home base {2}can't be read: permission lost {2}no complete check yet {2}1 matched on trial {2}2 waiting {2}\(folder f2\)/);
    expect(text()).toMatch(/Counts {2}collects {2}in one: Inbox {2}3 matched on trial {2}\(rule r1, job j1\)/);
    // Only a trial counts, so a rule on a folder that is on has no count of its matches to show.
    expect(text()).toMatch(/Support {2}starts the job {2}in two: Inbox {2}2 waiting {2}\(rule r2, job j2\)/);
    expect(text()).toMatch(/three: Inbox {2}Trial {2}not checked, as no rule or session needs it {2}0 matched on trial {2}\(folder f3\)/);
    // Only a folder that Harness is reading is tried again.
    expect(text()).toMatch(/four: Inbox {2}On, paused {2}no complete check yet {2}\(folder f4\)/);
    expect(text()).toMatch(/five: Inbox {2}On {2}can't be reached, and is tried again {2}no complete check yet {2}\(folder f5\)/);
    expect(text()).not.toContain('Harness is paused');
    expect(text()).toContain('Harness may no longer read two: Inbox.');
    const json = run(['list', '--json', '--data', '/other']);
    await json.done;
    expect(JSON.parse(json.text())).toEqual(looked);
    expect(json.request).toHaveBeenCalledWith('/other', { action: 'look' });
  });

  it('says plainly when there is nothing to list, and puts what was done first', async () => {
    const paused = run(['list'], { ...looked, isPaused: true });
    await paused.done;
    expect(paused.text()).toMatch(/^Harness is paused/);
    expect(paused.text()).not.toMatch(/tried again|permission lost/);
    const looking = run(['list'], { message: null, isPaused: true, connections: [], folders: [], rules: [], problems: [] });
    await looking.done;
    expect(looking.text()).toMatch(/^Harness is paused, so it reads no email and hands none over until it is resumed\.\n\nMail connections\n {2}None\.\n\nFolders\n {2}None\.\n\nRules\n {2}None\.\n$/);
    const { done, text } = run(['add-counting-job', '--name', 'Counts'], { message: 'Added.', isPaused: false, connections: null, folders: [], rules: [], problems: [] });
    await done;
    expect(text()).toMatch(/^Added\.\n\nFolders\n {2}None\.\n\nRules\n {2}None\.\n$/);
  });

  it('asks for each change as it was given', async () => {
    expect(await asked('add-folder', '--connection', 'c1')).toEqual(['/data', { action: 'add-folder', connectorId: 'c1' }]);
    expect(await asked('add-folder', '--connection', 'c1', '--folder', 'Archive')).toEqual(['/data', { action: 'add-folder', connectorId: 'c1', folder: 'Archive' }]);
    expect(await asked('set-mode', '--folder', 'f1', '--mode', 'trial')).toEqual(['/data', { action: 'set-folder-mode', scopeRef: 'f1', mode: 'trial' }]);
    // Harness itself refuses this one, with its reason.
    expect(await asked('set-mode', '--folder', 'f1', '--mode', 'on')).toEqual(['/data', { action: 'set-folder-mode', scopeRef: 'f1', mode: 'live' }]);
    expect(await asked('add-counting-job', '--name', 'Counts')).toEqual(['/data', { action: 'add-counting-job', name: 'Counts' }]);
    expect(await asked('delete-rule', '--rule', 'r1')).toEqual(['/data', { action: 'cancel', watchId: 'r1' }]);
    expect(await asked('try', '--folder', 'f1', '--from', 'A@b.test', '--subject', 'Hello')).toEqual(['/data', { action: 'try-message', message: { scopeRef: 'f1', from: 'a@b.test', subject: 'Hello' } }]);
    expect(await asked('save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'collect', '--sender', 'a@b.test', '--sender', 'c@d.test')).toEqual(['/data', {
      action: 'save-rule', rule: { scopeRef: 'f1', jobId: 'j1', route: 'digest', purpose: 'other', filters: { senders: ['a@b.test', 'c@d.test'] } },
    }]);
    expect(await asked('save-rule', '--rule', 'r1', '--folder', 'f1', '--job', 'j1', '--kind', 'start', '--purpose', 'support', '--domain', 'b.test', '--to', 'me@b.test', '--subject', 'invoice', '--reference', 'REF-1',
      '--automatic', 'include', '--hours', '08:00-18:00', '--timezone', 'Europe/London', '--group-seconds', '30', '--until', '2027-03-31T18:00:00Z')).toEqual(['/data', {
      action: 'save-rule', rule: {
        watchId: 'r1', scopeRef: 'f1', jobId: 'j1', route: 'project', purpose: 'support',
        filters: { senderDomains: ['b.test'], recipients: ['me@b.test'], subjectPhrase: 'invoice', reference: 'REF-1', includeAutomated: true },
        hours: { start: '08:00', end: '18:00', timezone: 'Europe/London' }, groupingSeconds: 30, expiresAt: Date.UTC(2027, 2, 31, 18),
      },
    }]);
    expect(await asked('save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'collect', '--domain', 'b.test', '--automatic', 'exclude')).toEqual(['/data', {
      action: 'save-rule', rule: { scopeRef: 'f1', jobId: 'j1', route: 'digest', purpose: 'other', filters: { senderDomains: ['b.test'], includeAutomated: false } },
    }]);
  });

  it('refuses what it can\'t understand, naming the option, before asking Harness', async () => {
    const cases: [string[], RegExp][] = [
      [['frobnicate'], /Unknown email-watch command frobnicate/], [['list', '--bogus'], /--bogus/], [['list', 'extra'], /extra/], [['set-mode', '--folder', 'f1'], /--mode is required/],
      [['set-mode', '--folder', 'f1', '--mode', 'maybe'], /--mode must be trial, off or on/], [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'other'], /--kind must be collect or start/],
      [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'collect', '--sender', 'not-an-address'], /--sender/], [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'collect', '--domain', '@b.test'], /--domain/],
      [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'start', '--sender', 'a@b.test', '--hours', 'morning'], /--hours/],
      [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'start', '--sender', 'a@b.test', '--hours', '8:00-18:00', '--timezone', 'Europe/London'], /--hours isn't right/],
      [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'start', '--sender', 'a@b.test', '--hours', '08:00-24:30', '--timezone', 'Europe/London'], /--hours isn't right/],
      [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'start', '--sender', 'a@b.test', '--timezone', 'Europe/London'], /--timezone needs --hours/],
      [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'start', '--sender', 'a@b.test', '--until', 'soon'], /--until/],
      [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'start', '--sender', 'a@b.test', '--group-seconds', ''], /--group-seconds is required/],
      [['save-rule', '--folder', 'f1', '--job', 'j1', '--kind', 'collect', '--sender', 'a@b.test', '--automatic', 'yes'], /--automatic must be include or exclude/],
      [['add-counting-job', '--name', ' '], /--name is required/], [['set-mode', '--folder', 'f1', '--folder', 'f2', '--mode', 'off'], /--folder can only be given once/],
    ];
    for (const [argv, message] of cases) {
      const { done, request } = run(argv);
      await expect(done, argv.join(' ')).rejects.toThrow(message);
      expect(request).not.toHaveBeenCalled();
    }
  });

  it('refuses plainly on Windows, where the socket isn\'t available, with or without a data folder', async () => {
    const request = vi.fn();
    for (const argv of [['list'], ['list', '--data', 'C:\\data']]) {
      await expect(runEmailWatchCli(argv, { request, env: {}, platform: 'win32' })).rejects.toThrow('can\'t take commands on this computer this way');
    }
    expect(request).not.toHaveBeenCalled();
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    await expect(requestEmailWatch('/data', { action: 'look' })).rejects.toThrow('can\'t take commands on this computer this way');
    platform.mockRestore();
  });
});
