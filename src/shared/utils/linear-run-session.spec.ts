import { describe, expect, it } from 'vitest';
import {
  canRunLinearTickets,
  isLinearRunSession,
  linearRunProviderRefusal,
  linearRunSessionMark,
} from './linear-run-session';

describe('isLinearRunSession', () => {
  it('is true only when the entry is the boolean true', () => {
    expect(isLinearRunSession({ linearRunSession: true })).toBe(true);
    for (const value of [false, 'true', 1, null, undefined, {}]) {
      expect(isLinearRunSession({ linearRunSession: value })).toBe(false);
    }
    expect(isLinearRunSession({})).toBe(false);
    expect(isLinearRunSession(undefined)).toBe(false);
  });

  it('is true for every Set aside agent, by its folder marker alone', () => {
    expect(isLinearRunSession({ planQueueSetAsideFolder: '/repo' })).toBe(true);
    expect(isLinearRunSession({ planQueueSetAsideFolder: '' })).toBe(false);
  });
});

describe('linearRunSessionMark', () => {
  it('gives the entry that isLinearRunSession reads when marked, and nothing when not', () => {
    expect(linearRunSessionMark(true)).toEqual({ linearRunSession: true });
    expect(linearRunSessionMark(false)).toEqual({});
    expect(isLinearRunSession(linearRunSessionMark(true))).toBe(true);
    expect(isLinearRunSession(linearRunSessionMark(false))).toBe(false);
  });
});

describe('canRunLinearTickets', () => {
  it.each(['claude', 'codex', 'opencode', 'grok'])('allows %s', (provider) => {
    expect(canRunLinearTickets(provider)).toBe(true);
  });

  it.each(['gemini', 'antigravity', 'copilot', 'cursor'])('refuses %s', (provider) => {
    expect(canRunLinearTickets(provider)).toBe(false);
  });
});

describe('linearRunProviderRefusal', () => {
  it('names one provider and says "its sessions"', () => {
    expect(linearRunProviderRefusal(['Copilot'])).toBe(
      "Copilot can't be used for Linear tickets: Harness can't take Linear's tools away from its sessions.",
    );
  });

  it('joins two with "and" and says "their sessions"', () => {
    expect(linearRunProviderRefusal(['Copilot', 'Cursor'])).toBe(
      "Copilot and Cursor can't be used for Linear tickets: Harness can't take Linear's tools away from their sessions.",
    );
  });

  it('joins three with commas and a final "and"', () => {
    expect(linearRunProviderRefusal(['Copilot', 'Cursor', 'Antigravity'])).toBe(
      "Copilot, Cursor and Antigravity can't be used for Linear tickets: Harness can't take Linear's tools away from their sessions.",
    );
  });
});
