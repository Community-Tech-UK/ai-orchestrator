import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { migrate } from '../cas-schema';
import { CasStore } from '../cas-store';
import { CodeIndexManager } from '../code-index-manager';
import { workspaceHashForPath } from '../symbol-id';
import type { SqliteDriver } from '../../db/sqlite-driver';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';

const FIXTURE = resolve(__dirname, '../../../../test/fixtures/codemem-sample');

describe('CodeIndexManager (cold index)', () => {
  let db: SqliteDriver;
  let store: CasStore;
  let mgr: CodeIndexManager;

  beforeEach(() => {
    db = defaultDriverFactory(':memory:');
    migrate(db);
    store = new CasStore(db);
    mgr = new CodeIndexManager({ store });
  });

  afterEach(async () => {
    await mgr.stop();
    db.close();
  });

  it('coldIndex populates manifest entries for every non-ignored file', async () => {
    const result = await mgr.coldIndex(FIXTURE);
    const entries = store.listManifestEntries(result.workspaceHash);
    const paths = entries.map((entry) => entry.pathFromRoot).sort();

    expect(paths).toEqual([
      'scripts/build.py',
      'src/math.ts',
      'src/string-utils.ts',
    ]);
  });

  it('coldIndex writes a workspace_root row with non-null merkle_root_hash', async () => {
    const result = await mgr.coldIndex(FIXTURE);
    const root = store.getWorkspaceRoot(result.workspaceHash);

    expect(root).not.toBeNull();
    expect(root?.merkleRootHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('coldIndex persists workspace symbol rows', async () => {
    const result = await mgr.coldIndex(FIXTURE);
    const symbols = store.listWorkspaceSymbols(result.workspaceHash);

    expect(symbols.some((symbol) => symbol.name === 'add' && symbol.kind === 'function')).toBe(true);
    expect(symbols.some((symbol) => symbol.name === 'capitalize' && symbol.kind === 'function')).toBe(true);
    expect(symbols.some((symbol) => symbol.name === 'build' && symbol.kind === 'function')).toBe(true);
  });

  it('coldIndex is deterministic for the same fixture', async () => {
    const result = await mgr.coldIndex(FIXTURE);
    const firstRootHash = store.getWorkspaceRoot(result.workspaceHash)?.merkleRootHash;

    const db2 = defaultDriverFactory(':memory:');
    migrate(db2);
    const store2 = new CasStore(db2);
    const mgr2 = new CodeIndexManager({ store: store2 });

    const result2 = await mgr2.coldIndex(FIXTURE);
    const secondRootHash = store2.getWorkspaceRoot(result2.workspaceHash)?.merkleRootHash;

    expect(firstRootHash).toBe(secondRootHash);

    await mgr2.stop();
    db2.close();
  });

  it('coldIndex respects .gitignore', async () => {
    const result = await mgr.coldIndex(FIXTURE);
    const entries = store.listManifestEntries(result.workspaceHash);

    expect(entries.find((entry) => entry.pathFromRoot.startsWith('node_modules/'))).toBeUndefined();
  });

  it('coldIndex follows nested ignore files, and reconcile drops files that become ignored', async () => {
    const workDir = join(tmpdir(), `codemem-git-ignore-${Date.now()}-${Math.random()}`);
    await mkdir(join(workDir, 'apps/web/dist-xa'), { recursive: true });
    await mkdir(join(workDir, 'apps/web/src'), { recursive: true });
    await mkdir(join(workDir, 'runner-copy'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: workDir, stdio: 'ignore' });
    await writeFile(join(workDir, 'apps/web/.gitignore'), '/dist-xa\n');
    await writeFile(join(workDir, 'apps/web/dist-xa/main.js'), 'export function built(): number { return 1; }\n');
    await writeFile(join(workDir, 'apps/web/src/app.ts'), 'export function app(): number { return 2; }\n');
    await writeFile(join(workDir, 'runner-copy/copy.ts'), 'export function copy(): number { return 3; }\n');

    try {
      const result = await mgr.coldIndex(workDir);
      const pathsAfterCold = store.listManifestEntries(result.workspaceHash).map((entry) => entry.pathFromRoot).sort();
      expect(pathsAfterCold).toEqual(['apps/web/src/app.ts', 'runner-copy/copy.ts']);

      await writeFile(join(workDir, '.git/info/exclude'), 'runner-copy/\n');
      // A fresh manager, so the rules are read again rather than reused from the cold index.
      const reconcileMgr = new CodeIndexManager({ store });
      const reconciled = await reconcileMgr.reconcileIndex(workDir);
      await reconcileMgr.stop();

      expect(reconciled.removedFiles).toBe(1);
      const paths = store.listManifestEntries(result.workspaceHash).map((entry) => entry.pathFromRoot);
      expect(paths).toEqual(['apps/web/src/app.ts']);
      expect(store.listWorkspaceSymbols(result.workspaceHash).some((symbol) => symbol.name === 'copy')).toBe(false);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('drops an indexed file on its next change once git ignores it', async () => {
    const workDir = join(tmpdir(), `codemem-git-ignore-change-${Date.now()}-${Math.random()}`);
    await mkdir(join(workDir, 'out-of-tree'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: workDir, stdio: 'ignore' });
    const builtFile = join(workDir, 'out-of-tree/built.ts');
    await writeFile(builtFile, 'export function built(): number { return 1; }\n');

    try {
      const result = await mgr.coldIndex(workDir);
      expect(store.hasManifestEntry(result.workspaceHash, 'out-of-tree/built.ts')).toBe(true);

      await writeFile(join(workDir, '.git/info/exclude'), 'out-of-tree/\n');
      // A fresh manager, so the rules are read again rather than reused from the cold index.
      const changeMgr = new CodeIndexManager({ store });
      await changeMgr.onFileChange(builtFile, result.workspaceHash);
      await changeMgr.stop();

      expect(store.hasManifestEntry(result.workspaceHash, 'out-of-tree/built.ts')).toBe(false);
      expect(store.listWorkspaceSymbols(result.workspaceHash).some((symbol) => symbol.name === 'built')).toBe(false);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('indexes nothing and drops nothing while git cannot list ignored paths (LT-1253)', async () => {
    const workDir = join(tmpdir(), `codemem-git-fails-${Date.now()}-${Math.random()}`);
    await mkdir(join(workDir, 'apps/web/dist-xa'), { recursive: true });
    await mkdir(join(workDir, 'apps/web/src'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: workDir, stdio: 'ignore' });
    await writeFile(join(workDir, 'apps/web/.gitignore'), '/dist-xa\n');
    await writeFile(join(workDir, 'apps/web/dist-xa/main.js'), 'export function built(): number { return 1; }\n');
    await writeFile(join(workDir, 'apps/web/src/app.ts'), 'export function app(): number { return 2; }\n');

    try {
      const result = await mgr.coldIndex(workDir);
      const indexedPaths = (): string[] =>
        store.listManifestEntries(result.workspaceHash).map((entry) => entry.pathFromRoot).sort();
      expect(indexedPaths()).toEqual(['apps/web/src/app.ts']);

      // Damaging the git index makes `git ls-files` fail, as a timeout on a loaded Mac does.
      await writeFile(join(workDir, '.git/index'), 'not an index');
      const failingMgr = new CodeIndexManager({ store });
      const reported: { workspacePath: string; error: string }[] = [];
      failingMgr.on('code-index:ignore-rules-failed', (event) => reported.push(event));
      try {
        await expect(failingMgr.reconcileIndex(workDir)).rejects.toThrow(/Could not read git ignore rules/);
        await expect(failingMgr.coldIndex(workDir)).rejects.toThrow(/Could not read git ignore rules/);
        expect(store.getIndexStatus(result.workspaceHash)).toEqual(
          expect.objectContaining({ state: 'failed', errorMessage: expect.stringContaining('git ignore rules') }),
        );

        // A change event must neither throw (the watcher calls it from a timer) nor index an ignored file.
        await failingMgr.onFileChange(join(workDir, 'apps/web/dist-xa/main.js'), result.workspaceHash);

        // One report for the whole outage, naming the workspace and git's own error.
        expect(reported).toEqual([
          { workspacePath: workDir, error: expect.stringContaining('Could not read git ignore rules') },
        ]);
      } finally {
        await failingMgr.stop();
      }

      expect(indexedPaths()).toEqual(['apps/web/src/app.ts']);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('coldIndex ignores archive backup files', async () => {
    const workDir = join(tmpdir(), `codemem-archive-skip-${Date.now()}-${Math.random()}`);
    await mkdir(join(workDir, 'src'), { recursive: true });
    await mkdir(join(workDir, 'server-backups'), { recursive: true });
    await writeFile(
      join(workDir, 'src/plugin.ts'),
      'export function loadPlugin(): string { return "loaded"; }\n',
    );
    await writeFile(join(workDir, 'server-backups/world.tar.gz'), 'archive bytes');

    try {
      const result = await mgr.coldIndex(workDir);
      const paths = store
        .listManifestEntries(result.workspaceHash)
        .map((entry) => entry.pathFromRoot)
        .sort();

      expect(paths).toEqual(['src/plugin.ts']);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('coldIndex skips oversized files without failing the workspace', async () => {
    const workDir = join(tmpdir(), `codemem-large-skip-${Date.now()}-${Math.random()}`);
    await mkdir(join(workDir, 'src'), { recursive: true });
    await writeFile(
      join(workDir, 'src/plugin.ts'),
      'export function loadPlugin(): string { return "loaded"; }\n',
    );
    const oversizedPath = join(workDir, 'src/huge-generated.ts');
    await writeFile(oversizedPath, '');
    await truncate(oversizedPath, 2_200_000_000);

    try {
      const result = await mgr.coldIndex(workDir);
      const paths = store
        .listManifestEntries(result.workspaceHash)
        .map((entry) => entry.pathFromRoot)
        .sort();
      const status = store.getIndexStatus(result.workspaceHash);

      expect(paths).toEqual(['src/plugin.ts']);
      expect(status?.state).toBe('complete');
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('coldIndex writes searchable workspace chunk rows', async () => {
    const workDir = join(tmpdir(), `codemem-search-${Date.now()}-${Math.random()}`);
    await mkdir(join(workDir, 'src'), { recursive: true });
    await writeFile(
      join(workDir, 'src/auth.ts'),
      [
        'export function issueSessionToken(userId: string): string {',
        '  return `session:${userId}`;',
        '}',
        '',
      ].join('\n'),
    );

    try {
      await mgr.coldIndex(workDir);
      const root = store.getWorkspaceRootByPath(workDir);
      expect(root).not.toBeNull();
      const hits = store.searchWorkspaceChunks(root!.workspaceHash, 'issue session token', 5);
      expect(hits[0]).toEqual(expect.objectContaining({
        pathFromRoot: 'src/auth.ts',
        name: 'issueSessionToken',
      }));
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('coldIndex records cancelled status when cancellation is requested between files', async () => {
    const workDir = join(tmpdir(), `codemem-cancel-${Date.now()}-${Math.random()}`);
    await mkdir(join(workDir, 'src'), { recursive: true });
    for (let index = 0; index < 25; index++) {
      await writeFile(
        join(workDir, 'src', `file-${index}.ts`),
        `export function uniqueSourceToken${index}(): number { return ${index}; }\n`,
      );
    }

    try {
      const workspaceHash = workspaceHashForPath(workDir);
      let requested = false;
      mgr.on('index:progress', (status: { processedFiles: number; totalFiles: number }) => {
        if (!requested && status.totalFiles > 0 && status.processedFiles > 0) {
          requested = true;
          store.requestCancel(workspaceHash);
        }
      });

      await mgr.coldIndex(workDir);
      const status = store.getIndexStatus(workspaceHash);
      expect(status?.state).toBe('cancelled');
      expect(status?.processedFiles).toBeLessThan(status?.totalFiles ?? 0);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('coldIndex stops scanning when cancellation is requested during discovery', async () => {
    const workDir = join(tmpdir(), `codemem-scan-cancel-${Date.now()}-${Math.random()}`);
    await mkdir(join(workDir, 'src'), { recursive: true });
    await writeFile(
      join(workDir, 'src', 'entry.ts'),
      'export function entry(): string { return "entry"; }\n',
    );

    const workspaceHash = workspaceHashForPath(workDir);

    try {
      mgr.on('index:progress', (status: { state: string; phase: string }) => {
        if (status.state === 'running' && status.phase === 'scanning') {
          store.requestCancel(workspaceHash);
        }
      });

      await mgr.coldIndex(workDir);

      const status = store.getIndexStatus(workspaceHash);
      expect(status?.state).toBe('cancelled');
      expect(status?.totalFiles).toBe(0);
      expect(status?.processedFiles).toBe(0);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});

describe('CodeIndexManager (incremental)', () => {
  let db: SqliteDriver;
  let store: CasStore;
  let mgr: CodeIndexManager;
  let workDir: string;

  beforeEach(async () => {
    db = defaultDriverFactory(':memory:');
    migrate(db);
    store = new CasStore(db);
    mgr = new CodeIndexManager({
      store,
      debounceMs: 30,
      maxNativeWatchFiles: 0,
      pollingIntervalMs: 1_000,
    });
    workDir = join(tmpdir(), `codemem-incr-${Date.now()}-${Math.random()}`);
    await mkdir(join(workDir, 'src'), { recursive: true });
    await copyFile(join(FIXTURE, 'src/math.ts'), join(workDir, 'src/math.ts'));
  });

  afterEach(async () => {
    await mgr.stop();
    await rm(workDir, { recursive: true, force: true });
    db.close();
  });

  it('onFileChange re-indexes only the changed file', async () => {
    const result = await mgr.coldIndex(workDir);
    const rootBefore = store.getWorkspaceRoot(result.workspaceHash)?.merkleRootHash;

    await writeFile(
      join(workDir, 'src/math.ts'),
      'export function add(a: number, b: number): number { return a + b + 1; }\n',
    );

    await mgr.onFileChange(join(workDir, 'src/math.ts'), result.workspaceHash);

    const rootAfter = store.getWorkspaceRoot(result.workspaceHash)?.merkleRootHash;
    const entry = store
      .listManifestEntries(result.workspaceHash)
      .find((candidate) => candidate.pathFromRoot === 'src/math.ts');

    expect(rootAfter).not.toBe(rootBefore);
    expect(entry).toBeDefined();
  });

  it('onFileChange refreshes workspace symbol rows for the edited file', async () => {
    const result = await mgr.coldIndex(workDir);

    await writeFile(
      join(workDir, 'src/math.ts'),
      [
        'export function sum(a: number, b: number): number {',
        '  return a + b;',
        '}',
        '',
      ].join('\n'),
    );

    await mgr.onFileChange(join(workDir, 'src/math.ts'), result.workspaceHash);

    const symbols = store
      .listWorkspaceSymbols(result.workspaceHash)
      .filter((symbol) => symbol.pathFromRoot === 'src/math.ts')
      .map((symbol) => symbol.name);

    expect(symbols).toContain('sum');
    expect(symbols).not.toContain('add');
  });

  it('onFileChange refreshes workspace chunk search rows for the edited file', async () => {
    await writeFile(
      join(workDir, 'src/auth.ts'),
      [
        'export function issueSessionToken(userId: string): string {',
        '  return `session:${userId}`;',
        '}',
        '',
      ].join('\n'),
    );
    const result = await mgr.coldIndex(workDir);

    await writeFile(
      join(workDir, 'src/auth.ts'),
      [
        'export function refreshSessionToken(userId: string): string {',
        '  return `refresh:${userId}`;',
        '}',
        '',
      ].join('\n'),
    );

    await mgr.onFileChange(join(workDir, 'src/auth.ts'), result.workspaceHash);

    expect(store.searchWorkspaceChunks(result.workspaceHash, 'issueSessionToken', 5)).toHaveLength(0);
    expect(store.searchWorkspaceChunks(result.workspaceHash, 'refresh session token', 5)[0]).toEqual(
      expect.objectContaining({ pathFromRoot: 'src/auth.ts' }),
    );
  });

  it('stores or removes a file whole: a failure part way leaves what was there (LT-1415)', async () => {
    db.exec(`CREATE TRIGGER fail_store BEFORE INSERT ON workspace_symbols BEGIN SELECT RAISE(ABORT, 'store failed'); END`);
    await expect(mgr.coldIndex(workDir)).rejects.toThrow('store failed');
    const workspaceHash = workspaceHashForPath(workDir);
    expect(store.listManifestEntries(workspaceHash)).toEqual([]);

    db.exec('DROP TRIGGER fail_store');
    await mgr.coldIndex(workDir);
    const stored = store.readFile(workspaceHash, 'src/math.ts');
    expect(stored?.symbols.length).toBeGreaterThan(0);

    db.exec(`CREATE TRIGGER fail_remove BEFORE DELETE ON workspace_symbols BEGIN SELECT RAISE(ABORT, 'remove failed'); END`);
    await rm(join(workDir, 'src/math.ts'));
    await expect(mgr.onFileChange(join(workDir, 'src/math.ts'), workspaceHash)).rejects.toThrow('remove failed');
    expect(store.readFile(workspaceHash, 'src/math.ts')).toEqual(stored);

    db.exec('DROP TRIGGER fail_remove');
    await mgr.onFileChange(join(workDir, 'src/math.ts'), workspaceHash);
    expect(store.readFile(workspaceHash, 'src/math.ts')).toBeNull();
  });

  it('onFileChange removes manifest and workspace chunk search rows for deleted files', async () => {
    await writeFile(
      join(workDir, 'src/auth.ts'),
      [
        'export function refreshSessionToken(userId: string): string {',
        '  return `refresh:${userId}`;',
        '}',
        '',
      ].join('\n'),
    );
    const result = await mgr.coldIndex(workDir);

    await rm(join(workDir, 'src/auth.ts'), { force: true });
    await rm(join(workDir, 'src/math.ts'), { force: true });

    await mgr.onFileChange(join(workDir, 'src/auth.ts'), result.workspaceHash);
    await mgr.onFileChange(join(workDir, 'src/math.ts'), result.workspaceHash);

    expect(store.listManifestEntries(result.workspaceHash)).toHaveLength(0);
    expect(store.searchWorkspaceChunks(result.workspaceHash, 'refresh session token', 5)).toHaveLength(0);
  });

  it('format-only change does not change merkle_root_hash', async () => {
    const result = await mgr.coldIndex(workDir);
    const rootBefore = store.getWorkspaceRoot(result.workspaceHash)?.merkleRootHash;

    await writeFile(
      join(workDir, 'src/math.ts'),
      [
        'export function add(a: number, b: number): number {',
        '  return a + b;',
        '}',
        '',
        'export function multiply(a: number, b: number): number {',
        '  return a * b;',
        '}',
        '',
      ].join('\n'),
    );

    await mgr.onFileChange(join(workDir, 'src/math.ts'), result.workspaceHash);

    const rootAfter = store.getWorkspaceRoot(result.workspaceHash)?.merkleRootHash;
    expect(rootAfter).toBe(rootBefore);
  });

  it('skips full Merkle recompute for oversized manifests during incremental updates', async () => {
    await writeFile(
      join(workDir, 'src/auth.ts'),
      'export function issueSessionToken(userId: string): string { return `session:${userId}`; }\n',
    );
    const largeManifestMgr = new CodeIndexManager({
      store,
      debounceMs: 30,
      maxIncrementalMerkleRecomputeManifestEntries: 1,
    });
    const result = await largeManifestMgr.coldIndex(workDir);
    const rootBefore = store.getWorkspaceRoot(result.workspaceHash)?.merkleRootHash;

    await writeFile(
      join(workDir, 'src/auth.ts'),
      'export function refreshSessionToken(userId: string): string { return `refresh:${userId}`; }\n',
    );

    await largeManifestMgr.onFileChange(join(workDir, 'src/auth.ts'), result.workspaceHash);

    expect(rootBefore).toMatch(/^[a-f0-9]{64}$/);
    expect(store.getWorkspaceRoot(result.workspaceHash)?.merkleRootHash).toBeNull();
    expect(store.searchWorkspaceChunks(result.workspaceHash, 'refresh session token', 5)[0]).toEqual(
      expect.objectContaining({ pathFromRoot: 'src/auth.ts' }),
    );

    await largeManifestMgr.stop();
  });

  it('reconcileIndex re-indexes files edited while no watcher was running', async () => {
    const result = await mgr.coldIndex(workDir);
    const filePath = join(workDir, 'src/math.ts');

    await writeFile(
      filePath,
      'export function subtract(a: number, b: number): number { return a - b; }\n',
    );
    // Force a distinct manifest mtime even on coarse filesystem clocks.
    const future = new Date(Date.now() + 5_000);
    await utimes(filePath, future, future);

    const reconcile = await mgr.reconcileIndex(workDir);

    const symbols = store
      .listWorkspaceSymbols(result.workspaceHash)
      .filter((symbol) => symbol.pathFromRoot === 'src/math.ts')
      .map((symbol) => symbol.name);
    expect(reconcile.changedFiles).toBe(1);
    expect(reconcile.removedFiles).toBe(0);
    expect(reconcile.cancelled).toBe(false);
    expect(symbols).toContain('subtract');
    expect(symbols).not.toContain('add');
  });

  it('reconcileIndex indexes new files and drops deleted ones', async () => {
    const result = await mgr.coldIndex(workDir);

    await writeFile(
      join(workDir, 'src/created-offline.ts'),
      'export function createdOffline(): number { return 1; }\n',
    );
    await rm(join(workDir, 'src/math.ts'), { force: true });

    const reconcile = await mgr.reconcileIndex(workDir);

    const paths = store
      .listManifestEntries(result.workspaceHash)
      .map((entry) => entry.pathFromRoot);
    expect(reconcile.changedFiles).toBe(1);
    expect(reconcile.removedFiles).toBe(1);
    expect(paths).toEqual(['src/created-offline.ts']);
  });

  it('reconcileIndex leaves a clean index untouched', async () => {
    const result = await mgr.coldIndex(workDir);
    const rootBefore = store.getWorkspaceRoot(result.workspaceHash)?.merkleRootHash;
    const events: string[] = [];
    mgr.on('code-index:changed', (event: { paths: string[] }) => {
      events.push(...event.paths);
    });

    const reconcile = await mgr.reconcileIndex(workDir);

    expect(reconcile.changedFiles).toBe(0);
    expect(reconcile.removedFiles).toBe(0);
    expect(events).toEqual([]);
    expect(store.getWorkspaceRoot(result.workspaceHash)?.merkleRootHash).toBe(rootBefore);
  });

  it('reconcileIndex aborts without touching the manifest when cancelled', async () => {
    const result = await mgr.coldIndex(workDir);
    await rm(join(workDir, 'src/math.ts'), { force: true });
    store.requestCancel(result.workspaceHash);

    const reconcile = await mgr.reconcileIndex(workDir);

    expect(reconcile.cancelled).toBe(true);
    expect(store.listManifestEntries(result.workspaceHash)).toHaveLength(1);
  });

  it('start watches the workspace and emits code-index:changed after edits', async () => {
    const result = await mgr.coldIndex(workDir);
    const seen: string[] = [];
    mgr.on('code-index:changed', (event: { workspaceHash: string; paths: string[] }) => {
      seen.push(...event.paths);
    });

    await mgr.start(workDir, result.workspaceHash);
    await writeFile(
      join(workDir, 'src/math.ts'),
      '// edited\nexport function add(a: number, b: number): number { return a + b + 2; }\n',
    );

    // Seeing and indexing the edit can take more than a few seconds beside a full test run.
    await vi.waitFor(() => {
      expect(seen).toContain('src/math.ts');
    }, { timeout: 10_000, interval: 25 });
  });
});
