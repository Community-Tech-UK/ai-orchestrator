/**
 * Main builds the ended loop runs from the loop store and the renderer words the
 * rows it shows, so these pin the behaviour both depend on.
 */
import { describe, expect, it } from 'vitest';

import {
  sinceLastLookedLoopText,
  summariseAwayCards,
  type AwayRunCard,
} from './away-recap-summary';

function card(over: Partial<AwayRunCard> & { runId: string }): AwayRunCard {
  return {
    chatId: 'chat-1',
    goal: 'A goal',
    outcome: 'finished',
    status: 'completed',
    iterations: 1,
    durationMs: 100,
    costCents: 10,
    outstandingCount: 0,
    endReason: null,
    ...over,
  };
}

describe('sinceLastLookedLoopText', () => {
  it.each([
    ['finished', 'Loop finished: Tidy the desk'],
    ['stopped-short', 'Loop stopped short: Tidy the desk'],
    ['needs-you', 'Loop needs you: Tidy the desk'],
  ] as const)('words a %s run', (outcome, text) => {
    expect(sinceLastLookedLoopText(card({ runId: 'a', outcome, goal: 'Tidy the desk' }))).toBe(text);
  });
});

describe('summariseAwayCards', () => {
  it('returns null for an empty set rather than a "0 loop runs ended" sentence', () => {
    expect(summariseAwayCards([])).toBeNull();
  });

  it('orders by how much each run wants a person, then by duration', () => {
    const recap = summariseAwayCards([
      card({ runId: 'a', outcome: 'finished' }),
      card({ runId: 'b', outcome: 'needs-you' }),
      card({ runId: 'c', outcome: 'stopped-short' }),
    ]);
    expect(recap?.cards.map((c) => c.runId)).toEqual(['b', 'c', 'a']);
  });

  it('leads the headline with what needs a person', () => {
    const recap = summariseAwayCards([
      card({ runId: 'a', outcome: 'finished' }),
      card({ runId: 'b', outcome: 'finished' }),
      card({ runId: 'c', outcome: 'needs-you' }),
    ]);
    expect(recap?.headline).toBe('3 loop runs ended: 1 needs you, 2 finished.');
  });

  it('does not mutate the caller’s array', () => {
    const input = [card({ runId: 'a', outcome: 'finished' }), card({ runId: 'b', outcome: 'needs-you' })];
    summariseAwayCards(input);
    expect(input.map((c) => c.runId)).toEqual(['a', 'b']);
  });

  it('totals cost across the cards', () => {
    expect(summariseAwayCards([
      card({ runId: 'a', costCents: 25 }),
      card({ runId: 'b', costCents: 5 }),
    ])?.totalCostCents).toBe(30);
  });
});
