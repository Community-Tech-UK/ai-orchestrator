import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from './sqlite-driver';
import { useSqliteTemplate } from './sqlite-template.test-helpers';
import { writeWhenUnlocked } from './write-when-unlocked';

const locked = () => Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });

describe('writeWhenUnlocked', () => {
  const template = useSqliteTemplate((db) => db.exec('CREATE TABLE notes (body TEXT)'));
  let db: SqliteDriver;

  beforeEach(() => {
    db = template.open();
    db.pragma('busy_timeout = 4321');
  });
  afterEach(() => db.close());

  const add = (body: string) => db.prepare('INSERT INTO notes VALUES (?)').run(body).changes;
  const bodies = () => db.prepare('SELECT body FROM notes').all<{ body: string }>().map((row) => row.body);

  /** Makes `BEGIN IMMEDIATE` fail until `release` is called, and records how long SQLite was told to wait each time. */
  function holdLock(): { waits: unknown[]; release: () => void } {
    const exec = db.exec.bind(db);
    const waits: unknown[] = [];
    let held = true;
    vi.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sql === 'BEGIN IMMEDIATE') {
        waits.push(db.pragma('busy_timeout', { simple: true }));
        if (held) throw locked();
      }
      exec(sql);
    });
    return { waits, release: () => { held = false; } };
  }

  it('returns what the write returns and commits it', async () => {
    await expect(writeWhenUnlocked(db, () => add('a'))).resolves.toBe(1);
    db.exec('BEGIN'); // fails if a transaction were still open
    db.exec('ROLLBACK');
    expect(bodies()).toEqual(['a']);
  });

  it('lets other work run while the lock is held, and leaves the normal wait as it was', async () => {
    const { waits, release } = holdLock();
    // Only a free event loop can release the lock.
    setTimeout(release, 60);
    await writeWhenUnlocked(db, () => add('a'));
    expect(bodies()).toEqual(['a']);
    expect(waits.length).toBeGreaterThan(1);
    expect(new Set(waits)).toEqual(new Set([0]));
    expect(db.pragma('busy_timeout', { simple: true })).toBe(4321);
  });

  it('gives up with SQLite\'s own error, without writing', async () => {
    holdLock();
    const write = vi.fn();
    await expect(writeWhenUnlocked(db, write, 40)).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
    expect(write).not.toHaveBeenCalled();
    expect(db.pragma('busy_timeout', { simple: true })).toBe(4321);
  });

  it('undoes a failed write and does not retry any other error', async () => {
    await expect(writeWhenUnlocked(db, () => { add('a'); throw new Error('bad row'); })).rejects.toThrow('bad row');
    expect(bodies()).toEqual([]);

    const exec = vi.spyOn(db, 'exec').mockImplementation(() => { throw new Error('disk I/O error'); });
    await expect(writeWhenUnlocked(db, () => add('b'))).rejects.toThrow('disk I/O error');
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
