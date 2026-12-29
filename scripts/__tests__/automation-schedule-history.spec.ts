import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATED_JOBS_TIDY_NAME, tidyDatedAutomations } from '../../src/main/automations/automation-dated-jobs-tidy';
import { AutomationStore } from '../../src/main/automations/automation-store';
import type { SqliteDriver } from '../../src/main/db/sqlite-driver';
import { createSqliteWasmDatabaseWithExport, initSqliteWasm } from '../../src/main/db/sqlite-wasm-driver';
import { createMigrationsTable, createTables, runMigrations } from '../../src/main/persistence/rlm/rlm-schema';

const scriptPath = join(process.cwd(), 'scripts/automation-schedule-history.mjs');
const TIDY_AT = Date.UTC(2026, 11, 10, 22, 6);
const DAY = 86_400_000;
const PROMPT = 'PROMPT-THAT-MUST-NOT-BE-PRINTED';
const cron = (expression: string) => ({ type: 'cron' as const, expression, timezone: 'UTC' });

interface Job {
  name: string;
  active: boolean;
  earlier: { seenAt: string; schedule: Record<string, string> } | null;
  now: Record<string, string>;
  changes: string[] | null;
  firstRunAfter: { seenAt: string; schedule: Record<string, string> } | null;
  lastChangedByFix?: boolean;
}
interface Report {
  cutoff: { at: string; fix: string | null };
  summary: Record<string, number>;
  jobs: Job[];
}

/**
 * Wraps the script's file calls in the child process. After a copy (`cp -c` on macOS, `copyFile` elsewhere): `rewrite`
 * changes the source's modified time, as a checkpoint would; `close` holds the database open with a write only in its
 * log (or, with SPEC_LOCK, only reads it and then makes it locked and append-only) and closes it after the first
 * copy, as a quitting app would; `restore` puts another database and log of the same size in place after the first
 * copy and keeps the modified time, as a restore from a backup would (SPEC_RESTORE: `both` moves both files over the
 * source, `log` only the log, `in-place` writes both into the source's own files, `log-in-place` only the log);
 * `forget` blanks the log's frames in place just after the log is copied, keeping its header, size and modified time, as
 * a restore of a log whose last writes never committed would; `live` makes a real write into the log just after it is
 * copied, as a running app does all the time; `hold` never returns. `swept`
 * removes a folder just after the script lists it, as another run's cleanup would.
 */
const PRELOAD = `
const childProcess = require('node:child_process');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const mode = process.env.SPEC_MODE;
let copies = 0;
let app;
if (mode === 'close') {
  const { DatabaseSync } = require('node:sqlite');
  app = new DatabaseSync(process.env.SPEC_SOURCE);
  if (process.env.SPEC_LOCK) {
    app.prepare('SELECT COUNT(*) FROM automations').get();
    if (childProcess.spawnSync('/usr/bin/chflags', ['uchg,uappnd', process.env.SPEC_SOURCE]).status !== 0) throw new Error('not locked');
  } else app.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; UPDATE automations SET name = 'Saved on quit'");
}
function after(done) {
  copies += 1;
  if (mode === 'hold') { setInterval(() => {}, 1000); process.stderr.write('holding\\n'); return; }
  if (mode === 'close' && copies === 1) { app.close(); process.stderr.write('closed\\n'); }
  if (mode === 'restore' && copies === 1) {
    const [source, restored, how] = [process.env.SPEC_SOURCE, process.env.SPEC_RESTORED, process.env.SPEC_RESTORE];
    for (const suffix of how.startsWith('log') ? ['-wal'] : ['', '-wal']) {
      const { atime, mtime } = fs.statSync(source + suffix);
      if (how.endsWith('in-place')) fs.writeFileSync(source + suffix, fs.readFileSync(restored + suffix));
      else fs.renameSync(restored + suffix, source + suffix);
      fs.utimesSync(source + suffix, atime, mtime);
    }
    process.stderr.write('restored\\n');
  }
  if (mode === 'forget' && copies === 2) {
    const log = process.env.SPEC_SOURCE + '-wal';
    const { atime, mtime, size } = fs.statSync(log);
    const handle = fs.openSync(log, 'r+');
    fs.writeSync(handle, Buffer.alloc(size - 32), 0, size - 32, 32);
    fs.closeSync(handle);
    fs.utimesSync(log, atime, mtime);
    process.stderr.write('forgotten\\n');
  }
  if (mode === 'live' && copies === 2) {
    // Left open, as the app keeps it: closing the last connection checkpoints the log into the main file. That happens
    // when the script ends, so what the write did to the log is reported from here.
    const log = process.env.SPEC_SOURCE + '-wal';
    const earlier = fs.readFileSync(log);
    const { DatabaseSync } = require('node:sqlite');
    app = new DatabaseSync(process.env.SPEC_SOURCE);
    app.exec("PRAGMA wal_autocheckpoint = 0; UPDATE automations SET name = 'Later job'");
    const later = fs.readFileSync(log);
    const rewritten = later.length === earlier.length && !later.equals(earlier);
    process.stderr.write(rewritten ? 'rewritten at the same size\\n' : 'grown or untouched\\n');
  }
  if (mode === 'restore' || mode === 'forget' || mode === 'live') process.stderr.write('copied\\n');
  if (mode === 'rewrite') {
    fs.utimesSync(process.env.SPEC_SOURCE, new Date(), new Date(Date.now() + copies * 1000));
    process.stderr.write('copied\\n');
  }
  done();
}
const execFile = childProcess.execFile;
childProcess.execFile = (file, args, options, callback) =>
  execFile(file, args, options, (error, out, err) => after(() => callback(error, out, err)));
const copyFile = fsPromises.copyFile;
fsPromises.copyFile = async (...args) => { await copyFile(...args); await new Promise((done) => after(done)); };
const readdir = fsPromises.readdir;
fsPromises.readdir = async (...args) => {
  const entries = await readdir(...args);
  if (mode === 'swept') fs.rmSync(process.env.SPEC_SWEPT, { recursive: true, force: true });
  return entries;
};
require('node:module').syncBuiltinESMExports();
`;

describe('automation-schedule-history', () => {
  let root: string;
  let scratch: string;
  let dbPath: string;
  let db: SqliteDriver;
  let exportBytes: () => Uint8Array;
  let store: AutomationStore;

  beforeAll(initSqliteWasm);
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'schedule-history-spec-'));
    scratch = join(root, 'tmp');
    mkdirSync(scratch);
    dbPath = join(root, 'rlm.db');
    ({ driver: db, exportBytes } = createSqliteWasmDatabaseWithExport());
    db.pragma('foreign_keys = ON');
    createTables(db); createMigrationsTable(db); runMigrations(db);
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as never);
  });
  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const env = (extra: NodeJS.ProcessEnv = {}) => ({ ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch, ...extra });
  /** The store works on an in-memory database; the script reads files. */
  const save = () => writeFileSync(dbPath, exportBytes());
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}, nodeArgs: string[] = []) =>
    spawnSync(process.execPath, [...nodeArgs, scriptPath, ...args], { encoding: 'utf8', timeout: 60_000, env: env(extra) });
  function report(args: string[]): { report: Report; stdout: string; job: (name: string) => Job } {
    const result = run(['--rlm-db', dbPath, ...args]);
    expect(result.status, result.stderr).toBe(0);
    const parsed = JSON.parse(result.stdout) as Report;
    return { report: parsed, stdout: result.stdout, job: (name) => parsed.jobs.find((job) => job.name === name)! };
  }
  function preload(): string {
    const path = join(root, 'preload.cjs');
    writeFileSync(path, PRELOAD);
    return path;
  }

  async function job(name: string, expression: string, createdAt = TIDY_AT - 30 * DAY): Promise<string> {
    const created = await store.create({ name, schedule: cron(expression),
      action: { prompt: PROMPT, workingDirectory: '/fixture' } }, createdAt + DAY, createdAt);
    return created.id;
  }
  /** A finished scheduled run, recorded by the store itself so its snapshot is the real one. */
  async function ran(id: string, at: number): Promise<void> {
    const decision = store.decideAndInsertRun(await store.get(id), 'scheduled', at, at);
    expect(decision.kind).toBe('started');
    db.prepare(`UPDATE automation_runs SET status = 'succeeded' WHERE automation_id = ?`).run(id);
  }
  const fingerprints = () => [dbPath, `${dbPath}-wal`].map((file) => createHash('sha256').update(readFileSync(file)).digest('hex'));

  async function tidiedDatabase(): Promise<void> {
    const yearly = await job('Yearly, already run', '0 9 9 12 *');
    await ran(yearly, Date.UTC(2026, 11, 9, 9));
    await job('Yearly, never run', '0 9 20 12 *');
    const season = await job('December season', '0 9 1,8,14 12 *');
    await ran(season, TIDY_AT - 2 * DAY);
    const daily = await job('Daily', '0 5 * * *');
    await ran(daily, TIDY_AT - DAY);
    const edited = await job('Edited afterwards', '0 6 * * *');
    await ran(edited, TIDY_AT - DAY);
    tidyDatedAutomations(db, TIDY_AT);
    await store.update(edited, { schedule: cron('0 7 * * *') }, TIDY_AT + DAY, TIDY_AT + DAY);
    await ran(edited, TIDY_AT + 2 * DAY);
    await job('Made afterwards', '0 8 * * *', TIDY_AT + DAY);
  }

  it('reports what the real tidy changed from run records and its own stamp', async () => {
    await tidiedDatabase();
    save();
    const result = report(['--fix', DATED_JOBS_TIDY_NAME]);

    expect(result.report.cutoff).toEqual({ at: new Date(TIDY_AT).toISOString(), fix: DATED_JOBS_TIDY_NAME });
    expect(result.job('Yearly, already run')).toMatchObject({
      active: false, lastChangedByFix: true, changes: ['made-one-time'],
      earlier: { seenAt: '2026-12-09T09:00:00.000Z', schedule: { type: 'cron', expression: '0 9 9 12 *' } },
      now: { type: 'oneTime', runAt: '2026-12-09T09:00:00.000Z' },
    });
    expect(result.job('Yearly, never run')).toMatchObject({
      lastChangedByFix: true, earlier: null, changes: null, now: { type: 'oneTime', runAt: '2026-12-20T09:00:00.000Z' },
    });
    expect(result.job('December season')).toMatchObject({
      lastChangedByFix: true, changes: ['end-date-added'], now: { type: 'cron', endsAt: '2026-12-14T09:00:00.000Z' },
    });
    expect(result.job('Daily')).toMatchObject({ lastChangedByFix: false, changes: [] });
    expect(result.job('Edited afterwards')).toMatchObject({
      lastChangedByFix: false, changes: ['timing-changed'],
      earlier: { schedule: { expression: '0 6 * * *' } },
      firstRunAfter: { seenAt: new Date(TIDY_AT + 2 * DAY).toISOString(), schedule: { expression: '0 7 * * *' } },
    });
    expect(result.job('Made afterwards')).toBeUndefined();
    expect(result.report.summary).toEqual({
      jobs: 5, createdSinceCutoff: 1, withEarlierSchedule: 4, changed: 3, noEarlierRun: 1, lastChangedByFix: 3,
    });
  });

  it('reads the write-ahead log, prints no prompt, leaves both files as they were and keeps no copy', async () => {
    await tidiedDatabase();
    save();
    // A running app's latest writes are only in the log: rename a job there and keep the log open.
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const app = new DatabaseSync(dbPath);
    try {
      app.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
        UPDATE automations SET name = 'Renamed in the log' WHERE name = 'Daily'`);
      const before = fingerprints();
      const result = report(['--fix', DATED_JOBS_TIDY_NAME]);
      expect(result.job('Renamed in the log')).toMatchObject({ changes: [] });
      expect(result.stdout).not.toContain(PROMPT);
      expect(fingerprints()).toEqual(before);
      expect(readdirSync(scratch)).toEqual([]);
    } finally {
      app.close();
    }
  });

  it('takes a time instead of a fix, and then claims nothing about who changed a job', async () => {
    await tidiedDatabase();
    save();
    const result = report(['--before', '2026-12-10T23:06:00+01:00']);
    expect(result.report.cutoff).toEqual({ at: '2026-12-10T22:06:00.000Z', fix: null });
    expect(result.job('December season').changes).toEqual(['end-date-added']);
    expect(result.job('December season')).not.toHaveProperty('lastChangedByFix');
    expect(result.report.summary).not.toHaveProperty('lastChangedByFix');
  });

  it('does not take a retry, which copies an older schedule, as evidence', async () => {
    const id = await job('Retried', '0 5 * * *');
    await ran(id, TIDY_AT - 2 * DAY);
    db.prepare(`INSERT INTO automation_runs (id, automation_id, status, trigger, scheduled_at, config_snapshot_json,
        attempt, max_attempts, created_at, updated_at)
      SELECT 'retry', automation_id, 'succeeded', trigger, scheduled_at + 1,
        json_set(config_snapshot_json, '$.schedule.expression', '0 1 * * *'), 2, 2, ?, ?
      FROM automation_runs WHERE automation_id = ?`).run(TIDY_AT - DAY, TIDY_AT - DAY, id);
    save();
    const result = report(['--before', new Date(TIDY_AT).toISOString()]);
    expect(result.job('Retried')).toMatchObject({
      changes: [], earlier: { seenAt: new Date(TIDY_AT - 2 * DAY).toISOString() },
    });
  });

  it('puts a run at the cutoff\'s own millisecond after it, and one a millisecond earlier before it', async () => {
    const id = await job('Precise', '0 9 2 1 *');
    await ran(id, TIDY_AT + 99);
    await store.update(id, { schedule: cron('0 9 3 1 *') }, TIDY_AT + DAY, TIDY_AT + 99);
    await ran(id, TIDY_AT + 100);
    save();
    expect(report(['--before', '2026-12-10T22:06:00.100Z']).job('Precise')).toMatchObject({
      earlier: { seenAt: '2026-12-10T22:06:00.099Z', schedule: { expression: '0 9 2 1 *' } },
      firstRunAfter: { seenAt: '2026-12-10T22:06:00.100Z', schedule: { expression: '0 9 3 1 *' } },
    });
    expect(report(['--before', '2026-12-10T22:06:00.101Z']).job('Precise')).toMatchObject({
      earlier: { seenAt: '2026-12-10T22:06:00.100Z', schedule: { expression: '0 9 3 1 *' } }, firstRunAfter: null,
    });
  });

  it('refuses what it was not asked to read or cannot read exactly, leaving no copy', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const cutoff = ['--before', '2026-12-10T00:00:00Z'];
    const refused: [string[], RegExp][] = [
      [['--rlm-db', join(root, 'absent.db'), ...cutoff], /ENOENT/],
      [['--rlm-db', scratch, ...cutoff], /Not a plain database file/],
      [['--rlm-db', dbPath, '--fix', 'no-such-fix'], /no record of the fix "no-such-fix"/],
      [['--rlm-db', dbPath, '--fix', DATED_JOBS_TIDY_NAME, ...cutoff], /Usage:/],
      [['--rlm-db', dbPath], /Usage:/],
      [cutoff, /Usage:/],
      [['--rlm-db', dbPath, ...cutoff, '--write', 'yes'], /Usage:/],
      [['--rlm-db', dbPath, '--rlm-db', dbPath, ...cutoff], /Usage:/],
    ];
    // No zone, not ISO, a day that does not exist, and finer than the milliseconds run times are kept in.
    for (const time of ['2026-12-10T00:00:00', 'December 27 2026 00:00:00Z', '2026-02-30T00:00:00Z', '2026-12-10T00:00:00.1009Z']) {
      refused.push([['--rlm-db', dbPath, '--before', time], /--before needs an ISO time/]);
    }
    if (process.platform !== 'win32') {
      const link = join(root, 'linked.db');
      symlinkSync(dbPath, link);
      const logged = join(root, 'linked-log.db');
      copyFileSync(dbPath, logged);
      writeFileSync(join(root, 'unrelated'), 'not a log');
      symlinkSync(join(root, 'unrelated'), `${logged}-wal`);
      const twice = join(root, 'hard-linked.db');
      copyFileSync(dbPath, twice);
      linkSync(twice, join(root, 'second-name.db'));
      for (const file of [link, logged, twice]) refused.push([['--rlm-db', file, ...cutoff], /Not a plain database file/]);
      // A log that is there but cannot be read is not mistaken for one the app has just removed. Root reads anything.
      if (process.getuid!() !== 0) {
        const locked = join(root, 'locked-log.db');
        copyFileSync(dbPath, locked);
        writeFileSync(`${locked}-wal`, 'unreadable', { mode: 0o000 });
        refused.push([['--rlm-db', locked, ...cutoff], /locked-log\.db-wal/]);
      }
    }
    for (const [args, message] of refused) {
      const result = run(args);
      expect(result.status, args.join(' ')).toBe(1);
      expect(result.stderr).toMatch(message);
      expect(result.stdout).toBe('');
      expect(readdirSync(scratch), args.join(' ')).toEqual([]);
    }
  });

  it('retakes a copy the app rewrote, and gives up rather than report from a torn one', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const result = run(['--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'],
      { SPEC_MODE: 'rewrite', SPEC_SOURCE: dbPath }, ['--require', preload()]);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('The database or its log was rewritten during every copy attempt');
    expect(result.stderr.match(/^copied$/gm)).toHaveLength(3); // no log here: the database, three times
    expect(result.stdout).toBe('');
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('takes the copy again when the app quits and removes its log part way through', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const result = run(['--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'],
      { SPEC_MODE: 'close', SPEC_SOURCE: dbPath }, ['--require', preload()]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('closed');
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect((JSON.parse(result.stdout) as Report).jobs.map((entry) => entry.name)).toEqual(['Saved on quit']);
    expect(readdirSync(scratch)).toEqual([]);
  });

  /** The database and its log as a running app has them: the latest write only in the log. */
  function withLog(file: string, write: string): void {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    writeFileSync(join(root, 'app.db'), exportBytes());
    const app = new DatabaseSync(join(root, 'app.db'));
    try {
      app.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; ${write}`);
      copyFileSync(join(root, 'app.db'), file);
      copyFileSync(join(root, 'app.db-wal'), `${file}-wal`);
    } finally {
      app.close();
      rmSync(join(root, 'app.db'));
    }
  }

  // Each way leaves one sign: a new main file; a new log only; only the main file's change time, which no one can set;
  // or, for a log written in place, which a running app also does every second, only the log's header.
  it.each([
    ['both moved', 'both', 'Restored job'],
    ['only the log moved', 'log', null],
    ['both written in place', 'in-place', 'Restored job'],
    ['only the log written in place', 'log-in-place', null],
  ])('takes the copy again when a restore puts another database and log in place part way through: %s', async (_, how, name) => {
    const id = await job('Original job', '0 9 1 1 *');
    await ran(id, TIDY_AT);
    const restored = join(root, 'restored.db');
    // The same job under a name of the same length, whose log has a later schedule in its run record.
    db.prepare(`UPDATE automations SET name = 'Restored job'`).run();
    withLog(restored, `UPDATE automation_runs SET config_snapshot_json =
      json_set(config_snapshot_json, '$.schedule.expression', '0 9 2 1 *')`);
    db.prepare(`UPDATE automations SET name = 'Original job'`).run();
    withLog(dbPath, `UPDATE automations SET enabled = 1`);
    // A whole second, which a restore can set exactly.
    const second = new Date(Math.floor(Date.now() / 1000) * 1000);
    for (const file of [dbPath, restored]) utimesSync(file, second, second);
    for (const suffix of ['', '-wal']) expect(statSync(restored + suffix).size).toBe(statSync(dbPath + suffix).size);

    const result = run(['--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'],
      { SPEC_MODE: 'restore', SPEC_SOURCE: dbPath, SPEC_RESTORED: restored, SPEC_RESTORE: how }, ['--require', preload()]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('restored');
    expect(result.stderr.match(/^copied$/gm)).toHaveLength(4); // database, log, and both again
    // A log put over an untouched database leaves that mixture on disk, so the retaken copy shows it as it is.
    if (name !== null) {
      expect((JSON.parse(result.stdout) as Report).jobs).toMatchObject([
        { name, earlier: { schedule: { expression: '0 9 2 1 *' } } },
      ]);
    }
    expect(readdirSync(scratch)).toEqual([]);
  });

  // The verifier's case: the log's identity, header, size and modified time all stay, and only its bytes say it changed.
  it('takes the copy again when a restore writes into only the log just after it was copied', async () => {
    await job('Original job', '0 9 1 1 *');
    withLog(dbPath, `UPDATE automations SET name = 'Logged job'`);
    const result = run(['--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'],
      { SPEC_MODE: 'forget', SPEC_SOURCE: dbPath }, ['--require', preload()]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('forgotten');
    expect(result.stderr.match(/^copied$/gm)).toHaveLength(4); // database, log, and both again
    expect((JSON.parse(result.stdout) as Report).jobs.map((entry) => entry.name)).toEqual(['Original job']);
    expect(readdirSync(scratch)).toEqual([]);
  });

  // A running app writes into its log all the time, keeping its header and often its size: after SQLite starts the log
  // again, new frames go over older ones that SQLite no longer reads. That must not force a retake.
  it('keeps a copy whose log the app wrote into part way through', async () => {
    await job('Original job', '0 9 1 1 *');
    withLog(dbPath, `UPDATE automations SET name = 'One'; UPDATE automations SET name = 'Two';
      UPDATE automations SET name = 'Three'; PRAGMA wal_checkpoint; UPDATE automations SET name = 'Logged job'`);
    const result = run(['--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'],
      { SPEC_MODE: 'live', SPEC_SOURCE: dbPath }, ['--require', preload()]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('rewritten at the same size'); // the write went over bytes the copy has
    expect(result.stderr.match(/^copied$/gm)).toHaveLength(2); // database and log, once
    expect((JSON.parse(result.stdout) as Report).jobs.map((entry) => entry.name)).toEqual(['Logged job']);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('has removed its copy before it writes, so a reader that has gone leaves nothing behind', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const child = spawn(process.execPath, [scriptPath, '--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'],
      { env: env(), stdio: ['ignore', 'pipe', 'ignore'] });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.stdout!.destroy();
    await exited;
    expect(readdirSync(scratch)).toEqual([]);
  });

  // Finder's "Locked" box and the append-only flag: a clone keeps both, and either stops a file being removed.
  it.skipIf(process.platform !== 'darwin')('removes its copy of a locked database, and one a stopped run left', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const left = join(scratch, `aio-schedule-history-${spawnSync(process.execPath, ['-e', '']).pid}-Locked`);
    mkdirSync(left);
    writeFileSync(join(left, '.automation-schedule-history-copy'), '');
    try {
      expect(spawnSync('/usr/bin/chflags', ['uchg,uappnd', dbPath]).status).toBe(0);
      expect(spawnSync('/bin/cp', ['-c', dbPath, join(left, 'rlm.db')]).status).toBe(0);
      expect(report(['--before', '2027-01-01T00:00:00Z']).report.summary['jobs']).toBe(1);
      expect(readdirSync(scratch)).toEqual([]);
    } finally {
      spawnSync('/usr/bin/chflags', ['-R', 'nouchg,nouappnd', root]);
    }
  });

  // An app that opened the database before it was locked still makes a log, and removes it when it closes.
  it.skipIf(process.platform !== 'darwin')('retakes the copy of a locked database whose log goes part way through', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const app = new DatabaseSync(dbPath);
    app.exec('PRAGMA journal_mode = WAL');
    app.close();
    try {
      const result = run(['--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'],
        { SPEC_MODE: 'close', SPEC_SOURCE: dbPath, SPEC_LOCK: '1' }, ['--require', preload()]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain('closed');
      expect(existsSync(`${dbPath}-wal`)).toBe(false);
      expect((JSON.parse(result.stdout) as Report).jobs.map((entry) => entry.name)).toEqual(['Daily']);
      expect(readdirSync(scratch)).toEqual([]);
    } finally {
      spawnSync('/usr/bin/chflags', ['-R', 'nouchg,nouappnd', root]);
    }
  });

  /** Stores `content` the way macOS keeps a file it has compressed: zlib in the file's own attribute, under a flag. */
  function writeCompressed(file: string, content: Buffer): void {
    const header = Buffer.alloc(16);
    header.write('fpmc', 0, 'latin1');
    header.writeUInt32LE(3, 4);
    header.writeBigUInt64LE(BigInt(content.length), 8);
    writeFileSync(file, '');
    const attribute = Buffer.concat([header, deflateSync(content)]).toString('hex');
    expect(spawnSync('/usr/bin/xattr', ['-wx', 'com.apple.decmpfs', attribute, file]).status).toBe(0);
    expect(spawnSync('/usr/bin/chflags', ['compressed', file]).status).toBe(0);
    expect(readFileSync(file).equals(content)).toBe(true);
  }

  // A backup restored with compression: clearing every flag on a clone, not just the two that block removal, empties it.
  it.skipIf(process.platform !== 'darwin')('reads a compressed log whole', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const restored = join(root, 'restored');
    mkdirSync(restored);
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const app = new DatabaseSync(dbPath);
    try {
      app.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
        UPDATE automations SET name = 'Only in the log'`);
      copyFileSync(dbPath, join(restored, 'rlm.db'));
      writeCompressed(join(restored, 'rlm.db-wal'), readFileSync(`${dbPath}-wal`));
    } finally {
      app.close();
    }
    const result = run(['--rlm-db', join(restored, 'rlm.db'), '--before', '2027-01-01T00:00:00Z']);
    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as Report).jobs.map((entry) => entry.name)).toEqual(['Only in the log']);
    expect(readdirSync(scratch)).toEqual([]);
  });

  /** A run that has made its copy and then waits, so the test can end it. */
  async function holding(): Promise<{ child: ChildProcess; exited: Promise<number | null> }> {
    const child = spawn(process.execPath,
      ['--require', preload(), scriptPath, '--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'],
      { env: env({ SPEC_MODE: 'hold' }), stdio: ['ignore', 'ignore', 'pipe'] });
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
    let stderr = '';
    await new Promise<void>((resolve, reject) => {
      child.stderr!.on('data', (data: Buffer) => {
        stderr += data.toString();
        if (stderr.includes('holding')) resolve();
      });
      void exited.then((code) => reject(new Error(`ended with ${code} before holding the copy: ${stderr}`)));
    });
    return { child, exited };
  }
  const copies = () => readdirSync(scratch).filter((name) => existsSync(join(scratch, name, 'rlm.db')));

  // Windows ends a process on kill() without running its handlers; the next run's sweep covers that.
  it.skipIf(process.platform === 'win32')('removes its copy when it is told to stop', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const { child, exited } = await holding();
    try {
      expect(copies()).toHaveLength(1);
      child.kill('SIGTERM');
      expect(await exited).toBe(143);
      expect(readdirSync(scratch)).toEqual([]);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('removes the copy of a killed run, and no folder it did not make or whose run is alive', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const cutoff = ['--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'];
    const live = await holding();
    try {
      const [alive] = copies();
      const killed = await holding();
      killed.child.kill('SIGKILL');
      await killed.exited;
      expect(copies()).toHaveLength(2);

      // Somebody else's folder that happens to be named like a dead run's copy.
      const unrelated = `aio-schedule-history-${killed.child.pid}-Other1`;
      mkdirSync(join(scratch, unrelated));
      writeFileSync(join(scratch, unrelated, 'rlm.db'), 'not ours');
      const kept = [alive, unrelated];
      if (process.platform !== 'win32') {
        const link = `aio-schedule-history-${killed.child.pid}-LnK123`;
        symlinkSync(join(scratch, alive), join(scratch, link));
        kept.push(link);
      }
      expect(run(cutoff).status).toBe(0);
      expect(readdirSync(scratch).sort()).toEqual(kept.sort());
      expect(readFileSync(join(scratch, unrelated, 'rlm.db'), 'utf8')).toBe('not ours');
      expect(existsSync(join(scratch, alive, 'rlm.db'))).toBe(true);
    } finally {
      live.child.kill('SIGKILL');
      await live.exited;
    }
  });

  it('still reports when another run removes the same abandoned copy first', async () => {
    await job('Daily', '0 5 * * *');
    save();
    const killed = await holding();
    killed.child.kill('SIGKILL');
    await killed.exited;
    const [abandoned] = copies();
    const result = run(['--rlm-db', dbPath, '--before', '2027-01-01T00:00:00Z'],
      { SPEC_MODE: 'swept', SPEC_SWEPT: join(scratch, abandoned) }, ['--require', preload()]);
    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as Report).summary['jobs']).toBe(1);
    expect(readdirSync(scratch)).toEqual([]);
  });
});
