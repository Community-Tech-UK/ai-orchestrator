import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { normaliseSinceLastLookedLine, SinceLastLookedStore } from './since-last-looked-store';

const DAY = 24 * 3_600_000;
const NOW = 100 * DAY;

let db: SqliteDriver;
let store: SinceLastLookedStore;
beforeAll(() => initSqliteWasm());
beforeEach(() => {
  db = createSqliteWasmDatabase(':memory:');
  runLoopMigrations(db);
  store = new SinceLastLookedStore(db);
});
afterEach(() => db.close());

const line = (key: string, at = NOW) => ({ key, text: `Text for ${key}`, at });
const keys = (since: number) => store.linesSince(since).map(row => row.key);

describe('the time James last looked', () => {
  it('starts a day before the first read and keeps that answer', () => {
    expect(store.lookedAt(NOW)).toBe(NOW - DAY);
    expect(store.lookedAt(NOW + 5 * DAY)).toBe(NOW - DAY);
  });

  it('only moves forward', () => {
    store.markLooked(NOW);
    store.markLooked(NOW - 1000);
    expect(store.lookedAt(NOW + DAY)).toBe(NOW);
    store.markLooked(NOW + 1000);
    expect(store.lookedAt(NOW + DAY)).toBe(NOW + 1000);
  });
});

describe('added lines', () => {
  it('replaces by key, and the replacement shows again after a look', () => {
    store.addLine({ key: 'learning', text: 'First', at: NOW, route: '/settings' }, NOW);
    store.markLooked(NOW + 10);
    expect(keys(NOW + 10)).toEqual([]);
    store.addLine({ key: 'learning', text: 'Second', at: NOW + 20 }, NOW + 20);
    expect(store.linesSince(NOW + 10)).toEqual([{ key: 'learning', text: 'Second', at: NOW + 20 }]);
  });

  it('shows a line added after the look even when the thing happened before it', () => {
    store.addLine(line('late', NOW - 5 * DAY), NOW + 1);
    expect(keys(NOW)).toEqual(['late']);
  });

  it('hides a line added exactly at the look', () => {
    store.addLine(line('seen'), NOW);
    expect(keys(NOW)).toEqual([]);
  });

  it('deletes lines added more than 14 days ago, whenever they happened', () => {
    store.addLine(line('old', NOW + 14 * DAY), NOW - 14 * DAY - 1);
    store.addLine(line('kept', NOW - 90 * DAY), NOW - 14 * DAY);
    store.addLine(line('new'), NOW);
    expect(keys(0)).toEqual(['new', 'kept']);
  });

  it('gives at most 50, by the time of the thing, newest first', () => {
    for (let index = 0; index < 55; index += 1) store.addLine(line(`line-${index}`, NOW - index), NOW + index);
    const shown = keys(0);
    expect(shown).toHaveLength(50);
    expect(shown.slice(0, 2)).toEqual(['line-0', 'line-1']);
    expect(shown.at(-1)).toBe('line-49');
  });

  it('fills in Open for a link with no words, and gives no words without a link', () => {
    store.addLine({ ...line('plain'), at: 3 }, NOW);
    store.addLine({ ...line('linked'), at: 2, route: '/plan-queue' }, NOW);
    store.addLine({ ...line('named'), at: 1, route: '/plan-queue', linkLabel: 'See the job' }, NOW);
    expect(store.linesSince(0)).toEqual([
      { key: 'plain', text: 'Text for plain', at: 3 },
      { key: 'linked', text: 'Text for linked', at: 2, route: '/plan-queue', linkLabel: 'Open' },
      { key: 'named', text: 'Text for named', at: 1, route: '/plan-queue', linkLabel: 'See the job' },
    ]);
  });
});

describe('normaliseSinceLastLookedLine', () => {
  const keep = (input: unknown) => {
    const result = normaliseSinceLastLookedLine(input, NOW);
    if ('dropped' in result) throw new Error(result.dropped);
    return result.line;
  };
  const dropped = (input: unknown) => normaliseSinceLastLookedLine(input, NOW);
  const valid = { key: 'k', text: 'Something happened.' };

  it('trims a good line and takes the time of the call when none is given', () => {
    expect(keep({ key: '  k ', text: '  Something happened. ', linkLabel: ' See ', route: '/a', extra: 1 }))
      .toEqual({ key: 'k', text: 'Something happened.', at: NOW, route: '/a', linkLabel: 'See' });
  });

  it.each([null, undefined, 'line', 7])('drops %s as not an object', input => {
    expect(dropped(input)).toEqual({ dropped: 'the line is not an object' });
  });

  it('drops an empty or over-long key', () => {
    expect(dropped({ ...valid, key: '   ' })).toEqual({ dropped: 'key is empty' });
    expect(dropped({ text: 'x' })).toEqual({ dropped: 'key is empty' });
    expect(dropped({ ...valid, key: 'k'.repeat(201) })).toEqual({ dropped: 'key is longer than 200 characters' });
    expect(keep({ ...valid, key: ` ${'k'.repeat(200)} ` }).key).toHaveLength(200);
  });

  it('drops empty text and cuts long text to 200', () => {
    expect(dropped({ ...valid, text: ' ' })).toEqual({ dropped: 'text is empty' });
    expect(dropped({ key: 'k' })).toEqual({ dropped: 'text is empty' });
    expect(keep({ ...valid, text: 't'.repeat(250) }).text).toBe('t'.repeat(200));
  });

  it.each(['https://example.test/a', 'settings', '//example.test/a', '', null, 7])('drops the whole line for the route %s', route => {
    expect(dropped({ ...valid, route })).toEqual({ dropped: 'route must start with /' });
  });

  it('drops a route over 300 characters and keeps one of 300', () => {
    expect(dropped({ ...valid, route: `/${'r'.repeat(300)}` })).toEqual({ dropped: 'route is longer than 300 characters' });
    expect(keep({ ...valid, route: `/${'r'.repeat(299)}` }).route).toHaveLength(300);
  });

  it('cuts the link words to 30, and keeps none when empty or there is no route', () => {
    expect(keep({ ...valid, route: '/a', linkLabel: 'w'.repeat(40) }).linkLabel).toBe('w'.repeat(30));
    expect(keep({ ...valid, route: '/a', linkLabel: '  ' })).not.toHaveProperty('linkLabel');
    expect(keep({ ...valid, linkLabel: 'See' })).not.toHaveProperty('linkLabel');
  });

  it('keeps a past time and replaces one that is missing, in the future or not a number', () => {
    expect(keep({ ...valid, at: NOW - 5 }).at).toBe(NOW - 5);
    for (const at of [undefined, NOW + 1, Number.NaN, Number.NEGATIVE_INFINITY, '5']) {
      expect(keep({ ...valid, at }).at).toBe(NOW);
    }
  });
});
