import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import type { AutomationAttachmentService } from './automation-attachment-service';
import { resetAutomationEventsForTesting } from './automation-events';
import { createMailControlJobs } from './automation-mail-trigger';
import type { AutomationRunner } from './automation-runner';
import { AutomationStore } from './automation-store';
import { CatchUpCoordinator } from './catch-up-coordinator';

vi.mock('electron', () => ({ app: { getPath: () => '/nowhere' } }));
const template = useSqliteTemplate((db) => { createTables(db); createMigrationsTable(db); runMigrations(db); });

describe('catching up on missed runs', () => {
  let db: SqliteDriver;
  let store: AutomationStore;
  beforeEach(() => {
    resetAutomationEventsForTesting();
    db = template.open();
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
  });
  afterEach(() => { resetAutomationEventsForTesting(); db.close(); });

  it.each(['startup', 'resume'] as const)('leaves out a job that an email starts at %s, and still runs an ordinary one', async (sweep) => {
    const at = Date.parse('2027-01-11T10:00:00Z');
    const add = (name: string) => store.create({
      name, schedule: { type: 'cron', expression: '0 11 * * *', timezone: 'UTC' }, missedRunPolicy: 'runOnce', action: { prompt: 'Do it', workingDirectory: '/project' },
    }, at + 3_600_000, at);
    const ordinary = await add('Ordinary');
    const byMail = await add('By email');
    createMailControlJobs({ db: () => db, store: () => store }).startFromEmail(byMail.id, 'rule-1');
    const fire = vi.fn().mockResolvedValue({ status: 'started' });
    const coordinator = new CatchUpCoordinator(store, { fire } as unknown as AutomationRunner);
    const until = at + 2 * 3_600_000;
    await (sweep === 'startup' ? coordinator.runStartupSweep(until) : coordinator.runResumeSweep({ suspendedAt: at, resumedAt: until }));
    expect(fire.mock.calls.map(([id]) => id as string)).toEqual([ordinary.id]);
    expect(store.listRuns({ automationId: byMail.id })).toEqual([]);
  });
});
