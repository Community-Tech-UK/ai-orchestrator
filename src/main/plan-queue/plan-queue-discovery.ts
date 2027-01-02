/**
 * Plan Queue discovery — pure code, no LLM.
 *
 * Finds the documents a run should work through and classifies each by its
 * filename state (docs/plans lifecycle: `_plan.md` active, `_livetest.md`
 * pending live checks, `_completed` closed). Content is read only for two
 * deterministic checks: the standing-register marker and a plan's linked spec,
 * both read from the first 8 lines (the shared rule in active-plan-pattern.ts).
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import type { PlanQueueKind } from '@contracts/schemas/plan-queue';
import { countHiddenPlanQueueCopies, isExactPlanQueueSelection, meansNoSuchFile, selectNamedPlanQueuePath, selectPlanQueuePaths } from './plan-queue-discovery-paths';
import type { PlanQueueDiscoveryPreview } from '@contracts/schemas/plan-queue';
import {
  MARKER_HEADER_LINES,
  declaresNotAnItem,
  declaresStandingRegister,
  isActivePlanDocumentPath,
} from '../workspace/git/active-plan-pattern';

export interface DiscoveredDocument {
  /** Absolute path in the root checkout. */
  path: string;
  readiness: 'candidate' | 'not-ready';
  /** Structural prerequisite triage must investigate before a worker starts. */
  reason?: string;
}

/** Documents live under docs/ (docs/plans, docs/superpowers/plans, ...). */
const DEFAULT_GLOB = 'docs/**/*.md';

const SPEC_LINE_RE = /^\*\*Spec:\*\*(.*)$/m;
const MARKDOWN_LINK_TARGET_RE = /\]\(([^)\s]+\.md)\)/;
const HEADER_BYTES = 16 * 1024;

/** Convert a repo-relative glob (`*`, `**`, `?`) to an anchored RegExp. */
export function globToRegExp(glob: string): RegExp {
  let source = '';
  const normalized = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i];
    if (char === '*') {
      if (normalized[i + 1] === '*') {
        const followedBySlash = normalized[i + 2] === '/';
        source += followedBySlash ? '(?:.*/)?' : '.*';
        i += followedBySlash ? 2 : 1;
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

type FilenameState = 'plan' | 'livetest' | 'spec-unplanned' | 'other';

/** Case-sensitive, like the shared active-document pattern and the commit hook: `x_PLAN.md` is not an active plan. */
export function classifyFilename(fileName: string): FilenameState {
  if (!isActivePlanDocumentPath(fileName) || fileName.includes('_completed')) return 'other';
  if (fileName.endsWith('_livetest.md')) return 'livetest';
  if (fileName.endsWith('_plan.md')) return 'plan';
  if (fileName.endsWith('_spec.md')) return 'spec-unplanned';
  return 'other';
}

/** The file names a run of this kind takes. */
function wantedBy(kind: PlanQueueKind): (name: string) => boolean {
  return (name) => {
    const state = classifyFilename(name);
    return kind === 'plans' ? state === 'plan' || state === 'spec-unplanned' : state === 'livetest';
  };
}

async function readHeader(file: string): Promise<string> {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString('utf8', 0, bytesRead).split('\n').slice(0, MARKER_HEADER_LINES).join('\n');
  } finally {
    await handle.close();
  }
}

function insideRoot(repoRoot: string, target: string): boolean {
  const relative = path.relative(repoRoot, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Whether a disk error means a document's spec or plan is missing, which makes the document not ready. Any other error is thrown. */
type MeansMissing = (error: unknown) => boolean;

const isNotThere: MeansMissing = error => (error as NodeJS.ErrnoException).code === 'ENOENT';

async function exists(repoRoot: string, target: string, meansMissing: MeansMissing): Promise<boolean> {
  if (!insideRoot(repoRoot, target)) return false;
  try {
    const resolved = await fs.realpath(target);
    return insideRoot(repoRoot, resolved) && (await fs.stat(resolved)).isFile();
  } catch (error) {
    if (meansMissing(error)) return false;
    throw error;
  }
}

/** A plan whose `**Spec:**` line links a file that is not on disk is not ready. */
async function missingLinkedSpec(repoRoot: string, planPath: string, header: string, meansMissing: MeansMissing): Promise<string | null> {
  const specLine = SPEC_LINE_RE.exec(header)?.[1];
  const target = specLine ? MARKDOWN_LINK_TARGET_RE.exec(specLine)?.[1] : undefined;
  if (!target || /^[a-z]+:\/\//i.test(target)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    return 'the plan has an invalid local spec link';
  }
  const resolved = path.resolve(path.dirname(planPath), decoded);
  if (!insideRoot(repoRoot, resolved)) return 'the plan links a spec outside this repository';
  if (await exists(repoRoot, resolved, meansMissing)) return null;
  return `the plan links spec ${path.basename(resolved)}, which does not exist as a file inside this repository`;
}

function planPathsFor(specPath: string): string[] {
  const base = path.basename(specPath).replace(/_spec\.md$/, '');
  const dir = path.dirname(specPath);
  return [
    path.join(dir, `${base}_plan.md`),
    path.join(dir, '..', 'plans', `${base}_plan.md`),
  ];
}

/**
 * List the run's documents in stable path order.
 *
 * @param repoRoot the root checkout; every returned path is inside it.
 * @param glob optional repo-relative filter, e.g. `docs/plans/2026-09-*`.
 */
export async function discoverPlanQueueDocuments(
  repoRoot: string,
  kind: PlanQueueKind,
  glob?: string,
): Promise<DiscoveredDocument[]> {
  repoRoot = await fs.realpath(repoRoot);
  const selection = glob?.trim() || DEFAULT_GLOB;
  const matcher = globToRegExp(selection);
  return readDocuments(repoRoot, await selectPlanQueuePaths(repoRoot, selection, matcher, wantedBy(kind)), isNotThere);
}

/**
 * The one document at `file`, a path from the root spelled exactly as it is on disk; empty when there is none, or when it goes
 * before it is read. Only here does every error that means "no such file" count as missing: one named file must not stop the
 * files named beside it. A pattern or single-path start still fails on those errors.
 */
export async function discoverNamedPlanQueueDocument(repoRoot: string, kind: PlanQueueKind, file: string): Promise<DiscoveredDocument[]> {
  repoRoot = await fs.realpath(repoRoot);
  const selected = await selectNamedPlanQueuePath(repoRoot, file, wantedBy(kind));
  try {
    return await readDocuments(repoRoot, selected, meansNoSuchFile);
  } catch (error) {
    // A missing spec or plan is already counted, so what is missing here is the named file itself.
    if (meansNoSuchFile(error)) return [];
    throw error;
  }
}

/** What each selected file's header says about it: not an item at all, not ready, or a candidate. */
async function readDocuments(repoRoot: string, files: readonly string[], meansMissing: MeansMissing): Promise<DiscoveredDocument[]> {
  const discovered: DiscoveredDocument[] = [];
  for (const file of files) {
    const state = classifyFilename(path.basename(file));

    const header = await readHeader(file);
    // The header is the first 8 lines, like the commit hook (see active-plan-pattern.ts): both markers
    // and the plan's `**Spec:**` link are read from it.
    if (declaresStandingRegister(header) || declaresNotAnItem(header)) continue;

    if (state === 'spec-unplanned') {
      const planned = await Promise.all(planPathsFor(file).map(file => exists(repoRoot, file, meansMissing)));
      if (!planned.some(Boolean)) {
        discovered.push({ path: file, readiness: 'not-ready', reason: 'this spec has no implementation plan yet' });
      }
      continue;
    }

    const specProblem = state === 'plan' ? await missingLinkedSpec(repoRoot, file, header, meansMissing) : null;
    discovered.push(
      specProblem
        ? { path: file, readiness: 'not-ready', reason: specProblem }
        : { path: file, readiness: 'candidate' },
    );
  }
  return discovered;
}

/** Read-only form preview; exact picks retain their no-walk guarantee. */
export async function previewPlanQueueDocuments(repoRoot: string, kind: PlanQueueKind, glob?: string): Promise<PlanQueueDiscoveryPreview> {
  repoRoot = await fs.realpath(repoRoot);
  const documents = await discoverPlanQueueDocuments(repoRoot, kind, glob);
  if (isExactPlanQueueSelection(glob)) return { found: documents.length, hiddenCopies: null, hiddenCountComplete: true };
  const selection = glob?.trim() || DEFAULT_GLOB;
  const hidden = await countHiddenPlanQueueCopies(repoRoot, selection, globToRegExp(selection), wantedBy(kind));
  return { found: documents.length, hiddenCopies: hidden.count, hiddenCountComplete: hidden.complete };
}
