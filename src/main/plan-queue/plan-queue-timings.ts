/**
 * Plan Queue timings: the measurements "Queue health" is computed from.
 *
 * Each one is a row in `plan_queue_item_events` with its own `reason`, so no new table exists. The row's states are
 * the item's current state (like `checklist-run`), which is why decision code that reads event history skips these
 * reasons (`NOT_TIMING_SQL`): a timing row is a measurement, never a state change. Measurement is best effort: a
 * failed write is logged and never changes what the queue does.
 */
import os from 'node:os';
import { getLogger } from '../logging/logger';
import type { PlanQueueCheckWait, PlanQueueItemState } from '@contracts/schemas/plan-queue';
import type { PlanQueueHistoryStore } from './plan-queue-history-store';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueItem } from './plan-queue.types';

const logger = getLogger('PlanQueueTimings');

/** Event reasons that carry a timing. Payloads are JSON in `detail_head` (bounded, path-free). */
export const TIMING_REASONS = {
  /** `{ role: 'worker' | 'checker', instanceId, provider, model, phase?, where?, label? }` */
  sessionStart: 'session-start',
  /** `{ role, instanceId }` */
  sessionEnd: 'session-end',
  /** `{ kind: 'worker' | 'check', waitedMs, freeToStartMs }`: time an item was ready but every slot was taken. */
  slotWait: 'slot-wait',
  /**
   * `{ kind: 'worker' | 'check', waitedMs }`: time an item waited for provider usage to come back. A wait at a start is
   * one row for the whole stretch (see `closeUsageStretch`); a limit hit in the middle of a turn writes one for each hold.
   */
  usageWait: 'usage-wait',
  /** `{ resetAt }` (epoch ms): a reset time the usage check gave during a stretch of waiting. Hidden, so the history never shows it. */
  usageWaitReset: 'usage-wait-reset',
  /** `{ source }` (`worker:<provider>` or `check:<provider>`): whose wait a stretch at starts is, written when it opens. Hidden like the reset. */
  usageWaitSource: 'usage-wait-source',
  /** `{ outcome, syncMs?, mergeCheckMs?, commitCheckMs?, publishMs?, totalMs, loadStart?, loadEnd? }` (loads are the 1-minute average) */
  landing: 'landing-timing',
  /** `{}`: the item's turn in the one-at-a-time landing line began; until then it was waiting behind another landing. */
  landingStart: 'landing-start',
  /** `{ where: 'here' | 'computer', label?, note }`: where a job's work runs and, when it runs here by refusal, why. */
  placement: 'job-placement',
} as const;
export type PlanQueueTimingReason = (typeof TIMING_REASONS)[keyof typeof TIMING_REASONS];

/** Ordinary history events (not timing rows) that mark a stretch of waiting for usage: it began, and it came to be named as long. */
export const USAGE_WAIT_BEGAN = 'usage-wait-began';
export const USAGE_WAIT_LONG = 'usage-wait-long';
/** Ordinary history events: a job moved to another provider after two hours without usage, and a wait for an account that nothing could take over. */
export const USAGE_MOVED = 'usage-moved';
export const USAGE_WAIT_ACCOUNT_NONE = 'usage-wait-account-none';
/** Ordinary history event: James's Pause or Resume cleared a wait, so the limits before it no longer count toward a move. */
export const USAGE_WAIT_CLEARED = 'usage-wait-cleared';

const TIMING_REASON_LIST = Object.values(TIMING_REASONS);
const SQL_LIST = TIMING_REASON_LIST.map(reason => `'${reason}'`).join(', ');
/** Condition for queries that read state history: a timing row is not a state change. */
export const notTimingSql = (column = 'reason') => `(${column} IS NULL OR ${column} NOT IN (${SQL_LIST}))`;
export const NOT_TIMING_SQL = notTimingSql();

interface TimedItem { id: string; runId: string; state: PlanQueueItemState; round: number }

/** Write one timing row. Never throws: losing a measurement must not park or stall an item. */
export function recordTiming(history: Pick<PlanQueueHistoryStore, 'recordEvent'>, item: TimedItem, reason: PlanQueueTimingReason,
  detail: Record<string, string | number | null | undefined>): void {
  try {
    const clean = Object.fromEntries(Object.entries(detail).filter(([, value]) => value !== undefined));
    history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason,
      detailHead: JSON.stringify(clean), round: item.round, tokens: 0 });
  } catch (error) {
    logger.warn('Plan queue: recording a timing failed', { itemId: item.id, reason, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Same, for a caller that has only the item's id. An item that is gone has nothing to measure. */
export function recordItemTiming(host: Pick<PlanQueueFlowHost, 'getItem' | 'history'>, itemId: string, reason: PlanQueueTimingReason,
  detail: Record<string, string | number | null | undefined>): void {
  let item: TimedItem;
  try { item = host.getItem(itemId); } catch { return; }
  recordTiming(host.history, item, reason, detail);
}

/** A worker or checker session began. `provider` and `model` are what the queue asked for or the session reported. */
export function recordSessionStart(host: Pick<PlanQueueFlowHost, 'getItem' | 'history' | 'remote'>, itemId: string, role: 'worker' | 'checker',
  instanceId: string, provider: string | null | undefined, model: string | null | undefined): void {
  closeUsageStretch(host, itemId, role === 'worker' ? 'worker' : 'check');
  // A read-only session id reserves a place. Only the bound response confirms execution.
  const pending = instanceId.startsWith('queue-readonly-');
  let item;
  try { item = host.getItem(itemId); } catch { return; }
  const label = role === 'worker' && item.remote?.instanceId === instanceId ? item.remote.label : undefined;
  recordTiming(host.history, item, TIMING_REASONS.sessionStart, { role, instanceId, provider: provider ?? null, model: model ?? null,
    ...(host.remote && (pending ? { phase: 'reserved' } : { phase: 'started', where: label ? 'computer' : 'here', label })) });
}

/**
 * Ends the item's stretch of waiting for usage, if one is open, with one `usage-wait` row covering the whole stretch.
 * With none open it does nothing, so any session that starts or any clear of the wait may call it.
 */
export function closeUsageStretch(host: Pick<PlanQueueFlowHost, 'getItem' | 'history'>, itemId: string, kind: 'worker' | 'check',
  now = Date.now()): void {
  const stretch = host.history.openUsageStretchAt(itemId);
  if (stretch) recordItemTiming(host, itemId, TIMING_REASONS.usageWait, { kind, waitedMs: Math.max(0, now - stretch.startedAt) });
}

/** Runs while a session is being stopped, so like every timing write it must never throw into the stop. */
export function recordSessionEnd(host: Pick<PlanQueueFlowHost, 'getItem' | 'history' | 'roleOf'>, instanceId: string): void {
  try {
    const role = host.roleOf(instanceId);
    if (role?.role !== 'worker' && role?.role !== 'verifier') return;
    recordItemTiming(host, role.itemId, TIMING_REASONS.sessionEnd, { role: role.role === 'worker' ? 'worker' : 'checker', instanceId });
  } catch (error) {
    logger.warn('Plan queue: recording a session end failed', { instanceId, error: error instanceof Error ? error.message : String(error) });
  }
}

export type LandingPhase = 'sync' | 'mergeCheck' | 'commitCheck' | 'publish';

/**
 * Times the parts of one landing attempt: bringing the base branch in, the checks after that merge, the repository's
 * pre-commit check and the move onto the base branch. The machine's load is read at the start and end of the
 * pre-commit check, the step that times out when the machine is busy.
 */
export class LandingTimer {
  readonly phaseMs: Partial<Record<LandingPhase, number>> = {};
  hookLoad: { start: number; end: number } | null = null;
  private readonly startedAt: number;

  constructor(private readonly now: () => number = Date.now, private readonly load: () => number = () => os.loadavg()[0] ?? 0) {
    this.startedAt = now();
  }

  async measure<T>(phase: LandingPhase, run: () => Promise<T>): Promise<T> {
    const began = this.now();
    const loadStart = phase === 'commitCheck' ? this.load() : 0;
    try { return await run(); }
    finally {
      this.phaseMs[phase] = (this.phaseMs[phase] ?? 0) + Math.max(0, this.now() - began);
      if (phase === 'commitCheck') this.hookLoad = { start: loadStart, end: this.load() };
    }
  }

  /** Nothing measured means the attempt ended before any step ran (already landed, stray history): no row. */
  detail(outcome: string): Record<string, string | number> | null {
    if (!Object.keys(this.phaseMs).length) return null;
    const round = (value: number) => Math.round(value * 100) / 100;
    const phases = Object.fromEntries(Object.entries(this.phaseMs).map(([phase, ms]) => [`${phase}Ms`, ms]));
    return { outcome, ...phases, totalMs: Math.max(0, this.now() - this.startedAt),
      ...(this.hookLoad ? { loadStart: round(this.hookLoad.start), loadEnd: round(this.hookLoad.end) } : {}) };
  }
}

export type CheckWait = PlanQueueCheckWait | { routeWait: string };

/**
 * Slot waits, in memory. An item is "waiting for a slot" only while the scheduler had it ready and no slot was free:
 * every item exists from the start of a run, so time since creation is not a wait. A wait in progress when the app
 * stops is not recorded; nothing else depends on it.
 *
 * `freeToStartMs` is how long after a slot freed up the waiting item started: the scheduler's own delay, which the
 * Plan Queue targets set at under a minute.
 */
export class PlanQueueSlotWaits {
  private readonly blockedSince = new Map<string, number>();
  private readonly checkWaits = new Map<string, CheckWait>();
  private readonly lineTimes = new Map<string, number>();
  private readonly freedAt: Record<'worker' | 'check', number> = { worker: 0, check: 0 };

  constructor(private readonly history: Pick<PlanQueueHistoryStore, 'recordEvent' | 'readyForChecksAt'>, private readonly now: () => number = Date.now) {}

  /** The scheduler had this item ready and no slot free. Only the first call starts the clock. */
  blocked(itemId: string): void { if (!this.blockedSince.has(itemId)) this.blockedSince.set(itemId, this.now()); }

  /** When the scheduler first found this item ready with no slot free, if it has. Saves to the item don't move it. */
  waitingSince(itemId: string): number | undefined { return this.blockedSince.get(itemId); }

  /**
   * This job's place in the line for checks: the longest wait goes first. It comes from the saved history, so a restart
   * or a pause doesn't move the job back. `updatedAt` would: recovery rewrites it for every held job.
   */
  inLineSince(item: Pick<PlanQueueItem, 'id' | 'updatedAt'>): number {
    const at = this.lineTimes.get(item.id) ?? this.history.readyForChecksAt(item.id) ?? item.updatedAt;
    this.lineTimes.set(item.id, at);
    return at;
  }

  /** Why the scheduler's latest pass left this item's checks unstarted. True when that changed, so the screen can be told. */
  explain(itemId: string, why: CheckWait): boolean {
    const previous = this.checkWaits.get(itemId);
    if (previous === why || typeof previous === 'object' && typeof why === 'object' && previous.routeWait === why.routeWait) return false;
    this.checkWaits.set(itemId, why);
    return true;
  }

  whyWaiting(itemId: string): CheckWait | undefined { return this.checkWaits.get(itemId); }

  /** A slot of this kind opened: an item left the states that hold one. */
  freed(kind: 'worker' | 'check'): void { this.freedAt[kind] = this.now(); }

  /** The scheduler started this item. Records a wait only if it was blocked first. */
  started(item: TimedItem, kind: 'worker' | 'check'): void {
    const since = this.blockedSince.get(item.id);
    this.blockedSince.delete(item.id);
    this.checkWaits.delete(item.id);
    this.lineTimes.delete(item.id);
    if (since === undefined) return;
    const at = this.now();
    const freed = this.freedAt[kind];
    recordTiming(this.history, item, TIMING_REASONS.slotWait, { kind, waitedMs: Math.max(0, at - since),
      freeToStartMs: freed >= since ? Math.max(0, at - freed) : null });
  }

  /** An item in a paused run is not waiting: after the pause its wait is timed from then. Its place in the line stays. */
  paused(itemId: string): void { this.blockedSince.delete(itemId); }

  /** Forget items that are no longer waiting for a start (parked, skipped, run ended). */
  prune(stillWaiting: ReadonlySet<string>): void {
    for (const id of this.blockedSince.keys()) if (!stillWaiting.has(id)) this.blockedSince.delete(id);
    for (const id of this.checkWaits.keys()) if (!stillWaiting.has(id)) this.checkWaits.delete(id);
    for (const id of this.lineTimes.keys()) if (!stillWaiting.has(id)) this.lineTimes.delete(id);
  }
}
