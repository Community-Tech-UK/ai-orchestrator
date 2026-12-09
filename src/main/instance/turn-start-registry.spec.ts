import { afterEach, describe, expect, it } from 'vitest';
import { isAutomaticInstanceInput, type InstanceSendInputOptions } from './instance-input-cancellation';
import { _resetForTesting, noteTurnStart, peekTurnStart, removeTurnStart, takeTurnStart, turnStartLabel } from './turn-start-registry';

afterEach(() => { _resetForTesting(); });

describe('turnStartLabel', () => {
  it('is person for no options and for a watcher approval alone', () => {
    expect(turnStartLabel()).toBe('person');
    expect(turnStartLabel({})).toBe('person');
    expect(turnStartLabel({ watcherApproval: { question: 'Go ahead?' } })).toBe('person');
  });

  it('names each automatic start', () => {
    expect(turnStartLabel({ crossSessionSourceId: 'other' })).toBe('other-session');
    expect(turnStartLabel({ autoContinuation: true })).toBe('carry-on');
    expect(turnStartLabel({ automatedInput: true })).toBe('queued');
  });

  it('is the source name whenever internalSource is set, whatever else is set', () => {
    expect(turnStartLabel({ internalSource: 'waiting-check-in' })).toBe('waiting-check-in');
    expect(turnStartLabel({ internalSource: 'plan-queue', crossSessionSourceId: 'x', autoContinuation: true, automatedInput: true })).toBe('plan-queue');
  });

  it('is person for exactly the combinations that are not automatic', () => {
    for (let mask = 0; mask < 16; mask++) {
      const options: InstanceSendInputOptions = {
        ...(mask & 1 ? { internalSource: 'session-watcher' as const } : {}),
        ...(mask & 2 ? { crossSessionSourceId: 'other' } : {}),
        ...(mask & 4 ? { autoContinuation: true } : {}),
        ...(mask & 8 ? { automatedInput: true } : {}),
      };
      expect(turnStartLabel(options) === 'person', `options ${JSON.stringify(options)}`).toBe(!isAutomaticInstanceInput(options));
    }
  });
});

describe('the registry', () => {
  it('keeps the latest note per session and take removes it', () => {
    noteTurnStart('a', 'person');
    noteTurnStart('a', 'carry-on');
    noteTurnStart('b', 'queued');
    expect(peekTurnStart('a')).toBe('carry-on');
    expect(takeTurnStart('a')).toBe('carry-on');
    expect(takeTurnStart('a')).toBeUndefined();
    expect(peekTurnStart('b')).toBe('queued');
  });

  it('removeTurnStart drops one session only', () => {
    noteTurnStart('a', 'person');
    noteTurnStart('b', 'person');
    removeTurnStart('a');
    expect(peekTurnStart('a')).toBeUndefined();
    expect(peekTurnStart('b')).toBe('person');
  });
});
