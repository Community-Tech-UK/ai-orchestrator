import { chmodSync, linkSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIVE_TEST_STAND_IN_RECORD_FILE, liveTestStandInRecordIn } from './live-test-stand-in-record';

const MINE = 'livetest-stand-in--abc123';
let dir: string;
let outside: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aio-lt-record-'));
  outside = mkdtempSync(join(tmpdir(), 'aio-lt-record-outside-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const file = () => join(dir, LIVE_TEST_STAND_IN_RECORD_FILE);

describe('liveTestStandInRecordIn', () => {
  it('reads a missing record as no accounts, and reads back what it saved', () => {
    const record = liveTestStandInRecordIn(dir);
    expect(record.load()).toEqual([]);
    record.save([MINE]);
    expect(record.load()).toEqual([MINE]);
    record.save([]);
    expect(record.load()).toEqual([]);
    expect(readdirSync(dir)).toEqual([LIVE_TEST_STAND_IN_RECORD_FILE]);
  });

  it.each([
    ['not JSON', 'not json'],
    ['not a list', JSON.stringify({ ids: [MINE] })],
    ['an ID without the stand-in mark', JSON.stringify([MINE, 'legacy'])],
  ])('refuses a record that is %s', (_name, content) => {
    writeFileSync(file(), content, { mode: 0o600 });
    expect(() => liveTestStandInRecordIn(dir).load()).toThrow(/damaged/);
  });

  it('refuses a record that is a link or has a second name', () => {
    const elsewhere = join(outside, 'ids.json');
    writeFileSync(elsewhere, JSON.stringify([MINE]), { mode: 0o600 });
    symlinkSync(elsewhere, file());
    expect(() => liveTestStandInRecordIn(dir).load()).toThrow(/damaged/);
    rmSync(file());
    linkSync(elsewhere, file());
    expect(() => liveTestStandInRecordIn(dir).load()).toThrow(/damaged/);
  });

  it.skipIf(process.platform === 'win32')('refuses a record others may write', () => {
    writeFileSync(file(), JSON.stringify([MINE]), { mode: 0o600 });
    chmodSync(file(), 0o666);
    expect(() => liveTestStandInRecordIn(dir).load()).toThrow(/damaged/);
  });

  it('saving replaces a link at the record name instead of writing through it', () => {
    const elsewhere = join(outside, 'target.json');
    writeFileSync(elsewhere, 'untouched', { mode: 0o600 });
    symlinkSync(elsewhere, file());
    liveTestStandInRecordIn(dir).save([MINE]);
    expect(readFileSync(elsewhere, 'utf8')).toBe('untouched');
    expect(lstatSync(file()).isFile()).toBe(true);
    expect(liveTestStandInRecordIn(dir).load()).toEqual([MINE]);
  });
});
