#!/usr/bin/env node
/**
 * Lowers the recorded counts of raw error messages and hover findings when a change fixed some, and never raises one.
 *
 * It runs only in a job's own checkout: the Plan Queue's landing commit runs it through the pre-commit hook
 * (scripts/run-git-hook.js), and a worker may run it by hand. In the repository's main folder it writes nothing,
 * because that folder is shared with other sessions and holds work that is not in any commit.
 * It always exits 0 unless it crashes, and the hook carries on past a crash.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCheck } from './ui-hints/cli';
import { collectVisibleErrorSites, presentationSources, tightenBaseline } from './visible-error-ratchet';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const RAW_ERROR_RECORDS = ['scripts/visible-error-baseline.json', 'scripts/visible-main-error-baseline.json'];
export const NOT_RUN_HERE = 'Not run here: other sessions share this folder, so records are only tightened in a job\'s own checkout.';

/** True when `root` is the repository's main folder: its Git directory and the shared one are the same path. */
export function isMainFolder(root: string): boolean {
  const [gitDir, commonDir] = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'],
    { cwd: root, encoding: 'utf8' }).trim().split('\n');
  return gitDir === commonDir;
}

/** The repository paths of every record file: `scripts/record-files.json`, which the commit hook reads too. */
export function recordPaths(): string[] {
  return JSON.parse(readFileSync(join(SCRIPTS, 'record-files.json'), 'utf8')) as string[];
}

/** Every record file below `root` with its text, a folder entry expanded to the files in it. */
export function recordSnapshot(root: string): Map<string, string> {
  const snapshot = new Map<string, string>();
  const visit = (path: string): void => {
    const absolute = join(root, path);
    if (!existsSync(absolute)) return;
    if (statSync(absolute).isDirectory()) { for (const name of readdirSync(absolute)) visit(`${path}/${name}`); return; }
    snapshot.set(path, readFileSync(absolute, 'utf8'));
  };
  for (const path of recordPaths()) visit(path);
  return snapshot;
}

const total = (record: Record<string, number>): number => Object.values(record).reduce((sum, count) => sum + count, 0);

/** Tighten both records in the tree at `root`. Returns the lines to print; changes nothing it did not lower. */
export function tightenRecords(root: string): string[] {
  const lines: string[] = [];
  const hints = runCheck(['--tighten', '--root', root]);
  if (hints.exitCode !== 0) {
    const reason = hints.output.includes('Cannot tighten') ? 'a count is above its record' : hints.output.split('\n')[0]!.slice(0, 200);
    lines.push(`ui-hints records left as they are: ${reason}`);
  }
  const counts = new Map<string, number>();
  for (const [path, source] of presentationSources(root)) {
    for (const site of collectVisibleErrorSites(path, source)) counts.set(site.key, (counts.get(site.key) ?? 0) + 1);
  }
  for (const path of RAW_ERROR_RECORDS) {
    const file = join(root, path);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as Record<string, number>;
    const tightened = tightenBaseline(recorded, counts);
    // Compared as data, not text: a checkout with Windows line endings is not a change.
    if (JSON.stringify(tightened) === JSON.stringify(recorded)) continue;
    writeFileSync(file, JSON.stringify(tightened, null, 2) + '\n');
    lines.push(`${path}: ${total(recorded)} -> ${total(tightened)}`);
  }
  return lines;
}

/** The whole command: nothing in the main folder; elsewhere tighten, then with `stage` stage each record file it changed. */
export function runTighten(root: string, options: { stage?: boolean } = {}): string[] {
  if (isMainFolder(root)) return [NOT_RUN_HERE];
  const before = recordSnapshot(root);
  const lines = tightenRecords(root);
  // The ui-hints writer deletes a record file that became empty: that counts as changed, and `git add` stages it.
  const after = recordSnapshot(root);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path));
  if (options.stage && changed.length) execFileSync('git', ['add', '--', ...changed], { cwd: root, stdio: 'ignore' });
  return lines;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const rootFlag = args.indexOf('--root');
  const root = resolve(rootFlag >= 0 ? args[rootFlag + 1]! : join(SCRIPTS, '..'));
  for (const line of runTighten(root, { stage: args.includes('--stage') })) process.stdout.write(line + '\n');
}
