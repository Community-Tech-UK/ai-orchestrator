#!/usr/bin/env node
/**
 * repo-map-trial-report.mjs — the counter for the repository map on/off trial (December plan 11, step 6).
 *
 * Fresh sessions are split into two arms by the last character of their instance id (`memory/repo-map-trial.ts`).
 * Both arms are built the map; only the 'on' arm is given it. Each fresh session writes one `repo-map-arm` event to
 * `<userdata>/session-policy/*.jsonl` listing the files the map names. This report finds each Claude session's
 * transcript and measures what share of the session's first ten distinct file reads the map listed.
 *
 *   npm run audit:repo-map [-- --userdata <dir>] [--policy-dir <dir>] [--projects <dir>] [--now <date>]
 *
 * The first line is `Verdict: <one of five>`:
 *   not yet due        no event yet, or today is before the due day (first event's day + 14)
 *   helps              due, at least 100 sessions in each arm, and the 'on' average at least 5 points above 'off'
 *   no difference      due, at least 100 in each arm, and not that
 *   not enough sessions  due, fewer than 100 in an arm, and today is before the end day
 *   not measurable     due, fewer than 100 in an arm, and the end day has passed
 * The end day is the `trialEndsAt` the events carry. Read-only: nothing is written or changed.
 */

import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listTranscripts, transcriptProjectsDirs } from './lib/claude-transcripts.mjs';

const DAY_MS = 86_400_000;
export const MIN_SESSIONS_PER_ARM = 100;
export const MIN_READS = 3;
export const FIRST_READS = 10;
export const DUE_AFTER_DAYS = 14;
export const HELPS_BY_POINTS = 5;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const dayStart = (ms) => Math.floor(ms / DAY_MS) * DAY_MS;
const dayText = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The `repo-map-arm` events in a policy directory, oldest first, one per session. */
export function readArmEvents(policyDir) {
  const events = [];
  if (!policyDir || !existsSync(policyDir)) return events;
  for (const name of readdirSync(policyDir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort()) {
    for (const line of readFileSync(join(policyDir, name), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        const at = typeof row?.at === 'number' ? row.at : Date.parse(row?.at);
        if (row?.event === 'repo-map-arm' && Number.isFinite(at) && typeof row.sessionId === 'string'
          && (row.arm === 'on' || row.arm === 'off') && Array.isArray(row.paths)) {
          events.push({ ...row, at });
        }
      } catch {
        /* partial append */
      }
    }
  }
  events.sort((a, b) => a.at - b.at);
  const seen = new Set();
  return events.filter((event) => !seen.has(event.sessionId) && seen.add(event.sessionId));
}

/** The `file_path` of each `Read` tool call in a Claude transcript, in order. */
export async function readFilePaths(path) {
  const paths = [];
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.includes('"Read"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const content = row?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'tool_use' && block.name === 'Read' && typeof block.input?.file_path === 'string') {
        paths.push(block.input.file_path);
      }
    }
  }
  return paths;
}

/** The share (0 to 1) of a session's first ten distinct reads that the map listed, or null with fewer than three reads. */
export function listedShare(reads, listed) {
  const first = [...new Set(reads.map((p) => p.replace(/\\/g, '/')))].slice(0, FIRST_READS);
  if (first.length < MIN_READS) return null;
  const hit = first.filter((read) => listed.some((p) => read.endsWith(`/${p.replace(/\\/g, '/')}`))).length;
  return hit / first.length;
}

const average = (values) => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);

/** The verdict from the arms' session shares and the three dates (milliseconds, UTC day starts). */
export function decideVerdict({ firstDay, dueDay, endDay, now, on, off }) {
  if (firstDay === null || now < dueDay) return 'not yet due';
  if (on.length >= MIN_SESSIONS_PER_ARM && off.length >= MIN_SESSIONS_PER_ARM) {
    return (average(on) - average(off)) * 100 >= HELPS_BY_POINTS ? 'helps' : 'no difference';
  }
  return now < endDay ? 'not enough sessions' : 'not measurable';
}

export async function buildReport({ userData, policyDir, projectsDir, now }) {
  const events = readArmEvents(policyDir);
  const firstDay = events.length > 0 ? dayStart(events[0].at) : null;
  const dueDay = firstDay === null ? null : firstDay + DUE_AFTER_DAYS * DAY_MS;
  const endMs = events.length > 0 ? Date.parse(events[0].trialEndsAt) : NaN;
  const endDay = Number.isFinite(endMs) ? dayStart(endMs) : null;

  const transcripts = new Map();
  for (const dir of transcriptProjectsDirs(userData, projectsDir)) {
    for (const t of listTranscripts(dir)) if (t.kind === 'main' && !transcripts.has(t.sessionId)) transcripts.set(t.sessionId, t.path);
  }
  const shares = { on: [], off: [] };
  for (const event of events) {
    if (event.provider !== 'claude') continue;
    const path = transcripts.get(event.sessionId);
    if (!path) continue;
    const share = listedShare(await readFilePaths(path), event.paths);
    if (share !== null) shares[event.arm].push(share);
  }

  const verdict = decideVerdict({ firstDay, dueDay, endDay, now, ...shares });
  const arm = (name) => {
    const mean = average(shares[name]);
    const text = mean === null ? 'no average yet' : `average ${(mean * 100).toFixed(1)}% of the first ten file reads listed`;
    return `Arm ${name}: ${shares[name].length} sessions, ${text}`;
  };
  return [
    `Verdict: ${verdict}`,
    `First event: ${firstDay === null ? 'none yet' : dayText(firstDay)}`,
    `Due day: ${dueDay === null ? 'none yet' : dayText(dueDay)}`,
    `End day: ${endDay === null ? 'none yet' : dayText(endDay)}`,
    arm('on'),
    arm('off'),
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const userData = arg('userdata', join(homedir(), 'Library', 'Application Support', 'harness'));
  const nowArg = arg('now', null);
  const now = nowArg ? Date.parse(nowArg) : Date.now();
  if (!Number.isFinite(now)) {
    console.error(`--now ${nowArg} is not a date`);
    process.exit(2);
  }
  console.log(await buildReport({
    userData,
    policyDir: arg('policy-dir', join(userData, 'session-policy')),
    projectsDir: arg('projects', null),
    now,
  }));
}
