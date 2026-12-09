import { describe, expect, it, vi } from 'vitest';
import type { PlanQueueItemEvent, PlanQueueVerdictRecord } from './plan-queue-history-store';
import { describeRunVerdicts, describeVerdictRounds, parseVerdictReceipt, recordAcceptedVerdictReceipt, recordVerdictReceipt, VERDICT_RECEIPT_REASON, type PlanQueueVerdictReceipt } from './plan-queue-verdict-receipts';

const finding = (summary: string) => ({ id: summary, severity: 'high' as const, kind: 'code' as const, confidence: 90, summary, file: 'a.ts:1' });
const stored = (round: number, verdict: 'PASS' | 'FAIL', findings: ReturnType<typeof finding>[], at = 1_000): PlanQueueVerdictRecord =>
  ({ id: `v${round}`, itemId: 'item', runId: 'run', round, at, verdict, findings, gatesRun: [], notChecked: [], worktreeHead: null, documentSha256: null });
const receipt = (round: number, verdict: 'PASS' | 'FAIL', findingCount: number, acceptedAt = 900): PlanQueueVerdictReceipt =>
  ({ checkerSessionId: `checker-${round}`, acceptedAt, accepted: true, verdict, findingCount, round });

describe('recordVerdictReceipt', () => {
  it('writes a decision note for the round the stored verdict will carry', () => {
    const recordEvent = vi.fn();
    recordVerdictReceipt({ recordEvent }, { id: 'item', runId: 'run', round: 1 }, 'checker-x', { verdict: 'FAIL', findings: [finding('a'), finding('b')] });
    const written = recordEvent.mock.calls[0][0];
    expect(written).toMatchObject({ itemId: 'item', runId: 'run', fromState: 'verifying', toState: 'verifying', reason: VERDICT_RECEIPT_REASON, round: 1 });
    expect(JSON.parse(written.detailHead)).toEqual({ checkerSessionId: 'checker-x', accepted: true, verdict: 'FAIL', findingCount: 2, round: 2 });
  });

  it('round-trips through the event the store returns, and ignores other events and damaged payloads', () => {
    const recordEvent = vi.fn();
    recordVerdictReceipt({ recordEvent }, { id: 'item', runId: 'run', round: 0 }, 'checker-x', { verdict: 'PASS', findings: [] });
    const event = (overrides: Partial<PlanQueueItemEvent>): PlanQueueItemEvent => ({ id: 'e', itemId: 'item', runId: 'run', at: 500,
      fromState: 'verifying', toState: 'verifying', reason: VERDICT_RECEIPT_REASON, detailHead: recordEvent.mock.calls[0][0].detailHead, round: 0, tokens: 0, ...overrides });
    expect(parseVerdictReceipt(event({}))).toEqual({ checkerSessionId: 'checker-x', acceptedAt: 500, accepted: true, verdict: 'PASS', findingCount: 0, round: 1 });
    expect(parseVerdictReceipt(event({ reason: 'worker-claim' }))).toBeNull();
    expect(parseVerdictReceipt(event({ detailHead: '{"checkerSessionId":' }))).toBeNull();
    expect(parseVerdictReceipt(event({ detailHead: '{"checkerSessionId":"c","accepted":false,"verdict":"PASS","findingCount":0,"round":1}' }))).toBeNull();
  });
});

describe('describeVerdictRounds', () => {
  it('pairs a receipt with the stored verdict of the same round and says they match', () => {
    const [round] = describeVerdictRounds([receipt(1, 'FAIL', 1)], [stored(1, 'FAIL', [finding('Missing test')])]);
    expect(round).toMatchObject({ round: 1, comparison: 'matches',
      receipt: { checkerSessionId: 'checker-1', accepted: true, verdict: 'FAIL', findingCount: 1 },
      stored: { verdict: 'FAIL', findingCount: 1, findings: [{ severity: 'high', summary: 'Missing test', file: 'a.ts:1' }] } });
    expect(round).not.toHaveProperty('differences');
  });

  it('names the fields that differ when Harness stored something other than the checker reported', () => {
    const [round] = describeVerdictRounds([receipt(1, 'PASS', 0)], [stored(1, 'FAIL', [finding('The source document changed')])]);
    expect(round).toMatchObject({ comparison: 'differs', differences: ['verdict', 'findingCount'] });
  });

  it('shows an accepted call whose verdict was never stored, and a stored verdict that has no checker receipt', () => {
    expect(describeVerdictRounds([receipt(1, 'PASS', 0)], [])[0]).toMatchObject({ comparison: 'awaiting-stored-verdict', stored: null });
    expect(describeVerdictRounds([], [stored(1, 'FAIL', [finding('Harness gate failed')])])[0]).toMatchObject({ comparison: 'no-checker-receipt', receipt: null });
  });

  it('pairs repeated round numbers after a Resume in saved order and lists rounds oldest first', () => {
    const rounds = describeVerdictRounds(
      [receipt(1, 'FAIL', 1, 100), receipt(1, 'PASS', 0, 300)],
      [stored(1, 'FAIL', [finding('x')], 150), stored(1, 'PASS', [], 350)]);
    expect(rounds.map(entry => [entry.receipt?.checkerSessionId, entry.stored?.verdict, entry.comparison])).toEqual([
      ['checker-1', 'FAIL', 'matches'], ['checker-1', 'PASS', 'matches']]);
    expect(rounds.map(entry => entry.receipt?.verdict)).toEqual(['FAIL', 'PASS']);
  });
  it('does not give a discarded call\'s receipt the stored verdict of the next call that reuses its round number', () => {
    const rounds = describeVerdictRounds([receipt(1, 'PASS', 0, 100), receipt(1, 'PASS', 0, 300)], [stored(1, 'PASS', [], 350)]);
    expect(rounds.map(entry => entry.comparison)).toEqual(['awaiting-stored-verdict', 'matches']);
  });
});

describe('recordAcceptedVerdictReceipt', () => {
  it('does not throw when the write fails, because the verdict has already been accepted', () => {
    const recordEvent = vi.fn(() => { throw new Error('database is locked'); });
    expect(() => recordAcceptedVerdictReceipt({ recordEvent }, { id: 'item', runId: 'run', round: 0 }, 'checker-x', { verdict: 'PASS', findings: [] })).not.toThrow();
    expect(recordEvent).toHaveBeenCalledOnce();
  });
});

describe('describeRunVerdicts', () => {
  it('gives every item of the run its own rounds from the run\'s receipts and that item\'s stored verdicts', () => {
    const event = (itemId: string, detail: object, at: number): PlanQueueItemEvent => ({ id: itemId, itemId, runId: 'run', at, fromState: 'verifying', toState: 'verifying',
      reason: VERDICT_RECEIPT_REASON, detailHead: JSON.stringify(detail), round: 0, tokens: 0 });
    const listVerdictReceipts = vi.fn(() => [
      event('a', { checkerSessionId: 'ca', accepted: true, verdict: 'PASS', findingCount: 0, round: 1 }, 900),
      event('b', { checkerSessionId: 'cb', accepted: true, verdict: 'FAIL', findingCount: 1, round: 1 }, 900),
      { ...event('b', {}, 950), detailHead: 'not json' }]);
    const listVerdicts = vi.fn((itemId: string) => itemId === 'a' ? [stored(1, 'PASS', [])] : []);
    const rounds = describeRunVerdicts({ listVerdictReceipts, listVerdicts }, 'run', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
    expect(listVerdictReceipts).toHaveBeenCalledWith('run');
    expect([...rounds.keys()]).toEqual(['a', 'b', 'c']);
    expect(rounds.get('a')?.map(entry => entry.comparison)).toEqual(['matches']);
    expect(rounds.get('b')?.map(entry => [entry.receipt?.checkerSessionId, entry.comparison])).toEqual([['cb', 'awaiting-stored-verdict']]);
    expect(rounds.get('c')).toEqual([]);
  });
});
