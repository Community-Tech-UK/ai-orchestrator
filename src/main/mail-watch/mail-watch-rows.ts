import type {
  MailDeliveryOutcome, MailDeliveryState, MailFolderScope, MailKeptBackReason, MailMatchSummary, MailProvider, MailPurpose, MailRoute, MailSourceHealth,
  MailSourceMode, MailWatchEnd, MailWatchFilters, MailWatchReceipt, MailWatchState,
} from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { MailWatchHours } from './mail-matcher';

export interface MailSourceRow {
  id: string; provider: MailProvider; connector_id: string; account_key: string; mailbox_fp: string; folder_id: string;
  label: string; mode: MailSourceMode; paused: number; grant_version: number;
  seen_generation: number; position_enc: string | null; position_rev: number; completed_position_enc: string | null;
  baseline_at: number | null; covered_through: number | null; round_started_at: number | null; resync_before: number | null;
  last_attempt_at: number | null; health: MailSourceHealth; health_reason: string | null; failures: number; retry_at: number | null;
  /** When something last began to need this folder after a time when nothing did, or it was paused or off. */
  needed_since: number | null; failed_since: number | null; last_recovery_ms: number | null;
  /** When messages may have been missed. Kept until James says he has looked. */
  gap_at: number | null;
  remote_ref: string | null;
}

export interface MailWatchRow {
  id: string; source_id: string; owner_kind: string; owner_key: string; instance_id: string | null; request_key: string;
  request_fp: string; version: number; route: Exclude<MailRoute, 'browser'>; purpose: MailPurpose; job_id: string | null;
  rule_enc: string | null; starts_at: number; expires_at: number | null; fast_until: number | null; look_back_pending: number; paused: number; moved_on: number;
  skip_when_empty: number;
  /** An email that fitted this wait was kept back as a possible sign-in message. */
  withheld: number;
  state: MailWatchState; end_reason: MailWatchEnd | null; created_at: number;
  remote_watch_id: string | null; remote_end_pending: number;
}

/** Running totals that outlast the rows they count. */
export type MailCount = 'duplicates-prevented' | 'empty-reviews-skipped';
export const ADD_MAIL_COUNT = 'INSERT INTO mail_counts (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1';

/** What `rule_enc` holds. Removed as soon as the rule ends. */
export interface MailRuleSecret {
  filters: MailWatchFilters;
  hours?: MailWatchHours;
  groupingSeconds?: number;
}

/** What `message_enc` holds: enough to find the exact message again, and removed once the delivery settles. */
export interface MailMessageHandle {
  messageId: string;
  reference: string | null;
}

export interface MailDeliveryRow {
  id: string; watch_id: string; message_fp: string; purpose: MailPurpose | 'timeout'; message_enc: string | null;
  copy_fp: string | null; case_fp: string | null; batch_id: string | null; state: MailDeliveryState; reason: string | null;
  candidates_json: string | null; owned_elsewhere: number; received_at: number | null; due_at: number; attempt: number;
  lease_id: string | null; lease_until: number | null; dispatched_at: number | null; run_id: string | null; outcome: MailDeliveryOutcome | null;
  outcome_run_id: string | null;
  remote_id: string | null; remote_batch_id: string | null; created_at: number;
}

/**
 * Nothing is handed over for a rule that has ended. One James ended takes its waiting emails with it. One that started a
 * job until its last day leaves them for him to place. One that fed a scheduled review keeps them for the next review, and
 * `MailJobDelivery` leaves them for him too once no review can collect them.
 */
export function withdrawFromEndedRules(db: SqliteDriver, now: number): void {
  db.prepare(`UPDATE mail_deliveries SET state = 'cancelled', message_enc = NULL, updated_at = ? WHERE state IN ('held', 'pending')
    AND watch_id IN (SELECT id FROM mail_watches WHERE route != 'wait' AND state = 'cancelled')`).run(now);
  db.prepare(`UPDATE mail_deliveries SET state = 'review', reason = 'rule-ended', updated_at = ? WHERE state IN ('held', 'pending')
    AND watch_id IN (SELECT id FROM mail_watches WHERE route = 'project' AND state = 'expired')`).run(now);
}

export function toScope(row: MailSourceRow): MailFolderScope {
  return {
    scopeRef: row.id, provider: row.provider, connectorId: row.connector_id, accountKey: row.account_key,
    folderId: row.folder_id, grantVersion: row.grant_version,
  };
}

export function toReceipt(row: MailWatchRow, coveredThrough: number | null): MailWatchReceipt {
  return {
    watchId: row.id, scopeRef: row.source_id, route: row.route, purpose: row.purpose, state: row.state, end: row.end_reason,
    startsAt: row.starts_at, expiresAt: row.expires_at, coveredThrough,
  };
}

/** Why a scheduled review is only told that this email came. Nothing that leads back to the email was saved. */
export function keptBackReason({ reason, state }: MailDeliveryRow): MailKeptBackReason | null {
  return state !== 'review' && (reason === 'possible-sign-in-code' || reason === 'headers-unclear') ? reason : null;
}

export const KEPT_BACK: Record<MailKeptBackReason, string> = {
  'possible-sign-in-code': 'it looks like a sign-in or password email, or came from a site Harness was signing in to', 'headers-unclear': 'its sender, subject or time can\'t be read clearly',
};

export function toSummary(row: MailDeliveryRow): MailMatchSummary {
  return {
    matchId: row.id, batchId: row.batch_id, purpose: row.purpose === 'timeout' ? 'other' : row.purpose, receivedAt: row.received_at,
    caseRef: row.case_fp?.slice(0, 12) ?? null, state: row.state, ownedElsewhere: row.owned_elsewhere === 1,
    ...(row.outcome ? { reported: row.outcome } : {}),
  };
}
