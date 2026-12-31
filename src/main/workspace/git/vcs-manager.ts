/**
 * VCS Manager - Version Control System integration (Git)
 *
 * Provides git operations for file tracking, status, diffs, and history.
 * Uses execFileSync for safe command execution (no shell injection).
 */

import { execFile, execFileSync } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { promisify } from 'util';
import { fastForwardPullCommands } from './ignored-file-guard';

// ============================================
// Types
// ============================================

export type FileChangeStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'untracked'
  | 'ignored';

export interface FileChange {
  path: string;
  status: FileChangeStatus;
  oldPath?: string;  // For renames
  staged: boolean;
}

export interface GitStatus {
  branch: string;
  ahead: number;
  behind: number;
  staged: FileChange[];
  unstaged: FileChange[];
  untracked: string[];
  hasChanges: boolean;
  isClean: boolean;
}

export interface CommitInfo {
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  date: Date;
  message: string;
  body?: string;
}

export interface BranchInfo {
  name: string;
  current: boolean;
  remote?: string;
  tracking?: string;
  ahead?: number;
  behind?: number;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  content: string;
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
  /** True when git reports "Binary files ... differ". */
  isBinary?: boolean;
}

export interface DiffResult {
  files: DiffFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface DiffStats {
  filesChanged: number;
  insertions: number;
  deletions: number;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  durationMs: number;
  args: string[];
  cwd: string;
  exitCode: number;
}

export interface GitFetchOptions {
  remote?: string;
  prune?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface GitPullFastForwardOptions {
  remote?: string;
  branch?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Phase 2d (item 9) — commit options. */
export interface GitCommitOptions {
  message: string;
  signoff?: boolean;
  amend?: boolean;
  timeoutMs?: number;
}

/** Phase 2d (item 10) — push options. */
export interface GitPushOptions {
  remote?: string;
  branch?: string;
  forceWithLease?: boolean;
  setUpstream?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Phase 2d (item 11) — branch checkout options. */
export interface GitCheckoutBranchOptions {
  force?: boolean;
  timeoutMs?: number;
}

/**
 * Result envelope for `checkoutBranch()` that distinguishes a dirty-
 * tree failure (recoverable — the renderer can prompt and retry with
 * `force`) from other errors (treated as terminal).
 */
export interface CheckoutBranchOutcome {
  success: boolean;
  /** True when the failure was caused by a dirty work tree / index. */
  dirty?: boolean;
  result?: GitCommandResult;
  errorMessage?: string;
}

export interface GitCommandAuditEvent {
  cmd: 'git';
  args: string[];
  cwd: string;
  exitCode: number | null;
  durationMs: number;
  stdoutBytes: number;
  stderrBytes: number;
  error?: string;
}

export interface VcsManagerOptions {
  onCommand?: (event: GitCommandAuditEvent) => void;
}

// ============================================
// Constants
// ============================================

/** Max size for individual untracked/file-at-commit reads (24 KB, matches codex-plugin-cc). */
const MAX_CONTEXT_FILE_SIZE = 24 * 1024;

/** Binary file extensions to skip when collecting context. */
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp', '.svg',
  '.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar',
  '.bin', '.o', '.obj', '.so', '.dll', '.dylib', '.exe', '.class', '.pyc', '.pyo',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.mp3', '.mp4', '.avi', '.mov', '.wav', '.flac', '.ogg',
  '.sqlite', '.db',
  '.jar', '.war', '.wasm',
  '.apk', '.aab', '.ipa',
]);

/** Pattern git emits for binary files in unified diffs. */
const BINARY_DIFF_MARKER = /^Binary files .+ and .+ differ$/m;
const execFileAsync = promisify(execFile);
/**
 * The Source Control panel reads status after every change in every folder it watches, Plan Queue job folders included.
 * Without this, status takes the index lock to save refreshed file times, and a `git add` running there then fails.
 */
const gitEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0' });
const MAX_REPOSITORY_DISCOVERY_RESULTS = 50;
const DEFAULT_REPOSITORY_SCAN_IGNORES = new Set([
  '.git',
  '.agents',
  '.claude',
  '.codex',
  'node_modules',
  '.pnpm-store',
  '.yarn',
  '.angular',
  '.cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  '__pycache__',
  '_archive',
  '_scratch',
  'external-benchmarks',
  'fixtures',
  'test-fixtures',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  'venv',
]);

// ============================================
// VCS Manager Class
// ============================================

export class VcsManager {
  private workingDirectory: string;
  private readonly onCommand: ((event: GitCommandAuditEvent) => void) | undefined;

  constructor(workingDirectory: string, options: VcsManagerOptions = {}) {
    this.workingDirectory = workingDirectory;
    this.onCommand = options.onCommand;
  }

  /**
   * Execute a git command safely using execFileSync
   * Returns stdout as string, or null if command fails
   */
  private execGit(args: string[], options?: { cwd?: string }): string | null {
    try {
      const result = execFileSync('git', args, {
        cwd: options?.cwd || this.workingDirectory,
        env: gitEnv(),
        encoding: 'utf-8',
        maxBuffer: 10 * 1024 * 1024, // 10MB buffer for large diffs
        timeout: 30000, // 30 second timeout
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return result;
    } catch {
      // Command failed or git not found
      return null;
    }
  }

  /**
   * Execute git command, throw on failure
   */
  private execGitOrThrow(args: string[], options?: { cwd?: string }): string {
    const result = this.execGit(args, options);
    if (result === null) {
      throw new Error(`Git command failed: git ${args.join(' ')}`);
    }
    return result;
  }

  private async execGitAsync(
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; signal?: AbortSignal }
  ): Promise<GitCommandResult> {
    const cwd = options?.cwd || this.workingDirectory;
    const startedAt = Date.now();
    try {
      const result = await execFileAsync('git', args, {
        cwd,
        env: gitEnv(),
        encoding: 'utf-8',
        maxBuffer: 10 * 1024 * 1024,
        timeout: options?.timeoutMs ?? 30000,
        signal: options?.signal,
      });
      const durationMs = Date.now() - startedAt;
      const stdout = String(result.stdout);
      const stderr = String(result.stderr);
      this.emitCommand({
        cmd: 'git',
        args: [...args],
        cwd,
        exitCode: 0,
        durationMs,
        stdoutBytes: Buffer.byteLength(stdout),
        stderrBytes: Buffer.byteLength(stderr),
      });
      return {
        stdout,
        stderr,
        durationMs,
        args: [...args],
        cwd,
        exitCode: 0,
      };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const stdout = commandOutput(error, 'stdout');
      const stderr = commandOutput(error, 'stderr');
      this.emitCommand({
        cmd: 'git',
        args: [...args],
        cwd,
        exitCode: exitCodeFromError(error),
        durationMs,
        stdoutBytes: Buffer.byteLength(stdout),
        stderrBytes: Buffer.byteLength(stderr),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  private async execGitAsyncNullable(
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; signal?: AbortSignal }
  ): Promise<string | null> {
    try {
      const result = await this.execGitAsync(args, options);
      return result.stdout;
    } catch {
      return null;
    }
  }

  private emitCommand(event: GitCommandAuditEvent): void {
    this.onCommand?.(event);
  }

  /**
   * Recursively discover git repositories under `root`.
   *
   * **Nested repo discovery (Phase 2a fix)**: when a `.git` is found we
   * record the repo *and continue walking* below it, so nested
   * repos/submodules (`root/.git` plus `root/packages/child/.git`) are
   * both returned. The `.git` directory/file itself is skipped via the
   * ignore set so we don't descend into git internals.
   *
   * Phase 1's version stopped walking as soon as a `.git` was found,
   * which made it impossible to see submodules or vendored repos inside
   * a monorepo. The new behaviour matches VS Code's SCM panel.
   */
  static findRepositories(root: string, ignorePatterns: string[] = []): string[] {
    const normalizedRoot = path.resolve(root);
    const ignores = new Set([...DEFAULT_REPOSITORY_SCAN_IGNORES, ...ignorePatterns]);
    const repositories: string[] = [];

    function walk(dirPath: string): void {
      const basename = path.basename(dirPath);
      if (ignores.has(basename)) return;

      if (fs.existsSync(path.join(dirPath, '.git'))) {
        repositories.push(dirPath);
        if (repositories.length >= MAX_REPOSITORY_DISCOVERY_RESULTS) {
          return;
        }
        // Fall through and continue walking — nested repos / submodules
        // are valid and must be surfaced too. The `.git` entry itself
        // is in `ignores` so we won't descend into git internals.
      }

      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (ignores.has(entry.name)) continue;
        walk(path.join(dirPath, entry.name));
        if (repositories.length >= MAX_REPOSITORY_DISCOVERY_RESULTS) {
          return;
        }
      }
    }

    walk(normalizedRoot);
    return repositories.sort((a, b) => a.localeCompare(b));
  }

  /**
   * Async variant used by IPC handlers so large workspace scans cannot
   * monopolize Electron's main event loop. It preserves the synchronous
   * helper's repository and ignore semantics.
   */
  static async findRepositoriesAsync(root: string, ignorePatterns: string[] = []): Promise<string[]> {
    const normalizedRoot = path.resolve(root);
    const ignores = new Set([...DEFAULT_REPOSITORY_SCAN_IGNORES, ...ignorePatterns]);
    const repositories: string[] = [];
    const pendingDirs = [normalizedRoot];
    let visitedDirs = 0;

    while (pendingDirs.length > 0) {
      const dirPath = pendingDirs.pop()!;
      const basename = path.basename(dirPath);
      if (ignores.has(basename)) continue;

      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
      } catch {
        continue;
      }

      if (entries.some(entry => entry.name === '.git')) {
        repositories.push(dirPath);
        if (repositories.length >= MAX_REPOSITORY_DISCOVERY_RESULTS) {
          break;
        }
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (ignores.has(entry.name)) continue;
        pendingDirs.push(path.join(dirPath, entry.name));
      }

      if (++visitedDirs % 100 === 0) {
        await yieldToEventLoop();
      }
    }

    return repositories.sort((a, b) => a.localeCompare(b));
  }

  // ============================================
  // Repository Detection
  // ============================================

  /**
   * Check if the working directory is inside a git repository
   */
  isGitRepository(): boolean {
    const result = this.execGit(['rev-parse', '--is-inside-work-tree']);
    return result?.trim() === 'true';
  }

  /**
   * Find the root directory of the git repository
   */
  findGitRoot(): string | null {
    const result = this.execGit(['rev-parse', '--show-toplevel']);
    return result?.trim() || null;
  }

  async findGitRootAsync(): Promise<string | null> {
    const result = await this.execGitAsyncNullable(['rev-parse', '--is-inside-work-tree', '--show-toplevel']);
    const [inside, ...root] = result?.split('\n') ?? [];
    return inside?.trim() === 'true' ? root.join('\n').trim() || null : null;
  }

  // ============================================
  // Status Operations
  // ============================================

  /**
   * Get comprehensive git status
   */
  getStatus(): GitStatus {
    const branch = this.getCurrentBranch() || 'HEAD';
    const trackingStatus = this.getTrackingStatus();

    // Get porcelain v2 status for detailed info
    const statusOutput = this.execGit(['status', '--porcelain=v2', '--branch', '-uno']) || '';
    const untrackedOutput = this.execGit(['ls-files', '--others', '--exclude-standard']) || '';

    return this.parseStatusOutputs(branch, trackingStatus, statusOutput, untrackedOutput);
  }

  /**
   * Async status variant for IPC call sites. Spawning git through
   * `execFile` keeps Electron responsive even when git has to inspect a
   * large worktree or waits until the command timeout.
   */
  async getStatusAsync(): Promise<GitStatus> {
    // Porcelain v2 already contains the branch and tracking counts. Keep
    // ls-files separate so untracked paths stay relative to the caller.
    const [status, untracked] = await Promise.all([
      this.execGitAsyncNullable(['status', '--porcelain=v2', '--branch', '--ahead-behind', '-uno']),
      this.execGitAsyncNullable(['ls-files', '--others', '--exclude-standard']),
    ]);
    const head = status?.match(/^# branch\.head (.+)$/m)?.[1];
    const branch = !head || head === '(detached)' || status?.startsWith('# branch.oid (initial)') ? 'HEAD' : head;
    const counts = status?.match(/^# branch\.ab \+(\d+) -(\d+)$/m);
    const tracking = { ahead: Number(counts?.[1] ?? 0), behind: Number(counts?.[2] ?? 0) };
    return this.parseStatusOutputs(branch, tracking, status ?? '', untracked ?? '');
  }

  private parseStatusOutputs(
    branch: string,
    trackingStatus: { ahead: number; behind: number },
    statusOutput: string,
    untrackedOutput: string
  ): GitStatus {
    const staged: FileChange[] = [];
    const unstaged: FileChange[] = [];
    const untracked: string[] = untrackedOutput.split('\n').filter(Boolean);

    // Parse porcelain v2 format
    const lines = statusOutput.split('\n');
    for (const line of lines) {
      if (!line || line.startsWith('#')) continue;

      if (line.startsWith('1 ') || line.startsWith('2 ')) {
        // Ordinary or renamed entry
        const parts = line.split(' ');
        const xy = parts[1]; // XY status
        const filePath = parts.slice(8).join(' '); // Path is after 8th field

        const indexStatus = xy[0];
        const workTreeStatus = xy[1];

        // Staged changes (index)
        if (indexStatus !== '.') {
          staged.push({
            path: filePath,
            status: this.parseStatusChar(indexStatus),
            staged: true,
          });
        }

        // Unstaged changes (work tree)
        if (workTreeStatus !== '.') {
          unstaged.push({
            path: filePath,
            status: this.parseStatusChar(workTreeStatus),
            staged: false,
          });
        }
      }
    }

    const hasChanges = staged.length > 0 || unstaged.length > 0 || untracked.length > 0;
    const isClean = !hasChanges;

    return {
      branch,
      ahead: trackingStatus.ahead,
      behind: trackingStatus.behind,
      staged,
      unstaged,
      untracked,
      hasChanges,
      isClean,
    };
  }

  /**
   * Parse git status character to FileChangeStatus
   */
  private parseStatusChar(char: string): FileChangeStatus {
    switch (char) {
      case 'A': return 'added';
      case 'M': return 'modified';
      case 'D': return 'deleted';
      case 'R': return 'renamed';
      case 'C': return 'copied';
      case '?': return 'untracked';
      case '!': return 'ignored';
      default: return 'modified';
    }
  }

  // ============================================
  // Branch Operations
  // ============================================

  /**
   * Get current branch name
   */
  getCurrentBranch(): string | null {
    const result = this.execGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    return result?.trim() || null;
  }

  /**
   * Get tracking status (ahead/behind)
   */
  getTrackingStatus(): { ahead: number; behind: number } {
    const result = this.execGit(['rev-list', '--left-right', '--count', '@{upstream}...HEAD']);
    return parseTrackingStatusOutput(result);
  }

  getUpstreamBranch(): string | null {
    const result = this.execGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    return result?.trim() || null;
  }

  /**
   * Get list of branches
   */
  getBranches(): BranchInfo[] {
    const result = this.execGit([
      'branch', '-a', '--format=%(refname:short)|%(HEAD)|%(upstream:short)|%(upstream:track)'
    ]);

    if (!result) return [];

    return result.split('\n')
      .filter(Boolean)
      .map(line => {
        const [name, head, tracking, trackInfo] = line.split('|');
        const current = head === '*';

        let ahead = 0;
        let behind = 0;
        if (trackInfo) {
          const aheadMatch = trackInfo.match(/ahead (\d+)/);
          const behindMatch = trackInfo.match(/behind (\d+)/);
          if (aheadMatch) ahead = parseInt(aheadMatch[1], 10);
          if (behindMatch) behind = parseInt(behindMatch[1], 10);
        }

        return {
          name,
          current,
          tracking: tracking || undefined,
          ahead,
          behind,
        };
      });
  }

  // ============================================
  // Commit History
  // ============================================

  /**
   * Get recent commits
   */
  getRecentCommits(limit = 50): CommitInfo[] {
    const format = '%H|%h|%an|%ae|%aI|%s|%b%x00';
    const result = this.execGit(['log', `-${limit}`, `--format=${format}`]);

    if (!result) return [];

    return result.split('\x00')
      .filter(Boolean)
      .map(entry => {
        const lines = entry.trim().split('|');
        const [hash, shortHash, author, authorEmail, dateStr, message, ...bodyParts] = lines;

        return {
          hash,
          shortHash,
          author,
          authorEmail,
          date: new Date(dateStr),
          message,
          body: bodyParts.join('|').trim() || undefined,
        };
      });
  }

  /**
   * Get commit info by hash
   */
  getCommit(hash: string): CommitInfo | null {
    const format = '%H|%h|%an|%ae|%aI|%s|%b';
    const result = this.execGit(['show', '-s', `--format=${format}`, hash]);

    if (!result) return null;

    const lines = result.trim().split('|');
    const [commitHash, shortHash, author, authorEmail, dateStr, message, ...bodyParts] = lines;

    return {
      hash: commitHash,
      shortHash,
      author,
      authorEmail,
      date: new Date(dateStr),
      message,
      body: bodyParts.join('|').trim() || undefined,
    };
  }

  // ============================================
  // Diff Operations
  // ============================================

  /**
   * Get diff of staged changes
   */
  getStagedDiff(): DiffResult {
    const diffOutput = this.execGit(['diff', '--cached', '--unified=3']) || '';
    return this.parseDiff(diffOutput);
  }

  /**
   * Get diff of unstaged changes
   */
  getUnstagedDiff(): DiffResult {
    const diffOutput = this.execGit(['diff', '--unified=3']) || '';
    return this.parseDiff(diffOutput);
  }

  /**
   * Get diff between two refs (branches, commits, tags)
   */
  getDiffBetween(fromRef: string, toRef: string): DiffResult {
    const diffOutput = this.execGit(['diff', `${fromRef}...${toRef}`, '--unified=3']) || '';
    return this.parseDiff(diffOutput);
  }

  /**
   * Get diff for a specific file
   */
  getFileDiff(filePath: string, staged = false): DiffResult {
    const args = staged
      ? ['diff', '--cached', '--unified=3', '--', filePath]
      : ['diff', '--unified=3', '--', filePath];
    const diffOutput = this.execGit(args) || '';
    return this.parseDiff(diffOutput);
  }

  /**
   * Get diff stats (summary)
   */
  getDiffStats(staged = false): DiffStats {
    const args = staged
      ? ['diff', '--cached', '--stat', '--numstat']
      : ['diff', '--stat', '--numstat'];
    const result = this.execGit(args) || '';

    let insertions = 0;
    let deletions = 0;
    let filesChanged = 0;

    const lines = result.split('\n');
    for (const line of lines) {
      const match = line.match(/^(\d+)\t(\d+)\t/);
      if (match) {
        insertions += parseInt(match[1], 10) || 0;
        deletions += parseInt(match[2], 10) || 0;
        filesChanged++;
      }
    }

    return { filesChanged, insertions, deletions };
  }

  /**
   * Parse unified diff output
   */
  private parseDiff(diffOutput: string): DiffResult {
    const files: DiffFile[] = [];
    let totalAdditions = 0;
    let totalDeletions = 0;

    if (!diffOutput.trim()) {
      return { files, totalAdditions, totalDeletions };
    }

    // Split by file headers
    const fileChunks = diffOutput.split(/^diff --git /m).filter(Boolean);

    for (const chunk of fileChunks) {
      const lines = chunk.split('\n');
      const headerLine = lines[0] || '';

      // Parse file paths from header: a/path b/path
      const pathMatch = headerLine.match(/a\/(.+?) b\/(.+?)$/);
      if (!pathMatch) continue;

      const oldPath = pathMatch[1];
      const newPath = pathMatch[2];
      const isRename = oldPath !== newPath;

      // Determine status and detect binary markers
      let status: FileChangeStatus = 'modified';
      let isBinary = false;
      for (const line of lines.slice(1, 8)) {
        if (line.startsWith('new file')) status = 'added';
        else if (line.startsWith('deleted file')) status = 'deleted';
        else if (line.startsWith('rename from')) status = 'renamed';
        else if (line.startsWith('copy from')) status = 'copied';
        if (BINARY_DIFF_MARKER.test(line)) isBinary = true;
      }

      // Also check by file extension
      const ext = path.extname(newPath).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) isBinary = true;

      // Skip binary files — no useful hunks to parse
      if (isBinary) {
        files.push({
          path: newPath,
          oldPath: isRename ? oldPath : undefined,
          status,
          hunks: [],
          additions: 0,
          deletions: 0,
          isBinary: true,
        });
        continue;
      }

      // Parse hunks
      const hunks: DiffHunk[] = [];
      let currentHunk: DiffHunk | null = null;
      let additions = 0;
      let deletions = 0;

      for (const line of lines) {
        // Hunk header: @@ -start,count +start,count @@
        const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
        if (hunkMatch) {
          if (currentHunk) {
            hunks.push(currentHunk);
          }
          currentHunk = {
            oldStart: parseInt(hunkMatch[1], 10),
            oldLines: parseInt(hunkMatch[2] || '1', 10),
            newStart: parseInt(hunkMatch[3], 10),
            newLines: parseInt(hunkMatch[4] || '1', 10),
            content: line + '\n',
          };
        } else if (currentHunk) {
          currentHunk.content += line + '\n';
          if (line.startsWith('+') && !line.startsWith('+++')) {
            additions++;
          } else if (line.startsWith('-') && !line.startsWith('---')) {
            deletions++;
          }
        }
      }

      if (currentHunk) {
        hunks.push(currentHunk);
      }

      files.push({
        path: newPath,
        oldPath: isRename ? oldPath : undefined,
        status,
        hunks,
        additions,
        deletions,
      });

      totalAdditions += additions;
      totalDeletions += deletions;
    }

    return { files, totalAdditions, totalDeletions };
  }

  // ============================================
  // File Operations
  // ============================================

  /**
   * Get file content at a specific commit.
   *
   * Guards:
   *   - Skips known binary extensions (returns null)
   *   - Checks object size via `git cat-file -s` before reading
   *   - Caps at MAX_CONTEXT_FILE_SIZE (24 KB) to avoid context explosion
   */
  getFileAtCommit(filePath: string, commitHash: string): string | null {
    // Guard: skip binary extensions
    const ext = path.extname(filePath).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) {
      return null;
    }

    // Guard: check object size before reading full content
    const sizeStr = this.execGit(['cat-file', '-s', `${commitHash}:${filePath}`]);
    if (sizeStr !== null) {
      const size = parseInt(sizeStr.trim(), 10);
      if (!isNaN(size) && size > MAX_CONTEXT_FILE_SIZE) {
        return null;
      }
    }

    return this.execGit(['show', `${commitHash}:${filePath}`]);
  }

  /**
   * Get file history (commits that modified the file)
   */
  getFileHistory(filePath: string, limit = 20): CommitInfo[] {
    const format = '%H|%h|%an|%ae|%aI|%s%x00';
    const result = this.execGit(['log', `-${limit}`, `--format=${format}`, '--follow', '--', filePath]);

    if (!result) return [];

    return result.split('\x00')
      .filter(Boolean)
      .map(entry => {
        const [hash, shortHash, author, authorEmail, dateStr, message] = entry.trim().split('|');
        return {
          hash,
          shortHash,
          author,
          authorEmail,
          date: new Date(dateStr),
          message,
        };
      });
  }

  /**
   * Check if a file is tracked by git
   */
  isFileTracked(filePath: string): boolean {
    const result = this.execGit(['ls-files', '--', filePath]);
    return Boolean(result?.trim());
  }

  /**
   * Get blame information for a file
   */
  getBlame(filePath: string): { commit: string; author: string; date: string; line: string }[] | null {
    const result = this.execGit(['blame', '--porcelain', '--', filePath]);
    if (!result) return null;

    const blameEntries: { commit: string; author: string; date: string; line: string }[] = [];
    const lines = result.split('\n');

    let currentCommit = '';
    let currentAuthor = '';
    let currentDate = '';

    for (const line of lines) {
      if (line.match(/^[0-9a-f]{40}/)) {
        currentCommit = line.slice(0, 40);
      } else if (line.startsWith('author ')) {
        currentAuthor = line.slice(7);
      } else if (line.startsWith('author-time ')) {
        const timestamp = parseInt(line.slice(12), 10);
        currentDate = new Date(timestamp * 1000).toISOString();
      } else if (line.startsWith('\t')) {
        blameEntries.push({
          commit: currentCommit.slice(0, 8),
          author: currentAuthor,
          date: currentDate,
          line: line.slice(1),
        });
      }
    }

    return blameEntries;
  }

  // ============================================
  // Stash Operations
  // ============================================

  /**
   * List stashes
   */
  listStashes(): { index: number; message: string; branch: string }[] {
    const result = this.execGit(['stash', 'list', '--format=%gd|%s|%gs']);
    if (!result) return [];

    return result.split('\n')
      .filter(Boolean)
      .map(line => {
        const [ref, message, desc] = line.split('|');
        const indexMatch = ref.match(/stash@\{(\d+)\}/);
        return {
          index: indexMatch ? parseInt(indexMatch[1], 10) : 0,
          message: message || desc || 'WIP',
          branch: desc?.match(/on (.+?):/)?.[1] || 'unknown',
        };
      });
  }

  // ============================================
  // Remote Operations
  // ============================================

  /**
   * Get list of remotes
   */
  getRemotes(): { name: string; url: string; type: 'fetch' | 'push' }[] {
    const result = this.execGit(['remote', '-v']);
    if (!result) return [];

    return result.split('\n')
      .filter(Boolean)
      .map(line => {
        const match = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
        if (!match) return null;
        return {
          name: match[1],
          url: match[2],
          type: match[3] as 'fetch' | 'push',
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
  }

  /**
   * Get the default remote (usually 'origin')
   */
  getDefaultRemote(): string | null {
    const remotes = this.getRemotes();
    const origin = remotes.find(r => r.name === 'origin');
    return origin?.name || remotes[0]?.name || null;
  }

  async fetch(options: GitFetchOptions = {}): Promise<GitCommandResult> {
    const args = ['fetch'];
    if (options.prune ?? true) {
      args.push('--prune');
    }
    if (options.remote) {
      args.push(options.remote);
    }
    return this.execGitAsync(args, {
      timeoutMs: options.timeoutMs ?? 60000,
      signal: options.signal,
    });
  }

  /**
   * `git pull --ff-only`, as a fetch and then a fast-forward, because `git pull` cannot refuse
   * to replace files Git ignores where incoming files go. Without an explicit remote and branch
   * it pulls the current branch's upstream, read from the same settings `git pull` reads.
   */
  async pullFastForward(options: GitPullFastForwardOptions = {}): Promise<GitCommandResult> {
    // One time limit for the whole pull, as when it was a single `git pull`.
    const deadline = Date.now() + (options.timeoutMs ?? 60000);
    const results: GitCommandResult[] = [];
    const run = async (args: string[]) => {
      results.push(await this.execGitAsync(args, { timeoutMs: Math.max(1, deadline - Date.now()), signal: options.signal }));
    };
    let source: readonly [remote: string, ref: string] | undefined;
    if (options.remote && options.branch) source = [options.remote, options.branch];
    else {
      // Like a bare `git pull`: a bare `git fetch` (refreshing the remote's other branches and tags), then the upstream.
      await run(['fetch']);
      source = this.upstreamToPull();
    }
    for (const args of fastForwardPullCommands(...source)) await run(args);
    return {
      ...results[results.length - 1],
      stdout: results.map((result) => result.stdout).join(''),
      stderr: results.map((result) => result.stderr).join(''),
      durationMs: results.reduce((total, result) => total + result.durationMs, 0),
    };
  }

  /** The current branch's upstream, from the settings `git pull` reads: its remote and the branch there. */
  private upstreamToPull(): [remote: string, ref: string] {
    const branch = this.execGit(['branch', '--show-current'])?.trim();
    if (!branch) throw new Error('Nothing to pull: no branch is checked out.');
    const remote = this.execGit(['config', '--get', `branch.${branch}.remote`])?.trim();
    const refs = this.execGit(['config', '--get-all', `branch.${branch}.merge`])?.trim().split('\n') ?? [];
    if (!remote || !refs[0]) throw new Error(`Nothing to pull: ${branch} does not follow an upstream branch.`);
    // `git pull --ff-only` refuses this too: one fast-forward cannot reach several branches.
    if (refs.length > 1) throw new Error(`Nothing was pulled: ${branch} follows more than one upstream branch.`);
    return [remote, refs[0]];
  }

  /**
   * Phase 2d (item 10) — push.
   *
   * Composes the command from explicit options; never falls through to
   * shell defaults. `--force-with-lease` is preferred over `--force` so
   * we don't blow away upstream commits we didn't fetch first.
   */
  async push(options: GitPushOptions = {}): Promise<GitCommandResult> {
    const args = ['push'];
    if (options.forceWithLease) {
      args.push('--force-with-lease');
    }
    if (options.setUpstream) {
      args.push('--set-upstream');
    }
    if (options.remote) {
      args.push(options.remote);
    }
    if (options.branch) {
      args.push(options.branch);
    }
    return this.execGitAsync(args, {
      timeoutMs: options.timeoutMs ?? 120000,
      signal: options.signal,
    });
  }

  // ============================================
  // Stage / Unstage (Phase 2d — item 7)
  // ============================================

  /**
   * Stage one or more files (`git add -- <paths>`).
   *
   * Always uses the `--` separator before the path list so paths that
   * look like options (`-foo.txt`, `--something`) can never be parsed as
   * git flags. Empty `paths` is a no-op and resolves without spawning git.
   *
   * Returns the command's stdout/stderr/exit envelope via the audit hook
   * pattern (`execGitAsync`).
   */
  async stageFiles(paths: string[]): Promise<GitCommandResult> {
    if (paths.length === 0) {
      return noopGitCommandResult(this.workingDirectory, ['add', '--']);
    }
    return this.execGitAsync(['add', '--', ...paths]);
  }

  /**
   * Unstage one or more files (`git restore --staged -- <paths>`).
   *
   * Note: only the **staged** side is touched. The worktree contents are
   * preserved exactly. This is the inverse of `stageFiles`.
   *
   * Empty `paths` is a no-op.
   */
  async unstageFiles(paths: string[]): Promise<GitCommandResult> {
    if (paths.length === 0) {
      return noopGitCommandResult(this.workingDirectory, ['restore', '--staged', '--']);
    }
    return this.execGitAsync(['restore', '--staged', '--', ...paths]);
  }

  // ============================================
  // Phase 2d — items 8/9/11
  // ============================================

  /**
   * Phase 2d (item 8) — discard *tracked* file changes.
   *
   * Runs `git restore --source=HEAD --staged --worktree -- <paths>` so
   * both the staged and the worktree side are dropped to HEAD. The bare
   * `git restore <file>` form (worktree only) is intentionally NOT used
   * — that's almost never what users mean when they click "Discard".
   *
   * Untracked files / directories are handled outside this method via
   * Electron's `shell.trashItem` so the user can recover from Trash;
   * the handler dispatches per-path between the two strategies.
   *
   * Empty `paths` is a no-op.
   */
  async discardTracked(paths: string[]): Promise<GitCommandResult> {
    if (paths.length === 0) {
      return noopGitCommandResult(this.workingDirectory, [
        'restore',
        '--source=HEAD',
        '--staged',
        '--worktree',
        '--',
      ]);
    }
    return this.execGitAsync([
      'restore',
      '--source=HEAD',
      '--staged',
      '--worktree',
      '--',
      ...paths,
    ]);
  }

  /**
   * Phase 2d (item 9) — commit the staged set.
   *
   * Commit message is passed via `-m` (single message) so callers can
   * include newlines inside one argv slot. `signoff` adds the standard
   * `Signed-off-by:` trailer; `amend` replaces the previous commit
   * (and reuses its message if `message` is empty, but we require a
   * non-empty message at the schema layer).
   */
  async commit(options: GitCommitOptions): Promise<GitCommandResult> {
    const args = ['commit', '-m', options.message];
    if (options.signoff) {
      args.push('--signoff');
    }
    if (options.amend) {
      args.push('--amend');
    }
    return this.execGitAsync(args, { timeoutMs: options.timeoutMs ?? 60000 });
  }

  /**
   * Phase 2d (item 11) — switch branches.
   *
   * First attempts a plain `git checkout <branch>`. If that fails with
   * a dirty-tree error (the only recoverable failure mode), the result
   * surfaces `dirty: true` so the renderer can prompt and call again
   * with `force: true`. `force: true` adds `--force` which discards
   * uncommitted changes — dangerous, hence the confirmation step.
   *
   * Other failures (no such branch, detached-HEAD edge cases, etc.)
   * resolve with `success: false, dirty: false` and the renderer
   * surfaces the stderr message.
   */
  async checkoutBranch(
    name: string,
    options: GitCheckoutBranchOptions = {},
  ): Promise<CheckoutBranchOutcome> {
    if (!name || name.trim().length === 0) {
      return {
        success: false,
        dirty: false,
        errorMessage: 'Branch name is required.',
      };
    }
    // Defence-in-depth: never let a branch name that starts with `-` get
    // parsed as a flag. The schema enforces length/min, but the value
    // itself isn't constrained to a safe pattern.
    if (name.startsWith('-')) {
      return {
        success: false,
        dirty: false,
        errorMessage: 'Branch name cannot start with "-".',
      };
    }
    // Note: `--` after `checkout` introduces a pathspec, NOT a branch
    // name. The canonical form is `git checkout <branch>` (or
    // `git switch <branch>` on 2.23+).
    const args = ['checkout'];
    if (options.force) {
      args.push('--force');
    }
    args.push(name);
    try {
      const result = await this.execGitAsync(args, {
        timeoutMs: options.timeoutMs ?? 30000,
      });
      return { success: true, result };
    } catch (error) {
      const stderr = commandOutput(error, 'stderr');
      const stdout = commandOutput(error, 'stdout');
      const combined = `${stderr}\n${stdout}`;
      // `git checkout` prints a localized message containing one of these
      // phrases when the worktree / index has overlapping changes. Match
      // permissively — it's only used to decide whether to surface the
      // dirty-tree retry path; a false negative just shows the error
      // message instead of offering retry.
      const dirty =
        /Your local changes to the following files would be overwritten/i.test(combined) ||
        /commit your changes or stash them/i.test(combined) ||
        /would be overwritten by checkout/i.test(combined);
      return {
        success: false,
        dirty,
        errorMessage:
          error instanceof Error ? error.message : stderr.trim() || 'checkout failed',
      };
    }
  }
}

/**
 * Synthetic "no-op" command result for the empty-paths shortcut in
 * `stageFiles` / `unstageFiles`. Returning a real GitCommandResult shape
 * keeps the audit hook semantics consistent (`exitCode: 0`, empty
 * stdout/stderr, zero duration) and avoids forcing callers to special-case
 * an extra union type.
 */
function noopGitCommandResult(cwd: string, args: string[]): GitCommandResult {
  return {
    stdout: '',
    stderr: '',
    durationMs: 0,
    args: [...args],
    cwd,
    exitCode: 0,
  };
}

function commandOutput(error: unknown, key: 'stdout' | 'stderr'): string {
  const value = (error as { stdout?: unknown; stderr?: unknown })[key];
  if (Buffer.isBuffer(value)) {
    return value.toString('utf-8');
  }
  if (typeof value === 'string') {
    return value;
  }
  return '';
}

function exitCodeFromError(error: unknown): number | null {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'number' ? code : null;
}

function parseTrackingStatusOutput(result: string | null): { ahead: number; behind: number } {
  if (!result) {
    return { ahead: 0, behind: 0 };
  }

  const [behind, ahead] = result.trim().split('\t').map(Number);
  return { ahead: ahead || 0, behind: behind || 0 };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

// ============================================
// Factory Function
// ============================================

/**
 * Create a VCS manager for a directory
 */
export function createVcsManager(workingDirectory: string, options?: VcsManagerOptions): VcsManager {
  return new VcsManager(workingDirectory, options);
}

/**
 * Check if git is available on the system
 */
export function isGitAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { encoding: 'utf-8', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

let gitProbe: Promise<boolean> | undefined;
let gitAvailableUntil = 0;

/** Share the probe across simultaneous panel reads. Retry failures on the next request. */
export function isGitAvailableAsync(): Promise<boolean> {
  if (performance.now() < gitAvailableUntil) return Promise.resolve(true);
  gitProbe ??= execFileAsync('git', ['--version'], { timeout: 5000 })
    .then(() => {
      gitAvailableUntil = performance.now() + 30_000;
      return true;
    }, () => false)
    .finally(() => { gitProbe = undefined; });
  return gitProbe;
}
