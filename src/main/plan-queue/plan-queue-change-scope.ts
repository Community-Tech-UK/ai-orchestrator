/**
 * How big a plan job's change is and what kind: documents only, how deep the review should go, and added lines worth a
 * second look. Read from the branch's diff against the base. The sizing only decides which checks run and what the
 * reviewer is told; it never decides whether work is right.
 */
import { gitExec } from '../workspace/git/git-exec';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

export interface ChangeScope {
  /** Every changed path, relative to the repository root. A moved file is listed under its old and its new path. */
  files: string[];
  /** Lines added plus lines removed. */
  changedLines: number;
  /** Only documents changed: no code check can say anything about the job. */
  documentsOnly: boolean;
  depth: 'light' | 'standard' | 'thorough';
  /** Up to five added lines holding a word that often marks a shortcut. A hint for the reviewer, never a check. */
  hint: string[];
}

/**
 * Paths under `docs/` that a build, a test or a check reads or ships, so a change to them is checked in full. An entry that
 * ends in `/` is every path under that folder; any other entry is that one path. Searches run on 6 December 2026 and
 * again on 9 December 2026: `electron-builder.json` for what ships, and the specs and scripts that read a real document.
 */
export const NEVER_DOCUMENTS_ONLY: readonly string[] = [
  // Shipped inside the app (electron-builder.json files filter) and opened by it (app-handlers.ts).
  'docs/BROWSER_AUTOMATION_SETUP.md',
  'docs/runbooks/',
  // Written by `npm run generate:architecture`, never by hand, and compared with the code by `verify:architecture`.
  'docs/generated/',
  // Read by scripts/__tests__/agents-doc-pointers.spec.ts, and AGENTS.md also by scripts/screen-and-wording-guide.spec.ts.
  'AGENTS.md',
  'CLAUDE.md',
  // Read by scripts/screen-and-wording-guide.spec.ts (length, sections, wording).
  'docs/screen-and-wording-guide.md',
  'docs/shell-component-standards.md',
  // Read by scripts/__tests__/livetest-register-archive.spec.ts.
  'docs/plans/livetest-remediation-register.md',
  'docs/plans/livetest-remediation-register-archive-2026.md',
  // Read by scripts/check-provider-parity.js, which CI runs as `npm run check:` (the code's providers must appear in it).
  'docs/provider-parity-checklist.md',
];

const RISKY_PATH = /(permission|credential|authority|landing|migration)/i;
const SHORTCUT_WORDS = /fallback|workaround|temporary/i;
const HINT_LINES = 5;
const HINT_LINE_CHARS = 160;
const LIGHT_BELOW = 50;
const THOROUGH_ABOVE = 200;

/** A document is where it is: under `docs/`, or a `.md` file in the root folder. Never decided by its ending alone. */
function isDocumentPath(file: string): boolean {
  return file.startsWith('docs/') || (!file.includes('/') && file.endsWith('.md'));
}

function isNeverDocumentsOnly(file: string): boolean {
  return NEVER_DOCUMENTS_ONLY.some(entry => entry.endsWith('/') ? file.startsWith(entry) : file === entry);
}

/** The added lines of a `git diff -U0`, each with the file it was added to. */
function addedLinesOf(diff: string): Array<{ file: string; text: string }> {
  const added: Array<{ file: string; text: string }> = [];
  let file = '';
  let inHeader = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) { inHeader = true; file = ''; continue; }
    if (inHeader) {
      if (line.startsWith('+++ ')) file = line.startsWith('+++ b/') ? line.slice(6) : '';
      else if (line.startsWith('@@')) inHeader = false;
      continue;
    }
    if (line.startsWith('+') && file) added.push({ file, text: line.slice(1) });
  }
  return added;
}

/**
 * The scope from the three git outputs, so it can be tested without git. `numstat` is `git diff --numstat --no-renames`,
 * `addedLines` is `git diff -U0` (its added lines are read), and `deleted` lists the paths the job deleted.
 */
export function scopeFromDiff(numstat: string, addedLines: string, deleted: string[]): ChangeScope {
  const files: string[] = [];
  let changedLines = 0;
  for (const row of numstat.split('\n')) {
    const [added, removed, ...path] = row.split('\t');
    if (!path.length) continue;
    files.push(path.join('\t'));
    // A binary file shows `-` for both counts; it still counts as a changed file.
    changedLines += (Number(added) || 0) + (Number(removed) || 0);
  }
  const documentsOnly = files.length > 0 && deleted.length === 0
    && files.every(file => isDocumentPath(file) && !isNeverDocumentsOnly(file));
  const depth = changedLines > THOROUGH_ABOVE || files.some(file => RISKY_PATH.test(file)) ? 'thorough'
    : changedLines < LIGHT_BELOW ? 'light' : 'standard';
  const hint = addedLinesOf(addedLines).filter(line => SHORTCUT_WORDS.test(line.text)).slice(0, HINT_LINES)
    .map(line => `${line.file}: ${line.text.trim().slice(0, HINT_LINE_CHARS)}`);
  return { files, changedLines, documentsOnly, depth, hint };
}

/** The scope of the branch in `worktreePath` against `baseBranch`. */
export async function describeChangeScope(worktreePath: string, baseBranch: string): Promise<ChangeScope> {
  const range = `${baseBranch}...HEAD`;
  const [numstat, shortcutDiff, deleted] = await Promise.all([
    gitExec(['diff', '--numstat', '--no-renames', range], worktreePath),
    // Only files whose changed lines hold one of the words come back, so a large change does not fill the buffer.
    gitExec(['diff', '-U0', '--no-renames', '-i', `-G${SHORTCUT_WORDS.source}`, range], worktreePath),
    gitExec(['diff', '--name-only', '--no-renames', '--diff-filter=D', range], worktreePath),
  ]);
  return scopeFromDiff(numstat, shortcutDiff, deleted.split('\n').filter(Boolean));
}

/**
 * A plan job (not a close-out, not a remote job) that changed documents alone: no code check can say anything about it.
 * Such a job runs no checks, so it never joins a shared check batch either; the batch would hand it receipts and a
 * full-check review it must not have.
 */
export async function changesDocumentsOnly(item: PlanQueueItem, run: PlanQueueRun): Promise<boolean> {
  if (run.kind !== 'plans' || item.closeIt || item.remote || !item.worktreePath || !run.config.baseBranch) return false;
  return (await describeChangeScope(item.worktreePath, run.config.baseBranch)).documentsOnly;
}
