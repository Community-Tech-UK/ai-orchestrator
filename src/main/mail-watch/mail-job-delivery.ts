import { getLogger } from '../logging/logger';
import type { MailFolderReading, MailJobBatch, MailJobStore, MailRunState } from './mail-job-store';
import type { MailSourceRow } from './mail-watch-rows';

const logger = getLogger('MailJobDelivery');
const LOOK_AGAIN_MS = 60_000;
/** A run was refused before it began, for example because the provider was unavailable. */
const NOT_STARTED_RETRY_MS = 15 * 60_000;
/** A scheduled review waits this long for its folders to be read up to the moment it starts. */
const FRESH_READ_MS = 45_000;

/** What Automations supplies. Runs, retries and their outcomes stay there. */
export interface MailJobPort {
  /** Null when the job no longer exists. `watchId` is the email rule the job is set to start from. `collects`: its scheduled run can review emails. */
  job(jobId: string): Promise<{ enabled: boolean; watchId: string | null; collects: boolean } | null>;
  /** Uses a fixed key for the batch, so asking twice starts one run. */
  fire(batch: MailJobBatch): Promise<void>;
  /** Every run and retry made for this batch, taken together. */
  batchRunState(jobId: string, batchId: string): MailRunState;
  runState(runId: string): MailRunState;
  /** The rule this job starts from has passed its last day. Leaves the job switched off, with its earlier schedule. */
  ruleEnded(jobId: string): Promise<void>;
}

export interface MailJobDeliveryDeps {
  jobs: MailJobStore;
  port: MailJobPort;
  allowed(scopeRef: string): boolean;
  source(scopeRef: string): MailSourceRow | undefined;
  /** Ask for these folders to be read now. */
  readNow(scopeRefs: string[]): void;
  /** `now` inside the rule's hours, otherwise when they next start. */
  opensAt(watchId: string, now: number): number;
  wake(): void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type MailReviewStart = { kind: 'no-email-review' } | { kind: 'nothing-new'; checkedAt: number } | { kind: 'ready' };

/** Starts jobs from matched email, feeds scheduled reviews, and closes both off once their runs have ended. */
export class MailJobDelivery {
  /** Batches being handed to Automations right now, whose run may not have been recorded yet. */
  private readonly firing = new Set<string>();
  /** When each was last handed over, so one that Automations never records is not asked for again at once. */
  private readonly triedAt = new Map<string, number>();

  constructor(private readonly deps: MailJobDeliveryDeps) {}

  /** Returns when to look again, or null when nothing is outstanding. */
  async deliver(now: number): Promise<number | null> {
    const { jobs, port } = this.deps;
    this.settle(now);
    const active = jobs.activeBatches();
    for (const batchId of this.triedAt.keys()) if (!active.some((batch) => batch.batchId === batchId)) this.triedAt.delete(batchId);
    for (const batch of active) {
      if (this.firing.has(batch.batchId) || port.batchRunState(batch.jobId, batch.batchId).kind !== 'none') continue;
      // Reserved, but no run was recorded: Harness stopped first, or the start failed. The key makes a second request safe.
      if (await port.job(batch.jobId) === null) jobs.setAsideForDeletedJob(batch.jobId, now);
      else if (now >= (this.triedAt.get(batch.batchId) ?? 0) + LOOK_AGAIN_MS) this.start(batch);
    }
    for (const { jobId, watchId } of jobs.endedStarts()) if ((await port.job(jobId))?.watchId === watchId) await port.ruleEnded(jobId);
    for (const { jobId, watchId, closed } of jobs.endedReviews()) {
      const job = closed ? null : await port.job(jobId);
      if (!job?.enabled || !job.collects) jobs.setAsideEndedReview(watchId, now);
    }
    for (const watchId of jobs.dueRules(now)) {
      const opensAt = this.deps.opensAt(watchId, now);
      if (opensAt > now) jobs.holdUntil(watchId, opensAt, now);
    }
    for (const due of jobs.dueJobs(now)) {
      const job = await port.job(due.jobId);
      if (!job || job.watchId === null) { jobs.setAsideWaiting(due.jobId, now); continue; }
      if (!job.enabled || due.flooded) continue;
      for (let batch = jobs.claimCase(due.jobId, this.deps.allowed, now); batch; batch = jobs.claimCase(due.jobId, this.deps.allowed, now)) this.start(batch);
    }
    return jobs.activeBatches().length + jobs.openReviews().length + jobs.dueJobs(now).length + jobs.endedReviews().length > 0 ? now + LOOK_AGAIN_MS : null;
  }

  /** The run's session is about to be created. Null when it may go ahead, otherwise why not. A run can have waited for hours, so everything is checked again. */
  async beginMailRun(run: { id: string; jobId: string; batchId: string; watchId: string; watchVersion: number }): Promise<string | null> {
    const { jobs, port, allowed, source, opensAt } = this.deps;
    const job = await port.job(run.jobId);
    const now = this.now();
    const batch = jobs.batch(run.batchId);
    if (!batch || batch.watchId !== run.watchId || batch.watchVersion !== run.watchVersion) return 'The email rule that started this job has changed or ended.';
    if (!job?.enabled) return 'The job is switched off. The email is kept until it is on again.';
    const folder = source(batch.scopeRef);
    if (!folder || folder.mode !== 'live' || folder.paused || !allowed(batch.scopeRef)) return 'The email\'s folder is paused or switched off. The email is kept until it is on again.';
    if (opensAt(batch.watchId, now) > now) return 'It is outside the hours set for this email rule. The email is kept until they start again.';
    return jobs.bindRun(run.batchId, run.id, now) ? null : 'The email that started this job has already been dealt with.';
  }

  /** Collects a scheduled job's email up to now. The job itself still decides everything else it does. */
  async beginReview(jobId: string, runId: string, mayBeSkipped: boolean): Promise<MailReviewStart> {
    const { jobs } = this.deps;
    const { sources, skipWhenEmpty } = jobs.reviewSources(jobId);
    if (sources.length === 0) return { kind: 'no-email-review' };
    const cutoff = this.now();
    const usable = sources.filter((source) => source.mode === 'live' && !source.paused);
    this.deps.readNow(usable.map((source) => source.id));
    const read = (source: MailSourceRow) => {
      const covered = this.deps.source(source.id)?.covered_through ?? null;
      return { sourceId: source.id, coveredThrough: covered, complete: usable.includes(source) && this.deps.allowed(source.id) && covered !== null && covered >= cutoff };
    };
    while (this.now() < cutoff + FRESH_READ_MS && usable.some((source) => !read(source).complete)) await this.sleep(500);
    const folders: MailFolderReading[] = sources.map(read);
    // An earlier run of this job may have ended without its emails being given back yet.
    this.settle(this.now());
    const found = jobs.reserveReview(jobId, runId, cutoff, folders, this.now());
    // Somebody has to notice when this run fails for good, so that its emails are given back.
    this.deps.wake();
    if (found > 0 || !skipWhenEmpty || !mayBeSkipped || folders.some((folder) => !folder.complete)) return { kind: 'ready' };
    jobs.settleReview(runId, true, this.now());
    jobs.countSkippedReview();
    return { kind: 'nothing-new', checkedAt: cutoff };
  }

  private settle(now: number): void {
    const { jobs, port } = this.deps;
    for (const { batchId, jobId } of jobs.activeBatches()) {
      const state = port.batchRunState(jobId, batchId);
      if (state.kind !== 'none' && state.kind !== 'active') jobs.settleBatch(batchId, state, now + NOT_STARTED_RETRY_MS, now);
    }
    for (const runId of jobs.openReviews()) {
      const state = port.runState(runId);
      if (state.kind !== 'active') jobs.settleReview(runId, state.kind === 'succeeded', now);
    }
  }

  /** Not waited for: starting a session can take a while, and other people's matches shouldn't queue behind it. */
  private start(batch: MailJobBatch): void {
    this.firing.add(batch.batchId);
    this.triedAt.set(batch.batchId, this.now());
    void this.deps.port.fire(batch)
      .catch((error: unknown) => logger.error('A job could not be started from an email', error instanceof Error ? error : undefined, { jobId: batch.jobId, batchId: batch.batchId }))
      .finally(() => { this.firing.delete(batch.batchId); this.deps.wake(); });
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
  private sleep(ms: number): Promise<void> { return this.deps.sleep?.(ms) ?? new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); }); }
}
