import { MailWatchRequestSchema } from '@contracts/schemas/mail-watch';
import type {
  MailApprovedFields, MailCaller, MailCollection, MailCoverage, MailDeliveryResult, MailMatchSummary, MailSourceStatus, MailWatchReceipt, MailWatchRequest, MailWatchService,
} from '../../shared/types/mail-watch.types';
import type { MailHomeBases } from '../home-base/home-base-service';
import type { MailDeliveryItem, MailDeliveryStore } from './mail-delivery-store';
import type { MailJobStore } from './mail-job-store';
import { buildOutcomeOf, looksLikeSignInMessage } from './mail-matcher';
import { MailRefusal } from './mail-refusal';
import type { MailReaders } from './mail-source';
import { KEPT_BACK, keptBackReason, toScope, toSummary, type MailSourceRow } from './mail-watch-rows';
import type { MailWatchStore } from './mail-watch-store';

/** What a home base does for this computer when it is the one reading a folder. */
export interface MailRemoteReader {
  /** Something about this computer's waits changed and should be passed on. */
  sync(): void;
  /** The network is back. */
  reconnected(): void;
  /** Asks again which folders this computer may use. */
  refreshFolders(): void;
  homeBases(): MailHomeBases;
  readMatch(remoteMatchId: string, signal: AbortSignal): Promise<Omit<MailApprovedFields, 'matchId' | 'messageId'>>;
}

export interface MailWatchServiceDeps {
  store: MailWatchStore;
  deliveries: MailDeliveryStore;
  jobs: MailJobStore;
  readers: MailReaders;
  /** The operator's permission for this folder still stands, and this caller may use the mailbox behind it. */
  mayUse(caller: MailCaller, source: MailSourceRow): boolean;
  /** This caller already has the mailbox's own read tools, so naming the message gives it nothing new. */
  hasMailbox(caller: MailCaller, source: MailSourceRow): boolean;
  /** Undefined while this computer reads its own mail. */
  remote(): MailRemoteReader | undefined;
  /** "Pause everything" is on. */
  isPaused(): boolean;
  wake(): void;
  now?: () => number;
}

const NOT_YOURS = 'There is no such email wait or match for this session.';

/** The one way in for sessions, jobs, paired computers and the window. Every answer is limited to the caller's own. */
export class LocalMailWatchService implements MailWatchService {
  constructor(private readonly deps: MailWatchServiceDeps) {}

  /** Folders this caller could wait on now. */
  mailboxesFor(caller: MailCaller): MailSourceStatus[] {
    return this.deps.store.listSources().filter(({ scopeRef, mode }) => {
      const source = this.deps.store.getSource(scopeRef);
      return mode === 'live' && source !== undefined && this.deps.mayUse(caller, source);
    });
  }

  /** A caller asked for a mailbox it can't see. The home base may have allowed it since it was last asked. Null when it can't help. */
  lookForMailboxes(): MailHomeBases | null {
    const remote = this.deps.isPaused() ? undefined : this.deps.remote();
    remote?.refreshFolders();
    return remote?.homeBases() ?? null;
  }

  /** What has stopped this folder from being read on purpose, if anything has. */
  pausedBy(source: { paused: boolean | number }): 'everything' | 'folder' | null {
    return this.deps.isPaused() ? 'everything' : source.paused ? 'folder' : null;
  }

  register(caller: MailCaller, input: MailWatchRequest): MailWatchReceipt {
    // James may set rules up on a folder before he turns it on.
    if (caller.kind !== 'operator') this.usable(caller, input.scopeRef);
    if (caller.kind === 'job') throw new MailRefusal('A scheduled job ends with its session, so it can\'t wait for an email. Add an email rule to the job in Automations instead.');
    if (caller.kind !== 'operator' && input.route !== 'wait') throw new MailRefusal('Only the Automations page can add an ongoing email rule.');
    const request = MailWatchRequestSchema.safeParse(input);
    if (!request.success) throw new MailRefusal(request.error.issues[0]?.message ?? 'This email wait is not complete.');
    const repeated = this.deps.store.findWatch(caller.ownerKey, request.data.requestKey) !== undefined;
    const receipt = this.deps.store.register(caller, request.data, this.now());
    if (repeated) this.reliedOnAgain(caller);
    this.changed();
    return receipt;
  }

  status(caller: MailCaller, watchId: string): MailWatchReceipt {
    const receipt = this.own(caller, watchId);
    this.reliedOnAgain(caller);
    return receipt;
  }

  waits(caller: MailCaller): MailWatchReceipt[] {
    this.reliedOnAgain(caller);
    return this.deps.store.listWatches({ ownerKey: caller.ownerKey });
  }

  cancel(caller: MailCaller, watchId: string, end: 'cancelled' | 'session-ended' = 'cancelled'): MailWatchReceipt {
    this.own(caller, watchId);
    const receipt = this.deps.store.cancelWatch(watchId, this.now(), end);
    this.changed();
    return receipt;
  }

  collect(caller: MailCaller): MailCollection {
    if (caller.kind === 'job') {
      const items = this.runItems(caller);
      return { batchId: items[0]?.batch_id ?? null, items: items.map((item) => this.summaryOf(item)), coverage: this.coverageFor(caller), moreWaiting: this.deps.jobs.leftForNextReview(caller.runId!, this.now()) };
    }
    const now = this.now();
    const items = this.deps.deliveries.openForSession(caller.ownerKey);
    // Collecting them is proof that they arrived, whatever became of the message that announced them.
    for (const batchId of new Set(items.filter((item) => item.state !== 'received').map((item) => item.batch_id!))) this.deps.deliveries.confirmReceived(batchId, now);
    return { batchId: items[0]?.batch_id ?? null, items: items.map((item) => ({ ...toSummary(item), state: 'received' })) };
  }

  async readMatch(caller: MailCaller, matchId: string, signal: AbortSignal): Promise<MailApprovedFields> {
    const item = this.ownItem(caller, matchId);
    const source = this.usable(caller, item.source_id);
    const kept = keptBackReason(item);
    if (kept) throw new MailRefusal(`Harness will not open this email, because ${KEPT_BACK[kept]}. Tell the user it came, so that they can look in the mailbox, and report it as handled.`);
    const handle = this.deps.deliveries.handle(item);
    if (source.remote_ref !== null) {
      const remote = this.deps.remote();
      if (!item.remote_id || !remote) throw new MailRefusal('The home base that read this email is not connected.');
      const fields = await remote.readMatch(item.remote_id, signal);
      this.usable(caller, item.source_id);
      this.ownItem(caller, matchId);
      return { ...fields, matchId };
    }
    if (!handle) throw new MailRefusal('This email has already been dealt with.');
    const envelope = await this.deps.readers[source.provider]?.readOne(toScope(source), handle.messageId, signal);
    // Permission, the rule and the match can all have changed while the mailbox answered.
    this.usable(caller, item.source_id);
    this.ownItem(caller, matchId);
    // Deferred email joins the next scheduled review, which could open it no better. Elsewhere it goes to a person or stays with the session.
    const report = caller.kind === 'job' && this.deps.jobs.reviewOfRun(caller.runId!) ? 'handled' : 'deferred';
    if (!envelope) throw new MailRefusal(`This email is no longer in the watched folder. Tell the user, and report it as ${report}.`);
    if (looksLikeSignInMessage(envelope.subject)) throw new MailRefusal(`This email may hold a sign-in code, so Harness will not open it here. Tell the user, and report it as ${report}.`);
    const reference = handle.reference && envelope.subject?.toLowerCase().includes(handle.reference.toLowerCase()) ? handle.reference : null;
    return {
      matchId, purpose: item.watch_purpose, receivedAt: envelope.receivedAt, reference,
      buildOutcome: item.watch_purpose === 'build' ? (reference ? buildOutcomeOf(envelope.subject) : 'unknown') : null,
      ...(this.deps.hasMailbox(caller, source) ? { messageId: handle.messageId } : {}),
    };
  }

  acknowledge(caller: MailCaller, result: MailDeliveryResult): void {
    for (const { matchId } of result.items) if (this.ownItem(caller, matchId).batch_id !== result.batchId) throw new MailRefusal(NOT_YOURS);
    if (caller.kind === 'job') this.deps.jobs.recordOutcomes(caller.runId!, result.items, this.now());
    else this.deps.deliveries.settleForSession(caller.ownerKey, result.items, this.now());
    this.changed();
  }

  /** A turn that asks about its waits, or repeats one, is told it can finish and be woken, so a match has to start the session again. */
  private reliedOnAgain(caller: MailCaller): void {
    if (caller.kind === 'session') this.deps.deliveries.setMovedOn(caller.ownerKey, false, this.now());
  }

  /** How completely each folder behind a scheduled review was read before its cut-off. */
  private coverageFor(caller: MailCaller): MailCoverage[] | undefined {
    const review = this.deps.jobs.reviewOfRun(caller.runId!);
    return review?.map(({ sourceId, coveredThrough, complete }) => ({ mailbox: this.deps.store.getSource(sourceId)?.label ?? 'A removed mailbox', coveredThrough, complete }));
  }

  private runItems(caller: MailCaller): MailDeliveryItem[] {
    return caller.runId ? this.deps.jobs.itemsOfRun(caller.runId, this.now()) : [];
  }

  private own(caller: MailCaller, watchId: string): MailWatchReceipt {
    const watch = this.deps.store.getWatch(watchId);
    if (!watch || (caller.kind !== 'operator' && watch.owner_key !== caller.ownerKey)) throw new MailRefusal(NOT_YOURS);
    return this.deps.store.receipt(watchId)!;
  }

  private summaryOf(item: MailDeliveryItem): MailMatchSummary {
    const reason = keptBackReason(item);
    return { ...toSummary(item), ...(reason ? { keptBack: { reason, mailbox: this.deps.store.getSource(item.source_id)?.label ?? 'A removed mailbox' } } : {}) };
  }

  private ownItem(caller: MailCaller, matchId: string): MailDeliveryItem {
    const item = this.deps.deliveries.item(matchId);
    const owned = item && (caller.kind === 'job' ? caller.runId !== undefined && item.run_id === caller.runId
      : item.owner_key === caller.ownerKey && item.batch_id !== null);
    if (!item || !owned || ['cancelled', 'observed', 'review'].includes(item.state)) throw new MailRefusal(NOT_YOURS);
    return item;
  }

  private usable(caller: MailCaller, scopeRef: string): MailSourceRow {
    const source = this.deps.store.getSource(scopeRef);
    if (!source || source.mode === 'off' || !this.deps.mayUse(caller, source)) throw new MailRefusal('This session may not use that mailbox, or watching it is switched off.');
    return source;
  }

  private changed(): void {
    this.deps.remote()?.sync();
    this.deps.wake();
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
}
