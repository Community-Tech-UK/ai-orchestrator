/**
 * Tool Output Truncation - Prevents oversized tool outputs from flooding context windows.
 *
 * Inspired by opencode's truncation pattern. When a tool produces output that exceeds
 * configurable line or byte limits, the full content is written to a temporary file in
 * `{userData}/tool-output/` and a truncated preview is returned along with the file path.
 * Agents can then read that file in sections.
 *
 * `initTruncationCleanup()` schedules seven-day cleanup of the user-data folder, the headless
 * `~/.orchestrator/tool-output` folder and the temp fallback folder.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getLogger } from '../logging/logger';

const logger = getLogger('ToolOutputTruncation');

// ---------------------------------------------------------------------------
// Types & interfaces
// ---------------------------------------------------------------------------

/**
 * Result returned by `truncateToolOutput`.
 *
 * When `truncated` is `false`, `content` is the original unmodified text.
 * When `truncated` is `true`, `content` is a shortened preview and `outputPath`
 * is the absolute path to the file containing the full original text.
 */
export type TruncationResult =
  | { content: string; truncated: false }
  | { content: string; truncated: true; outputPath: string };

/**
 * Options that control when and how truncation is applied.
 */
export interface TruncationOptions {
  /**
   * Maximum number of lines to include in the returned preview.
   * Truncation triggers if the text exceeds this OR `maxBytes`.
   * @default 2000
   */
  maxLines: number;

  /**
   * Maximum byte size of the returned preview (50 KB by default).
   * Truncation triggers if the text exceeds this OR `maxLines`.
   * @default 51200
   */
  maxBytes: number;

  /**
   * Which end of the text to keep in the preview.
   * - `'head'` keeps the first N lines / bytes (most useful for structured output).
   * - `'tail'` keeps the last N lines / bytes (most useful for log streams).
   * @default 'head'
   */
  direction: 'head' | 'tail';
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const DEFAULT_OPTIONS: TruncationOptions = {
  maxLines: 2000,
  maxBytes: 51200,
  direction: 'head',
};

/**
 * Resolve the userData directory at call time so that Electron's `app` object
 * (which is only available after the app is ready) does not need to be
 * accessible at module-load time.
 *
 * Falls back to `~/.orchestrator` when Electron is unavailable (tests, headless).
 */
function getUserDataPath(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron');
    const userDataPath = app?.getPath?.('userData');
    if (typeof userDataPath === 'string' && userDataPath.length > 0) {
      return userDataPath;
    }
  } catch {
    // Electron not available
  }
  return path.join(os.homedir(), '.orchestrator');
}

/** Lazily-resolved tool-output directory; created on first use. */
let toolOutputDir: string | undefined;
let fallbackToolOutputDir: string | undefined;
let toolOutputDirForTesting: string | null = null;

export function _setToolOutputDirForTesting(dir: string | null): void {
  toolOutputDirForTesting = dir;
}

/**
 * Resolve the tool-output directory. The writer creates and secures it before use.
 */
function getToolOutputDir(): string {
  if (toolOutputDirForTesting) {
    return toolOutputDirForTesting;
  }
  if (!toolOutputDir) {
    toolOutputDir = path.join(getUserDataPath(), 'tool-output');
  }
  return toolOutputDir;
}

function getFallbackToolOutputDir(): string {
  if (!fallbackToolOutputDir) {
    fallbackToolOutputDir = path.join(os.tmpdir(), 'orchestrator-tool-output');
  }
  return fallbackToolOutputDir;
}

function writeToolOutputFile(dir: string, id: string, text: string): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Do not chmod or write through an existing directory link to another destination.
  const directory = fs.lstatSync(dir);
  if (directory.isSymbolicLink() || !directory.isDirectory()) {
    throw new Error('Tool-output destination must be a directory, not a symbolic link');
  }
  // mkdir's mode does not affect an existing directory created by an older version.
  fs.chmodSync(dir, 0o700);
  const filePath = path.join(dir, `${id}.txt`);
  // Exclusive creation also refuses a pre-existing file or link with the same name.
  const descriptor = fs.openSync(filePath, 'wx', 0o600);
  try {
    // A restrictive process mask must not make the saved output unreadable to its owner.
    fs.fchmodSync(descriptor, 0o600);
    fs.writeFileSync(descriptor, text, 'utf8');
  } finally {
    fs.closeSync(descriptor);
  }
  return filePath;
}

/**
 * Generate a short unique ID for naming output files.
 *
 * Format: `<base36 timestamp>-<6 random chars>`
 * Example: `lk3zq0-a4bc2f`
 */
function generateId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Truncate `text` to at most `maxLines` lines and `maxBytes` bytes, keeping
 * either the head or the tail according to `direction`.
 *
 * Returns the truncated string. Always ends without a trailing newline.
 */
function applyTruncation(text: string, options: TruncationOptions): string {
  const { maxLines, maxBytes, direction } = options;

  if (direction === 'head') {
    const lines = text.split('\n');
    const keptLines = lines.slice(0, maxLines);
    let result = keptLines.join('\n');

    // Further limit by byte size
    if (Buffer.byteLength(result) > maxBytes) {
      result = Buffer.from(result).subarray(0, maxBytes).toString();
      // Avoid splitting a multi-byte character boundary (slice may produce
      // invalid utf8 at the cut point; trim to last safe newline)
      const lastNewline = result.lastIndexOf('\n');
      if (lastNewline > 0) {
        result = result.slice(0, lastNewline);
      }
    }

    return result;
  }

  // tail: keep the last N lines
  const lines = text.split('\n');
  const keptLines = lines.slice(-maxLines);
  let result = keptLines.join('\n');

  // Further limit by byte size (from the tail)
  if (Buffer.byteLength(result) > maxBytes) {
    const buf = Buffer.from(result);
    const tail = buf.subarray(buf.length - maxBytes).toString();
    const firstNewline = tail.indexOf('\n');
    result = firstNewline > 0 ? tail.slice(firstNewline + 1) : tail;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Truncate tool output that exceeds `maxLines` or `maxBytes`.
 *
 * If the text fits within both limits, returns `{ content: text, truncated: false }`.
 *
 * Otherwise the full text is written to `{userData}/tool-output/{id}.txt` and
 * the function returns a truncated preview plus a hint message pointing to the
 * file so that agents can read specific sections of it.
 *
 * @param text    The raw tool output string.
 * @param options Optional overrides for `TruncationOptions`.
 */
export function truncateToolOutput(
  text: string,
  options?: Partial<TruncationOptions>
): TruncationResult {
  const opts: TruncationOptions = { ...DEFAULT_OPTIONS, ...options };

  const lineCount = (text.match(/\n/g) ?? []).length + 1;
  const byteCount = Buffer.byteLength(text);

  if (lineCount <= opts.maxLines && byteCount <= opts.maxBytes) {
    return { content: text, truncated: false };
  }

  // Write full content to a temporary file
  const id = generateId();
  let outputPath: string;

  try {
    outputPath = writeToolOutputFile(getToolOutputDir(), id, text);
  } catch (err) {
    try {
      outputPath = writeToolOutputFile(getFallbackToolOutputDir(), id, text);
      logger.warn('Primary tool-output directory unavailable, wrote truncated output to temp storage instead', {
        id,
        byteCount,
        lineCount,
        error: err instanceof Error ? err.message : String(err),
        outputPath,
      });
    } catch (fallbackErr) {
      // If we can't write the file anywhere, return the truncated preview without a path
      // reference so the caller is not left with a useless error.
      logger.error('Failed to write truncated tool output to disk', fallbackErr instanceof Error ? fallbackErr : undefined, {
        id,
        byteCount,
        lineCount,
        primaryError: err instanceof Error ? err.message : String(err),
      });
      const preview = applyTruncation(text, opts);
      const hint = `\n\n[Output truncated. Could not save full output to disk. Preview shows ${opts.direction === 'head' ? 'first' : 'last'} portion of ${byteCount} bytes.]`;
      return { content: preview + hint, truncated: false };
    }
  }

  logger.debug('Tool output truncated and saved', {
    id,
    outputPath,
    originalLines: lineCount,
    originalBytes: byteCount,
    maxLines: opts.maxLines,
    maxBytes: opts.maxBytes,
    direction: opts.direction,
  });

  const preview = applyTruncation(text, opts);
  const hint =
    `\n\n[Output truncated. The full output (${byteCount} bytes) is saved at ${outputPath}. ` +
    `Read that file in sections if you need more.]`;

  return { content: preview + hint, truncated: true, outputPath };
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const FIRST_CLEANUP_DELAY_MS = 60 * 1000;
/** Name of the note, beside the primary folder, that records the one-time notice was given. */
const SWEEP_REPORTED_MARKER = '.tool-output-sweep-reported';

/** What the one-time sweep of the old folders found, counted before anything was deleted. */
export interface LegacySweepSummary {
  fileCount: number;
  totalBytes: number;
}

interface OldFile {
  filePath: string;
  size: number;
}

/**
 * The folders spills can land in: the primary one, the headless `~/.orchestrator` one that stdio
 * servers write to (and that older builds filled to 1.5 GB), and the temp-storage fallback.
 */
function getSweepFolders(): { primary: string; others: string[] } {
  const primary = path.resolve(getToolOutputDir());
  const candidates = [path.join(os.homedir(), '.orchestrator', 'tool-output'), getFallbackToolOutputDir()];
  return { primary, others: [...new Set(candidates.map((dir) => path.resolve(dir)))].filter((dir) => dir !== primary) };
}

/** Regular files in `dir` older than `maxAgeMs`; links, folders and unreadable entries are left alone. */
async function findOldFiles(dir: string, maxAgeMs: number): Promise<OldFile[]> {
  let entries: string[];
  try {
    entries = await fs.promises.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Could not read tool-output directory during cleanup', { dir, error: String(err) });
    }
    return [];
  }
  const now = Date.now();
  const old: OldFile[] = [];
  for (const entry of entries) {
    const filePath = path.join(dir, entry);
    try {
      const stat = await fs.promises.lstat(filePath);
      if (stat.isFile() && now - stat.mtimeMs > maxAgeMs) old.push({ filePath, size: stat.size });
    } catch (err) {
      // File may have already been removed by another process; skip silently
      logger.debug('Skipping file during cleanup', { filePath, error: String(err) });
    }
  }
  return old;
}

let sweepReportedInThisProcess = false;

/**
 * The old folders are swept silently except for the first time: count them, log the count and size
 * once, tell the caller once, and leave a note so later launches stay quiet. Returns after the notice
 * has been handed over, so the deletion that follows is always announced first.
 */
async function reportFirstLegacySweep(
  files: OldFile[],
  report: ((summary: LegacySweepSummary) => void) | undefined,
): Promise<void> {
  if (sweepReportedInThisProcess || files.length === 0) return;
  sweepReportedInThisProcess = true;
  const marker = path.join(path.dirname(getSweepFolders().primary), SWEEP_REPORTED_MARKER);
  if (fs.existsSync(marker)) return;
  const summary = { fileCount: files.length, totalBytes: files.reduce((sum, file) => sum + file.size, 0) };
  logger.info('Clearing old saved tool outputs from the legacy and temp folders', { ...summary });
  try {
    report?.(summary);
    fs.writeFileSync(marker, `${new Date().toISOString()} ${summary.fileCount} files, ${summary.totalBytes} bytes\n`, { mode: 0o600 });
  } catch (err) {
    logger.warn('Could not record the one-time tool-output sweep notice', { error: String(err) });
  }
}

/**
 * Delete tool-output files older than `maxAgeMs` milliseconds (default 7 days) from the primary
 * folder, the headless `~/.orchestrator/tool-output` folder and the temp-storage fallback.
 * The first time the other two hold old files, `report` is called once with their count and size,
 * before anything is deleted (9b part 2, choice 11).
 *
 * @returns The number of files successfully deleted.
 */
export async function cleanupOldOutputs(
  maxAgeMs = WEEK_MS,
  report?: (summary: LegacySweepSummary) => void,
): Promise<number> {
  const { primary, others } = getSweepFolders();
  const primaryOld = await findOldFiles(primary, maxAgeMs);
  const othersOld = (await Promise.all(others.map((dir) => findOldFiles(dir, maxAgeMs)))).flat();
  await reportFirstLegacySweep(othersOld, report);

  let deleted = 0;
  for (const { filePath } of [...primaryOld, ...othersOld]) {
    try {
      await fs.promises.unlink(filePath);
      deleted++;
    } catch (err) {
      logger.debug('Skipping file during cleanup', { filePath, error: String(err) });
    }
  }

  if (deleted > 0) {
    logger.info('Cleaned up old tool-output files', { deleted, maxAgeMs });
  }

  return deleted;
}

/**
 * Register an hourly interval that removes tool-output files older than 7 days.
 *
 * Call this once during application startup (e.g., in `main.ts`). The returned
 * handle can be passed to `clearInterval()` to stop cleanup on shutdown.
 *
 * @returns The interval handle (from `setInterval`).
 */
export function initTruncationCleanup(report?: (summary: LegacySweepSummary) => void): NodeJS.Timeout {
  const ONE_HOUR_MS = 60 * 60 * 1000;
  const run = (): void => {
    cleanupOldOutputs(WEEK_MS, report).catch((err) => {
      logger.error('Truncation cleanup failed', err instanceof Error ? err : undefined);
    });
  };

  // The first pass runs soon after startup, so the old folder is cleared without waiting an hour.
  const firstRun = setTimeout(run, FIRST_CLEANUP_DELAY_MS);
  firstRun.unref?.();
  const handle = setInterval(run, ONE_HOUR_MS);

  // Allow the Node.js process to exit even if this timer is still pending
  if (handle.unref) {
    handle.unref();
  }

  logger.debug('Truncation cleanup scheduler initialised', { intervalMs: ONE_HOUR_MS });
  return handle;
}
