/**
 * One-time tidy of dated scheduled jobs, run once on the first start after the update that added end dates.
 *
 *  1. A "yearly" job on one fixed date becomes a one-time job (done, if it has already run).
 *  2. A repeating job that only runs in one run of months gets an end date at the end of its season.
 *  3. A one-time job that has run and has nothing left to do is no longer listed as active.
 *
 * A job that still has work waiting (a run pending or running, or a retry armed) is left exactly as it is.
 * Only jobs started by their schedule and not made by Harness itself (`systemAction`) are looked at.
 */
import type { SqliteDriver } from '../db/sqlite-driver';
import { getLogger } from '../logging/logger';
import { dateInZone } from '../../shared/automations/automation-end-date';
import type { AutomationSchedule } from '../../shared/types/automation.types';
import { computeNextFireAt } from './automation-schedule';

const logger = getLogger('AutomationDatedJobsTidy');

/** Row name that records the tidy as done. */
export const DATED_JOBS_TIDY_NAME = 'dated-jobs-2026-12';
const MAX_STEPS = 400;

interface JobRow {
  id: string;
  name: string;
  enabled: number;
  active: number;
  schedule_type: 'cron' | 'oneTime';
  schedule_json: string;
  next_fire_at: number | null;
  last_fired_at: number | null;
}

type CronSchedule = Extract<AutomationSchedule, { type: 'cron' }>;

const WORK_WAITING = `EXISTS (SELECT 1 FROM automation_runs r WHERE r.automation_id = a.id
  AND (r.status IN ('pending', 'running') OR r.next_retry_at IS NOT NULL))`;

const SELECT_JOBS = `SELECT a.id, a.name, a.enabled, a.active, a.schedule_type, a.schedule_json, a.next_fire_at, a.last_fired_at
  FROM automations a
  WHERE json_extract(a.action_json, '$.systemAction') IS NULL
    AND json_extract(a.trigger_json, '$.kind') = 'schedule'
    AND NOT ${WORK_WAITING}`;

const isNumber = (field: string): boolean => /^\d+$/.test(field);

/** True for a month field that is one unbroken run (`6`, `6-8`, `6,7,8`, or a list that wraps the year such as `12,1,2`). */
function isOneRunOfMonths(field: string): boolean {
  const inYear = (value: number): boolean => value >= 1 && value <= 12;
  if (isNumber(field)) return inYear(Number(field));
  const range = /^(\d+)-(\d+)$/.exec(field);
  if (range) return inYear(Number(range[1])) && inYear(Number(range[2])) && Number(range[1]) <= Number(range[2]);
  const list = field.split(',');
  if (list.length < 2 || !list.every(isNumber)) return false;
  const months = list.map(Number);
  return months.every(inYear) && months.every((month, index) => index === 0 || month === (months[index - 1] % 12) + 1);
}

function describe(ms: number, timezone: string): string {
  return `${dateInZone(ms, timezone)} (${timezone})`;
}

/** Rule 1: a repeating job whose cron is one fixed date each year. Returns a log line, or null when the job is not one. */
function tidyYearlyDate(db: SqliteDriver, job: JobRow, schedule: CronSchedule, now: number): string | null {
  const fields = schedule.expression.trim().split(/\s+/);
  if (fields.length !== 5 || !fields.slice(0, 4).every(isNumber) || fields[4] !== '*') return null;
  if (job.last_fired_at !== null) {
    db.prepare(`UPDATE automations SET schedule_type = 'oneTime', schedule_json = ?, active = 0, next_fire_at = NULL, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify({ type: 'oneTime', runAt: job.last_fired_at, timezone: schedule.timezone }), now, job.id);
    return `"${job.name}" was a yearly date that has already run: made one-time and finished`;
  }
  const runAt = computeNextFireAt(schedule, now);
  if (runAt === null) return `"${job.name}" is a yearly date with no next time: left unchanged`;
  // A paused or disabled job keeps no next time, as the store keeps it; resuming works it out again.
  const nextFireAt = job.active === 1 && job.enabled === 1 ? runAt : null;
  db.prepare(`UPDATE automations SET schedule_type = 'oneTime', schedule_json = ?, next_fire_at = ?, updated_at = ? WHERE id = ?`)
    .run(JSON.stringify({ type: 'oneTime', runAt, timezone: schedule.timezone }), nextFireAt, now, job.id);
  return `"${job.name}" was a yearly date: made one-time for ${describe(runAt, schedule.timezone)}`;
}

/** Rule 2: a repeating job that runs in one run of months gets an end date at the end of its next season. */
function tidySeasonal(db: SqliteDriver, job: JobRow, schedule: CronSchedule, now: number): string | null {
  if (schedule.endsAt !== undefined) return null;
  const fields = schedule.expression.trim().split(/\s+/);
  if (fields.length !== 5) return `"${job.name}" has a schedule that is not five fields: left unchanged`;
  if (fields[3] === '*') return null;
  if (!isOneRunOfMonths(fields[3])) return `"${job.name}" repeats through the year (months ${fields[3]}): left unchanged`;

  const first = computeNextFireAt(schedule, now);
  if (first === null) return `"${job.name}" has no upcoming run: left unchanged`;
  const year = dateInZone(first, schedule.timezone).slice(0, 4);
  let last = first;
  for (let step = 0; step < MAX_STEPS; step++) {
    const next = computeNextFireAt(schedule, last + 1000);
    if (next === null) return `"${job.name}" has no run after ${describe(last, schedule.timezone)}: left unchanged`;
    if (dateInZone(next, schedule.timezone).slice(0, 4) !== year) {
      const lastDate = dateInZone(last, schedule.timezone);
      if (lastDate.slice(5, 7) === '12' && dateInZone(next, schedule.timezone).slice(5, 7) === '01') {
        return `"${job.name}" runs across New Year, so the end of the year is not the end of its season: left unchanged`;
      }
      db.prepare('UPDATE automations SET schedule_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify({ ...schedule, endsAt: last }), now, job.id);
      return `"${job.name}" runs in one season: end date set to ${describe(last, schedule.timezone)}`;
    }
    last = next;
  }
  return `"${job.name}" has more than ${MAX_STEPS} runs in its season, so its end cannot be told safely: left unchanged`;
}

function tidyJob(db: SqliteDriver, job: JobRow, now: number): string | null {
  let schedule: AutomationSchedule;
  try {
    schedule = JSON.parse(job.schedule_json) as AutomationSchedule;
  } catch {
    return `"${job.name}" has a schedule that cannot be read: left unchanged`;
  }
  if (schedule.type !== 'cron') return null;
  try {
    return tidyYearlyDate(db, job, schedule, now) ?? tidySeasonal(db, job, schedule, now);
  } catch (error) {
    return `"${job.name}" has a schedule that cannot be worked out (${error instanceof Error ? error.message : String(error)}): left unchanged`;
  }
}

/** Rule 3: a one-time job that has run and has no next time is no longer active. */
function endSpentOneTimeJobs(db: SqliteDriver, now: number): string[] {
  const spent = db.prepare(`${SELECT_JOBS} AND a.schedule_type = 'oneTime' AND a.active = 1
    AND a.last_fired_at IS NOT NULL AND a.next_fire_at IS NULL`).all<JobRow>();
  const lines: string[] = [];
  for (const job of spent) {
    db.prepare('UPDATE automations SET active = 0, updated_at = ? WHERE id = ?').run(now, job.id);
    lines.push(`"${job.name}" is a one-time job that has already run: no longer listed as active`);
  }
  return lines;
}

/**
 * Applies the three rules once. Does nothing when the `dated-jobs-2026-12` row exists; otherwise runs in one
 * transaction, records the row, and returns (and logs) one line per job changed or left alone on purpose.
 */
export function tidyDatedAutomations(db: SqliteDriver, now: number): string[] {
  const done = db.prepare('SELECT 1 AS found FROM automation_one_off_fixes WHERE name = ?').get(DATED_JOBS_TIDY_NAME);
  if (done) return [];
  const lines = db.transaction(() => {
    const repeating = db.prepare(`${SELECT_JOBS} AND a.schedule_type = 'cron'`).all<JobRow>();
    const changed = repeating.flatMap((job) => tidyJob(db, job, now) ?? []);
    changed.push(...endSpentOneTimeJobs(db, now));
    db.prepare('INSERT INTO automation_one_off_fixes (name, applied_at) VALUES (?, ?)').run(DATED_JOBS_TIDY_NAME, now);
    return changed;
  })();
  for (const line of lines) logger.info(`Dated job tidy: ${line}`);
  return lines;
}
