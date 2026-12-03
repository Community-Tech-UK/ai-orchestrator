/** A job tied to one account cannot be created, edited, postponed or deleted by an agent's automation tools (spare-usage plan, Step 3). */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { AutomationStore } from './automation-store';
import type { AutomationAttachmentService } from './automation-attachment-service';
import { createAutomationToolImplementations, type AutomationToolImplDeps, type AutomationToolImplementations } from './automation-tool-impl';
import type { Automation, CreateAutomationInput } from '../../shared/types/automation.types';
import { TIED_JOB_EDIT_REFUSAL } from './automation-account-tied';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';

const rlmTemplate = useSqliteTemplate((db) => {
  db.pragma('foreign_keys = ON');
  createTables(db);
  createMigrationsTable(db);
  runMigrations(db);
});
const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

describe('automation tools and jobs tied to one account', () => {
  let db: SqliteDriver;
  let store: AutomationStore;
  let impls: AutomationToolImplementations;
  let tied: Automation;
  let scheduler: { schedule: Mock<AutomationToolImplDeps['scheduler']['schedule']>; deactivate: Mock<AutomationToolImplDeps['scheduler']['deactivate']> };
  let createWithScheduling: Mock<AutomationToolImplDeps['createWithScheduling']>;

  beforeEach(async () => {
    db = rlmTemplate.open(); db.pragma('foreign_keys = ON');
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
    scheduler = { schedule: vi.fn(), deactivate: vi.fn() };
    createWithScheduling = vi.fn(async (input: CreateAutomationInput) => store.create(input, NOW + HOUR, NOW));
    impls = createAutomationToolImplementations({
      store, scheduler, runner: { untrackInstances: vi.fn() }, events: { emitChanged: vi.fn() }, createWithScheduling,
      handlePastOneTime: vi.fn(async () => undefined), resolveWorkingDirectory: () => '/repo', resolveTimezone: () => 'UTC', now: () => NOW,
    });
    tied = await store.create({ name: 'Spare job', schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' }, missedRunPolicy: 'skip',
      action: { prompt: 'Research this', workingDirectory: '/repo', provider: 'claude', accountProfileId: 'acct-1' } }, NOW + HOUR, NOW);
  });
  afterEach(() => { db.close(); });

  it('refuses to update a tied job', async () => {
    await expect(impls.updateAutomation({ id: tied.id, name: 'Renamed' })).rejects.toThrow(TIED_JOB_EDIT_REFUSAL);
    await expect(impls.updateAutomation({ id: tied.id, enabled: false })).rejects.toThrow(TIED_JOB_EDIT_REFUSAL);
    expect(await store.get(tied.id)).toMatchObject({ name: 'Spare job', enabled: true });
    expect(scheduler.schedule).not.toHaveBeenCalled();
  });

  it('refuses to postpone a tied job', async () => {
    await expect(impls.postponeAutomation({ id: tied.id, delayMinutes: 30 })).rejects.toThrow(TIED_JOB_EDIT_REFUSAL);
    expect((await store.get(tied.id))?.nextFireAt).toBe(NOW + HOUR);
  });

  it('refuses to delete a tied job', async () => {
    await expect(impls.deleteAutomation({ id: tied.id })).rejects.toThrow(TIED_JOB_EDIT_REFUSAL);
    expect(await store.get(tied.id)).not.toBeNull();
    expect(scheduler.deactivate).not.toHaveBeenCalled();
  });

  it('still updates, postpones and deletes an ordinary job (control)', async () => {
    const ordinary = await store.create({ name: 'Ordinary', schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' },
      action: { prompt: 'Check status', workingDirectory: '/repo' } }, NOW + HOUR, NOW);
    await expect(impls.updateAutomation({ id: ordinary.id, name: 'Renamed' })).resolves.toMatchObject({ name: 'Renamed' });
    await expect(impls.postponeAutomation({ id: ordinary.id, delayMinutes: 30 })).resolves.toMatchObject({ id: ordinary.id });
    await expect(impls.deleteAutomation({ id: ordinary.id })).resolves.toMatchObject({ deleted: true });
  });

  it('cannot create a job that carries the field, even if an agent passes it', async () => {
    const created = await impls.createAutomation({ name: 'Sneaky', prompt: 'Do it', cron: '0 8 * * *', workingDirectory: '/other',
      accountProfileId: 'acct-1' } as never);
    const stored = await store.get(created.id);
    expect(stored).not.toBeNull();
    expect(stored?.action).not.toHaveProperty('accountProfileId');
    expect(createWithScheduling.mock.calls[0][0].action).not.toHaveProperty('accountProfileId');
  });

  it('does not reuse a tied job as the "equivalent" of a new request, so the tool cannot touch or copy it', async () => {
    await expect(impls.createAutomation({ name: 'Copy', prompt: 'Research this', cron: '0 9 * * *', workingDirectory: '/repo', provider: 'claude' } as never))
      .rejects.toThrow(/cannot copy/);
    expect(createWithScheduling).not.toHaveBeenCalled();
  });
});
