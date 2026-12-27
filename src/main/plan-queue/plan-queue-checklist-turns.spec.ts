import { describe, expect, it } from 'vitest';
import { COMPUTER_REST_MS, ChecklistTurns } from './plan-queue-checklist-turns';

const pc = { nodeName: 'pc', platform: 'linux' as const, slots: 3 };
const mac = { nodeName: 'mac', platform: 'darwin' as const, slots: 3 };

describe('checklist turns for each computer', () => {
  it('takes three on the PC, one on the test Mac and one here, each counted on its own', () => {
    const turns = new ChecklistTurns();
    const starts = ['a', 'b', 'c'].map(id => {
      expect(turns.hasRoom(id, pc)).toBe(true);
      return turns.start(id, { kind: 'there', nodeName: 'pc' });
    });
    expect(turns.hasRoom('d', pc)).toBe(false);
    expect(turns.hasRoom('d', mac)).toBe(true);
    turns.take('d', { kind: 'there', nodeName: 'mac' });
    expect(turns.hasRoom('e', mac)).toBe(false);
    expect(turns.hasRoom('e')).toBe(true);
    turns.take('e', { kind: 'default' }); // the scripts choose, so it may well run here
    expect(turns.hasRoom('f')).toBe(false);
    expect([turns.size, turns.isElsewhere('a'), turns.isElsewhere('e')]).toEqual([5, true, false]);
    expect([turns.release('b', starts[1]), turns.release('b', starts[1])]).toEqual([true, false]);
    expect(turns.hasRoom('f', pc)).toBe(true);
  });

  it('never takes more than the computer has places for, and leaves out the turn a job already has', () => {
    const turns = new ChecklistTurns();
    turns.take('a', { kind: 'there', nodeName: 'pc' });
    expect(turns.hasRoom('b', { ...pc, slots: 1 })).toBe(false);
    expect(turns.hasRoom('a', { ...pc, slots: 1 })).toBe(true);
  });

  it('lets a start give back its own turn only, not one the job took by starting again', () => {
    const turns = new ChecklistTurns();
    const first = turns.start('a', { kind: 'there', nodeName: 'pc' });
    const second = turns.start('a', { kind: 'there', nodeName: 'mac' });
    expect([turns.release('a', first), turns.end('a', first)]).toEqual([false, false]);
    expect(turns.placement('a')).toEqual({ kind: 'there', nodeName: 'mac' });
    expect([turns.end('a', second), turns.has('a')]).toEqual([true, false]);
    turns.start('a', { kind: 'here' });
    turns.start('a'); // nothing to run this time
    expect(turns.has('a')).toBe(false);
  });

  it('leaves a computer alone for a while after it could not run a checklist, and only that one', () => {
    let now = 1_000;
    const turns = new ChecklistTurns(() => now);
    turns.start('sent', { kind: 'there', nodeName: 'pc' });
    turns.restComputerOf('sent', 'no-place');
    turns.start('sent', { kind: 'here' });
    turns.restComputerOf('sent', 'fault'); // this Mac never rests
    turns.start('sent');
    expect([turns.hasRoom('a', pc), turns.hasRoom('a', mac), turns.hasRoom('a')]).toEqual([false, true, true]);
    now += COMPUTER_REST_MS['no-place'];
    expect(turns.hasRoom('a', pc)).toBe(true);
    turns.start('sent', { kind: 'there', nodeName: 'pc' });
    turns.restComputerOf('sent', 'fault');
    now += COMPUTER_REST_MS['no-place'];
    expect(turns.hasRoom('a', pc)).toBe(false);
    now += COMPUTER_REST_MS.fault;
    expect(turns.hasRoom('a', pc)).toBe(true);
  });
});
