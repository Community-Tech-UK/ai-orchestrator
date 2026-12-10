import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import type { AutomationSchedule } from '../../shared/types/automation.types';
import { AutomationStore } from './automation-store';
import { DATED_JOBS_TIDY_NAME, tidyDatedAutomations } from './automation-dated-jobs-tidy';

const NOW = Date.UTC(2026, 11, 10, 10, 0); // 10 December 2026, 10:00 UTC
const cron = (expression: string) => ({ type: 'cron' as const, expression, timezone: 'UTC' });

interface Stored {
  schedule_type: string;
  schedule: AutomationSchedule;
  active: number;
  next_fire_at: number | null;
  last_fired_at: number | null;
}

describe('tidyDatedAutomations', () => {
  let db: SqliteDriver;
  let store: AutomationStore;
  beforeEach(() => {
    db = defaultDriverFactory(':memory:'); db.pragma('foreign_keys = ON');
    createTables(db); createMigrationsTable(db); runMigrations(db);
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as never);
  });
  afterEach(() => db.close());

  async function job(name: string, schedule: AutomationSchedule, options: {
    lastFiredAt?: number; nextFireAt?: number | null; trigger?: { kind: 'webhook'; routeId: string; filters: [] }; system?: boolean;
  } = {}): Promise<string> {
    const created = await store.create({ name, schedule, trigger: options.trigger,
      action: { prompt: 'Do it', workingDirectory: '/fixture' } }, options.nextFireAt === undefined ? NOW + 1000 : options.nextFireAt, NOW);
    if (options.lastFiredAt !== undefined) db.prepare('UPDATE automations SET last_fired_at = ? WHERE id = ?').run(options.lastFiredAt, created.id);
    if (options.system) {
      db.prepare(`UPDATE automations SET action_json = json_set(action_json, '$.systemAction', json('{"type":"instanceProviderLimitResume"}')) WHERE id = ?`).run(created.id);
    }
    return created.id;
  }
  function run(automationId: string, status: string, nextRetryAt: number | null = null): void {
    db.prepare(`INSERT INTO automation_runs (id, automation_id, status, trigger, scheduled_at, next_retry_at, created_at, updated_at)
      VALUES (?, ?, ?, 'scheduled', ?, ?, ?, ?)`).run(`run-${automationId}-${status}`, automationId, status, NOW - 1000, nextRetryAt, NOW - 1000, NOW - 1000);
  }
  const stored = (id: string): Stored => {
    const row = db.prepare('SELECT schedule_type, schedule_json, active, next_fire_at, last_fired_at FROM automations WHERE id = ?')
      .get<Stored & { schedule_json: string }>(id)!;
    return { ...row, schedule: JSON.parse(row.schedule_json) as AutomationSchedule };
  };
  const snapshot = () => db.prepare('SELECT id, schedule_type, schedule_json, active, next_fire_at, last_fired_at, updated_at FROM automations ORDER BY id').all();
  const endsAt = (id: string) => (stored(id).schedule as { endsAt?: number }).endsAt;

  describe('rule 1: a yearly date becomes a one-time job', () => {
    it('makes a yearly date that has never run one-time at its next time, and writes the schedule_type column', async () => {
      const id = await job('Server upgrade', cron('0 9 14 12 *'));
      const lines = tidyDatedAutomations(db, NOW);
      const after = stored(id);
      expect(after.schedule).toEqual({ type: 'oneTime', runAt: Date.UTC(2026, 11, 14, 9), timezone: 'UTC' });
      expect(after.schedule_type).toBe('oneTime');
      expect(after.next_fire_at).toBe(Date.UTC(2026, 11, 14, 9));
      expect(after.active).toBe(1);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('Server upgrade');
      expect(lines[0]).not.toContain(id);
    });

    it('finishes a yearly date that has already run', async () => {
      const ranAt = Date.UTC(2026, 8, 9, 9);
      const id = await job('September date', cron('0 9 9 9 *'), { lastFiredAt: ranAt, nextFireAt: Date.UTC(2027, 8, 9, 9) });
      tidyDatedAutomations(db, NOW);
      expect(stored(id)).toMatchObject({ schedule_type: 'oneTime', schedule: { type: 'oneTime', runAt: ranAt, timezone: 'UTC' }, active: 0, next_fire_at: null });
    });

    it('keeps a paused yearly date without a next time', async () => {
      const id = await job('Paused date', cron('0 9 14 12 *'), { nextFireAt: null });
      db.prepare('UPDATE automations SET active = 0 WHERE id = ?').run(id);
      tidyDatedAutomations(db, NOW);
      expect(stored(id)).toMatchObject({ schedule_type: 'oneTime', next_fire_at: null, active: 0 });
    });

    it('leaves a yearly date with a retry armed exactly as it is', async () => {
      const id = await job('Retrying date', cron('0 9 14 12 *'));
      run(id, 'failed', NOW + 60_000);
      const before = stored(id);
      expect(tidyDatedAutomations(db, NOW)).toEqual([]);
      expect(stored(id)).toEqual(before);
    });
  });

  describe('rule 2: a seasonal job gets an end date', () => {
    it('ends a run of days in December on the last of them', async () => {
      const id = await job('Advent', cron('0 9 14-31 12 *'));
      tidyDatedAutomations(db, NOW);
      expect(endsAt(id)).toBe(Date.UTC(2026, 11, 31, 9));
      expect(stored(id).schedule_type).toBe('cron');
    });

    it('ends a two-month list with weekdays on the last matching day of its next season', async () => {
      const id = await job('Winter weekdays', cron('0 9 * 11,12 1,4'));
      tidyDatedAutomations(db, NOW);
      expect(endsAt(id)).toBe(Date.UTC(2026, 11, 31, 9)); // a Thursday
    });

    it('with now in December ends a January and February job on the last day of February next year', async () => {
      const id = await job('Winter', cron('0 9 * 1,2 *'));
      tidyDatedAutomations(db, NOW);
      expect(endsAt(id)).toBe(Date.UTC(2027, 1, 28, 9));
    });

    it('keeps both runs on a day when the hour has a list (taken by rule 2, not rule 1)', async () => {
      const id = await job('Twice a day', cron('0 9,17 9 9 *'));
      tidyDatedAutomations(db, NOW);
      expect(stored(id).schedule_type).toBe('cron');
      expect(endsAt(id)).toBe(Date.UTC(2027, 8, 9, 17));
    });

    it('leaves a season that crosses New Year unchanged, with a log line', async () => {
      const id = await job('Across New Year', cron('0 9 * 12,1,2 *'));
      const before = stored(id);
      const lines = tidyDatedAutomations(db, NOW);
      expect(stored(id)).toEqual(before);
      expect(lines.join('\n')).toContain('Across New Year');
    });

    it('leaves an hourly job with more than 400 runs in its season unchanged, with a log line', async () => {
      const id = await job('Hourly in December', cron('0 * 14-31 12 *'));
      const before = stored(id);
      const lines = tidyDatedAutomations(db, Date.UTC(2026, 11, 1, 10, 0));
      expect(stored(id)).toEqual(before);
      expect(lines.join('\n')).toContain('Hourly in December');
    });

    it('does not touch or log an ordinary weekday job', async () => {
      const id = await job('Weekdays', cron('0 9 * * 1-5'));
      const before = stored(id);
      expect(tidyDatedAutomations(db, NOW)).toEqual([]);
      expect(stored(id)).toEqual(before);
    });

    it.each([
      ['Quarterly', '0 9 1 1,4,7,10 *'],
      ['Every other month', '0 9 1 */2 *'],
      ['Twice a year', '0 9 1 3,9 *'],
      ['Month names', '0 9 1 JUN *'],
      ['Six fields', '0 0 9 1 6 *'],
    ])('leaves %s unchanged, with a log line', async (name, expression) => {
      const id = await job(name, cron(expression));
      const before = stored(id);
      const lines = tidyDatedAutomations(db, NOW);
      expect(stored(id)).toEqual(before);
      expect(lines.filter((line) => line.includes(name))).toHaveLength(1);
    });

    it('does not replace an end date that is already set', async () => {
      const id = await job('Already ends', { ...cron('0 9 14-31 12 *'), endsAt: Date.UTC(2026, 11, 20, 9) });
      tidyDatedAutomations(db, NOW);
      expect(endsAt(id)).toBe(Date.UTC(2026, 11, 20, 9));
    });
  });

  describe('rule 3: a spent one-time job stops being listed as active', () => {
    const once = (runAt: number): AutomationSchedule => ({ type: 'oneTime', runAt, timezone: 'UTC' });

    it('makes a one-time job that has run and has no next time inactive, and writes active only', async () => {
      const id = await job('Spent', once(NOW - 86_400_000), { lastFiredAt: NOW - 86_400_000, nextFireAt: null });
      tidyDatedAutomations(db, NOW);
      expect(stored(id)).toMatchObject({ active: 0, next_fire_at: null, last_fired_at: NOW - 86_400_000, schedule_type: 'oneTime' });
    });

    it('leaves a failed one-time job that was given a new date active and unchanged', async () => {
      const id = await job('Re-dated', once(NOW + 86_400_000), { lastFiredAt: NOW - 86_400_000, nextFireAt: NOW + 86_400_000 });
      run(id, 'failed');
      const before = stored(id);
      expect(tidyDatedAutomations(db, NOW)).toEqual([]);
      expect(stored(id)).toEqual(before);
    });

    it('leaves a one-time job whose failed run has a retry armed active and unchanged', async () => {
      const id = await job('Retrying', once(NOW - 3600_000), { lastFiredAt: NOW - 3600_000, nextFireAt: null });
      run(id, 'failed', NOW + 60_000);
      const before = stored(id);
      expect(tidyDatedAutomations(db, NOW)).toEqual([]);
      expect(stored(id)).toEqual(before);
    });

    it('leaves a one-time job with a run in progress active and unchanged', async () => {
      const id = await job('Running', once(NOW - 3600_000), { lastFiredAt: NOW - 3600_000, nextFireAt: null });
      run(id, 'running');
      const before = stored(id);
      expect(tidyDatedAutomations(db, NOW)).toEqual([]);
      expect(stored(id)).toEqual(before);
    });

    it('leaves a one-time job that has never run alone', async () => {
      const id = await job('Waiting', once(NOW + 3600_000), { nextFireAt: NOW + 3600_000 });
      const before = stored(id);
      tidyDatedAutomations(db, NOW);
      expect(stored(id)).toEqual(before);
    });
  });

  it('leaves a job made by Harness itself alone', async () => {
    const dated = await job('Resume timer', cron('0 9 14 12 *'), { system: true });
    const seasonal = await job('Resume season', cron('0 9 14-31 12 *'), { system: true });
    const spent = await job('Resume spent', { type: 'oneTime', runAt: NOW - 1000 }, { lastFiredAt: NOW - 1000, nextFireAt: null, system: true });
    const before = [dated, seasonal, spent].map(stored);
    expect(tidyDatedAutomations(db, NOW)).toEqual([]);
    expect([dated, seasonal, spent].map(stored)).toEqual(before);
  });

  it('leaves a webhook job alone, because its schedule never starts it', async () => {
    const id = await job('Webhook', cron('0 9 14 12 *'), { trigger: { kind: 'webhook', routeId: 'route', filters: [] }, nextFireAt: null });
    const before = stored(id);
    expect(tidyDatedAutomations(db, NOW)).toEqual([]);
    expect(stored(id)).toEqual(before);
  });

  it('records that it ran, and a second call changes nothing', async () => {
    await job('Server upgrade', cron('0 9 14 12 *'));
    await job('Advent', cron('0 9 14-31 12 *'));
    await job('Spent', { type: 'oneTime', runAt: NOW - 1000 }, { lastFiredAt: NOW - 1000, nextFireAt: null });
    expect(tidyDatedAutomations(db, NOW)).toHaveLength(3);
    expect(db.prepare('SELECT applied_at FROM automation_one_off_fixes WHERE name = ?').get(DATED_JOBS_TIDY_NAME)).toEqual({ applied_at: NOW });

    // The marker row stops the tidy: a job that looks dated and is added afterwards is not touched.
    await job('Added later', cron('0 9 14 12 *'));
    const before = snapshot();
    expect(tidyDatedAutomations(db, NOW + 1000)).toEqual([]);
    expect(snapshot()).toEqual(before);
  });
});
