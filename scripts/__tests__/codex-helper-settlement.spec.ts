import { describe, expect, it } from 'vitest';
import { settleCodexHelperTrial, type CodexSettlementInput } from '../codex-helper-trial-report.mjs';

const arm = (meanInputPerTurn: number | null, medianWallClockMs: number | null, meanCreditsMicrosPerTurn: number | null = null) => (
  { meanInputPerTurn, medianWallClockMs, meanCreditsMicrosPerTurn });

/** A complete, healthy report whose verdicts and figures each test overrides. */
function report(overrides: Partial<CodexSettlementInput> = {}): CodexSettlementInput {
  return {
    verdict: { harnessWork: 'off-justified', chats: 'cheaper-justified' },
    trialAgeDays: { chats: 36, harnessWork: 36 },
    unknownRollouts: { missing: 0, unreadable: 0 },
    policyRecords: { unparsableLines: 0 },
    unknownItems: [],
    offGraphBreaches: [],
    unknownChatThreads: [],
    loopDbReadable: true,
    planQueueArms: { off: { landedShare: 0.8 }, full: { landedShare: 0.85 } },
    chats: { cheaper: arm(80, 1000), full: arm(100, 1000) },
    units: { harnessWork: 'tokens', chats: 'tokens' },
    ...overrides,
  };
}
const withVerdict = (harnessWork: string, chats: string, rest: Partial<CodexSettlementInput> = {}) => report({ verdict: { harnessWork, chats }, ...rest });
const withShares = (off: number | null, full: number | null) => ({ planQueueArms: { off: { landedShare: off }, full: { landedShare: full } } });

describe('settleCodexHelperTrial: Harness work', () => {
  const settle = (data: CodexSettlementInput) => settleCodexHelperTrial(data).harnessWork;

  it('keeps helpers off when landing drops by exactly 10 points and turns them on at 10.1', () => {
    // 16 of 20 against 14 of 20 would be 10.000000000000009 without rounding.
    expect(settle(report(withShares(14 / 20, 16 / 20))).setting).toBe('off');
    expect(settle(report(withShares(0.7, 0.8))).setting).toBe('off');
    const over = settle(report(withShares(0.699, 0.8)));
    expect(over.setting).toBe('full');
    expect(over.landedDropPoints).toBeCloseTo(10.1, 6);
  });

  it('applies the same landing rule to each verdict that carries landing figures', () => {
    for (const verdict of ['off-justified', 'split', 'full-keeps-plan-queue']) {
      expect(settle(withVerdict(verdict, 'full-stays', withShares(0.5, 0.9))).setting).toBe('full');
      expect(settle(withVerdict(verdict, 'full-stays', withShares(0.9, 0.5))).setting).toBe('off');
    }
  });

  it('shows the report\'s own stricter verdict beside the result without letting it decide', () => {
    const result = settle(withVerdict('full-keeps-plan-queue', 'full-stays', withShares(0.8, 0.85)));
    expect(result.setting).toBe('off');
    expect(result.reportVerdict).toBe('full-keeps-plan-queue');
  });

  it('gives off when a landing share is unknown, and says so', () => {
    const result = settle(report(withShares(null, 0.8)));
    expect(result.setting).toBe('off');
    expect(result.missing).toEqual(['the share of queue jobs that landed on one side']);
  });

  it('waits for a short sample before 35 days and gives off at 35 days or more', () => {
    for (const verdict of ['pending', 'no-data']) {
      expect(settle(withVerdict(verdict, 'pending', { trialAgeDays: { chats: 20, harnessWork: 34.9 } })).setting).toBe('wait');
      expect(settle(withVerdict(verdict, 'pending', { trialAgeDays: { chats: 20, harnessWork: 35 } })).setting).toBe('off');
    }
    expect(settle(withVerdict('apply-defaults', 'apply-defaults', { trialAgeDays: { chats: 36, harnessWork: 36 } })).setting).toBe('off');
  });

  it.each([
    ['an unreadable rollout', { unknownRollouts: { missing: 0, unreadable: 2 } }, '2 Codex session records that could not be read'],
    ['a damaged policy record', { policyRecords: { unparsableLines: 1 } }, '1 damaged session-policy record'],
    ['an unknown queue job', { unknownItems: ['a'] }, '1 queue job whose cost could not be worked out'],
    ['an off-side helper', { offGraphBreaches: ['a', 'b'] }, '2 sessions on the helpers-off side that still started a helper'],
    ['an unreadable loop database', { loopDbReadable: false }, 'the queue database could not be read'],
  ] as Array<[string, Partial<CodexSettlementInput>, string]>)('gives off for %s, even before 35 days and even when landing fell', (_name, blocker, missing) => {
    for (const harnessWork of ['pending', 'off-justified', 'full-keeps-plan-queue']) {
      const result = settle({ ...withVerdict(harnessWork, 'pending', { trialAgeDays: { chats: 5, harnessWork: 5 }, ...withShares(0.3, 0.9) }), ...blocker });
      expect(result.setting).toBe('off');
      expect(result.missing).toEqual([missing]);
    }
  });

  it('does not treat empty lists as blockers', () => {
    const result = settle(report({ unknownItems: [], offGraphBreaches: [], unknownChatThreads: [] }));
    expect(result.missing).toEqual([]);
  });

  it('refuses a verdict it does not know instead of guessing', () => {
    expect(() => settle(withVerdict('mystery', 'pending'))).toThrow(/Unrecognised Harness-work verdict/);
  });
});

describe('settleCodexHelperTrial: chats', () => {
  const settle = (data: CodexSettlementInput) => settleCodexHelperTrial(data).chats;

  it('gives economy in 14 days when Cheaper saves enough and is quick enough', () => {
    const result = settle(report({ chats: { cheaper: arm(85, 1250), full: arm(100, 1000) } }));
    expect(result.setting).toBe('economy-in-14-days');
    expect(result.tokenDrop).toBeCloseTo(0.15, 9);
    expect(result.wallClockRatio).toBe(1.25);
  });

  it('gives full when the saving is under 15%, when it is over 1.25 times as slow, and for both', () => {
    expect(settle(report({ chats: { cheaper: arm(85.1, 1000), full: arm(100, 1000) } })).setting).toBe('full');
    expect(settle(report({ chats: { cheaper: arm(50, 1251), full: arm(100, 1000) } })).setting).toBe('full');
    const both = settle(withVerdict('pending', 'full-stays', { chats: { cheaper: arm(95, 2000), full: arm(100, 1000) } }));
    expect(both.setting).toBe('full');
    expect(both.reason).toContain('under the 15.0% needed and over the 1.25 times allowed');
  });

  it('uses credits when the report did', () => {
    const chats = { cheaper: arm(50, 1000, 90), full: arm(100, 1000, 100) };
    const credited = settle(report({ chats, units: { harnessWork: 'tokens', chats: 'credits' } }));
    expect(credited.setting).toBe('full');
    expect(credited.unit).toBe('credits');
    expect(settle(report({ chats })).setting).toBe('economy-in-14-days');
  });

  it('gives economy when any chat figure is unknown', () => {
    for (const chats of [{ cheaper: arm(null, 1000), full: arm(100, 1000) }, { cheaper: arm(80, null), full: arm(100, 1000) },
      { cheaper: arm(80, 1000), full: arm(100, null) }, { cheaper: arm(80, 1000), full: arm(0, 1000) }, { full: arm(100, 1000) }]) {
      const result = settle(report({ chats: chats as CodexSettlementInput['chats'] }));
      expect(result.setting).toBe('economy');
      expect(result.missing).toHaveLength(1);
    }
  });

  it('reads an economy-keyed arm the same as cheaper', () => {
    expect(settle(report({ chats: { economy: arm(80, 1000), full: arm(100, 1000) } })).setting).toBe('economy-in-14-days');
  });

  it('gives economy for apply-defaults at any age, even when the figures would fail either test', () => {
    for (const days of [12, 35, 60]) {
      const slowAndDear = { cheaper: arm(99, 5000), full: arm(100, 1000) };
      const result = settle(withVerdict('pending', 'apply-defaults', { chats: slowAndDear, trialAgeDays: { chats: days, harnessWork: 36 } }));
      expect(result.setting).toBe('economy');
      expect(result.tokenDrop).toBeUndefined();
    }
  });

  it('waits for a short sample before 35 days and gives economy at 35 days or more', () => {
    for (const verdict of ['pending', 'no-data']) {
      expect(settle(withVerdict('pending', verdict, { trialAgeDays: { chats: 34.9, harnessWork: 36 } })).setting).toBe('wait');
      expect(settle(withVerdict('pending', verdict, { trialAgeDays: { chats: 35, harnessWork: 36 } })).setting).toBe('economy');
    }
  });

  it.each([
    ['an unreadable rollout', { unknownRollouts: { missing: 0, unreadable: 1 } }, '1 Codex session record that could not be read'],
    ['a damaged policy record', { policyRecords: { unparsableLines: 3 } }, '3 damaged session-policy records'],
    ['a chat with no usage reading', { unknownChatThreads: ['a'] }, '1 chat with no usage reading'],
  ] as Array<[string, Partial<CodexSettlementInput>, string]>)('gives economy for %s, even before 35 days', (_name, blocker, missing) => {
    const result = settle({ ...withVerdict('pending', 'pending', { trialAgeDays: { chats: 5, harnessWork: 5 } }), ...blocker });
    expect(result.setting).toBe('economy');
    expect(result.missing).toEqual([missing]);
  });

  it('is not blocked by Harness-work blockers, and the halves settle separately', () => {
    const data = report({ offGraphBreaches: ['a'], loopDbReadable: false, unknownItems: ['x'] });
    const result = settleCodexHelperTrial(data);
    expect(result.harnessWork.setting).toBe('off');
    expect(result.chats.setting).toBe('economy-in-14-days');
    expect(result.chats.missing).toEqual([]);
  });

  it('refuses a verdict it does not know instead of guessing', () => {
    expect(() => settle(withVerdict('pending', 'mystery'))).toThrow(/Unrecognised chats verdict/);
  });
});
