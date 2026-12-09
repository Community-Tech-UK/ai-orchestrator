/**
 * Verifier verdict receipts: what a checker's `plan_queue_report_verdict` call was told, kept beside the stored verdict.
 *
 * The tool call only parks the verdict in memory; the stored row is written when the checker's turn ends, and it can
 * differ (a PASS is downgraded to FAIL when Harness finds a machine problem). Checker sessions are deleted afterwards,
 * so without a receipt nobody can show that the call was accepted. A receipt is an item event whose states are both
 * `verifying`, like the other decision notes, so decision code that reads state changes never sees it. It is written only
 * for an accepted call; a rejected one (wrong, stale or repeated verifier) leaves nothing.
 */
import { getLogger } from '../logging/logger';
import type { PlanQueueHistoryStore, PlanQueueItemEvent, PlanQueueVerdictRecord } from './plan-queue-history-store';

const logger = getLogger('PlanQueueVerdictReceipts');

export const VERDICT_RECEIPT_REASON = 'verifier-verdict-receipt';

export interface PlanQueueVerdictReceipt {
  checkerSessionId: string;
  acceptedAt: number;
  accepted: true;
  verdict: 'PASS' | 'FAIL';
  findingCount: number;
  /** The round number the stored verdict will carry (`item.round + 1` when the call was accepted). */
  round: number;
}

type ReceiptItem = { id: string; runId: string; round: number };

/** Writes the receipt of an accepted verdict call. */
export function recordVerdictReceipt(history: Pick<PlanQueueHistoryStore, 'recordEvent'>, item: ReceiptItem,
  checkerSessionId: string, verdict: { verdict: 'PASS' | 'FAIL'; findings: readonly unknown[] }): void {
  const detail: Omit<PlanQueueVerdictReceipt, 'acceptedAt'> = {
    checkerSessionId, accepted: true, verdict: verdict.verdict, findingCount: verdict.findings.length, round: item.round + 1 };
  history.recordEvent({ itemId: item.id, runId: item.runId, fromState: 'verifying', toState: 'verifying',
    reason: VERDICT_RECEIPT_REASON, detailHead: JSON.stringify(detail), round: item.round, tokens: 0 });
}

/** The receipt an event holds, or null for any other event or a payload that is not a receipt. */
export function parseVerdictReceipt(event: PlanQueueItemEvent): PlanQueueVerdictReceipt | null {
  if (event.reason !== VERDICT_RECEIPT_REASON || !event.detailHead) return null;
  try {
    const parsed = JSON.parse(event.detailHead) as Partial<PlanQueueVerdictReceipt>;
    if (typeof parsed.checkerSessionId !== 'string' || parsed.accepted !== true || typeof parsed.findingCount !== 'number'
      || typeof parsed.round !== 'number' || (parsed.verdict !== 'PASS' && parsed.verdict !== 'FAIL')) return null;
    return { checkerSessionId: parsed.checkerSessionId, acceptedAt: event.at, accepted: true, verdict: parsed.verdict,
      findingCount: parsed.findingCount, round: parsed.round };
  } catch { return null; }
}

export type VerdictRoundComparison = 'matches' | 'differs' | 'awaiting-stored-verdict' | 'no-checker-receipt';

export interface VerdictRoundEvidence {
  round: number;
  comparison: VerdictRoundComparison;
  /** Fields (`verdict`, `findingCount`) that differ between the receipt and the stored verdict. */
  differences?: string[];
  receipt: { checkerSessionId: string; acceptedAt: string; accepted: true; verdict: 'PASS' | 'FAIL'; findingCount: number } | null;
  stored: { at: string; verdict: 'PASS' | 'FAIL'; findingCount: number;
    findings: { severity: string; summary: string; file?: string }[] } | null;
}

/**
 * Pairs each receipt with the stored verdict of the same round that was saved after it and before the item's next
 * receipt, then lists the rounds in the order they happened. Round numbers alone cannot pair them: a verdict Harness
 * discards (the checker changed the tree) leaves a receipt and no stored verdict, so the next receipt reuses its round,
 * and a Resume restarts the counter. A stored verdict with no receipt is a round Harness judged itself (its own gate
 * failure) or one from before receipts existed.
 */
export function describeVerdictRounds(receipts: readonly PlanQueueVerdictReceipt[], verdicts: readonly PlanQueueVerdictRecord[]): VerdictRoundEvidence[] {
  const unpaired = [...verdicts];
  const ordered = [...receipts].sort((a, b) => a.acceptedAt - b.acceptedAt);
  const rounds: { receiptAt: number; entry: VerdictRoundEvidence }[] = ordered.map((receipt, index) => {
    const until = ordered[index + 1]?.acceptedAt ?? Infinity;
    const at = unpaired.findIndex(stored => stored.round === receipt.round && stored.at >= receipt.acceptedAt && stored.at < until);
    const stored = at < 0 ? null : unpaired.splice(at, 1)[0];
    const differences = stored ? [...(stored.verdict !== receipt.verdict ? ['verdict'] : []),
      ...(stored.findings.length !== receipt.findingCount ? ['findingCount'] : [])] : [];
    return { receiptAt: receipt.acceptedAt, entry: {
      round: receipt.round, comparison: !stored ? 'awaiting-stored-verdict' : differences.length ? 'differs' : 'matches',
      ...(differences.length ? { differences } : {}),
      receipt: { checkerSessionId: receipt.checkerSessionId, acceptedAt: new Date(receipt.acceptedAt).toISOString(), accepted: true,
        verdict: receipt.verdict, findingCount: receipt.findingCount },
      stored: stored && storedEvidence(stored) } };
  });
  const harnessOnly = unpaired.map(stored => ({ receiptAt: stored.at, entry: <VerdictRoundEvidence>{
    round: stored.round, comparison: 'no-checker-receipt', receipt: null, stored: storedEvidence(stored) } }));
  return [...rounds, ...harnessOnly].sort((a, b) => a.receiptAt - b.receiptAt).map(({ entry }) => entry);
}

function storedEvidence(stored: PlanQueueVerdictRecord): NonNullable<VerdictRoundEvidence['stored']> {
  return { at: new Date(stored.at).toISOString(), verdict: stored.verdict, findingCount: stored.findings.length,
    findings: stored.findings.map(finding => ({ severity: finding.severity, summary: finding.summary, ...(finding.file ? { file: finding.file } : {}) })) };
}

/**
 * Called once the coordinator has accepted a verdict. The verdict already stands, so a failed write is logged and never
 * undoes it; the round then shows as `no-checker-receipt` in status evidence.
 */
export function recordAcceptedVerdictReceipt(history: Pick<PlanQueueHistoryStore, 'recordEvent'>, item: ReceiptItem,
  checkerSessionId: string, verdict: { verdict: 'PASS' | 'FAIL'; findings: readonly unknown[] }): void {
  try { recordVerdictReceipt(history, item, checkerSessionId, verdict); } catch (error) {
    logger.error('Could not record the verdict receipt', error instanceof Error ? error : new Error(String(error)), { itemId: item.id });
  }
}

/** For `plan_queue_status` evidence: each item of a run with its verdict rounds. */
export function describeRunVerdicts(history: Pick<PlanQueueHistoryStore, 'listVerdictReceipts' | 'listVerdicts'>, runId: string,
  items: readonly { id: string }[]): Map<string, VerdictRoundEvidence[]> {
  const receipts = history.listVerdictReceipts(runId).flatMap(event => {
    const receipt = parseVerdictReceipt(event);
    return receipt ? [{ itemId: event.itemId, receipt }] : [];
  });
  return new Map(items.map(item => [item.id, describeVerdictRounds(
    receipts.filter(entry => entry.itemId === item.id).map(entry => entry.receipt), history.listVerdicts(item.id))]));
}
