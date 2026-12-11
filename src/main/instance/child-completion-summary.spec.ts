import { describe, expect, it } from 'vitest';
import { formatAllChildrenCompleted } from '../orchestration/all-children-completed-message';
import { ALL_CHILDREN_PROMPT_CHAR_CAP, capChildSummaries } from './child-completion-summary';

const result = (name: string, length: number, conclusions: string[] = []) => ({
  childId: `id-${name}`,
  name,
  summary: 'x'.repeat(length),
  success: true,
  conclusions,
});
/** The whole text the parent receives for these results: envelope, indentation and the report request included. */
const delivered = (shown: ReturnType<typeof result>[], moreStored: number, othersStillRunning = false) =>
  formatAllChildrenCompleted(shown, {
    ...(othersStillRunning ? { othersStillRunning: true } : {}),
    ...(moreStored > 0 ? { moreStored } : {}),
  }).length;

describe('the all-helpers-finished prompt', () => {
  it('says how to read stored findings only when a listed result has some (LT-1293)', () => {
    const hint = 'get_child_artifacts';
    expect(formatAllChildrenCompleted([result('a', 10)])).not.toContain(hint);
    const withFindings = formatAllChildrenCompleted([{ ...result('a', 10), artifactCount: 5 }]);
    expect(withFindings).toContain('"artifactCount": 5');
    expect(withFindings).toContain('{\\"action\\": \\"get_child_artifacts\\", \\"childId\\": \\"<childId>\\"}');
  });

  it('shows every result when they fit', () => {
    const results = [result('a', 100), result('b', 200)];
    expect(capChildSummaries(results)).toEqual({ shown: results, moreStored: 0 });
  });

  it('stops at the cap, keeps the order and says how many results stay in storage', () => {
    const results = Array.from({ length: 6 }, (_, n) => result(`child-${n}`, 2_000));
    const { shown, moreStored } = capChildSummaries(results);
    expect(shown.map(e => e.name)).toEqual(['child-0', 'child-1', 'child-2']);
    expect(moreStored).toBe(3);
    expect(delivered(shown, moreStored)).toBeLessThanOrEqual(ALL_CHILDREN_PROMPT_CHAR_CAP);
  });

  it('counts the message wrapper, not just the results', () => {
    // As a bare entry this result is under the cap (about 7,800 characters), but the message around it is not.
    const only = result('only', 7_700);
    expect(JSON.stringify(only).length).toBeLessThan(ALL_CHILDREN_PROMPT_CHAR_CAP);
    expect(delivered([only], 0, true)).toBeGreaterThan(ALL_CHILDREN_PROMPT_CHAR_CAP);
    const { shown, moreStored } = capChildSummaries([only], { othersStillRunning: true });
    expect(shown[0].summary).toContain('the full result is stored');
    expect(delivered(shown, moreStored, true)).toBeLessThanOrEqual(ALL_CHILDREN_PROMPT_CHAR_CAP);
  });

  it('cuts a single oversized result short so the whole message fits', () => {
    const { shown, moreStored } = capChildSummaries([result('big', 50_000), result('next', 10)]);
    expect(shown).toHaveLength(1);
    expect(shown[0].summary).toContain('the full result is stored');
    expect(delivered(shown, moreStored)).toBeLessThanOrEqual(ALL_CHILDREN_PROMPT_CHAR_CAP);
    expect(moreStored).toBe(1);
  });

  it('counts long conclusions toward the cap, not just the name and summary', () => {
    const results = Array.from({ length: 4 }, (_, n) => result(`child-${n}`, 100, ['y'.repeat(3_000)]));
    const { shown, moreStored } = capChildSummaries(results);
    expect(shown.map(e => e.name)).toEqual(['child-0', 'child-1']);
    expect(moreStored).toBe(2);
    expect(delivered(shown, moreStored)).toBeLessThanOrEqual(ALL_CHILDREN_PROMPT_CHAR_CAP);
  });

  it('cuts oversized conclusions of a single result so the whole message fits', () => {
    const big = result('big', 100, ['y'.repeat(30_000), 'z'.repeat(30_000)]);
    const { shown, moreStored } = capChildSummaries([big]);
    expect(shown).toHaveLength(1);
    expect(shown[0].conclusions.join('')).toContain('the full result is stored');
    expect(delivered(shown, moreStored)).toBeLessThanOrEqual(ALL_CHILDREN_PROMPT_CHAR_CAP);
  });

  it('still fits when the text needs JSON escaping', () => {
    const big = result('big', 20_000, ['"\n'.repeat(5_000)]);
    const { shown, moreStored } = capChildSummaries([big]);
    expect(delivered(shown, moreStored)).toBeLessThanOrEqual(ALL_CHILDREN_PROMPT_CHAR_CAP);
  });

  it('cuts a very long helper name so the whole message fits', () => {
    const longName = { ...result('n', 100), name: 'n'.repeat(9_000) };
    const { shown, moreStored } = capChildSummaries([longName, result('next', 10)]);
    expect(shown).toHaveLength(1);
    expect(shown[0].name.length).toBeLessThan(longName.name.length);
    expect(shown[0].name.startsWith('nnn')).toBe(true);
    expect(moreStored).toBe(1);
    expect(delivered(shown, moreStored)).toBeLessThanOrEqual(ALL_CHILDREN_PROMPT_CHAR_CAP);
  });

  it('still fits when a long name, summary and conclusions all need JSON escaping', () => {
    const big = { ...result('x', 0, ['"'.repeat(20_000)]), name: '\u0001'.repeat(9_000), summary: '\n'.repeat(20_000) };
    const { shown, moreStored } = capChildSummaries([big]);
    expect(delivered(shown, moreStored)).toBeLessThanOrEqual(ALL_CHILDREN_PROMPT_CHAR_CAP);
  });

  it('handles an empty list', () => {
    expect(capChildSummaries([])).toEqual({ shown: [], moreStored: 0 });
  });
});
