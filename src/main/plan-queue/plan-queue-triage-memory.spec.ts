import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answeredOption, triageMemoryKey } from './plan-queue-triage-memory';

let root: string;
let outside: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'aio-triage-memory-')));
  outside = realpathSync(mkdtempSync(join(tmpdir(), 'aio-triage-outside-')));
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });

describe('bounded, repository-scoped triage memory', () => {
  it('does not reuse an identity for a linked spec outside the repository or through a symlink', () => {
    const spec = join(outside, 'other_spec.md');
    writeFileSync(spec, 'outside');
    const plan = join(root, 'x_plan.md');
    writeFileSync(plan, `**Spec:** [spec](${spec})\n`);
    expect(triageMemoryKey(plan, root)).toBeNull();
    symlinkSync(spec, join(root, 'linked.md'));
    writeFileSync(plan, '**Spec:** [spec](linked.md)\n');
    expect(triageMemoryKey(plan, root)).toBeNull();
  });
  it('declines caching oversized inputs instead of reading them synchronously without a bound', () => {
    const plan = join(root, 'large_plan.md');
    writeFileSync(plan, 'x'.repeat(1024 * 1024 + 1));
    expect(triageMemoryKey(plan, root)).toBeNull();
  });
  it('includes the complete linked spec bytes and changes identity on a spec-only edit', () => {
    const plan = join(root, 'x_plan.md');
    const spec = join(root, 'x_spec_planned.md');
    writeFileSync(plan, '**Spec:** [spec](x_spec_planned.md)\n');
    writeFileSync(spec, 'first');
    const first = triageMemoryKey(plan, root);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    writeFileSync(spec, 'second');
    expect(triageMemoryKey(plan, root)).not.toBe(first);
  });
});

describe('the option James answered with', () => {
  const question = { question: 'Which path?', options: [{ id: 'a', label: 'Path A' }, { id: 'skip', label: 'Leave it' }] };

  it('finds a chosen option, and records his own words as an option whose label is his text', () => {
    expect(answeredOption({ id: 'i', question }, { optionId: 'a' })).toEqual({ question, option: { id: 'a', label: 'Path A' } });
    expect(answeredOption({ id: 'i', question }, { ownAnswer: 'Neither' })).toEqual({ question, option: { id: 'own-answer', label: 'Neither' } });
  });

  it('refuses an unknown option, a closed question, and typed words for a set-aside job', () => {
    expect(() => answeredOption({ id: 'i', question }, { optionId: 'zz' })).toThrow(/no open question/);
    expect(() => answeredOption({ id: 'i', question: null }, { ownAnswer: 'Neither' })).toThrow(/no open question/);
    const setAside = { ...question, options: [{ id: 'resume-set-aside', label: 'Resume' }, { id: 'fresh', label: 'Fresh' }] };
    expect(() => answeredOption({ id: 'i', question: setAside }, { ownAnswer: 'Resume but drop step 2' })).toThrow('Pick one of the choices for a set-aside job.');
    expect(answeredOption({ id: 'i', question: setAside }, { optionId: 'resume-set-aside' }).option.id).toBe('resume-set-aside');
  });
});
