import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { AutomationStore } from './automation-store';
import { CatchUpCoordinator } from './catch-up-coordinator';
import type { AutomationRunner } from './automation-runner';
import { getAutomationEvents, resetAutomationEventsForTesting } from './automation-events';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/grace-catchup-test' } }));

const HOUR = 3_600_000;
const at = Date.parse('2026-11-03T10:00:00Z');

describe('catch-up respects the once-a-day spacing of a failing job', () => {
  let db: ReturnType<typeof defaultDriverFactory>;
  let store: AutomationStore;
  beforeEach(() => {
    resetAutomationEventsForTesting();
    db = defaultDriverFactory(':memory:'); createTables(db); createMigrationsTable(db); runMigrations(db);
    // A limit of 1 sends the first failure straight into grace.
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as never, 1);
  });
  afterEach(() => { resetAutomationEventsForTesting(); db.close(); });

  async function hourlyJobThatFailedAt(policy: 'runOnce' | 'notify', failures: number) {
    const job = await store.create({ name: 'Hourly', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: policy, action: { prompt: 'Check', workingDirectory: '/fixture' } }, at + HOUR, at - 1000);
    const decision = store.decideAndInsertRun(job, 'scheduled', at, at);
    if (decision.kind !== 'started') throw new Error('Expected a run');
    for (let i = 0; i < failures; i++) store.recordRunOutcome(job.id, 'failed', 'boom', at + 1000);
    return job;
  }

  it.each([
    ['startup', 'runOnce'], ['startup', 'notify'], ['resume', 'runOnce'], ['resume', 'notify'],
  ] as const)('a %s sweep two hours later finds nothing missed on %s', async (sweep, policy) => {
    const job = await hourlyJobThatFailedAt(policy, 1);
    expect((await store.get(job.id))?.failureGraceStartedAt).toBe(at + 1000);
    const fire = vi.fn().mockResolvedValue({ status: 'started' });
    const changed = vi.spyOn(getAutomationEvents(), 'emitRunChanged');
    const coordinator = new CatchUpCoordinator(store, { fire } as unknown as AutomationRunner);
    const until = at + 2 * HOUR + 1000;
    if (sweep === 'startup') await coordinator.runStartupSweep(until);
    else await coordinator.runResumeSweep({ suspendedAt: at + HOUR, resumedAt: until });
    expect(fire).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(store.listRuns({ automationId: job.id }).filter(run => run.status === 'skipped')).toHaveLength(0);
  });

  it('the same job once its spaced-out slot has passed is caught up again', async () => {
    const job = await hourlyJobThatFailedAt('runOnce', 1);
    const fire = vi.fn().mockResolvedValue({ status: 'started' });
    const coordinator = new CatchUpCoordinator(store, { fire } as unknown as AutomationRunner);
    await coordinator.runStartupSweep(at + 25 * HOUR + 1000);
    expect(fire).toHaveBeenCalledExactlyOnceWith(job.id, { trigger: 'catchUp', scheduledAt: at + 25 * HOUR });
  });

  it.each(['runOnce', 'notify'] as const)('a job that is not in grace still gets today\'s catch-up on %s', async (policy) => {
    // Five failures needed, only one recorded: not in grace.
    const calm = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as never, 5);
    const job = await calm.create({ name: 'Calm', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: policy, action: { prompt: 'Check', workingDirectory: '/fixture' } }, at + HOUR, at - 1000);
    const decision = calm.decideAndInsertRun(job, 'scheduled', at, at);
    if (decision.kind !== 'started') throw new Error('Expected a run');
    calm.recordRunOutcome(job.id, 'failed', 'boom', at + 1000);
    const fire = vi.fn().mockResolvedValue({ status: 'started' });
    const coordinator = new CatchUpCoordinator(calm, { fire } as unknown as AutomationRunner);
    await coordinator.runStartupSweep(at + 2 * HOUR + 1000);
    if (policy === 'runOnce') expect(fire).toHaveBeenCalledTimes(1);
    else expect(calm.listRuns({ automationId: job.id }).filter(run => run.status === 'skipped')).toHaveLength(2);
  });
});
