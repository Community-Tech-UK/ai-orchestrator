import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCheck } from '../ui-hints/cli';
import { NOT_RUN_HERE, isMainFolder, recordPaths, recordSnapshot, runTighten, tightenRecords } from '../tighten-records';
import { collectVisibleErrorSites, presentationSources } from '../visible-error-ratchet';

const HOVER_BAD = '<button title="Close">Close</button>';
const HOVER_GOOD = '<button appTooltip="Close">Close</button>';
const REASON = 'The backdrop scrim closes the dialog when it is clicked.';
const RENDERER_RECORD = 'scripts/visible-error-baseline.json';
const MAIN_RECORD = 'scripts/visible-main-error-baseline.json';

const folders: string[] = [];
let root: string;

function git(args: string[], cwd = root): string {
  // No user or global configuration: a global hooks path or signing key must not reach these throwaway repositories.
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  }).trim();
}
const file = (at: string, path: string, text: string): void => { mkdirSync(join(at, path, '..'), { recursive: true }); writeFileSync(join(at, path), text); };
const read = (at: string, path: string): string => readFileSync(join(at, path), 'utf8');
const component = (html: string, extra = ''): string => `import { Component } from '@angular/core';\n@Component({ imports: [AioTooltipDirective, AppIconButtonDirective], template: ${JSON.stringify(html)} })\nexport class Sample { ${extra} }`;
const OWNER = 'src/renderer/app/sample.component.ts';
const RENDERER_RAW = 'src/renderer/app/raw.service.ts';
const MAIN_RAW = 'src/main/raw.ts';

/** Both records written from what the tree at `at` measures now. */
function writeRecords(at: string): void {
  const counts: Record<string, number> = {};
  for (const [path, source] of presentationSources(at)) for (const site of collectVisibleErrorSites(path, source)) counts[site.key] = (counts[site.key] ?? 0) + 1;
  const only = (prefix: string): string => JSON.stringify(Object.fromEntries(Object.entries(counts).filter(([key]) => key.startsWith(prefix))), null, 2) + '\n';
  file(at, RENDERER_RECORD, only('src/renderer/'));
  file(at, MAIN_RECORD, only('src/main/'));
  expect(runCheck(['--root', at, '--init', '--force']).exitCode).toBe(0);
  expect(runCheck(['--root', at, '--record-wording']).exitCode).toBe(0);
}

/** A small repository: one hover finding, one renderer raw error and one main raw error, all recorded. */
function makeRepository(): void {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'tighten-records-'))); folders.push(root);
  file(root, OWNER, component(HOVER_BAD));
  file(root, RENDERER_RAW, 'export const f = (error: Error) => notice.set(error.message);\n');
  file(root, MAIN_RAW, 'export const g = (error: Error) => ({ content: error.message });\n');
  writeRecords(root);
  git(['init', '-q', '-b', 'main']);
  git(['add', '.']);
  git(['commit', '-qm', 'base']);
}

beforeEach(makeRepository, 30_000);
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const total = (path: string, at = root): number => Object.values(JSON.parse(read(at, path)) as Record<string, number>).reduce((sum, count) => sum + count, 0);

describe('tightenRecords', () => {
  it('lowers the hover record after a fixed finding', () => {
    expect(runCheck(['--root', root]).output).toContain('UI hints OK');
    file(root, OWNER, component(HOVER_GOOD));
    expect(runCheck(['--root', root]).output).toContain('H2a stale');
    const before = recordSnapshot(root);
    expect(tightenRecords(root)).toEqual([]);
    const after = recordSnapshot(root);
    // The record held only this finding. It stays as an empty file, so a fresh checkout still has a record.
    const record = 'scripts/ui-hints/baseline/app.json';
    expect(after.get(record)).not.toBe(before.get(record));
    expect(JSON.parse(after.get(record)!)).toEqual({ rules: {}, markers: {}, unreadable: {} });
    expect([...after].filter(([path, text]) => before.get(path) !== text).map(([path]) => path)).toEqual([record]);
    expect(runCheck(['--root', root]).output).not.toContain('stale');
    expect(read(root, RENDERER_RECORD)).toBe(before.get(RENDERER_RECORD));
  });

  it('lowers each raw-error record after a fixed raw error and says what it did', () => {
    const [renderer, main] = [total(RENDERER_RECORD), total(MAIN_RECORD)];
    expect([renderer, main]).toEqual([1, 1]);
    file(root, RENDERER_RAW, 'export const f = (error: Error) => notice.set(presentError(error).headline);\n');
    expect(tightenRecords(root)).toEqual([`${RENDERER_RECORD}: 1 -> 0`]);
    expect(read(root, RENDERER_RECORD)).toBe('{}\n');
    file(root, MAIN_RAW, 'export const g = (error: Error) => ({ content: presentError(error).headline });\n');
    expect(tightenRecords(root)).toEqual([`${MAIN_RECORD}: 1 -> 0`]);
    expect(tightenRecords(root)).toEqual([]);
  });

  it('leaves a raw-error record with Windows line endings alone when no count fell', () => {
    for (const path of [RENDERER_RECORD, MAIN_RECORD]) file(root, path, read(root, path).replaceAll('\n', '\r\n'));
    const before = recordSnapshot(root);
    expect(tightenRecords(root)).toEqual([]);
    expect(recordSnapshot(root).get(RENDERER_RECORD)).toBe(before.get(RENDERER_RECORD));
    expect(recordSnapshot(root).get(MAIN_RECORD)).toBe(before.get(MAIN_RECORD));
  });

  it('leaves both records unchanged after a slip, and says so', () => {
    file(root, OWNER, component(HOVER_BAD + HOVER_BAD));
    file(root, RENDERER_RAW, 'export const f = (error: Error) => notice.set(error.message) + notice.set(`${error}`);\n');
    file(root, MAIN_RAW, 'export const g = (error: Error) => ({ content: presentError(error).headline });\n');
    const before = recordSnapshot(root);
    const lines = tightenRecords(root);
    expect(lines).toContain('ui-hints records left as they are: a count is above its record');
    // The raw-error record is judged on its own: a new site is never added, and the fixed main one is lowered.
    expect(read(root, RENDERER_RECORD)).toBe(before.get(RENDERER_RECORD));
    expect(lines).toContain(`${MAIN_RECORD}: 1 -> 0`);
    for (const [path, text] of before) if (path !== MAIN_RECORD) expect(read(root, path)).toBe(text);
  });
});

describe('tightenRecords with a written marker reason', () => {
  it('still has the reason after a tighten', () => {
    // A marker raised with `--exempt`, then a hover finding elsewhere that gets fixed.
    file(root, 'src/renderer/app/other.component.ts', component(HOVER_BAD));
    writeRecords(root);
    file(root, OWNER, component('<button aria-label="Close" data-ui-hints-exempt="backdrop">x</button>'));
    expect(runCheck(['--root', root, '--exempt', OWNER, 'backdrop', '--reason', REASON]).exitCode).toBe(0);
    const baseline = 'scripts/ui-hints/baseline/app.json';
    expect(read(root, baseline)).toContain(REASON);
    file(root, 'src/renderer/app/other.component.ts', component(HOVER_GOOD));
    expect(runCheck(['--root', root]).output).toContain('H2a stale');
    tightenRecords(root);
    expect(read(root, baseline)).toContain(REASON);
    expect(runCheck(['--root', root]).output).not.toContain('stale');
  });
});

describe('isMainFolder and runTighten', () => {
  it('is true for a folder with its own .git directory and false for a linked checkout', () => {
    const job = join(root, '.worktrees', 'job');
    git(['worktree', 'add', '-q', '-b', 'queue/job', job]);
    expect(isMainFolder(root)).toBe(true);
    expect(isMainFolder(job)).toBe(false);
  });

  it('writes nothing in the main folder, whoever calls it', () => {
    file(root, OWNER, component(HOVER_GOOD));
    file(root, RENDERER_RAW, 'export const f = 1;\n');
    const before = recordSnapshot(root);
    expect(runTighten(root, { stage: true })).toEqual([NOT_RUN_HERE]);
    expect(recordSnapshot(root)).toEqual(before);
    expect(git(['diff', '--cached', '--name-only'])).toBe('');
    // And through the real command, with the exit code the hook relies on.
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/tighten-records.ts', '--root', root, '--stage'], { cwd: process.cwd(), encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(NOT_RUN_HERE + '\n');
    expect(recordSnapshot(root)).toEqual(before);
  }, 30_000);

  it('in a job checkout lowers the records after a fix and stages only the files it changed', () => {
    const job = join(root, '.worktrees', 'job');
    git(['worktree', 'add', '-q', '-b', 'queue/job', job]);
    file(job, OWNER, component(HOVER_GOOD));
    expect(runTighten(job, { stage: true })).toEqual([]);
    expect(git(['diff', '--cached', '--name-only'], job)).toBe('scripts/ui-hints/baseline/app.json');
    expect(total(RENDERER_RECORD, job)).toBe(1);
    // Fix a raw error too: the staged list grows by exactly that file; a second run changes nothing.
    file(job, RENDERER_RAW, 'export const f = 1;\n');
    expect(runTighten(job, { stage: true })).toEqual([`${RENDERER_RECORD}: 1 -> 0`]);
    expect(git(['diff', '--cached', '--name-only'], job).split('\n').sort()).toEqual(['scripts/ui-hints/baseline/app.json', RENDERER_RECORD]);
    expect(runTighten(job, { stage: true })).toEqual([]);
    // The main folder was not touched.
    expect(total(RENDERER_RECORD)).toBe(1);
  });

  it('commits the removal of an emptied record file, and a fresh checkout still passes when the last one empties', () => {
    const shared = 'src/renderer/app/shared/other.component.ts';
    file(root, shared, component(HOVER_BAD));
    writeRecords(root);
    git(['add', '.']);
    git(['commit', '-qm', 'a second record file']);
    const job = join(root, '.worktrees', 'job');
    git(['worktree', 'add', '-q', '-b', 'queue/job', job]);
    file(job, shared, component(HOVER_GOOD));
    expect(runTighten(job, { stage: true })).toEqual([]);
    expect(git(['diff', '--cached', '--name-status'], job)).toBe('D\tscripts/ui-hints/baseline/shared.json');
    file(job, OWNER, component(HOVER_GOOD));
    expect(runTighten(job, { stage: true })).toEqual([]);
    git(['add', 'src'], job);
    git(['commit', '-qm', 'every hover finding fixed'], job);
    // Git keeps no empty folders, so only a second checkout shows what the next job would get.
    const fresh = join(root, '.worktrees', 'fresh');
    git(['worktree', 'add', '-q', '--detach', fresh, 'queue/job']);
    const checked = runCheck(['--root', fresh]);
    expect(checked.output).toContain('UI hints OK');
    expect(checked.exitCode).toBe(0);
  }, 30_000);

  it('without --stage leaves the lowered files unstaged', () => {
    const job = join(root, '.worktrees', 'job');
    git(['worktree', 'add', '-q', '-b', 'queue/job', job]);
    file(job, RENDERER_RAW, 'export const f = 1;\n');
    expect(runTighten(job)).toEqual([`${RENDERER_RECORD}: 1 -> 0`]);
    expect(git(['diff', '--cached', '--name-only'], job)).toBe('');
    expect(git(['diff', '--name-only', '--', 'scripts'], job)).toBe(RENDERER_RECORD);
  });
});

describe('the record list', () => {
  it('holds the three record places, and generated-artifacts.json names neither them nor the script', () => {
    expect(recordPaths()).toEqual([RENDERER_RECORD, MAIN_RECORD, 'scripts/ui-hints/baseline']);
    const generated = readFileSync(join(process.cwd(), 'scripts/generated-artifacts.json'), 'utf8');
    expect(generated).not.toContain('tighten');
    expect(generated).not.toContain('record-files');
    for (const path of recordPaths()) expect(generated).not.toContain(path);
    const names = (JSON.parse(generated) as { artifacts: string[]; generators: string[] });
    expect([...names.artifacts, ...names.generators].some(entry => /baseline|tighten/.test(entry))).toBe(false);
  });
});
