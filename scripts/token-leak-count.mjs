#!/usr/bin/env node
/**
 * Token-leak counter (December plan 12, list item S9).
 *
 * Read-only. Four modes, each ending in one verdict line from a written rule:
 *   repeat-reads  files read twice in one stretch of a transcript
 *   skill-list    attachments (the skill list) sent again after a shortening
 *   first-request the first request of a session missing the cheap re-read
 *   tool-output   how much of all input tokens is command and file output
 *
 * Reads Claude transcripts (scripts/lib/claude-transcripts.mjs) and Harness's
 * cost-attribution rows. It prints counts only: never message text, file paths
 * or ids. Usage:
 *
 *   node scripts/token-leak-count.mjs <mode> --since YYYY-MM-DD [--until YYYY-MM-DD]
 *     [--userdata <dir>] [--projects <dir>] [--cost-dir <dir>] [--json]
 *
 * Rules (the plan's, in one place):
 *   - Input tokens of a request = input_tokens + cache_read + cache_creation.
 *     Tokens from text = characters / 4 ("modelled").
 *   - Usage is counted once per `message.id` (the first entry with that id);
 *     `tool_use` blocks are taken from every assistant entry and counted once
 *     per block id, because a streamed reply repeats one `message.id` with
 *     different content blocks.
 *   - A tool result or attachment is re-read by every later request in the same
 *     transcript up to the next `compact_boundary`.
 *   - "Material" is 3% of input tokens, the audit rules' noise floor.
 */

import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecent, listTranscripts, parseTranscript, transcriptProjectsDirs } from './lib/claude-transcripts.mjs';

export const MODES = ['repeat-reads', 'skill-list', 'first-request', 'tool-output'];

/** Every threshold, named once. */
export const RULES = {
  /** Claude removed the "file unchanged" stub for repeat reads in this version. */
  minVersion: [2, 1, 317],
  minReadCalls: 200,
  /** Percent of input tokens that makes a count material. */
  materialPercent: 3,
  defaultReadLimit: 2000,
  charsPerToken: 4,
  minWarmFirstTurns: 30,
  /** Percent of warm-peer first turns missing the cache that is a problem. */
  firstRequestPercent: 25,
  warmPeerWindowMs: 5 * 60 * 1000,
  /** Percent of a provider's later turns reading nothing that marks "no cache reads". */
  noCacheReadsPercent: 95,
  compressionGain: 0.3,
};

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SAFE_LABEL = /^[A-Za-z0-9_.:-]{1,60}$/;

// ── small helpers ───────────────────────────────────────────────────────────

const isRecord = (value) => value && typeof value === 'object' && !Array.isArray(value);
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
/** Labels are printed, so only short enum-like strings pass; anything else is "other". */
const safeLabel = (value) => (typeof value === 'string' && SAFE_LABEL.test(value) ? value : 'other');
const pct = (n, d) => (d > 0 ? `${((100 * n) / d).toFixed(2)}%` : 'n/a');
const tokens = (chars) => chars / RULES.charsPerToken;
/** `n / d >= percent / 100` in integer-safe form (no float division at the boundary). */
const shareAtLeast = (n, d, percent) => d > 0 && n * 100 >= d * percent;

export function parseVersion(value) {
  const match = typeof value === 'string' ? /^(\d+)\.(\d+)\.(\d+)/.exec(value) : null;
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** 'none' (no version), 'unreadable', 'old' (before 2.1.317) or 'ok'. */
export function versionStatus(value) {
  if (value === undefined || value === null || value === '') return 'none';
  const parsed = parseVersion(value);
  if (!parsed) return 'unreadable';
  for (let i = 0; i < 3; i += 1) {
    if (parsed[i] !== RULES.minVersion[i]) return parsed[i] > RULES.minVersion[i] ? 'ok' : 'old';
  }
  return 'ok';
}

function resultChars(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((sum, part) => sum + (typeof part?.text === 'string' ? part.text.length : 0), 0);
}

function attachmentChars(attachment) {
  if (typeof attachment.content === 'string') return attachment.content.length;
  try {
    return JSON.stringify(attachment).length;
  } catch {
    return 0;
  }
}

// ── transcript reading ──────────────────────────────────────────────────────

/**
 * One pass over one transcript. Returns ordered events (no message text, only
 * sizes and structural fields) and the read coverage:
 *   req  { w, v, input }                first entry of each message.id with usage
 *   use  { w, v, id, name, file, offset, limit }   tool_use, once per block id
 *   res  { w, id, chars, err }          tool_result, once per tool_use_id
 *   cmp  { w }                          compact_boundary
 *   att  { w, type, chars }             type 'attachment' entry
 * `w` is true when the entry's own timestamp is inside [sinceMs, untilMs).
 * Events outside the window still sit in the list: coverage state (earlier
 * reads, compaction epochs) needs them, counts do not.
 */
export async function readTranscriptEvents(path, { sinceMs, untilMs }) {
  const events = [];
  const coverage = { lines: 0, unparsable: 0, synthetic: 0, noTimestamp: 0, outsideWindow: 0 };
  const seenMessageIds = new Set();
  const seenUses = new Set();
  const seenResults = new Set();
  const reader = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of reader) {
    if (!line.trim()) continue;
    coverage.lines += 1;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      coverage.unparsable += 1;
      continue;
    }
    if (!isRecord(entry)) {
      coverage.unparsable += 1;
      continue;
    }
    const message = isRecord(entry.message) ? entry.message : null;
    const isCompact = entry.type === 'system' && entry.subtype === 'compact_boundary';
    const isAttachment = entry.type === 'attachment';
    if (!isCompact && !isAttachment && !message) continue;
    if (message?.model === '<synthetic>') {
      coverage.synthetic += 1;
      continue;
    }
    const at = Date.parse(entry.timestamp ?? '');
    const w = Number.isFinite(at) && at >= sinceMs && at < untilMs;
    if (!Number.isFinite(at)) coverage.noTimestamp += 1;
    else if (!w) coverage.outsideWindow += 1;

    if (isCompact) {
      events.push({ k: 'cmp', w });
      continue;
    }
    if (isAttachment) {
      const attachment = isRecord(entry.attachment) ? entry.attachment : null;
      if (attachment) events.push({ k: 'att', w, type: safeLabel(attachment.type), chars: attachmentChars(attachment) });
      continue;
    }
    const content = Array.isArray(message.content) ? message.content : [];
    if (entry.type === 'assistant' || message.role === 'assistant') {
      const messageId = message.id;
      const firstOfMessage = !(typeof messageId === 'string' && messageId && seenMessageIds.has(messageId));
      if (typeof messageId === 'string' && messageId) seenMessageIds.add(messageId);
      const usage = isRecord(message.usage) ? message.usage : null;
      if (firstOfMessage && usage) {
        events.push({
          k: 'req', w, v: entry.version,
          input: finite(usage.input_tokens) + finite(usage.cache_read_input_tokens) + finite(usage.cache_creation_input_tokens),
        });
      }
      for (const block of content) {
        if (block?.type !== 'tool_use' || typeof block.id !== 'string' || !block.id || seenUses.has(block.id)) continue;
        seenUses.add(block.id);
        const input = isRecord(block.input) ? block.input : {};
        const file = typeof input.file_path === 'string' ? input.file_path
          : typeof input.notebook_path === 'string' ? input.notebook_path : null;
        events.push({
          k: 'use', w, v: entry.version, id: block.id,
          name: block.name === 'Bash' || block.name === 'Read' || EDIT_TOOLS.has(block.name) ? block.name : 'other',
          file,
          offset: typeof input.offset === 'number' && Number.isFinite(input.offset) ? input.offset : null,
          limit: typeof input.limit === 'number' && Number.isFinite(input.limit) ? input.limit : null,
        });
      }
    } else {
      for (const block of content) {
        if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string' || seenResults.has(block.tool_use_id)) continue;
        seenResults.add(block.tool_use_id);
        events.push({ k: 'res', w, id: block.tool_use_id, chars: resultChars(block.content), err: block.is_error === true });
      }
    }
  }
  return { events, coverage };
}

/**
 * For each event, how many requests matching `isCounted` come after it in the
 * same stretch (up to the next `compact_boundary`). A backward sweep.
 */
export function laterRequestCounts(events, isCounted) {
  const later = new Array(events.length).fill(0);
  let running = 0;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    later[i] = running;
    if (event.k === 'cmp') running = 0;
    else if (event.k === 'req' && isCounted(event)) running += 1;
  }
  return later;
}

function emptyCoverage() {
  return {
    files: 0, filesStale: 0, filesDuplicate: 0, filesUnreadable: 0, main: 0, subagent: 0,
    lines: 0, unparsable: 0, synthetic: 0, noTimestamp: 0, outsideWindow: 0,
  };
}

/** Streams every transcript in the window through `visit(events, kind)`; nothing is kept. */
async function scanTranscripts(opts, visit) {
  const coverage = emptyCoverage();
  const seen = new Set();
  for (const root of transcriptProjectsDirs(opts.userData, opts.projects)) {
    for (const transcript of listTranscripts(root)) {
      const key = `${transcript.kind}:${transcript.sessionId}:${basename(transcript.path)}`;
      if (seen.has(key)) {
        coverage.filesDuplicate += 1;
        continue;
      }
      seen.add(key);
      if (!isRecent(transcript.path, opts.sinceMs)) {
        coverage.filesStale += 1;
        continue;
      }
      let parsed;
      try {
        parsed = await readTranscriptEvents(transcript.path, opts);
      } catch {
        coverage.filesUnreadable += 1;
        continue;
      }
      coverage.files += 1;
      coverage[transcript.kind === 'main' ? 'main' : 'subagent'] += 1;
      for (const name of ['lines', 'unparsable', 'synthetic', 'noTimestamp', 'outsideWindow']) coverage[name] += parsed.coverage[name];
      visit(parsed.events, transcript.kind);
    }
  }
  return coverage;
}

function transcriptCoverageLines(c, extra = []) {
  return [
    `Transcript files read: ${c.files} (${c.main} main, ${c.subagent} helper); skipped: ${c.filesStale} not modified since the start date, ${c.filesDuplicate} duplicate, ${c.filesUnreadable} unreadable${c.files === 0 ? ' - read nothing' : ''}.`,
    `Lines read: ${c.lines}; did not parse: ${c.unparsable}.`,
    `Entries excluded: ${c.synthetic} synthetic, ${c.noTimestamp} with no timestamp, ${c.outsideWindow} outside the dates${extra.length ? `; ${extra.join('; ')}` : ''}.`,
  ];
}

// ── verdicts (pure) ─────────────────────────────────────────────────────────

export function repeatReadsVerdict({ readCalls, repeatTokens, inputTokens, versionsSeen = true }) {
  if (readCalls < RULES.minReadCalls) {
    return {
      value: 'not-enough-data',
      reason: versionsSeen
        ? `${readCalls} Read calls counted; ${RULES.minReadCalls} are needed`
        : 'version not visible in transcripts, so no Read call could be counted',
    };
  }
  if (!(inputTokens > 0)) return { value: 'not-enough-data', reason: 'no request with usage was counted' };
  if (shareAtLeast(repeatTokens, inputTokens, RULES.materialPercent)) {
    return { value: 'follow-up-plan', reason: `repeat reads are ${pct(repeatTokens, inputTokens)} of input tokens (${RULES.materialPercent}% or more)` };
  }
  return { value: 'build-nothing', reason: `repeat reads are ${pct(repeatTokens, inputTokens)} of input tokens (under ${RULES.materialPercent}%)` };
}

/** One group is `{ name, warm, miss, unknown }`; shares are compared in whole numbers. */
export function classifyFirstRequestGroup({ warm, miss, unknown }) {
  if (warm < RULES.minWarmFirstTurns) return 'too-few';
  if (shareAtLeast(miss, warm, RULES.firstRequestPercent)) return 'problem';
  if (!shareAtLeast(miss + unknown, warm, RULES.firstRequestPercent)) return 'no-problem';
  return 'cannot-tell';
}

export function firstRequestVerdict(groups) {
  const byClass = (name) => groups.filter((group) => classifyFirstRequestGroup(group) === name).map((group) => group.name);
  const problems = byClass('problem');
  if (problems.length) {
    return { value: 'follow-up-plan', reason: `first requests miss the cache in ${RULES.firstRequestPercent}% or more of warm-peer first turns: ${problems.join(', ')}` };
  }
  const cannotTell = byClass('cannot-tell');
  if (cannotTell.length) {
    return { value: 'cannot-tell', reason: `turn rows cannot show the first request: ${cannotTell.join(', ')}` };
  }
  if (!byClass('no-problem').length) {
    return { value: 'not-enough-data', reason: `no group has ${RULES.minWarmFirstTurns} first turns with a warm peer` };
  }
  return { value: 'build-nothing', reason: `every counted group is proved under ${RULES.firstRequestPercent}%: ${byClass('no-problem').join(', ')}` };
}

// ── mode: repeat-reads ──────────────────────────────────────────────────────

const lineRange = (event) => {
  const start = Math.max(1, Math.trunc(event.offset ?? 1));
  const limit = event.limit !== null && event.limit > 0 ? Math.trunc(event.limit) : RULES.defaultReadLimit;
  return [start, start + limit - 1];
};

export function emptyRepeatReadTotals() {
  return {
    readCalls: 0, repeats: 0, repeatChars: 0, repeatCharRequests: 0, inputTokens: 0, requests: 0,
    readsWithoutPath: 0, readsWithoutResult: 0, versions: new Map(),
    excluded: { none: 0, unreadable: 0, old: 0 },
  };
}

/** Folds one transcript's events into `totals`. Edits and shortenings are honoured whatever their version. */
export function addRepeatReads(totals, events) {
  const results = new Map();
  events.forEach((event, index) => {
    if (event.k === 'res' && !results.has(event.id)) results.set(event.id, { ...event, index });
  });
  const eligible = (event) => versionStatus(event.v) === 'ok';
  const later = laterRequestCounts(events, (event) => event.w && eligible(event));
  const covered = new Map();
  const note = (event) => {
    const status = versionStatus(event.v);
    const label = status === 'none' || status === 'unreadable' ? status : parseVersion(event.v).join('.');
    totals.versions.set(label, (totals.versions.get(label) ?? 0) + 1);
    if (status !== 'ok') totals.excluded[status] += 1;
  };
  for (const event of events) {
    if (event.k === 'cmp') {
      covered.clear();
    } else if (event.k === 'req') {
      if (!event.w) continue;
      note(event);
      if (eligible(event)) {
        totals.requests += 1;
        totals.inputTokens += event.input;
      }
    } else if (event.k === 'use' && event.file && EDIT_TOOLS.has(event.name)) {
      covered.delete(event.file);
    } else if (event.k === 'use' && event.name === 'Read') {
      if (event.w) note(event);
      if (!eligible(event)) continue;
      const result = results.get(event.id);
      const usable = Boolean(result) && !result.err;
      let repeat = false;
      let range = null;
      if (event.file) {
        range = lineRange(event);
        repeat = usable && (covered.get(event.file) ?? []).some(([from, to]) => from <= range[0] && to >= range[1]);
        if (usable && !repeat) covered.set(event.file, [...(covered.get(event.file) ?? []), range]);
      }
      if (!event.w) continue;
      totals.readCalls += 1;
      if (!event.file) totals.readsWithoutPath += 1;
      if (!result) totals.readsWithoutResult += 1;
      if (repeat) {
        totals.repeats += 1;
        totals.repeatChars += result.chars;
        totals.repeatCharRequests += result.chars * later[result.index];
      }
    }
  }
}

async function runRepeatReads(opts) {
  const totals = emptyRepeatReadTotals();
  const coverage = await scanTranscripts(opts, (events) => addRepeatReads(totals, events));
  const repeatTokens = tokens(totals.repeatCharRequests);
  const versionsSeen = [...totals.versions.keys()].some((label) => label !== 'none' && label !== 'unreadable');
  const verdict = repeatReadsVerdict({ readCalls: totals.readCalls, repeatTokens, inputTokens: totals.inputTokens, versionsSeen });
  const versionList = [...totals.versions].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
  const shown = versionList.slice(0, 20).map(([label, count]) => `${label}: ${count}`).join(', ');
  return {
    coverage: [
      ...transcriptCoverageLines(coverage, [
        `Read calls and requests left out: ${totals.excluded.none} with no version, ${totals.excluded.unreadable} with an unreadable version, ${totals.excluded.old} before ${RULES.minVersion.join('.')}`,
      ]),
      `Versions seen on requests and Read calls (count): ${shown || 'none'}${versionList.length > 20 ? ` (+${versionList.length - 20} more)` : ''}.`,
      `Read calls with no file path: ${totals.readsWithoutPath}; with no result seen: ${totals.readsWithoutResult} (never counted as covering a later read).`,
    ],
    counts: [
      `observed: Read calls ${totals.readCalls}; repeats ${totals.repeats}; repeat share of reads ${pct(totals.repeats, totals.readCalls)}.`,
      `observed: input tokens in the same requests ${totals.inputTokens} (${totals.requests} requests).`,
      `modelled: repeat tokens re-read ${Math.round(repeatTokens)} (result characters / ${RULES.charsPerToken}, times later requests); ${pct(repeatTokens, totals.inputTokens)} of input tokens.`,
      'Known gap: file changes made through Bash are not seen, so repeats can be overstated.',
    ],
    verdict,
    data: { ...totals, versions: Object.fromEntries(versionList), repeatTokens },
  };
}

// ── mode: skill-list ────────────────────────────────────────────────────────

export function emptySkillListTotals() {
  return { shortenings: 0, afterBoundary: new Map(), anywhere: new Map(), skillResends: 0, skillChars: 0, skillCharRequests: 0, inputTokens: 0 };
}

export function addSkillList(totals, events) {
  const later = laterRequestCounts(events, (event) => event.w);
  let afterBoundary = false;
  events.forEach((event, index) => {
    if (event.k === 'cmp') {
      afterBoundary = true;
      if (event.w) totals.shortenings += 1;
    } else if (event.k === 'req') {
      afterBoundary = false;
      if (event.w) totals.inputTokens += event.input;
    } else if (event.k === 'att' && event.w) {
      const anywhere = totals.anywhere.get(event.type) ?? 0;
      totals.anywhere.set(event.type, anywhere + 1);
      if (!afterBoundary) return;
      const group = totals.afterBoundary.get(event.type) ?? { count: 0, chars: 0 };
      group.count += 1;
      group.chars += event.chars;
      totals.afterBoundary.set(event.type, group);
      if (event.type.toLowerCase().includes('skill')) {
        totals.skillResends += 1;
        totals.skillChars += event.chars;
        totals.skillCharRequests += event.chars * later[index];
      }
    }
  });
}

async function runSkillList(opts) {
  const totals = emptySkillListTotals();
  const coverage = await scanTranscripts(opts, (events) => addSkillList(totals, events));
  const types = [...totals.afterBoundary].sort(([a], [b]) => a.localeCompare(b));
  const reread = tokens(totals.skillCharRequests);
  const visible = [...totals.afterBoundary.keys()].some((type) => type.toLowerCase().includes('skill'));
  return {
    coverage: [
      ...transcriptCoverageLines(coverage),
      `Attachment types seen anywhere (count): ${[...totals.anywhere].sort(([a], [b]) => a.localeCompare(b)).map(([type, count]) => `${type}: ${count}`).join(', ') || 'none'}.`,
    ],
    counts: [
      `observed: shortenings seen ${totals.shortenings}.`,
      `observed: attachment types right after a shortening (count, characters): ${types.map(([type, g]) => `${type}: ${g.count}, ${g.chars}`).join('; ') || 'none'}.`,
      `observed: skill-list resends (types whose name contains "skill") ${totals.skillResends}.`,
      `modelled: tokens resent ${Math.round(tokens(totals.skillChars))}; tokens re-read by later requests ${Math.round(reread)}; ${pct(reread, totals.inputTokens)} of input tokens (${totals.inputTokens}).`,
    ],
    verdict: {
      value: 'build-nothing',
      reason: visible
        ? 'trimming skills was declined on 10 October 2026 (Decision 2); the numbers are the answer'
        : 'not visible in transcripts: no attachment type containing "skill" was found after a shortening',
    },
    data: {
      shortenings: totals.shortenings, skillResends: totals.skillResends, tokensResent: tokens(totals.skillChars),
      tokensReread: reread, inputTokens: totals.inputTokens, types: Object.fromEntries(types),
    },
  };
}

// ── mode: tool-output ───────────────────────────────────────────────────────

const emptyOutputClass = () => ({
  chars: { Bash: 0, Read: 0, other: 0 }, charRequests: { Bash: 0, Read: 0, other: 0 }, unmatched: 0, inputTokens: 0, results: 0,
});

export function emptyToolOutputTotals() {
  return { main: emptyOutputClass(), helper: emptyOutputClass() };
}

export function addToolOutput(totals, events, kind) {
  const bucket = kind === 'main' ? totals.main : totals.helper;
  const names = new Map();
  for (const event of events) if (event.k === 'use') names.set(event.id, event.name);
  const later = laterRequestCounts(events, (event) => event.w);
  events.forEach((event, index) => {
    if (event.k === 'req' && event.w) bucket.inputTokens += event.input;
    if (event.k !== 'res' || !event.w) return;
    const name = names.get(event.id);
    if (name === undefined) bucket.unmatched += 1;
    const tool = name === 'Bash' || name === 'Read' ? name : 'other';
    bucket.results += 1;
    bucket.chars[tool] += event.chars;
    bucket.charRequests[tool] += event.chars * later[index];
  });
}

function summariseOutputClass(label, bucket) {
  const total = bucket.chars.Bash + bucket.chars.Read + bucket.chars.other;
  const rereadChars = bucket.charRequests.Bash + bucket.charRequests.Read + bucket.charRequests.other;
  const bashReread = tokens(bucket.charRequests.Bash);
  const bashShare = bucket.inputTokens > 0 ? bashReread / bucket.inputTokens : null;
  return {
    lines: [
      `${label}: results ${bucket.results} (${bucket.unmatched} with no matching call, counted as other); characters Bash ${bucket.chars.Bash}, Read ${bucket.chars.Read}, other ${bucket.chars.other}; Bash share of result text ${pct(bucket.chars.Bash, total)}.`,
      `${label}: modelled tokens re-read ${Math.round(tokens(rereadChars))} (${pct(tokens(rereadChars), bucket.inputTokens)} of ${bucket.inputTokens} input tokens); Bash alone ${Math.round(bashReread)} (${pct(bashReread, bucket.inputTokens)}); ceiling for output compression (Bash re-read share x ${RULES.compressionGain}) ${bashShare === null ? 'n/a' : `${(100 * bashShare * RULES.compressionGain).toFixed(2)}%`} of input tokens.`,
    ],
    data: { ...bucket, tokensReread: tokens(rereadChars), bashTokensReread: bashReread, ceilingShare: bashShare === null ? null : bashShare * RULES.compressionGain },
  };
}

async function runToolOutput(opts) {
  const totals = emptyToolOutputTotals();
  const coverage = await scanTranscripts(opts, (events, kind) => addToolOutput(totals, events, kind));
  const main = summariseOutputClass('observed/modelled, main sessions', totals.main);
  const helper = summariseOutputClass('observed/modelled, helpers', totals.helper);
  return {
    coverage: [...transcriptCoverageLines(coverage), 'Codex kept tool output: not counted (its rollout reader does not record output size).'],
    counts: [...main.lines, ...helper.lines],
    verdict: { value: 'build-nothing', reason: 'shorter tool results stay rejected (Harness cannot rewrite results inside other tools); the numbers are the answer' },
    data: { main: main.data, helper: helper.data },
  };
}

// ── mode: first-request ─────────────────────────────────────────────────────

function readCostRows(dir) {
  const coverage = { files: 0, unreadable: 0, rows: 0, unparsable: 0 };
  const rows = [];
  if (!dir || !existsSync(dir)) return { rows, coverage };
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort()) {
    let text;
    try {
      text = readFileSync(join(dir, name), 'utf8');
    } catch {
      coverage.unreadable += 1;
      continue;
    }
    coverage.files += 1;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (isRecord(row)) {
          rows.push(row);
          coverage.rows += 1;
        } else coverage.unparsable += 1;
      } catch {
        coverage.unparsable += 1;
      }
    }
  }
  return { rows, coverage };
}

/** Rows this count can use: real (not estimated) instance turns with a cache-read number, a session and a time. */
export function usableCostRows(rows) {
  const excluded = { notInstanceTurn: 0, estimated: 0, noCacheReadNumber: 0, noSessionOrTime: 0 };
  const usable = [];
  for (const row of rows) {
    if (row.source !== 'instance-turn') excluded.notInstanceTurn += 1;
    else if (row.isEstimated === true) excluded.estimated += 1;
    else if (typeof row.usage?.cacheReadTokens !== 'number' || !Number.isFinite(row.usage.cacheReadTokens)) excluded.noCacheReadNumber += 1;
    else if (typeof row.sessionId !== 'string' || !row.sessionId || !Number.isFinite(Number(row.ts))) excluded.noSessionOrTime += 1;
    else {
      usable.push({
        ts: Number(row.ts),
        sessionId: row.sessionId,
        provider: safeLabel(row.provider ?? 'unknown'),
        kind: safeLabel(row.sessionKind ?? 'unknown'),
        model: typeof row.model === 'string' ? row.model : '',
        cacheRead: row.usage.cacheReadTokens,
        inputPlusWrite: finite(row.usage.inputTokens) + finite(row.usage.cacheWriteTokens),
        cacheWrite: finite(row.usage.cacheWriteTokens),
      });
    }
  }
  return { usable, excluded };
}

const sameModel = (a, b) => {
  const x = String(a ?? '').toLowerCase();
  const y = String(b ?? '').toLowerCase();
  return !x || !y || x.includes(y) || y.includes(x);
};

/**
 * Pure analysis over usable rows. `firstRequestOf(sessionId)` resolves to
 * `{ at, cacheRead, model }` or null (the Claude transcript's first request).
 */
export async function analyseFirstRequests(rows, { sinceMs, untilMs }, firstRequestOf = async () => null) {
  const bySession = new Map();
  const peers = new Map();
  rows.forEach((row, order) => {
    const list = bySession.get(row.sessionId) ?? [];
    list.push({ ...row, order });
    bySession.set(row.sessionId, list);
    const key = `${row.provider}|${row.kind}|${row.model || 'unknown'}`;
    const peerList = peers.get(key) ?? [];
    peerList.push({ ts: row.ts, sessionId: row.sessionId });
    peers.set(key, peerList);
  });
  for (const list of bySession.values()) list.sort((a, b) => a.ts - b.ts || a.order - b.order);
  for (const list of peers.values()) list.sort((a, b) => a.ts - b.ts);

  const laterTurns = new Map();
  for (const list of bySession.values()) {
    for (const row of list.slice(1)) {
      const tally = laterTurns.get(row.provider) ?? { total: 0, zero: 0 };
      tally.total += 1;
      if (row.cacheRead === 0) tally.zero += 1;
      laterTurns.set(row.provider, tally);
    }
  }
  const skippedProviders = new Set([...laterTurns]
    .filter(([, tally]) => tally.total > 0 && tally.zero * 100 >= tally.total * RULES.noCacheReadsPercent)
    .map(([provider]) => provider));

  const hasWarmPeer = (row) => {
    const list = peers.get(`${row.provider}|${row.kind}|${row.model || 'unknown'}`) ?? [];
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].ts < row.ts) lo = mid + 1;
      else hi = mid;
    }
    for (let j = lo - 1; j >= 0 && list[j].ts >= row.ts - RULES.warmPeerWindowMs; j -= 1) {
      if (list[j].sessionId !== row.sessionId) return true;
    }
    return false;
  };

  const out = { sessions: bySession.size, beforeStart: 0, afterEnd: 0, firstTurns: 0, noWarmPeer: 0, skippedProviders: [...skippedProviders].sort(), skippedProviderTurns: 0, groups: new Map(), transcriptFirstRequests: 0, modelDiffers: 0 };
  for (const list of bySession.values()) {
    const first = list[0];
    if (first.ts < sinceMs) {
      out.beforeStart += 1;
      continue;
    }
    if (first.ts >= untilMs) {
      out.afterEnd += 1;
      continue;
    }
    out.firstTurns += 1;
    if (skippedProviders.has(first.provider)) {
      out.skippedProviderTurns += 1;
      continue;
    }
    const name = `${first.provider}/${first.kind}`;
    const group = out.groups.get(name) ?? { name, firstTurns: 0, warm: 0, miss: 0, hit: 0, unknown: 0, certainMiss: 0, certainMissWritten: 0, transcriptRead: 0, modelDiffers: 0 };
    out.groups.set(name, group);
    group.firstTurns += 1;
    if (!hasWarmPeer(first)) {
      out.noWarmPeer += 1;
      continue;
    }
    group.warm += 1;
    if (first.cacheRead === 0) {
      if (first.inputPlusWrite > 0) {
        group.miss += 1;
        group.certainMiss += 1;
        group.certainMissWritten += first.cacheWrite;
      } else group.unknown += 1;
      continue;
    }
    const request = first.provider === 'claude' ? await firstRequestOf(first.sessionId) : null;
    if (!request || request.at === null || request.at === undefined || request.at > first.ts) {
      group.unknown += 1;
      continue;
    }
    group.transcriptRead += 1;
    out.transcriptFirstRequests += 1;
    if (!sameModel(request.model, first.model)) {
      group.modelDiffers += 1;
      out.modelDiffers += 1;
    }
    if (request.cacheRead === 0) group.miss += 1;
    else group.hit += 1;
  }
  out.groups = [...out.groups.values()].sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

async function runFirstRequest(opts) {
  const { rows, coverage: rowCoverage } = readCostRows(opts.costDir);
  const { usable, excluded } = usableCostRows(rows);
  const mainTranscripts = new Map();
  for (const root of transcriptProjectsDirs(opts.userData, opts.projects)) {
    for (const transcript of listTranscripts(root)) {
      if (transcript.kind === 'main' && !mainTranscripts.has(transcript.sessionId)) mainTranscripts.set(transcript.sessionId, transcript.path);
    }
  }
  let transcriptsUnreadable = 0;
  const cache = new Map();
  const firstRequestOf = async (sessionId) => {
    if (cache.has(sessionId)) return cache.get(sessionId);
    let found = null;
    const path = mainTranscripts.get(sessionId);
    if (path) {
      try {
        const first = (await parseTranscript(path)).requests[0];
        if (first) found = { at: first.at, cacheRead: first.cacheRead, model: first.model };
      } catch {
        transcriptsUnreadable += 1;
      }
    }
    cache.set(sessionId, found);
    return found;
  };
  const analysis = await analyseFirstRequests(usable, opts, firstRequestOf);
  const groupVerdict = firstRequestVerdict(analysis.groups);
  // A cost file that could not be read leaves rows out, so "proved under the threshold" cannot be claimed.
  const verdict = groupVerdict.value === 'build-nothing' && rowCoverage.unreadable > 0
    ? { value: 'cannot-tell', reason: `${rowCoverage.unreadable} cost file(s) could not be read, so the rows read may not be all of them` }
    : groupVerdict;
  const groupLines = analysis.groups.map((group) => {
    const bounded = group.unknown > 0;
    const low = pct(group.miss, group.warm);
    const high = pct(group.miss + group.unknown, group.warm);
    const label = group.name.startsWith('claude/') ? 'observed, from the first request' : 'observed, from turn rows';
    return `${group.name} (${label}${bounded ? '; bounds: a cost row is a whole turn' : ''}): first turns ${group.firstTurns}, with a warm peer ${group.warm} (${classifyFirstRequestGroup(group)}); miss ${group.miss}, hit ${group.hit}, unknown ${group.unknown}; miss share ${bounded ? `${low} to ${high}` : low}; tokens written to the cache in certain misses ${group.certainMissWritten}; first request model differs from its row ${group.modelDiffers} of ${group.transcriptRead}.`;
  });
  const totalWarm = analysis.groups.reduce((sum, group) => sum + group.warm, 0);
  return {
    coverage: [
      `Cost rows read: ${rowCoverage.rows} from ${rowCoverage.files} files; files that could not be read: ${rowCoverage.unreadable}; did not parse: ${rowCoverage.unparsable}${rowCoverage.rows === 0 ? ' - read nothing' : ''}.`,
      `Rows excluded: ${excluded.notInstanceTurn} not instance turns, ${excluded.estimated} estimated, ${excluded.noCacheReadNumber} with no cache-read number, ${excluded.noSessionOrTime} with no session or time.`,
      `Sessions: ${analysis.sessions}; first turn before the start date ${analysis.beforeStart}, after the end date ${analysis.afterEnd}; first turns in the window ${analysis.firstTurns}, of which provider skipped ${analysis.skippedProviderTurns}, no warm peer in the 5 minutes before ${analysis.noWarmPeer}, with a warm peer ${totalWarm}.`,
      `Providers skipped (this provider shows no cache reads): ${analysis.skippedProviders.join(', ') || 'none'} (${analysis.skippedProviderTurns} first turns).`,
      `Claude transcripts found for ${mainTranscripts.size} sessions; unreadable: ${transcriptsUnreadable}.`,
    ],
    counts: [
      ...(groupLines.length ? groupLines : [`No group has a first turn with a warm peer.`]),
      `Transcript first requests whose model differs from their cost row: ${analysis.modelDiffers} of ${analysis.transcriptFirstRequests} read.`,
    ],
    verdict,
    data: analysis,
  };
}

// ── driver ──────────────────────────────────────────────────────────────────

export function parseArgs(argv, env = process.env) {
  const flag = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
  };
  const mode = argv.find((a) => !a.startsWith('--') && MODES.includes(a)) ?? null;
  const userData = flag('userdata') ?? join(homedir(), 'Library', 'Application Support', 'harness');
  const sinceArg = flag('since');
  const untilArg = flag('until');
  const sinceMs = sinceArg ? new Date(sinceArg).getTime() : Number.NaN;
  const untilMs = untilArg ? new Date(untilArg).getTime() : Number.POSITIVE_INFINITY;
  const costDir = flag('cost-dir') ?? (env['AIO_COST_ATTRIBUTION_DIR'] || join(userData, 'cost-attribution'));
  return { mode, userData, sinceArg, untilArg, sinceMs, untilMs, projects: flag('projects'), costDir, json: argv.includes('--json') };
}

/** A plain error string for bad arguments, or null. */
export function argumentError(opts) {
  if (!opts.mode) return `Choose a mode: ${MODES.join(', ')}.`;
  if (!opts.sinceArg || !Number.isFinite(opts.sinceMs) || (opts.untilArg && !Number.isFinite(opts.untilMs)) || opts.untilMs <= opts.sinceMs) {
    return 'Provide --since YYYY-MM-DD and an optional later --until YYYY-MM-DD.';
  }
  return null;
}

export async function runMode(opts) {
  const result = await ({ 'repeat-reads': runRepeatReads, 'skill-list': runSkillList, 'first-request': runFirstRequest, 'tool-output': runToolOutput })[opts.mode](opts);
  return { mode: opts.mode, ...result };
}

export function formatReport(report, opts) {
  const until = Number.isFinite(opts.untilMs) ? new Date(opts.untilMs).toISOString().slice(0, 10) : 'now';
  return [
    `# Token-leak count: ${report.mode} (${new Date(opts.sinceMs).toISOString().slice(0, 10)} to ${until})`,
    '',
    'Coverage:',
    ...report.coverage.map((line) => `  ${line}`),
    '',
    'Counts:',
    ...report.counts.map((line) => `  ${line}`),
    '',
    `Verdict: ${report.verdict.value} - ${report.verdict.reason}`,
  ].join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const error = argumentError(opts);
  if (error) {
    console.error(`Error: ${error}`);
    process.exitCode = 1;
    return;
  }
  const report = await runMode(opts);
  console.log(opts.json ? JSON.stringify(report, (_key, value) => (value instanceof Map ? Object.fromEntries(value) : value), 2) : formatReport(report, opts));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
