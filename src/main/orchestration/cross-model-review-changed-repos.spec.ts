import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedReposOutside } from './cross-model-review-service.helpers';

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
