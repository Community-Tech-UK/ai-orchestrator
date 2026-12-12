import type { ClaudeSelfWakeupEvent } from '../cli/adapters/claude-cli-self-wakeup';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import { generateId } from '../../shared/utils/id-generator';
import { getLogger } from '../logging/logger';
import { registerCleanup } from '../util/cleanup-registry';
import { createSelfWakeupTallyStore, type SelfWakeupTallyStore } from './self-wakeup-tally-store';

const logger = getLogger('SelfWakeupTracker');
const EXPIRY_GRACE_MS = 10 * 60_000;
const LOST_WAKEUP_NOTICE = 'Claude stopped running before its wake-up was due, so the wake-up will not happen.';
/** Our due time is stamped when Harness sees the request, a moment after Claude set its timer. */
const WAKE_FIRE_SLACK_MS = 60_000;
/** Claude never wakes sooner than 60 s, so a turn starting this soon after the request is not the wake-up. */
const EARLIEST_WAKE_AFTER_REQUEST_MS = 30_000;

/** A session's pending wake-up time, or null once it has none. */
export type SelfWakeupChangeListener = (sessionId: string, dueAt: number | null) => void;

export class SelfWakeupTracker {
  private static instance: SelfWakeupTracker | null = null;
  private pending = new Map<string, Extract<ClaudeSelfWakeupEvent, { kind: 'requested' }>>();
  private daily = new Map<string, number>();
  private seen = new Map<string, Set<string>>();
  private listeners = new Set<SelfWakeupChangeListener>();
  private timer = setInterval(() => this.expire(Date.now()), 60_000);

  constructor(private readonly store: SelfWakeupTallyStore = createSelfWakeupTallyStore()) {
    this.timer.unref?.();
    for (const [day, count] of Object.entries(store.load())) this.daily.set(day, count);
  }

  static getInstance(): SelfWakeupTracker {
    if (!this.instance) {
      this.instance = new SelfWakeupTracker();
      registerCleanup(() => SelfWakeupTracker._resetForTesting());
    }
    return this.instance;
  }

  static _resetForTesting(): void {
    this.instance?.dispose();
    this.instance = null;
  }

  observe(sessionId: string, event: ClaudeSelfWakeupEvent): void {
    this.expire(Date.now());
    const seen = this.seen.get(sessionId) ?? new Set<string>();
    const key = `${event.kind}:${event.toolUseId}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > 1000) seen.delete(seen.values().next().value!);
    this.seen.set(sessionId, seen);
    if (event.kind === 'stopped') this.clear(sessionId);
    else if (event.kind === 'refused') {
      if (this.pending.get(sessionId)?.toolUseId === event.toolUseId) this.clear(sessionId);
    } else {
      // Copy only the defined safe fields, even if a transport carries extras.
      this.pending.set(sessionId, { kind: 'requested', toolUseId: event.toolUseId, requestedAt: event.requestedAt,
        delaySeconds: event.delaySeconds, dueAt: event.dueAt, reason: event.reason.slice(0, 120) });
      this.notify(sessionId, event.dueAt);
      const day = new Date(event.requestedAt).toISOString().slice(0, 10);
      this.daily.set(day, (this.daily.get(day) ?? 0) + 1);
      this.store.save(Object.fromEntries(this.daily));
    }
    logger.info('Claude self wake-up request', { sessionId, kind: event.kind,
      ...(event.kind === 'requested' ? { dueAt: event.dueAt, delaySeconds: event.delaySeconds } : {}) });
  }

  hasPending(sessionId: string, now = Date.now()): boolean {
    this.expire(now);
    return this.pending.has(sessionId);
  }

  /**
   * A turn that starts once the wake-up is due is that wake-up, so nothing is pending any more. The second condition
   * keeps a wake-up set in the first frame of a turn from being cleared by that same turn starting.
   */
  noteTurnStarted(sessionId: string, now = Date.now()): void {
    const pending = this.pending.get(sessionId);
    if (pending && now >= pending.dueAt - WAKE_FIRE_SLACK_MS
      && now - pending.requestedAt >= EARLIEST_WAKE_AFTER_REQUEST_MS) this.clear(sessionId);
  }

  onChange(listener: SelfWakeupChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  tally(day: string): number { return this.daily.get(day) ?? 0; }

  endSession(sessionId: string, now = Date.now()): OutputMessage | null {
    const pending = this.hasPending(sessionId, now);
    this.clear(sessionId);
    this.seen.delete(sessionId);
    return pending ? { id: generateId(), timestamp: now, type: 'system', content: LOST_WAKEUP_NOTICE } : null;
  }

  dispose(): void { clearInterval(this.timer); this.pending.clear(); this.seen.clear(); this.daily.clear(); this.listeners.clear(); }

  private clear(sessionId: string): void {
    if (this.pending.delete(sessionId)) this.notify(sessionId, null);
  }

  private notify(sessionId: string, dueAt: number | null): void {
    for (const listener of this.listeners) listener(sessionId, dueAt);
  }

  private expire(now: number): void {
    for (const [sessionId, event] of this.pending) {
      if (now >= event.dueAt + EXPIRY_GRACE_MS) { this.clear(sessionId); this.seen.delete(sessionId); }
    }
  }
}

export function getSelfWakeupTracker(): SelfWakeupTracker { return SelfWakeupTracker.getInstance(); }

/** Called before archive/detach, so both terminated and hibernated transcripts keep the notice. */
export function appendLostSelfWakeupNotice(instance: Pick<Instance, 'id' | 'outputBuffer'>): OutputMessage | null {
  const notice = getSelfWakeupTracker().endSession(instance.id);
  if (notice) instance.outputBuffer.push(notice);
  return notice;
}
