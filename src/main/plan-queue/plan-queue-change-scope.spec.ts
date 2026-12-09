import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { describeChangeScope, NEVER_DOCUMENTS_ONLY, scopeFromDiff } from './plan-queue-change-scope';

/** `numstat` rows of `lines` changed lines each (added only), for the given paths. */
const numstat = (files: string[], lines = 1): string => files.map(file => `${lines}\t0\t${file}`).join('\n');
const scope = (files: string[], lines = 1, deleted: string[] = []) => scopeFromDiff(numstat(files, lines), '', deleted);
const PLAN = 'docs/plans/2026-12-06-x_plan.md';

describe('scopeFromDiff documentsOnly', () => {
  it('is true for plan and spec files under docs/ only, and for a root markdown file alone', () => {
    expect(scope([PLAN, 'docs/plans/2026-12-06-x_spec_planned.md']).documentsOnly).toBe(true);
    expect(scope(['README.md']).documentsOnly).toBe(true);
  });

  it('is false for no changed file', () => {
    expect(scopeFromDiff('', '', []).documentsOnly).toBe(false);
  });

  it('is false for documents plus one source file', () => {
    expect(scope([PLAN, 'src/main/plan-queue/plan-queue-git.ts']).documentsOnly).toBe(false);
  });

  it.each([
    'docs/runbooks/doctor-updates-and-artifacts.md',
    'docs/BROWSER_AUTOMATION_SETUP.md',
    'docs/generated/architecture-inventory.json',
    'AGENTS.md',
    'CLAUDE.md',
    'docs/screen-and-wording-guide.md',
    'docs/shell-component-standards.md',
    'docs/plans/livetest-remediation-register.md',
    'docs/plans/livetest-remediation-register-archive-2026.md',
    'docs/provider-parity-checklist.md',
  ])('is false for %s alone and together with a plan', file => {
    expect(scope([file]).documentsOnly).toBe(false);
    expect(scope([PLAN, file]).documentsOnly).toBe(false);
  });

  it('has a case above for every entry of NEVER_DOCUMENTS_ONLY', () => {
    const folderFile = (entry: string) => entry.endsWith('/') ? `${entry}any-file.md` : entry;
    for (const entry of NEVER_DOCUMENTS_ONLY) expect(scope([folderFile(entry)]).documentsOnly, entry).toBe(false);
  });

  it('is false when a plan was deleted, and when one was moved inside docs/', () => {
    expect(scope([PLAN], 1, [PLAN]).documentsOnly).toBe(false);
    // No rename detection: a move is the old path (deleted) and the new path (added).
    expect(scope([PLAN, 'docs/plans/moved_plan.md'], 1, [PLAN]).documentsOnly).toBe(false);
  });

  it('is false for a document moved from src/ into docs/', () => {
    expect(scope(['src/old/notes.md', 'docs/notes.md'], 1, ['src/old/notes.md']).documentsOnly).toBe(false);
  });

  it.each([
    'resources/loop-recipes/coding/stages/plan.md',
    'src/main/orchestration/__fixtures__/verify-failure-keys/tsc.txt',
    'src/main/skills/builtin/code-review/SKILL.md',
    'scripts/audit/README.md',
    'packages/sdk/README.md',
    'benchmarks/plan-execute-ab/tasks/README.md',
  ])('is false for %s alone: where a file is decides, not its ending', file => {
    expect(scope([file]).documentsOnly).toBe(false);
    expect(scope([PLAN, file]).documentsOnly).toBe(false);
  });

  it('treats a root file that is not markdown as code', () => {
    expect(scope(['package.json']).documentsOnly).toBe(false);
    expect(scope(['notes.txt']).documentsOnly).toBe(false);
  });
});

describe('scopeFromDiff depth and lines', () => {
  it.each([[49, 'light'], [50, 'standard'], [200, 'standard'], [201, 'thorough']] as const)('%i changed lines is %s', (lines, depth) => {
    const result = scopeFromDiff(`${lines - 10}\t10\tsrc/a.ts`, '', []);
    expect(result.changedLines).toBe(lines);
    expect(result.depth).toBe(depth);
  });

  it('counts added and removed lines across files, and a binary file as a file with no lines', () => {
    const result = scopeFromDiff('3\t4\tsrc/a.ts\n-\t-\tdocs/logo.png', '', []);
    expect(result.changedLines).toBe(7);
    expect(result.files).toEqual(['src/a.ts', 'docs/logo.png']);
  });

  it.each(['src/main/plan-queue/plan-queue-landing.ts', 'src/main/db/migrations/065_x.ts', 'src/main/security/permission-store.ts',
    'src/main/accounts/credential-vault.ts', 'src/main/plan-queue/plan-queue-control-authority.ts'])('a path of %s is thorough even when small', file => {
    expect(scope([file]).depth).toBe('thorough');
  });
});

describe('scopeFromDiff hint', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts', 'index 1..2 100644', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -3 +3,2 @@',
    '-  // old workaround stays out', '+  const x = 1; // Workaround for the cache', '+  const y = 2;',
    'diff --git a/docs/b.md b/docs/b.md', '--- a/docs/b.md', '+++ b/docs/b.md', '@@ -1,0 +2 @@', '+A TEMPORARY page',
  ].join('\n');

  it('finds the words in added lines with their file, in any case, and not in removed lines', () => {
    expect(scopeFromDiff('', diff, []).hint).toEqual(['src/a.ts: const x = 1; // Workaround for the cache', 'docs/b.md: A TEMPORARY page']);
  });

  it('does not take a header line or a line that merely looks like one for an added line', () => {
    const tricky = ['diff --git a/x.ts b/x.ts', '--- a/x.ts', '+++ b/x.ts', '@@ -1 +1 @@', '+++ b/fallback.ts'].join('\n');
    expect(scopeFromDiff('', tricky, []).hint).toEqual(['x.ts: ++ b/fallback.ts']);
  });

  it('caps at five lines and cuts each line to 160 characters', () => {
    const rows = Array.from({ length: 8 }, (_, index) => `+fallback ${index} ${'x'.repeat(300)}`);
    const result = scopeFromDiff('', ['diff --git a/s.ts b/s.ts', '+++ b/s.ts', '@@ -0,0 +1,8 @@', ...rows].join('\n'), []);
    expect(result.hint).toHaveLength(5);
    expect(result.hint[0]).toBe(`s.ts: ${'fallback 0 '.concat('x'.repeat(300)).slice(0, 160)}`);
  });

  it('is empty when no added line holds a word', () => {
    expect(scopeFromDiff('', ['diff --git a/s.ts b/s.ts', '+++ b/s.ts', '@@ -0,0 +1 @@', '+const ok = 1;'].join('\n'), []).hint).toEqual([]);
  });
});

describe('describeChangeScope', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  const write = (file: string, text: string) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); };

  it('reads a real branch: a moved document is two paths and not documents only', async () => {
    dir = mkdtempSync(join(tmpdir(), 'queue-change-scope-'));
    git('init', '-q', '-b', 'main');
    write('docs/plans/a_plan.md', 'one\ntwo\n'); write('src/a.ts', 'export const a = 1;\n');
    git('add', '.'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'work');
    git('mv', 'docs/plans/a_plan.md', 'docs/plans/b_plan.md');
    write('docs/notes.md', 'a temporary note\n');
    git('add', '.'); git('commit', '-qm', 'work');
    const result = await describeChangeScope(dir, 'main');
    expect(result.files.sort()).toEqual(['docs/notes.md', 'docs/plans/a_plan.md', 'docs/plans/b_plan.md']);
    expect(result.documentsOnly).toBe(false);
    expect(result.hint).toEqual(['docs/notes.md: a temporary note']);
  });

  it('reads a documents-only branch', async () => {
    dir = mkdtempSync(join(tmpdir(), 'queue-change-scope-'));
    git('init', '-q', '-b', 'main');
    write('README.md', 'hello\n'); git('add', '.'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'work');
    write('README.md', 'hello\nworld\n'); write('docs/x.md', 'x\n'); git('add', '.'); git('commit', '-qm', 'work');
    const result = await describeChangeScope(dir, 'main');
    expect(result).toMatchObject({ documentsOnly: true, depth: 'light', changedLines: 2, hint: [] });
  });
});
