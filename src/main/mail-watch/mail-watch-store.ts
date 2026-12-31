import { randomUUID } from 'node:crypto';
import { MAIL_LABEL_MAX } from '@contracts/schemas/mail-watch';
import type { SqliteDriver } from '../db/sqlite-driver';
import type {
  MailCaller, MailDeliveryState, MailEnvelope, MailFolderScope, MailPage, MailPosition, MailProvider, MailReviewItem, MailReviewReason,
  MailSourceHealth, MailSourceMode, MailSourceStatus, MailWatchEnd, MailWatchReceipt, MailWatchRequest,
} from '../../shared/types/mail-watch.types';
import { nextOpenTime, routeEnvelope, type MailRouting, type MailRule } from './mail-matcher';
import { MailRefusal } from './mail-refusal';
import {
  ADD_MAIL_COUNT, toReceipt, toScope, withdrawFromEndedRules, type MailCount, type MailDeliveryRow, type MailMessageHandle, type MailRuleSecret, type MailSourceRow, type MailWatchRow,
} from './mail-watch-rows';
import type { MailWatchVault } from './mail-watch-vault';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
export const RESYNC_OVERLAP_MS = 10 * MINUTE_MS;
/** After this long without an answer about a wait's last minutes, say the check was incomplete. */
export const EXPIRY_GRACE_MS = 2 * MINUTE_MS;
const FAST_CHECK_MS = 2 * MINUTE_MS;
const IDLE_RESET_MS = 60 * MINUTE_MS;
export const DEFAULT_GROUPING_SECONDS = 30;
/** Same message, different folder: copies are delivered within moments of each other. */
const COPY_WINDOW_MS = 5 * MINUTE_MS;
export const MAX_UNSETTLED_DELIVERIES = 2_000;
export const SETTLED_RETENTION_MS = 30 * DAY_MS;
/** Longer than a reading position may be behind before it is replaced, so an old message can't look new. */
export const SEEN_RETENTION_MS = 90 * DAY_MS;
const MAX_CATCH_UP_MS = 30 * DAY_MS;

const LIVE_WATCH = `state IN ('pending', 'watching')`;
/** A part-finished round still only covers mail up to when it began, however much later it finishes. */
const ROUND_START_AFTER_FAILURE = `round_started_at = CASE WHEN position_enc = completed_position_enc THEN NULL ELSE round_started_at END`;
const UNSETTLED = `state IN ('held', 'pending', 'claimed')`;

export interface AddMailSourceInput {
  provider: MailProvider;
  connectorId: string;
  accountKey: string;
  /** The mailbox's own address. Only its fingerprint is kept, so two sign-ins to one mailbox can't both read it. */
  mailboxAddress: string;
  folderId: string;
  label: string;
}

export interface MailCommitInput {
  scope: MailFolderScope;
  expectedRev: number;
  page: MailPage;
  now: number;
  /** Live sign-in requests get first refusal, in memory only. True keeps the message out of every ordinary route. */
  claimForSignIn?: (envelope: MailEnvelope) => boolean;
}

export type MailCommitResult = { advanced: false } | { advanced: true; matches: number };
export interface MailReadTarget { scope: MailFolderScope; position: MailPosition; rev: number }

/** A connection's name can't contain a colon, so the folder's name can be read back from the label. */
export function mailFolderLabel(connection: string, folder: string): string { return `${connection}: ${folder}`.slice(0, MAIL_LABEL_MAX); }

/** Raised instead of moving on when saving more would lose track of work. */
export class MailQueueFullError extends Error {}

/** Durable rules, reading positions and matches. Everything about one page is saved together or not at all. */
export class MailWatchStore {
  /** `connectionName` gives a connection's name today, since one can be renamed and its old name given to another account. */
  constructor(
    private readonly db: SqliteDriver, private readonly vault: MailWatchVault, private readonly newId: () => string = randomUUID,
    private readonly connectionName: (connectorId: string) => string | undefined = () => undefined,
  ) {}

  /** Why what is saved here can't be used, ready to show. */
  savedProblem(): string | null { return this.vault.problem(); }

  // ---- Folders ----

  addSource(input: AddMailSourceInput, now: number): string {
    const mailbox = this.vault.fingerprint('mailbox', input.mailboxAddress.trim().toLowerCase());
    const existing = this.db.prepare('SELECT * FROM mail_sources WHERE mailbox_fp = ? AND folder_id = ?').get<MailSourceRow>(mailbox, input.folderId);
    if (existing) {
      if (existing.connector_id === input.connectorId && existing.account_key === input.accountKey) return existing.id;
      throw new MailRefusal('Another connection already watches this folder. Remove that one first, so the folder is never read twice.');
    }
    const id = this.newId();
    this.db.prepare(`INSERT INTO mail_sources (id, provider, connector_id, account_key, mailbox_fp, folder_id, label, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.provider, input.connectorId, input.accountKey, mailbox, input.folderId, input.label, now, now);
    return id;
  }

  removeSource(scopeRef: string): void {
    this.db.prepare('DELETE FROM mail_sources WHERE id = ?').run(scopeRef);
  }

  /**
   * Any change of permission makes answers already on their way unusable and starts again from now, so older mail is never
   * acted on late. Turning a folder off is also what lets another computer take it over, and it ends a pause.
   */
  setMode(scopeRef: string, mode: MailSourceMode, now: number): void {
    this.db.transaction(() => {
      const source = this.requireSource(scopeRef);
      if (source.mode === mode) return;
      this.db.prepare(`UPDATE mail_sources SET mode = ?, grant_version = grant_version + 1, position_enc = NULL, completed_position_enc = NULL,
        position_rev = position_rev + 1, baseline_at = NULL, covered_through = NULL, round_started_at = NULL, resync_before = NULL,
        health = 'starting', health_reason = NULL, failures = 0, retry_at = NULL, failed_since = NULL, needed_since = ?, paused = CASE WHEN ? = 'off' THEN 0 ELSE paused END, updated_at = ? WHERE id = ?`).run(mode, now, mode, now, scopeRef);
      this.db.prepare(`UPDATE mail_watches SET starts_at = MAX(starts_at, ?) WHERE source_id = ? AND route != 'wait' AND ${LIVE_WATCH}`).run(now, scopeRef);
      if (source.mode === 'live') this.endWatches(`source_id = ? AND route = 'wait'`, [scopeRef], 'permission-lost', now);
    })();
  }

  /** Stops reading and sending. The position is kept, so the gap is read when the folder resumes. */
  setSourcePaused(scopeRef: string, paused: boolean, now: number): void {
    this.requireSource(scopeRef);
    this.db.prepare('UPDATE mail_sources SET paused = ?, updated_at = ? WHERE id = ?').run(paused ? 1 : 0, now, scopeRef);
    this.neededAgain(scopeRef, now);
  }

  getSource(scopeRef: string): MailSourceRow | undefined {
    const row = this.db.prepare('SELECT * FROM mail_sources WHERE id = ?').get<MailSourceRow>(scopeRef);
    return row && { ...row, label: this.labelOf(row) };
  }

  /** The saved label is what the folder was called when it was added. It is used only once its connection has gone. */
  private labelOf({ connector_id, label }: MailSourceRow): string {
    const name = this.connectionName(connector_id);
    return name === undefined ? label : mailFolderLabel(name, label.slice(label.indexOf(': ') + 2));
  }

  listSources(): MailSourceStatus[] {
    return this.db.prepare(`SELECT s.*,
        (SELECT COUNT(*) FROM mail_watches w WHERE w.source_id = s.id AND w.${LIVE_WATCH}) AS active_watches,
        (SELECT COUNT(DISTINCT d.message_fp) FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
          WHERE w.source_id = s.id AND d.state = 'observed') AS observed
      FROM mail_sources s ORDER BY s.created_at, s.id`).all<MailSourceRow & { active_watches: number; observed: number }>().map((row) => ({
      scopeRef: row.id, label: this.labelOf(row), provider: row.provider, mode: row.mode, paused: row.paused === 1, health: row.health,
      healthReason: row.health_reason, coveredThrough: row.covered_through, lastAttemptAt: row.last_attempt_at,
      activeWatches: row.active_watches, observedMatches: row.observed,
    }));
  }

  /** Folders of one mailbox that this computer is reading, found by address without keeping the address. */
  foldersOfMailbox(address: string): string[] {
    return this.db.prepare(`SELECT id FROM mail_sources WHERE mailbox_fp = ? AND remote_ref IS NULL AND mode != 'off' AND paused = 0`)
      .all<{ id: string }>(this.vault.fingerprint('mailbox', address.trim().toLowerCase())).map((row) => row.id);
  }

  /** Null when nothing needs this folder. The first call fixes the starting point, so old mail is never treated as new. */
  beginRead(scopeRef: string, now: number, forSignIn = false): MailReadTarget | null {
    return this.db.transaction((): MailReadTarget | null => {
      const source = this.getSource(scopeRef);
      if (!source || source.remote_ref !== null || source.mode === 'off' || source.paused || !(forSignIn || this.hasLiveWatch(scopeRef))) return null;
      if (!source.position_enc) {
        const since = source.baseline_at ?? this.earliestStart(scopeRef, now) - RESYNC_OVERLAP_MS;
        this.db.prepare(`UPDATE mail_sources SET position_enc = ?, baseline_at = ?, position_rev = position_rev + 1 WHERE id = ?`)
          .run(this.vault.seal({ since } satisfies MailPosition), since, scopeRef);
      }
      this.db.prepare('UPDATE mail_sources SET last_attempt_at = ?, round_started_at = COALESCE(round_started_at, ?) WHERE id = ?').run(now, now, scopeRef);
      const ready = this.requireSource(scopeRef);
      return { scope: toScope(ready), position: this.vault.open<MailPosition>(ready.position_enc!), rev: ready.position_rev };
    })();
  }

  recordFailure(scope: MailFolderScope, health: MailSourceHealth, reason: string, retryAt: number, now: number): void {
    this.db.prepare(`UPDATE mail_sources SET health = ?, health_reason = ?, failures = failures + 1, retry_at = ?, failed_since = COALESCE(failed_since, ?), ${ROUND_START_AFTER_FAILURE}, updated_at = ?
      WHERE id = ? AND grant_version = ?`)
      .run(health, reason, retryAt, now, now, scope.scopeRef, scope.grantVersion);
  }

  /** James has looked through the folder himself. */
  clearGap(scopeRef: string): void {
    this.db.prepare('UPDATE mail_sources SET gap_at = NULL WHERE id = ?').run(scopeRef);
  }

  /** The provider forgot our place. Re-read from just before the last complete check; anything older needs a person. */
  beginResync(scope: MailFolderScope, now: number, identitiesChanged: boolean): void {
    this.db.transaction(() => {
      const source = this.currentSource(scope);
      if (!source) return;
      const covered = source.covered_through ?? source.baseline_at ?? now;
      const tooOld = now - covered > MAX_CATCH_UP_MS;
      const since = (tooOld ? now : covered) - RESYNC_OVERLAP_MS;
      this.db.prepare(`UPDATE mail_sources SET position_enc = ?, position_rev = position_rev + 1, round_started_at = NULL, resync_before = ?,
        seen_generation = seen_generation + ?, health = 'resyncing', health_reason = NULL, retry_at = NULL, updated_at = ? WHERE id = ?`)
        .run(this.vault.seal({ since } satisfies MailPosition), tooOld ? now : covered, identitiesChanged ? 1 : 0, now, source.id);
      if (tooOld) this.noteGap(source.id, now);
    })();
  }

  // ---- Rules and waits ----

  register(caller: MailCaller, request: MailWatchRequest, now: number): MailWatchReceipt {
    if (request.route === 'browser') throw new MailRefusal('Only an approved Browser Gateway sign-in can wait for a code.');
    const route = request.route;
    const secret: MailRuleSecret = {
      filters: request.filters, ...(request.hours ? { hours: request.hours } : {}),
      ...(request.groupingSeconds === undefined ? {} : { groupingSeconds: request.groupingSeconds }),
    };
    const { requestKey, ...content } = request;
    const requestFp = this.vault.fingerprint('request', JSON.stringify(content, Object.keys(flatten(content)).sort()));
    const sealed = this.vault.seal(secret);
    return this.db.transaction((): MailWatchReceipt => {
      const existing = this.findWatch(caller.ownerKey, requestKey);
      if (existing) {
        if (existing.request_fp !== requestFp) throw new MailRefusal('This request key was already used for a different wait. Use a new key.');
        return this.receiptOf(existing);
      }
      const source = this.requireSource(request.scopeRef);
      if (route === 'wait' && source.mode === 'off') throw new MailRefusal('Watching is switched off for this mailbox folder.');
      if (route === 'wait' && source.mode !== 'live') throw new MailRefusal('This mailbox folder is only being tried out, so nothing can wait on it yet.');
      const startsAt = request.startsAt ?? now - (request.lookBackSeconds ?? 0) * 1_000;
      if (request.expiresAt !== undefined && request.expiresAt <= now) throw new MailRefusal('The end time has already passed.');
      const remote = source.remote_ref !== null;
      if (remote && route !== 'wait') throw new MailRefusal('Another computer reads this mailbox. Set up an ongoing rule for it there.');
      const wasIdle = !this.hasLiveWatch(source.id);
      if (wasIdle) this.neededAgain(source.id, now);
      if (wasIdle && !remote && now - (source.last_attempt_at ?? 0) > IDLE_RESET_MS) this.restartFrom(source.id, now);
      // A short wait could end before the next try after a long outage. A pause the provider asked for still stands.
      this.db.prepare('UPDATE mail_sources SET failures = 0, retry_at = NULL WHERE id = ? AND remote_ref IS NULL').run(source.id);
      const ready = this.requireSource(source.id);
      // A folder already being read covers everything from now on. Looking back needs its own read first.
      // A wait that names its own start began on another computer, so mail may have been read since then.
      const lookBack = !remote && (request.lookBackSeconds !== undefined || (route === 'wait' && request.startsAt !== undefined));
      const watching = !remote && !ready.paused && ready.health === 'ok' && ready.covered_through !== null && !lookBack;
      const id = this.newId();
      this.db.prepare(`INSERT INTO mail_watches (id, source_id, owner_kind, owner_key, instance_id, request_key, request_fp, route, purpose, job_id,
          rule_enc, starts_at, expires_at, fast_until, look_back_pending, skip_when_empty, state, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, source.id, caller.kind, caller.ownerKey, caller.instanceId ?? null, requestKey, requestFp, route, request.purpose,
          request.jobId ?? null, sealed, startsAt, request.expiresAt ?? null, request.urgent ? now + FAST_CHECK_MS : null,
          lookBack ? 1 : 0, request.skipWhenEmpty ? 1 : 0, watching ? 'watching' : 'pending', now, now);
      return this.receiptOf(this.getWatch(id)!);
    })();
  }

  getWatch(watchId: string): MailWatchRow | undefined {
    return this.db.prepare('SELECT * FROM mail_watches WHERE id = ?').get<MailWatchRow>(watchId);
  }

  findWatch(ownerKey: string, requestKey: string): MailWatchRow | undefined {
    return this.db.prepare('SELECT * FROM mail_watches WHERE owner_key = ? AND request_key = ?').get<MailWatchRow>(ownerKey, requestKey);
  }

  receipt(watchId: string): MailWatchReceipt | undefined {
    const row = this.getWatch(watchId);
    return row && this.receiptOf(row);
  }

  listWatches(filter: { ownerKey?: string; jobId?: string; liveOnly?: boolean } = {}): MailWatchReceipt[] {
    return this.db.prepare(`SELECT * FROM mail_watches WHERE (? IS NULL OR owner_key = ?) AND (? IS NULL OR job_id = ?)
      ${filter.liveOnly ? `AND ${LIVE_WATCH}` : ''} ORDER BY created_at DESC LIMIT 500`)
      .all<MailWatchRow>(filter.ownerKey ?? null, filter.ownerKey ?? null, filter.jobId ?? null, filter.jobId ?? null)
      .map((row) => this.receiptOf(row));
  }

  /** Filters and hours, for the operator's own form. Never offered to an agent. */
  openRule(watchId: string): MailRuleSecret | null {
    const row = this.getWatch(watchId);
    return row?.rule_enc ? this.vault.open<MailRuleSecret>(row.rule_enc) : null;
  }

  cancelWatch(watchId: string, now: number, end: MailWatchEnd = 'cancelled'): MailWatchReceipt {
    return this.db.transaction(() => {
      this.endWatches('id = ?', [watchId], end, now);
      return this.receiptOf(this.getWatch(watchId)!);
    })();
  }

  cancelOwnedBy(ownerKey: string, end: MailWatchEnd, now: number, scopeRef?: string): number {
    const [where, params] = scopeRef === undefined ? ['owner_key = ?', [ownerKey]] : ['owner_key = ? AND source_id = ?', [ownerKey, scopeRef]];
    return this.db.transaction(() => this.endWatches(where, params, end, now))();
  }

  /** Matches follow through the wait they belong to. */
  moveOwner(from: string, to: string, now: number): void {
    this.db.prepare(`UPDATE mail_watches SET owner_key = ?, updated_at = ? WHERE owner_key = ? AND owner_kind = 'session'`).run(to, now, from);
  }

  cancelForJob(jobId: string, now: number): number {
    return this.db.transaction(() => this.endWatches('job_id = ?', [jobId], 'cancelled', now))();
  }

  /** An email was found for a session, but the connection to its mailbox went before the session was free to have it. */
  endLostMatches(allowed: (scopeRef: string) => boolean, now: number): void {
    this.db.transaction(() => {
      const found = this.db.prepare(`SELECT DISTINCT w.id, w.source_id FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
        WHERE w.route = 'wait' AND d.state = 'pending' AND d.purpose != 'timeout'`).all<{ id: string; source_id: string }>();
      for (const { id, source_id } of found) if (!allowed(source_id)) this.endWatches('id = ?', [id], 'permission-lost', now);
    })();
  }

  setWatchPaused(watchId: string, paused: boolean, now: number): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE mail_watches SET paused = ?, version = version + 1, updated_at = ? WHERE id = ?').run(paused ? 1 : 0, now, watchId);
      this.db.prepare(`UPDATE mail_deliveries SET state = ?, updated_at = ? WHERE watch_id = ? AND state = ?`)
        .run(paused ? 'held' : 'pending', now, watchId, paused ? 'pending' : 'held');
    })();
  }

  /** A new version of the same rule. Matches it already has are kept; a start made from the old version is refused and tried again. */
  updateRule(watchId: string, rule: { secret: MailRuleSecret; purpose: MailWatchRow['purpose']; expiresAt: number | null; skipWhenEmpty: boolean }, now: number): void {
    const changed = this.db.prepare(`UPDATE mail_watches SET rule_enc = ?, purpose = ?, expires_at = ?, skip_when_empty = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND route != 'wait' AND ${LIVE_WATCH}`).run(this.vault.seal(rule.secret), rule.purpose, rule.expiresAt, rule.skipWhenEmpty ? 1 : 0, now, watchId).changes;
    if (changed === 0) throw new MailRefusal('This email rule has ended. Add it again instead.');
    // The hours may have changed, so emails held under the old ones are looked at again. The hand-over checks the new hours.
    this.db.prepare(`UPDATE mail_deliveries SET due_at = MIN(due_at, ?), updated_at = ? WHERE watch_id = ? AND state IN ('pending', 'held')`).run(now, now, watchId);
  }

  /** Where an invented message would go. Nothing is saved. */
  preview(scopeRef: string, envelope: MailEnvelope): { routing: MailRouting; rules: MailRule[] } {
    const source = this.requireSource(scopeRef);
    const rules = this.liveRules(scopeRef);
    return { routing: routeEnvelope(envelope, this.sentFromMailbox(source, envelope) ? rules.filter((rule) => rule.route !== 'project') : rules), rules };
  }

  // ---- Matching ----

  /** Saves one page: new identities, matches and the new position together. A stale or repeated page changes nothing. */
  commitPage(input: MailCommitInput): MailCommitResult {
    const { scope, page, now } = input;
    return this.db.transaction((): MailCommitResult => {
      const source = this.currentSource(scope);
      if (!source || source.position_rev !== input.expectedRev || source.mode === 'off' || source.paused) return { advanced: false };
      if (this.countUnsettled(source.id) + page.rows.length > MAX_UNSETTLED_DELIVERIES) {
        throw new MailQueueFullError('Too many matched messages are still waiting to be dealt with.');
      }
      let rules = this.liveRules(source.id);
      let matches = 0;
      for (const envelope of page.rows) {
        if (envelope.change !== 'arrival' || envelope.isDraft) continue;
        if (!this.markSeen(source, envelope, now)) continue;
        const added = this.routeOne(source, envelope, rules, now, input.claimForSignIn?.(envelope));
        matches += added.matches;
        if (added.consumed) rules = rules.filter((rule) => rule.watchId !== added.consumed);
      }
      const sealed = this.vault.seal(page.next);
      if (page.complete) {
        this.db.prepare(`UPDATE mail_sources SET position_enc = ?, completed_position_enc = ?, position_rev = position_rev + 1,
          covered_through = CASE WHEN ? THEN covered_through ELSE MAX(COALESCE(covered_through, 0), COALESCE(round_started_at, ?)) END,
          round_started_at = NULL, resync_before = NULL, health = 'ok', health_reason = NULL,
          failures = 0, retry_at = NULL, last_recovery_ms = CASE WHEN failed_since IS NULL THEN last_recovery_ms ELSE ? - failed_since END,
          failed_since = NULL, updated_at = ? WHERE id = ?`)
          .run(sealed, sealed, page.truncated ? 1 : 0, now, now, now, source.id);
        if (page.truncated) {
          this.noteGap(source.id, now);
        } else {
          this.db.prepare(`UPDATE mail_watches SET state = 'watching', updated_at = ? WHERE source_id = ? AND state = 'pending' AND look_back_pending = 0`)
            .run(now, source.id);
        }
      } else {
        this.db.prepare('UPDATE mail_sources SET position_enc = ?, position_rev = position_rev + 1, failures = 0, retry_at = NULL, updated_at = ? WHERE id = ?')
          .run(sealed, now, source.id);
      }
      return { advanced: true, matches };
    })();
  }

  /**
   * A wait that asked to look back checks older messages for itself alone, including ones other rules already saw. True
   * once it needs no more pages: it matched, ended, or `last` was the final one.
   */
  commitLookBack(watchId: string, rows: MailEnvelope[], last: boolean, scope: MailFolderScope, now: number, claimForSignIn?: MailCommitInput['claimForSignIn']): boolean {
    return this.db.transaction(() => {
      const source = this.currentSource(scope);
      const watch = this.getWatch(watchId);
      if (!source || !watch || !['pending', 'watching'].includes(watch.state)) return true;
      const rules = this.liveRules(source.id).filter((rule) => rule.watchId === watchId);
      const putToPerson = this.db.prepare(`SELECT 1 AS found FROM mail_deliveries d WHERE d.message_fp = ?
        AND (d.watch_id = ? OR EXISTS (SELECT 1 FROM json_each(d.candidates_json) c WHERE c.value = ?)) LIMIT 1`);
      for (const envelope of rows) {
        if (envelope.change !== 'arrival' || envelope.isDraft) continue;
        // The folder's own turn may already have put it to a person for this wait, and that decision stands.
        if (putToPerson.get(this.messageFp(source, envelope), watchId, watchId)) continue;
        if (this.routeOne(source, envelope, rules, now, claimForSignIn?.(envelope)).consumed) return true;
      }
      if (last) this.db.prepare('UPDATE mail_watches SET look_back_pending = 0, updated_at = ? WHERE id = ?').run(now, watchId);
      return last;
    })();
  }

  /**
   * Ends rules and waits whose time is up, except on a folder another computer reads: only that computer knows how they
   * ended. Runs in the same database turn as matching, so a wait gets one result, never two. A rule stays until its
   * folder has been read past its last day, however long that takes, because email from before then is still its own. A
   * session has to be told something, so a wait gives up after a moment to catch up, counted from the last sleep or
   * restart (`awakeSince`).
   */
  expireDue(now: number, awakeSince = 0): number {
    return this.db.transaction(() => {
      let ended = this.db.prepare(`UPDATE mail_watches SET state = 'expired', rule_enc = NULL, updated_at = ?
        WHERE route != 'wait' AND ${LIVE_WATCH} AND expires_at <= ? AND EXISTS (SELECT 1 FROM mail_sources s
          WHERE s.id = source_id AND (s.mode = 'off' OR s.covered_through >= expires_at))`).run(now, now).changes;
      if (ended > 0) withdrawFromEndedRules(this.db, now);
      const due = this.db.prepare(`SELECT w.*, s.covered_through AS covered FROM mail_watches w JOIN mail_sources s ON s.id = w.source_id
        WHERE w.route = 'wait' AND s.remote_ref IS NULL AND w.${LIVE_WATCH} AND w.expires_at <= ?`).all<MailWatchRow & { covered: number | null }>(now);
      for (const watch of due) {
        const undecided = watch.withheld === 1;
        const covered = !undecided && watch.state === 'watching' && watch.covered !== null && watch.covered >= watch.expires_at!;
        if (!covered && !undecided && now < Math.max(watch.expires_at!, awakeSince) + EXPIRY_GRACE_MS) continue;
        this.expireWait(watch.id, covered ? 'no-match' : 'incomplete-check', now);
        ended += 1;
      }
      return ended;
    })();
  }

  /** The next moment anything needs doing for a wait or a rule's end, for the runtime's single timer. A rule past its last day waits for a read instead. */
  nextDeadline(now: number, awakeSince = 0): number | null {
    const row = this.db.prepare(`SELECT MIN(CASE WHEN expires_at > ? THEN expires_at ELSE MAX(expires_at, ?) + ? END) AS at
      FROM mail_watches WHERE ${LIVE_WATCH} AND expires_at IS NOT NULL AND (route = 'wait' OR expires_at > ?)
        AND source_id IN (SELECT id FROM mail_sources WHERE remote_ref IS NULL)`).get<{ at: number | null }>(now, awakeSince, EXPIRY_GRACE_MS, now);
    return row?.at ?? null;
  }

  /** Folders with something to do, and whether a short wait wants them checked quickly. */
  readableSources(now: number, signInScopes: readonly string[] = []): { source: MailSourceRow; fast: boolean }[] {
    return this.db.prepare(`SELECT s.*, EXISTS (SELECT 1 FROM mail_watches w WHERE w.source_id = s.id AND w.${LIVE_WATCH}) AS wanted,
        EXISTS (SELECT 1 FROM mail_watches w WHERE w.source_id = s.id AND w.${LIVE_WATCH} AND w.fast_until > ?) AS fast
      FROM mail_sources s WHERE s.remote_ref IS NULL AND s.mode != 'off' AND s.paused = 0 ORDER BY s.last_attempt_at`)
      .all<MailSourceRow & { wanted: number; fast: number }>(now)
      .filter((row) => row.wanted === 1 || signInScopes.includes(row.id))
      .map(({ wanted: _wanted, fast, ...source }) => ({ source, fast: fast === 1 || signInScopes.includes(source.id) }));
  }

  /** When a wait or rule ends, now or within the minute, if its folder has not been looked at since. */
  uncheckedDeadline(scopeRef: string, now: number): number | null {
    return this.db.prepare(`SELECT MIN(w.expires_at) AS at FROM mail_watches w JOIN mail_sources s ON s.id = w.source_id
      WHERE s.id = ? AND w.${LIVE_WATCH} AND w.expires_at <= ? AND COALESCE(s.last_attempt_at, 0) < w.expires_at`)
      .get<{ at: number | null }>(scopeRef, now + 60_000)?.at ?? null;
  }

  /** The network or computer is back: try failed folders at once instead of sitting out the delay. */
  retrySoon(now: number): void {
    this.db.prepare(`UPDATE mail_sources SET retry_at = NULL, ${ROUND_START_AFTER_FAILURE}, last_attempt_at = NULL, updated_at = ? WHERE health = 'retrying'`).run(now);
  }

  pendingLookBacks(scopeRef: string): { watchId: string; since: number }[] {
    return this.db.prepare(`SELECT id, starts_at FROM mail_watches WHERE source_id = ? AND look_back_pending = 1 AND ${LIVE_WATCH}`)
      .all<{ id: string; starts_at: number }>(scopeRef).map((row) => ({ watchId: row.id, since: row.starts_at }));
  }

  reviews(): MailReviewItem[] {
    return this.db.prepare(`SELECT d.*, w.source_id, w.purpose AS watch_purpose FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      WHERE d.state IN ('review', 'uncertain') ORDER BY d.created_at LIMIT 200`)
      .all<MailDeliveryRow & { source_id: string; watch_purpose: MailReviewItem['purpose'] }>().map((row) => ({
        matchId: row.id, scopeRef: row.source_id, purpose: row.watch_purpose, receivedAt: row.received_at,
        reason: (row.reason ?? 'delivery-uncertain') as MailReviewReason,
        watchIds: row.candidates_json ? JSON.parse(row.candidates_json) as string[] : [row.watch_id],
      }));
  }

  /** Drops settled detail and old identities. Anything still waiting, or awaiting a person, stays. */
  trim(now: number): void {
    this.db.transaction(() => {
      this.db.prepare(`UPDATE mail_deliveries SET message_enc = NULL WHERE message_enc IS NOT NULL AND state IN ('completed', 'cancelled', 'observed')`).run();
      // Read and never reported on: the recipient has had it for long enough.
      this.db.prepare(`UPDATE mail_deliveries SET state = 'completed', message_enc = NULL WHERE state = 'received' AND run_id IS NULL AND updated_at < ?`)
        .run(now - SETTLED_RETENTION_MS);
      this.db.prepare(`DELETE FROM mail_deliveries WHERE state IN ('completed', 'cancelled', 'observed') AND updated_at < ?`).run(now - SETTLED_RETENTION_MS);
      // A rule past its last day stays while its job still has to be given its schedule back.
      this.db.prepare(`DELETE FROM mail_watches WHERE state IN ('done', 'expired', 'cancelled') AND updated_at < ?
        AND NOT (route = 'project' AND state = 'expired' AND job_id IN (SELECT job_id FROM mail_started_jobs))
        AND NOT EXISTS (SELECT 1 FROM mail_deliveries d WHERE d.watch_id = mail_watches.id)`).run(now - SETTLED_RETENTION_MS);
      this.db.prepare('DELETE FROM mail_cases WHERE active_batch_id IS NULL AND updated_at < ?').run(now - SEEN_RETENTION_MS);
      this.db.prepare('DELETE FROM mail_reviews WHERE settled = 1 AND created_at < ?').run(now - SETTLED_RETENTION_MS);
      this.db.prepare('DELETE FROM mail_seen WHERE first_seen_at < ?').run(now - SEEN_RETENTION_MS);
    })();
  }

  // ---- Internals ----

  private routeOne(source: MailSourceRow, envelope: MailEnvelope, rules: MailRule[], now: number, forSignIn = false): { matches: number; consumed?: string } {
    const messageFp = this.messageFp(source, envelope);
    const caseFp = this.caseFp(source, envelope);
    const caseOwner = this.db.prepare('SELECT watch_id FROM mail_cases WHERE case_fp = ? ORDER BY updated_at DESC LIMIT 1').get<{ watch_id: string }>(caseFp);
    // A session that looked back may have been given this email just before the folder's own turn to read it.
    const taken = this.db.prepare(`SELECT 1 AS found FROM mail_watches w JOIN mail_deliveries d ON d.watch_id = w.id AND d.message_fp = ?
      WHERE w.source_id = ? AND w.route = 'wait' AND d.state NOT IN ('cancelled', 'observed', 'review') LIMIT 1`).get(messageFp, source.id) !== undefined;
    const usable = taken || this.sentFromMailbox(source, envelope) ? rules.filter((rule) => rule.route !== 'project') : rules;
    const routing = routeEnvelope(envelope, usable, caseOwner?.watch_id, forSignIn);
    const trial = source.mode === 'trial';
    const copyFp = envelope.internetMessageId && envelope.from
      ? this.vault.fingerprint('copy', source.mailbox_fp, envelope.internetMessageId, envelope.from) : null;
    const base = { messageFp, receivedAt: envelope.receivedAt, now, copyFp, caseFp };

    const addReview = (reason: MailReviewReason, among: MailRule[]) => {
      // A possible sign-in message leaves no handle behind that could lead back to it.
      const secretFree = reason === 'possible-sign-in-code';
      this.insertDelivery({ ...base, ...(secretFree ? { copyFp: null, caseFp: null } : {}), watchId: among[0].watchId, purpose: among[0].purpose,
        state: trial ? 'observed' : 'review', reason, candidates: among.map((rule) => rule.watchId), dueAt: now,
        message: trial || secretFree ? null : { messageId: envelope.key, reference: among[0].filters.reference ?? null } });
      return 1;
    };

    let matches = 0;
    let consumed: string | undefined;
    const { winner } = routing;
    let owned = taken || Boolean(routing.review);
    if (routing.review) {
      matches += addReview(routing.review.reason, routing.review.rules);
    } else if (winner) {
      owned = true;
      const copy = copyFp ? this.earlierCopy(copyFp, messageFp, winner, trial) : undefined;
      const foundAfterReset = source.resync_before !== null && envelope.receivedAt! < source.resync_before;
      // Records of handled email are gone by now. Mail from after the last complete check is new, however long that was.
      const arrivedLongAgo = envelope.receivedAt! < now - SETTLED_RETENTION_MS && source.covered_through !== null && envelope.receivedAt! < source.covered_through;
      if (copy && Math.abs((copy.received_at ?? 0) - envelope.receivedAt!) <= COPY_WINDOW_MS) {
        // Already handed over from another folder.
        this.db.prepare(ADD_MAIL_COUNT).run('duplicates-prevented' satisfies MailCount);
      } else if (copy) {
        matches += addReview('possible-copy', [winner]);
      } else if (foundAfterReset) {
        matches += addReview('found-after-reset', [winner]);
      } else if (arrivedLongAgo) {
        matches += addReview('arrived-long-ago', [winner]);
      } else {
        this.addWinner(source, winner, base, envelope, trial);
        matches += 1;
        if (winner.route === 'wait' && !trial) consumed = winner.watchId;
      }
    }
    for (const digest of routing.digests) {
      this.insertDelivery({ ...base, watchId: digest.watchId, purpose: digest.purpose, state: trial ? 'observed' : this.openState(digest.watchId),
        dueAt: now, ownedElsewhere: owned, message: trial ? null : { messageId: envelope.key, reference: null } });
      matches += 1;
    }
    for (const digest of routing.keptBack?.rules ?? []) {
      this.insertDelivery({ ...base, copyFp: null, caseFp: null, watchId: digest.watchId, purpose: digest.purpose, reason: routing.keptBack!.reason,
        state: trial ? 'observed' : this.openState(digest.watchId), dueAt: now, ownedElsewhere: owned, message: null });
      matches += 1;
    }
    // It went elsewhere, was held back or needs a person. Only that is saved, so none of these waits is told that nothing came.
    for (const wait of routing.waits) if (wait.watchId !== consumed) this.db.prepare('UPDATE mail_watches SET withheld = 1 WHERE id = ?').run(wait.watchId);
    return { matches, consumed };
  }

  /** The mailbox's own sent copies are never a request from someone else, so they start no job. */
  private sentFromMailbox(source: MailSourceRow, { from }: MailEnvelope): boolean {
    return from !== null && this.vault.fingerprint('mailbox', from) === source.mailbox_fp;
  }

  private addWinner(source: MailSourceRow, winner: MailRule, base: DeliveryBase, envelope: MailEnvelope, trial: boolean): void {
    const secret = this.openRule(winner.watchId);
    const grouping = winner.route === 'project' ? (secret?.groupingSeconds ?? DEFAULT_GROUPING_SECONDS) * 1_000 : 0;
    this.insertDelivery({ ...base, watchId: winner.watchId, purpose: winner.purpose, state: trial ? 'observed' : this.openState(winner.watchId),
      dueAt: nextOpenTime(secret?.hours, base.now + grouping),
      message: trial ? null : { messageId: envelope.key, reference: winner.filters.reference ?? null } });
    if (trial) return;
    if (winner.route === 'wait') {
      this.db.prepare(`UPDATE mail_watches SET state = 'matched', end_reason = 'matched', rule_enc = NULL, fast_until = NULL, updated_at = ? WHERE id = ?`)
        .run(base.now, winner.watchId);
    } else {
      this.db.prepare(`INSERT INTO mail_cases (job_id, case_fp, watch_id, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(job_id, case_fp) DO UPDATE SET updated_at = excluded.updated_at,
          watch_id = CASE WHEN active_batch_id IS NULL THEN excluded.watch_id ELSE watch_id END`).run(winner.jobId, base.caseFp, winner.watchId, base.now);
    }
  }

  private openState(watchId: string): MailDeliveryState {
    return this.getWatch(watchId)?.paused ? 'held' : 'pending';
  }

  private insertDelivery(input: DeliveryBase & {
    watchId: string; purpose: MailDeliveryRow['purpose']; state: MailDeliveryState; dueAt: number; reason?: string;
    candidates?: string[]; ownedElsewhere?: boolean; message?: MailMessageHandle | null;
  }): void {
    this.db.prepare(`INSERT INTO mail_deliveries (id, watch_id, message_fp, purpose, message_enc, copy_fp, case_fp, state, reason, candidates_json,
        owned_elsewhere, received_at, due_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(watch_id, message_fp, purpose) DO NOTHING`)
      .run(this.newId(), input.watchId, input.messageFp, input.purpose, input.message ? this.vault.seal(input.message) : null, input.copyFp ?? null,
        input.caseFp ?? null, input.state, input.reason ?? null, input.candidates ? JSON.stringify(input.candidates) : null,
        input.ownedElsewhere ? 1 : 0, input.receivedAt ?? null, input.dueAt, input.now, input.now);
  }

  /**
   * The same email from another folder, when it has already been acted on. What a trial saw was given to nobody, so only
   * another trial counts it. A job is not started twice for one email, but a session that waits must hear of it whoever
   * else had it, so only that session's own earlier copy counts.
   */
  private earlierCopy(copyFp: string, messageFp: string, winner: MailRule, trial: boolean): { received_at: number | null } | undefined {
    return this.db.prepare(`SELECT d.received_at FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      WHERE d.copy_fp = ? AND d.message_fp != ? AND w.route != 'digest' AND d.state != 'cancelled' AND (d.state != 'observed' OR ?)
        AND (? OR w.owner_key = ?) LIMIT 1`)
      .get<{ received_at: number | null }>(copyFp, messageFp, trial ? 1 : 0, winner.route === 'project' ? 1 : 0, winner.ownerKey);
  }

  private markSeen(source: MailSourceRow, envelope: MailEnvelope, now: number): boolean {
    return this.db.prepare(`INSERT INTO mail_seen (source_id, generation, message_fp, first_seen_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`)
      .run(source.id, source.seen_generation, this.messageFp(source, envelope), now).changes > 0;
  }

  private messageFp(source: MailSourceRow, envelope: MailEnvelope): string {
    return this.vault.fingerprint('message', source.id, String(source.seen_generation), envelope.key);
  }

  /** One conversation with one sender. Two customers never share a case, whatever their subjects say. */
  private caseFp(source: MailSourceRow, envelope: MailEnvelope): string {
    return envelope.conversationId && envelope.from
      ? this.vault.fingerprint('case', source.mailbox_fp, envelope.conversationId, envelope.from)
      : this.vault.fingerprint('case', source.mailbox_fp, 'message', envelope.key);
  }

  private liveRules(sourceId: string): MailRule[] {
    return this.db.prepare(`SELECT * FROM mail_watches WHERE source_id = ? AND ${LIVE_WATCH}`).all<MailWatchRow>(sourceId).map((row) => ({
      watchId: row.id, route: row.route, purpose: row.purpose, jobId: row.job_id,
      // One computer can hold waits for several conversations, and only it knows which is which.
      ownerKey: row.owner_kind === 'device' ? row.id : row.owner_key,
      filters: this.vault.open<MailRuleSecret>(row.rule_enc!).filters, startsAt: row.starts_at, expiresAt: row.expires_at, createdAt: row.created_at,
    }));
  }

  private expireWait(watchId: string, end: 'no-match' | 'incomplete-check', now: number): void {
    this.db.prepare(`UPDATE mail_watches SET state = 'expired', end_reason = ?, rule_enc = NULL, updated_at = ? WHERE id = ?`).run(end, now, watchId);
    this.insertDelivery({ watchId, messageFp: 'timeout', purpose: 'timeout', state: 'pending', dueAt: now, now });
  }

  /** Messages may have been missed. James is told until he has looked, and each wait here ends as not known, because its email may be one of them. */
  private noteGap(sourceId: string, now: number): void {
    this.db.prepare('UPDATE mail_sources SET gap_at = COALESCE(gap_at, ?) WHERE id = ?').run(now, sourceId);
    for (const { id } of this.db.prepare(`SELECT id FROM mail_watches WHERE source_id = ? AND route = 'wait' AND ${LIVE_WATCH}`).all<{ id: string }>(sourceId)) {
      this.expireWait(id, 'incomplete-check', now);
    }
  }

  /**
   * Ends rules and blocks whatever they had not yet handed over. Work already with a recipient is left alone, and an
   * email found for a session that has closed goes to James. A home base that reads the folder is told later, except
   * when it is the one that took the folder away.
   */
  private endWatches(where: string, params: string[], end: MailWatchEnd, now: number): number {
    const ids = this.db.prepare(`SELECT id FROM mail_watches WHERE ${where} AND state NOT IN ('done', 'expired', 'cancelled')`).all<{ id: string }>(...params);
    for (const { id } of ids) {
      this.db.prepare(`UPDATE mail_watches SET state = 'cancelled', end_reason = ?, rule_enc = NULL, version = version + 1, updated_at = ?,
        remote_end_pending = ? AND EXISTS (SELECT 1 FROM mail_sources s WHERE s.id = source_id AND s.remote_ref IS NOT NULL) WHERE id = ?`)
        .run(end, now, end === 'permission-lost' ? 0 : 1, id);
      const notHandedOver = `watch_id = ? AND (state IN ('held', 'pending') OR (state = 'claimed' AND dispatched_at IS NULL AND run_id IS NULL))`;
      if (end === 'session-ended') {
        this.db.prepare(`UPDATE mail_deliveries SET state = 'review', reason = 'recipient-gone', lease_id = NULL, updated_at = ? WHERE purpose != 'timeout' AND ${notHandedOver}`).run(now, id);
      }
      this.db.prepare(`UPDATE mail_deliveries SET state = 'cancelled', message_enc = NULL, lease_id = NULL, updated_at = ? WHERE ${notHandedOver}`).run(now, id);
      // The session chose neither of the others, so it is told that nothing is coming.
      if (end === 'permission-lost') this.insertDelivery({ watchId: id, messageFp: 'timeout', purpose: 'timeout', state: 'pending', dueAt: now, now });
    }
    return ids.length;
  }

  /** Nobody was relying on it until now, so it isn't late yet, whatever its last check was. */
  private neededAgain(sourceId: string, now: number): void {
    this.db.prepare('UPDATE mail_sources SET needed_since = ?, failed_since = NULL WHERE id = ?').run(now, sourceId);
  }

  private restartFrom(sourceId: string, now: number): void {
    this.db.prepare(`UPDATE mail_sources SET position_enc = NULL, completed_position_enc = NULL, position_rev = position_rev + 1, baseline_at = NULL,
      covered_through = NULL, round_started_at = NULL, resync_before = NULL, health = 'starting', health_reason = NULL, failures = 0,
      retry_at = NULL, updated_at = ? WHERE id = ?`).run(now, sourceId);
  }

  private currentSource(scope: MailFolderScope): MailSourceRow | undefined {
    const source = this.getSource(scope.scopeRef);
    return source && source.grant_version === scope.grantVersion ? source : undefined;
  }

  private requireSource(scopeRef: string): MailSourceRow {
    const source = this.getSource(scopeRef);
    if (!source) throw new MailRefusal('That mailbox folder has not been approved for watching.');
    return source;
  }

  private hasLiveWatch(sourceId: string): boolean {
    return this.db.prepare(`SELECT 1 AS found FROM mail_watches WHERE source_id = ? AND ${LIVE_WATCH} LIMIT 1`).get(sourceId) !== undefined;
  }

  private earliestStart(sourceId: string, now: number): number {
    const row = this.db.prepare(`SELECT MIN(starts_at) AS at FROM mail_watches WHERE source_id = ? AND ${LIVE_WATCH}`).get<{ at: number | null }>(sourceId);
    return Math.min(now, row?.at ?? now);
  }

  private countUnsettled(sourceId: string): number {
    return this.db.prepare(`SELECT COUNT(*) AS n FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      WHERE w.source_id = ? AND d.${UNSETTLED}`).get<{ n: number }>(sourceId)?.n ?? 0;
  }

  private receiptOf(row: MailWatchRow): MailWatchReceipt {
    return toReceipt(row, this.getSource(row.source_id)?.covered_through ?? null);
  }
}

interface DeliveryBase {
  messageFp: string; now: number; receivedAt?: number | null; copyFp?: string | null; caseFp?: string | null;
}

/** Every key at any depth, so the fingerprint of a request doesn't depend on the order its fields were written in. */
function flatten(value: unknown, keys: Record<string, true> = {}): Record<string, true> {
  if (Array.isArray(value)) value.forEach((entry) => flatten(entry, keys));
  else if (value && typeof value === 'object') for (const [key, entry] of Object.entries(value)) { keys[key] = true; flatten(entry, keys); }
  return keys;
}
