import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailRuleDraft } from '@contracts/schemas/mail-watch';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import type { MailHomeBases } from '../home-base/home-base-service';
import { MailWatchControl } from './mail-watch-control';
import type { MailJobSummary, StuckSession } from './mail-watch-views';
import { MailWatchHarness } from './mail-watch-harness.test-helpers';
import { addLiveSource, buildMailWatchTemplate, mail, MINUTE, otherCipher, session, T0, waitRequest } from './mail-watch.test-helpers';

vi.mock('../logging/prompt-injection-log', () => ({ logPromptInjection: vi.fn() }));
const template = useSqliteTemplate(buildMailWatchTemplate);
const HOUR = 60 * MINUTE;
/** Real time for a test that goes through a whole day minute by minute, on a busy computer. */
const A_DAY_TAKES_MS = 90_000;

describe('email watching controls', () => {
  let db: SqliteDriver;
  let harness: MailWatchHarness;
  let control: MailWatchControl;
  let jobs: MailJobSummary[];
  let homeBases: MailHomeBases;
  let paused: boolean;
  const stuck = new Map<string, StuckSession>();
  const resolve = vi.fn(async (_connection: unknown, folder: string) => ({ accountKey: 'account-new', mailboxAddress: 'me@new.test', folderId: `id-${folder}` }));

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    db = template.open();
    homeBases = { names: [], fault: null, note: null };
    paused = false;
    stuck.clear();
    jobs = [
      { id: 'support', name: 'Support', enabled: true, watchId: null, problem: null, reviewProblem: null, hasRunToCome: true },
      { id: 'daily', name: 'Daily review', enabled: true, watchId: null, problem: null, reviewProblem: null, hasRunToCome: true },
      { id: 'hook', name: 'Webhook job', enabled: true, watchId: null, problem: 'This job starts from a webhook.', reviewProblem: 'It doesn\'t run on a schedule.', hasRunToCome: false },
    ];
    harness = new MailWatchHarness(db, () => paused);
    connect();
  });
  const connect = () => {
    harness.connectJobs({
      job: async (id) => { const job = jobs.find((entry) => entry.id === id); return job ? { ...job, collects: job.reviewProblem === null } : null; }, fire: async () => undefined, batchRunState: () => ({ kind: 'active' }), runState: () => ({ kind: 'active' }), ruleEnded: async () => undefined,
    });
    control = new MailWatchControl({
      db, host: harness.host, countingJobs: { add: async () => { throw new Error('unused'); } }, connections: { list: async () => [{ connectorId: 'c1', name: 'Comtech', provider: 'graph' }], resolve },
      jobs: {
        list: async () => jobs.map((job) => ({ ...job, reviewProblem: job.watchId === null ? job.reviewProblem : 'It starts from an email, so it has no scheduled run to collect emails for.' })),
        startFromEmail: (jobId, watchId) => { jobs.find((job) => job.id === jobId)!.watchId = watchId; },
        stopStartingFromEmail: (jobId) => { Object.assign(jobs.find((job) => job.id === jobId)!, { watchId: null, enabled: false }); },
        changed: async () => undefined,
      },
      access: { listDevices: () => [{ deviceId: 'laptop', label: 'Laptop', lastSeenAt: T0, folders: [] }], grant: vi.fn(), revoke: vi.fn() },
      homeBases: () => homeBases, isPaused: () => paused, session: { idOfThread: (id) => (id === 'gone' ? null : `instance-${id}`), threadOf: (id) => id.replace('instance-', ''), stuck: (id) => stuck.get(id) ?? null },
    });
    harness.host.start();
    harness.host.startHandingOver();
  };
  afterEach(async () => { await harness.host.stop(); db.close(); vi.useRealTimers(); });

  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const draft = (scopeRef: string, overrides: Partial<MailRuleDraft> = {}): MailRuleDraft => ({
    jobId: 'support', route: 'project', scopeRef, purpose: 'support', filters: { recipients: ['support@example.test'] }, groupingSeconds: 0, ...overrides,
  });
  const save = (scopeRef: string, overrides: Partial<MailRuleDraft> = {}) => control.act({ action: 'save-rule', rule: draft(scopeRef, overrides) });
  const support = (key: string) => mail({ key, recipients: ['support@example.test'], from: `${key}@customer.test`, subject: 'Private words' });
  const job = (id = 'support') => jobs.find((entry) => entry.id === id)!;
  const faultKinds = async () => (await control.faults()).map((fault) => fault.kind);

  it('adds a folder switched off, checks it only when a rule needs it, and adds nothing on a paired computer', async () => {
    await control.act({ action: 'add-folder', connectorId: 'c1' });
    const [folder] = (await control.overview()).folders;
    expect(folder).toMatchObject({ label: 'Comtech: Inbox', mode: 'off' });
    await wait(HOUR);
    expect(harness.readsOf(folder.scopeRef)).toBe(0);
    homeBases = { names: ['Home base'], fault: null, note: null };
    await expect(control.act({ action: 'add-folder', connectorId: 'c1', folder: 'Other' })).rejects.toThrow('Home base reads email for this computer');
    await expect(control.act({ action: 'add-folder', connectorId: 'unknown' })).rejects.toThrow('Home base');
  });

  it('says when the link to a home base can\'t be read, and keeps the rest of the page working', async () => {
    homeBases = { names: null, fault: 'Pair it again.', note: null };
    expect(await control.overview()).toMatchObject({ homeBases: [], homeBaseNote: null, faults: [{ kind: 'home-base-link', since: T0 }] });
    await wait(HOUR);
    expect((await control.health()).problems).toEqual([{ id: 'home-base-link', message: 'Email read by your home base can\'t reach this computer. Pair it again.', since: T0 }]);
    await expect(control.act({ action: 'add-folder', connectorId: 'c1' })).rejects.toThrow('Pair it again.');
    homeBases = { names: [], fault: null, note: 'Not protected.' };
    expect(await control.overview()).toMatchObject({ homeBases: [], homeBaseNote: 'Not protected.', faults: [] });
    await control.act({ action: 'add-folder', connectorId: 'c1' });
    expect((await control.overview()).folders).toHaveLength(1);
  });

  it('shows a folder, its waits and its problems under the name its connection has today', async () => {
    await control.act({ action: 'add-folder', connectorId: 'c1' });
    const { scopeRef } = (await control.overview()).folders[0];
    await control.act({ action: 'set-folder-mode', scopeRef, mode: 'live' });
    await save(scopeRef);
    await wait(1_000);
    harness.overfill(scopeRef);
    harness.arrive(scopeRef, support('a'));
    await wait(5 * MINUTE);
    harness.store.register(session(), waitRequest(scopeRef, { expiresAt: Date.now() + HOUR }), Date.now());
    harness.connectionNames.set('c1', 'Comtech-new');
    const { folders, waits, faults } = await control.overview();
    expect(folders[0].label).toBe('Comtech-new: Inbox');
    expect(waits[0].mailbox).toBe('Comtech-new: Inbox');
    expect(faults).toEqual([expect.objectContaining({ kind: 'may-have-missed', message: expect.stringContaining('some emails in Comtech-new: Inbox before') as string })]);
  });

  it('counts matches during a trial and leaves the job alone, then takes over how the job starts when the folder goes live', async () => {
    const scopeRef = addLiveSource(harness.store, 'dingley', 'trial');
    await save(scopeRef);
    await wait(1_000);
    harness.arrive(scopeRef, support('a'), support('b'));
    await wait(2 * MINUTE);
    expect((await control.overview()).rules).toEqual([expect.objectContaining({ jobName: 'Support', mode: 'trial', observedMatches: 2, waiting: 0 })]);
    expect(job()).toMatchObject({ watchId: null, enabled: true });
    const { watchId } = (await control.overview()).rules[0];
    await control.act({ action: 'set-folder-mode', scopeRef, mode: 'live' });
    expect(job().watchId).toBe(watchId);
    await wait(2 * MINUTE);
    expect((await control.overview()).rules[0].waiting).toBe(0); // the trial's emails are not started late
  });

  it('gives an edited rule back as it was saved, and keeps what it already holds', async () => {
    const scopeRef = addLiveSource(harness.store);
    await save(scopeRef, { hours: { timezone: 'Europe/London', start: '09:00', end: '17:00' } });
    const { watchId } = (await control.overview()).rules[0];
    const read = control.rule(watchId);
    expect(read).toMatchObject({ watchId, jobId: 'support', route: 'project', scopeRef, filters: { recipients: ['support@example.test'] }, groupingSeconds: 0, hours: { timezone: 'Europe/London', start: '09:00', end: '17:00' } });
    await control.act({ action: 'save-rule', rule: { ...read, purpose: 'other' } });
    expect((await control.overview()).rules).toEqual([expect.objectContaining({ watchId, purpose: 'other' })]);
    expect(job().watchId).toBe(watchId);
    expect(harness.store.getWatch(watchId)!.version).toBe(2);
  });

  it('allows one starting rule for a job, and none for a job that can\'t start from an email or has no schedule left to collect for', async () => {
    const scopeRef = addLiveSource(harness.store);
    await save(scopeRef);
    await expect(save(scopeRef, { filters: { senders: ['x@y.test'] } })).rejects.toThrow('already has an email rule that starts it');
    await expect(save(scopeRef, { jobId: 'hook' })).rejects.toThrow('starts from a webhook');
    await expect(save(scopeRef, { route: 'digest', purpose: 'digest', groupingSeconds: undefined })).rejects.toThrow('no scheduled run to collect emails for');
    await expect(save(scopeRef, { jobId: 'deleted' })).rejects.toThrow('no longer exists');
    await expect(save(scopeRef, { jobId: 'daily', expiresAt: T0 - 1 })).rejects.toThrow('already passed');
    expect((await control.overview()).rules).toHaveLength(1);
  });

  it('lets James set up and move a rule on a folder that is still off, and starts nothing until it is on', async () => {
    const scopeRef = addLiveSource(harness.store);
    await control.act({ action: 'set-folder-mode', scopeRef, mode: 'off' });
    await save(scopeRef);
    let [rule] = (await control.overview()).rules;
    expect(jobs.find((job) => job.id === 'support')!.watchId).toBeNull();
    await control.act({ action: 'save-rule', rule: { ...draft(scopeRef), watchId: rule.watchId, jobId: 'daily' } });
    [rule] = (await control.overview()).rules;
    expect(rule.jobId).toBe('daily');
    harness.arrive(scopeRef, support('early'));
    await wait(5 * MINUTE);
    await control.act({ action: 'set-folder-mode', scopeRef, mode: 'live' });
    expect(jobs.find((job) => job.id === 'daily')!.watchId).toBe(rule.watchId);
    expect(() => harness.service.register(session(), waitRequest(scopeRef))).not.toThrow();
  });

  it('moves a rule to another job and switches off the one it left', async () => {
    const scopeRef = addLiveSource(harness.store);
    await save(scopeRef);
    const { watchId } = (await control.overview()).rules[0];
    await save(scopeRef, { watchId, jobId: 'daily' });
    expect(job()).toMatchObject({ watchId: null, enabled: false });
    expect(job('daily').watchId).toBe((await control.overview()).rules[0].watchId);
  });

  it('cancels outstanding work with the rule, and leaves the job off', async () => {
    const scopeRef = addLiveSource(harness.store);
    await save(scopeRef);
    await wait(1_000);
    job().enabled = false;
    harness.arrive(scopeRef, support('a'));
    await wait(2 * MINUTE);
    const { watchId, waiting } = (await control.overview()).rules[0];
    expect(waiting).toBe(1);
    await control.act({ action: 'cancel', watchId });
    expect((await control.overview()).rules).toEqual([]);
    expect(harness.jobs.dueJobs(Date.now())).toEqual([]);
    expect(job()).toMatchObject({ watchId: null, enabled: false });
    await expect(control.act({ action: 'cancel', watchId })).rejects.toThrow('already ended');
  });

  it('removes a folder only once it is off', async () => {
    const scopeRef = addLiveSource(harness.store);
    await expect(control.act({ action: 'remove-folder', scopeRef })).rejects.toThrow('Turn this folder off first');
    await control.act({ action: 'set-folder-mode', scopeRef, mode: 'off' });
    await control.act({ action: 'remove-folder', scopeRef });
    expect((await control.overview()).folders).toEqual([]);
  });

  it('keeps email that arrives while a folder is paused, and reads it on resume', async () => {
    const scopeRef = addLiveSource(harness.store);
    await save(scopeRef, { jobId: 'daily', route: 'digest', purpose: 'digest', groupingSeconds: undefined });
    await wait(1_000);
    await control.act({ action: 'pause-folder', scopeRef, paused: true });
    const reads = harness.readsOf(scopeRef);
    harness.arrive(scopeRef, support('a'));
    await wait(HOUR);
    expect(harness.readsOf(scopeRef)).toBe(reads);
    expect(await faultKinds()).toEqual([]);
    await control.act({ action: 'pause-folder', scopeRef, paused: false });
    await wait(2_000);
    expect((await control.overview()).rules[0].waiting).toBe(1);
  });

  describe('preview', () => {
    const preview = (scopeRef: string, subject: string, to = 'support@example.test') => control.preview({ scopeRef, from: 'ann@customer.test', to, subject });

    it('says which job would start and why, without saving or starting anything', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      await save(scopeRef, { jobId: 'daily', route: 'digest', purpose: 'digest', groupingSeconds: undefined });
      const result = await preview(scopeRef, 'Help');
      expect(result).toMatchObject({ outcome: 'one', summary: 'It would start "Support". It would also be collected for "Daily review".' });
      expect(result.matched[0]).toMatchObject({ label: '"Support"', because: ['the address it was sent to'], acts: true });
      job().enabled = false;
      expect((await preview(scopeRef, 'Help')).summary).toContain('It would be kept for "Support", which is switched off.');
      expect(await preview(scopeRef, 'Help', 'else@example.test')).toMatchObject({ outcome: 'nothing', summary: 'No rule matches, so nothing would happen.' });
      expect(db.prepare('SELECT COUNT(*) AS n FROM mail_deliveries').get<{ n: number }>()!.n).toBe(0);
    });

    it('keeps a paused rule paused when its job is changed, and hands over by its new hours once resumed', async () => {
      const scopeRef = addLiveSource(harness.store);
      const rule = async () => (await control.overview()).rules[0];
      await save(scopeRef);
      await control.act({ action: 'pause-rule', watchId: (await rule()).watchId, paused: true });
      await save(scopeRef, { watchId: (await rule()).watchId, jobId: 'daily', hours: { timezone: 'UTC', start: '20:00', end: '21:00' } });
      const { watchId } = await rule();
      expect(await rule()).toMatchObject({ jobId: 'daily', paused: true });
      await wait(1_000);
      harness.arrive(scopeRef, support('a'));
      await wait(5 * MINUTE);
      expect(await rule()).toMatchObject({ waiting: 1 });
      await save(scopeRef, { watchId, jobId: 'daily' });
      await control.act({ action: 'pause-rule', watchId, paused: false });
      await wait(MINUTE);
      expect(await rule()).toMatchObject({ waiting: 0 });
    });

    it('says when a rule has to wait for its hours, or a paused rule or folder has to be resumed', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef, { hours: { timezone: 'UTC', start: '14:00', end: '18:00' } });
      const [{ watchId }] = (await control.overview()).rules;
      expect((await preview(scopeRef, 'Help')).summary).toBe('It would start "Support" once its hours open.');
      await control.act({ action: 'pause-folder', scopeRef, paused: true });
      expect((await preview(scopeRef, 'Help')).summary).toBe('It would start "Support" once you resume the folder.');
      await control.act({ action: 'pause-rule', watchId, paused: true });
      expect((await preview(scopeRef, 'Help')).summary).toBe('It would start "Support" once you resume the rule.');
    });

    it('says that two equal rules, or a possible sign-in code, would go to a person or nowhere', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      await save(scopeRef, { jobId: 'daily' });
      expect((await preview(scopeRef, 'Help')).summary).toContain('2 rules match equally well');
      expect((await preview(scopeRef, 'Your verification code')).summary).toContain('no job or session would get it');
    });
  });

  it('refuses a rule for a job whose scheduled run can\'t collect emails, or that is to start from one as well', async () => {
    const scopeRef = addLiveSource(harness.store);
    const collecting = { route: 'digest', purpose: 'digest', groupingSeconds: undefined } as const;
    await expect(save(scopeRef, { jobId: 'hook', ...collecting })).rejects.toThrow('It doesn\'t run on a schedule.');
    await expect(save(scopeRef, { jobId: 'daily', ...collecting, hours: { timezone: 'Europe/London', start: '13:00', end: '14:00' } })).rejects.toThrow('no hours of its own');
    await save(scopeRef, { jobId: 'daily', ...collecting });
    await expect(save(scopeRef, { jobId: 'daily' })).rejects.toThrow(/collect/i);
    expect(job('daily').watchId).toBeNull();
  });

  describe('what needs attention', () => {
    it('says that emails may have been missed until James has looked, and tells the Windows checker', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      await wait(1_000);
      harness.overfill(scopeRef);
      await wait(2 * MINUTE);
      expect(await control.faults()).toEqual([expect.objectContaining({ kind: 'may-have-missed', scopeRef, message: expect.stringContaining('may have missed some emails in dingley Inbox') as string })]);
      expect((await control.health()).problems).toHaveLength(1);
      await control.act({ action: 'folder-looked-through', scopeRef });
      expect(await control.faults()).toEqual([]);
    });

    it('tells James to leave a folder that can\'t be read as it is, because turning it off and on would skip what arrived', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef, { jobId: 'daily', route: 'digest', purpose: 'digest', groupingSeconds: undefined });
      await wait(1_000);
      harness.mailboxes.signedOut.add(scopeRef);
      await wait(2 * MINUTE);
      const [fault] = await control.faults();
      expect(fault).toMatchObject({ kind: 'permission-changed', message: expect.stringContaining('Leave the folder as it is.') as string });
      harness.arrive(scopeRef, support('meanwhile'));
      harness.mailboxes.signedOut.clear();
      await wait(16 * MINUTE);
      expect(await control.faults()).toEqual([]);
      expect((await control.overview()).rules).toMatchObject([{ waiting: 1 }]);
    });

    it('says when a job can no longer collect its emails, or is switched off with some waiting', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef, { jobId: 'daily', route: 'digest', purpose: 'digest', groupingSeconds: undefined });
      await wait(1_000);
      harness.arrive(scopeRef, support('a'));
      await wait(2 * MINUTE);
      expect(await faultKinds()).toEqual([]);
      job('daily').enabled = false;
      expect(await faultKinds()).toEqual(['job-off']);
      Object.assign(job('daily'), { enabled: true, reviewProblem: 'It runs as a loop.' });
      expect(await control.faults()).toEqual([expect.objectContaining({ kind: 'cannot-collect', message: expect.stringContaining('It runs as a loop.') as string })]);
    });

    it('reports a folder that stops working once, with no email text, and clears it on recovery', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      await wait(1_000);
      harness.breakMailbox(scopeRef);
      await wait(40 * MINUTE);
      const faults = await control.faults();
      expect(faults).toHaveLength(1);
      expect(faults[0]).toMatchObject({ scopeRef, message: expect.stringContaining('dingley Inbox') as string });
      expect((await control.health()).problems).toEqual([{ id: faults[0].id, message: faults[0].message, since: faults[0].since }]);
      expect((await control.faults())[0].id).toBe(faults[0].id);
      harness.mendMailbox(scopeRef);
      await wait(20 * MINUTE);
      expect(await control.faults()).toEqual([]);
      expect((await control.overview()).folders[0].lastRecoveryMs).toBeGreaterThan(30 * MINUTE);
    });

    it.each([
      ['nothing needed it', async () => { /* The rule is added below. */ }, false],
      ['it was failing when it was last needed', async (scopeRef: string) => { harness.breakMailbox(scopeRef); await wait(MINUTE); }, false],
      ['the folder was paused', async (scopeRef: string) => control.act({ action: 'pause-folder', scopeRef, paused: true }), true],
      ['everything was paused', async () => { paused = true; }, true],
      ['Harness was closed', async () => harness.host.stop(), true],
    ])('raises no alarm in the moments after a time when %s', async (_why, before, ruled) => {
      const scopeRef = addLiveSource(harness.store);
      harness.service.register(session('one'), waitRequest(scopeRef, { expiresAt: T0 + 5 * MINUTE }));
      if (ruled) await save(scopeRef);
      await wait(4 * MINUTE);
      await before(scopeRef);
      await wait(3 * HOUR);
      harness.mendMailbox(scopeRef);
      harness.mailboxes.takesMs = 2_000;
      paused = false;
      if (!ruled) await save(scopeRef);
      if (harness.store.getSource(scopeRef)!.paused) await control.act({ action: 'pause-folder', scopeRef, paused: false });
      if (Date.now() - harness.runtime.lastTurnAt() > HOUR) { harness = harness.restart(); connect(); }
      harness.runtime.wake();
      for (let second = 0; second < 10; second += 1) {
        expect(await control.faults()).toEqual([]);
        await wait(1_000);
      }
    });

    it('says to add the folder again when its connection has gone, and to put it right when it is still there', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      harness.refused.add(scopeRef);
      await wait(2 * MINUTE);
      expect(await control.faults()).toMatchObject([{ kind: 'permission-changed', message: expect.stringContaining('has been removed') as string }]);
      harness.connectionNames.set(harness.store.getSource(scopeRef)!.connector_id, 'Dingley');
      await wait(20 * MINUTE);
      expect(await control.faults()).toMatchObject([{ kind: 'permission-changed', message: expect.stringContaining('Leave the folder as it is.') as string }]);
    });

    it('says how to put right a mailbox on the local mail server, which Settings knows nothing about', async () => {
      const scopeRef = addLiveSource(harness.store);
      db.prepare(`UPDATE mail_sources SET provider = 'imap' WHERE id = ?`).run(scopeRef);
      await save(scopeRef);
      await wait(1_000);
      harness.mailboxes.signedOut.add(scopeRef);
      await wait(2 * MINUTE);
      const [refused] = await control.faults();
      expect(refused).toMatchObject({ kind: 'permission-changed', message: expect.stringContaining('saved password') as string });
      expect(refused.message).not.toContain('Settings');
      harness.mailboxes.signedOut.clear();
      harness.breakMailbox(scopeRef);
      await wait(40 * MINUTE);
      expect(await control.faults()).toMatchObject([{ kind: 'connection-lost', message: expect.stringContaining('remove the folder here') as string }]);
    });

    it('tries less and less often to hand over what it can\'t read', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      job().enabled = false;
      await wait(1_000);
      harness.arrive(scopeRef, support('a'));
      await wait(2 * MINUTE);
      await harness.host.stop();
      harness = harness.restart(otherCipher);
      job().enabled = true;
      connect();
      const tries = vi.spyOn(harness.jobDelivery, 'deliver');
      await wait(HOUR);
      expect(tries.mock.calls.length).toBeGreaterThan(5);
      expect(tries.mock.calls.length).toBeLessThan(30);
    });

    it('still loads and says what to do when nothing saved can be read, however long an email has waited', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      job().enabled = false;
      await wait(1_000);
      harness.arrive(scopeRef, support('a'));
      await wait(2 * MINUTE);
      expect(await faultKinds()).toEqual(['job-off']);
      await harness.host.stop();
      harness = harness.restart(otherCipher);
      connect();
      job().enabled = true;
      const since = Date.now();
      const fault = { id: 'cannot-read-saved', since, message: expect.stringContaining('remove every folder here') as string };
      expect(await control.faults()).toMatchObject([fault]);
      await wait(3 * HOUR);
      expect(await control.overview()).toMatchObject({ faults: [fault], folders: [{ scopeRef }], rules: [{ waiting: 1 }] });
      expect((await control.health()).problems).toMatchObject([fault]);
      expect((await control.attention()).faults).toMatchObject([fault]);
      await expect(control.act({ action: 'add-folder', connectorId: 'c1', folder: 'Other' })).rejects.toThrow('remove every folder here');
      await control.act({ action: 'set-folder-mode', scopeRef, mode: 'off' });
      await control.act({ action: 'remove-folder', scopeRef });
      expect(await control.faults()).toEqual([]);
      await control.act({ action: 'add-folder', connectorId: 'c1', folder: 'Other' });
      expect((await control.overview()).folders).toHaveLength(1);
    });

    it('notices that the reader itself has stopped, even though Harness still answers', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      await wait(MINUTE);
      expect(await faultKinds()).toEqual([]);
      await harness.runtime.stop();
      await wait(6 * MINUTE);
      expect(await faultKinds()).toEqual(['reader-stopped']);
      paused = true;
      expect(await faultKinds()).toEqual([]);
    });

    it('says when emails wait for a job that is switched off or a queue is getting old', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      await wait(1_000);
      job().enabled = false;
      harness.arrive(scopeRef, support('a'));
      await wait(2 * MINUTE);
      expect((await control.faults())[0]).toMatchObject({ kind: 'job-off', jobId: 'support', message: expect.stringContaining('1 email is waiting for "Support"') as string });
      job().enabled = true;
      // Three cases are being worked on for hours, so a fourth waits.
      harness.arrive(scopeRef, support('b'), support('c'), support('d'));
      await wait(3 * HOUR);
      expect(await faultKinds()).toEqual(['queue-old']);
    });

    it('does not call a queue old while its folder is paused', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      await wait(1_000);
      harness.arrive(scopeRef, support('a'), support('b'), support('c'), support('d'));
      await wait(MINUTE);
      await control.act({ action: 'pause-folder', scopeRef, paused: true });
      await wait(3 * HOUR);
      expect(await faultKinds()).toEqual([]);
      await control.act({ action: 'pause-folder', scopeRef, paused: false });
      await wait(MINUTE);
      expect(await faultKinds()).toEqual(['queue-old']);
    });

    // The clock starts at 10:00, and three cases being worked on for hours hold the fourth up.
    it.each([
      { hours: { start: '14:00', end: '18:00' }, quietFor: 5.5 * HOUR, thenOldAfter: HOUR },
      { hours: { start: '09:00', end: '12:00' }, quietFor: 1.5 * HOUR, thenOldAfter: 24 * HOUR },
      { hours: { start: '09:30', end: '10:30' }, quietFor: 23.75 * HOUR, thenOldAfter: 0.5 * HOUR },
    ])('counts a queue as old only within the rule\'s hours, $hours.start to $hours.end', async ({ hours, quietFor, thenOldAfter }) => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef, { hours: { timezone: 'UTC', ...hours } });
      await wait(1_000);
      harness.arrive(scopeRef, support('a'), support('b'), support('c'), support('d'));
      for (let waited = 0; waited < quietFor; waited += 0.25 * HOUR) {
        await wait(0.25 * HOUR);
        expect(await faultKinds()).toEqual([]);
      }
      await wait(thenOldAfter);
      expect(await faultKinds()).toEqual(['queue-old']);
    }, A_DAY_TAKES_MS);

    it('says when a session that stopped with a problem has an email waiting, once its own recovery has had time', async () => {
      const scopeRef = addLiveSource(harness.store);
      harness.service.register(session('one'), waitRequest(scopeRef));
      await wait(1_000);
      harness.arrive(scopeRef, mail({ key: 'result' }));
      stuck.set('one', { name: 'Release build', why: 'problem' });
      await wait(5 * MINUTE);
      expect(await faultKinds()).toEqual([]);
      await wait(15 * MINUTE);
      expect(await control.faults()).toMatchObject([{ kind: 'session-stuck', message: expect.stringContaining('"Release build" was waiting for has arrived') as string }]);
      expect((await control.health()).problems).toHaveLength(1);
      // A usage limit lifts by itself, so James sees it here and gets no warning email.
      stuck.set('one', { name: 'Release build', why: 'account-limit' });
      expect(await control.faults()).toMatchObject([{ kind: 'session-limited', message: expect.stringContaining('hands the email over when the limit lifts') as string }]);
      expect((await control.health()).problems).toEqual([]);
      stuck.clear();
      expect(await faultKinds()).toEqual([]);
    });

    it('offers a person the rules that tied, and never shows an address or subject', async () => {
      const scopeRef = addLiveSource(harness.store);
      await save(scopeRef);
      await save(scopeRef, { jobId: 'daily' });
      await wait(1_000);
      job().enabled = false;
      harness.arrive(scopeRef, support('a'));
      await wait(2 * MINUTE);
      expect(await control.attention()).toMatchObject({ reviews: 1, reviewsSince: expect.any(Number) as number });
      const overview = await control.overview();
      expect(overview.reviews[0].choices.map((choice) => choice.label).sort()).toEqual(['"Daily review"', '"Support"']);
      expect(JSON.stringify(overview)).not.toMatch(/customer\.test|Private words|me@dingley/);
      const chosen = overview.reviews[0].choices.find((choice) => choice.label === '"Support"')!;
      await control.act({ action: 'settle-message', matchId: overview.reviews[0].matchId, decision: { action: 'send', watchId: chosen.watchId } });
      expect((await control.attention()).reviews).toBe(0);
      expect((await control.overview()).rules.find((rule) => rule.jobId === 'support')!.waiting).toBe(1);
    });
  });

  it('offers only what can still take an email, and the rule set up again in place of one that has gone', async () => {
    const scopeRef = addLiveSource(harness.store);
    jobs.push({ ...job(), id: 'other', name: 'Other' });
    const review = async () => (await control.overview()).reviews[0];
    const labels = async () => (await review()).choices.map((choice) => choice.label).sort();
    await save(scopeRef);
    await save(scopeRef, { jobId: 'daily' });
    await save(scopeRef, { jobId: 'other', filters: { recipients: ['else@example.test'] } });
    await wait(1_000);
    job().enabled = false;
    harness.arrive(scopeRef, support('a'));
    await wait(2 * MINUTE);
    expect(await labels()).toEqual(['"Daily review"', '"Support"']);
    const ruleOf = async (jobId: string) => (await control.overview()).rules.find((rule) => rule.jobId === jobId)!.watchId;
    const gone = await ruleOf('support');
    await control.act({ action: 'cancel', watchId: gone });
    expect(await labels()).toEqual(['"Daily review"', '"Other"']);
    await expect(control.act({ action: 'settle-message', matchId: (await review()).matchId, decision: { action: 'send', watchId: gone } })).rejects.toThrow('Choose which rule');
    await save(scopeRef);
    expect(await labels()).toEqual(['"Daily review"', '"Other"', '"Support"']);
    await control.act({ action: 'settle-message', matchId: (await review()).matchId, decision: { action: 'send', watchId: await ruleOf('support') } });
    expect((await control.attention()).reviews).toBe(0);
    expect((await control.overview()).rules.find((rule) => rule.jobId === 'support')!.waiting).toBe(1);
  });

  it('never says that a job dealt with an email James dismissed', async () => {
    const scopeRef = addLiveSource(harness.store);
    await save(scopeRef);
    await save(scopeRef, { jobId: 'daily' });
    await wait(1_000);
    harness.arrive(scopeRef, support('a'));
    await wait(2 * MINUTE);
    const { reviews, folders } = await control.overview();
    expect(folders[0].lastMatch).toMatchObject({ state: 'review' });
    await control.act({ action: 'settle-message', matchId: reviews[0].matchId, decision: { action: 'dismiss' } });
    expect((await control.overview()).folders[0].lastMatch).toMatchObject({ state: 'dismissed' });
  });

  it('forgets a pause when the folder is turned off, because nothing shows it then', async () => {
    const scopeRef = addLiveSource(harness.store);
    await control.act({ action: 'pause-folder', scopeRef, paused: true });
    await control.act({ action: 'set-folder-mode', scopeRef, mode: 'off' });
    await control.act({ action: 'set-folder-mode', scopeRef, mode: 'trial' });
    expect((await control.overview()).folders[0]).toMatchObject({ mode: 'trial', paused: false });
  });

  it('shows a wait only in its own conversation, and lets James cancel it', async () => {
    const scopeRef = addLiveSource(harness.store);
    const { watchId } = harness.service.register(session('one'), waitRequest(scopeRef));
    expect(control.sessionWaits('instance-one')).toEqual([expect.objectContaining({ watchId, mailbox: 'dingley Inbox', purpose: 'build' })]);
    expect(control.sessionWaits('instance-two')).toEqual([]);
    await control.act({ action: 'cancel', watchId });
    expect(control.sessionWaits('instance-one')).toEqual([]);
  });
});
