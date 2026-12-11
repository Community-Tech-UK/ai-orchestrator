import { describe, expect, it } from 'vitest';
import { sessionRowState } from './session-row-state';

const base = { needsYou: false, working: false, status: 'idle', unread: false } as const;

describe('sessionRowState', () => {
  it('gives each of the five states', () => {
    expect(sessionRowState({ ...base, needsYou: true, status: 'waiting_for_input' })).toBe('needs-you');
    expect(sessionRowState({ ...base, working: true, status: 'busy' })).toBe('working');
    expect(sessionRowState({ ...base, status: 'error', unread: true })).toBe('failed');
    expect(sessionRowState({ ...base, unread: true })).toBe('finished');
    expect(sessionRowState(base)).toBe('ready');
  });

  it('a session that needs you and is unread shows needs-you', () => {
    expect(sessionRowState({ ...base, needsYou: true, unread: true })).toBe('needs-you');
  });

  it('a session that needs you while working shows needs-you', () => {
    expect(sessionRowState({ ...base, needsYou: true, working: true, status: 'busy' })).toBe('needs-you');
  });

  it('a working unread session shows working', () => {
    expect(sessionRowState({ ...base, working: true, status: 'busy', unread: true })).toBe('working');
  });

  it('an unread session with status error shows failed, and ready once it has been read', () => {
    const errored = { ...base, status: 'error' } as const;
    expect(sessionRowState({ ...errored, unread: true })).toBe('failed');
    expect(sessionRowState({ ...errored, unread: false })).toBe('ready');
  });

  it('an unread idle session shows finished, then ready after it is opened', () => {
    expect(sessionRowState({ ...base, unread: true })).toBe('finished');
    expect(sessionRowState({ ...base, unread: false })).toBe('ready');
  });
});
