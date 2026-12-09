/**
 * The two built-in tests for an automation's pre-check: "a folder changed" and "a web page changed".
 *
 * Each one only produces the text to compare. Everything after that (whitespace normalising, the hash, the first-check
 * and change notes, the baseline that moves only after the AI run succeeds, `onError`) is the shared code in
 * `automation-pre-check.ts`. A failure is always an error result, never "nothing changed", so a broken test cannot
 * hide work.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export const FOLDER_MAX_DEPTH = 4;
export const FOLDER_MAX_ENTRIES = 5_000;
export const PAGE_TIMEOUT_MS = 30_000;
export const PAGE_MAX_BYTES = 1024 * 1024;
export const PAGE_MAX_REDIRECTS = 3;
const FOLDER_SKIPPED_NAMES = new Set(['node_modules', '.git']);

export type BuiltInCaptureOutcome =
  | { ok: true; text: string }
  | { ok: false; error: string };

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The folder a `folder` test reads: a relative path is taken from the job's own folder. */
export function resolveWatchedFolder(target: string, cwd: string): string {
  return path.resolve(cwd, target);
}

interface FolderWalk {
  lines: string[];
  stoppedAtLimit: boolean;
}

async function walkFolder(root: string, dir: string, depth: number, walk: FolderWalk): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (FOLDER_SKIPPED_NAMES.has(entry.name)) continue;
    if (walk.lines.length >= FOLDER_MAX_ENTRIES) {
      walk.stoppedAtLimit = true;
      return;
    }
    const full = path.join(dir, entry.name);
    const relative = path.relative(root, full).split(path.sep).join('/');
    // lstat: a symbolic link is listed as itself and never followed.
    const stats = await fs.lstat(full);
    if (stats.isDirectory()) {
      // A folder has no size or time of its own: the lines of what is inside it say what changed.
      walk.lines.push(`${relative}/\t0\t0`);
      if (depth < FOLDER_MAX_DEPTH) {
        await walkFolder(root, full, depth + 1, walk);
        if (walk.stoppedAtLimit) return;
      }
    } else {
      walk.lines.push(`${relative}\t${stats.size}\t${Math.floor(stats.mtimeMs / 1000)}`);
    }
  }
}

/**
 * One line per entry, `relative/path<TAB>size<TAB>modified-seconds`, in a fixed order: the folder to a depth of 4 and
 * at most 5,000 entries (a last line says when it stopped there). `node_modules` and `.git` are left out.
 */
export async function captureFolder(target: string, cwd: string): Promise<BuiltInCaptureOutcome> {
  const root = resolveWatchedFolder(target, cwd);
  try {
    const stats = await fs.stat(root);
    if (!stats.isDirectory()) return { ok: false, error: `${root} is not a folder` };
    const walk: FolderWalk = { lines: [], stoppedAtLimit: false };
    await walkFolder(root, root, 1, walk);
    if (walk.stoppedAtLimit) walk.lines.push(`(listing stopped at ${FOLDER_MAX_ENTRIES} entries)`);
    return { ok: true, text: walk.lines.join('\n') };
  } catch (error) {
    return { ok: false, error: `the folder ${root} could not be read (${describeError(error)})` };
  }
}

/** Case-insensitive search for ASCII markup that keeps every index, so it can be used on the original text. */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
}

function isTagStart(code: number): boolean {
  // a letter, "/", "!" or "?"
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 47 || code === 33 || code === 63;
}

function opensBlock(lower: string, index: number, name: 'script' | 'style'): boolean {
  if (!lower.startsWith(`<${name}`, index)) return false;
  const after = lower.charCodeAt(index + name.length + 1);
  return Number.isNaN(after) || after === 62 || after === 47 || after === 32 || (after >= 9 && after <= 13);
}

/**
 * The text of a page: `<script>` and `<style>` blocks, comments and tags removed, one line per piece of text between
 * tags, white space collapsed. One left-to-right pass: a page can be 1 MB and this runs in the main process, so no
 * pattern here can go quadratic on unclosed markup.
 */
export function pageToText(html: string): string {
  const lower = asciiLower(html);
  const parts: string[] = [];
  let kept = 0;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    if (!isTagStart(html.charCodeAt(lt + 1))) {
      i = lt + 1;
      continue;
    }
    parts.push(html.slice(kept, lt), '\n');
    let end: number;
    if (lower.startsWith('<!--', lt)) {
      const close = html.indexOf('-->', lt + 4);
      end = close < 0 ? html.length : close + 3;
    } else if (opensBlock(lower, lt, 'script') || opensBlock(lower, lt, 'style')) {
      const name = opensBlock(lower, lt, 'script') ? 'script' : 'style';
      const close = lower.indexOf(`</${name}`, lt);
      if (close < 0) {
        end = html.length;
      } else {
        const closeEnd = html.indexOf('>', close);
        end = closeEnd < 0 ? html.length : closeEnd + 1;
      }
    } else {
      const close = html.indexOf('>', lt + 1);
      end = close < 0 ? html.length : close + 1;
    }
    kept = end;
    i = end;
  }
  parts.push(html.slice(kept));
  return parts
    .join('')
    .split(/[\r\n\u2028\u2029]+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function readCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (bytes < PAGE_MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    const kept = value.subarray(0, PAGE_MAX_BYTES - bytes);
    chunks.push(kept);
    bytes += kept.length;
  }
  await reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks).toString('utf8');
}

export interface CapturePageOptions {
  /** Test seam; production uses the 30 s limit. */
  timeoutMs?: number;
  /** Test seam; production uses the global `fetch`. */
  fetchImpl?: typeof fetch;
}

/**
 * One request to the address (redirects followed up to 3, and only to `https://`), a status from 200 to 299, at most
 * 1 MB read, 30 seconds for all of it. The text is the page without scripts, styles and tags, so a changed advert
 * script does not count as a change.
 */
export async function capturePage(url: string, options: CapturePageOptions = {}): Promise<BuiltInCaptureOutcome> {
  const timeoutMs = options.timeoutMs ?? PAGE_TIMEOUT_MS;
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = url;
    for (let redirects = 0; ; redirects++) {
      const response = await doFetch(current, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { accept: 'text/html,text/plain;q=0.9,*/*;q=0.5', 'user-agent': 'Harness-automation-check' },
      });
      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get('location');
        if (!location) return { ok: false, error: `the page redirected (status ${response.status}) without saying where` };
        if (redirects >= PAGE_MAX_REDIRECTS) return { ok: false, error: `the page redirected more than ${PAGE_MAX_REDIRECTS} times` };
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          return { ok: false, error: 'the page redirected to an address that is not valid' };
        }
        if (next.protocol !== 'https:') return { ok: false, error: 'the page redirected to an address that is not https' };
        current = next.toString();
        continue;
      }
      if (response.status < 200 || response.status > 299) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, error: `the page answered with status ${response.status}` };
      }
      return { ok: true, text: pageToText(await readCapped(response)) };
    }
  } catch (error) {
    if (controller.signal.aborted) return { ok: false, error: `timed out after ${timeoutMs} ms` };
    return { ok: false, error: `the page could not be fetched (${describeError(error)})` };
  } finally {
    clearTimeout(timer);
  }
}
