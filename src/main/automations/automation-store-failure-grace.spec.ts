import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import type { AutomationSchedule } from '../../shared/types/automation.types';
import { AutomationStore } from './automation-store';
import { PROVIDER_LIMIT_ERROR_PREFIX } from '../../shared/copy/automation-failure-copy';
import { AUTOMATION_FAILURE_GRACE_MS as FAILURE_GRACE_MS } from '../../shared/automations/automation-failure-grace';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse('2026-11-03T10:30:00Z');
const hourly: AutomationSchedule = { type: 'cron', expression: '0 * * * *', timezone: 'UTC' };
const daily: AutomationSchedule = { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' };

describe('a repeating job that keeps failing gets a grace period before it is switched off', () => {
  let db: ReturnType<typeof defaultDriverFactory>;
  let store: AutomationStore;
  beforeEach(() => {
    db = defaultDriverFactory(':memory:'); createTables(db); createMigrationsTable(db); runMigrations(db);
    // A limit of 2 keeps the specs short; the rule is the same at 5.
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as never, 2);
  });
  afterEach(() => db.close());

  async function create(schedule: AutomationSchedule): Promise<string> {
    return (await store.create({ name: 'Flaky', schedule, missedRunPolicy: 'runOnce', concurrencyPolicy: 'skip',
      action: { prompt: 'Check', workingDirectory: '/fixture' } }, START + 1, START)).id;
  }
  const nextFireAt = (id: string) => db.prepare('SELECT next_fire_at AS n FROM automations WHERE id = ?').get<{ n: number | null }>(id)?.n;

  it('enters grace at the limit, stays enabled and spaces an hourly job at least a day apart', async () => {
    const id = await create(hourly);
    expect(store.recordRunOutcome(id, 'failed', 'boom', START)).toMatchObject({ autoDisabled: false, enteredGrace: false });
    const entered = store.recordRunOutcome(id, 'failed', 'boom', START + 1000);
    expect(entered).toMatchObject({ autoDisabled: false, enteredGrace: true });
    expect(entered.automation).toMatchObject({ enabled: true, consecutiveFailures: 2, failureGraceStartedAt: START + 1000 });
    expect(nextFireAt(id)).toBe(START + 1000 + DAY);

    // Later failures keep the original start, do not announce grace again, and push the next run a day on again.
    const later = store.recordRunOutcome(id, 'failed', 'boom', START + DAY + 5000);
    expect(later).toMatchObject({ autoDisabled: false, enteredGrace: false });
    expect(later.automation).toMatchObject({ enabled: true, consecutiveFailures: 3, failureGraceStartedAt: START + 1000 });
    expect(nextFireAt(id)).toBe(START + 2 * DAY + 5000);
  });

  it('keeps a daily job on its own slot', async () => {
    const id = await create(daily);
    store.recordRunOutcome(id, 'failed', 'boom', START);
    const entered = store.recordRunOutcome(id, 'failed', 'boom', START + 1000);
    expect(entered.enteredGrace).toBe(true);
    expect(nextFireAt(id)).toBe(Date.parse('2026-11-04T09:00:00Z'));
  });

  it('puts the job back on its own timing, and clears grace, on the first success', async () => {
    const id = await create(hourly);
    store.recordRunOutcome(id, 'failed', 'boom', START);
    store.recordRunOutcome(id, 'failed', 'boom', START + 1000);
    const ok = store.recordRunOutcome(id, 'succeeded', undefined, START + 2000);
    expect(ok.automation).toMatchObject({ consecutiveFailures: 0, failureGraceStartedAt: null, enabled: true });
    expect(nextFireAt(id)).toBe(Date.parse('2026-11-03T11:00:00Z'));
    // A fresh streak needs the full count again before grace starts.
    expect(store.recordRunOutcome(id, 'failed', 'boom', START + 3000).enteredGrace).toBe(false);
  });

  it('switches the job off when a failure comes 14 days after grace started', async () => {
    const id = await create(hourly);
    store.recordRunOutcome(id, 'failed', 'boom', START);
    store.recordRunOutcome(id, 'failed', 'boom', START + 1000);
    const justBefore = store.recordRunOutcome(id, 'failed', 'boom', START + 1000 + FAILURE_GRACE_MS - 1);
    expect(justBefore).toMatchObject({ autoDisabled: false });
    const off = store.recordRunOutcome(id, 'failed', 'boom', START + 1000 + FAILURE_GRACE_MS);
    expect(off.autoDisabled).toBe(true);
    expect(off.automation).toMatchObject({ enabled: false, failureGraceStartedAt: null });
  });

  it('still switches a one-time job off at the limit, with no grace', async () => {
    const id = await create({ type: 'oneTime', runAt: START + 1 });
    store.recordRunOutcome(id, 'failed', 'boom', START);
    const off = store.recordRunOutcome(id, 'failed', 'boom', START + 1000);
    expect(off).toMatchObject({ autoDisabled: true, enteredGrace: false });
    expect(off.automation).toMatchObject({ enabled: false, failureGraceStartedAt: null });
  });

  it('does not count a provider-limit failure, so it never starts grace', async () => {
    const id = await create(hourly);
    store.recordRunOutcome(id, 'failed', 'boom', START);
    const limited = store.recordRunOutcome(id, 'failed', `${PROVIDER_LIMIT_ERROR_PREFIX} Claude usage limit reached. Try again at 5pm.`, START + 1000);
    expect(limited).toMatchObject({ autoDisabled: false, enteredGrace: false });
    expect(limited.automation).toMatchObject({ consecutiveFailures: 1, failureGraceStartedAt: null });
  });

  it('clears grace when the job is switched back on by hand', async () => {
    const id = await create(hourly);
    store.recordRunOutcome(id, 'failed', 'boom', START);
    store.recordRunOutcome(id, 'failed', 'boom', START + 1000);
    await store.update(id, { enabled: false }, undefined, START + 2000);
    const back = await store.update(id, { enabled: true }, undefined, START + 3000);
    expect(back).toMatchObject({ consecutiveFailures: 0, failureGraceStartedAt: null });
  });
});
