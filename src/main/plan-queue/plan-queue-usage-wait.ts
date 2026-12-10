/**
 * Work whose route has no usage left waits; it is never parked and never
 * counted as a round. The scheduler skips it until it may be tried again.
 *
 * A wait at a start is one stretch: `usage-wait-began` opens it in the job's history, the stretch ends with one
 * `usage-wait` row (`closeUsageStretch`), and the reset time the usage check gave is kept in a hidden `usage-wait-reset`
 * row, because the check never gives a reset that has passed.
 */
import { getLogger } from '../logging/logger';
import type { PlanQueueItemState } from '@contracts/schemas/plan-queue';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueHistoryStore } from './plan-queue-history-store';
import { usageWaitNote } from './plan-queue-run-hold';
import { USAGE_RECHECK_MS, type PlanQueueSpawnOutOfUsage } from './plan-queue-spawn';
import { applyUsageMove, type UsageMoveHost } from './plan-queue-usage-move';
import { closeUsageStretch, recordTiming, TIMING_REASONS, USAGE_WAIT_BEGAN, USAGE_WAIT_LONG } from './plan-queue-timings';
import type { PlanQueueItem } from './plan-queue.types';
import { workSourceFor } from './plan-queue-work-sources';

const logger = getLogger('PlanQueueUsageWait');

/** Which session was waiting to start: a worker or a checker. */
export type UsageWaitKind = 'worker' | 'check';

const USAGE_WAIT_LIMIT_MS = 24 * 60 * 60_000;
const LONGEST_USAGE_WAIT_MS = 60 * 60_000;
/** Longer than any wait, so a bigger gap means the job got through and this is a new limit. */
const SAME_STRETCH_GAP_MS = 3 * LONGEST_USAGE_WAIT_MS;
const USAGE_LIMIT_HOLD = 'worker-usage-limit-hold';

const HOUR_MS = 60 * 60_000;
/** Once a stretch is this old the job is asked about moving to another provider, and tries only this often. */
const LONG_STRETCH_MS = 2 * HOUR_MS;
/** How often a stretch two hours old or more tries again when no reset is sooner. */
export const USAGE_LONG_RECHECK_MS = 2 * HOUR_MS;
const MIN_USAGE_WAIT_MS = 60_000;
/** A reset time must be this much later than the one recorded before the stretch records another. */
export const USAGE_RESET_STEP_MS = HOUR_MS;
/** A stretch is named as long this long after the latest reset it was given, or after three days when it was never given one. */
const LONG_AFTER_RESET_MS = 24 * HOUR_MS;
const LONG_WITHOUT_RESET_MS = 72 * HOUR_MS;

export interface UsageWaitInput {
  now: number;
  /** This try's reset time from the usage check. Never in the past: the check gives null once a reset has passed. */
  resumeAt: number | null;
  /** When the stretch began. */
  startedAt: number;
  /** The latest reset time the stretch was given on an earlier try, or null when it never was. */
  lastResetAt: number | null;
  /** True when the wait is for an account no provider may take, not for usage. */
  noAccount: boolean;
}
export interface UsageWaitPlan { waitMs: number; longWait: boolean; moveDue: boolean }

/** The rules for one try's wait in a stretch of waiting for usage, in one place so the note and the wait cannot disagree. */
export function usageWaitPlan(input: UsageWaitInput): UsageWaitPlan {
  const { now, resumeAt, startedAt, lastResetAt, noAccount } = input;
  const age = now - startedAt;
  const untilReset = resumeAt !== null && resumeAt > now ? resumeAt - now : null;
  const old = age >= LONG_STRETCH_MS;
  const resetSoon = untilReset !== null && (old ? untilReset < USAGE_LONG_RECHECK_MS : !noAccount && untilReset <= LONG_STRETCH_MS);
  const waitMs = resetSoon ? Math.max(untilReset, MIN_USAGE_WAIT_MS) : old ? USAGE_LONG_RECHECK_MS : USAGE_RECHECK_MS;
  // A reset that has passed holds nothing back, so a job still without usage after its reset moves as soon as it is two hours old.
  const moveDue = old && (noAccount || untilReset === null || untilReset >= LONG_STRETCH_MS);
  const latestReset = resumeAt === null ? lastResetAt : lastResetAt === null ? resumeAt : Math.max(resumeAt, lastResetAt);
  const longWait = !noAccount && (latestReset === null ? age >= LONG_WITHOUT_RESET_MS : now - latestReset >= LONG_AFTER_RESET_MS);
  return { waitMs, longWait, moveDue };
}

type StretchHistory = Pick<PlanQueueHistoryStore, 'openUsageStretchAt' | 'recordEvent'>;

/** The item's open stretch of waiting, read from history so it survives a restart. Null when none is open. */
export function openUsageStretch(history: Pick<PlanQueueHistoryStore, 'openUsageStretchAt'>, item: PlanQueueItem): { startedAt: number; lastResetAt: number | null } | null {
  return history.openUsageStretchAt(item.id);
}

/** Opens a stretch with one `usage-wait-began` event, only when none is open. Returns the stretch. */
export function beginUsageStretch(history: StretchHistory, item: PlanQueueItem, reason: string): { startedAt: number; lastResetAt: number | null } {
  const open = openUsageStretch(history, item);
  if (open) return open;
  history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason: USAGE_WAIT_BEGAN,
    detailHead: reason, round: item.round, tokens: 0 });
  return openUsageStretch(history, item)!;
}

/** This try's wait for a start that found no usage, from the item's open stretch (a try that opens one starts it now). */
export function planUsageTry(history: Pick<PlanQueueHistoryStore, 'openUsageStretchAt'>, item: PlanQueueItem, error: PlanQueueSpawnOutOfUsage, now = Date.now()): UsageWaitPlan {
  const stretch = openUsageStretch(history, item);
  return usageWaitPlan({ now, resumeAt: error.resumeAt, startedAt: stretch?.startedAt ?? now, lastResetAt: stretch?.lastResetAt ?? null, noAccount: error.noAccount });
}

function describeSpan(ms: number): string {
  const hours = Math.floor(ms / HOUR_MS);
  return hours >= 48 ? `${Math.floor(hours / 24)} days` : hours === 1 ? '1 hour' : `${hours} hours`;
}

/**
 * How long a session that hit a limit mid-turn waits, or null once this stretch has gone on for a day. A limit the usage
 * data knows about is waited out at the next start; this covers one it doesn't, so each try waits longer, up to an hour.
 */
export function nextUsageWait(holdTimes: readonly number[], now: number): number | null {
  const stretch: number[] = [];
  let later = now;
  for (const at of [...holdTimes].sort((a, b) => b - a)) {
    if (later - at > SAME_STRETCH_GAP_MS) break;
    stretch.push(at);
    later = at;
  }
  if (stretch.length && now - stretch.at(-1)! >= USAGE_WAIT_LIMIT_MS) return null;
  return Math.min(USAGE_RECHECK_MS * 2 ** stretch.length, LONGEST_USAGE_WAIT_MS);
}

/** Records one more wait and says how long, or null when it's time to stop waiting. Kept in history, so it survives a restart. */
export function takeUsageHold(history: Pick<PlanQueueHistoryStore, 'listEvents' | 'recordEvent'>, item: PlanQueueItem, toState: PlanQueueItemState): number | null {
  const holds = history.listEvents(item.id, 500).filter(event => event.reason === USAGE_LIMIT_HOLD).map(event => event.at);
  const waitMs = nextUsageWait(holds, Date.now());
  if (waitMs !== null) history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState, reason: USAGE_LIMIT_HOLD, detailHead: null, round: item.round, tokens: 0 });
  return waitMs;
}

export type UsageWaitHost = UsageMoveHost & Pick<PlanQueueFlowHost, 'requestPump'>;

export class PlanQueueUsageWaits {
  /** When each waiting item may be tried again, and since when this stretch of waiting began. A `stretch` entry belongs to a stretch in history. */
  private readonly until = new Map<string, { retryAt: number; since: number; kind: UsageWaitKind; stretch: boolean }>();

  /** `onEnded` receives each finished wait that is not a stretch (a limit hit mid-turn), so the queue can record how long usage held the item up. */
  constructor(private readonly onEnded: (itemId: string, kind: UsageWaitKind, waitedMs: number) => void, private readonly host: UsageWaitHost) {}

  /** The time of this try's next try, as `start` will set it. */
  nextTryAt(itemId: string, error: PlanQueueSpawnOutOfUsage): number {
    const now = Date.now();
    return now + planUsageTry(this.host.history, this.host.getItem(itemId), error, now).waitMs;
  }

  /**
   * Without `waitMs` this is a try at a start that found no usage: it belongs to the item's stretch of waiting, which it
   * opens when none is, and the delay comes from `usageWaitPlan`. With `waitMs` (a limit hit mid-turn) it is a plain wait.
   */
  start(itemId: string, error: PlanQueueSpawnOutOfUsage, kind: UsageWaitKind, waitMs?: number): void {
    this.finish(itemId, Date.now());
    const now = Date.now();
    if (waitMs !== undefined) {
      this.until.set(itemId, { retryAt: now + waitMs, since: now, kind, stretch: false });
      logger.info('Plan queue: waiting for usage before starting a session', { itemId, reason: error.message });
      return;
    }
    const { history } = this.host;
    const item = this.host.getItem(itemId);
    const opened = beginUsageStretch(history, item, error.message);
    if (!error.noAccount && error.resumeAt !== null && (opened.lastResetAt === null || error.resumeAt >= opened.lastResetAt + USAGE_RESET_STEP_MS)) {
      recordTiming(history, item, TIMING_REASONS.usageWaitReset, { resetAt: error.resumeAt });
    }
    const plan = planUsageTry(history, item, error, now);
    this.until.set(itemId, { retryAt: now + plan.waitMs, since: now, kind, stretch: true });
    if (plan.longWait && !history.usageStretchHas(itemId, USAGE_WAIT_LONG)) this.nameLongWait(item, error, now);
  }

  /**
   * A try at a start that found no usage. A job whose stretch is two hours old moves to another provider when it can
   * (`applyUsageMove`) and is held with a note that has the queue start it at once; any other is held with the time of its
   * next try and waits. `hold` puts the job back with the note.
   */
  async holdOrMove(item: PlanQueueItem, error: PlanQueueSpawnOutOfUsage, kind: UsageWaitKind, hold: (item: PlanQueueItem, note: string) => Promise<void>): Promise<void> {
    const moved = planUsageTry(this.host.history, item, error).moveDue ? await applyUsageMove(this.host, item, error, kind) : null;
    if (moved === null) {
      await hold(this.host.getItem(item.id), usageWaitNote(error.message, error.noAccount, this.nextTryAt(item.id, error)));
      this.start(item.id, error, kind);
      return;
    }
    this.clear(item.id);
    await hold(this.host.getItem(item.id), moved);
    this.host.requestPump();
  }

  isWaiting(itemId: string): boolean {
    const wait = this.until.get(itemId);
    if (wait === undefined) return false;
    if (wait.retryAt > Date.now()) return true;
    this.finish(itemId, wait.retryAt);
    return false;
  }

  /** James's own action (Pause, Resume) gets a fresh try at once, and ends the item's stretch of waiting. */
  clear(itemId: string): void {
    const kind = this.until.get(itemId)?.kind;
    this.finish(itemId, Date.now());
    closeUsageStretch(this.host, itemId, kind ?? (this.host.getItem(itemId).state === 'awaiting-slot' ? 'check' : 'worker'));
  }

  /** End this item's wait at `endedAt`. A plain wait is reported; a stretch carries on until a session starts or it is cleared. */
  private finish(itemId: string, endedAt: number): void {
    const wait = this.until.get(itemId);
    if (!wait) return;
    this.until.delete(itemId);
    if (!wait.stretch) this.onEnded(itemId, wait.kind, Math.max(0, endedAt - wait.since));
  }

  /** Once for each stretch: record it and tell the run's starting session. The job is not set aside and keeps waiting. */
  private nameLongWait(item: PlanQueueItem, error: PlanQueueSpawnOutOfUsage, now: number): void {
    const stretch = openUsageStretch(this.host.history, item)!;
    const reset = stretch.lastResetAt;
    const message = `Plan Queue: ${workSourceFor(item.sourceKind).displayName(item)} has waited ${describeSpan(now - stretch.startedAt)} for ${error.provider ?? 'its provider'} to have usage again. `
      + (reset === null ? 'It was never given a time for usage to return. ' : `Usage was due back ${describeSpan(now - reset)} ago. `) + 'It keeps waiting and will start when usage returns.';
    this.host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason: USAGE_WAIT_LONG,
      detailHead: message, round: item.round, tokens: 0 });
    this.host.notifyParent(this.host.getRun(item.runId), message, undefined, true);
  }
}
