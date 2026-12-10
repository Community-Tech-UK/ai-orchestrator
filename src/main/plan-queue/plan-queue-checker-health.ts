/**
 * How each reviewer provider has been starting (migration 067). Two starts that fail in a row leave a provider out of
 * the reviewer choice. It is tried once a day, silently, for 14 days and put back at its first start. After 14 days
 * with no start it is held out until James puts it back. A provider with no row has started fine.
 */
import type { SqliteDriver } from '../db/sqlite-driver';
import { getLogger } from '../logging/logger';
import { providerName } from '../../shared/display-names';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';

const logger = getLogger('PlanQueueCheckerHealth');

/** Ordinary history events (not timing rows): a reviewer was left out, put back, or held out until James puts it back. */
export const CHECKER_LEFT_OUT = 'checker-left-out';
export const CHECKER_PUT_BACK = 'checker-put-back';
export const CHECKER_HELD_OUT = 'checker-held-out';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOLD_AFTER_MS = 14 * DAY_MS;
const FAILED_STARTS_TO_LEAVE_OUT = 2;

/** Said of a reviewer left out, in a "no reviewer" message that names it. */
export const CHECKER_LEFT_OUT_REASON = 'could not start twice in a row and is left out until it starts again';
export const CHECKER_HELD_OUT_REASON = 'could not start for 14 days and is held out until you put it back';

interface HealthRow { provider: string; failed_starts: number; out_since: number | null; last_trial_at: number | null; held: number }

/** A trial taken by `claimTrial`: the provider, the stamp before it and the stamp it made. */
export interface TrialClaim { provider: string; previous: number | null; at: number }

export class PlanQueueCheckerHealth {
  constructor(private readonly db: SqliteDriver, private readonly now: () => number = Date.now) {}

  /** A start failed. The second failure in a row leaves the provider out; a failed trial of one already out only stamps the time. */
  recordStartFailed(provider: string): { leftOut: boolean } {
    const now = this.now();
    const row = this.row(provider);
    if (row?.out_since != null) {
      this.db.prepare('UPDATE plan_queue_checker_health SET last_trial_at = ? WHERE provider = ?').run(now, provider);
      return { leftOut: false };
    }
    const failed = (row?.failed_starts ?? 0) + 1;
    const leftOut = failed >= FAILED_STARTS_TO_LEAVE_OUT;
    this.db.prepare(`INSERT INTO plan_queue_checker_health (provider, failed_starts, out_since) VALUES (?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET failed_starts = excluded.failed_starts, out_since = excluded.out_since`)
      .run(provider, failed, leftOut ? now : null);
    return { leftOut };
  }

  /** A start worked: the count of failures ends, and a provider that was out is back. A held one stays held until James puts it back. */
  recordStarted(provider: string): { putBack: boolean } {
    const row = this.row(provider);
    if (!row || row.held === 1) return { putBack: false };
    this.db.prepare('DELETE FROM plan_queue_checker_health WHERE provider = ?').run(provider);
    return { putBack: row.out_since != null };
  }

  /** James's put-back: clears the row, so the provider starts clean. True when there was a row to clear. */
  putCheckerBack(provider: string): boolean {
    return this.db.prepare('DELETE FROM plan_queue_checker_health WHERE provider = ?').run(provider).changes > 0;
  }

  /** Left out of the reviewer choice right now: out, and either held or not yet due a trial. */
  isOut(provider: string, now: number): boolean {
    const row = this.row(provider);
    return row?.out_since != null && (row.held === 1 || !this.trialDue(provider, now));
  }

  /** A day since the last trial (or since it went out), and under 14 days since it went out. */
  trialDue(provider: string, now: number): boolean {
    const row = this.row(provider);
    if (row?.out_since == null || row.held === 1) return false;
    return now - row.out_since < HOLD_AFTER_MS && now - (row.last_trial_at ?? row.out_since) >= DAY_MS;
  }

  /** Every provider that is out (held or not), whether or not a trial is due. */
  outProviders(): { provider: string; held: boolean }[] {
    return this.db.prepare('SELECT * FROM plan_queue_checker_health WHERE out_since IS NOT NULL ORDER BY provider')
      .all<HealthRow>().map(row => ({ provider: row.provider, held: row.held === 1 }));
  }

  /**
   * Takes the day's trial for a provider that is due one, by stamping it now. The check and the stamp happen together,
   * so of two jobs choosing a reviewer at once only one is let through. Null when no trial is due. The caller gives the
   * trial back with `releaseTrial` unless the provider is the one picked.
   */
  claimTrial(provider: string, now: number): TrialClaim | null {
    if (!this.trialDue(provider, now)) return null;
    const previous = this.row(provider)?.last_trial_at ?? null;
    this.db.prepare('UPDATE plan_queue_checker_health SET last_trial_at = ? WHERE provider = ? AND out_since IS NOT NULL').run(now, provider);
    return { provider, previous, at: now };
  }

  /** A claimed trial that was not used (another reviewer was picked): the next job may take it. A stamp made since is left. */
  releaseTrial(claim: TrialClaim): void {
    this.db.prepare('UPDATE plan_queue_checker_health SET last_trial_at = ? WHERE provider = ? AND last_trial_at = ? AND out_since IS NOT NULL')
      .run(claim.previous, claim.provider, claim.at);
  }

  /** Providers out for 14 days with no start become held; returns the ones that just did, so each is named once. */
  holdExpired(now: number): string[] {
    const expired = this.db.prepare('SELECT * FROM plan_queue_checker_health WHERE out_since IS NOT NULL AND held = 0')
      .all<HealthRow>().filter(row => now - (row.out_since ?? now) >= HOLD_AFTER_MS);
    for (const row of expired) this.db.prepare('UPDATE plan_queue_checker_health SET held = 1 WHERE provider = ?').run(row.provider);
    return expired.map(row => row.provider);
  }

  /** The job whose notice last named this reviewer, so a put-back by hand is written beside it. Null once that job is gone. */
  latestNoticeJob(provider: string): { itemId: string; runId: string; round: number; state: string } | null {
    return this.db.prepare(`SELECT item_id AS itemId, run_id AS runId, round, to_state AS state FROM plan_queue_item_events
      WHERE reason IN (?, ?) AND instr(detail_head, ?) > 0 ORDER BY at DESC LIMIT 1`)
      .get<{ itemId: string; runId: string; round: number; state: string }>(CHECKER_LEFT_OUT, CHECKER_HELD_OUT, reviewerPhrase(provider)) ?? null;
  }

  private row(provider: string): HealthRow | undefined {
    return this.db.prepare('SELECT * FROM plan_queue_checker_health WHERE provider = ?').get<HealthRow>(provider) ?? undefined;
  }
}

/** The words that name a reviewer in a notice; the lookup above finds a notice by them. */
function reviewerPhrase(provider: string): string { return `the ${providerName(provider)} reviewer`; }

type HealthHost = Pick<PlanQueueFlowHost, 'store' | 'history' | 'notifyParent' | 'getItem'>;

/** Writes the event on the job as it is now, so a late note never records an old state as a change. */
function say(host: HealthHost, run: PlanQueueRun, itemId: string, reason: string, message: string, notify: boolean): void {
  const job = host.getItem(itemId);
  host.history.recordEvent({ itemId: job.id, runId: job.runId, fromState: job.state, toState: job.state, reason, detailHead: message, round: job.round, tokens: 0 });
  if (notify) host.notifyParent(run, message, undefined, true);
}

/** Never throws: losing a health note must not fail the start it describes. */
function guarded(what: string, provider: string, work: () => void): void {
  try { work(); } catch (error) { logger.warn(`Plan queue: could not ${what}`, { provider, error: error instanceof Error ? error.message : String(error) }); }
}

/** A reviewer session failed to start. The second failure in a row leaves it out, with one notice. */
export function noteCheckerStartFailed(host: HealthHost, run: PlanQueueRun, itemId: string, provider: string): void {
  guarded('record a reviewer that failed to start', provider, () => {
    if (!host.store.checkerHealth.recordStartFailed(provider).leftOut) return;
    say(host, run, itemId, CHECKER_LEFT_OUT, `Plan Queue: ${reviewerPhrase(provider)} could not start twice in a row, so other reviewers are used for now. It is tried again once a day and put back as soon as it starts.`, true);
  });
}

/** A reviewer session started. One that was out is back, with one event. */
export function noteCheckerStarted(host: HealthHost, run: PlanQueueRun, itemId: string, provider: string): void {
  guarded('record a reviewer that started', provider, () => {
    if (!host.store.checkerHealth.recordStarted(provider).putBack) return;
    say(host, run, itemId, CHECKER_PUT_BACK, `The ${providerName(provider)} reviewer started again, so it is back in use.`, false);
  });
}

/** Reviewers out for 14 days become held; each is named once, in a notice that says how to put it back. */
export function noteCheckersHeld(host: HealthHost, run: PlanQueueRun, itemId: string, now: number): void {
  for (const provider of host.store.checkerHealth.holdExpired(now)) {
    guarded('say that a reviewer is held out', provider, () => say(host, run, itemId, CHECKER_HELD_OUT,
      `Plan Queue: ${reviewerPhrase(provider)} has not started for 14 days, so it is held out of the Plan Queue until you put it back. To put it back, ask any Harness chat to put the ${providerName(provider)} reviewer back in the Plan Queue.`, true));
  }
}
