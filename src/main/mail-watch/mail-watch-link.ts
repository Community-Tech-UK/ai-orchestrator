import { MAIL_LINK_OPERATIONS, MAIL_LINK_PAGE_ITEMS, MAIL_LINK_TOO_OLD, MAIL_LINK_VERSION, type MailLinkOperation, type MailLinkReply, type MailLinkRequest } from '@contracts/schemas/mail-watch';
import type { MailApprovedFields } from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { HomeBaseRefusedError, type HomeBaseService, type MailHomeBases } from '../home-base/home-base-service';
import { getLogger } from '../logging/logger';
import { MailRefusal } from './mail-refusal';
import { MailRemoteStore, REMOTE_EXPIRY_GRACE_MS } from './mail-remote-store';
import type { MailRemoteReader } from './mail-watch-service';
import type { MailWatchStore } from './mail-watch-store';

const logger = getLogger('MailWatchLink');
const CHECK_MS = 15_000;
const FAST_CHECK_MS = 5_000;
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 15 * 60_000;
/** The timer never sleeps longer, so a clock change or a missed signal can't strand a wait, and a home base paired later is noticed. */
const LONGEST_SLEEP_MS = 60_000;
const PAGES_PER_TURN = 20;
/** With nothing waiting, how often to ask which folders this computer may use. Otherwise a session would never hear of a new one. */
const FOLDERS_EVERY_MS = 5 * 60_000;

export interface MailWatchLinkDeps {
  db: SqliteDriver;
  store: MailWatchStore;
  homeBases: Pick<HomeBaseService, 'mailWatchHomeBases' | 'mailWatch'>;
  /** "Pause everything" stops asking and sending. Deadlines still pass. */
  isPaused(): boolean;
  /** Something may be ready for a session here. */
  wake(): void;
  now?: () => number;
  random?: () => number;
}

interface HomeBaseState {
  nextAt: number;
  failures: number;
  wantFolders: boolean;
  foldersDueAt: number;
  /** Waits it can't take at the moment, and when to offer each one again. */
  refused: Map<string, number>;
}

class PausedError extends Error {}

/**
 * Laptop side of a wait on a mailbox the home base reads. One loop asks; the home base never calls here. It registers
 * and ends waits, collects what arrived, says what was saved and reports what became of it, repeating each until told.
 */
export class MailWatchLink implements MailRemoteReader {
  private readonly remote: MailRemoteStore;
  private readonly states = new Map<string, HomeBaseState>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerDueAt = Infinity;
  private turn: Promise<void> | null = null;
  private stopping = new AbortController();
  private running = false;
  private listUnreadable = false;
  /** Counts local changes, so one made during an exchange gets another. */
  private changes = 0;
  /** When this computer last came back. A deadline that passed while it was away isn't given up until it has tried. */
  private tryingSince = 0;

  constructor(private readonly deps: MailWatchLinkDeps) {
    this.remote = new MailRemoteStore(deps.db, deps.store);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = new AbortController();
    this.reconnected();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.clearTimer();
    this.stopping.abort();
    await this.turn;
  }

  sync(): void {
    this.changes += 1;
    for (const state of this.states.values()) state.nextAt = this.now();
    this.tick();
  }

  /** The network or this computer is back, or "Pause everything" was switched off. */
  reconnected(): void {
    this.tryingSince = this.now();
    for (const state of this.states.values()) state.failures = 0;
    this.refreshFolders();
  }

  /** Asks each home base again which folders this computer may use. Also finds a newly paired one. */
  refreshFolders(): void {
    for (const state of this.states.values()) { state.wantFolders = true; state.refused.clear(); }
    this.sync();
  }

  homeBases(): MailHomeBases { return this.deps.homeBases.mailWatchHomeBases(); }

  async readMatch(remoteMatchId: string, signal: AbortSignal): Promise<Omit<MailApprovedFields, 'matchId' | 'messageId'>> {
    const homeBase = this.remote.homeBaseOf(remoteMatchId);
    if (!homeBase) throw new MailRefusal('The home base that read this email is not connected.');
    const { purpose, receivedAt, reference, buildOutcome } = await this.call(homeBase, 'read-match', { matchId: remoteMatchId }, signal);
    return { purpose, receivedAt, reference, buildOutcome };
  }

  private tick(): void {
    if (!this.running || this.turn) return;
    this.clearTimer();
    this.turn = this.run().then(() => 0, (error: unknown) => {
      logger.error('Email waits could not be shared with the home base', error instanceof Error ? error : undefined);
      return LONGEST_SLEEP_MS;
    }).then((atLeast) => {
      this.turn = null;
      this.schedule(atLeast);
    });
  }

  private async run(): Promise<void> {
    const { names, fault } = this.homeBases();
    let changed = (names === null) !== this.listUnreadable;
    if (names === null && changed) {
      logger.warn('Email waits can\'t be shared with a home base', { reason: fault });
      this.remote.markUnreachable(null, false, this.now());
    }
    this.listUnreadable = names === null;
    if (names) {
      if (changed) for (const state of this.states.values()) Object.assign(state, { wantFolders: true, nextAt: this.now() });
      for (const name of this.states.keys()) if (!names.includes(name)) this.states.delete(name);
      changed = this.remote.dropMissing(names, this.now()) || changed;
    }
    for (const name of names ?? []) {
      const state = this.stateOf(name);
      if (this.deps.isPaused() || !this.isDue(name, state)) continue;
      changed = true;
      await this.exchange(name, state);
      if (!this.running) return;
    }
    // A pairing removed while its answer was on the way must not deliver that answer.
    const stillPaired = changed ? this.homeBases().names : null;
    if (stillPaired) this.remote.dropMissing(stillPaired, this.now());
    const givenUp = this.givenUpBefore();
    if (givenUp !== null && this.remote.expireUnanswered(givenUp, this.now()) > 0) changed = true;
    if (changed) this.deps.wake();
  }

  private isDue(name: string, state: HomeBaseState): boolean {
    // One last try before a wait is reported as unanswered.
    const deadline = this.remote.nextDeadline();
    const givenUp = this.givenUpBefore();
    if (deadline !== null && givenUp !== null && deadline <= givenUp && this.remote.waiting(name)) return true;
    if (state.nextAt > this.now()) return false;
    if (state.foldersDueAt <= this.now()) state.wantFolders = true;
    if (state.wantFolders || this.remote.hasWork(name)) return true;
    state.nextAt = state.foldersDueAt;
    return false;
  }

  private async exchange(name: string, state: HomeBaseState): Promise<void> {
    const { changes } = this;
    const { wantFolders } = state;
    state.wantFolders = false;
    try {
      // Endings go first, so nothing cancelled here is collected.
      for (const { requestKey, end } of this.remote.unsentEnds(name)) {
        await this.call(name, 'cancel', { requestKey, end });
        this.remote.endSent(requestKey);
      }
      for (const batchId of this.remote.unconfirmed(name)) await this.confirm(name, batchId);
      for (let items = this.unreported(name); items.length > 0; items = this.unreported(name)) {
        await this.settled(this.call(name, 'acknowledge', { items }));
        this.remote.reported(items);
      }
      await this.registerWaits(name, state);
      if (this.remote.waiting(name)) await this.collect(name);
      else if (wantFolders) this.remote.mirrorFolders(name, (await this.call(name, 'folders', {})).folders, this.now());
      state.failures = 0;
      const waiting = this.remote.waiting(name);
      const now = this.now();
      if (waiting || wantFolders) state.foldersDueAt = now + FOLDERS_EVERY_MS;
      state.nextAt = changes !== this.changes ? now : waiting ? now + (waiting.fastUntil > now ? FAST_CHECK_MS : CHECK_MS) : state.foldersDueAt;
    } catch (error) {
      state.wantFolders ||= wantFolders;
      if (this.running) this.recordFailure(name, state, error);
    }
  }

  private async registerWaits(name: string, state: HomeBaseState): Promise<void> {
    for (const wait of this.remote.unregistered(name, this.now())) {
      const { requestKey } = wait;
      if ((state.refused.get(requestKey) ?? 0) > this.now()) continue;
      try {
        const { watchId } = await this.call(name, 'register', wait);
        state.refused.delete(requestKey);
        this.remote.registered(requestKey, watchId, this.now());
      } catch (error) {
        if (!(error instanceof HomeBaseRefusedError)) throw error;
        // It has been out of reach since the wait was asked for, and will never look back that far.
        if (error.status === MAIL_LINK_TOO_OLD) this.remote.endUnchecked(requestKey, this.now());
        else if (error.status === 404 || error.status === 409) state.refused.set(requestKey, this.now() + FOLDERS_EVERY_MS);
        else throw error;
      }
    }
  }

  /** Saved here first, confirmed second. A lost confirmation brings the same batch back, which then changes nothing. */
  private async collect(name: string): Promise<void> {
    for (let page = 0; page < PAGES_PER_TURN; page += 1) {
      const { batch, more, waits, folders } = await this.call(name, 'pull', {});
      if (batch) {
        this.remote.saveBatch(name, batch, this.now());
        await this.confirm(name, batch.batchId);
      }
      if (batch && more) continue;
      this.remote.applyStates(name, waits, this.now());
      this.remote.mirrorFolders(name, folders, this.now());
      return;
    }
  }

  private async confirm(name: string, batchId: string): Promise<void> {
    const reply = await this.settled(this.call(name, 'confirm', { batchId }));
    this.remote.confirmed(batchId, reply?.withdrawn ?? [], this.now());
    // The folder list that came with the batch is out of date too.
    if (reply?.withdrawn.length) this.refreshFolders();
  }

  private unreported(name: string) { return this.remote.unreported(name, MAIL_LINK_PAGE_ITEMS); }

  /** Null when the home base answered that it can't: asking again would get the same answer. */
  private async settled<T>(answer: Promise<T>): Promise<T | null> {
    return answer.catch((error: unknown) => {
      if (error instanceof HomeBaseRefusedError && (error.status === 404 || error.status === 409)) return null;
      throw error;
    });
  }

  private async call<O extends MailLinkOperation>(name: string, operation: O, body: Omit<MailLinkRequest<O>, 'v'>, signal?: AbortSignal): Promise<MailLinkReply<O>> {
    if (!signal && this.deps.isPaused()) throw new PausedError();
    const stopping = this.stopping.signal;
    const reply = await this.deps.homeBases.mailWatch(name, operation, { v: MAIL_LINK_VERSION, ...body }, signal ? AbortSignal.any([signal, stopping]) : stopping);
    stopping.throwIfAborted();
    const parsed = MAIL_LINK_OPERATIONS[operation].reply.safeParse(reply);
    if (!parsed.success) throw new MailRefusal(`The answer from ${name} was not understood. Update Harness on both computers.`);
    return parsed.data as MailLinkReply<O>;
  }

  private recordFailure(name: string, state: HomeBaseState, error: unknown): void {
    const now = this.now();
    if (error instanceof PausedError) return;
    if (error instanceof HomeBaseRefusedError && error.status === 403) {
      // It answered, and this computer may use none of its mail.
      this.remote.mirrorFolders(name, [], now);
      Object.assign(state, { failures: 0, nextAt: now + FOLDERS_EVERY_MS, wantFolders: false, foldersDueAt: now + FOLDERS_EVERY_MS } satisfies Omit<HomeBaseState, 'refused'>);
      return;
    }
    // An answer that wasn't understood is a refusal here too.
    this.remote.markUnreachable(name, error instanceof HomeBaseRefusedError || error instanceof MailRefusal, now);
    const backoff = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(state.failures, 10));
    state.nextAt = now + Math.min(LONGEST_RETRY_MS, backoff * (0.8 + 0.4 * (this.deps.random?.() ?? Math.random())));
    // One line per outage, not one per retry.
    if (state.failures === 0) logger.warn('Could not reach the home base about email waits', { homeBase: name, error: error instanceof Error ? error.message : 'unknown' });
    state.failures += 1;
  }

  private schedule(atLeast: number): void {
    if (!this.running) return;
    const now = this.now();
    const deadline = this.remote.nextDeadline();
    const turns = [...this.states.values()].map((state) => state.nextAt);
    // Turns nobody can take yet are looked at again only at the usual pace.
    const times = this.deps.isPaused() || this.listUnreadable ? turns.map(() => now + LONGEST_SLEEP_MS) : turns;
    if (deadline !== null) times.push(Math.max(deadline, this.tryingSince) + REMOTE_EXPIRY_GRACE_MS);
    const delay = Math.max(10, atLeast, Math.min(LONGEST_SLEEP_MS, ...times.map((at) => at - now)));
    this.timerDueAt = now + delay;
    this.timer = setTimeout(() => {
      // Asleep since: treat it as having just come back, even if nobody says so.
      if (this.now() - this.timerDueAt > LONGEST_SLEEP_MS) this.tryingSince = this.now();
      this.tick();
    }, delay);
    this.timer.unref?.();
  }

  /** Waits whose deadline is before this have gone unanswered for long enough. Null just after coming back. */
  private givenUpBefore(): number | null {
    const before = this.now() - REMOTE_EXPIRY_GRACE_MS;
    return this.tryingSince <= before ? before : null;
  }

  private stateOf(name: string): HomeBaseState {
    let state = this.states.get(name);
    if (!state) this.states.set(name, state = { nextAt: this.now(), failures: 0, wantFolders: true, foldersDueAt: this.now(), refused: new Map<string, number>() });
    return state;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
}
