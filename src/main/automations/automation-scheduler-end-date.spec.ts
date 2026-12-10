import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { AutomationStore } from './automation-store';
import { AutomationScheduler } from './automation-scheduler';
import { AutomationRunner } from './automation-runner';
import { CatchUpCoordinator } from './catch-up-coordinator';
import { getAutomationEvents, resetAutomationEventsForTesting } from './automation-events';
import type { AutomationAttachmentService } from './automation-attachment-service';
import { computeNextFireAt } from './automation-schedule';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/automation-end-date-test' }, powerMonitor: new EventEmitter() }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
vi.mock('../channels/channel-manager', () => ({ getChannelManager: () => ({ getAdapter: vi.fn(), emitResponseSent: vi.fn() }) }));

const HOUR = 3_600_000;

describe('a repeating job with an end date stops arming after its last run', () => {
  const rlmTemplate = useSqliteTemplate((db) => {
    db.pragma('foreign_keys = ON');
    createTables(db);
    createMigrationsTable(db);
    runMigrations(db);
  });
  let db: SqliteDriver;
  let store: AutomationStore;
  let scheduler: AutomationScheduler;
  let fire: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-03T10:00:00Z'));
    resetAutomationEventsForTesting();
    db = rlmTemplate.open(); db.pragma('foreign_keys = ON');
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined,
      listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
    const events = getAutomationEvents();
    const runner = new AutomationRunner(store, events, () => Date.now(), vi.fn().mockReturnValue({ fireThreadWakeup: vi.fn() }));
    fire = vi.fn().mockResolvedValue({ status: 'skipped', reason: 'No provider session in this scheduler test' });
    vi.spyOn(runner, 'fire').mockImplementation(fire as never);
    scheduler = new AutomationScheduler(store, runner, new CatchUpCoordinator(store, runner, events), events);
  });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); resetAutomationEventsForTesting(); db.close(); });

  it('fires up to the end date, then leaves no next time and fires no more', async () => {
    const start = Date.now();
    // Hourly, ending half an hour after the 12:00 run, so 11:00 and 12:00 are the last two.
    const schedule = { type: 'cron' as const, expression: '0 * * * *', timezone: 'UTC', endsAt: start + 2.5 * HOUR };
    const job = await store.create({ name: 'Ends soon', schedule, action: { prompt: 'Check', workingDirectory: '/tmp' } },
      computeNextFireAt(schedule, start), start);
    expect(job.nextFireAt).toBe(start + HOUR);

    scheduler.initialize();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(fire).toHaveBeenCalledTimes(1);
    expect((await store.get(job.id))?.nextFireAt).toBe(start + 2 * HOUR);

    await vi.advanceTimersByTimeAsync(HOUR);
    expect(fire).toHaveBeenCalledTimes(2);
    expect((await store.get(job.id))?.nextFireAt).toBeNull();

    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(fire).toHaveBeenCalledTimes(2);
    scheduler.deactivate(job.id);
  });
});
