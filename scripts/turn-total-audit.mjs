#!/usr/bin/env node
/**
 * turn-total-audit.mjs — did any saved turn take a chat's whole running total as its own? (December plan 11, live
 * check LC2; LT-1433.)
 *
 * The Claude CLI keeps a running counter for each chat and writes it into the transcript when a process ends
 * (`cost-state` records, each dated by the last line with a time before it). A saved turn is the counter's growth since
 * the turn before it. Each saved turn is placed at the record that first holds it (see `placeTurns`). Between two
 * records ("a span") the saved turns placed at the later one are compared with how far the counter grew. The span
 * before a chat's first record ("the first span") counts the counter from 0.
 *   1. Over: a span's saved turns add up to more than the counter grew (tokens; dollars beyond a cent a turn).
 *   2. Turn by turn: a turn after a chat's first is held against what the counter stood at when it was saved, whatever
 *      its span adds up to (see `turnsHoldingTotal`). In tokens that is the last record plus the requests since then in
 *      the chat's transcripts, its helpers' included: a turn that saved no less is a finding when it is also more than the
 *      chat can have spent by then. In dollars, which no request shows, a turn that saved no less than the last record is
 *      a finding when it is also more than its own tokens can have cost, at the price the counter grew at. A turn whose
 *      tokens are not known is not held to either.
 *      A turn that passes is compared when its span's saved turns add up to exactly what the counter grew (tokens to
 *      the token, dollars within a cent a turn). Not compared: a turn that saved no less than the counter stood at in
 *      tokens, when usage missing from the transcripts may explain it; a span that grew more than was saved (usage
 *      never saved, LT-1434), since an over-count could hide in the gap; a span with a turn saved with dollars but no
 *      per-model figures, since its tokens are not known; a turn that may be an earlier turn's running total, saved
 *      late, beside a turn never saved (see `mayBeLateTotal`); and the first span of a chat not shown to start at 0,
 *      since a forked chat's counter starts with its parent's usage and its first turn could hold that. A chat is shown
 *      to start at 0 when its transcript here begins with a line that has no parent (nor one before a compaction) and
 *      holds a reply with usage from before the chat's first saved turn, no `derived-from` line in it names another
 *      chat, and its first message is in no other transcript except its own forks' (see `chatsWithCopiedStart`).
 *   3. Size: a Claude turn that is not compared still holds no running total when it saved less, in tokens and in
 *      dollars, than the counter stood at when it was saved, by its last record and the requests since then (see
 *      `isUnderCounter`), and may not be such a late total; or when it is smaller, in dollars and (when they are known)
 *      in tokens, than what its chat's cleared turns saved before it: a running total holds at least that, as long as
 *      Harness saves a chat's rows in the order its turns ran. A turn is cleared when it is compared or passes this
 *      check. It counts towards that sum only when a record after it holds it, in a span that is not over: a process
 *      killed before writing its record leaves its turns out of the counter for good. While a chat has no record yet,
 *      two more hold none: its first saved turn, when it is shown to start at 0, since nothing saved before it was
 *      counted; and a turn smaller than the cleared turn just before it, since a counter that held that turn would
 *      stand higher, and one that lost it to a killed process started again from 0. Any other such turn is "unchecked".
 *   4. Large: an unchecked turn over 300 million tokens is a finding by itself, not one of the few a clean result allows.
 * Turns with no tokens and no cost saved are not counted.
 *
 * A finding says a turn or span does not fit these, not why. Check 4 is a sign, not proof: a correct turn over 300
 * million that is not compared and is bigger than everything its chat's cleared turns saved before it is flagged too,
 * and needs a look. Correct turns are also flagged when a turn's row was saved late and after the chat's next row (see
 * `placeTurns`), when a CLI process was killed before writing its record (the next process counts on from the last
 * record, so the counter misses that usage), when a CLI counter restarts, and when a turn was made of fast replies, which
 * cost twice the usual price, and none of them is in the transcripts. So may a turn be with many web searches on a cheap
 * model, which are charged apart from its tokens, or one in a transcript copied from a computer whose clock is ahead of
 * this one's, or one saved in the second after a record when its requests are not in the transcripts.
 * A turn from outside the days audited that saved no less than the counter stood at is left out before the audited turns
 * are placed. For check 1 the audited turns are placed on their own, so no other turn's excess is blamed on them; the
 * audited turns of a span that is over only with other turns in the chat are held to checks 2 and 3. A correct turn that is not compared and is bigger than
 * everything its chat's cleared turns saved before it is unchecked.
 * Not seen:
 *   - a running total in tokens hidden from the sum of its span by as much never saved, or saved late, when requests
 *     the turn did not count were made before its row was saved (by a helper still running, or by the next turn when
 *     the row is late): the transcript then shows more than the counter held. Of 4,652 such totals planted in the real
 *     turns of 10 to 24 December 2026, check 2 found 4,527 and left 7 not compared. `mayBeLateTotal`, added since, sees
 *     such a total when the transcripts show every request; it can miss one when they do not;
 *   - a running total in dollars hidden the same way, when it is no more than the turn's own tokens can have cost: the
 *     price is only known between bounds, so a total little bigger than the turn itself passes, and a bigger one when a
 *     dearer model or a fast reply is in the same span, or in the next one when the row was saved in the second after a
 *     record and may belong to the next (see `mayBelongToNext`). Of the same 4,652 planted in dollars alone, it found
 *     4,618. Planted in both, as a saved running total is, it found 4,651. These counts are from 25 December, before
 *     `mayBeLateTotal`, which leaves more turns not compared;
 *   - any other over-count in a span left short by usage never saved, or handed back or moved on to such a span (see
 *     `placeTurns`); check 3 still sizes its turns;
 *   - a chat's first saved turn that also holds usage of earlier turns whose rows were never saved (LT-1434): nothing
 *     in it is counted twice;
 *   - a forked chat whose parent's transcript is no longer here and whose transcript has no `derived-from` line, or
 *     whose first turn Harness saved before its parent's;
 *   - a running total saved after a later turn's row: check 3 measures it against that row too;
 *   - a running total of a counter that restarted, with no record after it: check 3 measures it against the turns from
 *     before the restart;
 *   - a running total among the unchecked turns that have a record after them, or are in a chat with no transcript here
 *     (fewer than 1 in 100 for a clean result).
 *
 *   npm run audit:turn-totals -- --from <YYYY-MM-DD> [--to <YYYY-MM-DD>] [--userdata <dir>] [--projects <dir>]
 *     [--also <dir>]
 *
 * Harness saves the turns of a chat that ran on another computer here, but its transcript stays there. `--also` names a
 * folder of transcripts copied from the other computers (the folders in each one's `~/.claude/projects`, helpers'
 * included), read beside this one's.
 *
 * Turns saved from the start of `--from` and before the start of `--to` (UTC) are audited. The CLI writes a record only
 * when a process ends, so a chat still running, such as the one running the audit, has turns waiting for one: `--to`
 * set to the day of the run leaves that day out.
 *
 * The first line is `Verdict: <one of three>`: `suspect turns found` (a finding from check 1, 2 or 4), `not enough
 * compared` (under 9 Claude turns in 10 compared, 1 in 100 or more unchecked, or an unchecked turn whose chat's
 * transcript is here with no record after the turn yet, or that only the next record can place: a later run will see
 * it) or `no running totals`. Read-only: nothing is written or changed.
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CACHE_READ_MULT, CACHE_WRITE_1H_MULT, CACHE_WRITE_5M_MULT, listTranscripts, priceFor, transcriptLines,
  transcriptProjectsDirs } from './lib/claude-transcripts.mjs';

const LARGE_TURN_TOKENS = 300_000_000;
/** How long after a record's last line Harness saves the turn the record holds. */
const SAVED_AFTER_RECORD_MS = 1_000;
/** How long before a record's last line a turn saved just after the record before it is as close to the later one. */
const SAVED_BEFORE_RECORD_MS = 1_000;
const MIN_COMPARED_SHARE = 0.9;
/** Turns neither compared nor too small to be a running total, as a share of Claude turns. */
const MAX_UNCHECKED_SHARE = 0.01;
/** Dollars a turn may differ by from the counter: rounding. Tokens must match exactly. */
const USD_SLACK_PER_TURN = 0.01;
/** What a cached token read costs, as a share of an input token: it differs by model (0.05 for Claude Opus 5.6). */
const CACHE_READ_SHARES = [0.05, CACHE_READ_MULT];
/** What an output token costs, in input tokens: the same for every Claude model. */
const OUTPUT_MULT = 5;
/**
 * How far a turn may be over the most its tokens can have cost at the price the counter grew at: a span's requests are
 * not all charged alike. The furthest of 4,344 real turns from 10 to 24 December 2026 was 19% over; 15 were over at all.
 */
const PRICE_MARGIN = 1.25;
/** What a fast reply costs, as a multiple of the model's usual price (Claude's price list, 25 December 2026). */
const FAST_PRICE = 2;
/** Transcripts read at once: the time goes on waiting for the disk (9 GB on 24 December 2026). */
const READS_AT_ONCE = 6;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

/** One JSON line, or null: a crash can leave a damaged line in a log or transcript. */
function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** Runs `work` on every item, `READS_AT_ONCE` at a time. */
async function forEachAtOnce(items, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: READS_AT_ONCE }, async () => {
    while (queue.length > 0) await work(queue.pop());
  }));
}

/** A file's real path, or null when Claude deleted it while the audit ran. */
function realPathWhilePresent(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** A transcript's lines, or none when Claude deleted it while the audit ran. */
async function* linesWhilePresent(path) {
  try {
    yield* transcriptLines(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/**
 * The transcripts of these chats' helpers, as [chat, path]: `<project>/<chat>/subagents/` and every folder in it, since
 * a workflow's helpers are in `subagents/workflows/<run>/`.
 */
function helperTranscripts(projectsDir, chats) {
  const found = [];
  if (!existsSync(projectsDir)) return found;
  for (const project of readdirSync(projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const chatDirs = new Set(readdirSync(join(projectsDir, project.name)));
    for (const [chat] of chats) {
      const helpersDir = join(projectsDir, project.name, chat, 'subagents');
      if (!chatDirs.has(chat) || !existsSync(helpersDir)) continue;
      for (const name of readdirSync(helpersDir, { recursive: true }).filter((file) => file.endsWith('.jsonl'))) {
        const path = realPathWhilePresent(join(helpersDir, name));
        if (path !== null) found.push([chat, path]);
      }
    }
  }
  return found;
}

/** What usage costs in input tokens of its model, once for each of `CACHE_READ_SHARES`. */
function weigh({ input, output, cacheRead, write5m, write1h }) {
  return CACHE_READ_SHARES.map((share) => input + OUTPUT_MULT * output + share * cacheRead
    + CACHE_WRITE_5M_MULT * write5m + CACHE_WRITE_1H_MULT * write1h);
}

/** Every saved instance turn, by chat, oldest first. `tokens` is null when the row has no per-model figures. */
function readSavedTurns(costDir) {
  const chats = new Map();
  let unnamed = 0;
  for (const file of readdirSync(costDir).filter((name) => /^cost-attribution-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))) {
    for (const line of readFileSync(join(costDir, file), 'utf8').split('\n')) {
      const row = parseLine(line);
      if (row?.source !== 'instance-turn' || (row.provider !== 'claude' && !row.modelUsage)) continue;
      const m = row.modelUsage;
      const turn = {
        at: row.ts,
        claude: row.provider === 'claude',
        tokens: m ? m.inputTokens + m.outputTokens + m.cacheReadTokens + m.cacheWriteTokens : null,
        usd: row.usage?.cost ?? 0,
        usage: m ?? null,
      };
      const chat = row.sessionId || `unnamed-${unnamed++}`;
      if (!chats.has(chat)) chats.set(chat, []);
      chats.get(chat).push(turn);
    }
  }
  for (const turns of chats.values()) turns.sort((a, b) => a.at - b.at);
  return chats;
}

/**
 * Adds the request a transcript line holds. A streamed reply repeats its message id on several lines: it is one request,
 * with its largest count, made by its last line, and a fast one when any of its lines says so.
 */
function addRequest(requests, line) {
  if (!line.includes('"usage"') || !line.includes('"type":"assistant"')) return;
  const row = parseLine(line);
  const usage = row?.type === 'assistant' ? row.message?.usage : null;
  const at = Date.parse(row?.timestamp);
  if (!usage || !row.message.id || Number.isNaN(at)) return;
  const tokens = (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0)
    + (usage.cache_creation_input_tokens ?? 0);
  const seen = requests.get(row.message.id);
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const weights = weigh({ input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0, write5m: (usage.cache_creation_input_tokens ?? 0) - write1h, write1h });
  requests.set(row.message.id, { at: Math.max(at, seen?.at ?? at), tokens: Math.max(tokens, seen?.tokens ?? 0),
    weights: weights.map((weight, i) => Math.max(weight, seen?.weights[i] ?? 0)),
    fast: usage.speed === 'fast' || seen?.fast === true, model: row.message.model });
}

/**
 * A counter record's tokens, and what each model's weigh (see `weigh`) and cost. The CLI writes each model's dollars. A
 * record without them has only its total: that is the one model's, or is shared out at list prices (`exact` is false).
 */
function countRecord({ modelUsage, totalCostUSD = 0 }) {
  let tokens = 0;
  const models = {};
  const entries = Object.entries(modelUsage);
  for (const [model, u] of entries) {
    const [input, output, cacheRead, write] = [u.inputTokens, u.outputTokens, u.cacheReadInputTokens,
      u.cacheCreationInputTokens].map((count) => count ?? 0);
    const write1h = u.cacheCreationEphemeral1hInputTokens ?? 0;
    tokens += input + output + cacheRead + write;
    models[model] = { weights: weigh({ input, output, cacheRead, write5m: write - write1h, write1h }), usd: u.costUSD,
      exact: true };
  }
  if (entries.some(([, u]) => u.costUSD === undefined)) {
    const listed = (model) => models[model].weights.at(-1) * priceFor(model).inputPerMTok;
    const all = Object.keys(models).reduce((total, model) => total + listed(model), 0);
    for (const model of Object.keys(models)) {
      Object.assign(models[model], { usd: all > 0 ? totalCostUSD * listed(model) / all : 0, exact: entries.length === 1 });
    }
  }
  return { tokens, usd: totalCostUSD, models };
}

/**
 * One chat's transcript copies: its counter records, oldest first, each dated by the line written before it; whether a
 * `derived-from` line names another chat; the id of each copy's first message; and when the first reply with usage was
 * written, from a copy that holds the chat's beginning: its first line with an id has no parent, and no line up to that
 * reply names one from before a compaction (`logicalParentUuid`). Claude also leaves files holding only a few lines about
 * a chat, with no message in them: those show nothing about how it started. Records of no tokens are left out: a chat's
 * counter can stand at 0 when a process ends, and a running total saved next would then equal the growth from there. So
 * is one that repeats the record less than a second before it: it holds no turn, and a turn saved after both is not its.
 * `requests` holds each request in these copies and in the chat's helpers' transcripts, oldest first.
 */
async function readTranscript(chat, paths, helperPaths) {
  const records = new Map();
  const requests = new Map();
  let derived = false;
  const firstMessages = new Set();
  let firstReplyAt = Infinity;
  let present = false;
  for (const path of paths) {
    let dated = null;
    let fromStart = null;
    let firstHere = null;
    let replied = false;
    for await (const line of linesWhilePresent(path)) {
      present = true;
      addRequest(requests, line);
      if (line.includes('"cost-state"') || line.includes('"derived-from"')) {
        const row = parseLine(line);
        if (row?.type === 'derived-from') {
          derived ||= (row.sessions ?? []).some((session) => session.id !== chat);
          continue;
        }
        if (row?.type === 'cost-state') {
          const at = Date.parse(parseLine(dated)?.timestamp);
          if (Number.isNaN(at) || !row.modelUsage) continue;
          const counted = countRecord(row);
          if (counted.tokens > 0) records.set(`${at}:${counted.tokens}`, { at, ...counted });
          continue;
        }
      }
      if ((firstHere === null || !replied) && line.includes('"uuid":"')) {
        const row = parseLine(line);
        if (row) fromStart = (fromStart ?? row.parentUuid === null) && !row.logicalParentUuid;
        if (row?.type === 'user' || row?.type === 'assistant') firstHere ??= row.uuid ?? null;
        if (row?.type === 'assistant' && row.message?.usage) {
          replied = true;
          if (fromStart) firstReplyAt = Math.min(firstReplyAt, Date.parse(row.timestamp) || Infinity);
        }
      }
      if (line.includes('"timestamp":"')) dated = line;
    }
    if (firstHere !== null) firstMessages.add(firstHere);
  }
  for (const path of helperPaths) {
    for await (const line of linesWhilePresent(path)) addRequest(requests, line);
  }
  const oldestFirst = (items) => [...items.values()].sort((a, b) => a.at - b.at);
  const isRepeat = (record, before) => record.tokens === before?.tokens && record.usd === before.usd
    && record.at - before.at < SAVED_AFTER_RECORD_MS;
  return { records: oldestFirst(records).filter((record, i, all) => !isRepeat(record, all[i - 1])),
    requests: oldestFirst(requests), derived, firstMessages, firstReplyAt, present };
}

/**
 * The chats whose first message (in any copy of their transcript) is also in another chat's transcript, unless that chat
 * is shown to be their fork. A forked chat's transcript starts with a copy of its parent's messages, ids and all (Claude
 * Code 2.1.354 checked on 22 December 2026), and its counter starts from its parent's, but Claude does not always write
 * a `derived-from` line for it. The other transcript is the fork, not the parent, when its `derived-from` line names the chat, or when Harness
 * saved its first turn later than the chat's.
 */
async function chatsWithCopiedStart(firstMessages, transcripts, firstSaved) {
  const owners = new Map();
  for (const [chat, id] of firstMessages) {
    if (!owners.has(id)) owners.set(id, []);
    owners.get(id).push(chat);
  }
  const copied = new Set();
  await forEachAtOnce(transcripts, async ([path, sessionId]) => {
    const holds = new Set();
    const derivedFrom = new Set();
    for await (const line of linesWhilePresent(path)) {
      const id = /"uuid":"([^"]+)"/.exec(line)?.[1];
      for (const chat of owners.get(id) ?? []) if (chat !== sessionId) holds.add(chat);
      if (line.includes('"derived-from"')) {
        for (const session of parseLine(line)?.sessions ?? []) derivedFrom.add(session.id);
      }
    }
    for (const chat of holds) {
      const isFork = derivedFrom.has(chat) || firstSaved.get(sessionId) > firstSaved.get(chat);
      if (!isFork) copied.add(chat);
    }
  });
  return copied;
}

const hasUsage = (turn) => (turn.tokens ?? 0) > 0 || turn.usd > 0;

/** Saved usage: known tokens, dollars, and whether any turn's tokens are unknown. */
const sum = (turns) => turns.reduce((total, turn) => ({ tokens: total.tokens + (turn.tokens ?? 0),
  usd: total.usd + turn.usd, unknown: total.unknown || turn.tokens === null }), { tokens: 0, usd: 0, unknown: false });

/** How far the counter grew up to record `k`, from the record before it or from 0. */
function growth(records, k) {
  const start = records[k - 1] ?? { tokens: 0, usd: 0 };
  return { tokens: records[k].tokens - start.tokens, usd: records[k].usd - start.usd };
}

const isOver = (saved, grew, turnCount) => saved.tokens > grew.tokens
  || saved.usd > grew.usd + USD_SLACK_PER_TURN * turnCount;

/** Saved usage equals the growth: to the token, or in dollars alone when a turn's tokens are unknown. */
const balances = (saved, grew, turnCount) => !isOver(saved, grew, turnCount)
  && (saved.unknown || saved.tokens === grew.tokens)
  && Math.abs(saved.usd - grew.usd) <= USD_SLACK_PER_TURN * turnCount;

/** The record a turn is placed at by when it was saved (see `placeTurns`), or -1 when it was saved after them all. */
function recordOf(turn, records) {
  const next = records.findIndex((record) => record.at > turn.at);
  const latest = (next < 0 ? records.length : next) - 1;
  return latest >= 0 && records[latest].at >= turn.at - SAVED_AFTER_RECORD_MS ? latest : next;
}

/** The requests made in span `k`, or after the last record. */
const requestsIn = (k, records, requests) => requests.filter((request) => request.at > (records[k - 1]?.at ?? -Infinity)
  && request.at <= (records[k]?.at ?? Infinity));

const tokensOf = (requests) => requests.reduce((total, request) => total + request.tokens, 0);

/**
 * Whether a turn saved just after record `k` may belong to the record after it (see `placeTurns`): that one is as close,
 * or its tokens, with those of the turns `moved` there before it, can have been spent since record `k`: by the requests
 * made before they were saved and the usage of that span no transcript shows. (A turn whose tokens are not known spent
 * one at least. When no record follows yet, only the requests count: what they leave out is not known.)
 */
function mayBelongToNext(turn, k, records, requests, moved = []) {
  if (turn.at <= records[k].at) return false;
  const next = records[k + 1];
  if (next && turn.at >= next.at - SAVED_BEFORE_RECORD_MS) return true;
  const since = requestsIn(k + 1, records, requests);
  const unshown = next ? Math.max(0, growth(records, k + 1).tokens - tokensOf(since)) : 0;
  const canHaveSpent = (turns) => turns.reduce((total, { tokens }) => total + (tokens ?? 1), 0)
    <= tokensOf(since.filter((request) => request.at <= turns.at(-1).at)) + unshown;
  return canHaveSpent([turn]) && canHaveSpent([turn, ...moved]);
}

/**
 * The turns placed at each record, and those after the last record. A turn goes to the last record dated in the second
 * before it was saved, or else to the first one after: the CLI dates a record by its last line, and Harness saves the
 * turn within a second of that line (2,988 of 5,714 Claude turns from 10 to 21 December 2026). A turn saved in the
 * second after a record can still belong to the next one: when that is as close, when its tokens can have been spent
 * since the record (see `mayBelongToNext`), or when the turns before it match the record exactly. It moves on to the
 * next, or after the last record when no next one is written yet, when the earlier one's span is over, unless none is
 * over and as many balance with every such turn left where it was. It moves back to an earlier record it was also saved
 * within a second of when its own span is short and it, or it and the turns after it, match the earlier one. Harness
 * sometimes saves a turn later than that (a few seconds, or 22 rows in two seconds on 13 December 2026, 10 to 45
 * minutes late). Those land one or more records late, where they make that span over, or after the last record. So,
 * from the last span back, a span that saved more than its counter grew hands its earliest turns to the span before it
 * until it no longer has; a span that then saved too much does the same in turn. Handing back only moves an excess
 * earlier, so a running total still leaves a span over (the first span, at the latest) unless usage never saved there
 * or saved after the last record takes up the excess.
 * When turns are left after the last record, the spans at the end of the chat share them and their own out again, in the
 * order they were saved, as many of those spans as can be and only when each then balances exactly: a row saved after
 * the last record goes to an earlier span only when every span after that one is accounted for, never to an earlier gap
 * that merely matches its amount (see `shareOut`). A late row saved after a later turn's row is not
 * handed back past that row, since a running total saved late could match an earlier span the same way: it can show as a
 * finding, leave its span short, or stay after the last record, waiting for one that will not come.
 */
function placeTurns(turns, records, requests) {
  const stay = placeOneWay(turns, records, requests, false);
  const move = placeOneWay(turns, records, requests, true);
  const count = ({ spans }, test) => spans.filter((span, k) => test(sum(span), growth(records, k), span.length)).length;
  return count(stay, isOver) === 0 && count(stay, balances) >= count(move, balances) ? stay : move;
}

/** One of the two placements `placeTurns` chooses from: with turns moved on to the next record, or without. */
function placeOneWay(turns, records, requests, movesOn) {
  const spans = records.map(() => []);
  let after = [];
  for (const turn of turns) {
    const k = recordOf(turn, records);
    (k >= 0 ? spans[k] : after).push(turn);
  }
  const state = (span, k) => {
    const saved = sum(span);
    const grew = growth(records, k);
    if (isOver(saved, grew, span.length)) return 'over';
    return balances(saved, grew, span.length) ? 'balanced' : 'short';
  };
  /**
   * How many of the earliest of `turns` make span `k` balance exactly, or -1. A turn saved before the span began is not
   * one of them.
   */
  const fills = (k, turns) => {
    for (let n = 0; n <= turns.length; n++) {
      if (n > 0 && turns[n - 1].at <= (records[k - 1]?.at ?? -Infinity)) return -1;
      const now = state(turns.slice(0, n), k);
      if (now !== 'short') return now === 'balanced' ? n : -1;
    }
    return -1;
  };
  /**
   * All spans and the turns after the last record, with the turns from span `j` on shared out again in the order they
   * were saved so that each span from there balances exactly; or null when they cannot be, or when that leaves out a turn
   * a span held.
   */
  const shareOut = (j) => {
    const shared = spans.slice(0, j);
    let rest = [...spans.slice(j).flat(), ...after].sort((a, b) => a.at - b.at);
    for (let k = j; k < spans.length; k++) {
      const n = fills(k, rest);
      if (n < 0) return null;
      shared.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    return rest.length <= after.length ? { spans: shared, after: rest } : null;
  };
  /** Whether the first turns of span `k` match its record without the rest, all saved after it. */
  const matchesWithoutLast = (span, k) => span.some((turn, i) => i > 0 && turn.at > records[k].at
    && state(span.slice(0, i), k) === 'balanced');
  for (const [k, span] of spans.entries()) {
    const moved = [];
    while (movesOn && span.length > 0 && state(span, k) === 'over'
      && (matchesWithoutLast(span, k) || mayBelongToNext(span.at(-1), k, records, requests, moved))) {
      moved.unshift(span.pop());
    }
    (spans[k + 1] ?? after).unshift(...moved);
  }
  for (let k = spans.length - 1; k > 0; k--) {
    while (spans[k].length > 0 && state(spans[k], k) === 'over') {
      const turn = spans[k].shift();
      spans[k - 1].push(turn);
    }
  }
  // A turn saved within a second of several records goes to an earlier one that it, or it and the turns after it, match.
  for (let k = 1; k < spans.length; k++) {
    for (let j = 0; j < k && state(spans[k], k) === 'short'; j++) {
      if (spans.slice(j, k).some((span) => span.length > 0)) continue;
      const n = fills(j, spans[k]);
      if (n > 0 && spans[k][n - 1].at <= records[j].at + SAVED_AFTER_RECORD_MS) spans[j].push(...spans[k].splice(0, n));
    }
  }
  for (let j = 0; j < spans.length && after.length > 0; j++) {
    if (state(spans[j], j) === 'balanced') continue;
    const shared = shareOut(j);
    if (shared !== null) return shared;
  }
  return { spans, after };
}

/**
 * The models the counter grew by in span `k`, each with the dollars an input token of it cost there, once for each of
 * `CACHE_READ_SHARES`, and whether that is `exact`.
 */
function pricesIn(k, records) {
  return Object.entries(records[k].models).map(([model, now]) => {
    const before = records[k - 1]?.models[model] ?? { weights: CACHE_READ_SHARES.map(() => 0), usd: 0, exact: true };
    const grew = now.weights.map((weight, i) => weight - before.weights[i]);
    return { model, exact: now.exact && before.exact, prices: grew.map((weight) => (now.usd - before.usd) / weight),
      used: grew.every((weight) => weight > 0) };
  }).filter((priced) => priced.used);
}

/**
 * The most a turn's own tokens can have cost, at the prices the counter grew at over span `k`: the dearest model's, every
 * cache write at the 1-hour price, the higher result of the two cache-read prices and, when a reply in the span was a
 * fast one, `FAST_PRICE`.
 */
function mostItCost(turn, k, records, requests) {
  const { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: write1h } = turn.usage;
  const own = weigh({ input, output, cacheRead, write5m: 0, write1h });
  const priced = pricesIn(k, records);
  if (priced.length === 0) return Infinity;
  const most = Math.max(...priced.flatMap(({ prices }) => prices.map((price, i) => own[i] * price)));
  return most * (requestsIn(k, records, requests).some((request) => request.fast) ? FAST_PRICE : 1);
}

/**
 * The turns of span `k` that may hold the chat's running total, each with whether it must. (One saved without tokens may
 * when it saved no fewer dollars than the counter stood at before the span.)
 * In tokens: a running total is at least the counter at the record before the span plus every request made since then and
 * before the turn was saved. The counter also holds usage no transcript shows: the request that compacts a chat, or a
 * helper's whose transcript is missing. A turn holds a total for certain only when it saved more than those requests and
 * all the unshown usage up to the turn's own record. In the first span, what the turns before it spent counts with it:
 * what they saved or, when the span is over and one of them may have saved too much itself, the span's first request (one
 * token when no request shows). In a later span they may be rows saved late, whose usage is in an earlier one.
 * In dollars: a turn holds one when it saved no less than the counter stood at before the span and more than its own
 * tokens can have cost, by `PRICE_MARGIN`. That is not certain when it may have been spent after the last record, at a
 * price no record shows.
 */
function turnsHoldingTotal(span, k, records, requests) {
  const start = records[k - 1] ?? { at: -Infinity, tokens: 0, usd: 0 };
  const since = requests.filter((request) => request.at > start.at);
  const madeBy = (at) => since.reduce((total, request) => total + (request.at <= at ? request.tokens : 0), 0);
  const over = isOver(sum(span), growth(records, k), span.length);
  const holding = new Map();
  let savedBefore = 0;
  let lastBefore = -Infinity;
  for (const turn of span) {
    if (turn.tokens === null) {
      if (turn.usd >= start.usd) holding.set(turn, false);
    } else {
      const made = madeBy(turn.at);
      const own = Math.max(k, recordOf(turn, records));
      const unshown = Math.max(0, records[own].tokens - start.tokens - madeBy(records[own].at));
      const firstRequest = since.length > 0 && since[0].at <= lastBefore ? since[0].tokens : 1;
      const spentInFirst = over ? Math.min(savedBefore, firstRequest) : savedBefore;
      const spentBefore = k === 0 ? spentInFirst : 0;
      if (turn.tokens >= start.tokens + made) holding.set(turn, turn.tokens + spentBefore > made + unshown);
      const mayBeIn = [k, own, ...(mayBelongToNext(turn, own, records, requests) ? [own + 1] : [])];
      const priced = mayBeIn.filter((spanAt) => spanAt < records.length);
      const most = Math.max(...priced.map((spanAt) => mostItCost(turn, spanAt, records, requests)));
      if (turn.usd >= start.usd && turn.usd > most * PRICE_MARGIN + USD_SLACK_PER_TURN) {
        holding.set(turn, holding.get(turn) || priced.length === mayBeIn.length);
      }
    }
    savedBefore += turn.tokens ?? 0;
    lastBefore = turn.at;
  }
  return holding;
}

/**
 * Whether a turn placed at record `k` may instead have saved the chat's running total late, with what it seems to have
 * spent in span `k` spent by a turn that was never saved. The total was then read at some moment in span `k`, or, when
 * an earlier span is short, in any span from the first short one: what the turn really spent is part of what that span
 * is short of, or the turns placed after it each belong a span earlier. A span is out when its record holds less than
 * the counter stood at after the turns before this one. A span that balances only with a turn in `mayHold`, one that
 * may hold a running total itself, counts as short. The requests in a span show each amount the counter stood at there:
 * in tokens when they add up to what it grew by, and in dollars when each one's price is known too. When they do not,
 * any amount up to an earlier span's record is possible. (In span `k` itself that would doubt every turn bigger than
 * those before it.) In dollars alone, the turn's own tokens are right: the requests up to that moment add up to them,
 * and the total is more than they can have cost there (see `turnsHoldingTotal`). `atLeast` is the least the counter can
 * have stood at after the turns before it: the total is more, and in tokens the counter had reached that much before
 * the turn's last request.
 */
function mayBeLateTotal(turn, k, spans, records, requests, atLeast, mayHold) {
  if (turn.tokens === null) return false;
  const [moreTokens, moreUsd] = [turn.tokens > atLeast.tokens, turn.usd > atLeast.usd];
  if (!moreTokens && !moreUsd) return false;
  const stoodAt = (j) => {
    const start = records[j - 1]?.tokens ?? 0;
    if (turn.tokens <= start || turn.tokens > records[j].tokens) return false;
    const made = requestsIn(j, records, requests);
    if (j < k && tokensOf(made) !== growth(records, j).tokens) return true;
    let counter = start;
    return (j < k || turn.tokens < records[k].tokens) && made.some((request) => {
      const before = counter;
      counter += request.tokens;
      return counter === turn.tokens && before >= atLeast.tokens;
    });
  };
  /** Whether the requests just before and at `made[at]` add up to the turn's own tokens. */
  const spentUpTo = (made, at) => {
    let own = 0;
    for (let i = at; i >= 0 && own < turn.tokens; i--) own += made[i].tokens;
    return own === turn.tokens;
  };
  const stoodAtUsd = (j) => {
    const start = records[j - 1]?.usd ?? 0;
    if (turn.usd <= start || turn.usd > records[j].usd + USD_SLACK_PER_TURN) return false;
    const made = requestsIn(j, records, requests);
    const priced = new Map(pricesIn(j, records).filter(({ exact }) => exact)
      .map(({ model, prices }) => [model, prices]));
    if (tokensOf(made) !== growth(records, j).tokens
      || made.some((request) => request.fast || !priced.has(request.model))) return true;
    return CACHE_READ_SHARES.some((_, i) => {
      let counter = start;
      return made.some((request, at) => {
        counter += request.weights[i] * priced.get(request.model)[i];
        return Math.abs(counter - turn.usd) <= USD_SLACK_PER_TURN && spentUpTo(made, at);
      });
    });
  };
  if (moreTokens && stoodAt(k)) return true;
  const short = spans.findIndex((span, j) => j < k && !isOver(sum(span), growth(records, j), span.length)
    && (!balances(sum(span), growth(records, j), span.length) || span.some((other) => mayHold.has(other))));
  if (short < 0) return false;
  const earlier = [...records.keys()].slice(short, k).filter((j) => records[j].tokens >= atLeast.tokens
    && records[j].usd >= atLeast.usd - USD_SLACK_PER_TURN);
  return (moreTokens && earlier.some(stoodAt)) || (moreUsd && earlier.some((j) => stoodAtUsd(j)
    && turn.usd > mostItCost(turn, j, records, requests) * PRICE_MARGIN + USD_SLACK_PER_TURN));
}

/**
 * Whether a turn of span `k` saved less than the counter stood at when it was saved, in tokens and in dollars, so it
 * cannot hold the chat's running total. Each request is priced at what the counter grew by for its model, at the lower
 * result of the two cache-read prices, and the turn must be under that by `PRICE_MARGIN`. A request counts for nothing in
 * dollars when that price is not exact, or when a fast reply of its model is in the span. Nothing is known when the
 * transcripts show more in the span than the counter grew: a process may have been killed before writing its record.
 */
function isUnderCounter(turn, k, records, requests) {
  const start = records[k - 1] ?? { tokens: 0, usd: 0 };
  const since = requestsIn(k, records, requests);
  if (turn.tokens === null || since.reduce((total, request) => total + request.tokens, 0) > growth(records, k).tokens) {
    return false;
  }
  const made = since.filter((request) => request.at <= turn.at);
  const known = pricesIn(k, records).filter(({ model, exact }) => exact
    && !since.some((request) => request.fast && request.model === model));
  const madeUsd = Math.min(...CACHE_READ_SHARES.map((_, i) => made.reduce((total, request) =>
    total + request.weights[i] * (known.find(({ model }) => model === request.model)?.prices[i] ?? 0), 0)));
  return turn.tokens < start.tokens + made.reduce((total, request) => total + request.tokens, 0)
    && turn.usd < start.usd + madeUsd / PRICE_MARGIN;
}

/**
 * The placed turns (see `placeTurns`), without the turns outside the days that may hold a running total. Such a turn
 * would push the days' correct turns out of their spans, or put their spans over.
 */
function placeWithoutOldTotals(turns, records, requests, judged) {
  let kept = turns;
  for (;;) {
    const placed = placeTurns(kept, records, requests);
    const totals = new Set(placed.spans.flatMap((span, k) => {
      const holding = turnsHoldingTotal(span, k, records, requests);
      return span.filter((turn) => !judged(turn) && turn !== turns[0] && holding.has(turn));
    }));
    if (totals.size === 0) return placed;
    kept = kept.filter((turn) => !totals.has(turn));
  }
}

/**
 * The checks for one chat. Turns outside the days are placed and sized too, since they are what a later turn is measured
 * against, but only the days' turns are counted.
 */
function auditChat(allTurns, { records, requests, present }, judged, startsAtZero) {
  const turns = allTurns.filter(hasUsage);
  const found = { over: [], overTurns: 0, holdsTotal: [], couldBeTotal: [], compared: 0, short: 0, before: 0,
    noRecord: 0, noTranscript: 0, forked: 0, dollarsOnly: 0, unshown: 0, late: 0, ruledOut: 0, unchecked: [],
    waiting: [] };
  const { spans, after } = placeWithoutOldTotals(turns, records, requests, judged);
  const comparedTurns = new Set();
  /** Turns the counter held: in a span that is not over. */
  const heldTurns = new Set();
  /** Turns that may hold the chat's running total, but do not have to. */
  const mayHold = new Set();
  /** Why a turn is not compared, and whether a record comes before the span it is in. */
  const notCompared = new Map();
  const leaveOut = (turn, prior, reason, under = false) => notCompared.set(turn, { prior, reason, under });
  after.forEach((turn) => leaveOut(turn, records.length > 0, present ? 'noRecord' : 'noTranscript'));
  // Placed on their own, the days' turns can be over only by what they saved themselves.
  const overAlone = placeTurns(turns.filter(judged), records, requests).spans
    .filter((span, k) => isOver(sum(span), growth(records, k), span.length));
  for (const span of overAlone) {
    found.over.push(span.map((turn) => turn.at));
    found.overTurns += span.length;
  }
  const inOverSpan = new Set(overAlone.flat());
  // The next record will tell where a turn saved just after the last one belongs. Until then, when one was moved past it,
  // the spans at the end that do not balance may hold what it spent, or a running total it made room for.
  const movedPast = after.some((turn) => recordOf(turn, records) === records.length - 1);
  const unsettledFrom = movedPast
    ? spans.findLastIndex((span, k) => balances(sum(span), growth(records, k), span.length)) + 1 : Infinity;
  spans.forEach((span, k) => {
    const grew = growth(records, k);
    const saved = sum(span);
    const audited = span.filter(judged);
    const others = span.filter((turn) => !judged(turn));
    const over = isOver(saved, grew, span.length);
    if (!over) span.forEach((turn) => heldTurns.add(turn));
    const holding = turnsHoldingTotal(span, k, records, requests);
    // Nothing was saved before a chat's first saved turn, so nothing in it is counted twice.
    holding.delete(turns[0]);
    for (const turn of holding.keys()) mayHold.add(turn);
    let reason = null;
    if (over) reason = 'before';
    else if (!balances(saved, grew, span.length)) reason = audited.length > 0 && others.length > 0 ? 'before' : 'short';
    else if (saved.unknown) reason = 'dollarsOnly';
    else if (k === 0 && !startsAtZero) reason = 'forked';
    const waits = (turn) => k >= unsettledFrom || (holding.has(turn) && k === records.length - 1
      && mayBelongToNext(turn, k, records, requests));
    for (const turn of over ? audited : span) {
      if (inOverSpan.has(turn)) continue;
      if (holding.get(turn)) {
        if (judged(turn)) found.holdsTotal.push(turn.at);
      } else if (waits(turn)) leaveOut(turn, k > 0, 'noRecord');
      else if (reason !== null) {
        leaveOut(turn, k > 0, reason, !holding.has(turn) && isUnderCounter(turn, k, records, requests));
      } else if (holding.has(turn)) leaveOut(turn, k > 0, 'unshown');
      else comparedTurns.add(turn);
    }
  });
  /** Smaller in dollars and, when they are known, in tokens. */
  const isUnder = (turn, bound) => turn.usd < bound.usd
    && (turn.tokens === null || (bound.tokens !== null && turn.tokens < bound.tokens));
  /** What the chat's cleared turns that the counter held saved so far, by save time (see check 3). */
  const cleared = { tokens: 0, usd: 0 };
  /**
   * The least the counter can have stood at after the turns so far that it held: each adds what it saved, but one that
   * may itself hold a running total shows only that the counter stood at no less than that.
   */
  const atLeast = { tokens: 0, usd: 0 };
  /** The turn just before, when it was cleared. */
  let clearedJustBefore = null;
  for (const turn of turns) {
    const counted = judged(turn) && turn.claude;
    const k = spans.findIndex((span) => span.includes(turn));
    const late = turn !== turns[0] && k >= 0 && mayBeLateTotal(turn, k, spans, records, requests, atLeast, mayHold);
    if (late) mayHold.add(turn);
    if (late && comparedTurns.delete(turn)) leaveOut(turn, true, 'late');
    else if (late && notCompared.has(turn)) notCompared.get(turn).under = false;
    if (heldTurns.has(turn)) {
      const isTotal = mayHold.has(turn);
      atLeast.tokens = isTotal ? Math.max(atLeast.tokens, turn.tokens ?? 0) : atLeast.tokens + (turn.tokens ?? 0);
      atLeast.usd = isTotal ? Math.max(atLeast.usd, turn.usd) : atLeast.usd + turn.usd;
    }
    let clear = comparedTurns.has(turn);
    if (clear && counted) found.compared++;
    const left = notCompared.get(turn);
    if (left) {
      const clearWithNoRecord = turn === turns[0] ? startsAtZero
        : clearedJustBefore !== null && isUnder(turn, clearedJustBefore);
      clear = left.under || isUnder(turn, cleared) || (!left.prior && clearWithNoRecord);
      if (!clear && judged(turn) && turn.tokens > LARGE_TURN_TOKENS) found.couldBeTotal.push(turn.at);
      if (counted) {
        found[left.reason]++;
        if (clear) found.ruledOut++;
        else found.unchecked.push(turn.at);
        if (!clear && left.reason === 'noRecord') found.waiting.push(turn.at);
      }
    }
    clearedJustBefore = clear ? turn : null;
    if (clear && heldTurns.has(turn)) {
      cleared.tokens += turn.tokens ?? 0;
      cleared.usd += turn.usd;
    }
  }
  return found;
}

async function buildReport({ userData, projectsDir, alsoDir, fromMs, toMs }) {
  const judged = (turn) => turn.at >= fromMs && turn.at < toMs;
  const chats = readSavedTurns(join(userData, 'cost-attribution'));
  const judgedChats = [...chats].filter(([, turns]) => turns.some((turn) => judged(turn) && hasUsage(turn)));
  const allTranscripts = new Map();
  const paths = new Map();
  const helperPaths = new Map();
  const addPath = (byChat, chat, path) => byChat.set(chat, (byChat.get(chat) ?? new Set()).add(path));
  for (const dir of [...transcriptProjectsDirs(userData, projectsDir), ...(alsoDir ? [alsoDir] : [])]) {
    for (const t of listTranscripts(dir)) {
      if (t.kind !== 'main') continue;
      const path = realPathWhilePresent(t.path);
      if (path === null) continue;
      allTranscripts.set(path, t.sessionId);
      addPath(paths, t.sessionId, path);
    }
    for (const [chat, path] of helperTranscripts(dir, judgedChats)) addPath(helperPaths, chat, path);
  }
  const transcripts = new Map();
  await forEachAtOnce(judgedChats, async ([chat]) => {
    transcripts.set(chat, await readTranscript(chat, paths.get(chat) ?? [], helperPaths.get(chat) ?? []));
  });
  const firstMessages = [...transcripts].flatMap(([chat, t]) => [...t.firstMessages].map((id) => [chat, id]));
  const firstSaved = new Map([...chats].map(([chat, turns]) => [chat, turns.find(hasUsage)?.at]));
  const copiedStart = await chatsWithCopiedStart(firstMessages, allTranscripts, firstSaved);

  const total = { turns: 0, claude: 0, compared: 0, short: 0, before: 0, noRecord: 0, noTranscript: 0, forked: 0,
    dollarsOnly: 0, unshown: 0, late: 0, ruledOut: 0, unchecked: 0, waiting: 0, largest: 0, large: 0, overSpans: 0,
    overTurns: 0, overChats: 0, holdsTotal: 0, couldBeTotal: 0 };
  const days = new Set();
  const uncheckedDays = new Set();
  const waitingDays = new Set();
  const day = (at) => new Date(at).toISOString().slice(0, 10);
  for (const [chat, turns] of judgedChats) {
    const inDays = turns.filter((turn) => judged(turn) && hasUsage(turn));
    const t = transcripts.get(chat);
    const startsAtZero = t.firstReplyAt <= firstSaved.get(chat) && !t.derived && !copiedStart.has(chat);
    const found = auditChat(turns, t, judged, startsAtZero);
    total.turns += inDays.length;
    total.claude += inDays.filter((turn) => turn.claude).length;
    for (const key of ['compared', 'short', 'before', 'noRecord', 'noTranscript', 'forked', 'dollarsOnly', 'unshown',
      'late', 'ruledOut']) {
      total[key] += found[key];
    }
    total.unchecked += found.unchecked.length;
    total.waiting += found.waiting.length;
    found.unchecked.forEach((at) => uncheckedDays.add(day(at)));
    found.waiting.forEach((at) => waitingDays.add(day(at)));
    for (const turn of inDays) {
      total.largest = Math.max(total.largest, turn.tokens ?? 0);
      if (turn.tokens > LARGE_TURN_TOKENS) total.large++;
    }
    total.overSpans += found.over.length;
    total.overTurns += found.overTurns;
    if (found.over.length > 0) total.overChats++;
    total.holdsTotal += found.holdsTotal.length;
    total.couldBeTotal += found.couldBeTotal.length;
    [...found.over.flat(), ...found.holdsTotal, ...found.couldBeTotal].forEach((at) => days.add(day(at)));
  }
  let verdict = 'no running totals';
  if (days.size > 0) verdict = 'suspect turns found';
  else if (total.claude === 0 || total.compared < total.claude * MIN_COMPARED_SHARE || total.waiting > 0
    || total.unchecked >= total.claude * MAX_UNCHECKED_SHARE) {
    verdict = 'not enough compared';
  }
  const listDays = (set) => (set.size > 0 ? ` (${[...set].sort().join(', ')})` : '');
  return [
    `Verdict: ${verdict}`,
    `Claude turns since ${day(fromMs)}${Number.isFinite(toMs) ? ` and before ${day(toMs)}` : ''}: `
      + `${total.claude} of ${total.turns}, `
      + `compared with the CLI's counter: ${total.compared}`,
    `Not compared: ${total.short} where the counter grew more than was saved, ${total.before} in a span with turns from `
      + `other days, ${total.noRecord} with no record after them yet, ${total.noTranscript} in chats with no `
      + `transcript here, ${total.forked} before the first record of a chat not shown to start at 0, `
      + `${total.dollarsOnly} in a span with a turn saved without per-model figures, ${total.unshown} that `
      + `usage missing from the transcripts may explain, ${total.late} that may be an earlier turn's running total `
      + `saved late`,
    `Of those, ruled out by size or as a chat's first turn: ${total.ruledOut}; unchecked: ${total.unchecked}`
      + `${listDays(uncheckedDays)}, of them waiting for a record: ${total.waiting}${listDays(waitingDays)}`,
    `Largest turn: ${total.largest} tokens, turns over 300 million: ${total.large}`,
    `Spans where saved turns add up to more than the counter grew: ${total.overSpans} (${total.overTurns} turns, `
      + `${total.overChats} chats)`,
    `Turns that saved no less than the counter stood at, and more than they can have spent: ${total.holdsTotal}`,
    `Turns over 300 million that could be a running total: ${total.couldBeTotal}`,
    `Days with a finding: ${days.size === 0 ? 'none' : [...days].sort().join(', ')}`,
  ].join('\n');
}

const dayStart = (text) => (text ? Date.parse(`${text}T00:00:00Z`) : NaN);
const fromMs = dayStart(arg('from', null));
const toMs = arg('to', null) === null ? Infinity : dayStart(arg('to', null));
if (!Number.isFinite(fromMs) || Number.isNaN(toMs)) {
  console.error('usage: turn-total-audit.mjs --from <YYYY-MM-DD> [--to <YYYY-MM-DD>] [--userdata <dir>] '
    + '[--projects <dir>] [--also <dir>]');
  process.exit(2);
}
const userData = arg('userdata', join(homedir(), 'Library', 'Application Support', 'harness'));
const alsoDir = arg('also', null);
if (alsoDir !== null && !existsSync(alsoDir)) {
  console.error(`turn-total-audit.mjs: no folder at ${alsoDir}`);
  process.exit(2);
}
console.log(await buildReport({ userData, projectsDir: arg('projects', null), alsoDir, fromMs, toMs }));
