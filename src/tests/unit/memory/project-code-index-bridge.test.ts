import { mkdir, mkdtemp, realpath, rm, writeFile, unlink } from 'fs/promises';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type Database from 'better-sqlite3';
import type { SqliteDriver } from '../../../main/db/sqlite-driver';
import * as schema from '../../../main/persistence/rlm/rlm-schema';
import {
  PROJECT_CODE_INDEX_MAX_BYTES,
  PROJECT_CODE_INDEX_MAX_FILES,
  PROJECT_CODE_INDEX_MAX_SYMBOLS,
  PROJECT_CODE_INDEX_TIMEOUT_MS,
  ProjectCodeIndexBridge,
  type ProjectCodeIndexSource,
} from '../../../main/memory/project-code-index-bridge';
import type { CodebaseMiningStatus } from '../../../shared/types/knowledge-graph.types';
import type { WorkspaceManifestRow, WorkspaceSymbolRecord } from '../../../main/codemem/types';
import { listProjectKnowledgeSources } from '../../../main/persistence/rlm/rlm-project-knowledge';
import { getProjectCodeIndexStatus, listProjectCodeSymbols } from '../../../main/persistence/rlm/rlm-project-code-index';
import { useSqliteTemplate } from '../../../main/db/sqlite-template.test-helpers';

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('../../../main/logging/logger', () => ({ getLogger: () => ({ info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const FINISHED = 'Project code index refresh finished';

describe('ProjectCodeIndexBridge', () => {
  const rlmTemplate = useSqliteTemplate((db) => {
    db.pragma('foreign_keys = ON');
    schema.createTables(db);
    schema.createMigrationsTable(db);
    schema.runMigrations(db);
  });
  let db: SqliteDriver;
  let rawDb: Database.Database;
  let tempDirs: string[];

  beforeEach(() => {
    ProjectCodeIndexBridge._resetForTesting();
    vi.clearAllMocks();
    rawDb = rlmTemplate.open() as unknown as Database.Database;
    rawDb.pragma('foreign_keys = ON');
    db = rawDb as unknown as SqliteDriver;
    tempDirs = [];
  });

  afterEach(async () => {
    rawDb.close();
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('syncs manifest files and symbols into project memory', async () => {
    const rootPath = await createProject({ 'src/main.ts': 'export function bootstrap() {}' });
    const source = createSource({
      manifestEntries: [manifest('workspace-1', 'src/main.ts')],
      symbols: [symbol('workspace-1', 'symbol-1', 'src/main.ts', 'bootstrap')],
    });
    const bridge = createBridge(rootPath, source);

    const status = await bridge.refreshProject(rootPath);

    expect(status).toMatchObject({
      status: 'ready',
      workspaceHash: 'workspace-1',
      fileCount: 1,
      symbolCount: 1,
      metadata: { snapshotVersion: 1 },
    });
    expect(listProjectKnowledgeSources(db, rootPath)).toMatchObject([
      {
        sourceKind: 'code_file',
        sourceUri: join(rootPath, 'src/main.ts'),
        contentFingerprint: 'hash-src/main.ts',
      },
    ]);
    expect(listProjectCodeSymbols(db, rootPath)).toMatchObject([
      {
        targetKind: 'code_symbol',
        targetId: 'symbol-1',
        name: 'bootstrap',
        pathFromRoot: 'src/main.ts',
      },
    ]);
  });

  it('writes terminal statuses for disabled, paused, and excluded projects without indexing', async () => {
    const rootPath = await createProject();
    const disabled = createSource({ enabled: false });
    expect(await createBridge(rootPath, disabled).refreshProject(rootPath)).toMatchObject({
      status: 'disabled',
      metadata: { reason: 'codemem_disabled' },
    });
    expect(disabled.ensureWorkspace).not.toHaveBeenCalled();

    const pausedRoot = status(rootPath, { isPaused: true });
    const paused = createSource();
    expect(await createBridge(rootPath, paused, pausedRoot).refreshProject(rootPath)).toMatchObject({
      status: 'paused',
      metadata: { reason: 'project_paused' },
    });
    expect(paused.ensureWorkspace).not.toHaveBeenCalled();

    const excludedRoot = status(rootPath, { isExcluded: true });
    const excluded = createSource();
    expect(await createBridge(rootPath, excluded, excludedRoot).refreshProject(rootPath)).toMatchObject({
      status: 'excluded',
      metadata: { reason: 'project_excluded' },
    });
    expect(excluded.ensureWorkspace).not.toHaveBeenCalled();
  });

  it('deduplicates in-flight refreshes for the same project key', async () => {
    const rootPath = await createProject({ 'src/main.ts': 'export const x = 1;' });
    let resolveEnsure!: (value: { workspaceHash: string; lastIndexedAt: number | null }) => void;
    const source = createSource({
      ensureWorkspace: vi.fn<(rootPath: string) => Promise<{ workspaceHash: string; lastIndexedAt: number | null }>>(() => new Promise((resolve) => {
        resolveEnsure = resolve;
      })),
      manifestEntries: [manifest('workspace-1', 'src/main.ts')],
      symbols: [symbol('workspace-1', 'symbol-1', 'src/main.ts', 'x')],
    });
    const bridge = createBridge(rootPath, source);

    const first = bridge.refreshProject(rootPath, { automatic: true });
    const second = bridge.refreshProject(`${rootPath}/`, { automatic: false });
    await vi.waitFor(() => expect(source.ensureWorkspace).toHaveBeenCalled());
    resolveEnsure({ workspaceHash: 'workspace-1', lastIndexedAt: 5 });

    await Promise.all([first, second]);
    expect(source.ensureWorkspace).toHaveBeenCalledTimes(1);
  });

  it('fails before codemem when file or byte limits are exceeded', async () => {
    const rootPath = await createProject({
      'a.ts': 'a',
      'b.ts': 'b',
    });
    const fileLimited = createSource();
    const fileStatus = await createBridge(rootPath, fileLimited, undefined, { maxFiles: 1 }).refreshProject(rootPath);
    expect(fileStatus).toMatchObject({
      status: 'failed',
      metadata: { reason: 'limit_exceeded', limit: 'files' },
    });
    expect(fileLimited.ensureWorkspace).not.toHaveBeenCalled();

    const byteLimited = createSource();
    const byteStatus = await createBridge(rootPath, byteLimited, undefined, { maxBytes: 1 }).refreshProject(rootPath);
    expect(byteStatus).toMatchObject({
      status: 'failed',
      metadata: { reason: 'limit_exceeded', limit: 'bytes' },
    });
    expect(byteLimited.ensureWorkspace).not.toHaveBeenCalled();
  });

  it('allows up to 20,000 files by default and leaves the other three limits as they were', async () => {
    expect(PROJECT_CODE_INDEX_MAX_FILES).toBe(20_000);
    expect(PROJECT_CODE_INDEX_MAX_BYTES).toBe(250 * 1024 * 1024);
    expect(PROJECT_CODE_INDEX_MAX_SYMBOLS).toBe(100_000);
    expect(PROJECT_CODE_INDEX_TIMEOUT_MS).toBe(120_000);

    // 5,001 files was over the old default of 5,000; a bridge with no limits given must now take it.
    const files: Record<string, string> = {};
    for (let index = 0; index <= 5_000; index++) files[`src/f${index}.ts`] = '';
    const rootPath = await createProject(files);
    const source = createSource();
    const status = await createBridge(rootPath, source).refreshProject(rootPath);
    expect(status.status).toBe('ready');
    expect(source.ensureWorkspace).toHaveBeenCalled();
    // Writing and walking 5,001 files is real disk work; the 5 s default is too tight when the full suite loads the machine.
  }, 60_000);

  it('preserves prior rows on timeout, symbol-limit, and sync failures', async () => {
    const rootPath = await createProject({ 'src/main.ts': 'export function ok() {}' });
    const bridge = createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/main.ts')],
      symbols: [symbol('workspace-1', 'symbol-1', 'src/main.ts', 'ok')],
    }));
    await bridge.refreshProject(rootPath);

    const timeout = createBridge(rootPath, createSource({
      ensureWorkspace: vi.fn<(rootPath: string) => Promise<{ workspaceHash: string; lastIndexedAt: number | null }>>(() => new Promise(() => {})),
    }), undefined, { timeoutMs: 5 });
    expect(await timeout.refreshProject(rootPath)).toMatchObject({
      status: 'failed',
      metadata: { reason: 'timeout' },
    });
    expect(listProjectCodeSymbols(db, rootPath)).toHaveLength(1);

    const tooManySymbols = createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/main.ts')],
      symbols: [
        symbol('workspace-1', 'symbol-1', 'src/main.ts', 'ok'),
        symbol('workspace-1', 'symbol-2', 'src/main.ts', 'tooMany'),
      ],
    }), undefined, { maxSymbols: 1 });
    expect(await tooManySymbols.refreshProject(rootPath)).toMatchObject({
      status: 'failed',
      metadata: { reason: 'limit_exceeded', limit: 'symbols' },
    });
    expect(listProjectCodeSymbols(db, rootPath)).toHaveLength(1);

    const throwing = createBridge(rootPath, createSource({
      ensureWorkspace: vi.fn(async () => {
        throw new Error('codemem unavailable');
      }),
    }));
    expect(await throwing.refreshProject(rootPath)).toMatchObject({
      status: 'failed',
      error: 'codemem unavailable',
    });
    expect(listProjectCodeSymbols(db, rootPath)).toHaveLength(1);
  });

  it('prunes missing code_file sources and cascades their symbols on successful replay', async () => {
    const rootPath = await createProject({
      'src/a.ts': 'export function a() {}',
      'src/b.ts': 'export function b() {}',
    });
    const bridge = createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/a.ts'), manifest('workspace-1', 'src/b.ts')],
      symbols: [
        symbol('workspace-1', 'symbol-a', 'src/a.ts', 'a'),
        symbol('workspace-1', 'symbol-b', 'src/b.ts', 'b'),
      ],
    }));
    await bridge.refreshProject(rootPath);
    expect(listProjectCodeSymbols(db, rootPath)).toHaveLength(2);

    await unlink(join(rootPath, 'src/b.ts'));
    const replay = createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/a.ts')],
      symbols: [symbol('workspace-1', 'symbol-a', 'src/a.ts', 'a')],
    }));
    await replay.refreshProject(rootPath);

    expect(listProjectKnowledgeSources(db, rootPath)).toMatchObject([
      { sourceKind: 'code_file', sourceTitle: 'src/a.ts' },
    ]);
    expect(listProjectCodeSymbols(db, rootPath)).toMatchObject([
      { symbolId: 'symbol-a' },
    ]);
  });

  it('leaves the stored symbols of an unchanged file alone, and rewrites them when only a detail changed', async () => {
    const rootPath = await createProject();
    const refreshWith = (record: WorkspaceSymbolRecord) => createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/a.ts')],
      symbols: [record],
    })).refreshProject(rootPath);
    const original = symbol('workspace-1', 'symbol-a', 'src/a.ts', 'a');
    await refreshWith(original);
    db.prepare('UPDATE project_code_symbols SET created_at = 1, updated_at = 1').run();

    await refreshWith(original);
    expect(listProjectCodeSymbols(db, rootPath)).toMatchObject([{ createdAt: 1, updatedAt: 1 }]);

    await refreshWith({ ...original, startLine: 41, signature: 'a(changed)' });
    const [changed] = listProjectCodeSymbols(db, rootPath);
    expect(changed).toMatchObject({ startLine: 41, signature: 'a(changed)' });
    expect(changed.updatedAt).toBeGreaterThan(1);
  });

  it('drops the symbols of a file that left the project even when its row now belongs to another kind of source', async () => {
    const rootPath = await createProject();
    await createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'README.md')],
      symbols: [symbol('workspace-1', 'symbol-r', 'README.md', 'heading')],
    })).refreshProject(rootPath);
    // Codebase mining records the same file as a readme.
    db.prepare("UPDATE project_knowledge_sources SET source_kind = 'readme' WHERE project_key = ?").run(rootPath);

    await createBridge(rootPath, createSource()).refreshProject(rootPath);

    expect(listProjectCodeSymbols(db, rootPath)).toEqual([]);
    expect(listProjectKnowledgeSources(db, rootPath)).toMatchObject([{ sourceKind: 'readme' }]);
  });

  it('lets the app run between short steps of a refresh, both writing and deleting (LT-1415)', async () => {
    const paths = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const rootPath = await createProject();
    const events: string[] = [];
    let ticking = true;
    const tick = (): void => { events.push('app'); if (ticking) setImmediate(tick); };
    // Every look at the clock is 60 ms later, so each file fills a step of its own.
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 60));
    try {
      setImmediate(tick);
      await createBridge(rootPath, createSource({
        manifestEntries: paths.map((file) => manifest('workspace-1', file)),
        readFile: vi.fn((_hash: string, file: string) => {
          events.push(file);
          return { entry: manifest('workspace-1', file), symbols: [symbol('workspace-1', `symbol-${file}`, file, 'x')] };
        }),
      })).refreshProject(rootPath);
      const between = (from: string, to: string) => events.slice(events.indexOf(from) + 1, events.indexOf(to));
      expect(between('src/a.ts', 'src/b.ts')).toContain('app');
      expect(between('src/b.ts', 'src/c.ts')).toContain('app');

      const left: number[] = [];
      const countLeft = (): void => {
        left.push(listProjectKnowledgeSources(db, rootPath).length);
        if (ticking) setImmediate(countLeft);
      };
      setImmediate(countLeft);
      await createBridge(rootPath, createSource()).refreshProject(rootPath);
      expect(left).toEqual(expect.arrayContaining([2, 1]));
    } finally {
      ticking = false;
      now.mockRestore();
      // Let the last queued look finish before the database closes.
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(listProjectCodeSymbols(db, rootPath)).toEqual([]);
  });

  it('keeps each file whole and can be repeated when a refresh fails part way', async () => {
    const rootPath = await createProject();
    const entries = [manifest('workspace-1', 'src/a.ts'), manifest('workspace-1', 'src/b.ts')];
    const symbols = [symbol('workspace-1', 'symbol-a', 'src/a.ts', 'a'), symbol('workspace-1', 'symbol-b', 'src/b.ts', 'b')];
    await createBridge(rootPath, createSource({ manifestEntries: entries, symbols })).refreshProject(rootPath);

    const failing = createBridge(rootPath, createSource({
      manifestEntries: entries,
      readFile: vi.fn((_hash: string, file: string) => {
        if (file === 'src/b.ts') throw new Error('codemem unavailable');
        return { entry: manifest('workspace-1', file), symbols: symbols.filter((entry) => entry.pathFromRoot === file) };
      }),
    }));
    expect(await failing.refreshProject(rootPath)).toMatchObject({ status: 'failed', error: 'codemem unavailable' });
    expect(listProjectCodeSymbols(db, rootPath)).toHaveLength(2);

    const repaired = createBridge(rootPath, createSource({ manifestEntries: entries, symbols }));
    expect(await repaired.refreshProject(rootPath)).toMatchObject({ status: 'ready', symbolCount: 2 });
  });

  it('keeps the files that left the project when a refresh fails while writing the current ones', async () => {
    const rootPath = await createProject();
    const kept = symbol('workspace-1', 'symbol-a', 'src/a.ts', 'a');
    await createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/a.ts'), manifest('workspace-1', 'src/removed.ts')],
      symbols: [kept, symbol('workspace-1', 'symbol-removed', 'src/removed.ts', 'removed')],
    })).refreshProject(rootPath);

    db.exec(`CREATE TRIGGER fail_new BEFORE INSERT ON project_code_symbols WHEN NEW.symbol_id = 'symbol-new'
      BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
    const refresh = () => createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/a.ts'), manifest('workspace-1', 'src/new.ts')],
      symbols: [kept, symbol('workspace-1', 'symbol-new', 'src/new.ts', 'new')],
    })).refreshProject(rootPath);
    const storedSymbols = () => listProjectCodeSymbols(db, rootPath).map((entry) => entry.symbolId);
    const storedFiles = () => listProjectKnowledgeSources(db, rootPath).map((entry) => entry.sourceTitle).sort();

    expect(await refresh()).toMatchObject({ status: 'failed', error: expect.stringContaining('write failed') });
    expect(storedSymbols()).toEqual(['symbol-a', 'symbol-removed']);
    expect(storedFiles()).toEqual(expect.arrayContaining(['src/a.ts', 'src/removed.ts']));

    db.exec('DROP TRIGGER fail_new');
    expect(await refresh()).toMatchObject({ status: 'ready' });
    expect(storedSymbols()).toEqual(['symbol-a', 'symbol-new']);
    expect(storedFiles()).toEqual(['src/a.ts', 'src/new.ts']);
  });

  it('keeps the files that left the project when the step that removes them cannot record the refresh as ready', async () => {
    const rootPath = await createProject();
    const a = symbol('workspace-1', 'symbol-a', 'src/a.ts', 'a');
    const symbols = [a, symbol('workspace-1', 'symbol-b', 'src/b.ts', 'b'), symbol('workspace-1', 'symbol-kind', 'src/kind.ts', 'kind')];
    await createBridge(rootPath, createSource({
      manifestEntries: symbols.map(({ pathFromRoot }) => manifest('workspace-1', pathFromRoot)), symbols,
    })).refreshProject(rootPath);
    db.prepare(`UPDATE project_knowledge_sources SET source_kind = 'readme' WHERE source_title = 'src/kind.ts'`).run();

    db.exec(`CREATE TRIGGER fail_ready BEFORE UPDATE ON project_code_index_status WHEN NEW.status = 'ready'
      BEGIN SELECT RAISE(ABORT, 'ready rejected'); END`);
    const refresh = () => createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/a.ts')], symbols: [a],
    })).refreshProject(rootPath);
    const stored = () => ({
      files: listProjectKnowledgeSources(db, rootPath).map((entry) => entry.sourceTitle).sort(),
      symbols: listProjectCodeSymbols(db, rootPath).map((entry) => entry.symbolId),
    });

    // The clock stands still, so the removals and the ready status share one step however busy the computer is.
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      expect(await refresh()).toMatchObject({ status: 'failed', error: expect.stringContaining('ready rejected'), fileCount: 3, symbolCount: 3 });
    } finally {
      now.mockRestore();
    }
    expect(stored()).toEqual({ files: ['src/a.ts', 'src/b.ts', 'src/kind.ts'], symbols: ['symbol-a', 'symbol-b', 'symbol-kind'] });

    db.exec('DROP TRIGGER fail_ready');
    expect(await refresh()).toMatchObject({ status: 'ready', fileCount: 1, symbolCount: 1 });
    expect(stored()).toEqual({ files: ['src/a.ts', 'src/kind.ts'], symbols: ['symbol-a'] });
  });

  it('keeps a file that left the project whole when removing it fails', async () => {
    const rootPath = await createProject();
    const kept = symbol('workspace-1', 'symbol-a', 'src/a.ts', 'a');
    await createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/a.ts'), manifest('workspace-1', 'src/removed.ts')],
      symbols: [kept, symbol('workspace-1', 'symbol-removed', 'src/removed.ts', 'removed')],
    })).refreshProject(rootPath);

    db.exec(`CREATE TRIGGER fail_remove BEFORE DELETE ON project_knowledge_sources
      BEGIN SELECT RAISE(ABORT, 'delete failed'); END`);
    const refresh = () => createBridge(rootPath, createSource({
      manifestEntries: [manifest('workspace-1', 'src/a.ts')],
      symbols: [kept],
    })).refreshProject(rootPath);
    const stored = () => ({
      files: listProjectKnowledgeSources(db, rootPath).map((entry) => entry.sourceTitle).sort(),
      symbols: listProjectCodeSymbols(db, rootPath).map((entry) => entry.symbolId),
    });

    info.mockClear();
    expect(await refresh()).toMatchObject({ status: 'failed', error: expect.stringContaining('delete failed') });
    expect(stored()).toEqual({ files: ['src/a.ts', 'src/removed.ts'], symbols: ['symbol-a', 'symbol-removed'] });
    expect(info.mock.calls.filter(([message]) => message === FINISHED)).toEqual([]);

    db.exec('DROP TRIGGER fail_remove');
    expect(await refresh()).toMatchObject({ status: 'ready' });
    expect(stored()).toEqual({ files: ['src/a.ts'], symbols: ['symbol-a'] });
    expect(info.mock.calls.filter(([message]) => message === FINISHED)).toEqual([[FINISHED, { projectKey: rootPath, removedFiles: 1, tookMs: expect.any(Number) }]]);
  });

  it('says a refresh is ready, and logs that it finished, only once the last of many removals is saved (LT-1415)', async () => {
    // The status is kept under the real path, and a Mac's temporary folder is a link.
    const rootPath = await realpath(await createProject());
    const paths = Array.from({ length: 40 }, (_, index) => `src/gone-${index}.ts`);
    await createBridge(rootPath, createSource({
      manifestEntries: paths.map((file) => manifest('workspace-1', file)),
      symbols: paths.map((file) => symbol('workspace-1', `symbol-${file}`, file, 'gone')),
    })).refreshProject(rootPath);
    // Mining has given the last one another kind, so its row stays and only its symbols go, after every removed file.
    db.prepare(`UPDATE project_knowledge_sources SET source_kind = 'readme' WHERE source_title = 'src/gone-39.ts'`).run();

    const look = () => ({
      status: getProjectCodeIndexStatus(db, rootPath).status,
      files: listProjectKnowledgeSources(db, rootPath).filter((entry) => entry.sourceKind === 'code_file').length,
      symbols: listProjectCodeSymbols(db, rootPath).length,
    });
    // What another connection can see: the database after each commit. Each step of the refresh ends after one item.
    const saved: ReturnType<typeof look>[] = [];
    const atFinish: ReturnType<typeof look>[] = [];
    const exec = db.exec.bind(db);
    const commits = vi.spyOn(db, 'exec').mockImplementation((sql) => {
      const result = exec(sql);
      if (sql === 'COMMIT') saved.push(look());
      return result;
    });
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1_000));
    info.mockImplementation((message: string) => { if (message === FINISHED) atFinish.push(look()); });
    try {
      await createBridge(rootPath, createSource({ manifestEntries: [], symbols: [] })).refreshProject(rootPath);
    } finally {
      now.mockRestore();
      commits.mockRestore();
      info.mockReset();
    }
    expect(saved).toContainEqual({ status: 'indexing', files: 0, symbols: 1 });
    expect(saved.filter(({ status }) => status === 'ready')).toEqual([{ status: 'ready', files: 0, symbols: 0 }]);
    expect(atFinish).toEqual([{ status: 'ready', files: 0, symbols: 0 }]);
  });

  it.each([
    { changed: ['src/b.ts'], removedFiles: 1 },
    { changed: ['src/a.ts', 'src/b.ts'], removedFiles: 0 },
  ])('logs only the files it removed when mining gives $changed another kind after they were listed (LT-1415)', async ({ changed, removedFiles }) => {
    const rootPath = await realpath(await createProject());
    const paths = ['src/a.ts', 'src/b.ts'];
    await createBridge(rootPath, createSource({
      manifestEntries: paths.map((file) => manifest('workspace-1', file)),
      symbols: paths.map((file) => symbol('workspace-1', `symbol-${file}`, file, 'gone')),
    })).refreshProject(rootPath);

    // With no file to copy, the second wait for the write lock is the removals', which were listed just before it.
    const exec = db.exec.bind(db);
    let begins = 0;
    const lock = vi.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sql === 'BEGIN IMMEDIATE' && (begins += 1) === 2) {
        for (const file of changed) db.prepare(`UPDATE project_knowledge_sources SET source_kind = 'readme' WHERE source_title = ?`).run(file);
      }
      return exec(sql);
    });
    info.mockClear();
    try {
      expect(await createBridge(rootPath, createSource()).refreshProject(rootPath)).toMatchObject({ status: 'ready' });
    } finally {
      lock.mockRestore();
    }

    expect(listProjectKnowledgeSources(db, rootPath).map(({ sourceTitle, sourceKind }) => [sourceTitle, sourceKind]).sort())
      .toEqual(changed.map((file) => [file, 'readme']));
    expect(listProjectCodeSymbols(db, rootPath)).toEqual([]);
    expect(info.mock.calls.filter(([message]) => message === FINISHED)).toEqual([[FINISHED, { projectKey: rootPath, removedFiles, tookMs: expect.any(Number) }]]);
  });

  it('records when a refresh finished, not when it started', async () => {
    const rootPath = await createProject();
    let clock = 1_000;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const refreshed = await createBridge(rootPath, createSource({
        manifestEntries: [manifest('workspace-1', 'src/a.ts')],
        readFile: vi.fn((hash: string, file: string) => { clock = 61_000; return { entry: manifest(hash, file), symbols: [] }; }),
      })).refreshProject(rootPath);
      expect(refreshed).toMatchObject({ status: 'ready', lastSyncedAt: 61_000, updatedAt: 61_000 });
    } finally {
      now.mockRestore();
    }
  });

  it('stores what each file is when it is copied, not when the files were listed', async () => {
    const rootPath = await createProject();
    const listed = [manifest('workspace-1', 'src/changed.ts'), manifest('workspace-1', 'src/dropped.ts')];
    const old = listed.map(({ pathFromRoot }) => symbol('workspace-1', `old-${pathFromRoot}`, pathFromRoot, 'old'));
    await createBridge(rootPath, createSource({ manifestEntries: listed, symbols: old })).refreshProject(rootPath);

    // Between the two, the indexer has stored a new version of one file and removed the other.
    const refreshed = await createBridge(rootPath, createSource({
      manifestEntries: listed,
      readFile: vi.fn((hash: string, file: string) => (file === 'src/dropped.ts' ? null : {
        entry: { ...manifest(hash, file), contentHash: 'hash-new' },
        symbols: [symbol(hash, 'new', file, 'new')],
      })),
    })).refreshProject(rootPath);

    expect(refreshed).toMatchObject({ status: 'ready', fileCount: 1, symbolCount: 1 });
    expect(listProjectKnowledgeSources(db, rootPath)).toMatchObject([
      { sourceTitle: 'src/changed.ts', contentFingerprint: 'hash-new' },
    ]);
    expect(listProjectCodeSymbols(db, rootPath)).toMatchObject([{ symbolId: 'new' }]);
  });

  it('keeps to the symbol limit when a file gains symbols after they were counted', async () => {
    const rootPath = await createProject();
    const entries = ['src/a.ts', 'src/b.ts'].map((file) => manifest('workspace-1', file));
    const counted = entries.map(({ pathFromRoot }) => symbol('workspace-1', `old-${pathFromRoot}`, pathFromRoot, 'old'));
    await createBridge(rootPath, createSource({ manifestEntries: entries, symbols: counted })).refreshProject(rootPath);

    const refreshWith = (symbolsInB: number) => createBridge(rootPath, createSource({
      manifestEntries: entries,
      symbols: counted,
      readFile: vi.fn((hash: string, file: string) => ({
        entry: manifest(hash, file),
        symbols: Array.from({ length: file === 'src/b.ts' ? symbolsInB : 1 }, (_, i) => symbol(hash, `new-${file}-${i}`, file, 'new')),
      })),
    }), undefined, { maxSymbols: 2 }).refreshProject(rootPath);

    expect(await refreshWith(2)).toMatchObject({
      status: 'failed',
      error: 'Code index symbol count limit exceeded.',
      metadata: { reason: 'limit_exceeded', limit: 'symbols', workspaceHash: 'workspace-1', observedSymbols: 3 },
    });
    // The file that went over the limit keeps the version stored before.
    expect(listProjectCodeSymbols(db, rootPath).map((entry) => entry.symbolId)).toContain('old-src/b.ts');
    expect(listProjectCodeSymbols(db, rootPath)).toHaveLength(2);

    expect(await refreshWith(1)).toMatchObject({ status: 'ready', symbolCount: 2 });
  });

  function createBridge(
    rootPath: string,
    source: ProjectCodeIndexSource,
    root: CodebaseMiningStatus = status(rootPath),
    limits: { maxFiles?: number; maxBytes?: number; maxSymbols?: number; timeoutMs?: number } = {},
  ): ProjectCodeIndexBridge {
    return new ProjectCodeIndexBridge({
      registry: {
        ensureRootWhenUnlocked: vi.fn(async () => root),
        getRoot: vi.fn(() => root),
      },
      source,
      db,
      limits,
    });
  }

  function createSource(overrides: Partial<ProjectCodeIndexSource> & {
    enabled?: boolean;
    indexingEnabled?: boolean;
    manifestEntries?: WorkspaceManifestRow[];
    symbols?: WorkspaceSymbolRecord[];
  } = {}): ProjectCodeIndexSource & { ensureWorkspace: Mock<ProjectCodeIndexSource['ensureWorkspace']> } {
    const workspaceHash = overrides.manifestEntries?.[0]?.workspaceHash
      ?? overrides.symbols?.[0]?.workspaceHash
      ?? 'workspace-1';
    const ensureWorkspace = (overrides.ensureWorkspace
      ?? vi.fn(async () => ({ workspaceHash, lastIndexedAt: 5 }))) as Mock<ProjectCodeIndexSource['ensureWorkspace']>;
    return {
      isEnabled: vi.fn(() => overrides.enabled ?? true),
      isIndexingEnabled: vi.fn(() => overrides.indexingEnabled ?? true),
      ensureWorkspace,
      listManifestEntries: vi.fn(() => overrides.manifestEntries ?? []),
      countWorkspaceSymbols: vi.fn(() => (overrides.symbols ?? []).length),
      readFile: overrides.readFile ?? vi.fn((_hash: string, pathFromRoot: string) => {
        const entry = overrides.manifestEntries?.find((candidate) => candidate.pathFromRoot === pathFromRoot);
        return entry ? { entry, symbols: (overrides.symbols ?? []).filter((candidate) => candidate.pathFromRoot === pathFromRoot) } : null;
      }),
    };
  }

  async function createProject(files: Record<string, string> = {}): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'aio-code-index-'));
    tempDirs.push(dir);
    await Promise.all(Object.entries(files).map(async ([relativePath, content]) => {
      const absolutePath = join(dir, relativePath);
      await mkdir(dirname(absolutePath), { recursive: true });
      await writeFile(absolutePath, content);
    }));
    return dir;
  }

  function status(rootPath: string, overrides: Partial<CodebaseMiningStatus> = {}): CodebaseMiningStatus {
    return {
      normalizedPath: rootPath,
      rootPath,
      projectKey: rootPath,
      displayName: 'project',
      discoverySource: 'manual-browse',
      autoMine: true,
      isPaused: false,
      isExcluded: false,
      mined: true,
      status: 'completed',
      ...overrides,
    };
  }

  function manifest(workspaceHash: string, pathFromRoot: string): WorkspaceManifestRow {
    return {
      workspaceHash,
      pathFromRoot,
      contentHash: `hash-${pathFromRoot}`,
      merkleLeafHash: `leaf-${pathFromRoot}`,
      mtime: 1,
    };
  }

  function symbol(
    workspaceHash: string,
    symbolId: string,
    pathFromRoot: string,
    name: string,
  ): WorkspaceSymbolRecord {
    return {
      workspaceHash,
      symbolId,
      pathFromRoot,
      name,
      kind: 'function',
      containerName: null,
      startLine: 1,
      startCharacter: 0,
      endLine: 1,
      endCharacter: name.length,
      signature: null,
      docComment: null,
    };
  }
});
