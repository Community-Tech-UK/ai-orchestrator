import { mkdtemp, readFile, readdir, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { processAttachments } from './file-handler';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'file-handler-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const file = (name: string, text: string) => ({
  name, type: 'text/plain', size: text.length, data: `data:text/plain;base64,${Buffer.from(text).toString('base64')}`,
});
const folder = () => join(root, '.claude-attachments', 'session');
const save = async (...files: ReturnType<typeof file>[]) =>
  (await processAttachments(files, 'session', root)).map((saved) => saved.filePath);

describe('processAttachments', () => {
  it('keeps two different files with the same name in one message', async () => {
    const paths = await save(file('README.md', 'first'), file('README.md', 'second'));
    expect(paths).toEqual([join(folder(), 'README.md'), join(folder(), 'README-2.md')]);
    expect(await Promise.all(paths.map((path) => readFile(path, 'utf8')))).toEqual(['first', 'second']);
  });

  it('does not change a file an earlier message pointed to', async () => {
    const [earlier] = await save(file('notes', 'old'));
    const [later] = await save(file('notes', 'new'));
    expect(later).toBe(join(folder(), 'notes-2'));
    expect(await readFile(earlier!, 'utf8')).toBe('old');
  });

  it('reuses the path when the same file is sent again', async () => {
    const first = await save(file('notes.txt', 'same'));
    expect(await save(file('notes.txt', 'same'))).toEqual(first);
    expect(await readdir(folder())).toEqual(['notes.txt']);
  });

  it('counts sending a file again as fresh use, because cleanup goes by age', async () => {
    const [path] = await save(file('notes.txt', 'same'));
    await utimes(path!, 0, 0);
    await save(file('notes.txt', 'same'));
    expect(Date.now() - (await stat(path!)).mtimeMs).toBeLessThan(60_000);
  });

  it('never saves outside the session folder', async () => {
    expect(await save(file('../../escape.txt', 'x'))).toEqual([join(folder(), 'escape.txt')]);
    expect((await readdir(root)).sort()).toEqual(['.claude-attachments']);
  });
});
