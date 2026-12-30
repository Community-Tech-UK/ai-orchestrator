import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationConfiguredTrigger, AutomationRun } from '../../shared/types/automation.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import type { AutomationAttachmentService } from './automation-attachment-service';
import { createMailControlJobs } from './automation-mail-trigger';
import { needsNetworkGate } from './automation-network-gate';
import { normalizeConfiguredTrigger } from './automation-store-mappers';
import { AutomationStore } from './automation-store';

vi.mock('electron', () => ({ app: { getPath: () => '/nowhere' } }));
const template = useSqliteTemplate((db) => { createTables(db); createMigrationsTable(db); runMigrations(db); });

describe('jobs that start from an email, as saved', () => {
  let db: SqliteDriver;
  let store: AutomationStore;
  const action = { prompt: 'Sort the support email.', workingDirectory: '/project' };
  const schedule = { type: 'cron' as const, expression: '0 9 * * *', timezone: 'UTC' };
  beforeEach(() => {
    db = template.open();
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
  });
  afterEach(() => db.close());
  const jobs = () => createMailControlJobs({ db: () => db, store: () => store });
  const mailJob = async () => {
    const { id } = await store.create({ name: 'Support', schedule, action: { ...action } }, 5_000, 1_000);
    jobs().startFromEmail(id, 'rule-1');
    return (await store.get(id))!;
  };

  it('has no next time, queues its runs and is held to reading', async () => {
    expect(await mailJob()).toMatchObject({ trigger: { kind: 'mail', watchId: 'rule-1' }, nextFireAt: null, concurrencyPolicy: 'queue', action: { mailTriage: true } });
    expect(store.listSchedulable()).toEqual([]);
  });

  it('replaces a one-time schedule, which would otherwise switch the job off', async () => {
    const { id } = await store.create({ name: 'Once', schedule: { type: 'oneTime', runAt: 9_000 } as never, action }, 9_000, 1_000);
    jobs().startFromEmail(id, 'rule-1');
    expect((await store.get(id))!.schedule.type).toBe('cron');
  });

  it('cannot be made, kept with other limits, or undone by an ordinary create or edit', async () => {
    const trigger: AutomationConfiguredTrigger = { kind: 'mail', watchId: 'guessed' };
    await expect(store.create({ name: 'Made up', schedule, action, trigger }, null, 1_000)).rejects.toThrow('email rules on the Automations page');
    const job = await mailJob();
    await expect(store.update(job.id, { trigger }, null, 2_000)).rejects.toThrow('email rules on the Automations page');
    await expect(store.update(job.id, { trigger: { kind: 'schedule' } }, 9_000, 2_000)).rejects.toThrow('email rules on the Automations page');
    await expect(store.update(job.id, { action: { ...action, yoloMode: true } }, null, 2_000)).rejects.toThrow('Turn off auto-approve');
    await expect(store.update(job.id, { concurrencyPolicy: 'skip' }, null, 2_000)).rejects.toThrow('must queue');
    const renamed = await store.update(job.id, { name: 'Support desk', action: { ...action, mailTriage: false } as never }, null, 2_000);
    expect(renamed).toMatchObject({ name: 'Support desk', action: { mailTriage: true }, trigger: { kind: 'mail', watchId: 'rule-1' } });
  });

  it('goes back to its old schedule switched off, without the reading limit', async () => {
    const job = await mailJob();
    jobs().stopStartingFromEmail(job.id);
    const after = (await store.get(job.id))!;
    expect(after).toMatchObject({ trigger: { kind: 'schedule' }, enabled: false, nextFireAt: null, schedule: { expression: '0 9 * * *' } });
    expect(after.action.mailTriage).toBeUndefined();
  });

  it.each([
    ['a one-time job', { type: 'oneTime', runAt: 9_000, timezone: 'UTC' }],
    ['a job with an end date', { type: 'cron', expression: '30 7 * * 1', timezone: 'Europe/London', endAt: 99_000 }],
  ])('puts back every timing setting of %s, whichever rule it ended with', async (_name, before) => {
    const { id } = await store.create({ name: 'Once', schedule: before as never, action, concurrencyPolicy: 'skip', missedRunPolicy: 'runOnce' }, 9_000, 1_000);
    jobs().startFromEmail(id, 'rule-1');
    // A schedule nobody uses can't be missed, not even by an older Harness that doesn't know about emails.
    expect(await store.get(id)).toMatchObject({ schedule: { type: 'cron' }, concurrencyPolicy: 'queue', missedRunPolicy: 'skip' });
    jobs().startFromEmail(id, 'rule-2');
    jobs().stopStartingFromEmail(id);
    expect(await store.get(id)).toMatchObject({ schedule: before, concurrencyPolicy: 'skip', missedRunPolicy: 'runOnce', enabled: false, nextFireAt: null });
    expect(db.prepare('SELECT schedule_type FROM automations WHERE id = ?').get(id)).toEqual({ schedule_type: before.type });
    expect(db.prepare('SELECT COUNT(*) AS n FROM mail_started_jobs').get()).toEqual({ n: 0 });
  });

  it('never reads a trigger it doesn\'t know as one it does', async () => {
    expect(normalizeConfiguredTrigger({ kind: 'telepathy', routeId: 'x' } as never)).toEqual({ kind: 'unsupported' });
    const { id } = await store.create({ name: 'Newer', schedule, action }, 5_000, 1_000);
    db.prepare('UPDATE automations SET trigger_json = ? WHERE id = ?').run('{"kind":"telepathy"}', id);
    const job = (await store.get(id))!;
    expect(job.trigger).toEqual({ kind: 'unsupported' });
    await expect(store.update(id, { name: 'Renamed' }, null, 2_000)).rejects.toThrow('newer version');
    expect(store.decideAndInsertRun(job, 'manual', 2_000, 2_000, {})).toMatchObject({ kind: 'skipped', reason: expect.stringContaining('newer version') as string });
  });

  it('waits for the network like other work nobody is watching', () => {
    const run = (eventType: string) => ({ attempt: 1, trigger: 'orchestrationEvent', triggerSource: { type: 'orchestrationEvent', eventType } }) as unknown as AutomationRun;
    expect(needsNetworkGate(run('mail.match'))).toBe(true);
    expect(needsNetworkGate(run('loop.finished'))).toBe(false);
  });

  it('says why a job can\'t start from an email', async () => {
    await store.create({ name: 'Other AI', schedule, action: { ...action, provider: 'codex' } }, 5_000, 1_000);
    await store.create({ name: 'Hook', schedule, action, trigger: { kind: 'webhook', routeId: 'r', filters: [] } }, null, 1_000);
    const problems = Object.fromEntries((await jobs().list()).map((job) => [job.name, job.problem]));
    expect(problems['Other AI']).toContain('Only Claude');
    expect(problems['Hook']).toContain('webhook');
  });
});
