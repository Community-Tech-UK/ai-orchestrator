/**
 * SessionDiffTracker — captures file snapshots and computes line-level diffs
 * to report the session-wide NET change (added/deleted line counts) for each
 * file the agent touches.
 *
 * One tracker is created per active instance. The lifecycle is:
 *   1. Agent tool calls trigger captureBaseline() for each file they read/write.
 *      The FIRST snapshot seen for a file becomes its session baseline and is
 *      retained for the whole session. Each turn also captures the first-touch
 *      state so changes from other sessions do not trigger automatic reviews.
 *   2. At the end of a turn computeDiff() is called — it re-snapshots every
 *      baseline file's current state and diffs it against that file's session
 *      baseline. Stats are recomputed from scratch (net current-vs-baseline),
 *      so the numbers reflect the net surviving change rather than cumulative
 *      per-turn churn. Baselines are NOT cleared — they persist for the session.
 *   3. reset() zeroes all accumulated stats and drops baselines (used when
 *      starting a fresh session).
 *
 * Because each computeDiff() re-diffs against the original session baseline:
 *   - Re-editing the same file across many turns is not double-counted.
 *   - Changes that are later reverted net back to zero and drop out entirely.
 *   - The total converges to what `git diff --numstat` reports against the
 *     state each file had when the session first touched it.
 *
 * Baselines are stored as a discriminated union of `text` (full content for
 * line-level diff), `binary` (size + mtimeMs for change-detection without
 * holding the full content in memory), or `absent` (file did not exist).
 */

import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { diffLines } from 'diff';
import { getLogger } from '../logging/logger';
import { pathsNamedSince } from '../orchestration/cross-model-review-service.helpers';
import type { FileDiffEntry, OutputMessage, SessionDiffStats } from '../../shared/types/instance.types';
import { isArtifactPath } from '../../shared/utils/artifact-extensions';

const logger = getLogger('SessionDiffTracker');

/** Files larger than this are skipped (10 MB). */
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;

/** How many bytes to inspect for null bytes when detecting binary files. */
const BINARY_DETECT_BYTES = 8 * 1024;

// ============================================================================
// Internal helpers
// ============================================================================

/**
 * A snapshot of a file at a point in time.
 *
 * - `text`   — text file with its full UTF-8 contents, used for line-level diff.
 * - `binary` — binary file: only size + mtimeMs are recorded so unchanged
 *              binaries can be detected cheaply without holding the full file
 *              in memory.
 * - `absent` — file did not exist at snapshot time.
 */
type FileSnapshot =
  | { kind: 'text'; content: string }
  | { kind: 'binary'; size: number; mtimeMs: number }
  | { kind: 'absent' };

export interface TurnFileChanges {
  seq: number;
  changedPaths: string[];
  editedPaths: string[];
  /** Code files outside the working directory that an edit tool changed. Kept apart: they count in no stats and start no review. */
  outsideCodePaths: string[];
  /** Every absolute path the tools named, read or changed, in the turns that changed something and in the last one. */
  namedPaths: string[];
}

const TOUCHES = ['changed', 'edited', 'outsideCode', 'named'] as const;
type Touch = (typeof TOUCHES)[number];

/**
 * What a chat's turns touched, by absolute path. What the tools named is noted as each turn ends, because the chat's
 * messages are trimmed later, and lose details when it sleeps.
 */
export interface TurnHistory {
  seq: number;
  /** The last counted turn that touched each path. */
  counted: Record<Touch, Map<string, number>>;
  /** Touched since. A stopped turn is never counted, so what it touched belongs to the next one that is. */
  uncounted: Record<Touch, Set<string>>;
  /** What the tools named in the last counted turn, even if it changed nothing: its reply may be reviewed with earlier files. */
  lastNamed: string[];
  /** The chat's last message when the last turn ended, counted or not. */
  notedTo?: string;
}

const emptyHistory = (): TurnHistory => ({
  seq: 0,
  counted: { changed: new Map(), edited: new Map(), outsideCode: new Map(), named: new Map() },
  uncounted: { changed: new Set(), edited: new Set(), outsideCode: new Set(), named: new Set() },
  lastNamed: [],
});

function fingerprint(snapshot: FileSnapshot): string {
  return snapshot.kind === 'text'
    ? createHash('sha256').update(snapshot.content).digest('hex')
    : snapshot.kind === 'binary' ? `${snapshot.size}:${snapshot.mtimeMs}` : 'absent';
}

/** A file that could be read before and can't be now counts as changed. */
function hasChanged(absolute: string, before: string): boolean {
  try {
    const now = snapshotFile(absolute);
    return now !== undefined && fingerprint(now) !== before;
  } catch {
    return true;
  }
}

/**
 * Snapshot `filePath`. Returns:
 *   - `{ kind: 'absent' }`  — file does not exist.
 *   - `{ kind: 'binary', size, mtimeMs }` — file is binary (null byte found in
 *     the first BINARY_DETECT_BYTES). Content is intentionally NOT read.
 *   - `{ kind: 'text', content }` — file is text; full UTF-8 content captured.
 *   - `undefined` — file is larger than MAX_FILE_SIZE_BYTES (caller skips).
 */
function snapshotFile(filePath: string): FileSnapshot | undefined {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    // File does not exist — treat as absent baseline.
    return { kind: 'absent' };
  }

  if (stat.size > MAX_FILE_SIZE_BYTES) {
    return undefined; // sentinel: skip
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    // Binary detection: read up to BINARY_DETECT_BYTES and look for null byte.
    const bytesToCheck = Math.min(stat.size, BINARY_DETECT_BYTES);
    if (bytesToCheck > 0) {
      const sample = Buffer.alloc(bytesToCheck);
      fs.readSync(fd, sample, 0, bytesToCheck, 0);
      if (sample.includes(0)) {
        return { kind: 'binary', size: stat.size, mtimeMs: stat.mtimeMs };
      }
    }

    // Read full content as text.
    const buf = Buffer.alloc(stat.size);
    fs.readSync(fd, buf, 0, stat.size, 0);
    return { kind: 'text', content: buf.toString('utf8') };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Run a line-level diff and return added / deleted line counts.
 */
function lineDiffCounts(before: string, after: string): { added: number; deleted: number } {
  const hunks = diffLines(before, after);
  let added = 0;
  let deleted = 0;
  for (const hunk of hunks) {
    const lineCount = hunk.count ?? 0;
    if (hunk.added) added += lineCount;
    else if (hunk.removed) deleted += lineCount;
  }
  return { added, deleted };
}

/**
 * Compute the net change between a file's session baseline and its current
 * snapshot. Returns `null` when there is no meaningful change (unchanged file,
 * a file that never appeared, or a net-zero edit), so callers can drop the
 * entry entirely.
 */
function diffSnapshot(
  relPath: string,
  baseline: FileSnapshot,
  current: FileSnapshot
): FileDiffEntry | null {
  // baseline absent → either nothing happened (both absent) or the file was
  // created during the session (ADDED). Handled first so the rest can assume
  // baseline is text|binary.
  if (baseline.kind === 'absent') {
    if (current.kind === 'absent') {
      return null; // file never appeared
    }
    if (current.kind === 'binary') {
      return { path: relPath, status: 'added', added: 0, deleted: 0 };
    }
    // text — count its lines as added
    const { added, deleted } = lineDiffCounts('', current.content);
    if (added === 0 && deleted === 0) return null; // file created empty
    return { path: relPath, status: 'added', added, deleted };
  }

  // baseline is text|binary from here on.
  // current absent → DELETED.
  if (current.kind === 'absent') {
    if (baseline.kind === 'binary') {
      return { path: relPath, status: 'deleted', added: 0, deleted: 0 };
    }
    // text — count its baseline lines as deleted
    const { added, deleted } = lineDiffCounts(baseline.content, '');
    return { path: relPath, status: 'deleted', added, deleted };
  }

  // Both present — handle binary / text combinations.
  if (baseline.kind === 'binary' || current.kind === 'binary') {
    // Both binary: skip when size + mtimeMs are unchanged. This prevents the
    // long-standing false positive where a binary file the agent merely
    // referenced (e.g. `cat foo.docx | head`) was always surfaced as
    // "Updated" even though nothing was written.
    if (
      baseline.kind === 'binary' &&
      current.kind === 'binary' &&
      baseline.size === current.size &&
      baseline.mtimeMs === current.mtimeMs
    ) {
      return null;
    }
    // Mixed kind or changed binary → modified with 0/0 lines.
    return { path: relPath, status: 'modified', added: 0, deleted: 0 };
  }

  // Both text — line-level diff.
  const { added, deleted } = lineDiffCounts(baseline.content, current.content);
  if (added === 0 && deleted === 0) return null;

  // Treat empty-text → non-empty-text as "added" so newly populated files show
  // the right status; non-empty → empty as "deleted".
  let status: FileDiffEntry['status'];
  if (baseline.content === '' && current.content !== '') {
    status = 'added';
  } else if (current.content === '') {
    status = 'deleted';
  } else {
    status = 'modified';
  }

  return { path: relPath, status, added, deleted };
}

// ============================================================================
// SessionDiffTracker
// ============================================================================

/**
 * Tracks per-file session baselines and reports the net line-level diff between
 * each file's first-seen state and its current state.
 */
export class SessionDiffTracker {
  /**
   * Session baseline snapshot captured the FIRST time each file was touched.
   * Retained for the whole session so every computeDiff() re-diffs against the
   * original state (net change), not the previous turn (cumulative churn).
   * Key: absolute file path.
   */
  private sessionBaselines = new Map<string, FileSnapshot>();
  /** First observed state of paths actually touched in this turn. */
  private turnFingerprints = new Map<string, string>();
  private editIntentPaths = new Set<string>();
  private outsideCodeEdits = new Set<string>();
  private turns = emptyHistory();

  /**
   * Net diff stats for the entire session. Recomputed from scratch on every
   * computeDiff() call as the sum of each file's net current-vs-baseline diff.
   */
  private stats: SessionDiffStats = {
    totalAdded: 0,
    totalDeleted: 0,
    files: {},
  };

  constructor(private readonly workingDirectory: string) {}

  // --------------------------------------------------------------------------
  // Public API
  // --------------------------------------------------------------------------

  /**
   * Capture the session baseline state of `filePath`.
   *
   * Rules:
   * - A file's baseline is captured ONCE per session — the first snapshot wins
   *   and is retained for the whole session. Each turn's first touch captures a
   *   separate fingerprint, while net session stats retain the original state.
   * - Paths outside `workingDirectory` are only tracked if they are
   *   user-facing artifacts (md, pdf, png, docx, etc.). Code files outside
   *   cwd stay out of the stats; a confirmed edit to one is only named in
   *   `getTurnChanges().outsideCodePaths`.
   * - Non-existent files get an `absent` baseline.
   * - Binary files get a `binary` baseline (size + mtimeMs only — no content).
   * - Files larger than 10 MB are skipped.
   *
   * `filePath` may be absolute or relative; relative paths are resolved
   * against `workingDirectory`.
   */
  captureBaseline(filePath: string, options: { editIntent?: boolean } = {}): void {
    const absolute = path.isAbsolute(filePath)
      ? filePath
      : path.resolve(this.workingDirectory, filePath);

    // Files outside the working directory are only tracked if they are
    // user-facing artifacts (documentation, generated assets, exports).
    // Agents sometimes drop these into /tmp or absolute paths, and we want
    // them to surface in the chat UI so the user can find them. Code files
    // outside cwd are noted apart to avoid polluting per-session diff stats.
    const rel = path.relative(this.workingDirectory, absolute);
    const outsideCwd = rel.startsWith('..') || path.isAbsolute(rel);
    if (outsideCwd && !isArtifactPath(absolute)) {
      if (options.editIntent) this.outsideCodeEdits.add(absolute);
      return;
    }
    if (options.editIntent) this.editIntentPaths.add(absolute);

    // Session baselines persist, but each turn needs its own provenance and
    // first-touch state. Another session's between-turn edit is not our edit.
    if (this.turnFingerprints.has(absolute)) {
      return;
    }

    const snapshot = snapshotFile(absolute);
    if (snapshot === undefined) {
      logger.debug('captureBaseline: skipping large file', { filePath: absolute });
      return;
    }

    if (!this.sessionBaselines.has(absolute)) this.sessionBaselines.set(absolute, snapshot);
    this.turnFingerprints.set(absolute, fingerprint(snapshot));
    logger.debug('captureBaseline: captured baseline', {
      filePath: absolute,
      kind: snapshot.kind,
    });
  }

  /**
   * Re-snapshot the current state of every session baseline file, diff it
   * against that file's baseline, and rebuild the session stats from scratch.
   *
   * Stats reflect the NET change (current vs the file's first-seen baseline),
   * so a file edited across many turns is counted once and reverted edits drop
   * out. Baselines are retained for the rest of the session.
   *
   * `messages` are the chat's so far, to note what the turn's tools named.
   *
   * Returns the current `SessionDiffStats`.
   */
  computeDiff(messages: readonly OutputMessage[] = []): SessionDiffStats {
    this.turns.lastNamed = pathsNamedSince(messages, this.turns.notedTo, this.workingDirectory);
    this.endTurn(messages);
    const files: Record<string, FileDiffEntry> = {};
    let totalAdded = 0;
    let totalDeleted = 0;

    for (const [absolute, baseline] of this.sessionBaselines) {
      const current = snapshotFile(absolute);

      // File became too large to re-read — leave its prior entry out; we can't
      // reliably measure it this turn.
      if (current === undefined) {
        continue;
      }

      const relPath = path.relative(this.workingDirectory, absolute);
      const entry = diffSnapshot(relPath, baseline, current);
      if (!entry) {
        continue; // unchanged or net-zero → omit
      }

      files[relPath] = entry;
      totalAdded += entry.added;
      totalDeleted += entry.deleted;
    }

    this.stats = { totalAdded, totalDeleted, files };
    const seq = ++this.turns.seq;
    for (const touch of TOUCHES) {
      for (const absolute of this.turns.uncounted[touch]) this.turns.counted[touch].set(absolute, seq);
      this.turns.uncounted[touch].clear();
    }

    logger.debug('computeDiff: completed', {
      totalAdded,
      totalDeleted,
      fileCount: Object.keys(files).length,
    });

    return this.getStats();
  }

  /**
   * Returns the current accumulated stats (a shallow clone — safe to pass over
   * IPC without mutation risk on the `files` record values).
   */
  getStats(): SessionDiffStats {
    return {
      totalAdded: this.stats.totalAdded,
      totalDeleted: this.stats.totalDeleted,
      files: { ...this.stats.files },
    };
  }

  /** Note what the turn touched, whether it finished or was stopped. Does nothing when nothing has happened since. */
  endTurn(messages: readonly OutputMessage[]): void {
    const changed = [...this.turnFingerprints].filter(([absolute, before]) => hasChanged(absolute, before)).map(([absolute]) => absolute);
    const note = (touch: Touch, paths: Iterable<string>) => {
      for (const absolute of paths) this.turns.uncounted[touch].add(absolute);
    };
    note('changed', changed);
    note('edited', this.editIntentPaths);
    note('outsideCode', this.outsideCodeEdits);
    if (changed.length || this.editIntentPaths.size || this.outsideCodeEdits.size) {
      note('named', pathsNamedSince(messages, this.turns.notedTo, this.workingDirectory));
    }
    this.turns.notedTo = messages.at(-1)?.id;
    this.editIntentPaths.clear();
    this.outsideCodeEdits.clear();
    this.turnFingerprints.clear();
  }

  getTurnHistory(): TurnHistory {
    return this.turns;
  }

  /** Carry on from the turns an earlier tracker of the same chat noted. `messages` are those the chat has now. */
  continueTurnsFrom(earlier: TurnHistory | undefined, messages: readonly OutputMessage[]): void {
    this.turns = { ...(earlier ?? emptyHistory()), notedTo: messages.at(-1)?.id };
  }

  /** Files touched in the counted turns after number `since`: by default, in the last one. */
  getTurnChanges(since = this.turns.seq - 1): TurnFileChanges {
    const { seq, counted, lastNamed } = this.turns;
    const after = (touch: Touch) => [...counted[touch]].filter(([, turn]) => turn > since).map(([absolute]) => absolute);
    const touched = (touch: Touch) => after(touch).map(absolute => path.relative(this.workingDirectory, absolute));
    return { seq, changedPaths: touched('changed'), editedPaths: touched('edited'), outsideCodePaths: touched('outsideCode'), namedPaths: [...new Set([...after('named'), ...lastNamed])] };
  }

  /**
   * Reset all state, including session baselines. Call when starting a new
   * session.
   */
  reset(): void {
    this.sessionBaselines.clear();
    this.turnFingerprints.clear();
    this.editIntentPaths.clear();
    this.outsideCodeEdits.clear();
    this.turns = emptyHistory();
    this.stats = {
      totalAdded: 0,
      totalDeleted: 0,
      files: {},
    };
    logger.debug('SessionDiffTracker: reset');
  }
}
