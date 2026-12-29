#!/usr/bin/env node
/**
 * automation-schedule-history.mjs: what each scheduled job's schedule was before a cutoff, and how it differs now.
 *
 * Every run record keeps the job's configuration as it was when the run was made, so it is a dated copy of the
 * schedule even after the job was changed. A one-off fix (such as the dated-job tidy) also stamps each job it changes
 * with the time it records for itself. Use this when the app log or a copy of the table from before a change is gone.
 *
 * Usage:
 *   node scripts/automation-schedule-history.mjs --rlm-db <rlm.db> (--fix <name> | --before <ISO time with zone>)
 *
 * Read-only: it opens only its own private copy of the database, and removes that copy when it ends. It reads job
 * names, schedules, the active and enabled flags and times. It never reads prompts, actions or run output.
 */
import { execFile, spawnSync } from 'node:child_process';
import { constants as fsConstants, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, lstat, open, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { constants as osConstants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

const USAGE = 'Usage: automation-schedule-history.mjs --rlm-db <rlm.db> (--fix <name> | --before <ISO time with zone>)';
const COPY_PREFIX = 'aio-schedule-history-';
const COPY_NAME = /^aio-schedule-history-(\d+)-[A-Za-z0-9]{6}$/;
/** Written into each copy folder before anything else. A folder without it is not ours to remove, whatever its name. */
const COPY_MARKER = '.automation-schedule-history-copy';
const COPY_ATTEMPTS = 3;
const REMOVE = { recursive: true, force: true, maxRetries: 3 };
/** Only the flags that stop a file being removed: clearing every flag would empty a clone of a compressed file. */
const UNBLOCK_REMOVAL = 'nouchg,nouappnd';
/** Run times are whole milliseconds, so a finer time would be cut down to one that some runs are wrongly before. */
const CUTOFF_TIME = z.iso.datetime({ offset: true }).refine((time) => !/\.\d{4}/.test(time));
const LIMITS = [
  'A job deleted since the cutoff is not listed: its run records were deleted with it.',
  'A job with no run before the cutoff has no earlier schedule here.',
  'An earlier schedule is as of that run, and a difference does not say who made it.',
  'lastChangedByFix says the fix wrote the job last. An edit between that run and the fix shows as a difference too.',
  'Run records do not keep the active or enabled flags.',
];

function parseArgs(argv) {
  const flags = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const [name, value] = [argv[index], argv[index + 1]];
    if (!['--rlm-db', '--fix', '--before'].includes(name) || !value || flags.has(name)) throw new Error(USAGE);
    flags.set(name, value);
  }
  if (!flags.has('--rlm-db') || flags.has('--fix') === flags.has('--before')) throw new Error(USAGE);
  const before = flags.get('--before');
  if (before !== undefined && !CUTOFF_TIME.safeParse(before).success) {
    throw new Error('--before needs an ISO time with seconds and at most milliseconds, ending in Z or an offset '
      + `(2026-12-10T22:06:00Z), not: ${before}`);
  }
  return { source: flags.get('--rlm-db'), fix: flags.get('--fix') ?? null, beforeMs: before ? Date.parse(before) : null };
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

function unlessMissing(error) {
  if (error.code !== 'ENOENT') throw error;
  return null;
}

/** The marker goes after the database, so a removal cut short leaves a folder the next run still knows as its own. */
function removeCopy(dir) {
  // A run stopped between a clone and clearing its flags leaves a locked file, and a locked file cannot be removed.
  if (process.platform === 'darwin') spawnSync('/usr/bin/chflags', ['-R', UNBLOCK_REMOVAL, dir]);
  for (const path of [join(dir, 'rlm.db'), join(dir, 'rlm.db-wal'), dir]) rmSync(path, REMOVE);
}

/** A killed run cannot remove its copy, which holds the whole database, so the next run does. */
async function removeAbandonedCopies(root) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const owner = COPY_NAME.exec(entry.name);
    if (!owner || !entry.isDirectory() || isRunning(Number(owner[1]))) continue;
    const path = join(root, entry.name);
    // Another run's cleanup can remove the folder at any point after the listing.
    if (process.getuid && (await lstat(path).catch(unlessMissing))?.uid !== process.getuid()) continue;
    if (!existsSync(join(path, COPY_MARKER))) continue;
    removeCopy(path);
  }
}

/**
 * An APFS clone on macOS (Node cannot ask for one there); a reflink or plain copy elsewhere. A clone keeps the source's
 * file flags, and Finder's "Locked" or an append-only flag would stop a retaken copy replacing it, so both are cleared.
 */
async function cloneFile(from, to, signal) {
  if (process.platform !== 'darwin') return copyFile(from, to, fsConstants.COPYFILE_FICLONE);
  await execFileAsync('/bin/cp', ['-c', from, to], { signal });
  const unlocked = spawnSync('/usr/bin/chflags', [UNBLOCK_REMOVAL, to], { encoding: 'utf8' });
  if (unlocked.status !== 0) throw new Error(`Could not unlock the copy ${to}: ${unlocked.stderr || unlocked.error}`);
}

/** Refuses a symbolic or hard link: either can put a file that is not the database's own where it is expected. */
async function plainFile(path) {
  const stats = await lstat(path, { bigint: true });
  if (!stats.isFile() || stats.nlink !== 1n) throw new Error(`Not a plain database file: ${path}`);
  return stats;
}

/** The same file, not another one put in its place (a restore can keep the size and modified time). */
const sameFile = (a, b) => a !== null && b !== null && a.dev === b.dev && a.ino === b.ino;
/** Not written to either: the change time cannot be set back, so a write that restores the modified time still shows. */
const unchanged = (a, b) => sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/** Up to `length` bytes from the start of a file. */
async function readStart(path, length) {
  const handle = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

const LOG_HEADER = 32;
const FRAME_HEADER = 24;

/** SQLite's running checksum over 32-bit words, in the byte order the log's magic number names. */
function checksum(bytes, start, end, [first, second], bigEndian) {
  const word = (at) => (bigEndian ? bytes.readUInt32BE(at) : bytes.readUInt32LE(at));
  for (let at = start; at < end; at += 8) {
    first = (first + word(at) + second) >>> 0;
    second = (second + word(at + 4) + first) >>> 0;
  }
  return [first, second];
}

/**
 * How much of a log SQLite reads: its header, then every frame up to the last commit in the unbroken run of frames
 * that carry the header's salt and a matching checksum. A log SQLite cannot use counts as its header alone. Frames
 * after that length (a write not yet committed, or older frames left after SQLite started the log again) are ignored,
 * and a running app writes over them all the time; it never writes over one before that length without a new header.
 */
function usedLength(log) {
  if (log.length < LOG_HEADER) return log.length;
  const magic = log.readUInt32BE(0);
  const pageSize = log.readUInt32BE(8);
  const bigEndian = (magic & 1) === 1;
  const headerSums = checksum(log, 0, 24, [0, 0], bigEndian);
  if ((magic & ~1) >>> 0 !== 0x377f0682 || log.readUInt32BE(4) !== 3007000 || pageSize < 512 || pageSize > 65536
    || (pageSize & (pageSize - 1)) !== 0 || headerSums[0] !== log.readUInt32BE(24) || headerSums[1] !== log.readUInt32BE(28)) {
    return LOG_HEADER;
  }
  let sums = headerSums;
  let used = LOG_HEADER;
  const frameSize = FRAME_HEADER + pageSize;
  for (let at = LOG_HEADER; at + frameSize <= log.length; at += frameSize) {
    if (log.readUInt32BE(at) === 0 || !log.subarray(at + 8, at + 16).equals(log.subarray(16, 24))) break;
    sums = checksum(log, at + FRAME_HEADER, at + frameSize, checksum(log, at, at + 8, sums, bigEndian), bigEndian);
    if (sums[0] !== log.readUInt32BE(at + 16) || sums[1] !== log.readUInt32BE(at + 20)) break;
    if (log.readUInt32BE(at + 4) !== 0) used = at + frameSize;
  }
  return used;
}

/**
 * Copies the database and its write-ahead log into `dir`. The two halves must come from one database at one moment:
 * a running app rewrites the main file when it checkpoints, a quitting one removes the log, and a restore puts other
 * files in their place or writes into them. So the copy is retaken until the main file was not written to around it
 * and the log, if there was one, was the same file before and after, with the same header before, and still held
 * every byte of the copy that SQLite reads afterwards. A running app keeps writing into its log in place, often at the
 * same size, so the log's times and size say nothing; it writes only past what SQLite reads, or under a new header.
 */
async function copyDatabase(source, dir, signal) {
  const target = join(dir, 'rlm.db');
  const log = `${source}-wal`;
  let logError;
  for (let attempt = 0; attempt < COPY_ATTEMPTS; attempt++) {
    await rm(target, { force: true });
    await rm(`${target}-wal`, { force: true });
    const before = await plainFile(source);
    const logBefore = await plainFile(log).catch(unlessMissing);
    const headerBefore = logBefore && (await readStart(log, LOG_HEADER).catch(unlessMissing));
    await cloneFile(source, target, signal);
    logError = null;
    if (logBefore !== null) await cloneFile(log, `${target}-wal`, signal).catch((error) => (logError = error));
    const after = await plainFile(source);
    const logAfter = await plainFile(log).catch(unlessMissing);
    if (logError || !unchanged(before, after)) continue;
    // A log made after the main file was copied holds only later writes, so the main file alone is still whole.
    if (logBefore === null) return target;
    if (!sameFile(logBefore, logAfter) || headerBefore === null) continue;
    const copied = await readFile(`${target}-wal`);
    const used = copied.subarray(0, usedLength(copied));
    const still = await readStart(log, used.length).catch(unlessMissing);
    if (headerBefore.equals(copied.subarray(0, LOG_HEADER)) && still?.equals(used)) return target;
  }
  // A log that cannot be read stops the first attempt, and one that cannot be copied fails every attempt; both are
  // reported as they are.
  throw logError ?? new Error('The database or its log was rewritten during every copy attempt. Run this again.');
}

const iso = (ms) => new Date(ms).toISOString();

function readable(schedule) {
  return schedule.type === 'cron'
    ? { type: 'cron', expression: schedule.expression, timezone: schedule.timezone,
        ...(schedule.endsAt === undefined ? {} : { endsAt: iso(schedule.endsAt) }) }
    : { type: schedule.type, runAt: iso(schedule.runAt), timezone: schedule.timezone };
}

function differences(earlier, now) {
  if (earlier.type !== now.type) return [now.type === 'oneTime' ? 'made-one-time' : 'made-repeating'];
  const changes = [];
  if (earlier.expression !== now.expression || earlier.runAt !== now.runAt || earlier.timezone !== now.timezone) {
    changes.push('timing-changed');
  }
  if (earlier.endsAt !== now.endsAt) {
    changes.push(earlier.endsAt === undefined ? 'end-date-added' : now.endsAt === undefined ? 'end-date-removed' : 'end-date-changed');
  }
  return changes;
}

function buildReport(db, { fix, beforeMs }) {
  let cutoff = beforeMs;
  if (fix !== null) {
    const row = db.prepare('SELECT applied_at FROM automation_one_off_fixes WHERE name = ?').get(fix);
    if (!row) throw new Error(`This database has no record of the fix "${fix}"`);
    cutoff = row.applied_at;
  }
  // First attempts only: a retry copies the schedule of the run it retries, which can be older than the job's own.
  const runSchedule = (when, order) => db.prepare(`SELECT created_at AS seenAt,
      json_extract(config_snapshot_json, '$.schedule') AS schedule FROM automation_runs
    WHERE automation_id = ? AND attempt = 1 AND config_snapshot_json IS NOT NULL AND created_at ${when} ?
    ORDER BY created_at ${order}, rowid ${order} LIMIT 1`);
  const lastBefore = runSchedule('<', 'DESC');
  const firstAfter = runSchedule('>=', 'ASC');
  const seen = (row) => (row ? { seenAt: iso(row.seenAt), schedule: readable(JSON.parse(row.schedule)) } : null);

  const all = db.prepare(`SELECT id, name, enabled, active, schedule_json, created_at, updated_at
    FROM automations ORDER BY name, created_at`).all();
  const jobs = all.filter((job) => job.created_at < cutoff).map((job) => {
    const current = JSON.parse(job.schedule_json);
    const earlierRow = lastBefore.get(job.id, cutoff);
    return {
      name: job.name,
      active: job.active === 1,
      enabled: job.enabled === 1,
      now: readable(current),
      earlier: seen(earlierRow),
      changes: earlierRow ? differences(JSON.parse(earlierRow.schedule), current) : null,
      firstRunAfter: seen(firstAfter.get(job.id, cutoff)),
      ...(fix === null ? {} : { lastChangedByFix: job.updated_at === cutoff }),
    };
  });
  const oldest = db.prepare('SELECT MIN(created_at) AS at FROM automation_runs').get().at;
  return {
    cutoff: { at: iso(cutoff), fix },
    oldestRunRecord: oldest === null ? null : iso(oldest),
    summary: {
      jobs: jobs.length,
      createdSinceCutoff: all.length - jobs.length,
      withEarlierSchedule: jobs.filter((job) => job.earlier).length,
      changed: jobs.filter((job) => job.changes?.length).length,
      noEarlierRun: jobs.filter((job) => !job.earlier).length,
      ...(fix === null ? {} : { lastChangedByFix: jobs.filter((job) => job.lastChangedByFix).length }),
    },
    limits: LIMITS,
    jobs,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const copying = new AbortController();
  let dir = null;
  // Listening before the folder exists: a stop with no listener would leave the folder behind.
  const stop = (name) => {
    copying.abort();
    if (dir !== null) removeCopy(dir);
    process.exit(128 + osConstants.signals[name]);
  };
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, stop);
  await removeAbandonedCopies(tmpdir());
  // Made and marked with nothing in between, so no stop can leave a folder that a later run would not know as its own.
  dir = mkdtempSync(join(tmpdir(), `${COPY_PREFIX}${process.pid}-`));
  let report;
  try {
    writeFileSync(join(dir, COPY_MARKER), '');
    const copy = await copyDatabase(options.source, dir, copying.signal);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(copy);
    try {
      db.exec('PRAGMA query_only = ON');
      report = buildReport(db, options);
    } finally {
      db.close();
    }
  } finally {
    removeCopy(dir);
  }
  // Written only once the copy is gone: a reader that has stopped reading ends the process here.
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
