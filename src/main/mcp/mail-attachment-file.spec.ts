import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveMailAttachmentFile, sanitizeAttachmentFileName } from './mail-attachment-file';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: vi.fn(actual.writeFile) };
});

const file = (name: string, text = 'sheet-bytes') => ({ name, contentType: 'application/octet-stream', bytes: Buffer.from(text) });
const posixOnly = process.platform === 'win32' ? it.skip : it;

describe('saveMailAttachmentFile', () => {
  let root: string;
  beforeEach(async () => { root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'aio-mail-attachment-spec-'))); });
  afterEach(async () => {
    vi.mocked(fsp.writeFile).mockClear();
    await fsp.rm(root, { recursive: true, force: true });
  });

  posixOnly('writes the bytes to a new 0600 file alone in a fresh 0700 folder, a different folder each time', async () => {
    const first = await saveMailAttachmentFile(file('targets.xlsx'), root);
    const second = await saveMailAttachmentFile(file('targets.xlsx'), root);
    expect(first).toEqual({ path: expect.any(String), fileName: 'targets.xlsx', size: 11, contentType: 'application/octet-stream' });
    expect(path.isAbsolute(first.path)).toBe(true);
    expect(path.dirname(first.path)).not.toBe(path.dirname(second.path));
    expect(path.dirname(path.dirname(first.path))).toBe(root);
    await expect(fsp.readFile(first.path, 'utf8')).resolves.toBe('sheet-bytes');
    expect((await fsp.stat(first.path)).mode & 0o777).toBe(0o600);
    expect((await fsp.stat(path.dirname(first.path))).mode & 0o777).toBe(0o700);
    expect(await fsp.readdir(path.dirname(first.path))).toEqual(['targets.xlsx']);
  });

  it('keeps a hostile name inside its own folder', async () => {
    const saved = await saveMailAttachmentFile(file('../../evil.sh'), root);
    expect(path.dirname(path.dirname(saved.path))).toBe(root);
    expect(saved.fileName).not.toMatch(/[\\/]/);
    expect(saved.fileName.endsWith('.sh')).toBe(true);
    expect(await fsp.readdir(root)).toHaveLength(1);
  });

  it('removes its own folder when the write fails, leaving nothing behind', async () => {
    vi.mocked(fsp.writeFile).mockRejectedValueOnce(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }));
    await expect(saveMailAttachmentFile(file('targets.xlsx'), root)).rejects.toThrow(/ENOSPC/);
    expect(await fsp.readdir(root)).toEqual([]);
  });
});

describe('sanitizeAttachmentFileName', () => {
  it('removes folders, control and invisible formatting characters, and leading dots', () => {
    expect(sanitizeAttachmentFileName('../../evil.sh')).toBe('_.._evil.sh');
    expect(sanitizeAttachmentFileName('C:\\Windows\\run.bat')).toBe('C__Windows_run.bat');
    expect(sanitizeAttachmentFileName('re\u0000port\u0007\n.pdf')).toBe('report.pdf');
    // A right-to-left override can make "invoice\u202Excod.exe" look like it ends in .docx.
    expect(sanitizeAttachmentFileName('invoice\u202Excod.exe')).toBe('invoicexcod.exe');
    expect(sanitizeAttachmentFileName('...hidden.txt')).toBe('hidden.txt');
    expect(sanitizeAttachmentFileName('report.pdf. . ')).toBe('report.pdf');
  });

  it('falls back to a plain name when nothing usable is left', () => {
    expect(sanitizeAttachmentFileName('')).toBe('attachment');
    expect(sanitizeAttachmentFileName('..')).toBe('attachment');
    expect(sanitizeAttachmentFileName('\u0001\u0002')).toBe('attachment');
  });

  it('caps a long name and keeps its extension', () => {
    const long = sanitizeAttachmentFileName(`${'é'.repeat(300)}.xlsx`);
    expect(long.endsWith('.xlsx')).toBe(true);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(200);
    expect(sanitizeAttachmentFileName('Comms KPIs 2026.xlsx')).toBe('Comms KPIs 2026.xlsx');
  });
});
