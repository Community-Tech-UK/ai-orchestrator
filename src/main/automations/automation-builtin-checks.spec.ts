import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  FOLDER_MAX_DEPTH,
  FOLDER_MAX_ENTRIES,
  PAGE_MAX_BYTES,
  captureFolder,
  capturePage,
  pageToText,
} from './automation-builtin-checks';

describe('captureFolder', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-folder-check-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const write = (relative: string, content = 'x', mtimeSeconds?: number): void => {
    const full = path.join(dir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    if (mtimeSeconds !== undefined) fs.utimesSync(full, mtimeSeconds, mtimeSeconds);
  };
  const text = async (): Promise<string> => {
    const result = await captureFolder(dir, '/unused');
    if (!result.ok) throw new Error(result.error);
    return result.text;
  };

  it('lists each entry as path, size and modified seconds, in a fixed order', async () => {
    write('b.txt', 'hello', 1_700_000_000);
    write('a/inner.txt', 'hi', 1_700_000_100);
    expect(await text()).toBe([
      'a/\t0\t0',
      'a/inner.txt\t2\t1700000100',
      'b.txt\t5\t1700000000',
    ].join('\n'));
  });

  it('gives the same text for an unchanged folder and different text for a touched or added file', async () => {
    write('a.txt', 'one', 1_700_000_000);
    const before = await text();
    expect(await text()).toBe(before);
    fs.utimesSync(path.join(dir, 'a.txt'), 1_700_000_500, 1_700_000_500);
    const touched = await text();
    expect(touched).not.toBe(before);
    write('new.txt');
    expect(await text()).not.toBe(touched);
  });

  it('leaves out node_modules and .git, and stops at the depth limit', async () => {
    write('node_modules/pkg/index.js');
    write('.git/HEAD');
    write('keep.txt');
    let deep = '';
    for (let level = 1; level <= FOLDER_MAX_DEPTH + 1; level++) deep = path.join(deep, `d${level}`);
    write(path.join(deep, 'too-deep.txt'));
    const listing = await text();
    expect(listing).not.toContain('node_modules');
    expect(listing).not.toContain('.git');
    expect(listing).toContain('keep.txt');
    expect(listing).toContain(`d1/d2/d3/d4/\t0\t0`);
    expect(listing).not.toContain('d5');
  });

  it('does not follow a symbolic link, and lists it as itself', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-folder-outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
      fs.symlinkSync(outside, path.join(dir, 'link'));
      const listing = await text();
      expect(listing).toContain('link\t');
      expect(listing).not.toContain('secret.txt');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('stops at 5,000 entries and says so, the same way every time', async () => {
    for (let index = 0; index < FOLDER_MAX_ENTRIES + 3; index++) fs.writeFileSync(path.join(dir, `f${String(index).padStart(5, '0')}`), '');
    const listing = await text();
    const lines = listing.split('\n');
    expect(lines).toHaveLength(FOLDER_MAX_ENTRIES + 1);
    expect(lines.at(-1)).toBe(`(listing stopped at ${FOLDER_MAX_ENTRIES} entries)`);
    expect(await text()).toBe(listing);
  });

  it('an empty folder is an empty listing, not an error', async () => {
    expect(await captureFolder(dir, '/unused')).toEqual({ ok: true, text: '' });
  });

  it('a missing folder, or a file, is an error and never "no change"', async () => {
    const missing = await captureFolder(path.join(dir, 'nope'), '/unused');
    expect(missing).toMatchObject({ ok: false });
    write('file.txt');
    const file = await captureFolder(path.join(dir, 'file.txt'), '/unused');
    expect(file).toMatchObject({ ok: false, error: expect.stringContaining('is not a folder') });
  });

  it('takes a relative folder from the job folder', async () => {
    write('inbox/a.txt', 'x', 1_700_000_000);
    expect(await captureFolder('inbox', dir)).toEqual({ ok: true, text: 'a.txt\t1\t1700000000' });
  });
});

describe('pageToText', () => {
  it('drops scripts, styles, comments and tags, keeping one line per piece of text', () => {
    const html = [
      '<!doctype html><html><head><title> Status </title><style>body { color: red }</style>',
      '<SCRIPT type="text/javascript">var ad = "<b>not text</b>";</SCRIPT></head>',
      '<body><!-- a <b>comment</b> --><h1>All   systems</h1><p>working <a href="/x">fine</a></p></body></html>',
    ].join('\n');
    expect(pageToText(html)).toBe('Status\nAll systems\nworking\nfine');
  });

  it('a changed advert script does not change the text', () => {
    const page = (ad: string): string => `<p>News</p><script>${ad}</script><p>More</p>`;
    expect(pageToText(page('track(1)'))).toBe(pageToText(page('track(2); more()')));
  });

  it('keeps a bare less-than sign that is not a tag', () => {
    expect(pageToText('<p>1 < 2 and 3 > 2</p>')).toBe('1 < 2 and 3 > 2');
  });

  it('treats unclosed markup as running to the end of the page, in linear time', () => {
    expect(pageToText('<p>before</p><script>var a = 1;')).toBe('before');
    expect(pageToText('<p>before</p><!-- never closed')).toBe('before');
    expect(pageToText('<p>before</p><div class="x"')).toBe('before');
    const started = Date.now();
    pageToText('<script>'.repeat(120_000));
    pageToText('<'.repeat(500_000) + 'a');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('collapses white space and leaves a plain-text page as its lines', () => {
    expect(pageToText('one   two\t three\n\n\n  four  \r\nfive')).toBe('one two three\nfour\nfive');
  });
});

describe('capturePage', () => {
  const respond = (body: string, init: ResponseInit = { status: 200 }): Response => new Response(body, init);
  const stub = (...responses: Array<Response | Error>): ReturnType<typeof vi.fn> => {
    const queue = [...responses];
    return vi.fn(async () => {
      const next = queue.shift();
      if (next === undefined) throw new Error('no more responses');
      if (next instanceof Error) throw next;
      return next;
    });
  };

  it('returns the text of the page, with tags and scripts removed', async () => {
    const fetchImpl = stub(respond('<html><script>x()</script><body><p>Hello   world</p></body></html>'));
    expect(await capturePage('https://example.com/a', { fetchImpl: fetchImpl as unknown as typeof fetch }))
      .toEqual({ ok: true, text: 'Hello world' });
    expect(fetchImpl).toHaveBeenCalledWith('https://example.com/a', expect.objectContaining({ redirect: 'manual' }));
  });

  it('follows up to three redirects, to https only', async () => {
    const redirect = (to: string): Response => respond('', { status: 302, headers: { location: to } });
    const ok = stub(redirect('/b'), redirect('https://example.com/c'), redirect('d'), respond('<p>done</p>'));
    expect(await capturePage('https://example.com/a', { fetchImpl: ok as unknown as typeof fetch })).toEqual({ ok: true, text: 'done' });
    expect(ok).toHaveBeenNthCalledWith(2, 'https://example.com/b', expect.anything());
    expect(ok).toHaveBeenNthCalledWith(4, 'https://example.com/d', expect.anything());

    const tooMany = stub(redirect('/1'), redirect('/2'), redirect('/3'), redirect('/4'), respond('x'));
    expect(await capturePage('https://example.com/a', { fetchImpl: tooMany as unknown as typeof fetch }))
      .toMatchObject({ ok: false, error: expect.stringContaining('more than 3 times') });

    const downgrade = stub(redirect('http://example.com/plain'));
    expect(await capturePage('https://example.com/a', { fetchImpl: downgrade as unknown as typeof fetch }))
      .toMatchObject({ ok: false, error: expect.stringContaining('not https') });
  });

  it('a status outside 200 to 299 is an error, never an empty page', async () => {
    for (const status of [404, 403, 500]) {
      const result = await capturePage('https://example.com/a', { fetchImpl: stub(respond('gone', { status })) as unknown as typeof fetch });
      expect(result).toMatchObject({ ok: false, error: `the page answered with status ${status}` });
    }
  });

  it('a network failure is an error', async () => {
    const result = await capturePage('https://example.com/a', { fetchImpl: stub(new Error('getaddrinfo ENOTFOUND')) as unknown as typeof fetch });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('ENOTFOUND') });
  });

  it('a page that never answers is an error after the time limit', async () => {
    const hang = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const result = await capturePage('https://example.com/a', { timeoutMs: 30, fetchImpl: hang as unknown as typeof fetch });
    expect(result).toEqual({ ok: false, error: 'timed out after 30 ms' });
  });

  it('reads at most 1 MB of the page', async () => {
    const big = `<p>start</p>${'x '.repeat(PAGE_MAX_BYTES)}<p>never read</p>`;
    const result = await capturePage('https://example.com/a', { fetchImpl: stub(respond(big)) as unknown as typeof fetch });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text.startsWith('start')).toBe(true);
      expect(result.text).not.toContain('never read');
      expect(result.text.length).toBeLessThanOrEqual(PAGE_MAX_BYTES);
    }
  });
});
