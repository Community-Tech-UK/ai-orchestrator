import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countPlanReads, planReadVerdict } from '../plan-read-count.mjs';

const STEP_WORDS = 'This plan is too big for one job, so it runs as one job per step. Yours is Step 1.';
const PLAN = '/work/repo/docs/plans/2026-12-06-made-up_plan.md';

type Block = Record<string, unknown>;
const userText = (text: string) => ({ type: 'user', message: { role: 'user', content: text } });
const assistant = (...content: Block[]) => ({ type: 'assistant', message: { role: 'assistant', content } });
const result = (...content: Block[]) => ({ type: 'user', message: { role: 'user', content } });
const use = (id: string, name: string, input: Record<string, unknown>): Block => ({ type: 'tool_use', id, name, input });
const ok = (id: string, text: string): Block => ({ type: 'tool_result', tool_use_id: id, content: text });
const failed = (id: string, text: string): Block => ({ type: 'tool_result', tool_use_id: id, is_error: true, content: [{ type: 'text', text }] });

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'plan-read-count-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function record(entries: unknown[], file = 'session.jsonl', folder = 'project'): string {
  const dir = path.join(root, 'projects', folder);
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, file);
  writeFileSync(target, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  return target;
}

describe('countPlanReads', () => {
  it('counts a whole read, a read by range and an edit, with the characters both returned', async () => {
    const file = record([
      userText(STEP_WORDS),
      assistant(use('a', 'Read', { file_path: PLAN })),
      result(ok('a', 'x'.repeat(100))),
      assistant(use('b', 'Read', { file_path: PLAN, offset: 75, limit: 30 })),
      result({ type: 'tool_result', tool_use_id: 'b', content: [{ type: 'text', text: 'y'.repeat(40) }] }),
      assistant(use('c', 'Edit', { file_path: PLAN, old_string: 'a', new_string: 'b' })),
      result(ok('c', 'done')),
    ]);
    expect(await countPlanReads(file)).toEqual({ isStepJob: true, whole: 1, byRange: 1, refused: 0, chars: 140, edited: true });
  });

  it('counts a Write or MultiEdit of a plan as an edit', async () => {
    for (const name of ['Write', 'MultiEdit']) {
      const file = record([userText(STEP_WORDS), assistant(use('w', name, { file_path: PLAN }))], `${name}.jsonl`);
      expect((await countPlanReads(file)).edited).toBe(true);
    }
  });

  it('counts a read with an error result as refused, not whole', async () => {
    const file = record([
      userText(STEP_WORDS),
      assistant(use('a', 'Read', { file_path: PLAN })),
      result(failed('a', 'File content exceeds the size limit.')),
    ]);
    expect(await countPlanReads(file)).toEqual({ isStepJob: true, whole: 0, byRange: 0, refused: 1, chars: 0, edited: false });
  });

  it('does not count a read of a file that does not end _plan.md', async () => {
    const file = record([
      userText(STEP_WORDS),
      assistant(use('a', 'Read', { file_path: '/work/repo/docs/plans/2026-12-06-made-up_spec.md' })),
      result(ok('a', 'text')),
      assistant(use('b', 'Read', { file_path: '/work/repo/docs/plans/made-up_plan.md.bak' })),
      result(ok('b', 'text')),
    ]);
    expect(await countPlanReads(file)).toMatchObject({ whole: 0, byRange: 0, refused: 0, chars: 0 });
  });

  it('is not a step job without the step-job words, even with a whole plan read', async () => {
    const file = record([
      userText('Please implement this plan.'),
      assistant(use('a', 'Read', { file_path: PLAN })),
      result(ok('a', 'text')),
    ]);
    expect(await countPlanReads(file)).toMatchObject({ isStepJob: false, whole: 1 });
  });

  it('finds the step-job words in a text part, but not in a tool result', async () => {
    const inPart = record([{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: STEP_WORDS }] } }], 'part.jsonl');
    const inResult = record([assistant(use('a', 'Read', { file_path: '/x/prompts.ts' })), result(ok('a', STEP_WORDS))], 'result.jsonl');
    expect((await countPlanReads(inPart)).isStepJob).toBe(true);
    expect((await countPlanReads(inResult)).isStepJob).toBe(false);
  });

  it('counts a tool_use id that appears twice once', async () => {
    const read = assistant(use('a', 'Read', { file_path: PLAN }));
    const file = record([userText(STEP_WORDS), read, read, result(ok('a', 'x'.repeat(10)))]);
    expect(await countPlanReads(file)).toMatchObject({ whole: 1, chars: 10 });
  });

  it('skips a line that is not JSON', async () => {
    const file = record([userText(STEP_WORDS)]);
    writeFileSync(file, `not json\n${JSON.stringify(userText(STEP_WORDS))}\n`);
    expect((await countPlanReads(file)).isStepJob).toBe(true);
  });
});

describe('planReadVerdict', () => {
  it('needs 10 step jobs, then a quarter reading whole', () => {
    expect(planReadVerdict(9, 9)).toBe('not-enough-data');
    expect(planReadVerdict(12, 3)).toBe('reads-whole-plan');
    expect(planReadVerdict(10, 2)).toBe('reads-by-range');
  });
});

describe('npm run audit:plan-reads', () => {
  const script = path.join(process.cwd(), 'scripts', 'plan-read-count.mjs');

  it('prints its counts and one verdict line from made-up records', () => {
    record([userText(STEP_WORDS), assistant(use('a', 'Read', { file_path: PLAN })), result(ok('a', 'x'.repeat(50))),
      assistant(use('e', 'Edit', { file_path: PLAN }))], 'whole.jsonl');
    record([userText(STEP_WORDS), assistant(use('a', 'Read', { file_path: PLAN, limit: 20 })), result(ok('a', 'y'.repeat(20)))], 'range.jsonl');
    record([userText('An ordinary session.')], 'other.jsonl');
    // A helper's record sits under <session>/subagents and is not read.
    const helperDir = path.join(root, 'projects', 'project', 'session', 'subagents');
    mkdirSync(helperDir, { recursive: true });
    writeFileSync(path.join(helperDir, 'agent-1.jsonl'), JSON.stringify(userText(STEP_WORDS)) + '\n');
    const output = execFileSync(process.execPath, [script, '--since', '2000-01-01', '--userdata', path.join(root, 'userdata'), '--projects', path.join(root, 'projects')], { encoding: 'utf8' });
    expect(output.trimEnd().split('\n')).toEqual([
      'Session records read: 3 (step jobs: 2)',
      'Step jobs with a whole plan read: 1 of 2 (50%)',
      'Plan reads in step jobs: 1 whole, 1 by range, 0 refused',
      'Characters of plan text returned per step job: median 35, largest 50',
      'Step jobs with a whole plan read that also edited a plan: 1 of 1',
      'Other providers: not counted',
      'Verdict: not-enough-data',
    ]);
  });

  it('exits 1 with one plain error line when --since is missing', () => {
    const run = spawnSync(process.execPath, [script, '--userdata', path.join(root, 'userdata'), '--projects', path.join(root, 'projects')], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr.trim().split('\n')).toEqual(['Give --since YYYY-MM-DD, the first day to count.']);
    expect(run.stdout).toBe('');
  });
});
