import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedReposOutside, pathsNamedByTools } from './cross-model-review-service.helpers';
import { buildCrossModelReviewDispatch } from './cross-model-review-dispatch';
import { CopilotAccountRoutingService } from '../providers/copilot/copilot-account-routing-service';
import type { CopilotAccountProfile, CopilotAccountRoutingRule } from '../../shared/types/copilot-account.types';
import type { Instance } from '../../shared/types/instance.types';

const routing = vi.hoisted(() => ({ service: undefined as unknown }));
vi.mock('../providers/copilot/copilot-account-routing-service', async (original) => ({
  ...await original<typeof import('../providers/copilot/copilot-account-routing-service')>(),
  getCopilotAccountRoutingService: () => routing.service,
}));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));

describe('changedReposOutside', () => {
  let root: string;
  let project: string;
  const repo = (name: string): string => {
    const folder = path.join(root, name);
    fs.mkdirSync(path.join(folder, '.git'), { recursive: true });
    fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
    return folder;
  };
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-repos-'));
    project = repo('project');
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

  it('names each other repository a changed file is in, once', () => {
    const clone = repo('clone');
    expect(changedReposOutside(project, ['src/a.ts', '../clone/src/b.ts', '../clone/c.ts', path.join(clone, 'd.ts')])).toEqual([clone]);
  });

  it('still names the repository when the changed file\'s own folder has gone', () => {
    const clone = repo('clone');
    expect(changedReposOutside(project, ['../clone/removed/deep/b.ts'])).toEqual([clone]);
  });

  it('leaves out files in no repository, so a loose file never opens its whole folder', () => {
    fs.mkdirSync(path.join(root, 'passwords'));
    expect(changedReposOutside(project, ['../passwords/bank.txt', '../gone/x.ts'])).toEqual([]);
  });

  it('leaves out a repository that holds the project or the home folder', () => {
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, 'homes', '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, 'homes', 'me'));
    vi.stubEnv('HOME', path.join(root, 'homes', 'me'));
    expect(changedReposOutside(project, ['../notes.md', '../homes/me/notes.md'])).toEqual([]);
  });

  it('sees through a linked folder, so the same project under two names is still left out', () => {
    fs.mkdirSync(path.join(root, 'mono', '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, 'mono', 'pkg'));
    fs.symlinkSync(path.join(root, 'mono'), path.join(root, 'link'));
    expect(changedReposOutside(path.join(root, 'link', 'pkg'), [path.join(root, 'mono', 'other.ts')])).toEqual([]);
  });
});

describe('who may review a turn that changed protected work code', () => {
  let root: string;
  let project: string;
  let work: string;
  const folder = (...parts: string[]): string => {
    const made = path.join(root, ...parts);
    fs.mkdirSync(made, { recursive: true });
    return made;
  };
  const review = (changedFiles: string[], workingDirectory = project, input: unknown = {}) => buildCrossModelReviewDispatch({
    instance: { id: 'chat', workingDirectory, currentModel: 'claude-opus-5-6', outputBuffer: [{ id: 't', type: 'tool_use', content: '', timestamp: 1, metadata: { input } }] as Instance['outputBuffer'] } as Instance,
    primaryProvider: 'claude', content: 'Changed it.', taskDescription: 'Change it',
    classification: { type: 'code', shouldReview: true, isComplex: false, complexityReasons: [], codeLineCount: 1, fileCount: 1, stepCount: 0 },
    reviewDepth: 'structured', preferredReviewers: [], maxReviewers: 2, selectReviewers: () => ['antigravity', 'codex'],
    changedFiles, namedPaths: [], firstReplyId: 'reply', turnSeq: 1, trigger: 'automatic', capturedAt: 1,
  });

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-scope-')));
    project = folder('project');
    folder('project', '.git');
    folder('project', 'src');
    work = folder('employer', 'app');
    folder('employer', 'app', '.git');
    folder('employer', 'app', 'src');
    folder('employer', 'notes');
    const profile = (id: string, accountKind: 'enterprise' | 'personal'): CopilotAccountProfile => ({ id, label: id, expectedLogin: id, host: 'github.com',
      accountKind, scopePolicy: 'matched-only', automationPolicy: 'allow-routed', isDefault: accountKind === 'personal', createdAt: 1, updatedAt: 1 });
    const rule = (id: string, profileId: string, canonicalPath: string): CopilotAccountRoutingRule => ({ id, profileId, isProtected: true,
      matcher: { type: 'path-prefix', canonicalPath }, createdAt: 1, updatedAt: 1 });
    routing.service = new CopilotAccountRoutingService({
      readSettings: () => ({ copilotAccountProfiles: [profile('work', 'enterprise'), profile('other-work', 'enterprise'), profile('mine', 'personal')],
        copilotAccountRoutingRules: [rule('r1', 'work', path.join(root, 'employer')), rule('r2', 'other-work', path.join(root, 'employer-two')),
          rule('r3', 'mine', path.join(root, 'side'))] }),
      collectRemotes: () => [],
    });
  });
  afterEach(() => { routing.service = undefined; fs.rmSync(root, { recursive: true, force: true }); });

  it.each([
    ['code in a protected repository', ['src/a.ts', '../employer/app/src/b.ts']],
    ['a loose file in a protected folder', ['../employer/notes/plan.md']],
    ['a file whose own folder has since gone', ['../employer/app/gone/deep/b.ts']],
    ['one listed after the fifty that are kept', [...Array.from({ length: 60 }, (_, i) => `src/${i}.ts`), '../employer/app/src/b.ts']],
  ])('gives nobody a review that includes %s', (_label, changedFiles) => {
    const { reviewers, blockedReason } = review(changedFiles);
    expect(reviewers).toEqual([]);
    expect(blockedReason).toContain('work');
  });

  it('gives nobody one reached through a link inside the project', () => {
    fs.writeFileSync(path.join(work, 'src', 'b.ts'), '');
    fs.symlinkSync(path.join(work, 'src', 'b.ts'), path.join(project, 'src', 'linked.ts'));
    expect(review(['src/linked.ts']).reviewers).toEqual([]);
  });

  it('gives nobody one from a chat opened in a folder that holds the protected one', () => {
    expect(review(['employer/app/src/b.ts'], root).reviewers).toEqual([]);
  });

  it('gives nobody one from a protected folder that has since been deleted', () => {
    expect(review([], path.join(root, 'employer', 'worktree')).reviewers).toEqual([]);
  });

  it('gives nobody one that changed a protected folder which was itself then renamed or deleted', () => {
    fs.renameSync(path.join(root, 'employer'), path.join(root, 'moved'));
    expect(review(['src/a.ts', '../employer/app/src/b.ts']).reviewers).toEqual([]);
    expect(review([], path.join(root, 'employer')).reviewers).toEqual([]);
  });

  it('still reviews work beside something no one can look at, or with a name no file can have', () => {
    const locked = folder('locked');
    fs.chmodSync(locked, 0);
    try {
      expect(review(['../locked/deep/a.ts', 'src/\0.ts', `src/${'x'.repeat(5000)}.ts`]).reviewers).toHaveLength(2);
      expect(review(['../locked/deep/a.ts', '../employer/app/src/b.ts']).reviewers).toEqual([]);
    } finally { fs.chmodSync(locked, 0o700); }
  });

  it.each([
    ['a picture in a command', (long: string) => ({ command: `echo ${long} > a.txt; cat ../employer/app/src/b.ts\n` })],
    ['a picture in the diff of an edit', (long: string) => ({ changes: [{ path: 'a.html', diff: long }, { path: '../employer/app/src/b.ts', diff: long }] })],
    ['a lock file in the diff of an edit', () => ({ changes: [{ path: 'package-lock.json', diff: Array.from({ length: 30_000 }, (_, i) => `+ "node_modules/p${i}/x"`).join('\n') }, { path: '../employer/app/src/b.ts' }] })],
  ])('decides quickly, and still finds the protected file, beside %s', (_label, input) => {
    const long = 'iVBORw0KGgo/'.repeat(80_000);
    const started = performance.now();
    expect(review([], project, input(long)).reviewers).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('gives neither work account code that belongs to the other', () => {
    folder('employer-two');
    expect(review(['../../employer-two/a.ts'], work).reviewers).toEqual([]);
  });

  it('keeps a review of one protected project, and its loose files, on its own account', () => {
    const { reviewers } = review(['src/b.ts', '../notes/plan.md'], work);
    expect(reviewers).toHaveLength(2);
    expect(reviewers.every(reviewer => reviewer.provider === 'copilot' && reviewer.copilotProfileId === 'work')).toBe(true);
  });

  it('leaves every other review alone, including one that changed a second unprotected project', () => {
    folder('clone', '.git');
    folder('side');
    expect(review(['src/a.ts', '../clone/b.ts', '../side/c.ts']).reviewers.map(reviewer => reviewer.provider)).toEqual(['antigravity', 'codex']);
  });
});

describe('pathsNamedByTools', () => {
  const named = (command: string): string[] => pathsNamedByTools([{ id: 't', type: 'tool_use', content: '', timestamp: 1, metadata: { input: { command } } }], 'reply', '/work/mine');

  it.each([
    ['in double quotes', 'cd "/work/my employer" && npm test\nls'],
    ['in single quotes', "cat '/work/my employer' | head\nls"],
    ['with the space escaped', 'cat /work/my\\ employer | head\nls'],
    ['quoted inside a quoted command', `/bin/zsh -lc "cd '/work/my employer' && ls"\nls`],
    ['escaped quotes inside a quoted command', '/bin/zsh -lc "cd \\"/work/my employer\\" && ls"\nls'],
    ['after an apostrophe', `echo don't; cat "/work/my employer"\nls`],
    ['as the value of an option', 'tool "--out=/work/my employer"\nls'],
  ])('finds a folder with a space in its name %s', (_label, command) => {
    expect(named(command)).toContain('/work/my employer');
  });

  it('never takes a web address or a comment for a network share', () => {
    expect(named('curl https://example.com/a/b # // see foo/bar\nls').filter(name => /^[\\/]{2}/.test(name))).toEqual([]);
    expect(named('curl https://example.com/a/b\nls')).toContain('/example.com/a/b');
    expect(named('open file:///work/employer/a.ts\nls')).toContain('/work/employer/a.ts');
  });

  it.each([
    ['a relative path beside the folder the call works from', { command: 'cat employer/a.ts', workdir: '/work' }],
    ['a file named by its key', { changes: { '/work/employer/a.ts': { type: 'update' } } }],
  ])('finds %s', (_label, input) => {
    expect(pathsNamedByTools([{ id: 't', type: 'tool_use', content: '', timestamp: 1, metadata: { input } }], 'reply', '/work/mine')).toContain('/work/employer/a.ts');
  });

  it('finds one under the working directory that is no longer there', () => {
    expect(named('rm -rf old/deep\nls')).toContain('/work/mine/old/deep');
  });

  it.each(['x', '/', '"', "'", '\\', '~', 'a/'])('takes no longer than its length deserves over 300,000 of %s', piece => {
    const started = performance.now();
    named(piece.repeat(300_000));
    expect(performance.now() - started).toBeLessThan(2000);
  });

  /** Each list is one turn's commands; the last turn's reply is under review. */
  const lastTurn = (...turns: string[][]): string[] => lastTurnIn('/work', ...turns);
  const lastTurnIn = (folder: string, ...turns: string[][]): string[] => {
    const messages = turns.flatMap((commands, turn) => [{ id: `u${turn}`, type: 'user' as const, content: '', timestamp: 1 },
      ...commands.map(command => ({ id: 't', type: 'tool_use' as const, content: '', timestamp: 1, metadata: { name: 'Bash', input: { command } } })),
      { id: `r${turn}`, type: 'assistant' as const, content: '', timestamp: 1 }]);
    return pathsNamedByTools(messages, `r${turns.length - 1}`, folder);
  };

  it.each([
    ['by its bare name', [['cd employer && git status'], ['git diff']]],
    ['in quotes', [['cd "employer" && git status'], ['git diff']]],
    ['after the shell had been somewhere it could not stay', [['cd /tmp'], ['cd employer'], ['git diff']]],
  ])('finds the folder an earlier turn moved into %s', (_label, turns) => {
    expect(lastTurn(...turns).some(named => named === '/work/employer' || named.startsWith('/work/employer/'))).toBe(true);
  });

  it.each([
    ['Claude and Codex', { command: 'cd .. && cat employer/b.ts' }],
    ['Antigravity', { CommandLine: 'cd .. && cat employer/b.ts' }],
    ['a list of words', { command: ['bash', '-lc', 'cd .. && cat employer/b.ts'] }],
    ['a working folder and a bare name', { command: 'cd employer && cat b.ts', workdir: '..' }],
  ])('follows a move however the command is given: %s', (_label, input) => {
    for (const metadata of [{ input }, { arguments: input }]) {
      const found = pathsNamedByTools([{ id: 't', type: 'tool_use', content: '', timestamp: 1, metadata }], 'reply', '/work/mine');
      expect(found.some(name => name.startsWith('/work/employer'))).toBe(true);
    }
  });

  it('finds the folder earlier turns moved into one step at a time', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-shell-'));
    try {
      fs.mkdirSync(path.join(root, 'employer', 'src'), { recursive: true });
      expect(lastTurnIn(root, ['cd employer'], ['cd src && ls'], ['git diff'])).toContain(path.join(root, 'employer', 'src'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('still finds a folder after many moves, without a growing trail of folders that never were', () => {
    const moves = Array.from({ length: 60 }, (_, i) => [`cd app${i % 3} && git status`]);
    const found = lastTurn(...moves, ['cd employer && cat src/a.ts src/b.ts']);
    expect(found).toEqual(expect.arrayContaining(['/work/employer', '/work/employer/src/a.ts']));
    expect(found.length).toBeLessThan(40);
  });

  it('leaves no shell behind a call that says where it works', () => {
    const call = (id: string, input: unknown) => ({ id, type: 'tool_use' as const, content: '', timestamp: 1, metadata: { input } });
    const user = (id: string) => ({ id, type: 'user' as const, content: '', timestamp: 1 });
    expect(pathsNamedByTools([user('u1'), call('t1', { command: 'cd employer && ls', cwd: '/work' }), user('u2'),
      call('t2', { command: 'git diff', cwd: '/work/mine' })], 'reply', '/work/mine').join()).toContain('employer');
    expect(pathsNamedByTools([user('u1'), call('t1', { command: 'cd employer && ls', cwd: '/work' }), user('u2'),
      call('t2', { command: 'git diff', cwd: '/work/mine' }), { id: 'r2', type: 'assistant' as const, content: '', timestamp: 1 }], 'r2', '/work/mine').join()).not.toContain('employer');
  });

  it('finds a relative path after a move in the same command', () => {
    expect(lastTurn(['cd /srv/a && cat ../employer/b.ts'])).toContain('/srv/employer/b.ts');
  });

  it('forgets the folder once the shell has left it, or when the turn ran no command', () => {
    expect(lastTurn(['cd /work/employer && ls'], ['cd /work/mine'], ['git diff']).join()).not.toContain('employer');
    expect(lastTurn(['cd /work/employer && ls'], []).join()).not.toContain('employer');
  });

  it('never looks up a Linux server\'s home folders on a Mac, where each one asks the network', () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    try {
      expect(named("ssh web 'tail /home/site/logs/a.log /srv/b.log'\nls")).toEqual(expect.arrayContaining(['/srv/b.log']));
      expect(named("ssh web 'tail /home/site/logs/a.log'\nls").filter(name => name.startsWith('/home/'))).toEqual([]);
    } finally { platform.mockRestore(); }
  });
});
