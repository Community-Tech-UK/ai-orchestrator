import * as fs from 'fs/promises';
import * as path from 'path';
import ignore from 'ignore';
import { getCodemem } from '../codemem';
import type {
  WorkspaceManifestRow,
  WorkspaceSymbolRecord,
} from '../codemem/types';
import type { WorkspaceRoot } from '../codemem/types';
import { getLogger } from '../logging/logger';
import { getRLMDatabase } from '../persistence/rlm-database';
import type { SqliteDriver } from '../db/sqlite-driver';
import { writeWhenUnlocked } from '../db/write-when-unlocked';
import * as projectKnowledgeStore from '../persistence/rlm/rlm-project-knowledge';
import {
  PROJECT_CODE_INDEX_SNAPSHOT_VERSION,
  PROJECT_CODE_INDEX_SYMBOL_PREVIEW_LIMIT,
  PROJECT_CODE_INDEX_TIMEOUT_MS,
  getProjectCodeIndexStatus,
  listProjectCodeSymbolPaths,
  replaceProjectCodeSymbolsForFile,
  upsertProjectCodeIndexStatus,
} from '../persistence/rlm/rlm-project-code-index';
import { getProjectRootRegistry, type ProjectRootRegistry } from './project-root-registry';
import { normalizeProjectMemoryKey } from './project-memory-key';
import type {
  CodebaseMiningStatus,
  ProjectCodeIndexStatus,
} from '../../shared/types/knowledge-graph.types';

const logger = getLogger('ProjectCodeIndexBridge');

export const PROJECT_CODE_INDEX_MAX_FILES = 20_000;
export const PROJECT_CODE_INDEX_MAX_BYTES = 250 * 1024 * 1024;
export const PROJECT_CODE_INDEX_MAX_SYMBOLS = 100_000;
export { PROJECT_CODE_INDEX_TIMEOUT_MS, PROJECT_CODE_INDEX_SYMBOL_PREVIEW_LIMIT };

/** How long one step of a refresh writes before it commits. Kept short because the commit can take many times longer. */
const SYNC_SLICE_MS = 15;

const DEFAULT_IGNORES = ['.git/', '.gitignore', 'node_modules/', 'dist/', 'build/', '.next/', 'coverage/'];

export interface ProjectCodeIndexSource {
  isEnabled(): boolean;
  isIndexingEnabled(): boolean;
  ensureWorkspace(rootPath: string): Promise<{ workspaceHash: string; lastIndexedAt: number | null }>;
  listManifestEntries(workspaceHash: string): WorkspaceManifestRow[];
  countWorkspaceSymbols(workspaceHash: string): number;
  /** A file's entry and symbols from one version of the file, or null when it is no longer indexed. */
  readFile(
    workspaceHash: string,
    pathFromRoot: string,
  ): { entry: WorkspaceManifestRow; symbols: WorkspaceSymbolRecord[] } | null;
}

interface ProjectCodeIndexBridgeDeps {
  registry: Pick<ProjectRootRegistry, 'ensureRootWhenUnlocked' | 'getRoot'>;
  source: ProjectCodeIndexSource;
  db?: SqliteDriver;
  limits?: Partial<ProjectCodeIndexLimits>;
}

interface ProjectCodeIndexLimits {
  maxFiles: number;
  maxBytes: number;
  maxSymbols: number;
  timeoutMs: number;
}

interface RefreshProjectOptions {
  automatic?: boolean;
}

interface PreflightResult {
  fileCount: number;
  totalBytes: number;
  exceeded?: 'files' | 'bytes';
}

class SymbolLimitExceededError extends Error {
  constructor(readonly workspaceHash: string, readonly observedSymbols: number) {
    super('Code index symbol count limit exceeded.');
  }
}

export class CodememProjectCodeIndexSource implements ProjectCodeIndexSource {
  isEnabled(): boolean {
    return getCodemem().isEnabled();
  }

  isIndexingEnabled(): boolean {
    return getCodemem().isIndexingEnabled();
  }

  async ensureWorkspace(rootPath: string): Promise<{ workspaceHash: string; lastIndexedAt: number | null }> {
    const workspaceRoot = await getCodemem().ensureWorkspace(rootPath) as WorkspaceRoot;
    return {
      workspaceHash: workspaceRoot.workspaceHash,
      lastIndexedAt: workspaceRoot.lastIndexedAt ?? null,
    };
  }

  listManifestEntries(workspaceHash: string): WorkspaceManifestRow[] {
    return getCodemem().store.listManifestEntries(workspaceHash);
  }

  countWorkspaceSymbols(workspaceHash: string): number {
    return getCodemem().store.countWorkspaceSymbols(workspaceHash);
  }

  readFile(workspaceHash: string, pathFromRoot: string): ReturnType<ProjectCodeIndexSource['readFile']> {
    return getCodemem().store.readFile(workspaceHash, pathFromRoot);
  }
}

export class ProjectCodeIndexBridge {
  private static instance: ProjectCodeIndexBridge | null = null;
  private inflight = new Map<string, Promise<ProjectCodeIndexStatus>>();

  static getInstance(): ProjectCodeIndexBridge {
    this.instance ??= new ProjectCodeIndexBridge();
    return this.instance;
  }

  static _resetForTesting(): void {
    this.instance = null;
  }

  constructor(
    private readonly deps: ProjectCodeIndexBridgeDeps = {
      registry: getProjectRootRegistry(),
      source: new CodememProjectCodeIndexSource(),
    },
  ) {
    logger.info('ProjectCodeIndexBridge initialized');
  }

  refreshProject(projectKeyOrPath: string, options: RefreshProjectOptions = {}): Promise<ProjectCodeIndexStatus> {
    const projectKey = this.normalizeProjectKey(projectKeyOrPath);
    const existing = this.inflight.get(projectKey);
    if (existing) {
      return existing;
    }

    const refresh = this.refreshProjectInternal(projectKey, options);
    this.inflight.set(projectKey, refresh);
    refresh.finally(() => {
      this.inflight.delete(projectKey);
    }).catch(() => {
      // The caller observes the original refresh promise. This catch only
      // prevents unhandled rejection noise from the cleanup chain.
    });
    return refresh;
  }

  getStatus(projectKey: string): ProjectCodeIndexStatus {
    return getProjectCodeIndexStatus(this.db, this.normalizeProjectKey(projectKey));
  }

  private async refreshProjectInternal(
    projectKey: string,
    options: RefreshProjectOptions,
  ): Promise<ProjectCodeIndexStatus> {
    const root = this.deps.registry.getRoot(projectKey)
      ?? await this.deps.registry.ensureRootWhenUnlocked(projectKey, 'manual');
    const rootPath = root.rootPath ?? root.normalizedPath;

    if (root.isExcluded) {
      return this.writeTerminalStatus(root, 'excluded', undefined, { reason: 'project_excluded' });
    }
    if (root.isPaused) {
      return this.writeTerminalStatus(root, 'paused', undefined, { reason: 'project_paused' });
    }
    if (!this.deps.source.isEnabled() || !this.deps.source.isIndexingEnabled()) {
      return this.writeTerminalStatus(root, 'disabled', undefined, { reason: 'codemem_disabled' });
    }

    let preflight: PreflightResult;
    try {
      preflight = await this.preflight(rootPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.writeTerminalStatus(root, 'failed', message, { reason: 'preflight_failed' });
    }
    if (preflight.exceeded) {
      return this.writeTerminalStatus(
        root,
        'failed',
        `Code index ${preflight.exceeded === 'files' ? 'file count' : 'byte size'} limit exceeded.`,
        {
          reason: 'limit_exceeded',
          limit: preflight.exceeded,
          observedFiles: preflight.fileCount,
          observedBytes: preflight.totalBytes,
          automatic: options.automatic === true,
        },
      );
    }

    const syncStartedAt = Date.now();
    await writeWhenUnlocked(this.db, () => upsertProjectCodeIndexStatus(this.db, {
      projectKey,
      status: 'indexing',
      syncStartedAt,
      updatedAt: syncStartedAt,
      error: null,
      metadata: {
        reason: 'refresh_started',
        automatic: options.automatic === true,
        preflightFiles: preflight.fileCount,
        preflightBytes: preflight.totalBytes,
      },
    }));

    try {
      const workspace = await withTimeout(
        this.deps.source.ensureWorkspace(rootPath),
        this.limits.timeoutMs,
      );
      const paths = this.deps.source.listManifestEntries(workspace.workspaceHash).map((entry) => entry.pathFromRoot);

      // Count first: a too-large symbol set must be rejected before any of it is written.
      const symbolCount = this.deps.source.countWorkspaceSymbols(workspace.workspaceHash);
      if (symbolCount > this.limits.maxSymbols) {
        throw new SymbolLimitExceededError(workspace.workspaceHash, symbolCount);
      }

      return await this.syncSnapshot(root, workspace, paths, symbolCount);
    } catch (error) {
      if (error instanceof SymbolLimitExceededError) {
        return this.writeTerminalStatus(root, 'failed', error.message, {
          reason: 'limit_exceeded',
          limit: 'symbols',
          workspaceHash: error.workspaceHash,
          observedSymbols: error.observedSymbols,
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      const reason = message === 'Project code index timed out' ? 'timeout' : 'sync_failed';
      logger.warn('Project code-index refresh failed', { projectKey, rootPath, error: message });
      return this.writeTerminalStatus(root, 'failed', message, { reason });
    }
  }

  /**
   * Copies codemem's current files and symbols for one workspace into project
   * memory. This runs on the main thread, so it works in short transactions
   * and lets the event loop run between them and while another process holds
   * the write lock (LT-1415); each file is replaced or removed whole. The indexer
   * can change a file meanwhile, so each one is read when it is copied; one gone
   * by then counts as having left the project.
   *
   * Files that left go after that, and the refresh is `ready` only once the last of them has gone. They usually all go in
   * the transaction that says so, so a refresh that fails there drops no file. A long list takes several, and a refresh
   * that fails part way has already dropped some. One that is cut off leaves the status at `indexing`, which goes stale.
   * Either way the next refresh replays everything.
   */
  private async syncSnapshot(
    root: CodebaseMiningStatus,
    workspace: { workspaceHash: string; lastIndexedAt: number | null },
    paths: string[],
    workspaceSymbolCount: number,
  ): Promise<ProjectCodeIndexStatus> {
    const projectKey = root.projectKey ?? root.normalizedPath;
    const rootPath = root.rootPath ?? root.normalizedPath;
    const now = Date.now();

    const storedPaths = new Set<string>();
    let symbolCount = 0;
    await this.runInSlices(paths, (pathFromRoot) => {
      const file = this.deps.source.readFile(workspace.workspaceHash, pathFromRoot);
      if (!file) return;
      const { entry, symbols } = file;
      // A file can have gained symbols since they were counted, so the limit holds for what is copied too.
      symbolCount += symbols.length;
      if (symbolCount > this.limits.maxSymbols) {
        throw new SymbolLimitExceededError(workspace.workspaceHash, symbolCount);
      }
      const { source } = projectKnowledgeStore.upsertProjectKnowledgeSource(this.db, {
        projectKey,
        sourceKind: 'code_file',
        sourceUri: path.resolve(rootPath, pathFromRoot),
        sourceTitle: pathFromRoot,
        contentFingerprint: entry.contentHash,
        metadata: {
          relativePath: pathFromRoot,
          workspaceHash: workspace.workspaceHash,
          merkleLeafHash: entry.merkleLeafHash,
          mtime: entry.mtime,
          snapshotVersion: PROJECT_CODE_INDEX_SNAPSHOT_VERSION,
        },
      });
      replaceProjectCodeSymbolsForFile(this.db, projectKey, pathFromRoot, symbols.map((symbol) => ({
        projectKey,
        sourceId: source.id,
        workspaceHash: workspace.workspaceHash,
        symbolId: symbol.symbolId,
        pathFromRoot: symbol.pathFromRoot,
        name: symbol.name,
        kind: symbol.kind,
        containerName: symbol.containerName,
        startLine: symbol.startLine,
        startCharacter: symbol.startCharacter,
        endLine: symbol.endLine,
        endCharacter: symbol.endCharacter,
        signature: symbol.signature,
        docComment: symbol.docComment,
        createdAt: now,
        updatedAt: now,
      })));
      storedPaths.add(pathFromRoot);
    });

    // Deleting a file's row deletes its symbols with it, so a removal that fails leaves that file whole.
    const storedUris = new Set([...storedPaths].map((pathFromRoot) => path.resolve(rootPath, pathFromRoot)));
    const departed = projectKnowledgeStore.listProjectKnowledgeSourceUris(this.db, projectKey, 'code_file')
      .filter((source) => !storedUris.has(source.sourceUri));
    // The symbols still there after that belong to files whose row mining has given another kind: the row stays, they go.
    const departedPaths = listProjectCodeSymbolPaths(this.db, projectKey)
      .filter((pathFromRoot) => !storedPaths.has(pathFromRoot));

    let removedFiles = 0;
    await this.runInSlices([
      ...departed.map((source) => () => {
        removedFiles += projectKnowledgeStore.deleteProjectKnowledgeSource(this.db, source.id, 'code_file');
      }),
      ...departedPaths.map((pathFromRoot) => () => replaceProjectCodeSymbolsForFile(this.db, projectKey, pathFromRoot, [])),
      () => {
        // Read once the lock is held: a refresh can wait a long time for it.
        const readyAt = Date.now();
        upsertProjectCodeIndexStatus(this.db, {
          projectKey,
          workspaceHash: workspace.workspaceHash,
          status: 'ready',
          fileCount: storedPaths.size,
          symbolCount,
          syncStartedAt: null,
          lastIndexedAt: workspace.lastIndexedAt,
          lastSyncedAt: readyAt,
          updatedAt: readyAt,
          error: null,
          metadata: {
            snapshotVersion: PROJECT_CODE_INDEX_SNAPSHOT_VERSION,
            skippedSymbols: Math.max(0, workspaceSymbolCount - symbolCount),
          },
        });
      },
    ], (write) => write());
    // The restore live check reads this line to see that a refresh removed files, and when it ended (LT-1415).
    logger.info('Project code index refresh finished', { projectKey, removedFiles, tookMs: Date.now() - now });
    return getProjectCodeIndexStatus(this.db, projectKey);
  }

  /** Runs `step` for every item, in transactions of about SYNC_SLICE_MS with the event loop free to run between them. */
  private async runInSlices<T>(items: readonly T[], step: (item: T) => void): Promise<void> {
    let next = 0;
    while (next < items.length) {
      await writeWhenUnlocked(this.db, () => {
        const sliceEndsAt = performance.now() + SYNC_SLICE_MS;
        do {
          step(items[next]);
          next += 1;
        } while (next < items.length && performance.now() < sliceEndsAt);
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  private writeTerminalStatus(
    root: CodebaseMiningStatus,
    status: ProjectCodeIndexStatus['status'],
    error: string | undefined,
    metadata: Record<string, unknown>,
  ): Promise<ProjectCodeIndexStatus> {
    return writeWhenUnlocked(this.db, () => upsertProjectCodeIndexStatus(this.db, {
      projectKey: root.projectKey ?? root.normalizedPath,
      status,
      updatedAt: Date.now(),
      error: error ?? null,
      syncStartedAt: null,
      metadata,
    }));
  }

  private async preflight(rootPath: string): Promise<PreflightResult> {
    const ig = ignore().add(DEFAULT_IGNORES);
    try {
      const gitignore = await fs.readFile(path.join(rootPath, '.gitignore'), 'utf8');
      ig.add(gitignore);
    } catch {
      // Missing .gitignore is expected.
    }

    const result: PreflightResult = { fileCount: 0, totalBytes: 0 };
    const stack = [rootPath];

    while (stack.length > 0) {
      const dirPath = stack.pop()!;
      const entries = await fs.readdir(dirPath, { withFileTypes: true });

      for (const entry of entries) {
        const absolutePath = path.join(dirPath, entry.name);
        const relativePath = toRelativePath(rootPath, absolutePath);
        const candidate = entry.isDirectory() ? `${relativePath}/` : relativePath;
        if (relativePath && ig.ignores(candidate)) {
          continue;
        }

        if (entry.isDirectory()) {
          stack.push(absolutePath);
          continue;
        }

        if (!entry.isFile()) {
          continue;
        }

        const stat = await fs.stat(absolutePath);
        result.fileCount++;
        result.totalBytes += stat.size;

        if (result.fileCount > this.limits.maxFiles) {
          result.exceeded = 'files';
          return result;
        }
        if (result.totalBytes > this.limits.maxBytes) {
          result.exceeded = 'bytes';
          return result;
        }
      }
    }

    return result;
  }

  private normalizeProjectKey(projectKeyOrPath: string): string {
    const normalized = normalizeProjectMemoryKey(projectKeyOrPath);
    if (!normalized) {
      throw new Error('Project path is required');
    }
    return normalized;
  }

  private get db(): SqliteDriver {
    return this.deps.db ?? getRLMDatabase().getRawDb();
  }

  private get limits(): ProjectCodeIndexLimits {
    return {
      maxFiles: this.deps.limits?.maxFiles ?? PROJECT_CODE_INDEX_MAX_FILES,
      maxBytes: this.deps.limits?.maxBytes ?? PROJECT_CODE_INDEX_MAX_BYTES,
      maxSymbols: this.deps.limits?.maxSymbols ?? PROJECT_CODE_INDEX_MAX_SYMBOLS,
      timeoutMs: this.deps.limits?.timeoutMs ?? PROJECT_CODE_INDEX_TIMEOUT_MS,
    };
  }
}

export function getProjectCodeIndexBridge(): ProjectCodeIndexBridge {
  return ProjectCodeIndexBridge.getInstance();
}

function toRelativePath(rootPath: string, absolutePath: string): string {
  return path.relative(rootPath, absolutePath).split(path.sep).join('/');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let settled = false;
  let timer: NodeJS.Timeout;

  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      promise.catch(() => {});
      reject(new Error('Project code index timed out'));
    }, timeoutMs);

    promise.then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
