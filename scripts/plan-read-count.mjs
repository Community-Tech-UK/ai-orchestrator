#!/usr/bin/env node
/**
 * How much of a plan does a step job read? (December upkeep plan, Step 1; list item M3.)
 *
 * Read-only. A plan too big for one job runs one job per step, and a step worker is told to read the plan's Status and
 * its own step only. Nothing has measured whether it does. This reads Claude's own session records, picks out the step
 * jobs by the words the queue puts in a step worker's first instruction, and counts how often they read a `_plan.md`
 * file whole (no line range), by range, or were refused. Counts only: no path, id or record text is ever printed.
 *
 * Usage:
 *   npm run audit:plan-reads -- --since YYYY-MM-DD [--userdata <dir>] [--projects <dir>]
 */

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecent, listTranscripts, transcriptProjectsDirs } from './lib/claude-transcripts.mjs';

/** The words a step worker's first instruction holds (`plan-queue-prompts.ts`); no other session has them. */
const STEP_JOB_WORDS = 'so it runs as one job per step';
const PLAN_FILE = /_plan\.md$/;
const MIN_STEP_JOBS = 10;
const WHOLE_READ_SHARE = 0.25;

/** `not-enough-data` under 10 step jobs; `reads-whole-plan` when a quarter or more of them read a plan whole. */
export function planReadVerdict(stepJobs, withWholeRead) {
  if (stepJobs < MIN_STEP_JOBS) return 'not-enough-data';
  return withWholeRead / stepJobs >= WHOLE_READ_SHARE ? 'reads-whole-plan' : 'reads-by-range';
}

/** The text of a tool result, whether it is a string or an array of `{ text }` parts. */
function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
}

/** True when a user entry's own text (not a tool result) holds the step-job words. */
function holdsStepJobWords(entry) {
  const content = entry?.message?.content;
  if (typeof content === 'string') return content.includes(STEP_JOB_WORDS);
  if (!Array.isArray(content)) return false;
  return content.some((part) => part?.type === 'text' && typeof part.text === 'string' && part.text.includes(STEP_JOB_WORDS));
}

/**
 * One session record: whether it is a step job, and its plan reads (`whole`, `byRange`, `refused`), the characters those
 * reads returned, and whether it edited a plan.
 */
export async function countPlanReads(path) {
  const out = { isStepJob: false, whole: 0, byRange: 0, refused: 0, chars: 0, edited: false };
  const seenToolIds = new Set();
  const reads = new Map();
  const reader = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of reader) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.type === 'user' && holdsStepJobWords(entry)) out.isStepJob = true;
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'tool_use') {
        if (typeof block.id === 'string') {
          if (seenToolIds.has(block.id)) continue;
          seenToolIds.add(block.id);
        }
        const file = block.input?.file_path;
        if (typeof file !== 'string' || !PLAN_FILE.test(file)) continue;
        if (block.name === 'Read') {
          const read = { byRange: block.input.offset !== undefined || block.input.limit !== undefined, refused: false, chars: 0 };
          reads.set(typeof block.id === 'string' ? block.id : Symbol('read'), read);
        } else if (block.name === 'Edit' || block.name === 'Write' || block.name === 'MultiEdit') {
          out.edited = true;
        }
      } else if (block?.type === 'tool_result' && reads.has(block.tool_use_id)) {
        const read = reads.get(block.tool_use_id);
        if (block.is_error === true) read.refused = true;
        else read.chars = resultText(block.content).length;
      }
    }
  }
  for (const read of reads.values()) {
    if (read.refused) out.refused += 1;
    else if (read.byRange) out.byRange += 1;
    else out.whole += 1;
    out.chars += read.chars;
  }
  return out;
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function arg(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : null;
}

async function main(argv) {
  const since = arg(argv, 'since');
  const sinceMs = since ? Date.parse(since) : Number.NaN;
  if (!Number.isFinite(sinceMs)) {
    console.error('Give --since YYYY-MM-DD, the first day to count.');
    process.exitCode = 1;
    return;
  }
  const userData = arg(argv, 'userdata') ?? join(homedir(), 'Library', 'Application Support', 'harness');
  let records = 0;
  const stepJobs = [];
  for (const dir of transcriptProjectsDirs(userData, arg(argv, 'projects'))) {
    for (const transcript of listTranscripts(dir)) {
      if (transcript.kind !== 'main' || !isRecent(transcript.path, sinceMs)) continue;
      let counted;
      try {
        counted = await countPlanReads(transcript.path);
      } catch {
        continue;
      }
      records += 1;
      if (counted.isStepJob) stepJobs.push(counted);
    }
  }
  const withWhole = stepJobs.filter((job) => job.whole > 0);
  const percent = stepJobs.length ? Math.round((100 * withWhole.length) / stepJobs.length) : 0;
  const chars = stepJobs.map((job) => job.chars);
  const sum = (key) => stepJobs.reduce((total, job) => total + job[key], 0);
  console.log(`Session records read: ${records} (step jobs: ${stepJobs.length})`);
  console.log(`Step jobs with a whole plan read: ${withWhole.length} of ${stepJobs.length} (${percent}%)`);
  console.log(`Plan reads in step jobs: ${sum('whole')} whole, ${sum('byRange')} by range, ${sum('refused')} refused`);
  console.log(`Characters of plan text returned per step job: median ${median(chars)}, largest ${Math.max(0, ...chars)}`);
  console.log(`Step jobs with a whole plan read that also edited a plan: ${withWhole.filter((job) => job.edited).length} of ${withWhole.length}`);
  console.log('Other providers: not counted');
  console.log(`Verdict: ${planReadVerdict(stepJobs.length, withWhole.length)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
