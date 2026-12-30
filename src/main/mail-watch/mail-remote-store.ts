import { randomUUID } from 'node:crypto';
import type { MailDeliveryOutcome, MailLinkReply, MailLinkRequest } from '@contracts/schemas/mail-watch';
import type { MailWatchEnd, MailWatchState } from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { MailRuleSecret, MailSourceRow, MailWatchRow } from './mail-watch-rows';
import type { MailWatchStore } from './mail-watch-store';

/** How long after a wait's deadline the home base may still say how it ended. */
export const REMOTE_EXPIRY_GRACE_MS = 5 * 60_000;
const PREFIX = 'home-base:';
const LIVE = `w.state IN ('pending', 'watching')`;
const ON = 'JOIN mail_sources s ON s.id = w.source_id AND s.remote_ref IS NOT NULL';

type Batch = NonNullable<MailLinkReply<'pull'>['batch']>;
type RemoteFolder = MailLinkReply<'folders'>['folders'][number];

const connectorOf = (homeBase: string): string => `${PREFIX}${homeBase}`;

/**
 * Laptop side: what this computer knows about folders a home base reads for it, and what it still has to tell that home
 * base. Matches become ordinary local deliveries, so handing them to a session needs nothing special.
 */
export class MailRemoteStore {
  constructor(private readonly db: SqliteDriver, private readonly store: MailWatchStore, private readonly newId: () => string = randomUUID) {}

  // ---- Folders ----

  /** Copies the home base's list. A folder missing from it is no longer ours, and its waits end. */
  mirrorFolders(homeBase: string, folders: RemoteFolder[], now: number): void {
    const connector = connectorOf(homeBase);
    this.db.transaction(() => {
      const known = this.db.prepare('SELECT * FROM mail_sources WHERE connector_id = ? AND remote_ref IS NOT NULL').all<MailSourceRow>(connector);
      for (const row of known) {
        if (row.mode !== 'off' && !folders.some((folder) => folder.scopeRef === row.remote_ref)) this.drop(row.id, now);
      }
      for (const folder of folders) {
        const id = known.find((row) => row.remote_ref === folder.scopeRef)?.id ?? this.addFolder(connector, folder, now);
        this.store.setMode(id, folder.mode, now);
        if (this.store.getSource(id)!.paused !== Number(folder.paused)) this.store.setSourcePaused(id, folder.paused, now);
        this.db.prepare(`UPDATE mail_sources SET label = ?, provider = ?, health = ?, health_reason = NULL, failed_since = NULL, covered_through = ?, last_attempt_at = ?, updated_at = ? WHERE id = ?`)
          .run(folder.label, folder.provider, folder.health, folder.coveredThrough, now, now, id);
      }
    })();
  }

  /** Ends everything on home bases that are no longer paired. True when there was something to end. */
  dropMissing(paired: string[], now: number): boolean {
    const connectors = new Set(paired.map(connectorOf));
    const gone = this.db.prepare(`SELECT * FROM mail_sources WHERE remote_ref IS NOT NULL AND mode != 'off'`).all<MailSourceRow>()
      .filter((row) => !connectors.has(row.connector_id));
    for (const { id } of gone) this.drop(id, now);
    return gone.length > 0;
  }

  /** Null for every home base. `answered` when it was reached and could not help. */
  markUnreachable(homeBase: string | null, answered: boolean, now: number): void {
    this.db.prepare(`UPDATE mail_sources SET health = 'retrying', health_reason = ?, failed_since = COALESCE(failed_since, ?), updated_at = ?
      WHERE remote_ref IS NOT NULL AND connector_id = COALESCE(?, connector_id) AND mode != 'off'`)
      .run(answered ? 'home-base-refused' : 'home-base-unreachable', now, now, homeBase === null ? null : connectorOf(homeBase));
  }

  // ---- What the home base has yet to be told ----

  unregistered(homeBase: string, now: number): Omit<MailLinkRequest<'register'>, 'v'>[] {
    return this.db.prepare(`SELECT w.*, s.remote_ref FROM mail_watches w ${ON} WHERE s.connector_id = ? AND s.mode = 'live' AND ${LIVE}
      AND w.remote_watch_id IS NULL AND w.expires_at > ? ORDER BY w.created_at`).all<MailWatchRow & { remote_ref: string }>(connectorOf(homeBase), now)
      .flatMap((row) => {
        const filters = this.readableFilters(row.id);
        return filters ? [{ requestKey: row.id, scopeRef: row.remote_ref, purpose: row.purpose, filters, startsAt: row.starts_at, expiresAt: row.expires_at!, urgent: row.fast_until !== null }] : [];
      });
  }

  /** Null for a wait saved with a key that is lost. It must not hold up the others, and its session is told when its time runs out. */
  private readableFilters(watchId: string): MailRuleSecret['filters'] | null {
    try {
      return this.store.openRule(watchId)!.filters;
    } catch {
      return null;
    }
  }

  registered(watchId: string, remoteWatchId: string, now: number): void {
    this.db.prepare('UPDATE mail_watches SET remote_watch_id = ?, updated_at = ? WHERE id = ?').run(remoteWatchId, now, watchId);
  }

  unsentEnds(homeBase: string): { requestKey: string; end: 'cancelled' | 'session-ended' }[] {
    return this.db.prepare(`SELECT w.id, w.end_reason FROM mail_watches w ${ON} WHERE s.connector_id = ? AND w.remote_end_pending = 1`)
      .all<{ id: string; end_reason: string | null }>(connectorOf(homeBase))
      .map((row) => ({ requestKey: row.id, end: row.end_reason === 'session-ended' ? 'session-ended' as const : 'cancelled' as const }));
  }

  endSent(watchId: string): void {
    this.db.prepare('UPDATE mail_watches SET remote_end_pending = 0 WHERE id = ?').run(watchId);
  }

  unconfirmed(homeBase: string): string[] {
    return this.db.prepare(`SELECT DISTINCT d.remote_batch_id AS id FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id ${ON}
      WHERE s.connector_id = ? AND d.remote_id IS NOT NULL AND d.remote_confirmed = 0`).all<{ id: string }>(connectorOf(homeBase)).map((row) => row.id);
  }

  /** `withdrawn` items were taken back after they were sent, so whatever has not reached a session yet must not. */
  confirmed(batchId: string, withdrawn: string[], now: number): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE mail_deliveries SET remote_confirmed = 1 WHERE remote_batch_id = ?').run(batchId);
      for (const remoteId of withdrawn) {
        const row = this.db.prepare(`SELECT watch_id FROM mail_deliveries WHERE remote_id = ? AND purpose != 'timeout'`).get<{ watch_id: string }>(remoteId);
        if (row) this.store.cancelWatch(row.watch_id, now, 'permission-lost');
      }
    })();
  }

  unreported(homeBase: string, limit: number): { matchId: string; outcome: MailDeliveryOutcome }[] {
    return this.db.prepare(`SELECT d.remote_id AS matchId, d.outcome FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id ${ON}
      WHERE s.connector_id = ? AND d.remote_id IS NOT NULL AND d.outcome IS NOT NULL AND d.outcome IS NOT d.remote_outcome ORDER BY d.updated_at LIMIT ?`)
      .all<{ matchId: string; outcome: MailDeliveryOutcome }>(connectorOf(homeBase), limit);
  }

  reported(items: { matchId: string; outcome: MailDeliveryOutcome }[]): void {
    for (const { matchId, outcome } of items) this.db.prepare('UPDATE mail_deliveries SET remote_outcome = ? WHERE remote_id = ?').run(outcome, matchId);
  }

  // ---- What the home base says ----

  /** Saves a batch once. An item whose wait has already ended here, or been answered, is left out. */
  saveBatch(homeBase: string, { batchId, items }: Batch, now: number): void {
    this.db.transaction(() => {
      for (const item of items) {
        const watch = this.db.prepare(`SELECT w.* FROM mail_watches w ${ON} WHERE w.id = ? AND s.connector_id = ? AND ${LIVE}`)
          .get<MailWatchRow>(item.requestKey, connectorOf(homeBase));
        if (!watch) continue;
        const remote = { remoteId: item.matchId, batchId };
        if (item.kind === 'match') {
          this.settle(watch.id, 'matched', 'matched', now);
          this.deliver({ watchId: watch.id, messageFp: `remote:${item.matchId}`, purpose: watch.purpose, receivedAt: item.receivedAt, now, remote });
        } else {
          this.settle(watch.id, item.end === 'permission-lost' ? 'cancelled' : 'expired', item.end, now);
          this.deliver({ watchId: watch.id, messageFp: 'timeout', purpose: 'timeout', now, remote });
        }
      }
    })();
  }

  /** `waits` is every wait the home base still has for this computer. A registered one that is missing was ended there. */
  applyStates(homeBase: string, waits: MailLinkReply<'pull'>['waits'], now: number): void {
    const states = new Map(waits.map((wait) => [wait.requestKey, wait.state]));
    this.db.transaction(() => {
      for (const row of this.live(homeBase)) {
        if (row.remote_watch_id === null) continue;
        const state = states.get(row.id);
        if (state === undefined) this.store.cancelWatch(row.id, now, 'permission-lost');
        else if (state === 'watching' && row.state === 'pending') this.db.prepare(`UPDATE mail_watches SET state = 'watching', updated_at = ? WHERE id = ?`).run(now, row.id);
      }
    })();
  }

  // ---- When to ask ----

  /** Null when nothing is waiting on this home base. Otherwise until when, if at all, a short wait wants quick checks. */
  waiting(homeBase: string): { fastUntil: number } | null {
    const live = this.live(homeBase);
    return live.length > 0 ? { fastUntil: Math.max(...live.map((row) => row.fast_until ?? 0)) } : null;
  }

  hasWork(homeBase: string): boolean {
    return this.waiting(homeBase) !== null || this.unsentEnds(homeBase).length > 0 || this.unconfirmed(homeBase).length > 0 || this.unreported(homeBase, 1).length > 0;
  }

  nextDeadline(): number | null {
    return this.db.prepare(`SELECT MIN(w.expires_at) AS at FROM mail_watches w ${ON} WHERE ${LIVE}`).get<{ at: number | null }>()?.at ?? null;
  }

  /** The home base never said how these ended. Each is told once that nobody could check. */
  expireUnanswered(deadlineBefore: number, now: number): number {
    return this.db.transaction(() => {
      const due = this.db.prepare(`SELECT w.id FROM mail_watches w ${ON} WHERE ${LIVE} AND w.expires_at <= ?`).all<{ id: string }>(deadlineBefore);
      for (const { id } of due) this.endUnchecked(id, now);
      return due.length;
    })();
  }

  /** Nobody can say whether its email came, so the session is told that and can look for itself or ask again. */
  endUnchecked(watchId: string, now: number): void {
    this.db.transaction(() => {
      this.settle(watchId, 'expired', 'incomplete-check', now);
      // The home base may still hold a match for it, which nobody will collect now.
      this.db.prepare('UPDATE mail_watches SET remote_end_pending = 1 WHERE id = ? AND remote_watch_id IS NOT NULL').run(watchId);
      this.deliver({ watchId, messageFp: 'timeout', purpose: 'timeout', now });
    })();
  }

  /** The home base that holds a match, or undefined when it did not come from one. */
  homeBaseOf(remoteMatchId: string): string | undefined {
    return this.db.prepare(`SELECT s.connector_id AS connector FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id ${ON} WHERE d.remote_id = ?`)
      .get<{ connector: string }>(remoteMatchId)?.connector.slice(PREFIX.length);
  }

  // ---- Internals ----

  private live(homeBase: string): MailWatchRow[] {
    return this.db.prepare(`SELECT w.* FROM mail_watches w ${ON} WHERE s.connector_id = ? AND ${LIVE}`).all<MailWatchRow>(connectorOf(homeBase));
  }

  private addFolder(connector: string, folder: RemoteFolder, now: number): string {
    const id = this.newId();
    this.db.prepare(`INSERT INTO mail_sources (id, provider, connector_id, account_key, mailbox_fp, folder_id, label, remote_ref, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'remote', ?, ?, ?, ?)`)
      .run(id, folder.provider, connector, folder.scopeRef, `remote:${connector.slice(PREFIX.length)}:${folder.scopeRef}`, folder.label, folder.scopeRef, now, now);
    return id;
  }

  private drop(sourceId: string, now: number): void {
    this.store.setMode(sourceId, 'off', now);
    this.db.prepare(`UPDATE mail_sources SET health = 'permission-lost' WHERE id = ?`).run(sourceId);
  }

  private settle(watchId: string, state: MailWatchState, end: MailWatchEnd, now: number): void {
    this.db.prepare('UPDATE mail_watches SET state = ?, end_reason = ?, rule_enc = NULL, fast_until = NULL, updated_at = ? WHERE id = ?').run(state, end, now, watchId);
  }

  private deliver(input: {
    watchId: string; messageFp: string; purpose: string; now: number; receivedAt?: number | null; remote?: { remoteId: string; batchId: string };
  }): void {
    this.db.prepare(`INSERT INTO mail_deliveries (id, watch_id, message_fp, purpose, state, received_at, due_at, remote_id, remote_batch_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?) ON CONFLICT(watch_id, message_fp, purpose) DO NOTHING`)
      .run(this.newId(), input.watchId, input.messageFp, input.purpose, input.receivedAt ?? null, input.now, input.remote?.remoteId ?? null, input.remote?.batchId ?? null, input.now, input.now);
  }
}
