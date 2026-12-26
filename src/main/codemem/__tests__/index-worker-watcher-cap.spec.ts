import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as DriverModule from '../../db/better-sqlite3-driver';
import type { SqliteDriver } from '../../db/sqlite-driver';
import { CasStore } from '../cas-store';
import { CodeRetrievalService } from '../code-retrieval-service';
import { IndexWorkerGateway, type IndexWorkerProcessHandle } from '../index-worker-gateway';
import { workspaceHashForPath } from '../symbol-id';

/** The index worker with its real manager, watchers and database; only the thread transport is faked. */
describe('index worker watcher cap', () => {
  const port = Object.assign(new EventEmitter(), {
    postMessage: vi.fn((sent: unknown) => { port.emit('sent', sent); }),
  });
  let root: string;
  let store: CasStore;
  let retrieval: CodeRetrievalService;
  // Clear of the gateway's own request ids, which share the port.
  let nextId = 1_000_000;

  async function request(message: { type: string; workspacePath?: string }): Promise<void> {
    const id = ++nextId;
    port.emit('message', { ...message, id });
    await vi.waitFor(() => {
      expect(port.postMessage.mock.calls.map(([sent]) => (sent as { id?: number }).id)).toContain(id);
    }, { timeout: 10_000 });
  }

  const warm = (workspacePath: string) => request({ type: 'warm-workspace', workspacePath });
  const indexed = (workspacePath: string) =>
    store.listManifestEntries(workspaceHashForPath(workspacePath)).map((entry) => entry.pathFromRoot).sort();

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'codemem-watcher-cap-'));
    vi.stubEnv('AIO_CODEMEM_PERIODIC_SCAN_INTERVAL_MS', '0');
    vi.doMock('node:worker_threads', () => ({
      default: { parentPort: port, isMainThread: false, workerData: { userDataPath: root } },
      parentPort: port,
      isMainThread: false,
      workerData: { userDataPath: root },
    }));
    // The test database lives in one connection, so read through the worker's own.
    const actual = await vi.importActual<typeof DriverModule>('../../db/better-sqlite3-driver');
    let db: SqliteDriver | undefined;
    vi.doMock('../../db/better-sqlite3-driver', () => ({
      defaultDriverFactory: (dbPath: string) => (db = actual.defaultDriverFactory(dbPath)),
    }));
    await import('../index-worker-main');
    store = new CasStore(db!);

    // The app's own gateway in front of the same worker, for the search path.
    const gateway = new IndexWorkerGateway({
      userDataPath: root,
      workerFactory: () => ({
        on: (event: string, listener: (sent: unknown) => void) => {
          if (event === 'message') port.on('sent', listener);
        },
        postMessage: (message: unknown) => { port.emit('message', message); },
        terminate: async () => 0,
      }) as unknown as IndexWorkerProcessHandle,
    });
    await gateway.start();
    retrieval = new CodeRetrievalService({ indexWorkerGateway: gateway, runFallbackSearch: async () => [] });
  });

  afterAll(async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as typeof process.exit);
    await request({ type: 'shutdown' });
    await new Promise((resolve) => setImmediate(resolve));
    exit.mockRestore();
    vi.doUnmock('node:worker_threads');
    vi.doUnmock('../../db/better-sqlite3-driver');
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  async function makeWorkspace(name: string): Promise<string> {
    const workspacePath = path.join(root, name);
    await mkdir(path.join(workspacePath, 'src'), { recursive: true });
    await writeFile(path.join(workspacePath, 'src', 'first.ts'), 'export const first = 1;\n');
    return workspacePath;
  }

  it('follows a folder again when it is warmed after its watcher was dropped', async () => {
    const folders = await Promise.all(['a', 'b', 'c', 'd'].map(makeWorkspace));
    for (const folder of folders) await warm(folder);

    const [dropped] = folders as [string];
    await writeFile(path.join(dropped, 'src', 'added.ts'), 'export const added = 2;\n');
    await rm(path.join(dropped, 'src', 'first.ts'));
    await writeFile(path.join(dropped, 'src', 'second.ts'), 'export const second = 3;\n');

    await warm(dropped);

    await vi.waitFor(() => expect(indexed(dropped)).toEqual(['src/added.ts', 'src/second.ts']), { timeout: 10_000 });

    // It is watched again, not only reconciled once.
    await writeFile(path.join(dropped, 'src', 'later.ts'), 'export const later = 4;\n');
    await vi.waitFor(() => expect(indexed(dropped)).toContain('src/later.ts'), { timeout: 10_000 });
  });

  it('follows a folder again after a code search in it finds its watcher dropped', async () => {
    const folders = await Promise.all(['e', 'f', 'g', 'h'].map(makeWorkspace));
    for (const folder of folders) await warm(folder);
    const [dropped] = folders as [string];
    await writeFile(path.join(dropped, 'src', 'added.ts'), 'export const added = 2;\n');

    await retrieval.search({ workspacePath: dropped, query: 'added' });

    await vi.waitFor(() => expect(indexed(dropped)).toContain('src/added.ts'), { timeout: 10_000 });
    await writeFile(path.join(dropped, 'src', 'later.ts'), 'export const later = 4;\n');
    await vi.waitFor(() => expect(indexed(dropped)).toContain('src/later.ts'), { timeout: 10_000 });
  });

  it('does not index a removed worktree again when a search in it overlaps the removal', async () => {
    const retired = await makeWorkspace('retired');
    await warm(retired);
    // Worktree clean-up deletes the folder, then asks the worker to drop its index.
    await rm(retired, { recursive: true, force: true });

    const searching = retrieval.search({ workspacePath: retired, query: 'first' });
    const removing = request({ type: 'remove-workspace-index', workspacePath: retired });
    await Promise.all([searching, removing]);
    // Queued behind any re-warm the search asked for, so that has finished too.
    await warm(await makeWorkspace('after-retired'));

    const workspaceHash = workspaceHashForPath(retired);
    expect(store.getWorkspaceRootByPath(retired)).toBeNull();
    expect(store.getIndexStatus(workspaceHash)).toBeNull();
  });
});
