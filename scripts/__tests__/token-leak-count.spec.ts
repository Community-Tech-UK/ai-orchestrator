import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  analyseFirstRequests,
  argumentError,
  classifyFirstRequestGroup,
  firstRequestVerdict,
  parseArgs,
  repeatReadsVerdict,
  runMode,
  usableCostRows,
  versionStatus,
  type UsableCostRow,
} from '../token-leak-count.mjs';

const SINCE = '2026-11-01';
const SINCE_MS = Date.parse(SINCE);
const SCRIPT = join(process.cwd(), 'scripts', 'token-leak-count.mjs');

let root = '';
let projects = '';
let userData = '';
let costDir = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'token-leaks-'));
  projects = join(root, 'projects');
  userData = join(root, 'userdata');
  costDir = join(root, 'cost');
  for (const dir of [projects, userData, costDir]) mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const args = (mode: string, extra: string[] = []) => [mode, '--since', SINCE, '--projects', projects,
  '--userdata', userData, '--cost-dir', costDir, ...extra];
const options = (mode: string, extra: string[] = []) => parseArgs(args(mode, extra));
const lines = (entries: unknown[]) => entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';

function writeTranscript(sessionId: string, entries: unknown[], kind: 'main' | 'subagent' = 'main') {
  const dir = kind === 'main' ? join(projects, 'p1') : join(projects, 'p1', sessionId, 'subagents');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, kind === 'main' ? `${sessionId}.jsonl` : 'agent-1.jsonl'), lines(entries));
}

type Step =
  | { t: 'read'; file: string; offset?: number; limit?: number; chars?: number; err?: boolean }
  | { t: 'edit'; file: string; tool?: string }
  | { t: 'bash'; chars?: number }
  | { t: 'compact' }
  | { t: 'text' }
  | { t: 'att'; type: string; chars?: number };

/** A conversation: every assistant request carries 100 input tokens; tool steps get a result entry. */
function convo(steps: Step[], { version = '2.1.317', day = 10, prefix = '' }: { version?: string | null; day?: number; prefix?: string } = {}) {
  let clock = 0;
  let n = 0;
  const at = () => new Date(Date.UTC(2026, 10, day, 10, 0, clock++)).toISOString();
  const entries: Record<string, unknown>[] = [];
  const assistant = (blocks: unknown[]) => ({
    type: 'assistant', timestamp: at(), ...(version === null ? {} : { version }),
    message: { id: `${prefix}msg_${n++}`, role: 'assistant', model: 'claude-test',
      usage: { input_tokens: 40, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 }, content: blocks },
  });
  const result = (id: string, content: unknown, err = false) => ({
    type: 'user', timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: err }] },
  });
  for (const step of steps) {
    const id = `${prefix}toolu_${n}`;
    if (step.t === 'compact') entries.push({ type: 'system', subtype: 'compact_boundary', timestamp: at() });
    else if (step.t === 'att') entries.push({ type: 'attachment', timestamp: at(), attachment: { type: step.type, content: 'z'.repeat(step.chars ?? 40) } });
    else if (step.t === 'text') entries.push(assistant([{ type: 'text', text: 'SECRETBODY' }]));
    else if (step.t === 'read') {
      const input: Record<string, unknown> = { file_path: step.file };
      if (step.offset !== undefined) input['offset'] = step.offset;
      if (step.limit !== undefined) input['limit'] = step.limit;
      entries.push(assistant([{ type: 'tool_use', id, name: 'Read', input }]), result(id, 'r'.repeat(step.chars ?? 40), step.err));
    } else if (step.t === 'edit') {
      const input = step.tool === 'NotebookEdit' ? { notebook_path: step.file } : { file_path: step.file };
      entries.push(assistant([{ type: 'tool_use', id, name: step.tool ?? 'Edit', input }]), result(id, 'ok'));
    } else {
      entries.push(assistant([{ type: 'tool_use', id, name: 'Bash', input: { command: 'SECRETCOMMAND' } }]), result(id, 'b'.repeat(step.chars ?? 100)));
    }
  }
  return entries;
}

const repeatData = async (steps: Step[], opts: { version?: string | null } = {}) => {
  writeTranscript('s1', convo(steps, opts));
  return (await runMode(options('repeat-reads'))).data as Record<string, any>;
};

describe('arguments', () => {
  it('requires --since and a known mode, with a plain message', () => {
    expect(argumentError(parseArgs(['repeat-reads']))).toMatch(/--since/);
    expect(argumentError(parseArgs(['--since', SINCE]))).toMatch(/mode/);
    expect(argumentError(parseArgs(['bogus', '--since', SINCE]))).toMatch(/mode/);
    expect(argumentError(parseArgs(['repeat-reads', '--since', 'not-a-date']))).toMatch(/--since/);
    expect(argumentError(parseArgs(['repeat-reads', '--since', SINCE, '--until', SINCE]))).toMatch(/--since/);
    expect(argumentError(options('repeat-reads'))).toBeNull();
  });

  it('exits 1 with one plain line and no stack when --since is missing', () => {
    const run = spawnSync(process.execPath, [SCRIPT, 'repeat-reads'], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr.trim()).toBe('Error: Provide --since YYYY-MM-DD and an optional later --until YYYY-MM-DD.');
    expect(run.stdout).toBe('');
  });

  it('takes the cost folder from --cost-dir, then the environment, then the data folder', () => {
    expect(parseArgs(['first-request', '--cost-dir', 'a'], { AIO_COST_ATTRIBUTION_DIR: 'b' }).costDir).toBe('a');
    expect(parseArgs(['first-request'], { AIO_COST_ATTRIBUTION_DIR: 'b' }).costDir).toBe('b');
    expect(parseArgs(['first-request', '--userdata', 'u'], {}).costDir).toBe(join('u', 'cost-attribution'));
  });
});

describe('versionStatus', () => {
  it('includes 2.1.317 and later and excludes earlier or missing versions', () => {
    expect(versionStatus('2.1.316')).toBe('old');
    expect(versionStatus('2.1.317')).toBe('ok');
    expect(versionStatus('2.1.400')).toBe('ok');
    expect(versionStatus('2.2.0')).toBe('ok');
    expect(versionStatus('3.0.0')).toBe('ok');
    expect(versionStatus('2.0.999')).toBe('old');
    expect(versionStatus(undefined)).toBe('none');
    expect(versionStatus('')).toBe('none');
    expect(versionStatus('nightly')).toBe('unreadable');
  });
});

describe('repeat-reads', () => {
  it('counts a covered re-read', async () => {
    const data = await repeatData([{ t: 'read', file: '/a' }, { t: 'read', file: '/a' }]);
    expect(data).toMatchObject({ readCalls: 2, repeats: 1 });
  });

  it('does not count a re-read after an edit of that path, but does after an edit of another path', async () => {
    expect(await repeatData([{ t: 'read', file: '/a' }, { t: 'edit', file: '/a' }, { t: 'read', file: '/a' }]))
      .toMatchObject({ readCalls: 2, repeats: 0 });
    expect(await repeatData([{ t: 'read', file: '/a' }, { t: 'edit', file: '/b' }, { t: 'read', file: '/a' }]))
      .toMatchObject({ readCalls: 2, repeats: 1 });
    for (const tool of ['Write', 'MultiEdit']) {
      expect(await repeatData([{ t: 'read', file: '/a' }, { t: 'edit', file: '/a', tool }, { t: 'read', file: '/a' }]))
        .toMatchObject({ repeats: 0 });
    }
    expect(await repeatData([{ t: 'read', file: '/n' }, { t: 'edit', file: '/n', tool: 'NotebookEdit' }, { t: 'read', file: '/n' }]))
      .toMatchObject({ repeats: 0 });
  });

  it('does not count a re-read after a compact_boundary', async () => {
    expect(await repeatData([{ t: 'read', file: '/a' }, { t: 'compact' }, { t: 'read', file: '/a' }]))
      .toMatchObject({ readCalls: 2, repeats: 0 });
  });

  it('counts a read inside a larger earlier read and not a different or larger range', async () => {
    // No limit means 2,000 lines from line 1.
    expect(await repeatData([{ t: 'read', file: '/a' }, { t: 'read', file: '/a', offset: 10, limit: 20 }])).toMatchObject({ repeats: 1 });
    expect(await repeatData([{ t: 'read', file: '/a', offset: 1, limit: 10 }, { t: 'read', file: '/a', offset: 1, limit: 20 }])).toMatchObject({ repeats: 0 });
    expect(await repeatData([{ t: 'read', file: '/a', offset: 1, limit: 10 }, { t: 'read', file: '/a', offset: 50, limit: 10 }])).toMatchObject({ repeats: 0 });
    expect(await repeatData([{ t: 'read', file: '/a', offset: 1, limit: 10 }, { t: 'read', file: '/a', offset: 1, limit: 10 }])).toMatchObject({ repeats: 1 });
    expect(await repeatData([{ t: 'read', file: '/a', offset: 1, limit: 10 }, { t: 'read', file: '/a', offset: 5, limit: 10 }])).toMatchObject({ repeats: 0 });
    expect(await repeatData([{ t: 'read', file: '/a' }, { t: 'read', file: '/b' }])).toMatchObject({ repeats: 0 });
  });

  it('does not let a failed first read cover a later one', async () => {
    expect(await repeatData([{ t: 'read', file: '/a', err: true }, { t: 'read', file: '/a' }])).toMatchObject({ readCalls: 2, repeats: 0 });
  });

  it('leaves out versions before 2.1.317 and entries with no version, and says so', async () => {
    const steps: Step[] = [{ t: 'read', file: '/a' }, { t: 'read', file: '/a' }];
    expect(await repeatData(steps, { version: '2.1.316' })).toMatchObject({ readCalls: 0, repeats: 0, excluded: { old: 4 } });
    expect(await repeatData(steps, { version: '2.1.317' })).toMatchObject({ readCalls: 2, repeats: 1, excluded: { old: 0, none: 0 } });
    const none = await repeatData(steps, { version: null });
    expect(none).toMatchObject({ readCalls: 0, excluded: { none: 4 } });
    const report = await runMode(options('repeat-reads'));
    expect(report.coverage.join('\n')).toContain('4 with no version');
    expect(report.verdict).toEqual({ value: 'not-enough-data', reason: 'version not visible in transcripts, so no Read call could be counted' });
  });

  it('measures repeat tokens as result characters / 4 times later requests, stopping at a compact_boundary', async () => {
    const data = await repeatData([
      { t: 'read', file: '/a' }, { t: 'read', file: '/a', chars: 400 }, { t: 'text' }, { t: 'text' },
    ]);
    expect(data).toMatchObject({ repeats: 1, repeatChars: 400, repeatCharRequests: 800, repeatTokens: 200, inputTokens: 400, requests: 4 });
    const stopped = await repeatData([{ t: 'read', file: '/a' }, { t: 'read', file: '/a', chars: 400 }, { t: 'compact' }, { t: 'text' }]);
    expect(stopped).toMatchObject({ repeats: 1, repeatCharRequests: 0 });
  });

  it('keeps an earlier read from before the start date as cover without counting it', async () => {
    const before = convo([{ t: 'read', file: '/a' }], { prefix: 'old_' }).map((entry) => ({
      ...entry, timestamp: new Date(Date.UTC(2026, 9, 30, 10, 0, 0)).toISOString(),
    }));
    const after = convo([{ t: 'read', file: '/a' }], { prefix: 'new_' });
    writeTranscript('s1', [...before, ...after]);
    const report = await runMode(options('repeat-reads'));
    expect(report.data).toMatchObject({ readCalls: 1, repeats: 1 });
    expect(report.coverage.join('\n')).toContain('2 outside the dates');
  });

  it('counts usage once per message.id and each tool call once per block id, losing none in a split reply', async () => {
    const usage = { input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 };
    const t = (s: number) => new Date(Date.UTC(2026, 10, 10, 10, 0, s)).toISOString();
    const base = { version: '2.1.317', type: 'assistant' };
    writeTranscript('s1', [
      { ...base, timestamp: t(0), message: { id: 'msg_A', role: 'assistant', usage, content: [{ type: 'tool_use', id: 'toolu_r1', name: 'Read', input: { file_path: '/a' } }] } },
      { ...base, timestamp: t(1), message: { id: 'msg_A', role: 'assistant', usage, content: [
        { type: 'tool_use', id: 'toolu_e1', name: 'Edit', input: { file_path: '/a' } },
        { type: 'tool_use', id: 'toolu_b1', name: 'Bash', input: { command: 'SECRETCOMMAND' } },
        { type: 'tool_use', id: 'toolu_r1', name: 'Read', input: { file_path: '/a' } }] } },
      { type: 'user', timestamp: t(2), message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'toolu_r1', content: 'r'.repeat(40) },
        { type: 'tool_result', tool_use_id: 'toolu_e1', content: [{ type: 'text', text: 'ok' }] },
        { type: 'tool_result', tool_use_id: 'toolu_b1', content: 'b'.repeat(200) }] } },
      { ...base, timestamp: t(3), message: { id: 'msg_B', role: 'assistant', usage, content: [{ type: 'tool_use', id: 'toolu_r2', name: 'Read', input: { file_path: '/a' } }] } },
      { type: 'user', timestamp: t(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_r2', content: 'r'.repeat(40) }] } },
    ]);
    // Both Read calls are seen (the repeated block counts once); the Edit in the second line stops the second Read being a repeat.
    const reads = (await runMode(options('repeat-reads'))).data as Record<string, any>;
    expect(reads).toMatchObject({ readCalls: 2, repeats: 0, requests: 2, inputTokens: 200 });
    // Both results of the reply are attributed to their tools, and the reply's usage is counted once.
    const out = (await runMode(options('tool-output'))).data as { main: any };
    expect(out.main.chars).toEqual({ Bash: 200, Read: 80, other: 2 });
    expect(out.main).toMatchObject({ results: 4, unmatched: 0, inputTokens: 200 });
    expect(out.main.charRequests.Bash).toBe(200);
  });
});

describe('repeat-reads verdict', () => {
  it('needs 200 Read calls', () => {
    expect(repeatReadsVerdict({ readCalls: 199, repeatTokens: 9_000, inputTokens: 10_000 }).value).toBe('not-enough-data');
    expect(repeatReadsVerdict({ readCalls: 200, repeatTokens: 9_000, inputTokens: 10_000 }).value).toBe('follow-up-plan');
  });

  it('is material at 3% of input tokens and not at 2.99%', () => {
    expect(repeatReadsVerdict({ readCalls: 200, repeatTokens: 299, inputTokens: 10_000 }).value).toBe('build-nothing');
    expect(repeatReadsVerdict({ readCalls: 200, repeatTokens: 300, inputTokens: 10_000 }).value).toBe('follow-up-plan');
    expect(repeatReadsVerdict({ readCalls: 200, repeatTokens: 0, inputTokens: 0 }).value).toBe('not-enough-data');
  });

  it('gives the verdict end to end from fixtures at 199 and 200 reads, and a follow-up plan for heavy repeats', async () => {
    const distinct = (count: number): Step[] => Array.from({ length: count }, (_, i) => ({ t: 'read', file: `/f${i}` }) as Step);
    writeTranscript('s1', convo(distinct(199)));
    expect((await runMode(options('repeat-reads'))).verdict.value).toBe('not-enough-data');
    writeTranscript('s1', convo(distinct(200)));
    expect((await runMode(options('repeat-reads'))).verdict.value).toBe('build-nothing');
    // 200 reads of one big file: 199 repeats, each re-read by every later request.
    writeTranscript('s1', convo(Array.from({ length: 200 }, () => ({ t: 'read', file: '/a', chars: 4000 }) as Step)));
    const heavy = await runMode(options('repeat-reads'));
    expect(heavy.data).toMatchObject({ readCalls: 200, repeats: 199 });
    expect(heavy.verdict.value).toBe('follow-up-plan');
  });
});

describe('skill-list', () => {
  it('groups attachments after each boundary by type and measures resend and re-read', async () => {
    writeTranscript('s1', convo([
      { t: 'att', type: 'skill_listing', chars: 999 }, // before any boundary: not a resend
      { t: 'text' },
      { t: 'compact' },
      { t: 'att', type: 'skill_listing', chars: 400 },
      { t: 'att', type: 'todo_reminder', chars: 40 },
      { t: 'text' },
      { t: 'att', type: 'skill_listing', chars: 999 }, // after the next request: not a resend
      { t: 'text' }, { t: 'text' },
    ]));
    const report = await runMode(options('skill-list'));
    expect(report.data).toMatchObject({
      shortenings: 1, skillResends: 1, tokensResent: 100, tokensReread: 100 * 3, inputTokens: 400,
      types: { skill_listing: { count: 1, chars: 400 }, todo_reminder: { count: 1, chars: 40 } },
    });
    expect(report.verdict.value).toBe('build-nothing');
    expect(report.verdict.reason).not.toContain('not visible');
    expect(report.coverage.join('\n')).toContain('skill_listing: 3');
  });

  it('says not visible in transcripts when no skill type follows a shortening', async () => {
    writeTranscript('s1', convo([{ t: 'text' }, { t: 'compact' }, { t: 'att', type: 'todo_reminder' }, { t: 'text' }]));
    const report = await runMode(options('skill-list'));
    expect(report.verdict.value).toBe('build-nothing');
    expect(report.verdict.reason).toMatch(/^not visible in transcripts/);
    writeTranscript('s1', convo([{ t: 'text' }]));
    expect((await runMode(options('skill-list'))).verdict.reason).toMatch(/^not visible in transcripts/);
  });

  it('measures re-read only up to the next boundary', async () => {
    writeTranscript('s1', convo([{ t: 'compact' }, { t: 'att', type: 'skill_listing', chars: 400 }, { t: 'text' }, { t: 'compact' }, { t: 'text' }]));
    expect((await runMode(options('skill-list'))).data).toMatchObject({ shortenings: 2, tokensReread: 100 });
  });
});

describe('tool-output', () => {
  it('attributes each result by tool_use_id and measures string and array content', async () => {
    writeTranscript('s1', [
      { type: 'assistant', timestamp: '2026-11-10T10:00:00Z', message: { id: 'm1', usage: { input_tokens: 100 }, content: [
        { type: 'tool_use', id: 'u1', name: 'Bash', input: {} }, { type: 'tool_use', id: 'u2', name: 'Read', input: {} },
        { type: 'tool_use', id: 'u3', name: 'Grep', input: {} }] } },
      { type: 'user', timestamp: '2026-11-10T10:00:01Z', message: { content: [
        { type: 'tool_result', tool_use_id: 'u3', content: 'g'.repeat(10) },
        { type: 'tool_result', tool_use_id: 'u1', content: [{ type: 'text', text: 'b'.repeat(30) }, { type: 'text', text: 'b'.repeat(10) }] },
        { type: 'tool_result', tool_use_id: 'u2', content: 'r'.repeat(20) },
        { type: 'tool_result', tool_use_id: 'orphan', content: 'o'.repeat(5) }] } },
    ]);
    const { data } = await runMode(options('tool-output'));
    expect((data as any).main.chars).toEqual({ Bash: 40, Read: 20, other: 15 });
    expect((data as any).main.unmatched).toBe(1);
  });

  it('stops the later-request multiplier at a compact_boundary and splits main from helper transcripts', async () => {
    writeTranscript('s1', convo([{ t: 'bash', chars: 400 }, { t: 'text' }, { t: 'compact' }, { t: 'text' }]));
    writeTranscript('s1', convo([{ t: 'bash', chars: 800 }, { t: 'text' }, { t: 'text' }]), 'subagent');
    const { data, verdict } = await runMode(options('tool-output'));
    const { main, helper } = data as any;
    expect(main.charRequests.Bash).toBe(400); // one later request before the boundary
    expect(main.bashTokensReread).toBe(100);
    expect(main.inputTokens).toBe(300);
    expect(helper.charRequests.Bash).toBe(1600); // two later requests
    expect(helper.chars.Bash).toBe(800);
    // ceiling = (Bash tokens re-read / input tokens) x 0.30
    expect(main.ceilingShare).toBeCloseTo((100 / 300) * 0.3, 10);
    expect(helper.ceilingShare).toBeCloseTo((400 / 300) * 0.3, 10);
    expect(verdict.value).toBe('build-nothing');
  });

  it('always gives build-nothing, even with nothing read', async () => {
    const report = await runMode(options('tool-output'));
    expect(report.verdict.value).toBe('build-nothing');
    expect(report.coverage.join('\n')).toContain('read nothing');
  });
});

describe('first-request pure rules', () => {
  const MIN = 60_000;
  const T0 = Date.parse('2026-11-10T10:00:00Z');
  const row = (n: number, over: Partial<UsableCostRow> = {}): UsableCostRow => ({
    ts: T0 + n * MIN, sessionId: `s${n}`, provider: 'claude', kind: 'human', model: 'claude-test',
    cacheRead: 0, inputPlusWrite: 100, cacheWrite: 60, ...over,
  });
  const win = { sinceMs: SINCE_MS, untilMs: Number.POSITIVE_INFINITY };
  const group = (over: Record<string, number>) => ({ name: 'claude/human', warm: 100, miss: 0, unknown: 0, ...over });

  it('a zero-read first turn with a warm peer is a miss; with no warm peer it is not counted', async () => {
    const result = await analyseFirstRequests([row(0), row(1), row(10)], win);
    // s0 has no peer before it, s1 has s0 one minute before, s10 has none within 5 minutes.
    expect(result.noWarmPeer).toBe(2);
    expect(result.groups).toEqual([expect.objectContaining({ name: 'claude/human', firstTurns: 3, warm: 1, miss: 1, hit: 0, unknown: 0, certainMiss: 1, certainMissWritten: 60 })]);
  });

  it('the warm-peer window is the 5 minutes before, and the peer must be another session with the same provider, kind and model', async () => {
    const solo = (peer: Partial<UsableCostRow>, gapMs: number) => analyseFirstRequests(
      [row(0, { ts: T0, ...peer }), row(1, { ts: T0 + gapMs })], win).then((r) => r.groups.find((g) => g.name === 'claude/human')?.warm ?? 0);
    expect(await solo({}, 5 * MIN)).toBe(1);
    expect(await solo({}, 5 * MIN + 1)).toBe(0);
    expect(await solo({ model: 'other-model' }, MIN)).toBe(0);
    expect(await solo({ kind: 'queue' }, MIN)).toBe(0);
    expect(await solo({ provider: 'codex' }, MIN)).toBe(0);
    // A later row of the same session is not a peer.
    const same = await analyseFirstRequests([row(0), row(1, { sessionId: 's0', cacheRead: 9 })], win);
    expect(same.groups[0].warm).toBe(0);
  });

  it('a Claude row above 0 is a miss or a hit by its transcript first request, and unknown without one', async () => {
    const rows = [row(0, { cacheRead: 500 }), row(1, { cacheRead: 500 }), row(2, { cacheRead: 500 }), row(3, { cacheRead: 500 }), row(4, { cacheRead: 500 })];
    const firstRequests: Record<string, { at: number | null; cacheRead: number; model: string | null } | null> = {
      s1: { at: T0, cacheRead: 0, model: 'claude-test' }, // miss
      s2: { at: T0, cacheRead: 700, model: 'claude-test' }, // hit
      s3: null, // no transcript
      s4: { at: T0 + 99 * MIN, cacheRead: 0, model: 'claude-test' }, // dated after the row: not its first request
    };
    const result = await analyseFirstRequests(rows, win, async (id) => firstRequests[id] ?? null);
    expect(result.groups[0]).toMatchObject({ warm: 4, miss: 1, hit: 1, unknown: 2, certainMiss: 0 });
  });

  it('another provider with a row above 0 is unknown even if a transcript reader exists', async () => {
    const rows = [row(0, { provider: 'codex', cacheRead: 500 }), row(1, { provider: 'codex', cacheRead: 500 })];
    const result = await analyseFirstRequests(rows, win, async () => ({ at: T0, cacheRead: 0, model: null }));
    expect(result.groups[0]).toMatchObject({ name: 'codex/human', warm: 1, miss: 0, hit: 0, unknown: 1 });
  });

  it('counts a transcript first request whose model differs from its row (neither name contains the other)', async () => {
    const rows = [row(0, { cacheRead: 5 }), row(1, { cacheRead: 5, model: 'claude-test' }), row(2, { cacheRead: 5 })];
    const models: Record<string, string> = { s1: 'CLAUDE-test-20260101', s2: 'haiku' };
    const result = await analyseFirstRequests(rows, win, async (id) => ({ at: T0, cacheRead: 5, model: models[id] ?? null }));
    expect(result.transcriptFirstRequests).toBe(2);
    expect(result.modelDiffers).toBe(1);
  });

  it('skips a provider that reads nothing from the cache on 95% of later turns, and names it', async () => {
    const rows: UsableCostRow[] = [];
    for (let i = 0; i < 4; i += 1) {
      rows.push(row(i * 10, { provider: 'codex', sessionId: `c${i}` }), row(i * 10 + 1, { provider: 'codex', sessionId: `c${i}`, cacheRead: 0 }));
    }
    const result = await analyseFirstRequests(rows, win);
    expect(result.skippedProviders).toEqual(['codex']);
    expect(result.skippedProviderTurns).toBe(4);
    expect(result.groups).toEqual([]);
    // 19 of 20 later turns reading nothing is exactly 95%: skipped; 18 of 20 is not.
    const later = (zeros: number) => Array.from({ length: 20 }, (_, i) => row(100 + i, { provider: 'codex', sessionId: 'l', cacheRead: i < zeros ? 0 : 9 }));
    expect((await analyseFirstRequests([row(99, { provider: 'codex', sessionId: 'l' }), ...later(19)], win)).skippedProviders).toEqual(['codex']);
    expect((await analyseFirstRequests([row(99, { provider: 'codex', sessionId: 'l' }), ...later(18)], win)).skippedProviders).toEqual([]);
  });

  it('skips a session whose first row is before --since, or at or after --until', async () => {
    const early = row(0, { ts: SINCE_MS - MIN, sessionId: 'early' });
    const result = await analyseFirstRequests([early, { ...early, ts: SINCE_MS + MIN }, row(1)], win);
    expect(result.beforeStart).toBe(1);
    expect(result.firstTurns).toBe(1);
    const late = await analyseFirstRequests([row(0)], { sinceMs: SINCE_MS, untilMs: T0 });
    expect(late.afterEnd).toBe(1);
  });

  it('takes only real instance turns with a cache-read number', () => {
    const base = { source: 'instance-turn', sessionId: 'a', ts: T0, provider: 'claude', usage: { cacheReadTokens: 0, inputTokens: 5 } };
    const { usable, excluded } = usableCostRows([
      base, { ...base, source: 'one-shot' }, { ...base, isEstimated: true }, { ...base, usage: { inputTokens: 5 } },
      { ...base, sessionId: '' }, { ...base, ts: 'x' }, { ...base, sessionKind: undefined },
    ]);
    expect(usable).toHaveLength(2);
    expect(usable[0]).toMatchObject({ kind: 'unknown', model: '', provider: 'claude' });
    expect(excluded).toEqual({ notInstanceTurn: 1, estimated: 1, noCacheReadNumber: 1, noSessionOrTime: 2 });
  });

  it('is a group verdict at 29 and 30 warm-peer first turns', () => {
    expect(classifyFirstRequestGroup({ warm: 29, miss: 29, unknown: 0 })).toBe('too-few');
    expect(firstRequestVerdict([group({ warm: 29 })]).value).toBe('not-enough-data');
    expect(classifyFirstRequestGroup({ warm: 30, miss: 0, unknown: 0 })).toBe('no-problem');
    expect(firstRequestVerdict([group({ warm: 30 })]).value).toBe('build-nothing');
    expect(firstRequestVerdict([group({ warm: 30, miss: 30 })]).value).toBe('follow-up-plan');
  });

  it('is a problem from a lowest miss share of 0.25, and no problem only when the highest share is under 0.25', () => {
    expect(classifyFirstRequestGroup(group({ miss: 24 }))).toBe('no-problem');
    expect(classifyFirstRequestGroup(group({ miss: 25 }))).toBe('problem');
    expect(classifyFirstRequestGroup(group({ miss: 10, unknown: 14 }))).toBe('no-problem');
    expect(classifyFirstRequestGroup(group({ miss: 10, unknown: 15 }))).toBe('cannot-tell');
    expect(classifyFirstRequestGroup(group({ miss: 10, unknown: 80 }))).toBe('cannot-tell');
    expect(classifyFirstRequestGroup(group({ miss: 24, unknown: 1 }))).toBe('cannot-tell');
    expect(classifyFirstRequestGroup(group({ miss: 25, unknown: 75 }))).toBe('problem');
  });

  it('names the groups, and says cannot-tell rather than build-nothing where rows cannot show it', () => {
    const verdict = firstRequestVerdict([
      { name: 'claude/human', warm: 100, miss: 25, unknown: 0 },
      { name: 'claude/queue', warm: 100, miss: 0, unknown: 50 },
      { name: 'codex/human', warm: 100, miss: 0, unknown: 0 },
    ]);
    expect(verdict.value).toBe('follow-up-plan');
    expect(verdict.reason).toContain('claude/human');
    expect(verdict.reason).not.toContain('claude/queue');
    const undecided = firstRequestVerdict([
      { name: 'claude/queue', warm: 100, miss: 0, unknown: 50 }, { name: 'codex/human', warm: 100, miss: 0, unknown: 0 },
    ]);
    expect(undecided.value).toBe('cannot-tell');
    expect(undecided.reason).toBe('turn rows cannot show the first request: claude/queue');
    // A group under 30 neither proves nor blocks.
    expect(firstRequestVerdict([{ name: 'a', warm: 100, miss: 0, unknown: 0 }, { name: 'b', warm: 5, miss: 5, unknown: 0 }]).value).toBe('build-nothing');
    expect(firstRequestVerdict([]).value).toBe('not-enough-data');
  });
});

describe('first-request from fixtures', () => {
  const T0 = Date.parse('2026-11-10T10:00:00Z');
  const costRow = (i: number, over: Record<string, unknown> = {}) => ({
    ts: T0 + i * 60_000, source: 'instance-turn', sessionId: `session-${i}`, provider: 'claude', sessionKind: 'human', model: 'claude-test',
    usage: { inputTokens: 10, cacheReadTokens: 500, cacheWriteTokens: 0 }, ...over,
  });
  const writeCost = (rows: unknown[]) => writeFileSync(join(costDir, 'cost.jsonl'), lines(rows));
  const writeFirstRequest = (i: number, cacheRead: number) => writeTranscript(`session-${i}`, [
    { type: 'assistant', timestamp: new Date(T0 + i * 60_000 - 1000).toISOString(), message: { id: `m${i}`, model: 'claude-test', role: 'assistant',
      usage: { input_tokens: 10, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 0 }, content: [] } },
  ]);

  it('cannot tell from rows alone: 31 Claude sessions above 0 and no transcripts', async () => {
    writeCost(Array.from({ length: 31 }, (_, i) => costRow(i)));
    const report = await runMode(options('first-request'));
    expect(report.verdict).toEqual({ value: 'cannot-tell', reason: 'turn rows cannot show the first request: claude/human' });
    expect(report.coverage.join('\n')).toContain('Cost rows read: 31');
    expect(report.counts.join('\n')).toContain('bounds: a cost row is a whole turn');
  });

  it('reads the first request from the transcript and says build-nothing only once every counted group is proved', async () => {
    writeCost(Array.from({ length: 31 }, (_, i) => costRow(i)));
    for (let i = 0; i < 31; i += 1) writeFirstRequest(i, 800);
    const report = await runMode(options('first-request'));
    expect(report.data).toMatchObject({ groups: [expect.objectContaining({ warm: 30, hit: 30, miss: 0, unknown: 0 })] });
    expect(report.verdict.value).toBe('build-nothing');
    expect(report.counts.join('\n')).toContain('observed, from the first request');
  });

  it('reports a cost file it cannot read and will not say build-nothing', async () => {
    writeCost(Array.from({ length: 31 }, (_, i) => costRow(i)));
    for (let i = 0; i < 31; i += 1) writeFirstRequest(i, 800);
    mkdirSync(join(costDir, 'broken.jsonl'));
    const report = await runMode(options('first-request'));
    expect(report.coverage.join('\n')).toContain('Cost rows read: 31 from 1 files; files that could not be read: 1');
    expect(report.verdict.value).toBe('cannot-tell');
    expect(report.verdict.reason).toContain('1 cost file(s) could not be read');
  });

  it('gives a follow-up plan when transcript first requests read nothing in 25% of first turns', async () => {
    writeCost(Array.from({ length: 41 }, (_, i) => costRow(i)));
    for (let i = 0; i < 41; i += 1) writeFirstRequest(i, i % 4 === 1 ? 0 : 800);
    const report = await runMode(options('first-request'));
    expect(report.data).toMatchObject({ groups: [expect.objectContaining({ warm: 40, miss: 10, hit: 30 })] });
    expect(report.verdict.value).toBe('follow-up-plan');
  });

  it('says read nothing when there are no cost rows', async () => {
    const report = await runMode(options('first-request'));
    expect(report.coverage[0]).toContain('read nothing');
    expect(report.verdict.value).toBe('not-enough-data');
  });
});

describe('output carries no message text, path or id', () => {
  const SECRETS = ['SECRETBODY', 'SECRETCOMMAND', 'SECRETPATH', 'SECRETSESSION', 'SECRETMSG', 'SECRETTOOL', 'SECRETATTACH'];

  function seed() {
    const entries = convo([
      { t: 'read', file: '/SECRETPATH/file.ts' }, { t: 'read', file: '/SECRETPATH/file.ts' }, { t: 'bash' },
      { t: 'compact' }, { t: 'att', type: 'skill_listing' }, { t: 'att', type: 'SECRETATTACH with spaces' }, { t: 'text' },
    ]).map((entry) => JSON.parse(JSON.stringify(entry)
      .replaceAll('msg_', 'SECRETMSG_').replaceAll('toolu_', 'SECRETTOOL_')));
    writeTranscript('SECRETSESSION-main', entries);
    writeTranscript('SECRETSESSION-main', entries, 'subagent');
    const T0 = Date.parse('2026-11-10T10:00:00Z');
    writeFileSync(join(costDir, 'cost.jsonl'), lines(Array.from({ length: 3 }, (_, i) => ({
      ts: T0 + i * 60_000, source: 'instance-turn', sessionId: `SECRETSESSION-${i}`, provider: 'claude', sessionKind: 'human',
      model: 'claude-test', usage: { inputTokens: 1, cacheReadTokens: 5, cacheWriteTokens: 0 },
    }))));
  }

  it.each(['repeat-reads', 'skill-list', 'first-request', 'tool-output'])('%s prints none of it, as text or JSON', (mode) => {
    seed();
    for (const extra of [[], ['--json']]) {
      const out = execFileSync(process.execPath, [SCRIPT, ...args(mode, extra)], { encoding: 'utf8' });
      expect(out).toContain(extra.length ? '"verdict"' : 'Verdict:');
      for (const secret of [...SECRETS, root, tmpdir()]) expect(out).not.toContain(secret);
    }
  });

  it('prints coverage, counts and one verdict line, in that order', () => {
    seed();
    const out = execFileSync(process.execPath, [SCRIPT, ...args('repeat-reads')], { encoding: 'utf8' });
    const at = (text: string) => out.indexOf(text);
    expect(at('Coverage:')).toBeGreaterThan(-1);
    expect(at('Counts:')).toBeGreaterThan(at('Coverage:'));
    expect(at('Verdict:')).toBeGreaterThan(at('Counts:'));
    expect(out.match(/^Verdict:/gm)).toHaveLength(1);
    expect(out).toMatch(/observed:/);
    expect(out).toMatch(/modelled:/);
  });
});
