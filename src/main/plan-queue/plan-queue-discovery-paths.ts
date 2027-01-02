/** Filesystem selection and finite traversal limits shared by both discovery paths. */
import * as fs from 'fs/promises';
import * as path from 'path';
import ignore, { type Ignore } from 'ignore';

const SKIPPED_DIRS = new Set([
  'node_modules', '.git', '.worktrees', '.claude', '.aio-review', '_archive', 'archive', '_scratch', 'dist',
]);
const COPY_DIR_RE = /snapshot|evidence|observation|receipts/i;
const MAX_CANDIDATES = 5_000;
const MAX_ENTRIES = 100_000;
const MAX_DEPTH = 64;
const MAX_IGNORE_BYTES = 1024 * 1024;

/** These are the only wildcard characters supported by globToRegExp. */
export function isExactPlanQueueSelection(glob?: string): boolean {
  return !!glob?.trim() && !/[*?]/.test(glob);
}

function incomplete(limit: string): Error {
  return new Error(`Document discovery is incomplete: ${limit}. Select a specific file or a narrower folder pattern.`);
}

function skipDirectory(name: string, withinPlans: boolean): boolean {
  return SKIPPED_DIRS.has(name) || COPY_DIR_RE.test(name) || (withinPlans && name.toLowerCase() === 'plans');
}

async function readIgnore(repoRoot: string): Promise<Ignore> {
  const rules = ignore();
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(path.join(repoRoot, '.planqueueignore'), 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return rules;
    throw error;
  }
  try {
    const buffer = Buffer.alloc(MAX_IGNORE_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_IGNORE_BYTES) throw incomplete('.planqueueignore exceeds 1 MiB');
    return rules.add(buffer.toString('utf8', 0, bytesRead));
  } finally {
    await handle.close();
  }
}

interface SelectedStep {
  /** The path from the root down to this part. */
  relative: string;
  /** Every part but the last is a folder. */
  directory: boolean;
  /** A reserved or ignored folder, or an ignored file: discovery never takes what is here. */
  leftOut: boolean;
}

/** Each part of one selected file's path, with what the rules say about it on its name alone. */
function selectedSteps(parts: readonly string[], rules: Ignore): SelectedStep[] {
  let withinPlans = false;
  return parts.map((part, index) => {
    const directory = index < parts.length - 1;
    const relative = parts.slice(0, index + 1).join('/');
    const leftOut = (directory && skipDirectory(part, withinPlans)) || rules.ignores(relative + (directory ? '/' : ''));
    withinPlans ||= directory && part.toLowerCase() === 'plans';
    return { relative, directory, leftOut };
  });
}

async function isWhatTheStepNeeds(repoRoot: string, step: SelectedStep): Promise<boolean> {
  const stat = await fs.lstat(path.join(repoRoot, step.relative));
  return step.directory ? stat.isDirectory() : stat.isFile();
}

async function exactPath(repoRoot: string, selected: string, rules: Ignore): Promise<string[]> {
  if (path.isAbsolute(selected)) return [];
  const file = path.resolve(repoRoot, selected);
  const relative = path.relative(repoRoot, file);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return [];
  const parts = relative.split(path.sep);
  if (parts.length > MAX_DEPTH + 1) throw incomplete(`folder depth exceeds ${MAX_DEPTH}`);
  for (const step of selectedSteps(parts, rules)) {
    if (step.leftOut) return [];
    try {
      if (!await isWhatTheStepNeeds(repoRoot, step)) return [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  return [file];
}

const NO_SUCH_FILE = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE']);

/**
 * True when the disk's answer means no file has that path: nothing there, a folder there, a file used as a folder, links that
 * only lead to each other, or a name no file can have. Any other error (no permission, say) leaves it unknown whether the file is there.
 */
export function meansNoSuchFile(error: unknown): boolean {
  return NO_SUCH_FILE.has((error as NodeJS.ErrnoException).code ?? '');
}

/** The parts of a named path, or null when its text alone says discovery would never list a file under it. */
function namedParts(named: string): string[] | null {
  const spelled = named.replace(/^(\.\/)+/, '');
  const parts = spelled.split('/').join(path.sep).split(path.sep);
  const untidy = parts.some(part => part === '' || part === '.' || part === '..');
  return untidy || path.isAbsolute(spelled) || spelled.includes('\0') || parts.length > MAX_DEPTH + 1 ? null : parts;
}

/**
 * The one file `named` spells, letter for letter, as the disk does (a leading `./` aside). It is never read as a pattern:
 * a space, backslash, `*` or `?` in it is part of the name. The text is judged before the disk is asked and is never tidied,
 * so a name no start could take selects nothing, whatever the disk would say about it. A disk may ignore letter case, so what
 * it finds is then compared with what was named. An error that leaves it unknown whether the file is there (no permission,
 * say) is thrown only when the folders reached so far are spelled as they are on disk; otherwise the name selects nothing.
 */
export async function selectNamedPlanQueuePath(repoRoot: string, named: string, wanted: (name: string) => boolean): Promise<string[]> {
  const parts = namedParts(named);
  if (!parts || !wanted(parts[parts.length - 1])) return [];
  const steps = selectedSteps(parts, await readIgnore(repoRoot));
  if (steps.some(step => step.leftOut)) return [];
  const file = path.join(repoRoot, ...parts);
  let reached = repoRoot;
  try {
    for (const step of steps) {
      if (!await isWhatTheStepNeeds(repoRoot, step)) return [];
      reached = path.join(repoRoot, step.relative);
      // A folder that is its own repository: what is in it belongs to another project.
      if (step.directory && await isRepository(reached)) return [];
    }
    return await fs.realpath(file) === file ? [file] : [];
  } catch (error) {
    if (meansNoSuchFile(error)) return [];
    // When even the spelling cannot be read, the first error stands.
    const onDisk = await fs.realpath(reached).catch(() => reached);
    if (onDisk !== reached) return [];
    throw error;
  }
}

/** Check every literal ancestor before narrowing traversal to the selected folder. */
async function wildcardStart(repoRoot: string, glob: string, rules: Ignore, includeCopies: boolean) {
  const normalized = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  if (path.isAbsolute(normalized)) return null;
  const parts: string[] = [];
  for (const part of normalized.split('/').slice(0, -1)) {
    if (/[*?]/.test(part)) break;
    if (!part || part === '.' || part === '..') return null;
    parts.push(part);
  }
  if (parts.length > MAX_DEPTH) throw incomplete(`folder depth exceeds ${MAX_DEPTH}`);
  let withinPlans = false;
  let copy = false;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    const relative = parts.slice(0, index + 1).join('/');
    if (SKIPPED_DIRS.has(part) || (!includeCopies && skipDirectory(part, withinPlans)) || rules.ignores(`${relative}/`)) return null;
    try {
      if (!(await fs.lstat(path.join(repoRoot, relative))).isDirectory()) return null;
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
      throw error;
    }
    copy ||= COPY_DIR_RE.test(part) || (withinPlans && part.toLowerCase() === 'plans');
    withinPlans ||= part.toLowerCase() === 'plans';
  }
  return { dir: path.join(repoRoot, ...parts), relative: parts.join('/'), withinPlans, copy, depth: parts.length };
}

/** Exact selections never walk unrelated directories; wildcard results are complete or throw. */
export async function selectPlanQueuePaths(
  repoRoot: string,
  glob: string,
  matcher: RegExp,
  wanted: (name: string) => boolean,
): Promise<string[]> {
  const rules = await readIgnore(repoRoot);
  if (isExactPlanQueueSelection(glob)) {
    const exact = (await exactPath(repoRoot, glob.replace(/\\/g, '/'), rules)).filter(file => wanted(path.basename(file)));
    return exact.length && await inNestedRepository(repoRoot, exact[0]) ? [] : exact;
  }
  const files: string[] = [];
  let entries = 0;
  async function walk(dir: string, relativeDir: string, withinPlans: boolean, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) throw incomplete(`folder depth exceeds ${MAX_DEPTH}`);
    // Async iteration closes the directory even when a limit or I/O error throws.
    const directory = await fs.opendir(dir);
    for await (const entry of directory) {
      if (++entries > MAX_ENTRIES) throw incomplete('more than 100,000 filesystem entries');
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // A folder that is its own repository: its documents belong to another project, and a run here would land them in this one.
        if (!skipDirectory(entry.name, withinPlans) && !rules.ignores(`${relative}/`) && !await isRepository(full)) {
          await walk(full, relative, withinPlans || entry.name.toLowerCase() === 'plans', depth + 1);
        }
      } else if (entry.isFile() && wanted(entry.name) && matcher.test(relative) && !rules.ignores(relative)) {
        if (files.length === MAX_CANDIDATES) throw incomplete('more than 5,000 matching documents');
        files.push(full);
      }
    }
  }
  const start = await wildcardStart(repoRoot, glob, rules, false);
  // A narrowed selection can start inside another repository; the walk only checks the folders below its start.
  if (start && !await inNestedRepository(repoRoot, path.join(start.dir, 'any'))) await walk(start.dir, start.relative, start.withinPlans, start.depth);
  return files.sort();
}

async function isRepository(folder: string): Promise<boolean> {
  return fs.lstat(path.join(folder, '.git')).then(() => true, () => false);
}

/**
 * True when a folder between the root and the file is its own repository: the file belongs to another project.
 * Always false for a root at the top of a disk (`/`, `C:\`), so an ordinary start there takes a file named exactly, or a pattern
 * that begins, inside a nested repository. That is kept as it is; a pattern's walk still skips nested repositories it meets,
 * and `selectNamedPlanQueuePath` checks a named file's folders itself.
 */
export async function inNestedRepository(repoRoot: string, file: string): Promise<boolean> {
  for (let folder = path.dirname(file); folder.startsWith(repoRoot + path.sep); folder = path.dirname(folder)) {
    if (await isRepository(folder)) return true;
  }
  return false;
}

/** Advisory copy count has its own budget: copies cannot crowd real plans out. */
export async function countHiddenPlanQueueCopies(
  repoRoot: string, glob: string, matcher: RegExp, wanted: (name: string) => boolean,
): Promise<{ count: number; complete: boolean }> {
  const rules = await readIgnore(repoRoot);
  let entries = 0;
  let count = 0;
  let complete = true;
  async function walk(dir: string, relativeDir: string, withinPlans: boolean, copy: boolean, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) { complete = false; return; }
    const directory = await fs.opendir(dir);
    for await (const entry of directory) {
      if (++entries > MAX_ENTRIES) { complete = false; break; }
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name) || rules.ignores(`${relative}/`)) continue;
        await walk(path.join(dir, entry.name), relative, withinPlans || entry.name.toLowerCase() === 'plans',
          copy || COPY_DIR_RE.test(entry.name) || (withinPlans && entry.name.toLowerCase() === 'plans'), depth + 1);
        if (entries > MAX_ENTRIES) break;
      } else if (copy && entry.isFile() && wanted(entry.name) && matcher.test(relative) && !rules.ignores(relative)) {
        count++;
      }
    }
  }
  const start = await wildcardStart(repoRoot, glob, rules, true);
  if (start) await walk(start.dir, start.relative, start.withinPlans, start.copy, start.depth);
  return { count, complete };
}
