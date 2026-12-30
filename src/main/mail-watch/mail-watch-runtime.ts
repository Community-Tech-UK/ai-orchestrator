import { getLogger } from '../logging/logger';
import type { MailEnvelope, MailFolderScope, MailSourceHealth } from '../../shared/types/mail-watch.types';
import { MailSourceError, type MailReaders, type MailSource } from './mail-source';
import type { MailSourceRow } from './mail-watch-rows';
import { MailQueueFullError, type MailReadTarget, type MailWatchStore } from './mail-watch-store';

const logger = getLogger('MailWatch');
const CHECK_MS = 60_000;
const FAST_CHECK_MS = 5_000;
const PAGE_TIMEOUT_MS = 45_000;
const PAGES_PER_TURN = 20;
const FOLDERS_AT_ONCE = 3;
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 15 * 60_000;
/** The timer never sleeps longer than this, so a clock change or a missed signal can't strand a wait. */
const LONGEST_SLEEP_MS = 60_000;
/** A turn this late means the computer was asleep. */
const ASLEEP_AFTER_MS = 2 * LONGEST_SLEEP_MS;
const TRIM_EVERY_MS = 6 * 60 * 60_000;

export interface MailWatchRuntimeDeps {
  store: MailWatchStore;
  sources: MailReaders;
  /** "Pause everything" stops reading and sending. Deadlines still pass. */
  isPaused(): boolean;
  /** Hands over whatever is due and returns when it next has something to do. */
  deliver(now: number): Promise<number | null>;
  /** False only when the computer certainly has no network. */
  isOnline?(): boolean;
  claimForSignIn?: (envelope: MailEnvelope, scope: MailFolderScope) => boolean;
  /** A live sign-in needs its folder read quickly even though no rule is waiting on it. */
  signInScopes?: () => string[];
  /** The network is back after being away. */
  reconnected?(): void;
  /** Something James may be looking at could have changed. */
  changed?(): void;
  now?: () => number;
  random?: () => number;
}

/** The only thing that reads mail. One timer, at most one read per folder, and no AI. */
export class MailWatchRuntime {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly reading = new Map<string, { controller: AbortController; done: Promise<void> }>();
  /** The provider asked for a pause. Waking up early never overrides it. */
  private readonly askedToWait = new Map<string, number>();
  /** Folders whose failure could not even be saved, for example on a full disk. Kept here because nothing else can. */
  private readonly unsaved = new Map<string, { failures: number; until: number }>();
  private failedTurns = 0;
  private retryAll = false;
  /** How far a long look back has got, so that it carries on instead of starting again. */
  private readonly lookedBackTo = new Map<string, MailReadTarget['position']>();
  private delivering: Promise<void> | null = null;
  private deliverAgain = false;
  private nextDelivery: number | null = null;
  /** Folders a scheduled review is waiting for. */
  private readonly wantedNow = new Set<string>();
  private offline = false;
  private lastTurn = 0;
  private awakeSince = 0;
  private lastPaused = 0;
  private failedDeliveries = 0;
  private lastTrim = 0;
  private running = false;

  constructor(private readonly deps: MailWatchRuntimeDeps) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.nextDelivery = this.now();
    this.tick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const active = [...this.reading.values()];
    for (const read of active) read.controller.abort();
    await Promise.allSettled([...active.map((read) => read.done), ...(this.delivering ? [this.delivering] : [])]);
  }

  /** Something changed: a new wait, a reconnection, the computer waking, or a session becoming free. */
  wake(options: { retryNow?: boolean } = {}): void {
    if (!this.running) return;
    if (options.retryNow) this.retryAll = true;
    this.nextDelivery = this.now();
    this.tick();
  }

  /** A scheduled review is about to start and needs these folders read up to now. */
  readNow(scopeRefs: string[]): void {
    for (const scopeRef of scopeRefs) this.wantedNow.add(scopeRef);
    this.tick();
  }

  /** Drops reads for a folder whose permission, pause or owner changed. Their answers would be refused anyway. */
  interrupt(scopeRef: string): void {
    this.reading.get(scopeRef)?.controller.abort();
  }

  /** When this last took a turn, for spotting a reader that has stopped. */
  lastTurnAt(): number { return this.lastTurn; }

  /** Since when it has been free to read: this computer awake, Harness running and nothing paused. */
  ableSince(): number { return Math.max(this.awakeSince, this.lastPaused); }

  private tick(): void {
    if (!this.running) return;
    const now = this.now();
    try {
      if (now - this.lastTurn > ASLEEP_AFTER_MS) this.awakeSince = now;
      this.lastTurn = now;
      if (this.deps.store.expireDue(now, this.awakeSince) > 0) this.nextDelivery = now;
      if (now - this.lastTrim > TRIM_EVERY_MS) { this.lastTrim = now; this.deps.store.trim(now); }
      const wasOffline = this.offline;
      this.offline = this.deps.isOnline?.() === false;
      const reconnected = wasOffline && !this.offline;
      if (reconnected || this.retryAll) {
        this.deps.store.retrySoon(now);
        this.unsaved.clear();
        this.retryAll = false;
      }
      if (reconnected) this.deps.reconnected?.();
      if (this.deps.isPaused()) {
        this.lastPaused = now;
      } else {
        for (const { source, fast } of this.offline ? [] : this.deps.store.readableSources(now, this.deps.signInScopes?.())) {
          if (this.reading.size >= FOLDERS_AT_ONCE) break;
          if (!this.reading.has(source.id) && this.dueAt(source, fast) <= now) this.read(source);
        }
        if (this.nextDelivery !== null && this.nextDelivery <= now) this.runDelivery();
      }
      this.failedTurns = 0;
    } catch (error) {
      this.failedTurns += 1;
      logger.error('Mail watching could not take its turn', error instanceof Error ? error : undefined);
    }
    this.schedule();
  }

  private schedule(): void {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    const now = this.now();
    let next = now + LONGEST_SLEEP_MS;
    try {
      next = Math.min(next, this.deps.store.nextDeadline(now, this.awakeSince) ?? next);
      if (!this.deps.isPaused()) {
        next = Math.min(next, this.delivering ? next : this.nextDelivery ?? next);
        // Offline, the longest sleep decides when to look at the network again.
        for (const { source, fast } of this.offline ? [] : this.deps.store.readableSources(now, this.deps.signInScopes?.())) {
          if (!this.reading.has(source.id) && this.reading.size < FOLDERS_AT_ONCE) next = Math.min(next, this.dueAt(source, fast));
        }
      }
    } catch { /* The next turn reports it. */ }
    // Whatever stopped this turn is still due, so without a pause the next would follow at once.
    const atLeast = this.failedTurns === 0 ? 10 : Math.min(LONGEST_SLEEP_MS, backoffAfter(this.failedTurns - 1));
    this.timer = setTimeout(() => this.tick(), Math.max(atLeast, next - now));
    this.timer.unref?.();
  }

  private dueAt(source: MailSourceRow, fast: boolean): number {
    const held = Math.max(source.retry_at ?? 0, this.askedToWait.get(source.id) ?? 0, this.unsaved.get(source.id)?.until ?? 0);
    if (held > 0) return held;
    if (this.wantedNow.has(source.id)) return 0;
    // A new wait can't be confirmed until its folder has been read, and a part-read folder should be finished.
    if (source.last_attempt_at === null || source.health === 'starting' || source.health === 'resyncing' || source.round_started_at !== null
      || this.deps.store.pendingLookBacks(source.id).length > 0) return 0;
    const interval = source.last_attempt_at + (fast ? FAST_CHECK_MS : CHECK_MS);
    // One last look at the deadline tells "nothing came" apart from "we couldn't check".
    const deadline = this.deps.store.uncheckedDeadline(source.id, this.now());
    return Math.min(interval, deadline ?? interval);
  }

  private read(source: MailSourceRow): void {
    this.wantedNow.delete(source.id);
    const controller = new AbortController();
    const done = this.readFolder(source, controller.signal)
      .then(() => { this.unsaved.delete(source.id); }, (error: unknown) => {
        const failures = this.unsaved.get(source.id)?.failures ?? 0;
        this.unsaved.set(source.id, { failures: failures + 1, until: this.now() + backoffAfter(failures) });
        logger.error('Mail folder check failed', error instanceof Error ? error : undefined, { folder: source.id });
      })
      .finally(() => {
        this.reading.delete(source.id);
        this.deps.changed?.();
        this.tick();
      });
    this.reading.set(source.id, { controller, done });
  }

  private async readFolder(source: MailSourceRow, signal: AbortSignal): Promise<void> {
    const { store } = this.deps;
    let target: MailReadTarget | null = null;
    try {
      const reader = this.deps.sources[source.provider];
      if (!reader) throw new MailSourceError('temporary', 'reader-unavailable');
      for (let page = 0; page < PAGES_PER_TURN; page += 1) {
        target = store.beginRead(source.id, this.now(), this.deps.signInScopes?.().includes(source.id));
        if (!target) return;
        if (page === 0) await this.lookBack(reader, target.scope, signal);
        const { scope, position, rev } = target;
        const answer = await reader.readPage(scope, position, AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]));
        signal.throwIfAborted();
        const claim = this.deps.claimForSignIn;
        const result = store.commitPage({
          scope, expectedRev: rev, page: answer, now: this.now(), ...(claim ? { claimForSignIn: (envelope) => claim(envelope, scope) } : {}),
        });
        if (!result.advanced) return;
        this.askedToWait.delete(source.id);
        if (result.matches > 0 || answer.truncated) this.nextDelivery = this.now();
        if (answer.complete) return;
      }
    } catch (error) {
      if (signal.aborted || !target) { if (!signal.aborted) throw error; return; }
      this.recordFailure(source, target.scope, error);
    }
  }

  private async lookBack(reader: MailSource, scope: MailFolderScope, signal: AbortSignal): Promise<void> {
    for (const { watchId, since } of this.deps.store.pendingLookBacks(scope.scopeRef)) {
      let position = this.lookedBackTo.get(watchId) ?? { since };
      for (let page = 0; page < PAGES_PER_TURN; page += 1) {
        const answer = await reader.readPage(scope, position, AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]));
        signal.throwIfAborted();
        const claim = this.deps.claimForSignIn;
        if (this.deps.store.commitLookBack(watchId, answer.rows, answer.complete, scope, this.now(), claim && ((envelope) => claim(envelope, scope)))) {
          this.lookedBackTo.delete(watchId);
          this.nextDelivery = this.now();
          break;
        }
        position = answer.next;
        this.lookedBackTo.set(watchId, position);
      }
    }
  }

  private recordFailure(source: MailSourceRow, scope: MailFolderScope, error: unknown): void {
    const now = this.now();
    if (error instanceof MailSourceError && error.kind === 'position-lost') this.lookedBackTo.clear();
    if (error instanceof MailSourceError && error.kind === 'position-lost' && source.health !== 'resyncing') {
      logger.info('Mail folder lost its place; reading again from the last complete check', { folder: scope.scopeRef, reason: error.reason });
      this.deps.store.beginResync(scope, now, error.options.identitiesChanged === true);
      this.nextDelivery = now;
      return;
    }
    const known = error instanceof MailSourceError ? error : null;
    const health: MailSourceHealth = error instanceof MailQueueFullError ? 'storage-blocked'
      : known?.kind === 'permission-lost' || known?.kind === 'folder-missing' ? known.kind
        : known ? 'retrying' : isTimeout(error) ? 'retrying' : 'storage-blocked';
    const reason = known?.reason ?? (error instanceof MailQueueFullError ? 'queue-full' : isTimeout(error) ? 'timed-out' : 'could-not-save');
    const jittered = backoffAfter(source.failures) * (0.8 + 0.4 * (this.deps.random?.() ?? Math.random()));
    const asked = known?.options.retryAfterMs ?? null;
    if (asked !== null) this.askedToWait.set(source.id, now + asked);
    this.deps.store.recordFailure(scope, health, reason, now + Math.max(Math.min(jittered, LONGEST_RETRY_MS), asked ?? 0), now);
    // One line per change of state, not one per retry.
    if (source.health !== health) logger.warn('Mail folder could not be checked', { folder: scope.scopeRef, health, reason });
  }

  private runDelivery(): void {
    if (this.delivering) { this.deliverAgain = true; return; }
    this.nextDelivery = null;
    this.delivering = this.deps.deliver(this.now())
      .then((next) => {
        this.failedDeliveries = 0;
        this.nextDelivery = earlier(this.nextDelivery, next);
      })
      .catch((error: unknown) => {
        logger.error('Mail matches could not be handed over', error instanceof Error ? error : undefined);
        this.nextDelivery = this.now() + backoffAfter(this.failedDeliveries);
        this.failedDeliveries += 1;
      })
      .finally(() => {
        this.delivering = null;
        this.deps.changed?.();
        if (this.deliverAgain) { this.deliverAgain = false; this.nextDelivery = this.now(); }
        this.tick();
      });
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
}

/** The wait after this many earlier failures. */
function backoffAfter(failures: number): number {
  return Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(failures, 10));
}

function earlier(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.min(a, b);
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}
