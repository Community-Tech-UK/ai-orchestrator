import type { Instance } from '../../shared/types/instance.types';
import type { MailEnvelope, MailFolderScope, MailPage, MailPosition } from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { InstanceMailWait } from '../instance/instance-mail-wait';
import type { MailJobPort } from './mail-job-delivery';
import { MailSourceError, type MailSource } from './mail-source';
import { createMailboxPermission, MailWatchHost } from './mail-watch-host';
import { fakeCipher } from './mail-watch.test-helpers';

/** Tests only: an invented mailbox per folder, read the way a real one is. */
class FakeMailboxes implements MailSource {
  readonly mail = new Map<string, MailEnvelope[]>();
  readonly reads = new Map<string, number>();
  readonly broken = new Set<string>();
  /** Folders whose sign-in has stopped working. */
  readonly signedOut = new Set<string>();
  /** Folders whose next page says that some mail could not be listed. */
  readonly overfull = new Set<string>();
  /** How long each page takes to come. */
  takesMs = 0;

  async readPage(scope: MailFolderScope, position: MailPosition): Promise<MailPage> {
    this.reads.set(scope.scopeRef, (this.reads.get(scope.scopeRef) ?? 0) + 1);
    if (this.takesMs) await new Promise((resolve) => setTimeout(resolve, this.takesMs));
    if (this.broken.has(scope.scopeRef)) throw new MailSourceError('temporary', 'no-connection');
    if (this.signedOut.has(scope.scopeRef)) throw new MailSourceError('permission-lost', 'sign-in-needed');
    const all = this.mail.get(scope.scopeRef) ?? [];
    const from = typeof position['seen'] === 'number' ? position['seen'] : 0;
    return { rows: all.slice(from), next: { seen: all.length }, complete: true, ...(this.overfull.delete(scope.scopeRef) ? { truncated: true } : {}) };
  }

  async readOne(scope: MailFolderScope, messageId: string): Promise<MailEnvelope | null> {
    return this.mail.get(scope.scopeRef)?.find((entry) => entry.key === messageId) ?? null;
  }
}

const noJobs: MailJobPort = {
  job: async () => null, fire: async () => undefined, batchRunState: () => ({ kind: 'none' }), runState: () => ({ kind: 'ended' }), ruleEnded: async () => undefined,
};

/** Tests only: email watching as the app joins it together, over one database, with invented mail. */
export class MailWatchHarness {
  readonly host: MailWatchHost;
  /** Folders nobody may use, and sessions held by a provider limit. */
  readonly refused = new Set<string>();
  readonly limited = new Set<string>();
  /** Sessions whose account another session has already used up. */
  readonly accountLimited = new Set<string>();
  /** Sessions whose conversation is being shortened. */
  readonly compacting = new Set<string>();
  /** The mail connections every session here has. */
  readonly connectors = ['connector-dingley', 'connector-comtech', 'connector-community'];
  /** What each mail connection is called now, for tests that rename one. */
  readonly connectionNames = new Map<string, string>();
  private wait: InstanceMailWait | null = null;
  private sessions: () => Instance[] = () => [];
  private port = noJobs;

  constructor(private readonly db: SqliteDriver, private readonly isPaused: () => boolean = () => false, readonly mailboxes = new FakeMailboxes(), private readonly cipher = fakeCipher) {
    db.pragma('foreign_keys = ON');
    const wait: Pick<InstanceMailWait, 'connect' | 'disconnect' | 'deliver'> = {
      connect: (port) => this.wait?.connect(port), disconnect: () => this.wait?.disconnect(), deliver: (now) => this.wait?.deliver(now) ?? null,
    };
    this.host = new MailWatchHost({
      db, cipher, readers: (assertGranted) => {
        // Both real readers check first too.
        const checked: MailSource = {
          readPage: async (scope, position) => { assertGranted(scope); return mailboxes.readPage(scope, position); },
          readOne: async (scope, key) => { assertGranted(scope); return mailboxes.readOne(scope, key); },
        };
        return { graph: checked, imap: checked };
      },
      connected: (source) => !this.refused.has(source.id), connectionName: (connectorId) => this.connectionNames.get(connectorId),
      callerMayUse: createMailboxPermission({ deviceAllows: () => true, connectorsOf: () => this.connectors }), callerHasMailbox: () => false, isPaused, random: () => 0.5,
      sessions: { wait: wait as InstanceMailWait, all: () => this.sessions(), heldByProviderLimit: (instanceId) => this.limited.has(instanceId), accountLimited: (instanceId) => this.accountLimited.has(instanceId),
        isCompacting: (instanceId) => this.compacting.has(instanceId) },
      jobs: {
        job: (jobId) => this.port.job(jobId), fire: (batch) => this.port.fire(batch),
        batchRunState: (jobId, batchId) => this.port.batchRunState(jobId, batchId), runState: (runId) => this.port.runState(runId), ruleEnded: (jobId) => this.port.ruleEnded(jobId),
      },
    });
  }

  get store() { return this.host.store; }
  get deliveries() { return this.host.deliveries; }
  get jobs() { return this.host.jobs; }
  get jobDelivery() { return this.host.jobDelivery; }
  get service() { return this.host.service; }
  get runtime() { return this.host.runtime; }

  /** Before `host.start()`. */
  connectSessions(wait: InstanceMailWait, sessions: () => Instance[]): void {
    this.wait = wait;
    this.sessions = sessions;
  }

  connectJobs(port: MailJobPort): void { this.port = port; }

  arrive(scopeRef: string, ...rows: MailEnvelope[]): void {
    this.mailboxes.mail.set(scopeRef, [...(this.mailboxes.mail.get(scopeRef) ?? []), ...rows.map((row) => ({ ...row, receivedAt: Date.now() }))]);
  }

  breakMailbox(scopeRef: string): void { this.mailboxes.broken.add(scopeRef); }
  mendMailbox(scopeRef: string): void { this.mailboxes.broken.delete(scopeRef); }
  overfill(scopeRef: string): void { this.mailboxes.overfull.add(scopeRef); }
  readsOf(scopeRef: string): number { return this.mailboxes.reads.get(scopeRef) ?? 0; }

  /** A new process over the same saved data and the same mailboxes. */
  restart(cipher = this.cipher): MailWatchHarness { return new MailWatchHarness(this.db, this.isPaused, this.mailboxes, cipher); }
}
