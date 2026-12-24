import type { IpcRenderer } from 'electron';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../preload/generated/channels';
import { createSinceLastLookedDomain } from '../../../preload/domains/since-last-looked.preload';
import type { NeedsYouMirrorEntry } from '../../../shared/types/since-last-looked.types';
import type { SqliteDriver } from '../../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../../orchestration/loop-schema';
import { PlanQueueStore } from '../../plan-queue/plan-queue-store';
import { _resetSinceLastLookedForTesting, addSinceLastLookedLine } from '../../since-last-looked';
import { _resetNeedsYouMirrorForTesting, getNeedsYouMirror } from '../../since-last-looked/needs-you-mirror';
import type { WindowManager } from '../../window-manager';
import { registerSinceLastLookedHandlers } from './since-last-looked-handlers';

type Handler = (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code?: string } }>;

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, unknown>(),
  getDb: vi.fn(),
  queue: vi.fn(),
}));
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: unknown) => mocks.handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
vi.mock('../../orchestration/loop-store-service', () => ({
  getLoopStoreService: () => ({ getDb: mocks.getDb, store: { listRuns: () => [] } }),
}));
vi.mock('../../plan-queue/plan-queue-bootstrap', () => ({ getPlanQueueStoreIfInitialized: mocks.queue }));

/** The real preload functions, calling straight into the registered handlers. */
const api = createSinceLastLookedDomain({
  invoke: (channel: string, payload?: unknown) => (mocks.handlers.get(channel) as Handler)({ sender }, payload),
} as unknown as IpcRenderer, IPC_CHANNELS);

const entry: NeedsYouMirrorEntry = {
  key: 'sidechat:a', source: 'sidechat', kind: 'answer', title: 'Side chat', detail: 'Waiting', instanceId: 'a',
  sessionIds: ['a', 'b'], since: 5,
};

let db: SqliteDriver;
let mainWindow: object | null;
/** The window a call comes from. */
let sender: object | null;
beforeAll(() => initSqliteWasm());
beforeEach(() => {
  _resetSinceLastLookedForTesting();
  _resetNeedsYouMirrorForTesting();
  mocks.handlers.clear();
  db = createSqliteWasmDatabase(':memory:');
  runLoopMigrations(db);
  mocks.getDb.mockReset().mockReturnValue(db);
  mocks.queue.mockReset().mockReturnValue(new PlanQueueStore(db));
  mainWindow = {};
  sender = mainWindow;
  registerSinceLastLookedHandlers({
    windowManager: { getMainWindow: () => mainWindow } as unknown as WindowManager,
    ensureTrustedSender: (event) => (event.sender as unknown) === mainWindow
      ? null
      : { success: false, error: { code: 'IPC_TRUST_FAILED', message: 'Untrusted sender', timestamp: 0 } },
  });
});
afterEach(() => db.close());

async function summary(): Promise<{ since: number; now: number; lines: { key: string }[] }> {
  const response = await api.sinceLastLookedGet();
  expect(response.success).toBe(true);
  return response.data as { since: number; now: number; lines: { key: string }[] };
}

describe('since-last-looked handlers', () => {
  it('returns the summary main builds from its records', async () => {
    addSinceLastLookedLine({ key: 'learning', text: 'Harness learned one thing.' });
    expect(await summary()).toMatchObject({ finished: { total: 0, jobs: [] }, lines: [{ key: 'learning' }], loops: [] });
  });

  it('moves the looked time on mark', async () => {
    addSinceLastLookedLine({ key: 'learning', text: 'Harness learned one thing.' });
    const first = await summary();
    expect(await api.sinceLastLookedMark(first.now)).toEqual({ success: true });
    const second = await summary();
    expect(second.since).toBe(first.now);
  });

  it('refuses a bad mark and leaves the time alone', async () => {
    const before = (await summary()).since;
    for (const at of [0, -1, 1.5, Number.NaN, '5' as unknown as number]) {
      expect((await api.sinceLastLookedMark(at)).success).toBe(false);
    }
    expect((await summary()).since).toBe(before);
  });

  it('answers a read with a failure, not an empty summary, while the Plan Queue has not started', async () => {
    mocks.queue.mockReturnValue(null);
    expect(await api.sinceLastLookedGet()).toMatchObject({ success: false, error: { code: 'since-last-looked:get_FAILED' } });
  });

  it('says a mark was not saved while the loop database is not open', async () => {
    mocks.getDb.mockReturnValue(null);
    expect(await api.sinceLastLookedMark(10)).toMatchObject({ success: false, error: { code: 'since-last-looked:mark_FAILED' } });
  });

  it('hands a good list to the mirror', async () => {
    expect(await api.sinceLastLookedSetNeedsYou([entry])).toEqual({ success: true });
    expect(getNeedsYouMirror()).toEqual({ count: 1, entries: [entry] });
  });

  it('refuses a list from a window that has been replaced, until the new one sends its own', async () => {
    mainWindow = {};
    expect(await api.sinceLastLookedSetNeedsYou([entry])).toMatchObject({ success: false, error: { code: 'IPC_TRUST_FAILED' } });
    expect(getNeedsYouMirror()).toBeNull();

    sender = mainWindow;
    expect(await api.sinceLastLookedSetNeedsYou([entry])).toEqual({ success: true });
    expect(getNeedsYouMirror()?.count).toBe(1);
  });

  it('refuses to read or mark for anything but the main window', async () => {
    const before = await summary();
    sender = {};
    expect(await api.sinceLastLookedGet()).toMatchObject({ success: false, error: { code: 'IPC_TRUST_FAILED' } });
    expect(await api.sinceLastLookedMark(before.now)).toMatchObject({ success: false, error: { code: 'IPC_TRUST_FAILED' } });
    sender = mainWindow;
    expect((await summary()).since).toBe(before.since);
  });

  it('accepts 200 entries and refuses 201, keeping the list it had', async () => {
    const list = (length: number) => Array.from({ length }, (_, index) => ({ ...entry, key: `k${index}` }));
    expect((await api.sinceLastLookedSetNeedsYou(list(200))).success).toBe(true);
    expect((await api.sinceLastLookedSetNeedsYou(list(201))).success).toBe(false);
    expect(getNeedsYouMirror()?.count).toBe(200);
  });

  it.each<[string, Partial<Record<keyof NeedsYouMirrorEntry, unknown>>]>([
    ['a key that is too long', { key: 'k'.repeat(501) }],
    ['a source that is too long', { source: 's'.repeat(501) }],
    ['an unknown kind', { kind: 'other' }],
    ['a title that is too long', { title: 't'.repeat(501) }],
    ['a detail that is too long', { detail: 'd'.repeat(2_001) }],
    ['a session id that is too long', { instanceId: 'i'.repeat(501) }],
    ['too many session ids', { sessionIds: Array.from({ length: 21 }, (_, index) => `s${index}`) }],
    ['one long id among the session ids', { sessionIds: ['s'.repeat(501)] }],
    ['no time', { since: undefined }],
  ])('refuses a list with %s', async (_name, change) => {
    const response = await api.sinceLastLookedSetNeedsYou([{ ...entry, ...change } as NeedsYouMirrorEntry]);
    expect(response.success).toBe(false);
    expect(getNeedsYouMirror()).toBeNull();
  });
});
