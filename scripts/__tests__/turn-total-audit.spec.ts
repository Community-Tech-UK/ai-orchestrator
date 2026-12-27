import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../turn-total-audit.mjs', pathToFileURL(__filename)));
const START = Date.parse('2026-12-11T09:00:00.000Z');
const MILLION = 1_000_000;
/** Seconds in a day. */
const DAY = 24 * 60 * 60;

let root = '';
let userdata = '';
let projects = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'turn-total-audit-'));
  userdata = join(root, 'userdata');
  projects = join(root, 'projects');
  mkdirSync(join(userdata, 'cost-attribution'), { recursive: true });
  mkdirSync(join(projects, 'fixture'), { recursive: true });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const jsonl = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';

/** The report's line on turns that are not compared. */
const ruledOut = (count: number, unchecked: number, waiting: number, days = '') =>
  `Of those, ruled out by size or as a chat's first turn: ${count}; unchecked: ${unchecked}${days}, `
  + `of them waiting for a record: ${waiting}${waiting > 0 ? days : ''}`;

/** The report's line on turns found one by one. */
const holding = (count: number) =>
  `Turns that saved no less than the counter stood at, and more than they can have spent: ${count}`;

/** The report's "Not compared" line. */
function notCompared(counts: { short?: number; before?: number; noRecord?: number; noTranscript?: number;
  forked?: number; dollarsOnly?: number; unshown?: number; late?: number }): string {
  const c = { short: 0, before: 0, noRecord: 0, noTranscript: 0, forked: 0, dollarsOnly: 0, unshown: 0, late: 0,
    ...counts };
  return `Not compared: ${c.short} where the counter grew more than was saved, ${c.before} in a span with turns from `
    + `other days, ${c.noRecord} with no record after them yet, ${c.noTranscript} in chats with no transcript here, `
    + `${c.forked} before the first record of a chat not shown to start at 0, ${c.dollarsOnly} in a span with a turn `
    + `saved without per-model figures, ${c.unshown} that usage missing from the transcripts may explain, `
    + `${c.late} that may be an earlier turn's running total saved late`;
}

/** A turn saved `second` seconds after the start, holding `millions` of tokens and a dollar per million. */
function turn(second: number, millions: number, extra: Record<string, unknown> = {}) {
  return {
    ts: START + second * 1000, source: 'instance-turn', provider: 'claude', sessionId: 'chat',
    usage: { cost: millions },
    modelUsage: { inputTokens: millions * MILLION, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ...extra,
  };
}

/** The transcript lines for the CLI's counter at `second`, dated by a line written `lagMs` earlier. */
function record(second: number, millions: number, lagMs = 0, usd = millions) {
  return [
    { type: 'assistant', timestamp: new Date(START + second * 1000 - lagMs).toISOString() },
    { type: 'cost-state', totalCostUSD: usd, modelUsage: { opus: { inputTokens: millions * MILLION } } },
  ];
}

/** The transcript line for one request at `second`, spending `millions` of tokens. */
function request(second: number, millions: number, id = `request-${second}`) {
  const timestamp = new Date(START + second * 1000).toISOString();
  return { type: 'assistant', timestamp, message: { id, model: 'opus', usage: { input_tokens: millions * MILLION } } };
}

/** A transcript's lines. What its counter grew beyond the requests given is one request, on the record's dated line. */
function transcript(parts: unknown[][]): unknown[] {
  let counted = 0;
  let given = 0;
  return parts.flatMap((part, i) => {
    const lines = part as { type: string; message?: { id?: string; usage?: { input_tokens: number } };
      modelUsage?: { opus?: { inputTokens: number } } }[];
    const requests = new Map<string, number>();
    for (const line of lines) if (line.message?.id) requests.set(line.message.id, line.message.usage?.input_tokens ?? 0);
    for (const tokens of requests.values()) given += tokens;
    const counter = lines.find((line) => line.type === 'cost-state')?.modelUsage?.opus?.inputTokens;
    if (counter === undefined) return lines;
    const rest = counter - counted - given;
    counted = counter;
    given = 0;
    if (rest <= 0) return lines;
    return [{ ...lines[0], message: { id: `rest-${i}`, model: 'opus', usage: { input_tokens: rest } } }, ...lines.slice(1)];
  });
}

/** How a transcript begins, ten days before the start: a first message, with no parent unless given, and its reply. */
function opening(uuid: string, parentUuid: string | null = null) {
  const timestamp = new Date(START - 10 * DAY * 1000).toISOString();
  return [
    { type: 'user', uuid, parentUuid, timestamp },
    { type: 'assistant', uuid: `${uuid}-reply`, parentUuid: uuid, timestamp, message: { usage: { input_tokens: 1 } } },
  ];
}

/** `start` begins the chat's transcript; `others` are more transcripts beside it, by session id. */
function audit(turns: unknown[], records: unknown[][] = [], { start = opening('first'), others = {}, args = [] }:
  { start?: unknown[]; others?: Record<string, unknown[][]>; args?: string[] } = {}): string[] {
  writeFileSync(join(userdata, 'cost-attribution', 'cost-attribution-2026-12-11.jsonl'), jsonl(turns));
  writeFileSync(join(projects, 'fixture', 'chat.jsonl'), jsonl(transcript([start, ...records])));
  for (const [chat, lines] of Object.entries(others)) {
    writeFileSync(join(projects, 'fixture', `${chat}.jsonl`), jsonl(transcript(lines)));
  }
  return execFileSync(process.execPath,
    [script, '--from', '2026-12-11', '--userdata', userdata, '--projects', projects, ...args],
    { encoding: 'utf8' }).trim().split('\n');
}

describe('turn-total-audit', () => {
  it('passes turns that match the counter', () => {
    const lines = audit([turn(60, 10), turn(120, 20)], [record(60, 10), record(120, 30)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
  });

  it('passes correct turns saved two seconds apart, each next to its own record', () => {
    const lines = audit([turn(60, 10), turn(62, 20)], [record(60, 10), record(62, 30)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
  });

  it('passes correct turns whose records are less than a second apart, saved after or just before their own', () => {
    for (const gap of [0.1, 0.5, 0.9, 1, 1.1]) {
      for (const saved of [0.05, -0.05]) {
        const at = [60, 60 + gap, 60 + 2 * gap];
        const turns = [turn(at[0] + saved, 1), turn(at[1] + saved, 2), turn(at[2] + saved, 3)];
        const lines = audit(turns, [record(at[0], 1), record(at[1], 3), record(at[2], 6)]
          .map((lines, i) => [request(at[i] - 0.06, i + 1), ...lines]));
        const what = `records ${gap} s apart, saved ${saved} s after`;
        expect(lines[0], what).toBe('Verdict: no running totals');
        expect(lines[1], what).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
      }
    }
  });

  it('passes a correct turn saved less than a second after the record before its own, however far off its own is', () => {
    for (const own of [61.4, 61.6, 65, 600]) {
      const lines = audit([turn(60.05, 10), turn(60.3, 2), turn(60.5, 3)], [[request(59, 10)], record(60, 10),
        [request(60.2, 2)], [request(60.4, 3)], record(own, 15)]);
      expect(lines[0], `${own}`).toBe('Verdict: no running totals');
      expect(lines[1], `${own}`).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
      // The same when the transcript does not show what the later turns spent.
      const unshown = audit([turn(60.05, 10), turn(60.5, 5)], [], { start: [...opening('first'), request(59, 10),
        ...record(60, 10), ...record(own, 15)] });
      expect(unshown[0], `${own}`).toBe('Verdict: no running totals');
    }
  });

  it('does not report a correct turn saved less than a second after the last record, whose own is not written yet', () => {
    const requests = [[request(59, 10)], record(60, 10), [request(60.4, 5)]];
    const lines = audit([turn(60.05, 10), turn(60.5, 5), ...controls], requests, { others: { controls: controlLines } });
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[2]).toBe(notCompared({ noRecord: 1 }));
    expect(lines[3]).toBe(ruledOut(1, 0, 0));
    // The same when the transcript shows neither of two such turns' requests: the first turn alone matches the record.
    const unshown = audit([turn(60.05, 10), turn(60.3, 2), turn(60.5, 3), ...controls], requests.slice(0, 2),
      { others: { controls: controlLines } });
    expect(unshown[8]).toBe('Days with a finding: none');
    // The counter's 15 saved for those 5 is not cleared. Saved just after a record that holds it, it is found.
    expect(audit([turn(60.05, 10), turn(60.5, 15)], requests)[0]).toBe('Verdict: not enough compared');
    expect(audit([turn(60.05, 10), turn(60.55, 15)], [requests[0], [request(60.4, 5)], record(60.5, 15)])[0])
      .toBe('Verdict: suspect turns found');
    // The first turn was never saved, and the second's tokens cost more than the first's did.
    const dear = audit([turn(-60, 1), turn(60.5, 2, { usage: { cost: 10 } })], [[request(-61, 1)], record(-60, 1),
      ...requests.slice(0, 2), [request(60.4, 2)]]);
    expect(dear[6]).toBe(holding(0));
  });

  it('finds a running total beside a correct turn that a small request after the last record does not explain', () => {
    const run = (turns: unknown[], records: unknown[][]) => audit([...turns, ...controls],
      [[request(59, 10)], record(60, 10), ...records], { others: { controls: controlLines } });
    // The second turn spent 5 and saved the counter, 15. The third spent 12, just before the record; one request of 1
    // follows, too small to be the third turn's.
    const beside = [[request(100, 5)], [request(119, 12)], record(120, 27), [request(120.4, 1)]];
    for (const total of [turn(119.9, 15), turn(120.5, 15), turn(120.5, 15, { usage: { cost: 5 } })]) {
      expect(run([turn(60.05, 10), total, turn(120.55, 12)], beside)[0]).toBe('Verdict: suspect turns found');
    }
    // Two turns saved after the record need as many requests as both spent: the 34 is not the 43's again.
    const both = audit([turn(0.001, 14), turn(0.47, 37), turn(0.471, 34), turn(0.472, 43)], [[request(0, 14)],
      [request(0.018, 23)], [request(0.019, 34)], record(0.02, 71), [request(0.34, 14)], [request(0.36, 29)]]);
    expect(both[0]).toBe('Verdict: suspect turns found');
    // The second turn's 5 are right and its dollars are the first two turns' together. 20 more was never saved.
    const dollars = turn(120.5, 5, { usage: { cost: 15 } });
    const short = [[request(100, 5)], [request(119, 20)], record(120, 35)];
    expect(run([turn(60.05, 10), dollars], [...short, [request(120.4, 1)]])[6]).toBe(holding(1));
    // With a request it may have made after the record, its price is not known: it is not found, and not cleared either.
    const unknown = run([turn(60.05, 10), dollars], [...short, [request(120.4, 5)]]);
    expect(unknown[6]).toBe(holding(0));
    expect(unknown[3]).toBe(ruledOut(0, 1, 1, ' (2026-12-11)'));
    // The next process made a request of 13 before the third turn's row was saved, so that turn may be its. The next record
    // shows it is not.
    const quick = [[request(119.3, 5)], [request(119.6, 12)], record(119.6, 27), [request(120.1, 13)]];
    const waiting = run([turn(60.05, 10), turn(119.9, 15), turn(120.2, 12)], quick);
    expect(waiting[0]).toBe('Verdict: not enough compared');
    expect(waiting[3]).toBe(ruledOut(0, 2, 2, ' (2026-12-11)'));
    expect(run([turn(60.05, 10), turn(119.9, 15), turn(120.2, 12), turn(121, 13)], [...quick, record(120.5, 40)])[0])
      .toBe('Verdict: suspect turns found');
    // The same one record earlier: the third turn's row is late, and the fourth may be the process's after the last record.
    const earlier = (second: number) => run([turn(60.05, 10), turn(119.5, second), turn(180, 12), turn(300.4, 13)],
      [[request(119.3, 5)], [request(119.4, 12)], record(120, 27), [request(299.9, 13)], record(300, 40),
        [request(300.3, 14)]]);
    expect(earlier(15)[0]).toBe('Verdict: not enough compared');
    expect(earlier(5)[0]).toBe('Verdict: no running totals');
  });

  it('takes a record that repeats one less than a second before it as no turn\'s own', () => {
    // The second turn spent 5 and saved the counter, 15. The third's 20 is in the record the last one repeats.
    const repeated = [[request(59, 10)], [request(119, 5)], [request(119.45, 20)], record(119.5, 35), record(119.9, 35)];
    expect(audit([turn(59.8, 10), turn(119.6, 15), turn(120.3, 20)], repeated)[0]).toBe('Verdict: suspect turns found');
    const correct = audit([turn(60.9, 1), turn(62.1, 20)], [record(60, 1), record(60.1, 1), record(62, 21),
      record(62.05, 21)]);
    expect(correct[0]).toBe('Verdict: no running totals');
    expect(correct[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
    // A later repeat still shows that a row saved between the two was late. The last row is late too.
    const late = audit([turn(61.2, 10), turn(201.5, 15), ...controls], [record(60, 10), record(100, 10), [request(199, 15)],
      record(200, 25)], { others: { controls: controlLines } });
    expect(late[0]).toBe('Verdict: no running totals');
  });

  it('does not price a correct turn at the record just before it when its own is over a second off', () => {
    // The second process spent $40 on 40 million tokens and never saved them. The third spent 2 million at $5 a million.
    const counter = (second: number, models: Record<string, [number, number]>) => [
      { type: 'assistant', timestamp: new Date(START + second * 1000).toISOString() },
      { type: 'cost-state', totalCostUSD: Object.values(models).reduce((total, [, usd]) => total + usd, 0),
        modelUsage: Object.fromEntries(Object.entries(models).map(([model, [millions, costUSD]]) =>
          [model, { inputTokens: millions * MILLION, costUSD }])) }];
    const lines = audit([turn(60, 4), turn(61.5, 2, { usage: { cost: 10 } })], [], { start: [...opening('first'),
      request(59.9, 4), ...counter(60, { opus: [4, 4] }), request(60.9, 40), ...counter(61, { opus: [44, 44] }),
      request(61.4, 2), ...counter(65, { opus: [44, 44], dear: [2, 10] })] });
    expect(lines[6]).toBe(holding(0));
    expect(lines[8]).toBe('Days with a finding: none');
  });

  it('finds an over-count saved just after its record when the requests show it was not spent after it', () => {
    // The second turn spent 5 and saved 12, just after its record. The third turn's 40 was never saved, so the next span
    // has room for the 12, but nothing was spent there until long after the 12 was saved.
    const lines = audit([turn(60.05, 10), turn(120.05, 12)], [[request(59, 10)], record(60, 10), [request(119, 5)],
      record(120, 15), [request(599, 40)], record(600, 55)]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 1 (2 turns, 1 chats)');
  });

  it('finds a running total whose record is less than a second after the one before it', () => {
    // The second turn spent 5 and saved the counter, 15. In the second case 20 more, spent at 60.49 s, was never saved: the
    // turn is found when its row was saved before that request, and left not compared when it was saved after.
    for (const [saved, verdict, found] of [[0.05, 'not enough compared', 0], [-0.05, 'suspect turns found', 1]] as const) {
      const turns = [turn(60 + saved, 10), turn(60.5 + saved, 15)];
      const spent = [[request(59, 10), ...record(60, 10)], [request(60.4, 5)]];
      expect(audit(turns, [...spent, record(60.5, 15)])[5], `${saved}`)
        .toBe('Spans where saved turns add up to more than the counter grew: 1 (2 turns, 1 chats)');
      const hidden = audit(turns, [...spent, [request(60.49, 20), ...record(60.5, 35)]]);
      expect(hidden[0], `${saved}`).toBe(`Verdict: ${verdict}`);
      expect(hidden[1], `${saved}`).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 1");
      expect(hidden[6], `${saved}`).toBe(holding(found));
    }
  });

  it('does not price a correct turn at the record before its own when it was saved within a second of both', () => {
    // The second process spent $40 on 40 million tokens and never saved them. The third spent 2 million at $5 a million; its
    // row was saved just before its record, and less than a second after the second's.
    const dear = (lines: ReturnType<typeof record>) => [lines[0], { type: 'cost-state', totalCostUSD: 54, modelUsage: {
      opus: { inputTokens: 44 * MILLION, costUSD: 44 }, dear: { inputTokens: 2 * MILLION, costUSD: 10 } } }];
    const priced = (lines: ReturnType<typeof record>, millions: number) => [lines[0], { type: 'cost-state',
      totalCostUSD: millions, modelUsage: { opus: { inputTokens: millions * MILLION, costUSD: millions } } }];
    const lines = audit([turn(60, 4), turn(61.925, 2, { usage: { cost: 10 } })], [], { start: [...opening('first'),
      request(59.9, 4), ...priced(record(60, 4), 4), request(60.9, 40), ...priced(record(61, 44), 44), request(61.9, 2),
      ...dear(record(62, 46))] });
    expect(lines[6]).toBe(holding(0));
    expect(lines[8]).toBe('Days with a finding: none');
  });

  it('passes a long turn that is smaller than what the chat had already saved', () => {
    const lines = audit([turn(60, 290), turn(120, 290), turn(180, 310)],
      [record(60, 290), [request(119, 290)], record(180, 890)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[4]).toBe('Largest turn: 310000000 tokens, turns over 300 million: 1');
  });

  it('finds a small running total: the saved turns add up to more than the counter', () => {
    // The second turn spent 5 but saved the whole counter, 15.
    const lines = audit([turn(60, 10), turn(120, 15)], [record(120, 15)]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 1 (2 turns, 1 chats)');
    expect(lines[8]).toBe('Days with a finding: 2026-12-11');
  });

  it('does not count a turn as compared when usage the chat never saved could hide a running total', () => {
    // The second turn spent 5 but saved the running total, 15; 15 more was spent later and never saved. With no record
    // beside the second turn, and no line in the transcript for either request, the counter only shows 20 spent between
    // the first and third records.
    const turns = [turn(60, 10), turn(600, 15)];
    const masked = audit(turns, [], { start: [...opening('first'), request(59, 10), ...record(60, 10), ...record(1200, 30)] });
    expect(masked[0]).toBe('Verdict: not enough compared');
    expect(masked[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 1");
    expect(masked[2]).toBe(notCompared({ short: 1 }));
    // With the requests in the transcript, the second turn cannot have spent the 15.
    const shown = audit(turns, [record(60, 10), [request(599, 5)], [request(1199, 15)], record(1200, 30)]);
    expect(shown[0]).toBe('Verdict: suspect turns found');
    expect(shown[6]).toBe(holding(1));
    // A record beside the second turn shows the counter grew 5 while it saved 15.
    const seen = audit([turn(60, 10), turn(600, 15)], [record(60, 10), record(600, 15), record(1200, 30)]);
    expect(seen[0]).toBe('Verdict: suspect turns found');
    // Handed back as if saved late, the 15 leaves the first span over instead.
    expect(seen[5]).toBe('Spans where saved turns add up to more than the counter grew: 1 (2 turns, 1 chats)');
  });

  it('finds a running total that usage the chat never saved would hide from the whole sum', () => {
    // 100 was never saved, so the saved sum never passes the counter; the counter only grew by 25 around the last turn.
    const lines = audit([turn(60, 10), turn(120, 10), turn(180, 125)],
      [record(60, 110), record(120, 120), record(180, 145)]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
    // Handed back as if saved late, the 125 leaves the first span over: 145 saved against 110.
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 1 (3 turns, 1 chats)');
  });

  it('finds a running total that the same amount never saved hides from the sum of its span', () => {
    // The second turn spent 40 and saved the running total, 330. The third turn's 290 was never saved, so the two saved
    // turns add up to exactly the counter's 620.
    const requests = [[request(59, 290)], [request(119, 40)], [request(179, 290)]];
    const large = audit([turn(60, 290), turn(120, 330)], [...requests, record(180, 620)]);
    expect(large[0]).toBe('Verdict: suspect turns found');
    expect(large[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 1");
    expect(large[6]).toBe(holding(1));
    expect(large[8]).toBe('Days with a finding: 2026-12-11');
    // The reply that spent the 40 was streamed: its lines repeat its id, and it is one request.
    const streamed = audit([turn(60, 290), turn(120, 330)],
      [requests[0], [request(118, 1, 'streamed'), request(119, 40, 'streamed')], requests[2], record(180, 620)]);
    expect(streamed[6]).toBe(holding(1));
    // A reply is counted when its last line is written: the next turn's began before the running total, 15, was saved.
    const straddling = audit([turn(60, 10), turn(120, 15)],
      [[request(59, 10)], [request(119, 5)], [request(119.5, 10, 'long'), request(179, 10, 'long')], record(180, 25)]);
    expect(straddling[6]).toBe(holding(1));
    // The same fault after a record, alone in its span: 5 spent, the counter's 15 saved, and 10 never saved.
    const alone = audit([turn(60, 10), turn(120, 15)],
      [record(60, 10), [request(119, 5)], [request(179, 10)], record(180, 25)]);
    expect(alone[0]).toBe('Verdict: suspect turns found');
    expect(alone[6]).toBe(holding(1));
    // One token under the counter it would have to hold, the turn holds no running total.
    const under = turn(120, 0, { usage: { cost: 330 }, modelUsage: { inputTokens: 330 * MILLION - 1, outputTokens: 0,
      cacheReadTokens: 0, cacheWriteTokens: 0 } });
    expect(audit([turn(60, 290), under, turn(180, 290, { modelUsage: { inputTokens: 290 * MILLION + 1, outputTokens: 0,
      cacheReadTokens: 0, cacheWriteTokens: 0 } })], [...requests, record(180, 910)])[6]).toBe(holding(0));
  });

  it('finds a running total in dollars that a later turn, saved without its dollars, hides from the sum', () => {
    // The turns spent $10, $5 and $10. The second saved the counter's $15 and the third saved nothing in dollars.
    const usd = (cost: number) => ({ usage: { cost } });
    const records = [record(60, 10), [request(119, 5)], [request(179, 10)], record(180, 25)];
    const lines = audit([turn(60, 10), turn(120, 5, usd(15)), turn(180, 10, usd(0))], records);
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 2");
    expect(lines[6]).toBe(holding(1));
    // The same with all three turns before the chat's only record.
    const one = audit([turn(60, 10), turn(120, 5, usd(15)), turn(180, 10, usd(0))],
      [[request(59, 10)], records[1], records[2], record(180, 25)]);
    expect(one[0]).toBe('Verdict: suspect turns found');
    expect(one[6]).toBe(holding(1));
    expect(audit([turn(60, 10), turn(120, 5), turn(180, 10)], records)[0]).toBe('Verdict: no running totals');
  });

  it('does not report a turn whose tokens cost more than the others\' beside it', () => {
    // At $1 a million for input, the reply's 1 million output tokens cost $5 and the 100 million read from the cache $5
    // or $10, by model. The counter grew by the second turn's reply and the third turn's reads.
    const kinds = (inputTokens: number, outputTokens: number, cacheReadTokens: number) => ({ modelUsage:
      { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 } });
    for (const readCost of [5, 10]) {
      const lines = audit([turn(60, 1), turn(120, 5, kinds(0, MILLION, 0)), turn(180, readCost, kinds(0, 0, 100 * MILLION))],
        [], { start: [...opening('first'), request(59, 1), ...record(60, 1), request(119, 1), request(179, 100),
          { type: 'assistant', timestamp: new Date(START + 180_000).toISOString() },
          { type: 'cost-state', totalCostUSD: 6 + readCost, modelUsage: { opus: { inputTokens: MILLION,
            outputTokens: MILLION, cacheReadInputTokens: 100 * MILLION } } }] });
      expect(lines[0], `${readCost}`).toBe('Verdict: no running totals');
      expect(lines[1], `${readCost}`).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
    }
  });

  it('reads the requests of a chat\'s helpers, here and in transcripts copied from another computer', () => {
    // The second turn made one request of 1 itself; its helper made one of 29.
    const turns = [turn(60, 10), turn(120, 30)];
    const own = [[request(59, 10)], [request(119, 1)], [request(119.5, 29)], record(120, 40)];
    expect(audit(turns, own)[0]).toBe('Verdict: no running totals');
    const lines = jsonl([opening('first'), own[0], own[1], record(120, 40)].flat());
    const helper = jsonl([request(100, 29)]);
    const also = join(root, 'also');
    for (const [chatDir, args] of [[projects, []], [also, ['--also', also]]] as const) {
      const run = () => execFileSync(process.execPath, [script, '--from', '2026-12-11', '--userdata', userdata,
        '--projects', projects, ...args], { encoding: 'utf8' }).split('\n');
      writeFileSync(join(projects, 'fixture', 'chat.jsonl'), lines);
      for (const folder of ['.', join('workflows', 'run')]) {
        const helpers = join(chatDir, 'fixture', 'chat', 'subagents', folder);
        mkdirSync(helpers, { recursive: true });
        const without = run();
        expect(without[0]).toBe('Verdict: not enough compared');
        expect(without[2]).toBe(notCompared({ unshown: 1 }));
        expect(without[6]).toBe(holding(0));
        writeFileSync(join(helpers, 'agent-1.jsonl'), helper);
        expect(run()[0], folder).toBe('Verdict: no running totals');
        rmSync(join(chatDir, 'fixture', 'chat'), { recursive: true });
      }
    }
  });

  it('does not report a turn that spent more than its transcript shows, as one that compacted its chat did', () => {
    // The request that compacts a chat is in the counter, but no transcript line shows its usage: here 2 of the 30.
    const start = [...opening('first'), request(59, 1), ...record(60, 1), request(119, 28), ...record(120, 31)];
    const compacted = audit([turn(60, 1), turn(120, 30)], [], { start });
    expect(compacted[2]).toBe(notCompared({ unshown: 1 }));
    expect(compacted[6]).toBe(holding(0));
    // The same when the first turn's row is saved late, after the second turn's first request.
    const late = [...opening('first'), request(59, 1), request(62, 14), request(119, 14), ...record(120, 31)];
    const lateRow = audit([turn(65, 1), turn(120, 30)], [], { start: late });
    expect(lateRow[2]).toBe(notCompared({ unshown: 1 }));
    expect(lateRow[6]).toBe(holding(0));
    // It does not hide a running total: 28 and 2 spent, 40 saved, and 10 never saved.
    const total = [...opening('first'), request(59, 10), ...record(60, 10), request(119, 28), request(179, 10),
      ...record(180, 50)];
    expect(audit([turn(60, 10), turn(120, 40)], [], { start: total })[6]).toBe(holding(1));
  });

  it('does not report a running total hidden that way before the start day', () => {
    // The day before, the chat spent 5 and saved the counter, 15, and 10 was never saved. On the start day it spent 5.
    const lines = audit([turn(60 - DAY, 10), turn(120 - DAY, 15), turn(60, 5), ...controls],
      [[request(59 - DAY, 10)], [request(119 - DAY, 5)], [request(179 - DAY, 10)], record(180 - DAY, 25),
        record(60, 30)],
      { others: { controls: controlLines } });
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[6]).toBe(holding(0));
  });

  it('passes a first turn saved after its record when the next turn spent the same', () => {
    const requests = [[request(59, 10)], record(60, 10), [request(119, 10)], record(120, 20)];
    const lines = audit([turn(65, 10), turn(130, 10)], requests);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
  });

  it('finds a span over the counter in tokens alone', () => {
    const lines = audit([turn(60, 10), turn(120, 15, { usage: { cost: 5 } })], [record(120, 15)]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 1 (2 turns, 1 chats)');
  });

  it('finds a running total that shows only in dollars', () => {
    const lines = audit([turn(60, 10), turn(120, 5, { usage: { cost: 15 } })], [record(120, 15)]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
  });

  it('places a turn saved long after its record back with that record when that balances both spans', () => {
    // The first turn's usage is in the first record, but Harness saved it half an hour later.
    const lines = audit([turn(1800, 10), turn(2400, 5), turn(3000, 10)], [record(60, 10), record(3000, 25)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
  });

  it('moves late turns back past a record that holds no new usage', () => {
    // A CLI process ended at 70 seconds without spending; the first turn was saved 30 seconds after its record.
    const lines = audit([turn(90, 10), turn(600, 5)], [record(60, 10), record(70, 10), record(600, 15)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
  });

  it('moves a late batch back to the two records that hold it', () => {
    const lines = audit([turn(650, 10), turn(650.01, 5), turn(1200, 5)],
      [record(60, 10), record(600, 15), record(1200, 20)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
  });

  it('does not move a late turn back when it does not balance the earlier span exactly', () => {
    const lines = audit([turn(1800, 12), turn(3000, 13)], [record(60, 10), record(3000, 25)]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
  });

  it('flags a turn over 300 million that could be the whole total, even with no record after it', () => {
    const lines = audit([turn(60, 10), turn(120, 310)], [record(60, 10)]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[7]).toBe('Turns over 300 million that could be a running total: 1');
  });

  it('passes a very large first turn when the counter agrees with it exactly', () => {
    const lines = audit([turn(60, 310)], [record(60, 310)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 1 of 1, compared with the CLI's counter: 1");
    expect(lines[7]).toBe('Turns over 300 million that could be a running total: 0');
  });

  it('still flags a very large turn that is not compared and is bigger than everything saved before it', () => {
    // 15 counted at the second record was never saved, so the span is short and the 310 is not compared. The transcript
    // does not show what was spent.
    const turns = [turn(60, 100), turn(120, 310)];
    const start = [...opening('first'), request(59, 100), ...record(60, 100), ...record(120, 425)];
    const lines = audit(turns, [], { start });
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[7]).toBe('Turns over 300 million that could be a running total: 1');
    // When it does, the counter stood at 425 when the turn was saved, so the 310 is no running total.
    const shown = audit(turns, [record(60, 100), record(120, 425)]);
    expect(shown[3]).toBe(ruledOut(1, 0, 0));
    expect(shown[7]).toBe('Turns over 300 million that could be a running total: 0');
    // The same tokens saved with the dollars the counter stood at are not ruled out.
    const dollars = audit([turns[0], turn(120, 310, { usage: { cost: 425 } })], [record(60, 100), record(120, 425)]);
    expect(dollars[0]).toBe('Verdict: suspect turns found');
  });

  it('does not clear a turn by requests the counter does not hold', () => {
    const others = { controls: controlLines };
    const turns = [turn(60, 100), turn(180, 110), ...controls];
    // The process that spent 150 was killed, so the counter went on from 100. The next one spent 10 and the turn saved the
    // counter, 110; 105 more was never saved. The transcript shows 260 by the time of the turn; the counter held 110.
    const killed = audit(turns, [record(60, 100), [request(119, 150)], [request(179, 10)], [request(239, 105)],
      record(240, 215)], { others });
    expect(killed[3]).toBe(ruledOut(0, 1, 0, ' (2026-12-11)'));
    // Here the counter holds every request. It stood at 210 when the turn was saved, so the 110 is no running total.
    const held = audit(turns, [record(60, 100), [request(179, 110)], [request(239, 5)], record(240, 215)], { others });
    expect(held[3]).toBe(ruledOut(1, 0, 0));
  });

  it('leaves turns that saved no usage out of the counts', () => {
    const empty = turn(120, 0, { usage: {}, modelUsage: undefined });
    const lines = audit([turn(60, 10), empty], [record(120, 10)]);
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 1 of 1, compared with the CLI's counter: 1");
  });

  it('places a turn saved a moment after the record with it, and not one saved minutes later', () => {
    const lines = audit([turn(60, 10)], [record(60, 10, 50)]);
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 1 of 1, compared with the CLI's counter: 1");
    // 12 is not what the counter grew, so nothing says the record holds it, and 12 could be the 10 before it plus 2.
    const late = audit([turn(540, 12)], [record(60, 10)]);
    expect(late[0]).toBe('Verdict: not enough compared');
    expect(late[2]).toBe(notCompared({ noRecord: 1 }));
    expect(late[3]).toBe(ruledOut(0, 1, 1, ' (2026-12-11)'));
  });

  it('finds a running total handed back into a span that also holds a turn from before the start day', () => {
    // The day before, the chat saved 10 at a counter of 10. On the start day it spent 5 and saved the counter, 15. 100
    // correct turns follow.
    const controls = Array.from({ length: 100 }, (_, i) => turn(120 + 60 * i, 1));
    const controlRecords = Array.from({ length: 100 }, (_, i) => record(120 + 60 * i, 16 + i));
    const lines = audit([turn(60 - DAY, 10), turn(60, 15), ...controls],
      [record(60 - DAY, 10), record(60, 15), ...controlRecords]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 1 (1 turns, 1 chats)');
    expect(lines[8]).toBe('Days with a finding: 2026-12-11');
  });

  /** Nine turns of another chat that each match their own record, so one turn in ten is left to decide the verdict. */
  const controls = Array.from({ length: 9 }, (_, i) => turn(60 * (i + 1), 1, { sessionId: 'controls' }));
  const controlLines = [opening('controls-first'), ...controls.map((_, i) => record(60 * (i + 1), i + 1))];

  it('finds a running total handed back into a span that was over before the start day', () => {
    // Before the start day the chat spent 10 and saved the counter, 110. On the start day it did the same: 120.
    const lines = audit([turn(60 - 2 * DAY, 100), turn(60 - DAY, 110), turn(60, 120), ...controls],
      [record(60 - 2 * DAY, 100), record(60 - DAY, 110), record(60, 120)], { others: { controls: controlLines } });
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 1 (1 turns, 1 chats)');
    expect(lines[8]).toBe('Days with a finding: 2026-12-11');
  });

  it('finds a running total that shares its record with a turn that was over before the start day', () => {
    // The day before, the chat spent 10 and saved 50. On the start day it spent 5 and saved the counter, 15. The only
    // record holds 15. The 50 alone is over it, so the span does not show that the 15 is wrong too: the turn does.
    const turns = [turn(60 - DAY, 50), turn(60, 15), ...controls];
    const others = { controls: controlLines };
    const records = [[request(59 - DAY, 10)], [request(59, 5)], record(60, 15)];
    const lines = audit(turns, records, { others });
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[6]).toBe(holding(1));
    expect(lines[8]).toBe('Days with a finding: 2026-12-11');
    // The same when the transcript does not show the requests.
    const start = [...opening('first'), ...record(60, 15)];
    expect(audit(turns, [], { start, others })[6]).toBe(holding(1));
    // The correct 5 is no finding.
    const correct = audit([turns[0], turn(60, 5), ...controls], records, { others });
    expect(correct[6]).toBe(holding(0));
    expect(correct[8]).toBe('Days with a finding: none');
  });

  it('does not report a correct turn for a running total saved on or after --to', () => {
    // At 23:59 the chat had spent 10 and saved it. Two minutes later it spent 5 and saved the counter, 15.
    const args = ['--to', '2026-12-12'];
    const midnight = 15 * 60 * 60;
    const requests = [[request(midnight - 61, 10)], [request(midnight + 59, 5)]];
    const both = [turn(midnight - 60, 10), turn(midnight + 60, 15)];
    const shared = audit(both, [...requests, record(midnight + 60, 15)], { args });
    expect(shared[3]).toBe(ruledOut(1, 0, 0));
    expect(shared[8]).toBe('Days with a finding: none');
    // Without --to, the running total is found.
    expect(audit(both, [...requests, record(midnight + 60, 15)])[0]).toBe('Verdict: suspect turns found');
    // The same with a record of its own for each turn.
    const own = audit(both, [requests[0], record(midnight - 60, 10), requests[1], record(midnight + 60, 15)], { args });
    expect(own[0]).toBe('Verdict: no running totals');
    // A correct 5 that shares a record with the later running total, 20, is not pushed into the span before it.
    const pushed = audit([turn(60, 10), turn(midnight - 60, 5), turn(midnight + 60, 20)],
      [record(60, 10), [request(midnight - 61, 5)], requests[1], record(midnight + 60, 20)], { args });
    expect(pushed[3]).toBe(ruledOut(1, 0, 0));
    expect(pushed[8]).toBe('Days with a finding: none');
    // An over-count before --to is still found beside one after it.
    const before = audit([turn(60, 10), turn(midnight - 60, 15), turn(midnight + 60, 20)],
      [[request(59, 10)], [request(midnight - 61, 5)], requests[1], record(midnight + 60, 20)], { args });
    expect(before[0]).toBe('Verdict: suspect turns found');
  });

  it('does not report correct turns for a turn from outside the days that shares their record', () => {
    const others = { controls: controlLines };
    const midnight = 15 * 60 * 60;
    const clean = (what: string, lines: string[]) => expect(lines[8], what).toBe('Days with a finding: none');
    // Spent 10, 10 and 5; the last, after --to, saved the counter, 25, and 10 more was never saved.
    clean('a later running total and usage never saved', audit([turn(60, 10), turn(midnight - 60, 10),
      turn(midnight + 60, 25), ...controls], [record(60, 10), [request(midnight - 61, 10)], [request(midnight + 59, 5)],
      [request(midnight + 119, 10)], record(midnight + 120, 35)], { others, args: ['--to', '2026-12-12'] }));
    // The day before, the chat spent 1, then 2 and saved 3. On the start day it spent 20; the transcript shows 16.
    clean('an earlier running total beside a compaction', audit([turn(-DAY, 1), turn(60 - DAY, 3), turn(60, 20), ...controls],
      [], { others, start: [...opening('first'), request(-DAY - 1, 1), request(59 - DAY, 2), request(59, 16),
        ...record(60, 23)] }));
    // Spent 1, 20 (17 shown), 5 and 4 (3 shown); the third, after --to, saved the counter, 26.
    clean('a later running total beside a compaction', audit([turn(60, 1), turn(midnight - 60, 20),
      turn(midnight + 60, 26), turn(midnight + 120, 4), ...controls], [], { others, args: ['--to', '2026-12-12'],
      start: [...opening('first'), request(59, 1), request(midnight - 61, 17), request(midnight + 59, 5),
        request(midnight + 119, 3), ...record(midnight + 120, 30)] }));
    // The turn after --to spent $10 and saved the counter, $12: too close to its own cost to be sure of.
    clean('a later running total in dollars', audit([turn(midnight - 60, 2), turn(midnight + 60, 10, { usage: { cost: 12 } }),
      ...controls], [[request(midnight - 61, 2)], [request(midnight + 59, 10)], record(midnight + 60, 12)],
    { others, args: ['--to', '2026-12-12'] }));
    // The day before, the chat spent 10, then 5 and saved 15. On the start day it spent 20; the transcript shows 8 of it.
    clean('an earlier running total and usage not shown', audit([turn(60 - DAY, 10), turn(120 - DAY, 15), turn(60, 20),
      ...controls], [], { others, start: [...opening('first'), request(59 - DAY, 10), request(119 - DAY, 5),
      request(59, 8), ...record(60, 35)] }));
  });

  it('does not report correct turns pushed into the span before by a turn from outside the days', () => {
    // The second turn shares a record with one after --to that spent $10 and saved the counter's $12: too close to its own
    // cost to be sure of, and too much for that span. $1.50 more was never saved.
    const midnight = 15 * 60 * 60;
    const lines = audit([turn(60, 1), turn(midnight - 60, 1), turn(midnight + 60, 10, { usage: { cost: 12 } }), ...controls],
      [record(60, 1), [request(midnight - 61, 1)], [request(midnight + 59, 10)], [request(midnight + 119, 1.5)],
        record(midnight + 120, 13.5)], { others: { controls: controlLines }, args: ['--to', '2026-12-12'] });
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 0 (0 turns, 0 chats)');
    expect(lines[8]).toBe('Days with a finding: none');
  });

  it('prices each request by what the counter grew by for its model', () => {
    // The day before, Opus read 8 million cached tokens for $2. On the start day it read 40 million for $10 and the turn
    // saved the counter's $12. Then Haiku read 100 million for $10. The one record holds $22.
    const reads = (second: number, millions: number, cost: number) =>
      turn(second, 0, { usage: { cost }, modelUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: millions * MILLION,
        cacheWriteTokens: 0 } });
    const read = (second: number, millions: number, model: string) => ({ type: 'assistant',
      timestamp: new Date(START + second * 1000).toISOString(),
      message: { id: `read-${second}`, model, usage: { cache_read_input_tokens: millions * MILLION } } });
    const start = (opusCost: object, haikuCost: object) => [...opening('first'), read(59 - DAY, 8, 'claude-opus-5-6'), read(59, 40, 'claude-opus-5-6'),
      read(119, 100, 'claude-haiku-4-5'), { type: 'assistant', timestamp: new Date(START + 120_000).toISOString() },
      { type: 'cost-state', totalCostUSD: 22, modelUsage: {
        'claude-opus-5-6': { cacheReadInputTokens: 48 * MILLION, ...opusCost },
        'claude-haiku-4-5': { cacheReadInputTokens: 100 * MILLION, ...haikuCost } } }];
    const run = (saved: number, lines: unknown[]) => audit([reads(60 - DAY, 8, 2), reads(60, 40, saved),
      reads(120, 100, 10), ...controls], [], { start: lines, others: { controls: controlLines } });
    // The turn's $12 is not ruled out, and the Haiku turn is: the counter stood at $22 when its $10 was saved.
    const known = start({ costUSD: 12 }, { costUSD: 10 });
    expect(run(12, known)[3]).toBe(ruledOut(1, 1, 0, ' (2026-12-11)'));
    // Without the dollars of each model, neither is.
    expect(run(12, start({}, {}))[3]).toBe(ruledOut(0, 2, 0, ' (2026-12-11)'));
    expect(run(12, start({}, {}))[0]).toBe('Verdict: not enough compared');
  });

  it('does not count a row saved late as spent in the span it lands in', () => {
    // The first turn's row came 20 seconds after its record. The second turn spent 15, of which the transcript shows 4,
    // and 10 more was never saved.
    const start = [...opening('first'), request(59, 10), ...record(60, 10), request(119, 4), request(179, 10),
      ...record(180, 35)];
    const lines = audit([turn(80, 10), turn(120, 15)], [], { start });
    expect(lines[6]).toBe(holding(0));
    expect(lines[8]).toBe('Days with a finding: none');
  });

  it('does not report a fast reply, which costs more than the same tokens in another', () => {
    const fast = request(119, 4);
    const usage = { ...fast.message.usage, speed: 'fast' };
    const turns = [turn(60, 1), turn(120, 4, { usage: { cost: 8 } }), turn(180, 10)];
    const lines = audit(turns, [record(60, 1), [{ ...fast, message: { ...fast.message, usage } }], [request(179, 10)],
      record(180, 15, 0, 19)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    // One line of the reply is enough to show it was fast, whichever of its lines says so.
    for (const speeds of [['fast', undefined], [undefined, 'fast'], ['fast', 'standard']]) {
      const reply = speeds.map((speed) => ({ ...fast, message: { ...fast.message, usage: { ...fast.message.usage, speed } } }));
      expect(audit(turns, [record(60, 1), reply, [request(179, 10)], record(180, 15, 0, 19)])[0], `${speeds}`)
        .toBe('Verdict: no running totals');
    }
  });

  it('finds a running total whose chat has a record of no usage before it', () => {
    // A CLI process ended before spending. Then the chat spent 10 the day before, and on the start day spent 5 and saved
    // the counter, 15: exactly what the counter grew from that record of 0.
    const lines = audit([turn(60 - DAY, 10), turn(60, 15), ...controls], [record(-2 * DAY, 0), record(60, 15)],
      { others: { controls: controlLines } });
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[6]).toBe(holding(1));
  });

  it('does not blame a turn for an excess that was in its span before the start day', () => {
    // The 15 saved the day before is the running total; all three turns share the chat's only record.
    const lines = audit([turn(60 - 2 * DAY, 10), turn(60 - DAY, 15), turn(60, 5)], [record(60, 20)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[2]).toBe(notCompared({ before: 1 }));
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 0 (0 turns, 0 chats)');
  });

  it('does not measure a turn against saved turns that may be running totals themselves', () => {
    // Before the start day the chat spent 10 and saved the counter, 110. On the start day it spent 10 and saved 120, and
    // no record follows. 120 is less than the 210 saved before it, but only the first 100 is known to be right.
    const lines = audit([turn(60 - 2 * DAY, 100), turn(60 - DAY, 110), turn(60, 120), ...controls],
      [record(60 - 2 * DAY, 100)], { others: { controls: controlLines } });
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[2]).toBe(notCompared({ noRecord: 1 }));
    expect(lines[3]).toBe(ruledOut(0, 1, 1, ' (2026-12-11)'));
  });

  it('does not measure a turn against saved turns that a killed process left out of the counter', () => {
    // The process that ran the 50 was killed before writing its record, so the next one counted on from 100. It spent 10
    // and saved the counter, 110, which is less than the 150 saved before it. No record follows yet.
    const lines = audit([turn(60, 100), turn(120, 50), turn(600, 110), ...controls], [record(60, 100)],
      { others: { controls: controlLines } });
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[3]).toBe(ruledOut(1, 1, 1, ' (2026-12-11)'));
  });

  it('measures the turns of a chat with no record against the cleared turn just before', () => {
    const lines = (...turns: unknown[]) => audit([...turns, ...controls], [], { others: { controls: controlLines } });
    // Had the counter held the 10, a running total would be more; had it lost the 10, it started again from 0.
    expect(lines(turn(60, 10), turn(120, 5))[3]).toBe(ruledOut(2, 0, 0));
    // The 15 could be the counter after a turn of 5.
    expect(lines(turn(60, 10), turn(120, 15))[3]).toBe(ruledOut(1, 1, 1, ' (2026-12-11)'));
    // The process that ran the 100 was killed; the next one spent 50, then 10 and saved its counter, 60.
    expect(lines(turn(60, 100), turn(120, 50), turn(180, 60))[3]).toBe(ruledOut(2, 1, 1, ' (2026-12-11)'));
    // The 20 may be a running total itself, so it is no measure for the 15.
    expect(lines(turn(60, 10), turn(120, 20), turn(180, 15))[3]).toBe(ruledOut(1, 2, 2, ' (2026-12-11)'));
    // Nor is the 10 before it a measure for the 5: only the turn just before is.
    expect(lines(turn(60, 10), turn(120, 20), turn(180, 5))[3]).toBe(ruledOut(1, 2, 2, ' (2026-12-11)'));
    // The tokens of the turn before are not known.
    const dollars = turn(60, 0, { usage: { cost: 10 }, modelUsage: undefined });
    expect(lines(dollars, turn(120, 5))[3]).toBe(ruledOut(1, 1, 1, ' (2026-12-11)'));
  });

  it('measures a turn in dollars as well as in tokens', () => {
    // The second turn spent 5 but saved the counter's 15: in dollars, its tokens right or not known, or in tokens.
    const seconds = [turn(120, 5, { usage: { cost: 15 } }), turn(120, 5, { usage: { cost: 15 }, modelUsage: undefined }),
      turn(120, 15, { usage: { cost: 5 } })];
    for (const second of seconds) {
      const lines = audit([turn(60, 10), second, ...controls],
        [record(60, 10)], { others: { controls: controlLines } });
      expect(lines[0]).toBe('Verdict: not enough compared');
      expect(lines[3]).toBe(ruledOut(0, 1, 1, ' (2026-12-11)'));
    }
  });

  it('does not measure a turn over 300 million against a turn that may be a running total', () => {
    // The 250 is not compared and is bigger than the 100 before it, so it is no measure for the 310 after it.
    const lines = audit([turn(60, 100), turn(120, 250), turn(180, 310)], [record(60, 100)]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
    expect(lines[7]).toBe('Turns over 300 million that could be a running total: 1');
  });

  it('does not take a transcript with no conversation from its beginning as a chat that started at 0', () => {
    const first = [turn(60, 5), ...controls];
    const verdict = (start: unknown[]) => audit(first, [], { start, others: { controls: controlLines } });
    // A whole transcript shows the chat started at 0, so its first saved turn holds nothing from before.
    expect(verdict(opening('first'))[0]).toBe('Verdict: no running totals');
    const [message, reply] = opening('first');
    const starts = {
      'a line about the chat, with no message': [{ type: 'last-prompt', lastPrompt: 'hello', sessionId: 'chat' }],
      'a first message and no reply': [message],
      'a reply with no usage': [message, { ...reply, message: {} }],
      'a part that begins with a later message': opening('later', 'missing'),
      'a part that begins where the chat was compacted': [{ type: 'system', subtype: 'compact_boundary', uuid: 'compact',
        parentUuid: null, logicalParentUuid: 'missing' }, ...opening('later', 'compact')],
      'the same after a line with no parent': [{ type: 'attachment', uuid: 'note', parentUuid: null }, { type: 'system',
        subtype: 'compact_boundary', uuid: 'compact', parentUuid: null, logicalParentUuid: 'missing' },
      ...opening('later', 'compact')],
      'a reply written after the first saved turn':
        [message, { ...reply, timestamp: new Date(START + DAY * 1000).toISOString() }],
    };
    for (const [what, start] of Object.entries(starts)) {
      const lines = verdict(start);
      expect(lines[0], what).toBe('Verdict: not enough compared');
      expect(lines[3], what).toBe(ruledOut(0, 1, 1, ' (2026-12-11)'));
    }
  });

  it('reads transcripts copied from another computer with --also', () => {
    const elsewhere = { sessionId: 'elsewhere' };
    const turns = [turn(60, 10), turn(60, 10, elsewhere), turn(120, 20, elsewhere)];
    const also = join(root, 'also');
    mkdirSync(join(also, 'fixture'), { recursive: true });
    writeFileSync(join(also, 'fixture', 'elsewhere.jsonl'),
      jsonl(transcript([opening('elsewhere-first'), record(60, 10), record(120, 30)])));
    expect(audit(turns, [record(60, 10)])[2]).toBe(notCompared({ noTranscript: 2 }));
    const lines = audit(turns, [record(60, 10)], { args: ['--also', also] });
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
    expect(() => audit(turns, [], { args: ['--also', join(root, 'missing')] })).toThrow('no folder at');
  });

  it('does not judge a span that also holds turns from before the start day', () => {
    // The 15 saved before the start day is the over-count; the correct 5 after it shares its span.
    const lines = audit([turn(60 - 2 * DAY, 10), turn(120 - 2 * DAY, 15), turn(60, 5)],
      [record(60 - 2 * DAY, 10), record(60, 20)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    // The 15 is handed back to the earlier span, which is not judged; the 5 is left short.
    expect(lines[2]).toBe(notCompared({ short: 1 }));
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 0 (0 turns, 0 chats)');
  });

  it('does not count a forked chat\'s first span from 0: its counter starts with its parent\'s usage', () => {
    // The fork inherited 10 and spent 5, but its first turn saved 15. Counted from 0 that would balance.
    const derived = [{ type: 'derived-from', sessions: [{ type: 'claude_code_session', id: 'parent', via: 'fork' }] }];
    const lines = audit([turn(60, 15)], [derived, record(60, 15)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 1 of 1, compared with the CLI's counter: 0");
    expect(lines[2]).toBe(notCompared({ forked: 1 }));
    expect(lines[3]).toBe(ruledOut(0, 1, 0, ' (2026-12-11)'));
  });

  it('knows a fork with no derived-from line by its copy of another chat\'s first message', () => {
    const lines = audit([turn(60, 15)], [record(60, 15)], { others: { parent: [opening('first')] } });
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[2]).toBe(notCompared({ forked: 1 }));
  });

  it('knows a fork by its first message even when a second copy of its transcript holds only a later part', () => {
    const lines = audit([turn(60, 15)], [record(60, 15)], { others: { parent: [opening('first')] } });
    expect(lines[2]).toBe(notCompared({ forked: 1 }));
    for (const folder of ['a-before', 'z-after']) {
      for (const parent of ['first-reply', null]) {
        mkdirSync(join(projects, folder), { recursive: true });
        writeFileSync(join(projects, folder, 'chat.jsonl'), jsonl(opening('later', parent)));
        expect(audit([turn(60, 15)], [record(60, 15)])[2], `${folder} ${parent}`).toBe(notCompared({ forked: 1 }));
        rmSync(join(projects, folder), { recursive: true });
      }
    }
  });

  it('counts a chat from 0 when its derived-from line names only itself', () => {
    const lines = audit([turn(60, 15)], [[{ type: 'derived-from', sessions: [{ id: 'chat' }] }], record(60, 15)]);
    expect(lines[0]).toBe('Verdict: no running totals');
  });

  it('still counts a chat from 0 when the only copy of its first message is in its own later fork', () => {
    const fork = { ...turn(600, 5), sessionId: 'fork' };
    const lines = audit([turn(60, 10), turn(120, 5), fork], [record(60, 10), record(120, 15)],
      { others: { fork: [opening('first'), record(600, 20)] } });
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 2");
    // The fork's own first span is short by the 15 it inherited, as a correctly saved fork is.
    expect(lines[2]).toBe(notCompared({ short: 1 }));
  });

  it('knows a fork Harness saved no turn of by its derived-from line', () => {
    const fork = [opening('first'), [{ type: 'derived-from', sessions: [{ id: 'chat' }] }]];
    expect(audit([turn(60, 15)], [record(60, 15)], { others: { fork } })[0]).toBe('Verdict: no running totals');
  });

  it('does not move a turn that matches its own record to fill an earlier gap', () => {
    // The 5 the counter grew by at 120 seconds was never saved, and the turn at 180 seconds saved 5 of the 10 its own
    // record grew by. Moved back, it would fill the first gap and hide the second.
    const lines = audit([turn(60, 10), turn(180, 5)], [record(60, 10), record(120, 15), record(180, 25)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 1");
    expect(lines[2]).toBe(notCompared({ short: 1 }));
  });

  it('moves a late turn saved with dollars and no per-model figures back by its dollars', () => {
    // The first record holds 10 tokens and $10, the second 20 and $15. The first turn's row, $10 with no per-model
    // figures, was saved 20 seconds late.
    const dollars = turn(80, 0, { usage: { cost: 10 }, modelUsage: undefined });
    const lines = audit([dollars, turn(120, 10, { usage: { cost: 5 } })],
      [record(60, 10, 0, 10), record(120, 20, 0, 15)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 1");
    expect(lines[2]).toBe(notCompared({ dollarsOnly: 1 }));
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 0 (0 turns, 0 chats)');
  });

  it('does not call a chat clean while a turn that could be its running total waits for a record', () => {
    const turns = Array.from({ length: 9 }, (_, i) => turn(60 * (i + 1), 10));
    const records = Array.from({ length: 9 }, (_, i) => record(60 * (i + 1), 10 * (i + 1)));
    // The tenth turn spent 10 but saved the running total, 100; the CLI has not written its record yet.
    const total = audit([...turns, turn(600, 100)], records);
    expect(total[0]).toBe('Verdict: not enough compared');
    expect(total[1]).toBe("Claude turns since 2026-12-11: 10 of 10, compared with the CLI's counter: 9");
    expect(total[3]).toBe(ruledOut(0, 1, 1, ' (2026-12-11)'));
    // Saved correctly, the tenth turn is smaller than the counter before it.
    const correct = audit([...turns, turn(600, 10)], records);
    expect(correct[0]).toBe('Verdict: no running totals');
    expect(correct[3]).toBe(ruledOut(1, 0, 0));
  });

  it('leaves out turns saved on or after --to, such as a running chat\'s turns on the day of the run', () => {
    const turns = Array.from({ length: 9 }, (_, i) => turn(60 * (i + 1), 10));
    const records = Array.from({ length: 9 }, (_, i) => record(60 * (i + 1), 10 * (i + 1)));
    const lines = audit([...turns, turn(DAY + 60, 100)], records, { args: ['--to', '2026-12-12'] });
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11 and before 2026-12-12: 9 of 9, compared with the CLI's counter: 9");
  });

  it('does not call a chat clean when 1 Claude turn in 100 is unchecked', () => {
    // 99 turns each match their record; the 100th grew more than was saved and is bigger than everything before it.
    const turns = Array.from({ length: 99 }, (_, i) => turn(60 * (i + 1), 1));
    const records = Array.from({ length: 99 }, (_, i) => record(60 * (i + 1), i + 1));
    // The transcript does not show what was spent for it.
    const start = transcript([opening('first'), ...records]);
    const lines = audit([...turns, turn(6000, 120)], [], { start: [...start, ...record(6000, 300)] });
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[3]).toBe(ruledOut(0, 1, 0, ' (2026-12-11)'));
  });

  it('does not take a chat\'s first saved turn as clean when a record before it shows usage already counted', () => {
    // 10 was counted before Harness saved anything; the first saved turn spent 5 and saved the counter, 15.
    const lines = audit([turn(1100, 15)], [record(1000, 10)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[3]).toBe(ruledOut(0, 1, 1, ' (2026-12-11)'));
  });

  it('does not clear a running total saved late, after a record its turn never reached', () => {
    // The second turn spent 5 and saved the counter at its record, 15, a minute late: after the next record, 40.
    const lines = audit([turn(1060, 10), turn(1182, 15), turn(1185, 25)],
      [record(1060, 10), record(1120, 15), record(1180, 40)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[3]).toBe(ruledOut(0, 2, 2, ' (2026-12-11)'));
  });

  it('moves back a chain of correct rows each saved late, before the next turn\'s row', () => {
    const lines = audit([turn(90, 10), turn(150, 20), turn(180, 5)], [record(60, 10), record(120, 30), record(180, 35)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
  });

  it('hands a late row back to its own span when an earlier span lost a row', () => {
    // The 30 counted at the second record was never saved; the second turn's row was saved 10 seconds late.
    const lines = audit([turn(60, 10), turn(190, 10), turn(240, 20)],
      [record(60, 10), record(120, 40), record(180, 50), record(240, 70)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
    expect(lines[5]).toBe('Spans where saved turns add up to more than the counter grew: 0 (0 turns, 0 chats)');
  });

  it('hands back a late row when the last row is late too, or its span also lost usage', () => {
    const tailLate = audit([turn(90, 10), turn(125, 5)], [record(60, 10), record(120, 15)]);
    expect(tailLate[0]).toBe('Verdict: no running totals');
    expect(tailLate[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
    // Two rows flushed together after the second record, and the last row a few seconds late.
    // The 50 is handed back two spans, and the 10 and 20 each to their own.
    const flushed = audit([turn(130, 50), turn(135, 10), turn(185, 20)], [record(60, 50), record(120, 60), record(180, 80)]);
    expect(flushed[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
    expect(flushed[5]).toBe('Spans where saved turns add up to more than the counter grew: 0 (0 turns, 0 chats)');
    // 3 counted at the second record was never saved.
    const lost = audit([turn(90, 10), turn(120, 5)], [record(60, 10), record(120, 18)]);
    expect(lost[2]).toBe(notCompared({ short: 1 }));
    expect(lost[5]).toBe('Spans where saved turns add up to more than the counter grew: 0 (0 turns, 0 chats)');
  });

  it('gives a row saved after the last record to the last span, not to an earlier gap of the same size', () => {
    // 5 was counted at each of the second and third records; one 5 was saved, two seconds after the third.
    const lines = audit([turn(0, 10), turn(122, 5)], [record(0, 10), record(60, 15), record(120, 20)]);
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
    // The last span grew 7 and the earlier gap 5: the 5 cannot be the last span's, and it does not go to the gap.
    const gap = audit([turn(0, 10), turn(122, 5)], [record(0, 10), record(60, 15), record(120, 22)]);
    expect(gap[0]).toBe('Verdict: not enough compared');
    expect(gap[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 1");
    expect(gap[2]).toBe(notCompared({ noRecord: 1 }));
    // Two late rows, one for each of the last two spans, are both placed.
    const both = audit([turn(0, 10), turn(122, 5), turn(123, 7)], [record(0, 10), record(60, 15), record(120, 22)]);
    expect(both[0]).toBe('Verdict: no running totals');
    expect(both[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
  });

  it('does not take a running total saved late as a later turn that was never saved and spent the same', () => {
    // The turns spent 10, 5 and 15. The second saved the counter, 15, late; the third was never saved.
    const records = [record(1, 10), record(3, 15), record(5, 30)];
    for (const saved of [5.5, 7]) {
      const lines = audit([turn(1, 10), turn(saved, 15)], records);
      expect(lines[0], `${saved}`).toBe('Verdict: not enough compared');
      expect(lines[1], `${saved}`).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 1");
      expect(lines[2], `${saved}`).toBe(notCompared({ late: 1 }));
      expect(lines[3], `${saved}`).toBe(ruledOut(0, 1, 0, ' (2026-12-11)'));
    }
    // The same when the third turn spent more than the total, so its span is short too.
    const short = audit([turn(1, 10), turn(4.5, 15)], [records[0], records[1], [request(4, 16)], record(5, 31)]);
    expect(short[2]).toBe(notCompared({ short: 1 }));
    expect(short[3]).toBe(ruledOut(0, 1, 0, ' (2026-12-11)'));
    // The same in dollars alone: the third turn spent 5 tokens too, on a dearer model.
    const dollars = audit([turn(1, 10), turn(7, 5, { usage: { cost: 15 } })],
      [record(1, 10), record(3, 15), record(5, 20, 0, 30)]);
    expect(dollars[2]).toBe(notCompared({ late: 1 }));
    // Too small to be the counter at the second record, it can only be the third turn's own.
    const own = audit([turn(1, 10), turn(7, 9)], [record(1, 10), record(3, 15), record(5, 24)]);
    expect(own[0]).toBe('Verdict: no running totals');
    expect(own[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
  });

  it('compares correct turns bigger than all before them after a turn that was never saved', () => {
    // The turns spent 10, 20, 12, 25 and 40; the second was never saved. The counter never stood at 12, 25 or 40.
    const records = [record(60, 10), record(120, 30), record(180, 42), record(240, 67), record(300, 107)];
    const lines = audit([turn(60, 10), turn(180, 12), turn(240, 25), turn(300, 40)], records);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 4 of 4, compared with the CLI's counter: 4");
    // The same when the turn after the lost one ran on a dearer model: the counter never stood at $60.
    const dearer = audit([turn(60, 10), turn(180, 12, { usage: { cost: 60 } })],
      [record(60, 10), record(120, 110), record(180, 122, 0, 170)]);
    expect(dearer[0]).toBe('Verdict: no running totals');
    expect(dearer[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
    // The same when the lost turn made many small requests, so that the counter did pass $60, by none of 12 tokens.
    const small = audit([turn(60, 10), turn(180, 12, { usage: { cost: 60 } })], [record(60, 10),
      ...Array.from({ length: 20 }, (_, i) => [request(70 + i, 5)]), record(120, 110), record(180, 122, 0, 170)]);
    expect(small[0]).toBe('Verdict: no running totals');
    // When the transcript does not show what the lost turn spent, the counter may have stood at any of them.
    const unshown = audit([turn(60, 10), turn(180, 12)], [], { start: [...opening('first'),
      ...transcript([record(60, 10)]), ...record(120, 30), request(170, 12), ...record(180, 42)] });
    expect(unshown[2]).toBe(notCompared({ late: 1 }));
  });

  it('does not take a late running total as clean when the rows before it can each belong a span earlier', () => {
    // The first row, 1.5 seconds late, matches the third span as well as its own; the second turn spent 5 and saved 15.
    const shifted = audit([turn(2.6, 10), turn(71, 15), turn(126, 5)],
      [record(1, 10), record(1.2, 15), record(61, 25), [request(121, 15)], record(126, 45)]);
    expect(shifted[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 2");
    expect(shifted[2]).toBe(notCompared({ late: 1 }));
    expect(shifted[3]).toBe(ruledOut(0, 1, 0, ' (2026-12-11)'));
  });

  it('does not take a late running total as clean when a turn never saved is in its own span', () => {
    // The turns spent 10, 5 and 10. The second saved the counter, 15, late; the third, in the same span, was never saved.
    const records = [record(1, 10), [request(3, 5)], [request(5, 10)], record(5, 25)];
    const lines = audit([turn(1, 10), turn(7, 15)], records);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[2]).toBe(notCompared({ late: 1 }));
    expect(lines[3]).toBe(ruledOut(0, 1, 0, ' (2026-12-11)'));
    // Its requests show no moment when the counter stood at 16: the turn spent that.
    const own = audit([turn(1, 10), turn(7, 16)], [record(1, 10), [request(3, 5)], [request(5, 11)], record(5, 26)]);
    expect(own[0]).toBe('Verdict: no running totals');
  });

  it('compares a correct first turn saved after the second turn\'s row', () => {
    // The counter stood at 57 by the first turn's own request, before it held the 51 that was saved first.
    const lines = audit([turn(62.1, 51), turn(68, 57)], [[request(60, 57)], [request(62, 51)], record(62, 108)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
  });

  it('compares a turn whose dollars the counter stood at only before the turns saved before it', () => {
    // The second turn, never saved, took the counter from $10 to $30. The fourth, on a dearer model, cost $30.
    const lines = audit([turn(60, 10), turn(180, 8), turn(240, 5, { usage: { cost: 30 } })],
      [record(60, 10), record(120, 30), record(180, 38), record(240, 43, 0, 68)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
  });

  it('does not doubt a turn in dollars that its own tokens can have cost', () => {
    // The second turn, never saved, is not in the transcript. The third, $11, is more than all saved before it.
    const lines = audit([turn(60, 10), turn(180, 9.5, { usage: { cost: 11 } })], [], { start: [...opening('first'),
      ...transcript([record(60, 10)]), ...record(120, 30), request(170, 9.5), ...record(180, 39.5, 0, 41)] });
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
  });

  it('does not doubt a turn for a span whose record holds less than was saved before the turn', () => {
    // The first span lost usage, some of it missing from the transcript, and ended at 10M/$10. The third turn's $8 is less
    // than that, but by then 41M tokens were saved.
    const start = [...opening('first'), request(50, 1), request(55, 8), ...record(60, 10), request(120, 40),
      ...record(120, 50, 0, 14), request(180, 1), ...record(180, 51, 0, 22)];
    const tokens = audit([turn(60, 1), turn(120, 40, { usage: { cost: 4 } }), turn(180, 1, { usage: { cost: 8 } })], [],
      { start });
    expect(tokens[2]).toBe(notCompared({ short: 1 }));
    // Here $51 was saved before the third turn, by a row with no per-model figures.
    const usd = audit([turn(60, 1), turn(120, 0, { usage: { cost: 50 }, modelUsage: undefined }), turn(180, 5)], [],
      { start: [...opening('first'), request(50, 1), request(55, 7), ...record(60, 10), request(120, 50),
        ...record(120, 60), request(180, 5), ...record(180, 65)] });
    expect(usd[2]).toBe(notCompared({ short: 1, dollarsOnly: 1 }));
  });

  it('does not take a late row as clean when it fits only before a turn saved earlier', () => {
    // Either the first turn spent 10 and was saved after the second, or the turns spent 5, 5 and 5, the second saved the
    // counter, 10, late, and the third was never saved.
    const lines = audit([turn(63.9, 5), turn(64, 10)], [record(61, 10), record(63, 15)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[3]).toBe(ruledOut(0, 1, 1, ' (2026-12-11)'));
  });

  it('does not take one running total as usage that makes a second one too small to be a total', () => {
    // The turns spent 10, 5, 6, 15 and 21. The second and third saved the counter, 15 and 21; the last two were lost.
    const late = audit([turn(60, 10), turn(300, 15), turn(301, 21)],
      [record(60, 10), record(120, 15), record(130, 21), record(200, 36), record(250, 57)]);
    expect(late[2]).toBe(notCompared({ late: 2 }));
    expect(late[3]).toBe(ruledOut(0, 2, 0, ' (2026-12-11)'));
    // The turns spent 5, 5, 5, 15 and 15. The second and third saved the counter, 10 and 15; the last two were lost.
    const filled = audit([turn(61, 5), turn(62.2, 10), turn(66.2, 15)], [record(60, 5), [request(61.5, 5)],
      [request(62, 5)], record(62.1, 15), record(65.1, 30), record(65.2, 45)]);
    expect(filled[2]).toBe(notCompared({ late: 2 }));
    // The first of the two was saved on time, beside usage no transcript shows.
    const onTime = audit([turn(60, 10), turn(119, 15), turn(200, 18)], [], { start: [...opening('first'),
      ...transcript([record(60, 10)]), ...record(120, 30), request(170, 18), ...record(180, 48)] });
    expect(onTime[2]).toBe(notCompared({ short: 1, late: 1 }));
    expect(onTime[3]).toBe(ruledOut(0, 2, 0, ' (2026-12-11)'));
  });

  it('does not place a row before one saved earlier, or in a span that began after it was saved', () => {
    // The turns spent 10, 20, 10 and 40; the first and last were lost. The third matches the first record too.
    const order = audit([turn(1.35, 20), turn(1.65, 10)], [record(1, 10), record(1.3, 30), record(1.6, 80)]);
    expect(order[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 1");
    expect(order[2]).toBe(notCompared({ short: 1 }));
    // Both rows were saved before the first record, which holds 10. The 5 the counter grew by next came later.
    const early = audit([turn(30, 10), turn(50, 5), turn(182, 8)], [record(60, 10), record(120, 15), record(180, 23)]);
    expect(early[0]).toBe('Verdict: suspect turns found');
  });

  it('does not hide a running total by placing a row after the last record that a span already held', () => {
    // The turns spent 10, 5, 4 and 6. The second saved the counter, 15, and the last row was saved two seconds late.
    const lines = audit([turn(60, 10), turn(120, 15), turn(180, 4), turn(302, 6)], [record(60, 10), record(300, 25)]);
    expect(lines[0]).toBe('Verdict: suspect turns found');
    // The turns spent 6, 5, 1 and 5; the second saved 11, and the first three rows were saved just after the last record.
    const flushed = audit([turn(9.5, 6), turn(9.6, 11), turn(9.7, 1), turn(16, 5)], [record(2.5, 6), record(9, 17)]);
    expect(flushed[0]).toBe('Verdict: suspect turns found');
  });

  it('does not clear a late running total by size when a turn before the start day put its span over', () => {
    // 10 was spent the day before. The second turn spent 5 and saved the counter, 15, late; the third was never saved.
    const lines = audit([turn(-DAY, 10), turn(130, 15)],
      [[request(-DAY, 10)], [request(119, 5)], [request(125, 6)], record(180, 21)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[2]).toBe(notCompared({ before: 1 }));
    expect(lines[3]).toBe(ruledOut(0, 1, 0, ' (2026-12-11)'));
  });

  it('places correct rows saved in order when the first is nearer to the second record', () => {
    for (const second of [1.4, 2.4, 3.9]) {
      const lines = audit([turn(1.35, 17), turn(second, 22)], [record(1, 17), record(1.25, 39)]);
      expect(lines[0], `${second}`).toBe('Verdict: no running totals');
      expect(lines[1], `${second}`).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
    }
    // The second turn was never saved, so the second record cannot balance; the first still matches its own.
    const lost = audit([turn(1.35, 17), turn(5, 11)], [record(1, 17), record(1.25, 39), record(5, 50)]);
    expect(lost[0]).toBe('Verdict: no running totals');
    expect(lost[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
  });

  it('places every row saved after the last record when each one fills a span', () => {
    // Both processes had ended, and both records were written, before either row was saved.
    const two = audit([turn(130, 10), turn(131, 10)], [record(60, 10), record(120, 20)]);
    expect(two[0]).toBe('Verdict: no running totals');
    expect(two[1]).toBe("Claude turns since 2026-12-11: 2 of 2, compared with the CLI's counter: 2");
    // The same with a span between them that a row on time already fills, and one that grew by nothing.
    const mixed = audit([turn(60, 10), turn(250, 20), turn(251, 20)],
      [record(60, 10), record(120, 30), record(180, 30), record(240, 50)]);
    expect(mixed[0]).toBe('Verdict: no running totals');
    expect(mixed[1]).toBe("Claude turns since 2026-12-11: 3 of 3, compared with the CLI's counter: 3");
  });

  it('moves back a row saved just over a second after the last record', () => {
    const lines = audit([turn(61.7, 10)], [record(60, 10)]);
    expect(lines[0]).toBe('Verdict: no running totals');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 1 of 1, compared with the CLI's counter: 1");
  });

  it('counts a chat with no transcript here as unchecked but not waiting: no record will come', () => {
    const lines = audit([turn(60, 10), turn(120, 10, { sessionId: 'elsewhere' })], [record(60, 10)]);
    expect(lines[2]).toBe(notCompared({ noTranscript: 1 }));
    expect(lines[3]).toBe(ruledOut(0, 1, 0, ' (2026-12-11)'));
  });

  it('does not judge turns before the start day, or call a chat with no records clean', () => {
    const early = turn(60, 500, { ts: START - 2 * 24 * 60 * 60_000 });
    const lines = audit([early, turn(120, 10)]);
    expect(lines[0]).toBe('Verdict: not enough compared');
    expect(lines[1]).toBe("Claude turns since 2026-12-11: 1 of 1, compared with the CLI's counter: 0");
  });
});
