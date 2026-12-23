import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { _resetSinceLastLookedForTesting, addSinceLastLookedLine, getSinceLastLookedStore } from './index';

const mocks = vi.hoisted(() => ({ warn: vi.fn(), getDb: vi.fn() }));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: mocks.warn, debug: vi.fn(), error: vi.fn() }) }));
vi.mock('../orchestration/loop-store-service', () => ({ getLoopStoreService: () => ({ getDb: mocks.getDb }) }));

let db: SqliteDriver;
let open: boolean;
beforeAll(() => initSqliteWasm());
beforeEach(() => {
  _resetSinceLastLookedForTesting();
  mocks.warn.mockReset();
  db = createSqliteWasmDatabase(':memory:');
  open = true;
  runLoopMigrations(db);
  mocks.getDb.mockReset().mockReturnValue(db);
});
afterEach(() => { if (open) db.close(); });

const good = { key: 'learning:2026-12-21', text: 'Harness learned one thing.' };
const warning = (key: string | undefined, reason: unknown) =>
  [['A line for "Since you last looked" was dropped', { key, reason }]];

describe('addSinceLastLookedLine', () => {
  it('stores a good line without a warning', () => {
    addSinceLastLookedLine(good);
    expect(getSinceLastLookedStore()!.linesSince(0)).toEqual([expect.objectContaining(good)]);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('drops a bad line with one warning naming the key and the reason', () => {
    expect(() => addSinceLastLookedLine({ key: 'k', text: '  ' })).not.toThrow();
    expect(mocks.warn.mock.calls).toEqual(warning('k', 'text is empty'));
    expect(getSinceLastLookedStore()!.linesSince(0)).toEqual([]);
  });

  it('drops a line while the loop database is not open, and keeps the next one once it is', () => {
    mocks.getDb.mockReturnValue(null);
    expect(getSinceLastLookedStore()).toBeNull();
    expect(() => addSinceLastLookedLine(good)).not.toThrow();
    expect(mocks.warn.mock.calls).toEqual(warning(good.key, 'the loop database is not open'));
    mocks.getDb.mockReturnValue(db);
    addSinceLastLookedLine(good);
    expect(getSinceLastLookedStore()!.linesSince(0)).toHaveLength(1);
    expect(mocks.warn).toHaveBeenCalledTimes(1);
  });

  it('drops a line for a closed database with one warning', () => {
    getSinceLastLookedStore();
    db.close();
    open = false;
    expect(() => addSinceLastLookedLine(good)).not.toThrow();
    expect(mocks.warn.mock.calls).toEqual(warning(good.key, expect.any(String)));
  });

  it('drops a line whose write fails with one warning', () => {
    db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON since_last_looked_lines BEGIN SELECT RAISE(ABORT, 'write refused'); END;`);
    expect(() => addSinceLastLookedLine(good)).not.toThrow();
    expect(mocks.warn.mock.calls).toEqual(warning(good.key, expect.stringContaining('write refused')));
  });

  it('drops a line whose key cannot be read with one warning', () => {
    const line = { get key(): string { throw new Error('key lookup failed'); }, text: good.text };
    expect(() => addSinceLastLookedLine(line)).not.toThrow();
    expect(mocks.warn.mock.calls).toEqual(warning(undefined, 'key lookup failed'));
  });

  const unreadable = Proxy.revocable({}, {});
  unreadable.revoke();

  it.each([
    ['an object with no way to be printed', Object.create(null) as unknown],
    ['an object whose toString throws', { toString: () => { throw new Error('no words'); } }],
    ['an error whose message cannot be read', Object.defineProperty(new Error(), 'message', { get: () => { throw new Error('no message'); } })],
    ['a value that refuses every look at it', unreadable.proxy],
  ])('drops a line with one warning when what was thrown is %s', (_name, thrown) => {
    const line = { get key(): string { throw thrown; }, text: good.text };
    expect(() => addSinceLastLookedLine(line)).not.toThrow();
    expect(mocks.warn.mock.calls).toEqual(warning(undefined, 'an error that cannot be read'));
  });

  it('gives the log no key that is not text, because printing it can throw', () => {
    const key = unreadable.proxy as unknown as string;
    expect(() => addSinceLastLookedLine({ key, text: good.text })).not.toThrow();
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(mocks.warn.mock.calls[0][1].key).toBeUndefined();
  });

  it('does not throw when the loop store cannot be opened at all', () => {
    mocks.getDb.mockImplementation(() => { throw new Error('cannot open'); });
    expect(() => addSinceLastLookedLine(good)).not.toThrow();
    expect(mocks.warn.mock.calls).toEqual(warning(good.key, 'cannot open'));
  });

  it('does not throw when something listening to the log fails on the warning', async () => {
    const { LogManager } = await vi.importActual<typeof import('../logging/logger')>('../logging/logger');
    const manager = new LogManager({ enableConsole: false, enableFile: false });
    const heard = vi.fn(() => { throw new Error('log listener failed'); });
    manager.on('log', heard);
    const real = manager.getLogger('SinceLastLooked');
    mocks.warn.mockImplementation((message: string, data: Record<string, unknown>) => real.warn(message, data));
    expect(() => addSinceLastLookedLine({ key: 'k', text: '  ' })).not.toThrow();
    mocks.getDb.mockReturnValue(null);
    expect(() => addSinceLastLookedLine(good)).not.toThrow();
    expect(mocks.warn.mock.calls).toEqual([...warning('k', 'text is empty'), ...warning(good.key, 'the loop database is not open')]);
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
