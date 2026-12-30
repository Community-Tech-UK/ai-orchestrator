/**
 * Scheduled jobs on the phone connection. Part of the same wire contract as `mobile-gateway.types.ts`, which re-exports
 * everything here; kept apart so that file stays within its size limit.
 */

/** Safe automation schedule projection. Automation action/body data is never mobile-visible. */
export type MobileAutomationScheduleDto =
  | { type: 'cron'; expression: string; timezone: string }
  | { type: 'oneTime'; runAt: number; timezone?: string };

export interface MobileAutomationDto {
  id: string;
  name: string;
  schedule: MobileAutomationScheduleDto;
  /** Set when something other than the schedule or a webhook starts the job, so it has no time and can't be run by hand. */
  startsFrom?: 'email' | 'unknown';
  enabled: boolean;
  active?: boolean;
  nextRunAt: number | null;
  /** Effective job limit; absent from hosts built before home-base monitoring. */
  maxRunMinutes?: number;
  lastRun: {
    status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled' | 'needs-attention';
    at: number;
    /** Agent-reported result, deliberately excluding prompt and output content. */
    result?: { outcome: 'no_change' | 'done' | 'needs_attention'; notify: boolean } | null;
    /** The limit saved with this run, which later job edits do not change. */
    maxRunMinutes?: number | null;
    paused?: boolean;
    /** Includes time spent paused; null until running or after completion. */
    deadlineAt?: number | null;
    /** Skipped because a check found nothing to do. Absent otherwise, and from older hosts. */
    nothingToDo?: true;
    /** Plain words for a failed or skipped run; null when the error is not recognised. */
    failureReason?: string | null;
  } | null;
  provider: string | null;
  model: string | null;
}

export interface MobileAutomationRunRequest {
  idempotencyKey: string;
}

export type MobileAutomationRunResponse =
  | { status: 'started' | 'queued'; runId: string }
  | { status: 'skipped'; runId?: string; reason: string };
