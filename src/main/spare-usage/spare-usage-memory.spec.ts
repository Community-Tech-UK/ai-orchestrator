import { describe, expect, it } from 'vitest';
import { FORCED_READING_INTERVAL_MS } from './spare-usage-constants';
import { SpareUsageMemory, accountKey } from './spare-usage-memory';
import { T0, MIN, reading } from './spare-usage-service.test-helpers';

describe('SpareUsageMemory readings', () => {
  it('takes the reading\'s own time as the read time', () => {
    const memory = new SpareUsageMemory();
    expect(memory.noteReading(reading('claude', 'acct-b', { takenAt: T0 - 20 * MIN }))).toBe(true);
    expect(memory.weeklyReadAt('claude', 'acct-b')).toBe(T0 - 20 * MIN);
  });

  it('ignores a header re-stamp, a failed reading and a reading no later than the last', () => {
    const memory = new SpareUsageMemory();
    memory.noteReading(reading('claude', 'acct-b', { takenAt: T0 - 20 * MIN }));
    expect(memory.noteReading(reading('claude', 'acct-b', { takenAt: T0, source: 'header' }))).toBe(false);
    expect(memory.noteReading(reading('claude', 'acct-b', { takenAt: T0, ok: false }))).toBe(false);
    expect(memory.noteReading(reading('claude', 'acct-b', { takenAt: T0 - 20 * MIN }))).toBe(false);
    expect(memory.noteReading(reading('claude', 'acct-b', { takenAt: T0 - 30 * MIN }))).toBe(false);
    expect(memory.weeklyReadAt('claude', 'acct-b')).toBe(T0 - 20 * MIN);
    expect(memory.noteReading(reading('claude', 'acct-b', { takenAt: T0 - 5 * MIN }))).toBe(true);
    expect(memory.weeklyReadAt('claude', 'acct-b')).toBe(T0 - 5 * MIN);
  });

  it('files a reading with no account id under the original sign-in, one per provider', () => {
    const memory = new SpareUsageMemory();
    memory.noteReading(reading('claude', null, { takenAt: T0 - 3 * MIN }));
    expect(memory.weeklyReadAt('claude', 'legacy')).toBe(T0 - 3 * MIN);
    expect(memory.weeklyReadAt('codex', 'legacy')).toBeNull();
    expect(memory.weeklyReadAt('claude', 'acct-b')).toBeNull();
  });
});

describe('SpareUsageMemory forced readings and use', () => {
  it('allows one forced reading per account in five minutes', () => {
    const memory = new SpareUsageMemory();
    expect(memory.forcedReadingDue('claude', 'legacy', T0)).toBe(true);
    memory.noteForcedReadingAsked('claude', 'legacy', T0);
    expect(memory.forcedReadingDue('claude', 'legacy', T0 + FORCED_READING_INTERVAL_MS - 1)).toBe(false);
    expect(memory.forcedReadingDue('claude', 'legacy', T0 + FORCED_READING_INTERVAL_MS)).toBe(true);
    expect(memory.forcedReadingDue('codex', 'legacy', T0)).toBe(true);
  });

  it('keeps the latest stamp of James\'s use per account', () => {
    const memory = new SpareUsageMemory();
    expect(memory.lastUse('claude', 'legacy')).toBeNull();
    memory.stampUse('claude', 'legacy', T0);
    memory.stampUse('claude', 'legacy', T0 - MIN);
    expect(memory.lastUse('claude', 'legacy')).toBe(T0);
    expect(memory.lastUse('codex', 'legacy')).toBeNull();
    expect(accountKey('claude', 'legacy')).not.toBe(accountKey('codex', 'legacy'));
  });
});
