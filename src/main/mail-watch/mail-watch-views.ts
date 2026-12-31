import type {
  MailDeliveryState, MailFault, MailFolderView, MailReviewView, MailRuleView, MailWaitView, MailWatchTotals,
} from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { reviewChoices } from './mail-delivery-store';
import { nextOpenTime } from './mail-matcher';
import type { MailCount, MailSourceRow, MailWatchRow } from './mail-watch-rows';
import type { MailWatchStore } from './mail-watch-store';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Folders are checked every minute, so this long without a complete check is a fault and not a busy moment. */
const NOT_CHECKED_AFTER_MS = 10 * MINUTE_MS;
/** The reader takes a turn at least once a minute. */
const READER_STOPPED_AFTER_MS = 5 * MINUTE_MS;
const QUEUE_OLD_AFTER_MS = 2 * HOUR_MS;
/** Long enough for Harness's own recovery, such as making room in a full context, to have worked. */
const SESSION_STUCK_AFTER_MS = 15 * MINUTE_MS;
const WAITING = `d.state IN ('held', 'pending') AND d.purpose != 'timeout'`;
const JOINED = 'FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id JOIN mail_sources s ON s.id = w.source_id';
const HOME_BASE_PREFIX = 'home-base:';

export interface MailJobSummary {
  id: string;
  name: string;
  enabled: boolean;
  /** The email rule the job starts from, if one does. */
  watchId: string | null;
  /** Why an email may not start this job, or null when it may. */
  problem: string | null;
  /** Why its scheduled run can't collect emails, or null when it can. */
  reviewProblem: string | null;
  /** It is due to run again, or a run is under way. */
  hasRunToCome: boolean;
}

export interface MailFolderEmails { watchId: string; given: number; kept: number }

/** What the Windows checker may know: which folder or job, what is wrong and since when. */
export interface MailHealthReport { problems: Pick<MailFault, 'id' | 'message' | 'since'>[] }

export interface MailReaderState {
  paused: boolean;
  lastTurnAt: number;
  /** Since when it has been free to read. A folder can't be late for the time before. */
  ableSince: number;
  /** The link to a home base can't be used at all, which is reported by itself. */
  linkBroken: boolean;
  now: number;
}

/** Read-only summaries for people and for the Windows checker. Counts, times and names James chose; nothing from an email. */
export class MailWatchViews {
  constructor(private readonly db: SqliteDriver, private readonly store: MailWatchStore) {}

  folders(jobs: MailJobSummary[]): MailFolderView[] {
    const rows = new Map(this.db.prepare('SELECT * FROM mail_sources').all<MailSourceRow>().map((row) => [row.id, row]));
    const last = this.db.prepare(`SELECT d.created_at AS at, CASE WHEN d.reason = 'dismissed' THEN d.reason ELSE d.state END AS state, w.job_id ${JOINED}
      WHERE s.id = ? AND d.purpose != 'timeout' AND d.state != 'observed' AND d.reason IS NOT 'given-already' ORDER BY d.created_at DESC LIMIT 1`);
    // One a home base no longer lets this computer use is kept for its history. James can do nothing with it.
    return this.store.listSources().filter(({ scopeRef, mode }) => mode !== 'off' || rows.get(scopeRef)!.remote_ref === null).map((status): MailFolderView => {
      const row = rows.get(status.scopeRef)!;
      const match = last.get<{ at: number; state: MailDeliveryState | 'dismissed'; job_id: string | null }>(status.scopeRef);
      return {
        ...status, ...this.waiting('s.id = ?', status.scopeRef),
        readBy: row.remote_ref === null ? null : row.connector_id.replace(HOME_BASE_PREFIX, ''),
        lastMatch: match ? { at: match.at, state: match.state, to: match.job_id && nameOf(jobs, match.job_id) } : null,
        lastRecoveryMs: row.last_recovery_ms,
      };
    });
  }

  rules(jobs: MailJobSummary[]): MailRuleView[] {
    return this.db.prepare(`SELECT w.*, s.mode, (SELECT COUNT(*) FROM mail_deliveries d WHERE d.watch_id = w.id AND d.state = 'observed') AS observed
      FROM mail_watches w JOIN mail_sources s ON s.id = w.source_id WHERE w.route != 'wait' AND w.state IN ('pending', 'watching') ORDER BY w.created_at, w.id`)
      .all<MailWatchRow & { mode: MailRuleView['mode']; observed: number }>().map((row) => ({
        watchId: row.id, jobId: row.job_id!, jobName: jobs.find((job) => job.id === row.job_id)?.name ?? null, route: row.route as MailRuleView['route'],
        scopeRef: row.source_id, purpose: row.purpose, mode: row.mode, paused: row.paused === 1, expiresAt: row.expires_at,
        ...this.waiting('w.id = ?', row.id), observedMatches: row.observed,
      }));
  }

  waits(sessions: { find(threadId: string): string | null; deviceName(ownerKey: string): string | null }, ownerKey?: string): MailWaitView[] {
    return this.db.prepare(`SELECT w.* FROM mail_watches w
      WHERE w.route = 'wait' AND w.state IN ('pending', 'watching', 'matched') AND (? IS NULL OR w.owner_key = ?) ORDER BY w.expires_at, w.id LIMIT 200`)
      .all<MailWatchRow>(ownerKey ?? null, ownerKey ?? null).map((row) => ({
        watchId: row.id, mailbox: this.store.getSource(row.source_id)!.label, purpose: row.purpose, state: row.state as MailWaitView['state'], expiresAt: row.expires_at!,
        instanceId: row.owner_kind === 'session' ? sessions.find(row.owner_key) : null,
        deviceName: row.owner_kind === 'device' ? sessions.deviceName(row.owner_key) ?? 'A computer that is no longer paired' : null,
      }));
  }

  /** `label` names a rule by its job, or says that it is a session's wait. */
  reviews(label: (watchId: string) => string | null): MailReviewView[] {
    return this.store.reviews().map((item) => ({
      ...item, mailbox: this.store.getSource(item.scopeRef)?.label ?? 'A removed mailbox',
      choices: reviewChoices(this.db, item.matchId).flatMap((watchId) => { const name = label(watchId); return name === null ? [] : [{ watchId, label: name }]; }),
    }));
  }

  oldestReviewAt(): number | null {
    return this.db.prepare(`SELECT MIN(created_at) AS at FROM mail_deliveries WHERE state IN ('review', 'uncertain')`).get<{ at: number | null }>()?.at ?? null;
  }

  totals(now: number): MailWatchTotals {
    const times = this.db.prepare(`SELECT d.dispatched_at - MAX(d.created_at, d.due_at) AS took ${JOINED} WHERE d.dispatched_at > ? AND d.purpose != 'timeout' ORDER BY took`)
      .all<{ took: number }>(now - 30 * 24 * HOUR_MS).map((row) => Math.max(0, row.took));
    const count = (name: MailCount) => this.db.prepare('SELECT value FROM mail_counts WHERE name = ?').get<{ value: number }>(name)?.value ?? 0;
    return {
      handedOver: times.length, typicalHandOverMs: times[Math.floor(times.length / 2)] ?? null, slowestHandOverMs: times.at(-1) ?? null,
      duplicatesPrevented: count('duplicates-prevented'), emptyReviewsSkipped: count('empty-reviews-skipped'),
    };
  }

  /** One entry per thing that needs doing something about. Each goes away by itself once it is put right. */
  faults(jobs: MailJobSummary[], floodedJobs: string[], reader: MailReaderState, stuckSession: (threadId: string) => StuckSession | null): MailFault[] {
    if (reader.paused) return [];
    const { now } = reader;
    const faults: MailFault[] = [];
    const folders = this.folders(jobs).filter((folder) => folder.mode !== 'off' && !folder.paused && folder.activeWatches > 0);
    const stopped = now - reader.lastTurnAt > READER_STOPPED_AFTER_MS;
    if (stopped && folders.some((folder) => folder.readBy === null)) {
      faults.push({ id: 'reader-stopped', kind: 'reader-stopped', since: reader.lastTurnAt, message: 'Harness has stopped checking email. Restart Harness to start it again.' });
    }
    for (const folder of folders) {
      const fault = folderFault(folder, this.store.getSource(folder.scopeRef)!, reader);
      if (fault && !(stopped && fault.kind === 'not-checked')) faults.push({ ...fault, id: `${fault.kind}:${folder.scopeRef}`, scopeRef: folder.scopeRef });
    }
    for (const { id, gap_at } of this.db.prepare('SELECT id, gap_at FROM mail_sources WHERE gap_at IS NOT NULL ORDER BY gap_at').all<MailSourceRow>()) {
      faults.push({
        id: `may-have-missed:${id}`, kind: 'may-have-missed', since: gap_at!, scopeRef: id,
        message: `Harness may have missed some emails in ${this.store.getSource(id)!.label} before ${new Date(gap_at!).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. Look through that folder yourself.`,
      });
    }
    for (const rule of this.rules(jobs)) {
      const job = jobs.find((entry) => entry.id === rule.jobId);
      if (rule.paused || rule.mode !== 'live' || !job || this.store.getSource(rule.scopeRef)!.paused) continue;
      if (rule.route === 'digest' && job.reviewProblem) {
        faults.push({
          id: `cannot-collect:${rule.watchId}`, kind: 'cannot-collect', since: rule.oldestWaitingAt ?? this.store.getWatch(rule.watchId)!.starts_at, jobId: rule.jobId,
          message: `"${job.name}" can't review the emails collected for it. ${job.reviewProblem} Change the job, or delete its email rule.`,
        });
        continue;
      }
      if (rule.waiting === 0) continue;
      const about = { jobId: rule.jobId, since: rule.oldestWaitingAt! };
      const messages = `${rule.waiting} ${rule.waiting === 1 ? 'email is' : 'emails are'} waiting`;
      if (!job.enabled) {
        faults.push({ ...about, id: `job-off:${rule.watchId}`, kind: 'job-off', message: `${messages} for "${job.name}", which is switched off. Switch the job on, or delete its email rule.` });
      } else if (rule.route === 'digest') {
        // Otherwise they wait for the job's next scheduled run.
        if (!job.hasRunToCome) faults.push({ ...about, id: `cannot-collect:${rule.watchId}`, kind: 'cannot-collect', message: `${messages} for "${job.name}", which has no next run. Give the job a new time, or delete its email rule.` });
      } else if (floodedJobs.includes(rule.jobId)) {
        faults.push({ ...about, id: `too-many-starts:${rule.watchId}`, kind: 'too-many-starts', message: `So many emails arrived that "${job.name}" has been slowed down. ${messages}. Pause the rule if this isn't expected.` });
      } else if (this.heldUp(rule.watchId, rule.oldestWaitingAt!, now)) {
        faults.push({ ...about, id: `queue-old:${rule.watchId}`, kind: 'queue-old', message: `${messages} for "${job.name}", the oldest for over two hours. Open the job to see what is holding it up.` });
      }
    }
    for (const { threadId, since } of this.db.prepare(`SELECT w.owner_key AS threadId, MIN(d.created_at) AS since ${JOINED}
      WHERE w.owner_kind = 'session' AND ${WAITING} GROUP BY w.owner_key HAVING since <= ?`).all<{ threadId: string; since: number }>(now - SESSION_STUCK_AFTER_MS)) {
      const session = stuckSession(threadId);
      if (session?.why === 'account-limit') faults.push({ id: `session-limited:${threadId}`, kind: 'session-limited', since, message: `An email that "${session.name}" was waiting for has arrived, but its AI account has reached a usage limit. Harness hands the email over when the limit lifts. If another account has room, you can move the session to it.` });
      else if (session) faults.push({ id: `session-stuck:${threadId}`, kind: 'session-stuck', since, message: `An email that "${session.name}" was waiting for has arrived, but that session stopped with a problem. Open the session, put the problem right and send it a message.` });
    }
    return faults;
  }

  /** Waiting for a rule's own hours is not being held up. */
  private heldUp(watchId: string, oldestWaitingAt: number, now: number): boolean {
    const twoHoursAgo = now - QUEUE_OLD_AFTER_MS;
    if (oldestWaitingAt >= twoHoursAgo) return false;
    const hours = this.store.openRule(watchId)?.hours;
    const isOpen = (at: number) => nextOpenTime(hours, at) === at;
    // Hours shorter than two a day never pass the second check, so a full day since it could first start counts too.
    return isOpen(now) && (isOpen(twoHoursAgo) || now - nextOpenTime(hours, oldestWaitingAt) > 24 * HOUR_MS);
  }

  /** Emails found for a rule that nobody has finished with. */
  unfinished(watchId: string): number {
    return this.db.prepare(`SELECT COUNT(*) AS n FROM mail_deliveries WHERE watch_id = ? AND purpose != 'timeout' AND state IN ('held', 'pending', 'claimed', 'received')`).get<{ n: number }>(watchId)!.n;
  }

  /**
   * Emails found in a folder and not finished with, by rule or wait: those a run or session has been given, and those still
   * kept for a rule. One past its last day can keep some for its job's next review. One that was deleted keeps none.
   */
  emailsIn(scopeRef: string): MailFolderEmails[] {
    const given = `(d.run_id IS NOT NULL OR (w.route = 'wait' AND d.dispatched_at IS NOT NULL))`;
    return this.db.prepare(`SELECT w.id AS watchId, SUM(${given}) AS given, SUM(w.route != 'wait' AND w.state != 'cancelled' AND NOT ${given}) AS kept ${JOINED}
      WHERE s.id = ? AND d.purpose != 'timeout' AND d.state IN ('held', 'pending', 'claimed', 'received') GROUP BY w.id`).all<MailFolderEmails>(scopeRef);
  }

  private waiting(where: string, id: string): { waiting: number; oldestWaitingAt: number | null } {
    const row = this.db.prepare(`SELECT COUNT(*) AS n, MIN(d.created_at) AS oldest ${JOINED} WHERE ${WAITING} AND ${where}`).get<{ n: number; oldest: number | null }>(id);
    return { waiting: row?.n ?? 0, oldestWaitingAt: row?.oldest ?? null };
  }
}

/** A session that an arrived email can't be handed to, and why. */
export interface StuckSession { name: string; why: 'problem' | 'account-limit' }

type FolderFault = Pick<MailFault, 'kind' | 'message' | 'since'>;

function folderFault(folder: MailFolderView, row: MailSourceRow, { ableSince, linkBroken, now }: MailReaderState): FolderFault | null {
  // Only time when it was needed and could be read counts as late.
  const since = row.failed_since ?? Math.max(folder.coveredThrough ?? row.baseline_at ?? 0, row.needed_since ?? 0, ableSince);
  const late = now - since >= NOT_CHECKED_AFTER_MS;
  const { label } = folder;
  const local = row.provider === 'imap';
  if (folder.readBy !== null) return folder.healthReason?.startsWith('home-base-') && linkBroken ? null : homeBaseFault(folder, folder.readBy, since, late);
  switch (folder.health) {
    case 'permission-lost': return {
      kind: 'permission-changed', since, message: folder.healthReason === 'connection-removed'
        ? `The mail connection for ${label} has been removed, so Harness no longer reads that folder. Remove the folder, then add it and its rules again on a connection you have now.`
        : local ? `The mailbox for ${label} refused its saved password, so Harness can't read that folder. Ask a session on this computer to correct the password in the local mail server's list of accounts. Leave the folder as it is. Harness tries again within 15 minutes, then picks up what arrived meanwhile.`
        : `Harness may no longer read ${label}. Put its connection right in Settings, for example by signing in again. Leave the folder as it is. Harness tries again within 15 minutes, then picks up what arrived meanwhile.`,
    };
    case 'folder-missing': return { kind: 'folder-missing', since, message: `${label} can't be found in the mailbox. Put the folder back, or remove it here.` };
    case 'storage-blocked': return folder.healthReason === 'queue-full'
      ? { kind: 'cannot-save', since, message: `Too many emails from ${label} are waiting, so Harness has stopped reading it. Deal with the ones waiting, or delete a rule.` }
      : { kind: 'cannot-save', since, message: `Harness can't save what it reads from ${label}, so it has stopped reading it. Check that this computer has free space, then restart Harness.` };
    default:
      if (!late) return null;
      return folder.health === 'retrying'
        ? { kind: 'connection-lost', since, message: `Harness can't reach ${label}. It keeps trying. Check this computer's internet connection${local
          ? '. If the mailbox has been taken off the local mail server, remove the folder here.' : ' and the mailbox\'s sign-in.'}` }
        : { kind: 'not-checked', since, message: `${label} has not been fully checked for over ten minutes. Harness keeps trying.` };
  }
}

/** The home base reads this folder, so what needs putting right is there or on the way there. */
function homeBaseFault({ label, health, healthReason }: MailFolderView, homeBase: string, since: number, late: boolean): FolderFault | null {
  if (healthReason === 'home-base-unreachable') {
    return late ? { kind: 'connection-lost', since, message: `This computer can't reach ${homeBase}, which reads ${label}. It keeps trying. Check that ${homeBase} is on with Harness running, and that both computers are online.` } : null;
  }
  if (healthReason === 'home-base-refused') {
    return late ? { kind: 'connection-lost', since, message: `${homeBase} reads ${label}, and is on, but can't answer this computer about email. Open Automations in Harness there to see if it reports a problem, and update Harness on both computers.` } : null;
  }
  const there = `Open Automations in Harness on ${homeBase} to see what to do.`;
  switch (health) {
    case 'permission-lost': return { kind: 'permission-changed', since, message: `${homeBase} may no longer read ${label}. ${there}` };
    case 'folder-missing': return { kind: 'folder-missing', since, message: `${homeBase} can't find ${label} in the mailbox. ${there}` };
    case 'storage-blocked': return { kind: 'cannot-save', since, message: `${homeBase} has stopped reading ${label}. ${there}` };
    default: return late ? { kind: 'not-checked', since, message: `${homeBase} has not fully checked ${label} for over ten minutes. ${there}` } : null;
  }
}

function nameOf(jobs: MailJobSummary[], jobId: string): string { return jobs.find((job) => job.id === jobId)?.name ?? 'A deleted job'; }
