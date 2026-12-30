import type { Instance } from '../../shared/types/instance.types';
import type { MailCaller, MailFolderScope } from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { findOpenConversation, type InstanceMailWait, type MailWaitPort } from '../instance/instance-mail-wait';
import { MailDeliveryStore } from './mail-delivery-store';
import { MailJobDelivery, type MailJobPort } from './mail-job-delivery';
import { MailJobStore } from './mail-job-store';
import { nextOpenTime } from './mail-matcher';
import { MailRefusal } from './mail-refusal';
import { MailSourceError, type MailReaders } from './mail-source';
import type { MailSourceRow } from './mail-watch-rows';
import { MailWatchRuntime, type MailWatchRuntimeDeps } from './mail-watch-runtime';
import { LocalMailWatchService, type MailRemoteReader } from './mail-watch-service';
import { MailWatchStore } from './mail-watch-store';
import { MailWatchVault, type MailWatchCipher } from './mail-watch-vault';

const SOONEST_NEXT_MS = 1_000;

export interface MailWatchHostDeps {
  db: SqliteDriver;
  cipher: MailWatchCipher;
  /** Each reader calls `assertGranted` just before every request. */
  readers(assertGranted: (scope: MailFolderScope) => void): MailReaders;
  /** The operator's connection to this mailbox still exists and still allows mail. */
  connected(source: MailSourceRow): boolean;
  /** What a connection is called now. Undefined when it has gone, or its name never changes. */
  connectionName(connectorId: string): string | undefined;
  callerMayUse(caller: MailCaller, source: MailSourceRow): boolean;
  /** This caller already has the mailbox's own read tools. */
  callerHasMailbox(caller: MailCaller, source: MailSourceRow): boolean;
  isPaused(): boolean;
  isOnline?(): boolean;
  changed?(): void;
  sessions: { wait: InstanceMailWait; all(): readonly Instance[] } & Pick<MailWaitPort, 'heldByProviderLimit' | 'accountLimited' | 'isCompacting'>;
  jobs: MailJobPort;
  signIn?: Pick<MailWatchRuntimeDeps, 'claimForSignIn' | 'signInScopes'>;
  now?: () => number;
  random?: () => number;
}

/**
 * A session may only wait on a mailbox it could already read, or on one that a home base lets this computer use. The
 * home base checks that permission itself, each time. A job's own rules were set by James.
 */
export function createMailboxPermission(deps: { deviceAllows(caller: MailCaller, scopeRef: string): boolean; connectorsOf(instanceId: string): readonly string[] }) {
  return (caller: MailCaller, source: MailSourceRow): boolean => {
    if (caller.kind === 'device') return deps.deviceAllows(caller, source.id);
    if (caller.kind !== 'session' || source.remote_ref !== null || source.provider === 'imap') return true;
    return caller.instanceId !== undefined && deps.connectorsOf(caller.instanceId).includes(source.connector_id);
  };
}

/** Everything email watching is made of, joined together once. */
export class MailWatchHost {
  readonly store: MailWatchStore;
  readonly deliveries: MailDeliveryStore;
  readonly jobs: MailJobStore;
  readonly jobDelivery: MailJobDelivery;
  readonly service: LocalMailWatchService;
  readonly runtime: MailWatchRuntime;
  private remote: MailRemoteReader | undefined;
  private handingOver = false;

  constructor(private readonly deps: MailWatchHostDeps) {
    const now = deps.now ?? Date.now;
    const vault = new MailWatchVault(deps.db, deps.cipher);
    this.store = new MailWatchStore(deps.db, vault, undefined, deps.connectionName);
    this.deliveries = new MailDeliveryStore(deps.db, vault);
    this.jobs = new MailJobStore(deps.db);
    const readers = deps.readers((scope) => this.assertGranted(scope));
    const wake = () => this.runtime.wake();
    const allowed = (scopeRef: string) => this.allowed(scopeRef);
    this.runtime = new MailWatchRuntime({
      store: this.store, sources: readers, isPaused: deps.isPaused, isOnline: deps.isOnline, changed: deps.changed, reconnected: () => this.remote?.reconnected(), deliver: (at) => this.deliver(at), now, random: deps.random, ...deps.signIn,
    });
    this.jobDelivery = new MailJobDelivery({
      jobs: this.jobs, port: deps.jobs, allowed, source: (scopeRef) => this.store.getSource(scopeRef),
      readNow: (scopeRefs) => this.runtime.readNow(scopeRefs), opensAt: (watchId, at) => nextOpenTime(this.store.openRule(watchId)?.hours, at), wake, now,
    });
    this.service = new LocalMailWatchService({
      store: this.store, deliveries: this.deliveries, jobs: this.jobs, readers, wake, now,
      mayUse: (caller, source) => this.allowed(source.id) && deps.callerMayUse(caller, source),
      hasMailbox: deps.callerHasMailbox,
      remote: () => this.remote, isPaused: deps.isPaused,
    });
  }

  /** Begins reading. Nothing is handed over until `startHandingOver`. */
  start(): void {
    const { sessions } = this.deps;
    sessions.wait.connect({
      deliveries: this.deliveries, findSession: (threadId) => this.openConversation(threadId), allowed: (scopeRef) => this.allowed(scopeRef),
      heldByProviderLimit: sessions.heldByProviderLimit, accountLimited: sessions.accountLimited, isCompacting: sessions.isCompacting,
      endWaits: (threadId, why) => {
        if (this.store.cancelOwnedBy(threadId, why, this.now()) > 0) this.remote?.sync();
      },
      moveWaits: (from, to) => this.store.moveOwner(from, to, this.now()),
      wake: () => this.runtime.wake(), now: () => this.now(),
    });
    this.runtime.start();
  }

  /** Call once Automations has settled what an earlier process left behind, so no batch is started twice. */
  startHandingOver(): void {
    this.handingOver = true;
    this.runtime.wake();
  }

  async stop(): Promise<void> {
    this.handingOver = false;
    this.deps.sessions.wait.disconnect();
    await this.runtime.stop();
  }

  openConversation(threadId: string): Instance | undefined { return findOpenConversation(this.deps.sessions.all(), threadId); }

  /** Its rules end. An email it had not finished with goes to James. */
  jobDeleted(jobId: string): void {
    this.jobs.setAsideForDeletedJob(jobId, this.now());
    this.store.cancelForJob(jobId, this.now());
    this.runtime.wake();
  }

  /** Another computer that reads some of these folders for this one. */
  connectRemote(remote: MailRemoteReader | undefined): void { this.remote = remote; }

  /** A folder another computer reads is allowed by that computer, not by a connection here. */
  allowed(scopeRef: string): boolean {
    const source = this.store.getSource(scopeRef);
    return source !== undefined && source.mode !== 'off' && (source.remote_ref !== null || this.deps.connected(source));
  }

  private assertGranted(scope: MailFolderScope): void {
    const source = this.store.getSource(scope.scopeRef);
    if (!source || source.grant_version !== scope.grantVersion || source.mode === 'off') {
      throw new MailSourceError('temporary', 'permission-changed');
    }
    if (!this.deps.connected(source)) {
      throw new MailSourceError('permission-lost', this.deps.connectionName(source.connector_id) === undefined ? 'connection-removed' : 'connection-not-allowed');
    }
  }

  private async deliver(now: number): Promise<number | null> {
    if (!this.handingOver) return null;
    this.store.endLostMatches((scopeRef) => this.allowed(scopeRef), now);
    const next = [this.deps.sessions.wait.deliver(now), await this.jobDelivery.deliver(now), this.deliveries.nextDue(now)]
      .filter((time): time is number => time !== null);
    return next.length ? Math.max(now + SOONEST_NEXT_MS, Math.min(...next)) : null;
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
}

let active: MailWatchHost | null = null;

export function setActiveMailWatch(host: MailWatchHost | null): void { active = host; }

/** Null until email watching has started. */
export function getActiveMailWatch(): MailWatchHost | null { return active; }

export function requireMailWatch(): MailWatchHost {
  if (!active) throw new MailRefusal('Email watching has not started yet. Try again in a moment.');
  return active;
}
