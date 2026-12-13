import { describe, expect, it } from 'vitest';
import {
  canRunLinearTickets,
  isLinearRunSession,
  linearRunProviderRefusal,
  linearRunSessionMark,
  mayHoldLinearTicketText,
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

describe('mayHoldLinearTicketText', () => {
  it('is true for a session marked as working on a ticket, and false for an ordinary session', () => {
    expect(mayHoldLinearTicketText({ linearRunSession: true })).toBe(true);
    expect(mayHoldLinearTicketText({})).toBe(false);
    expect(mayHoldLinearTicketText(undefined)).toBe(false);
  });

  it('is true for a Set aside agent with no ticket-free record, such as one saved before the record existed', () => {
    expect(mayHoldLinearTicketText({ planQueueSetAsideFolder: '/repo' })).toBe(true);
    expect(mayHoldLinearTicketText({ planQueueSetAsideFolder: '/repo', planQueueSetAsideTicketFree: false })).toBe(true);
  });

  it('is false for a Set aside agent recorded as ticket-free, which is still a Linear run session', () => {
    const agent = { planQueueSetAsideFolder: '/repo', planQueueSetAsideTicketFree: true };
    expect(mayHoldLinearTicketText(agent)).toBe(false);
    expect(isLinearRunSession(agent)).toBe(true);
  });

  it('is true when a session carries both the ticket-free record and the explicit ticket mark', () => {
    expect(mayHoldLinearTicketText({ planQueueSetAsideFolder: '/repo', planQueueSetAsideTicketFree: true, linearRunSession: true })).toBe(true);
  });

  it('ignores a ticket-free record on a session that is no Set aside agent', () => {
    expect(mayHoldLinearTicketText({ planQueueSetAsideTicketFree: true })).toBe(false);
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
  it.each(['claude', 'codex', 'opencode', 'grok', 'copilot'])('allows %s', (provider) => {
    expect(canRunLinearTickets(provider)).toBe(true);
  });

  it.each(['antigravity', 'cursor'])('refuses %s', (provider) => {
    expect(canRunLinearTickets(provider)).toBe(false);
  });
});

describe('linearRunProviderRefusal', () => {
  it('names one provider and says "its sessions"', () => {
    expect(linearRunProviderRefusal(['Cursor'])).toBe(
      "Cursor can't be used for Linear tickets: Harness can't take Linear's tools away from its sessions.",
    );
  });

  it('joins two with "and" and says "their sessions"', () => {
    expect(linearRunProviderRefusal(['Antigravity', 'Cursor'])).toBe(
      "Antigravity and Cursor can't be used for Linear tickets: Harness can't take Linear's tools away from their sessions.",
    );
  });

  it('joins three with commas and a final "and"', () => {
    expect(linearRunProviderRefusal(['Copilot', 'Cursor', 'Antigravity'])).toBe(
      "Copilot, Cursor and Antigravity can't be used for Linear tickets: Harness can't take Linear's tools away from their sessions.",
    );
  });
});
