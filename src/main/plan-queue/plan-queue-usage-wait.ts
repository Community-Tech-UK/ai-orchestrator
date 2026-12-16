/**
 * Work whose route has no usage left waits; it is never parked and never
 * counted as a round. The scheduler skips it until it may be tried again.
 *
 * A wait at a start is one stretch: `usage-wait-began` opens it in the job's history, the stretch ends with one
 * `usage-wait` row (`closeUsageStretch`), and the reset time the usage check gave is kept in a hidden `usage-wait-reset`
 * row, because the check never gives a reset that has passed. A stretch belongs to one role on one provider (a hidden
 * `usage-wait-source` row): a try for another ends it and opens its own, so one provider's wait never moves another. A
 * stretch saved before stretches named their source is nobody's: the next try ends it and opens its own.
 */
import { canonicalProvider } from '../../shared/utils/plan-queue-provider-id';
import { getLogger } from '../logging/logger';
import type { PlanQueueItemState } from '@contracts/schemas/plan-queue';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueHistoryStore, PlanQueueItemEvent } from './plan-queue-history-store';
import { usageWaitNote } from './plan-queue-run-hold';
import { USAGE_RECHECK_MS, type PlanQueueSpawnOutOfUsage } from './plan-queue-spawn';
import { applyUsageMove, type UsageMoveHost } from './plan-queue-usage-move';
import { closeUsageStretch, recordTiming, TIMING_REASONS, USAGE_MOVED, USAGE_WAIT_BEGAN, USAGE_WAIT_CLEARED, USAGE_WAIT_LONG } from './plan-queue-timings';
import { VERDICT_RECEIPT_REASON } from './plan-queue-verdict-receipts';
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
interface OpenStretch { startedAt: number; lastResetAt: number | null }

/**
 * The item's open stretch of waiting at starts when it is this source's, read from history so it survives a restart. Null
 * when none is open or the open one is another role's or provider's, or was opened before stretches recorded a source: that
 * one may have been on another provider, so it never dates this source's move.
 */
function openStretchFor(history: Pick<PlanQueueHistoryStore, 'openUsageStretchAt'>, item: PlanQueueItem, source: string): OpenStretch | null {
  const open = history.openUsageStretchAt(item.id);
  return open?.source === source ? open : null;
}

/**
 * Opens this source's stretch with one `usage-wait-began` event, only when it has none open. Returns the stretch, or null
 * when its source row could not be saved (timing writes never throw): the stretch then has no source and the next try ends it.
 */
function beginUsageStretch(history: StretchHistory, item: PlanQueueItem, reason: string, source: string): OpenStretch | null {
  const open = openStretchFor(history, item, source);
  if (open) return open;
  history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason: USAGE_WAIT_BEGAN,
    detailHead: reason, round: item.round, tokens: 0 });
  recordTiming(history, item, TIMING_REASONS.usageWaitSource, { source });
  return openStretchFor(history, item, source);
}

/**
 * This try's wait for a start that found no usage. The stretch runs from this role's open stretch on this provider (a try
 * that opens one starts it now), carried back through the same role's earlier limits on the same provider (`limitStretchStart`).
 */
export function planUsageTry(history: LimitHistory, item: PlanQueueItem, error: PlanQueueSpawnOutOfUsage, kind: UsageWaitKind, now = Date.now()): UsageWaitPlan {
  const stretch = openStretchFor(history, item, holdSource(kind, error.provider));
  return usageWaitPlan({ now, resumeAt: error.resumeAt, startedAt: limitStretchStart(history, item, kind, error.provider, now),
    lastResetAt: stretch?.lastResetAt ?? null, noAccount: error.noAccount });
}

function describeSpan(ms: number): string {
  const hours = Math.floor(ms / HOUR_MS);
  return hours >= 48 ? `${Math.floor(hours / 24)} days` : hours === 1 ? '1 hour' : `${hours} hours`;
}

/** The holds that make up the stretch of mid-turn limits ending at `now`, newest first: each is within a few hours of the next. */
function holdStretch(holdTimes: readonly number[], now: number): number[] {
  const stretch: number[] = [];
  let later = now;
  for (const at of [...holdTimes].sort((a, b) => b - a)) {
    if (later - at > SAME_STRETCH_GAP_MS) break;
    stretch.push(at);
    later = at;
  }
  return stretch;
}

/**
 * How long a session that hit a limit mid-turn waits, or null once this stretch has gone on for a day. A limit the usage
 * data knows about is waited out at the next start; this covers one it doesn't, so each try waits longer, up to an hour.
 */
export function nextUsageWait(holdTimes: readonly number[], now: number): number | null {
  const stretch = holdStretch(holdTimes, now);
  if (stretch.length && now - stretch.at(-1)! >= USAGE_WAIT_LIMIT_MS) return null;
  return Math.min(USAGE_RECHECK_MS * 2 ** stretch.length, LONGEST_USAGE_WAIT_MS);
}

/** Whose limits are counted together: a worker's limits and a reviewer's, or one provider's and another's, are separate stretches. */
function holdSource(kind: UsageWaitKind, provider: string | null): string {
  return `${kind}:${provider ? canonicalProvider(provider) : ''}`;
}

function sourceKind(source: string): UsageWaitKind {
  return source.startsWith('check:') ? 'check' : 'worker';
}

/** Whose wait an item in this state would be: a reviewer's while its work waits for a check, otherwise the worker's. */
function stateKind(item: PlanQueueItem): UsageWaitKind {
  return item.state === 'awaiting-slot' ? 'check' : 'worker';
}

/**
 * True when a mid-turn limit counts toward this source's stretch. A hold recorded before limits were counted per role and
 * provider has no source (`detailHead` null); it is kept for its role (a worker's waited in `queued`, a reviewer's in
 * `awaiting-slot`) on any provider, so an upgrade neither forgets a day of limits nor puts off the park.
 */
function holdCounts(event: PlanQueueItemEvent, kind: UsageWaitKind, source: string): boolean {
  if (event.reason !== USAGE_LIMIT_HOLD) return false;
  return event.detailHead === null ? (event.toState === 'awaiting-slot' ? 'check' : 'worker') === kind : event.detailHead === source;
}

interface CountedHold { at: number; sourced: boolean }

type LimitHistory = Pick<PlanQueueHistoryStore, 'openUsageStretchAt' | 'listEvents' | 'usageStretches'>;

/**
 * Where a role's limits start counting again: after the item's last move to another provider, after James's Pause or
 * Resume cleared its wait, and after the role last got through, so a limit that follows finished work starts a new stretch.
 * A worker got through when it saved a turn (`working` or `fixing` to `awaiting-slot`); a reviewer when its own verdict
 * call was accepted (a receipt), never a verdict Harness wrote itself because its own checks failed.
 */
function limitsCountAfter(kind: UsageWaitKind, events: readonly PlanQueueItemEvent[]): number {
  const gotThrough = (event: PlanQueueItemEvent) => kind === 'worker'
    ? (event.fromState === 'working' || event.fromState === 'fixing') && event.toState === 'awaiting-slot'
    : event.reason === VERDICT_RECEIPT_REASON;
  return Math.max(0, ...events.filter(event => event.reason === USAGE_MOVED || event.reason === USAGE_WAIT_CLEARED || gotThrough(event)).map(event => event.at));
}

/** A time the role was waiting for usage: a limit mid-turn is one moment, a stretch of waiting at starts runs from its first try to its end. */
interface WaitSpan { from: number; to: number }

/**
 * This role's waiting on this provider that still counts: its limits mid-turn since they last stopped counting
 * (`limitsCountAfter`), each saying whether it names its source, and the spans that date a move. Those are the sourced
 * limits and this source's stretches of waiting at starts: the open one, and a closed one that began after limits last
 * stopped counting. A session that starts closes its stretch but gets nothing through, so a limit it hits at once carries
 * on the same wait (verifier, 16 December 2026). Old holds without a source count toward the park but never date a move.
 */
function countedWaiting(history: LimitHistory, item: PlanQueueItem, kind: UsageWaitKind, provider: string | null, now: number): { holds: CountedHold[]; spans: WaitSpan[] } {
  const source = holdSource(kind, provider);
  const events = history.listEvents(item.id, 500);
  const after = limitsCountAfter(kind, events);
  const holds = events.filter(event => holdCounts(event, kind, source) && event.at > after).map(event => ({ at: event.at, sourced: event.detailHead !== null }));
  const stretches = history.usageStretches(item.id).filter(stretch => stretch.source === source && (stretch.endedAt === null || stretch.startedAt > after));
  return { holds, spans: [...holds.filter(hold => hold.sourced).map(hold => ({ from: hold.at, to: hold.at })),
    ...stretches.map(stretch => ({ from: stretch.startedAt, to: stretch.endedAt ?? now }))] };
}

/** Where the waiting that ends at `now` began: back through spans each within a few hours of the next. */
function waitingSince(spans: readonly WaitSpan[], now: number): number {
  let since = now;
  for (const span of [...spans].sort((a, b) => b.to - a.to)) {
    if (since - span.to > SAME_STRETCH_GAP_MS) break;
    since = Math.min(since, span.from);
  }
  return since;
}

/**
 * When the stretch a start that found no usage belongs to began: this role's open stretch of waiting at starts on this
 * provider (or now), carried back through the same role's limits mid-turn on the same provider (LT-1287), and through its
 * earlier stretches at starts that a session closed without getting through. A job whose worker kept hitting a limit
 * mid-turn, and is then refused at the start once the usage figures know, has waited since the first of those limits, not
 * since the refusal.
 */
export function limitStretchStart(history: LimitHistory, item: PlanQueueItem, kind: UsageWaitKind, provider: string | null, now: number): number {
  return waitingSince(countedWaiting(history, item, kind, provider, now).spans, now);
}

/**
 * Records one more wait for a limit hit mid-turn. Gives how long to wait and how long this stretch has gone on (back to
 * the first wait in it, `limitStretchStart`), or null when it's time to stop waiting: once this role's waiting on this
 * provider since it last stopped counting (limits mid-turn, old ones without a source too, and waits at starts that got
 * nothing through) has gone on for a day without a break. Kept in history, so it survives a restart.
 */
export function takeUsageHold(history: LimitHistory & Pick<PlanQueueHistoryStore, 'recordEvent'>, item: PlanQueueItem, toState: PlanQueueItemState, kind: UsageWaitKind, provider: string | null, now = Date.now()): { waitMs: number; stretchAgeMs: number } | null {
  const { holds, spans } = countedWaiting(history, item, kind, provider, now);
  const waitMs = nextUsageWait(holds.map(hold => hold.at), now);
  const unsourced = holds.filter(hold => !hold.sourced).map(hold => ({ from: hold.at, to: hold.at }));
  if (waitMs === null || now - waitingSince([...spans, ...unsourced], now) >= USAGE_WAIT_LIMIT_MS) return null;
  history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState, reason: USAGE_LIMIT_HOLD, detailHead: holdSource(kind, provider), round: item.round, tokens: 0 });
  return { waitMs, stretchAgeMs: now - waitingSince(spans, now) };
}

export type UsageWaitHost = UsageMoveHost & Pick<PlanQueueFlowHost, 'requestPump'>;

export class PlanQueueUsageWaits {
  /** When each waiting item may be tried again, and since when this stretch of waiting began. A `stretch` entry belongs to a stretch in history. */
  private readonly until = new Map<string, { retryAt: number; since: number; kind: UsageWaitKind; stretch: boolean }>();

  /** `onEnded` receives each finished wait that is not a stretch (a limit hit mid-turn), so the queue can record how long usage held the item up. */
  constructor(private readonly onEnded: (itemId: string, kind: UsageWaitKind, waitedMs: number) => void, private readonly host: UsageWaitHost) {}

  /** The time of this try's next try, as `start` will set it when given the same `now`. */
  nextTryAt(itemId: string, error: PlanQueueSpawnOutOfUsage, kind: UsageWaitKind, now: number): number {
    return now + planUsageTry(this.host.history, this.host.getItem(itemId), error, kind, now).waitMs;
  }

  /**
   * Without `waitMs` this is a try at a start that found no usage: it belongs to the item's stretch of waiting, which it
   * opens when none is, and the delay comes from `usageWaitPlan`. With `waitMs` (a limit hit mid-turn) it is a plain wait.
   * `now` is when the wait was decided, so the next try is the time the job's note gave, however long the hold that came
   * between took (stopping its sessions and saving their files).
   */
  start(itemId: string, error: PlanQueueSpawnOutOfUsage, kind: UsageWaitKind, now: number, waitMs?: number): void {
    this.finish(itemId, now);
    if (waitMs !== undefined) {
      this.until.set(itemId, { retryAt: now + waitMs, since: now, kind, stretch: false });
      logger.info('Plan queue: waiting for usage before starting a session', { itemId, reason: error.message });
      return;
    }
    const { history } = this.host;
    const source = holdSource(kind, error.provider);
    const open = history.openUsageStretchAt(itemId);
    const item = this.host.getItem(itemId);
    // Another role's or provider's wait is another stretch, and so is one saved without a source: end it, so this one's two
    // hours count from its own first try.
    if (open && open.source !== source) closeUsageStretch(this.host, itemId, open.source ? sourceKind(open.source) : stateKind(item), now);
    const lastResetAt = beginUsageStretch(history, item, error.message, source)?.lastResetAt ?? null;
    if (!error.noAccount && error.resumeAt !== null && (lastResetAt === null || error.resumeAt >= lastResetAt + USAGE_RESET_STEP_MS)) {
      recordTiming(history, item, TIMING_REASONS.usageWaitReset, { resetAt: error.resumeAt });
    }
    const plan = planUsageTry(history, item, error, kind, now);
    this.until.set(itemId, { retryAt: now + plan.waitMs, since: now, kind, stretch: true });
    if (plan.longWait && !history.usageStretchHas(itemId, USAGE_WAIT_LONG)) this.nameLongWait(item, error, kind, now);
  }

  /**
   * A try at a start that found no usage. A job whose stretch is two hours old moves to another provider when it can
   * (`applyUsageMove`) and is held with a note that has the queue start it at once; any other is held with the time of its
   * next try and waits. `hold` puts the job back with the note.
   */
  async holdOrMove(item: PlanQueueItem, error: PlanQueueSpawnOutOfUsage, kind: UsageWaitKind, hold: (item: PlanQueueItem, note: string) => Promise<void>): Promise<void> {
    const moved = planUsageTry(this.host.history, item, error, kind).moveDue ? await applyUsageMove(this.host, item, error, kind) : null;
    if (moved === null) {
      const now = Date.now();
      await hold(this.host.getItem(item.id), usageWaitNote(error.message, error.noAccount, this.nextTryAt(item.id, error, kind, now)));
      this.start(item.id, error, kind, now);
      return;
    }
    this.clear(item.id);
    await hold(this.host.getItem(item.id), moved);
    this.host.requestPump();
  }

  /**
   * A session hit its limit in the middle of a turn. Like a start that found no usage (`usageWaitPlan`), a job whose limits
   * have gone on for two hours moves to another provider when it can (`applyUsageMove`) and is held with a note that has the
   * queue start it at once, unless its provider resets within two hours; any other waits as `takeUsageHold` says, or until
   * a sooner reset. Returns false when the job has waited long enough that the caller should stop waiting. `hold` puts the
   * job back with the note.
   */
  async holdAfterLimit(item: PlanQueueItem, error: PlanQueueSpawnOutOfUsage, kind: UsageWaitKind, toState: PlanQueueItemState, hold: (item: PlanQueueItem, note: string) => Promise<void>): Promise<boolean> {
    const now = Date.now();
    const taken = takeUsageHold(this.host.history, item, toState, kind, error.provider, now);
    if (taken === null) return false;
    const { moveDue } = usageWaitPlan({ now, resumeAt: error.resumeAt, startedAt: now - taken.stretchAgeMs, lastResetAt: null, noAccount: false });
    const moved = moveDue ? await applyUsageMove(this.host, item, error, kind) : null;
    if (moved === null) {
      const untilReset = error.resumeAt !== null && error.resumeAt > now ? error.resumeAt - now : null;
      const waitMs = untilReset !== null && untilReset < taken.waitMs ? Math.max(untilReset, MIN_USAGE_WAIT_MS) : taken.waitMs;
      await hold(this.host.getItem(item.id), usageWaitNote(error.message, false, now + waitMs));
      this.start(item.id, error, kind, now, waitMs);
      return true;
    }
    this.clear(item.id);
    await hold(this.host.getItem(item.id), moved);
    this.host.requestPump();
    return true;
  }

  isWaiting(itemId: string): boolean {
    const wait = this.until.get(itemId);
    if (wait === undefined) return false;
    if (wait.retryAt > Date.now()) return true;
    this.finish(itemId, wait.retryAt);
    return false;
  }

  /**
   * James's own action (Pause, Resume) gets a fresh try at once, and ends the item's stretch of waiting: its open wait at
   * starts is closed, and neither its waits at starts (open or already closed by a session that started) nor its limits
   * mid-turn count toward a move any more (`usage-wait-cleared`, written only when there is waiting since the last move
   * or clear).
   */
  clear(itemId: string): void {
    const kind = this.until.get(itemId)?.kind;
    this.finish(itemId, Date.now());
    const item = this.host.getItem(itemId);
    closeUsageStretch(this.host, itemId, kind ?? stateKind(item));
    const events = this.host.history.listEvents(itemId, 500);
    const after = Math.max(0, ...events.filter(event => event.reason === USAGE_MOVED || event.reason === USAGE_WAIT_CLEARED).map(event => event.at));
    if (this.host.history.usageStretches(itemId).some(stretch => stretch.startedAt > after) || events.some(event => event.reason === USAGE_LIMIT_HOLD && event.at > after)) {
      this.host.history.recordEvent({ itemId, runId: item.runId, fromState: item.state, toState: item.state, reason: USAGE_WAIT_CLEARED, detailHead: null, round: item.round, tokens: 0 });
    }
  }

  /** End this item's wait at `endedAt`. A plain wait is reported; a stretch carries on until a session starts or it is cleared. */
  private finish(itemId: string, endedAt: number): void {
    const wait = this.until.get(itemId);
    if (!wait) return;
    this.until.delete(itemId);
    if (!wait.stretch) this.onEnded(itemId, wait.kind, Math.max(0, endedAt - wait.since));
  }

  /** Once for each stretch: record it and tell the run's starting session. The job is not set aside and keeps waiting. */
  private nameLongWait(item: PlanQueueItem, error: PlanQueueSpawnOutOfUsage, kind: UsageWaitKind, now: number): void {
    const reset = openStretchFor(this.host.history, item, holdSource(kind, error.provider))?.lastResetAt ?? null;
    const message = `Plan Queue: ${workSourceFor(item.sourceKind).displayName(item)} has waited ${describeSpan(now - limitStretchStart(this.host.history, item, kind, error.provider, now))} for ${error.provider ?? 'its provider'} to have usage again. `
      + (reset === null ? 'It was never given a time for usage to return. ' : `Usage was due back ${describeSpan(now - reset)} ago. `) + 'It keeps waiting and will start when usage returns.';
    this.host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason: USAGE_WAIT_LONG,
      detailHead: message, round: item.round, tokens: 0 });
    this.host.notifyParent(this.host.getRun(item.runId), message, undefined, true);
  }
}
