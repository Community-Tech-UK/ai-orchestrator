import { moveOffRefusal, PlanQueueCheckerStarts, spawnQueueChecker } from './plan-queue-checker-spawn';
import { PlanQueueVerification } from './plan-queue-verification';
import { PlanQueueGateRunner } from './plan-queue-gate-receipts';
import { PlanQueuePreparationErrors } from './plan-queue-error-class';
import { PlanQueueTurnRetries } from './plan-queue-turn-retry';
import { recycleQueueCopilotSession } from './plan-queue-session-recycle';
import { recordQueueRestart } from './plan-queue-restart-progress';
import { PARK_ON_REPEATED_FINDING, repeatedFindingIds } from './plan-queue-progress';
import { selectCurrentQueueVerifier } from './plan-queue-checker-routing';
import { workerModelRoutedTo } from './plan-queue-routing';
import { holdItem, isHoldNote, parkAfterVerifierRestoreFailure, PlanQueueSpawnRunPaused, resumeReason, restoreVerifierTree } from './plan-queue-run-hold';
import { PlanQueueProviderNotAllowed } from './plan-queue-linear-providers';
import { PlanQueueTicketHeld } from './plan-queue-ticket-ask';
import { holdTicketJob, resumeWithSource, ticketNotReady } from './plan-queue-ticket-hold';
import { PlanQueueReviewWait, PlanQueueSpawnOutOfUsage } from './plan-queue-spawn';
import { PlanQueueConnectionWaits } from './plan-queue-connection-wait';
import { PlanQueueUsageWaits } from './plan-queue-usage-wait';
import { recordItemTiming, recordSessionEnd, recordSessionStart, TIMING_REASONS } from './plan-queue-timings';
import { PlanQueueSpawnStoppedByUser } from './plan-queue-user-close';
import { remindUnattendedWorker } from './plan-queue-routine-clarification';
/**
 * Plan Queue item flow — the side effects of each item transition: prepare a
 * worktree, run the worker, verify, land, park.
 *
 * Ordering rule throughout: the item row is written BEFORE the side effect it
 * authorises. Holds stop writers before checkpointing. The coordinator owns
 * scheduling (which item runs next) and routes instance outcomes here.
 */

import { splitFindings } from './plan-queue-finding-triage';
import type { PlanQueueAnswerChoice, PlanQueueParkReason, PlanQueueVerdict } from '@contracts/schemas/plan-queue';
import { AUTOMATION_FAILURE_STATUSES } from '../../shared/types/instance-status-policy';
import { getLogger } from '../logging/logger';
import { logQueuePrompt } from './plan-queue-prompt-surface';
import { holdFromReclaim, releaseReclaimHold } from '../process/reclaim-holds';
import { LAND_ANYWAY_AUTHORISED } from './plan-queue-history-store';
import { workSourceFor } from './plan-queue-work-sources';
import {
  branchExists,
  UnresolvedMergeError,
  unresolvedMergeFiles,
  revertToSnapshot,
  sameTree,
  snapshotTree,
  type TreeSnapshot,
} from './plan-queue-git';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { relaxedSettingsFor } from './plan-queue-relaxation';
import { isStoppedByHarnessError, unreportedVerifierReason, type PlanQueueTurnOutcome } from './plan-queue-instance-tracker';
import { isNeverAutoRetried } from './plan-queue-park-policy';
import { directChangesForItem, UNDO_DIRECT_CHANGE_REFUSAL } from './plan-queue-direct-changes';
import { findingKind, refuseInconsistentVerdict, refuseUnclosedPlanPass } from './plan-queue-deferred-checks';
import { settleFindings } from './plan-queue-findings-settle';
import { dropParkNote, hasPendingLandingCleanup, PlanQueueItemLanding } from './plan-queue-item-landing';
import type { LandAnywayApproval } from './plan-queue-land-anyway-authority';
import { PlanQueueLandingWaits } from './plan-queue-landing-wait';
import { isLandingWait } from './plan-queue-state';
import { startQueueVerification } from './plan-queue-start-verification';
import { hasCheckout, InvalidQueueCheckoutError, retainedQueuePathExists } from './plan-queue-orphan-checkout';
import { discardParkedItem, PlanQueueDiscardedRefs, restoreBeforeResume, restoreDiscardedWork } from './plan-queue-discard';
import { PlanQueueLandingRetries } from './plan-queue-landing-retries';
import { PlanQueueKeptFolders } from './plan-queue-kept-folders';
import { PlanQueueRecoveryCopies } from './plan-queue-recovery-copies';
import { ChecklistTurns, type CheckPlacement } from './plan-queue-checklist-turns';
import { PlanQueueRunBreaker } from './plan-queue-run-breaker';
import { describePlanningMoves } from './plan-queue-planning-files';
import { buildContinuePrompt } from './plan-queue-prompts';
import { compactWorkerBeforeSetAside } from './plan-queue-set-aside-compaction';
import { canStepUp, stepUpItem } from './plan-queue-step-up';
import { PlanQueueWorkerSessions, askJamesForWorker } from './plan-queue-worker-sessions';
import { PlanQueueVerifierReminders } from './plan-queue-verifier-reminder';
import { launchQueueWorker, watchLiveResult } from './plan-queue-worker-launch';
import { PlanQueueWorkerReports } from './plan-queue-worker-report';
import { QueuePlacementWait } from './remote/plan-queue-remote-turns';
import type { QueueWorkerPlaces } from './remote/queue-worker-places';
import { PlanQueueRemoteFlow } from './remote/plan-queue-remote-flow';
import { reattachOnCurrentBase, requeueResumed } from './plan-queue-resume-base';
import { terminateRemoteSession } from './remote/queue-job-session';
import type { VerifierSelection } from './plan-queue-verifier-select';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';


const logger = getLogger('PlanQueueItemFlow');

/** Two verifier rounds that end without a usable verdict park the item. */
export const MAX_ERRORED_ROUNDS = 2;
const RECLAIM_HOLD_OWNER = 'plan-queue';
const CHECK_RETRY_MS = 60_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class PlanQueueItemFlow {
  /** Tree state each running verification started from. */
  private readonly snapshots = new Map<string, TreeSnapshot>();
  /** Verdicts reported during the verifier's current turn, keyed by item. */
  private readonly pendingVerdicts = new Map<string, { verifierId: string; verdict: PlanQueueVerdict }>();
  private readonly reminders: PlanQueueVerifierReminders;
  private readonly workerReports: PlanQueueWorkerReports;
  /** Per-item operation chain: one side-effecting operation per item at a time. */
  private readonly locks = new Map<string, Promise<void>>();
  private readonly stopping = new Map<string, Promise<void>>();
  private readonly checkerStarts = new PlanQueueCheckerStarts(id => Boolean(this.host.roleOf(id)));
  /** Failed stops retain ownership without retaining a rejected promise that would block retries. */
  private readonly pendingRetirements = new Set<string>();
  private readonly workerSessions: PlanQueueWorkerSessions;
  private readonly usageWaits: PlanQueueUsageWaits;
  private landingChain: Promise<void> = Promise.resolve();
  private readonly landing: PlanQueueItemLanding;
  private readonly landingWaits: PlanQueueLandingWaits;
  private readonly verification: PlanQueueVerification;
  private readonly preparationErrors: PlanQueuePreparationErrors;
  private readonly retries: PlanQueueTurnRetries;
  private readonly connection: PlanQueueConnectionWaits;
  /** Set when jobs may run on other computers; see remote/. */
  readonly remoteFlow?: PlanQueueRemoteFlow;

  /** Folders an earlier park or landing had to keep; the scheduler retries them. */
  readonly keptFolders: PlanQueueKeptFolders;
  readonly discardedRefs: PlanQueueDiscardedRefs;
  readonly recoveryCopies = new PlanQueueRecoveryCopies();
  /** Jobs given a turn or a check since the app started. That can happen while recovery is still busy, and these aren't left over. */
  readonly startedHere = new Set<string>();
  readonly landingRetries: PlanQueueLandingRetries;
  readonly checklistTurns = new ChecklistTurns();
  readonly breaker: PlanQueueRunBreaker;

  constructor(private readonly host: PlanQueueFlowHost) {
    this.usageWaits = new PlanQueueUsageWaits((id, kind, waitedMs) => recordItemTiming(host, id, TIMING_REASONS.usageWait, { kind, waitedMs }), host);
    this.verification = new PlanQueueVerification(host, new PlanQueueGateRunner(), {
      lock: (id, action) => this.withItemLock(id, action), waiting: id => this.isWaitingForUsage(id),
    }, this.checklistTurns);
    this.breaker = new PlanQueueRunBreaker(host);
    this.preparationErrors = new PlanQueuePreparationErrors(host, this.breaker);
    this.retries = new PlanQueueTurnRetries(host);
    this.connection = new PlanQueueConnectionWaits(host, (id, outcome) => void (host.roleOf(id)?.role === 'verifier' ? this.onVerifierOutcome(id, outcome) : this.onWorkerOutcome(id, outcome))
      .catch((error: unknown) => logger.warn('Plan queue: handling a failed resend failed', { instanceId: id, error: errorMessage(error) })));
    if (host.remote) {
      this.remoteFlow = new PlanQueueRemoteFlow({ host, turns: host.remote, lock: (id, action) => this.withItemLock(id, action),
        hold: (item, reason) => this.holdUnlocked(item, reason), park: (item, detail) => this.parkUnlocked(item, 'worker-error', detail),
        terminateRemoteSession });
    }
    this.keptFolders = new PlanQueueKeptFolders(host, (id, action) => this.withItemLock(id, action));
    this.discardedRefs = new PlanQueueDiscardedRefs(host, (id, action) => this.withItemLock(id, action));
    this.landingRetries = new PlanQueueLandingRetries(host, id => this.retryLanding(id, { automatic: true }));
    this.workerSessions = new PlanQueueWorkerSessions({
      host, lock: (id, action) => this.withItemLock(id, action),
      stop: (id) => this.stopInstance(id), spawn: (item, prompt) => this.spawnWorker(item, prompt, null),
      failed: (id, reason) => this.onWorkerOutcome(id, { kind: 'failed', reason }),
    });
    this.reminders = new PlanQueueVerifierReminders(host, (id, outcome) => void this.onVerifierOutcome(id, outcome).catch((error: unknown) => logger.warn('Plan queue: handling checker reminder failure failed', { instanceId: id, error: errorMessage(error) })));
    this.workerReports = new PlanQueueWorkerReports(host, (id, outcome) => void this.onWorkerOutcome(id, outcome).catch((error: unknown) => logger.warn('Plan queue: handling worker reminder failure failed', { instanceId: id, error: errorMessage(error) })));
    this.landingWaits = new PlanQueueLandingWaits({
      host, lock: (id, action) => this.withItemLock(id, action), enqueueLanding: (id) => this.enqueueLanding(id),
      park: (item, reason, detail) => this.parkUnlocked(item, reason, detail),
    });
    this.landing = new PlanQueueItemLanding({
      host, waits: this.landingWaits,
      toFixing: (item, prompt, detail) => this.toFixing(item, prompt, detail),
      park: (item, reason, detail, requireCheckpoint) => this.parkUnlocked(item, reason, detail, requireCheckpoint),
      stopInstance: (id) => this.stopInstance(id),
    });
  }

  /** Runtime ownership, including teardown; persisted instance IDs may be historical. */
  cancelChecks(): void { this.verification.cancelAll(); this.retries.cancelAll(); this.connection.cancelAll(); }

  hasActiveWork(itemId: string): boolean {
    const item = this.host.getItem(itemId);
    // A landing that waits for the root checkout to clear runs nothing, so it is not work.
    return this.locks.has(itemId) || hasPendingLandingCleanup(item) || ['preparing', 'working', 'fixing', 'verifying'].includes(item.state) || (item.state === 'landing' && !isLandingWait(item))
      || [item.workerInstanceId, item.verifierInstanceId].some(id => !!id
        && (this.stopping.has(id) || (this.pendingRetirements.has(id) && this.host.instances.getInstance(id) !== undefined)
          || this.host.tracker.isTracked(id) || this.host.roleOf(id) !== undefined));
  }

  /** The scheduler's retry. A cleanup already under way is left to finish. */
  finishLandingCleanup(itemId: string): Promise<void> {
    return this.locks.has(itemId) ? Promise.resolve() : this.withItemLock(itemId, () => this.landing.retryCleanup(itemId));
  }

  /** Serialize operations; read current state inside the lock before saving. */
  private withItemLock<T>(itemId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(itemId) ?? Promise.resolve();
    const result = previous.then(fn);
    const tail = result.then(() => undefined, () => undefined);
    this.locks.set(itemId, tail);
    void tail.then(() => {
      if (this.locks.get(itemId) === tail) this.locks.delete(itemId);
    });
    return result;
  }

  /** True while an item waits for usage to come back on its route; the scheduler skips it. */
  isWaitingForUsage(itemId: string): boolean { return this.usageWaits.isWaiting(itemId) || this.preparationErrors.waiting(this.host.getItem(itemId)); }

  /** Resolves once no item operation or landing is in flight. Tests and shutdown only. */
  async whenSettled(): Promise<void> {
    while (this.locks.size > 0) {
      await Promise.all([...this.locks.values(), this.landingChain]);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await this.landingChain;
  }

  /** Reserve before yielding to the next item. Reattach a parked branch when present. */
  nextChecks(item: PlanQueueItem, run: PlanQueueRun) { return this.verification.progress.next(item, run); }
  hasSavedChecks(id: string): boolean { return this.verification.hasSavedChecks(id); }
  startItem(queued: PlanQueueItem, places?: QueueWorkerPlaces): Promise<void> {
    this.startedHere.add(queued.id);
    this.host.transition(queued, 'preparing');
    this.host.remote?.reservePlace(queued, this.host.getRun(queued.runId), places); // before the scheduler decides the next job
    return this.withItemLock(queued.id, async () => {
      let item = this.host.getItem(queued.id);
      if (item.state !== 'preparing') return;
      const run = this.host.getRun(item.runId);
      let resuming: boolean;
      try {
        resuming = Boolean(item.branchName) && (await branchExists(run.workspaceCwd, item.branchName!));
        item = await this.workerSessions.withLivetestPort(await (resuming ? reattachOnCurrentBase(this.host.worktrees, item, run) : this.host.worktrees.prepare(item, run.workspaceCwd)), run);
      } catch (error) {
        if (this.preparationErrors.defer(this.host.getItem(item.id), error)) return;
        await this.parkUnlocked(this.host.getItem(item.id), 'worktree-error', `Could not prepare the worktree: ${errorMessage(error)}`);
        return;
      }
      if (this.remoteFlow) { const arranged = await this.remoteFlow.arrange(item, run); if (!arranged) return; item = arranged; }
      try { await this.verification.pin(item); }
      catch (error) { await this.parkUnlocked(item, 'missing-document', errorMessage(error)); return; }
      const prompt = resuming
        ? await this.workerSessions.resumePrompt(run, item, resumeReason(item)) + (await this.workerSessions.conflictAddendum(item, run))
        : await this.workerSessions.firstPrompt(run, item);
      await this.spawnWorker(item, prompt, 'working', resuming ? buildContinuePrompt(this.workerSessions.continueContext(run, item), resumeReason(item)) + this.workerSessions.answersNote(item) + (await this.workerSessions.conflictAddendum(item, run)) : undefined);
    });
  }

  /** Save surviving work before a fresh worker starts after a restart. */
  resumeAfterRestart(stale: PlanQueueItem): Promise<void> {
    return this.withItemLock(stale.id, async () => {
      let item = this.host.getItem(stale.id);
      if (item.state !== 'preparing' && item.state !== 'working' && item.state !== 'fixing') return;
      const run = this.host.getRun(item.runId);
      try {
        if (item.worktreePath && await hasCheckout(item.worktreePath)) {
          if (item.state === 'preparing') await this.host.worktrees.finishPreparation(item, run.workspaceCwd);
          // A merge the worker was still resolving stays in progress; it is
          // re-sent below, never committed with its markers.
          if (!(await unresolvedMergeFiles(item.worktreePath))?.length) {
            if (item.remote && this.remoteFlow) {
              const recovered = await this.remoteFlow.recoverAfterRestart(item, run);
              if (!recovered) return;
              item = recovered;
            } else item = await this.host.worktrees.checkpoint(item, 'before resume');
          }
        } else if (item.branchName && (await branchExists(run.workspaceCwd, item.branchName))) {
          item = await this.host.worktrees.reattach(item, run.workspaceCwd);
        } else {
          item = await this.host.worktrees.prepare(item, run.workspaceCwd);
        }
        item = await this.workerSessions.withLivetestPort(item, run, true);
      } catch (error) {
        if (this.preparationErrors.defer(this.host.getItem(item.id), error)) return;
        await this.parkUnlocked(this.host.getItem(item.id), 'worktree-error', `Could not recover the worktree: ${errorMessage(error)}`);
        return;
      }
      if (await recordQueueRestart(this.host, item) >= 3) {
        await this.parkUnlocked(item, 'restart-loop', 'Restarted 3 times without progress. Check the saved work, then Resume.'); return;
      }
      if (this.remoteFlow) { const arranged = await this.remoteFlow.arrange(item, run); if (!arranged) return; item = arranged; }
      const prompt = await this.workerSessions.resumePrompt(run, item, 'the app restarted') + (await this.workerSessions.conflictAddendum(item, run));
      await this.spawnWorker(item, prompt, item.state === 'preparing' ? 'working' : null, buildContinuePrompt(this.workerSessions.continueContext(run, item), 'the app restarted') + this.workerSessions.answersNote(item) + (await this.workerSessions.conflictAddendum(item, run)));
    });
  }

  /** Targeted holds recheck the rule under the item lock and let landings finish. */
  hold(itemId: string, reason = 'Paused', stillHeld?: (item: PlanQueueItem) => boolean): Promise<void> {
    this.retries.cancel(itemId); this.connection.cancel(itemId);
    if (!stillHeld) this.verification.cancel(itemId);
    if (!stillHeld) this.landing.cancel(itemId);
    return this.withItemLock(itemId, async () => {
      const item = this.host.getItem(itemId);
      if (stillHeld && !stillHeld(item)) return;
      // Under the lock, so a usage wait recorded by a spawn still in flight is cleared too. Only a hold that applies clears
      // it: a clear also stops the job's earlier limits counting toward a move.
      this.usageWaits.clear(itemId);
      await this.holdUnlocked(this.host.getItem(itemId), reason);
    });
  }

  private async holdUnlocked(item: PlanQueueItem, reason = 'Paused'): Promise<void> {
    // A waiting landing has nothing to stop and keeps its wait through Pause.
    if (item.state === 'landing' && !isLandingWait(item)) { await this.landing.land(item.id); await this.releaseRemote(item.id); item = this.host.getItem(item.id); }
    if (hasPendingLandingCleanup(item)) return this.landing.finishCleanup(item);
    if (item.workerInstanceId) { this.workerSessions.record(item.id, item.workerInstanceId); item = this.host.getItem(item.id); }
    const copyBack = item.remote && this.remoteFlow
      ? async (stopped: PlanQueueItem) => (await this.remoteFlow!.copyBackForStop(stopped, this.host.getRun(stopped.runId))).item : undefined;
    await holdItem(this.host, item, (id) => this.remoteFlow ? this.remoteFlow.stopUnlessAway(item, id, other => this.stopInstance(other)) : this.stopInstance(id), async (checking) => {
      try { await restoreVerifierTree(checking, this.host.getRun(checking.runId).workspaceCwd, this.snapshots.get(checking.id)); }
      catch (error) {
        if (error instanceof InvalidQueueCheckoutError) { this.snapshots.delete(checking.id); this.pendingVerdicts.delete(checking.id); }
        throw error;
      }
      this.snapshots.delete(checking.id); this.pendingVerdicts.delete(checking.id);
    }, reason, copyBack); this.verification.forgetCheck(item.id);
  }

  private async spawnWorker(item: PlanQueueItem, prompt: string, nextState: 'working' | 'fixing' | null,
    continuePrompt?: string): Promise<void> {
    const run = this.host.getRun(item.runId);
    if (run.status === 'paused') { await this.holdUnlocked(item); return; }
    try {
      const { instance, sent } = await launchQueueWorker(this.host, item, run, prompt, continuePrompt);
      this.host.registerRole(instance.id, { role: 'worker', runId: run.id, itemId: item.id });
      const started = this.host.instances.getInstance(instance.id), startedProvider = instance.queueProvider ?? started?.provider ?? run.workerProvider;
      recordSessionStart(this.host, item.id, 'worker', instance.id, startedProvider, started?.currentModel ?? workerModelRoutedTo(run, item, startedProvider));
      holdFromReclaim(instance.id, RECLAIM_HOLD_OWNER);
      const relaxed = relaxedSettingsFor(run);
      if (relaxed.length) {
        // Holder and sharing runs alike: the audit line is per worker spawn.
        logger.info('Plan queue worker runs under relaxed settings', { itemId: item.id, runId: run.id, settings: relaxed });
      }
      const current = this.host.getItem(item.id);
      const patch = { workerInstanceId: instance.id,
        ...(instance.queueReadOnly ? { workerProvider: instance.queueProvider, workerModel: instance.queueModel } : {}), question: null, heldAt: null, pendingInstruction: null, workerReport: null,
        detail: this.host.remote?.strictPlacement() ? `Worker on ${instance.queueComputer ?? item.remote?.label ?? 'this Mac'}.`
          : isHoldNote(current.detail) || current.detail?.startsWith('Waiting for ') ? null : current.detail };
      if (nextState && current.state !== nextState) this.host.transition(current, nextState, patch);
      else this.host.save({ ...current, ...patch });
      // A reopened conversation is sent the short continue prompt instead (`plan-queue-spawn.ts`).
      if (instance.queueReadOnly) watchLiveResult(this.host, item, instance, id => this.onWorkerOutcome(id, { kind: 'turn-complete', lastAssistantOutput: null }),
        action => this.withItemLock(item.id, action), id => this.stopInstance(id), () => this.preparationErrors.holdOff(item.id, CHECK_RETRY_MS),
        (current, reason) => this.parkUnlocked(current, 'needs-setup', reason));
      else this.workerSessions.watch(instance, item, sent.prompt, instance.queueResumed && sent.continuePrompt !== undefined ? sent.continuePrompt : sent.prompt);
      this.preparationErrors.succeeded(run.id, item.id);
    } catch (error) {
      if (error instanceof InvalidQueueCheckoutError) {
        await this.parkUnlocked(this.host.getItem(item.id), 'worktree-error', `The saved work folder isn't this job's own folder; no worker was started. ${error.message}`); return;
      }
      if (error instanceof PlanQueueSpawnRunPaused) {
        const current = this.host.getItem(item.id);
        await this.holdUnlocked(error.instanceId ? this.host.save({ ...current, workerInstanceId: error.instanceId }) : current); return;
      }
      if (error instanceof PlanQueueSpawnOutOfUsage) {
        // Never parked and never a round: the worker would only hit its limit and fail.
        await this.usageWaits.holdOrMove(this.host.getItem(item.id), error, 'worker', (current, note) => this.holdUnlocked(current, note));
        return;
      }
      if (error instanceof PlanQueueProviderNotAllowed) {
        // A provider James has not allowed for this ticket's team: no session started and no round is counted.
        await this.parkUnlocked(this.host.getItem(item.id), 'needs-james', error.message);
        return;
      }
      // The ticket changed or cannot be read: no session started, and the job is held, not failed.
      if (error instanceof PlanQueueTicketHeld) { await this.holdTicket(this.host.getItem(item.id), error); return; }
      if (error instanceof PlanQueueSpawnStoppedByUser && error.instanceId) {
        this.host.save({ ...this.host.getItem(item.id), workerInstanceId: error.instanceId });
        await this.stopInstance(error.instanceId);
      }
      const failedRemote = this.host.getItem(item.id).remote;
      if (this.host.remote && (error instanceof QueuePlacementWait || error instanceof PlanQueueReviewWait || failedRemote && this.host.remote.strictPlacement() && !(error instanceof PlanQueueSpawnStoppedByUser))) {
        this.host.remote.waitForComputer(item, error instanceof QueuePlacementWait || error instanceof PlanQueueReviewWait ? error.message : 'Waiting for confirmation that the other computer stopped. Its work has been kept.');
        return;
      }
      if (failedRemote && this.host.remote && !(error instanceof PlanQueueSpawnStoppedByUser)) {
        // The other computer could not start the session: carry on here from the last checkpoint.
        const here = await this.host.remote.fallBackHere(this.host.getItem(item.id), `${failedRemote.label} could not start the worker (${errorMessage(error)})`);
        const reason = 'the other computer could not start the session';
        await this.spawnWorker(here, await this.workerSessions.resumePrompt(run, here, reason), nextState,
          buildContinuePrompt(this.workerSessions.continueContext(run, here), reason) + this.workerSessions.answersNote(here));
        return;
      }
      if (!(error instanceof PlanQueueSpawnStoppedByUser) && this.preparationErrors.defer(this.host.getItem(item.id), error)) return;
      await this.parkUnlocked(this.host.getItem(item.id), error instanceof PlanQueueSpawnStoppedByUser ? 'cancelled' : 'worker-error', error instanceof PlanQueueSpawnStoppedByUser ? 'Stopped: you closed its session. Resume carries on from the same branch.' : `Could not start the worker: ${errorMessage(error)}`);
    }
  }

  /** Hold a job whose Linear ticket may not be sent to a session now (`plan-queue-ticket-hold.ts`). Lock held. */
  private readonly holdTicket = (item: PlanQueueItem, held: PlanQueueTicketHeld) => holdTicketJob(this.host, (stopped, reason) => this.holdUnlocked(stopped, reason), item, held);

  /** Send the worker its next turn, respawning it with a resume prompt if its session is gone. */
  private async runWorkerTurn(item: PlanQueueItem, prompt: string): Promise<void> {
    this.startedHere.add(item.id);
    item = this.host.save({ ...item, pendingInstruction: prompt, workerReport: null });
    if (this.host.getRun(item.runId).status === 'paused') { await this.holdUnlocked(item); return; }
    const workerId = item.workerInstanceId;
    const worker = workerId ? this.host.instances.getInstance(workerId) : undefined;
    if (workerId && worker && !AUTOMATION_FAILURE_STATUSES.has(worker.status)) {
      try {
        if (await recycleQueueCopilotSession(this.host.instances, worker, () => this.host.tracker.untrack(workerId))) {
          this.workerSessions.record(item.id, workerId);
          prompt = await this.workerSessions.resumePrompt(this.host.getRun(item.runId), item, 'Copilot compaction left its context above 90%') + '\n\n' + prompt;
        }
      } catch (error) {
        await this.parkUnlocked(item, 'worker-error', `Could not refresh Copilot context: ${errorMessage(error)}`); return;
      }
      if (await ticketNotReady(this.host, this.host.getItem(item.id), this.holdTicket, (stopped, reason) => this.parkUnlocked(stopped, 'worker-error', reason))) return;
      if (this.host.getRun(item.runId).status === 'paused') { await this.holdUnlocked(this.host.getItem(item.id)); return; }
      this.host.registerRole(workerId, { role: 'worker', runId: item.runId, itemId: item.id });
      this.host.tracker.beginTurn(workerId, prompt); this.workerReports.beginTurn(workerId);
      worker.metadata = { ...worker.metadata, planQueueRound: item.round };
      try {
        await this.host.instances.sendInput(workerId, prompt, undefined, { automatedInput: true, internalSource: 'plan-queue' });
        logQueuePrompt(prompt, workerId);
        this.host.save({ ...this.host.getItem(item.id), pendingInstruction: null });
        return;
      } catch (error) {
        if (isStoppedByHarnessError(error)) return;
        logger.warn('Plan queue: worker send failed; starting a fresh worker', { itemId: item.id, error: errorMessage(error) });
      }
    }
    if (workerId) { this.workerSessions.record(item.id, workerId); await this.stopInstance(workerId); item = this.host.getItem(item.id); }
    const run = this.host.getRun(item.runId);
    if (this.remoteFlow) { const arranged = await this.remoteFlow.arrange(item, run); if (!arranged) return; item = arranged; }
    const resume = await this.workerSessions.resumePrompt(run, item, 'the previous worker session ended');
    await this.spawnWorker(item, resume, null, buildContinuePrompt(this.workerSessions.continueContext(run, item), 'the previous worker session ended') + this.workerSessions.answersNote(item));
  }

  onWorkerOutcome(instanceId: string, outcome: PlanQueueTurnOutcome): Promise<void> {
    if (outcome.kind === 'failed') this.connection.sessionEnded(instanceId);
    const reopening = outcome.kind === 'failed' && this.workerSessions.isReopening(instanceId);
    const closedDuringReopen = reopening && this.host.consumeUserClose?.(instanceId);
    if (reopening && !closedDuringReopen && outcome.kind === 'failed') {
      this.workerSessions.rememberFailure(instanceId, outcome.reason);
      return Promise.resolve();
    }
    const role = this.host.roleOf(instanceId);
    if (role?.role !== 'worker') return Promise.resolve();
    this.workerSessions.record(role.itemId, instanceId);
    const activity = outcome.kind === 'turn-complete' ? this.host.tracker.getTurnActivity(instanceId) : null;
    // Taken before the item lock, so the session ending while this turn waits for the lock also ends its wait for the internet.
    const connectionWait = this.connection.turnEnded(instanceId, outcome.kind === 'turn-complete' && this.host.tracker.isConnectionFailureTurn(instanceId));
    return this.withItemLock(role.itemId, async () => {
      let item = this.host.getItem(role.itemId);
      // Only the item's current worker drives it; and a turn James started by
      // talking to an idle worker is not a work round.
      if (item.workerInstanceId !== instanceId) return;
      if (item.state !== 'working' && item.state !== 'fixing') return;
      if (outcome.kind === 'failed' && (closedDuringReopen || this.host.consumeUserClose?.(instanceId))) {
        await this.parkUnlocked(item, 'cancelled', 'Stopped: you closed its session. Resume carries on from the same branch.'); return;
      }
      // A turn that said only that the connection failed, and called no tool, did no work this round.
      if (activity && !(connectionWait && activity.toolCalls === 0)) item = this.host.save({ ...item, roundActivity: [...(item.roundActivity ?? []), {
        ...activity, round: item.round + 1, workerInstanceId: instanceId, recordedAt: Date.now(),
      }].slice(-100) });
      if (this.host.getRun(item.runId).status === 'paused') { await this.holdUnlocked(item); return; }
      if (outcome.kind === 'turn-complete' && item.remote && this.host.remote) {
        try {
          const report = await this.host.remote.storeReport(item, instanceId, this.host.getRun(item.runId));
          item = report.item;
          if (report.reservationResponse) {
            if (this.host.getRun(item.runId).status === 'cancelled' || this.host.consumeUserClose?.(instanceId)) {
              await this.parkUnlocked(item, 'cancelled', 'Stopped before the reserved identifiers were delivered. Their numbers remain reserved.'); return;
            }
            await this.runWorkerTurn(item, report.reservationResponse); return;
          }
        } catch (error) {
          await this.parkUnlocked(this.host.getItem(item.id), 'worker-error', `The remote report could not be processed: ${errorMessage(error)}`); return;
        }
      }
      // A turn cut off by the connection is not a missing report: unless the worker reported before it was cut off, the job waits
      // for the internet and the same prompt is sent again, with no reminder or round used. Its failure is final: the wait was
      // the retry, so the generic retry below (which a connection wording would match) is not tried as well.
      let connectionFailed = false;
      if (connectionWait && !item.workerReport) {
        const failed = await this.connection.recover({ itemId: item.id, runId: item.runId, instanceId, outcome, wait: connectionWait, remote: item.remote ?? undefined,
          owns: current => current.workerInstanceId === instanceId && (current.state === 'working' || current.state === 'fixing') });
        if (!failed) return;
        outcome = failed; item = this.host.getItem(item.id); connectionFailed = true;
      }
      if (item.workerReport?.capabilityGaps?.some(gap => gap.classification === 'capability' || gap.classification === 'setup')) {
        await this.parkUnlocked(item, 'needs-setup', 'Waiting for the linked capability repair; the original check remains open.'); return;
      }
      if (outcome.kind === 'failed' && item.remote && this.remoteFlow && this.host.remote?.isAway(item)) {
        await this.remoteFlow.stopUnlessAway(item, instanceId, id => this.stopInstance(id)); await this.remoteFlow.goAway(this.host.getItem(item.id)); return;
      }
      if (outcome.kind === 'turn-complete') {
        // A turn that ended without its report is reminded; once the reminders are spent it is a failed turn.
        const gate = this.workerReports.afterTurn(item, instanceId);
        if (gate === 'reminded') return;
        if (gate !== 'ok') outcome = { kind: 'failed', reason: gate.failed };
      }
      if (outcome.kind === 'failed' && !connectionFailed && await this.retries.retry(item, instanceId, outcome.reason)) return;
      if (outcome.kind === 'failed') {
        await this.stopInstance(instanceId);
        // Pause or Cancel can arrive while the worker closes: the job is then held for it, not set aside as a worker error.
        if (this.host.getRun(item.runId).status === 'paused') { await this.holdUnlocked(item); return; }
      }
      switch (outcome.kind) {
        case 'turn-complete':
          this.retries.completed(instanceId);
          try {
            // What did this round's work, read before the session closes, for its checker ('auto' only before startup resolves it).
            const live = this.host.instances.getInstance(instanceId);
            this.verification.rememberWorkerClaim(item, live?.outputBuffer.filter(message => message.type === 'assistant').at(-1)?.content ?? '');
            const ranOn = live?.provider && live.provider !== 'auto' ? { workerProvider: live.provider, workerModel: live.currentModel } : {};
            const releasePlace = Boolean(item.remote) || instanceId.startsWith('queue-readonly-') || this.host.remote?.strictPlacement();
            const closed = await this.workerSessions.closeIfSaved(item, instanceId, releasePlace);
            if (closed === null) return;
            const label = `round ${item.round + 1} work`;
            let checkpointed: PlanQueueItem; let hold: string | null = null;
            if (item.remote && this.remoteFlow) {
              // Collect the far folder first, then save it here exactly as for any job; a computer that is away or refuses holds or parks it.
              const saved = await this.remoteFlow.saveTurn(item, this.host.getRun(item.runId), label);
              if (saved.kind !== 'done') return;
              ({ item: checkpointed, hold } = saved);
            } else checkpointed = await this.host.worktrees.checkpoint(item, label);
            // The plan changed here while the job was away: its copy is kept beside it, and the job waits for James. It is marked
            // held in the same save that moves it on, so the scheduler never sees it waiting for a check before the hold lands.
            const awaiting = this.host.transition(checkpointed, 'awaiting-slot', { question: null, pendingInstruction: null, ...ranOn, ...(closed ? { workerInstanceId: null } : {}),
              ...(hold ? { heldAt: Date.now(), detail: hold } : { detail: null }) });
            if (hold) await this.holdUnlocked(awaiting, hold);
            this.host.requestPump();
          } catch (error) {
            if (error instanceof UnresolvedMergeError) {
              await this.parkUnlocked(this.host.getItem(item.id), 'merge-conflict', `The worker ended its turn with the merge still unresolved (${error.conflictFiles.join(', ')}).`);
            } else {
              await this.parkUnlocked(this.host.getItem(item.id), 'worktree-error', `Checkpoint failed: ${errorMessage(error)}`);
            }
          }
          return;
        case 'needs-input':
          if (await remindUnattendedWorker(item, outcome.lastAssistantOutput, this.host, (next, prompt) => this.runWorkerTurn(next, prompt))) return;
          askJamesForWorker(this.host, item, outcome.lastAssistantOutput);
          return;
        case 'provider-limit': {
          // A usage limit passes, so the item waits for usage like a worker that could not start. The history is
          // persisted: a limit the usage data does not track would otherwise loop here with nobody told.
          const waiting = new PlanQueueSpawnOutOfUsage(outcome.resumeAt, "this worker's provider", undefined, this.host.instances.getInstance(instanceId)?.provider ?? null);
          if (!await this.usageWaits.holdAfterLimit(item, waiting, 'worker', 'queued', (current, note) => this.holdUnlocked(current, note))) await this.parkUnlocked(item, 'provider-limit', outcome.notice);
          return;
        }
        case 'stopped-by-harness':
          await this.parkUnlocked(item, 'stopped-by-harness', outcome.notice);
          return;
        case 'failed':
          if (this.host.consumeUserClose?.(instanceId)) await this.parkUnlocked(item, 'cancelled', 'Stopped: you closed its session. Resume carries on from the same branch.');
          else { await this.parkUnlocked(item, 'worker-error', outcome.reason); this.breaker.note(item.runId, item.id, outcome.reason); }
          return;
      }
    });
  }

  /** James answered a worker's question from the panel or the parent session. The Set aside agent parking one is not his stop: the question stays his. */
  answerWorker(itemId: string, choice: PlanQueueAnswerChoice, byProjectAgent = false, allowed: () => boolean = () => true): Promise<void> {
    return this.withItemLock(itemId, async () => {
      const item = this.host.getItem(itemId);
      if (!item.question || (item.state !== 'working' && item.state !== 'fixing') || !allowed()) return;
      if ('optionId' in choice && choice.optionId === 'park') {
        if (byProjectAgent) return this.parkUnlocked(item, 'needs-james', `The project agent did not answer its worker's question: ${item.question.question}`);
        return this.parkUnlocked(item, 'cancelled', 'Parked at James\'s request while the worker waited for input.');
      }
      const cleared = this.host.save({ ...item, question: null });
      await this.runWorkerTurn(cleared, 'ownAnswer' in choice ? `James says: ${choice.ownAnswer}` : 'James says: carry on using your best judgement.');
    });
  }

  isClaimed(itemId: string): boolean { return this.verification.groups.isClaimed(itemId); }

  /** awaiting-slot → verifying. The slot and turn are taken synchronously, because the pump starts several checks in one pass. */
  startVerification(waiting: PlanQueueItem, resume?: (member: PlanQueueItem) => boolean, turn: CheckPlacement = { kind: 'default' }): Promise<void> {
    this.startedHere.add(waiting.id);
    const run = this.host.getRun(waiting.runId);
    const start = this.checklistTurns.start(waiting.id, run.config.verifierGates.length ? turn : undefined);
    const releaseTurn = (): void => { if (this.checklistTurns.release(waiting.id, start)) this.host.requestPump(); };
    const finished = (): void => { releaseTurn(); if (this.checklistTurns.end(waiting.id, start)) this.verification.groups.release(waiting.id); };
    try {
      const grouped = this.verification.groups.reserve(waiting, run, { verification: this.verification,
        resume: member => !!resume && !this.locks.has(member.id) && resume(member) });
      this.host.transition(waiting, 'verifying', { verdict: null, landedCommit: null, ...(grouped && { heldAt: null }) });
    } catch (error) { this.checklistTurns.end(waiting.id, start); this.verification.groups.release(waiting.id); throw error; }
    return this.withItemLock(waiting.id, () => startQueueVerification({
      host: this.host, verification: this.verification, hold: item => this.holdUnlocked(item),
      park: (item, reason, detail) => this.parkUnlocked(item, reason, detail),
      fix: (item, prompt, detail) => this.toFixing(item, prompt, detail),
      stepUp: (item, round, verdict) => this.stepUp(item, round, verdict), land: id => { void this.enqueueLanding(id); },
      spawn: (item, base) => this.selectAndSpawnVerifier(item, base),
      checksFinished: ran => { releaseTurn(); if (ran) this.breaker.succeeded(waiting.runId, waiting.id); },
      checksFailed: message => { this.breaker.note(waiting.runId, waiting.id, message); this.preparationErrors.holdOff(waiting.id, CHECK_RETRY_MS); },
      holdOff: (itemId, ms) => this.preparationErrors.holdOff(itemId, ms),
    }, waiting.id)).finally(finished);
  }

  private async selectAndSpawnVerifier(item: PlanQueueItem, baseBranch: string): Promise<void> {
    try {
      const { run, selection } = await selectCurrentQueueVerifier(this.host, item);
      if (this.host.remote?.strictPlacement() && (!this.host.remote.mayStartReview(item, run) || !this.host.checksAdmitted(run, !this.host.remote.mayReview(item, run)))) {
        this.host.transition(this.host.getItem(item.id), 'awaiting-slot', { detail: run.kind === 'livetests'
          ? 'This live check needs a reviewer on this Mac. Waiting for both other computers to reach 80%.'
          : 'Waiting for a reviewer. The checks are saved.' });
        return;
      }
      if (!selection.ok) { await this.parkUnlocked(item, 'no-diverse-verifier', selection.reason); return; }
      await this.spawnVerifier(item, run, baseBranch, selection.choice);
    } catch (error) {
      if (error instanceof PlanQueueSpawnRunPaused) await this.holdUnlocked(this.host.getItem(item.id));
      else throw error;
    }
  }

  private spawnVerifier(item: PlanQueueItem, run: PlanQueueRun, baseBranch: string,
    choice: Extract<VerifierSelection, { ok: true }>['choice']): Promise<void> {
    return spawnQueueChecker({ host: this.host, snapshots: this.snapshots, usageWaits: this.usageWaits,
      reviewInput: id => this.verification.reviewInput(id), holdOff: (id, ms) => this.preparationErrors.holdOff(id, ms),
      checkedBase: id => this.verification.checkedBase(id), prompt: (current, currentRun, base) => this.verification.prompt(current, currentRun, base),
      hold: current => this.holdUnlocked(current), select: (current, base) => this.selectAndSpawnVerifier(current, base),
      stop: id => this.stopInstance(id), forgetCheck: id => this.verification.forgetCheck(id), erroredRound: (current, reason) => this.erroredRound(current, reason),
      park: (current, reason, detail) => this.parkUnlocked(current, reason, detail), ticketHeld: this.holdTicket,
      onVerifierOutcome: (id, outcome) => this.onVerifierOutcome(id, outcome), lock: (id, action) => this.withItemLock(id, action), starts: this.checkerStarts,
    }, item, run, baseBranch, choice);
  }

  /** The verdict tool, already caller-checked by the coordinator. */
  recordVerdict(item: PlanQueueItem, verifierId: string, verdict: PlanQueueVerdict): void {
    refuseInconsistentVerdict(verdict);
    refuseUnclosedPlanPass(this.host.getRun(item.runId).kind, verdict, item.section);
    this.pendingVerdicts.set(item.id, { verifierId, verdict: { ...verdict, findings: verdict.findings.map(finding => ({ ...finding, kind: findingKind(finding) })) } });
  }

  onVerifierOutcome(instanceId: string, outcome: PlanQueueTurnOutcome, waitingFor?: string): Promise<void> {
    if (outcome.kind === 'failed') this.connection.sessionEnded(instanceId);
    const role = this.host.roleOf(instanceId);
    if (role?.role !== 'verifier') return Promise.resolve();
    // A checker that fails to start is reported by its start (`failingStart`), which knows an account reason (LT-1277).
    const starting = outcome.kind === 'failed' ? this.checkerStarts.reportFailed(instanceId, this.host.instances.getInstance(instanceId), outcome.reason) : undefined;
    if (starting) return starting.then(() => this.onVerifierOutcome(instanceId, outcome, waitingFor), () => undefined);
    // Taken before the item lock, as for a worker (`onWorkerOutcome`).
    const connectionWait = this.connection.turnEnded(instanceId, outcome.kind === 'turn-complete' && this.host.tracker.isConnectionFailureTurn(instanceId));
    return this.withItemLock(role.itemId, () => this.finishVerification(role.itemId, instanceId, outcome, waitingFor, connectionWait));
  }

  private async finishVerification(itemId: string, instanceId: string, outcome: PlanQueueTurnOutcome, waitingFor?: string, connectionWait: AbortController | null = null): Promise<void> {
    let item = this.host.getItem(itemId);
    if (item.state !== 'verifying' || item.verifierInstanceId !== instanceId) return;
    let connectionFailed = false;
    if (connectionWait && this.pendingVerdicts.get(itemId)?.verifierId !== instanceId) {
      // Not a missing verdict: the review waits for the internet and is asked again, with no reminder or round used.
      const failed = await this.connection.recover({ itemId, runId: item.runId, instanceId, outcome, wait: connectionWait,
        owns: current => current.state === 'verifying' && current.verifierInstanceId === instanceId });
      if (!failed) return;
      outcome = failed; item = this.host.getItem(itemId); connectionFailed = true;
    }
    const hasVerdict = this.pendingVerdicts.get(itemId)?.verifierId === instanceId;
    if (!waitingFor && await this.reminders.remind(item, instanceId, outcome, hasVerdict, this.snapshots.get(itemId))) return;
    // Read before the session is stopped: closing it removes the instance, and a limit wait needs to know whose provider ran out.
    const reviewerProvider = this.host.instances.getInstance(instanceId)?.provider ?? null;
    // Keep ownership, verdict and snapshot until the checker can no longer write.
    // A rejected lock tail is settled, so a later hold must still find its ID.
    await this.stopInstance(instanceId);
    const reported = this.pendingVerdicts.get(itemId);
    this.pendingVerdicts.delete(itemId);
    const closedByUser = this.host.consumeUserClose?.(instanceId);
    if (!closedByUser && this.host.getRun(item.runId).status === 'paused') { await this.holdUnlocked(item); return; }
    item = this.host.save({ ...item, verifierInstanceId: null });

    const before = this.snapshots.get(item.id);
    let treeChanged = false;
    if (before && item.worktreePath) {
      try {
        if (!sameTree(before, await snapshotTree(item.worktreePath))) {
          if (instanceId.startsWith('queue-readonly-')) {
            this.snapshots.delete(itemId);
            this.verification.forgetCheck(itemId);
            this.host.transition(item, 'awaiting-slot', { detail: 'The work changed during review. Waiting for fresh checks.' });
            this.host.requestPump();
            return;
          }
          treeChanged = true;
          await revertToSnapshot(item.worktreePath, before, this.host.getRun(item.runId).workspaceCwd, item.branchName!);
        }
      } catch (error) {
        if (item.workerInstanceId) await this.stopInstance(item.workerInstanceId);
        parkAfterVerifierRestoreFailure(this.host, item, error, 'Checking the work folder after verification failed.');
        this.snapshots.delete(item.id); this.verification.forgetCheck(item.id);
        return;
      }
    }
    this.snapshots.delete(item.id);

    let verdict = reported?.verifierId === instanceId ? reported.verdict : null;
    if (closedByUser) {
      this.host.transition(item, 'awaiting-slot', { detail: 'Its reviewer was closed; it will be checked again.' }); this.verification.forgetCheck(item.id);
      this.host.requestPump();
      return;
    }
    if (outcome.kind === 'provider-limit' && !verdict && !treeChanged) {
      // A checker at its usage limit judged nothing, so this is a wait, not an errored round.
      const waiting = new PlanQueueSpawnOutOfUsage(outcome.resumeAt, "this reviewer's provider", undefined, reviewerProvider);
      this.verification.forgetCheck(item.id);
      if (!await this.usageWaits.holdAfterLimit(item, waiting, 'check', 'awaiting-slot', async (current, note) => { this.host.transition(current, 'awaiting-slot', { detail: note }); })) await this.parkUnlocked(item, 'provider-limit', outcome.notice);
      return;
    }
    if (outcome.kind === 'stopped-by-harness') { await this.parkUnlocked(item, 'stopped-by-harness', outcome.notice); return; }
    // The connection kept failing with the internet reachable: another checker would only start the count again.
    if (connectionFailed && outcome.kind === 'failed') { await this.parkUnlocked(item, 'verifier-unreliable', outcome.reason); this.breaker.note(item.runId, item.id, outcome.reason); return; }
    if (waitingFor && outcome.kind === 'turn-complete') {
      // The review is kept like any other round; no fix round, landing or hand-over runs while the job waits for its repair.
      const stored = verdict && !treeChanged ? (await this.verification.record(item, verdict)).verdict : null;
      await this.parkUnlocked(stored ? { ...item, round: item.round + 1, verdict: stored } : item, 'needs-setup', waitingFor); return;
    }
    if (item.erroredRounds + 1 >= MAX_ERRORED_ROUNDS && await moveOffRefusal({ host: this.host, forgetCheck: id => this.verification.forgetCheck(id) }, item, reviewerProvider, outcome)) return;
    if (outcome.kind !== 'turn-complete' || !verdict || treeChanged) {
      const reason = treeChanged
        ? 'the verifier changed the worktree, so its verdict was discarded and its changes reverted'
        : !verdict
          ? unreportedVerifierReason(outcome)
          : `the verifier stopped (${outcome.kind})`;
      await this.erroredRound(item, reason);
      return;
    }
    const round = item.round + 1;
    const settled = await settleFindings({ host: this.host, item, round, recorded: await this.verification.record(item, verdict), park: (current, reason, detail) => this.parkUnlocked(current, reason, detail) });
    if (settled === 'stop') return;
    verdict = settled;
    if (PARK_ON_REPEATED_FINDING && repeatedFindingIds(this.host.history.listVerdicts(item.id)).thrice.size) {
      await this.parkUnlocked({ ...item, round, verdict }, 'stuck-on-same-finding', 'The same finding failed in three rounds. Reproduce it before another fix.'); return;
    }
    if (verdict.verdict === 'PASS') {
      await this.workerSessions.recordNightlyResult(this.host.getRun(item.runId), item);
      const landing = this.host.transition(item, 'landing', { round, verdict, detail: null });
      void this.enqueueLanding(landing.id);
      return;
    }
    const run = this.host.getRun(item.runId);
    const { blocking, optional } = splitFindings(verdict.findings);
    if (!blocking.length) logger.warn('Verifier failed without a critical or high finding');
    if (round >= run.config.maxRounds) {
      if (canStepUp(run, item, verdict)) {
        await this.stepUp(item, round, verdict);
        return;
      }
      const summary = [...blocking, ...optional].slice(0, 5).map((f) => `[${f.severity}, confidence ${f.confidence}] ${f.summary}`).join('; ');
      await this.parkUnlocked({ ...item, round, verdict }, 'round-limit', `Still failing after ${item.steppedUpAt ? 'the step-up worker\'s ' : ''}${round} verification round(s): ${summary || 'no findings listed'}`);
      return;
    }
    await this.toFixing(
      this.host.save({ ...item, round, verdict }),
      await workSourceFor(item.sourceKind).workerPrompts.fix(run, item, round, run.config.maxRounds, verdict.findings, await describePlanningMoves(run.workspaceCwd, item.id), await directChangesForItem(run, item)) + this.verification.stepBack(item),
    );
  }

  private stepUp(item: PlanQueueItem, failedRounds: number, verdict: PlanQueueVerdict): Promise<void> {
    return stepUpItem({
      host: this.host,
      stopInstance: (id) => this.stopInstance(id),
      arrange: (next, run) => this.remoteFlow ? this.remoteFlow.arrange(next, run) : Promise.resolve(next),
      spawnWorker: (next, prompt) => this.spawnWorker(next, prompt, null),
      stepUpPrompt: (r, i, rounds, findings) => this.workerSessions.stepUpPrompt(r, i, rounds, findings),
    }, item, failedRounds, verdict);
  }

  private async erroredRound(item: PlanQueueItem, reason: string): Promise<void> {
    const erroredRounds = item.erroredRounds + 1; this.verification.forgetCheck(item.id);
    if (erroredRounds >= MAX_ERRORED_ROUNDS) {
      await this.parkUnlocked({ ...item, erroredRounds }, 'verifier-unreliable', reason);
      this.breaker.note(item.runId, item.id, reason);
      return;
    }
    this.host.transition(item, 'awaiting-slot', { erroredRounds, detail: reason });
    this.host.requestPump();
  }

  /** Back to the worker; `detail` tells the panel why (it replaces any stale note). */
  private async toFixing(item: PlanQueueItem, prompt: string, detail: string | null = null): Promise<void> {
    // The 80% option may have been enabled while an older local session waited for review.
    // End that session before a new fix. Replies during an unfinished turn keep their worker.
    if (item.workerInstanceId && this.host.remote?.strictPlacement()) {
      if (!await this.workerSessions.closeIfSaved(item, item.workerInstanceId, true)) return;
      item = this.host.save({ ...item, workerInstanceId: null });
    }
    const fixing = this.host.transition(item, 'fixing', { detail });
    await this.runWorkerTurn(fixing, prompt);
  }

  /** Land a waiting item whose paths have cleared, or park it after 24 hours. Never awaits a landing. */
  recheckLandingWait(itemId: string): Promise<void> { return this.landingWaits.recheck(itemId); }

  // Landing — serial, one at a time across every run
  /** Queue a landing. Never await this while holding the item's lock. */
  enqueueLanding(itemId: string): Promise<void> {
    const previous = this.landingChain;
    this.landingChain = this.withItemLock(itemId, async () => { await previous; await this.landing.land(itemId); await this.releaseRemote(itemId); })
      .catch((error: unknown) => {
        logger.error('Plan queue landing recovery failed', error instanceof Error ? error : undefined, { itemId });
      });
    return this.landingChain;
  }

  /** Where this job's next turn would go: another computer (counted apart from this Mac's limits), here, or nowhere yet (see `computerPlacement` in the remote turns). */
  computerPlacement(item: PlanQueueItem, run: PlanQueueRun, places?: QueueWorkerPlaces): { kind: 'there' | 'here' } | { kind: 'wait'; reason: string } { return this.host.remote?.computerPlacement(item, run, places) ?? { kind: 'here' }; }

  /** After a restart: check on a job held because its computer was away. */
  watchAway(itemId: string): void {
    const item = this.host.getItem(itemId);
    if (this.remoteFlow && this.host.remote) this.host.remote.markAway(item, () => this.remoteFlow!.awayTick(itemId));
  }

  /** A job that landed (or was skipped) no longer needs its copy on another computer. */
  private async releaseRemote(itemId: string): Promise<void> {
    const item = this.host.getItem(itemId);
    if (item.remote && this.remoteFlow && (item.state === 'landed' || item.state === 'skipped')) await this.remoteFlow.release(item).catch((error: unknown) => logger.warn('Plan queue: could not remove a landed job from its computer', { itemId, error: errorMessage(error) }));
  }

  /** Wait for retained-work recovery; automatic callers recheck their authority after each await. */
  resume(itemId: string, canResume: () => boolean = () => true, by: string): Promise<void> {
    return this.withItemLock(itemId, () => resumeWithSource(this.host, itemId, canResume, async () => {
      this.usageWaits.clear(itemId);
      const item = this.host.getItem(itemId);
      await Promise.all([item.workerInstanceId, item.verifierInstanceId].filter((id): id is string => Boolean(id)).map(id => this.stopInstance(id)));
      if (!canResume()) return;
      this.preparationErrors.succeeded(item.runId, item.id);
      await restoreBeforeResume(this.host, itemId);
      if (!canResume()) return;
      // A checker must not review the note: its hash would go into the closed documents, and a later retry takes the note off.
      const resumed = this.host.getItem(itemId);
      if (resumed.checkpointCommit) this.verification.forgetResults(resumed.checkpointCommit);
      // Unless another attempt is being checked or landing: its review holds these bytes, note and all.
      if (resumed.branchName && !this.host.store.documentBeingChecked(resumed.sourceRef, resumed.id)) {
        // A document that can't safely be edited keeps its note, as it always did; the Resume still goes ahead.
        const change = await workSourceFor(resumed.sourceKind).removeParkNote(resumed, resumed.branchName).catch((error: unknown) => {
          logger.warn('Plan queue: the parked note stayed in the document', { itemId, error: errorMessage(error) });
          return undefined;
        });
        this.host.history.recordDocumentTransformation(resumed, change);
      }
      if (!canResume()) return;
      // `steppedUpAt` stays: a handed-over document resumes on the step-up choice and is never handed over twice.
      requeueResumed(this.host, this.host.getItem(itemId), by, { parkReason: null, heldAt: null, discardedAt: null, discardedBy: null, round: 0, erroredRounds: 0, landingRefusals: 0, baseConflicts: 0, question: null, landedCommit: null, verdict: null, verifiedMainCommit: null, pendingInstruction: this.workerSessions.carryOverForResume(itemId) });
    }));
  }

  /** Park from outside the flow (cancel, operator). Waits for any running operation. */
  park(itemId: string, reason: PlanQueueParkReason, detail: string): Promise<void> {
    this.retries.cancel(itemId); this.connection.cancel(itemId);
    this.verification.cancel(itemId);
    return this.withItemLock(itemId, () => this.parkUnlocked(this.host.getItem(itemId), reason, detail));
  }

  /** Any non-terminal state → parked. Stops writers before checkpointing; never deletes the branch. */
  private async parkUnlocked(item: PlanQueueItem, reason: PlanQueueParkReason, detail: string, requireCheckpoint = false): Promise<void> {
    if (hasPendingLandingCleanup(item)) return this.landing.finishCleanup(item);
    if (item.state === 'landed' || item.state === 'parked' || item.state === 'skipped') return;
    if (reason !== 'provider-limit' && reason !== 'stopped-by-harness') await this.workerSessions.recordNightlyResult(this.host.getRun(item.runId), item);
    // A stop Harness chose is recorded first, so a restart during the slower steps below parks the job instead of restarting its work.
    if (isNeverAutoRetried(reason)) item = this.host.save({ ...item, parkReason: reason, detail });
    const run = this.host.getRun(item.runId);
    const notes = [detail];
    await compactWorkerBeforeSetAside(item.workerInstanceId, reason, { untrack: id => this.host.tracker.untrack(id) });
    await Promise.all([item.workerInstanceId, item.verifierInstanceId]
      .filter((id): id is string => Boolean(id)).map(id => this.stopInstance(id)));
    this.verification.forgetCheck(item.id);
    if (item.verifierInstanceId) {
      try { await restoreVerifierTree(item, run.workspaceCwd, this.snapshots.get(item.id)); }
      catch (error) { parkAfterVerifierRestoreFailure(this.host, item, error, detail); return; }
      finally { this.snapshots.delete(item.id); this.pendingVerdicts.delete(item.id); }
      item = this.host.save({ ...item, verifierInstanceId: null });
    }

    // A job on another computer: take back what it did first (an away computer is skipped and the note says so).
    let keepThere = false;
    if (item.remote && this.remoteFlow && item.worktreePath) {
      const back = await this.remoteFlow.copyBackForStop(item, run);
      item = back.item; keepThere = back.keepThere; notes.push(...back.notes.filter(note => !detail.includes(note)));
    }
    if (!keepThere && item.worktreePath && await hasCheckout(item.worktreePath)) {
      try {
        item = await this.host.worktrees.checkpoint(item, `parked: ${reason}`);
        const removal = await this.host.worktrees.removeWithProof(item, run.workspaceCwd);
        if (removal.removed) item = this.host.getItem(item.id);
        else notes.push(`Worktree kept (${removal.reason}: ${removal.detail}).`);
      } catch (error) {
        if (item.remote) keepThere = true;
        if (requireCheckpoint) throw error;
        notes.push(error instanceof UnresolvedMergeError
          ? `Worktree kept with the merge of ${run.config.baseBranch ?? 'the base branch'} still in progress (unresolved: ${error.conflictFiles.join(', ')}); nothing was committed. Resume sends the conflict back to a worker.`
          : `Worktree kept: ${errorMessage(error)}.`);
      }
    } else if (!keepThere && item.worktreePath) {
      if (await retainedQueuePathExists(item.worktreePath)) notes.push(`Its folder ${item.worktreePath} held no checkout and was left in place.`);
      item = this.host.save({ ...item, worktreePath: null });
    }

    if (item.remote && this.remoteFlow && !keepThere) item = await this.remoteFlow.release(item);
    const noteFailure = await workSourceFor(item.sourceKind).appendParkNote(item, run, reason, this.host.history);
    if (noteFailure) notes.push(noteFailure);

    this.host.transition(item, 'parked', { heldAt: null, parkReason: reason, detail: notes.join(' ').slice(0, 8000) });
    this.preparationErrors.forget(item.id);
    this.host.requestPump();
  }

  /** Explicit Discard: stop the job's sessions, then clear it away; see plan-queue-discard.ts. */
  discard(itemId: string, actor = 'James', allowed: () => boolean = () => true): Promise<void> {
    return this.withItemLock(itemId, async () => {
      const item = this.host.getItem(itemId);
      if (item.state !== 'parked') throw new Error('Only a parked item can be discarded');
      await Promise.all([item.workerInstanceId, item.verifierInstanceId].filter((id): id is string => Boolean(id)).map((id) => this.stopInstance(id)));
      if (!allowed()) return;
      // Work still on a computer that was kept for James to look at is dropped; an away computer removes it when it is back.
      if (item.remote && this.remoteFlow) await this.remoteFlow.release(item);
      if (allowed()) await discardParkedItem(this.host, this.host.getItem(itemId), actor, allowed);
    });
  }

  /** Undo a Discard while its reference is kept. */
  restoreDiscarded(itemId: string, allowed?: () => boolean): Promise<void> {
    return this.withItemLock(itemId, () => restoreDiscardedWork(this.host, itemId, allowed));
  }

  /**
   * parked → landing without a verifier PASS ("Land anyway"). Resolves once queued to land.
   * The caller has already been authorised (`plan-queue-land-anyway-authority.ts`); the queue's event record keeps who, and which message.
   */
  landAnyway(itemId: string, approval: LandAnywayApproval, allowed: () => boolean = () => true): Promise<void> {
    return this.withItemLock(itemId, async () => {
      const item = this.host.getItem(itemId);
      if (item.state !== 'parked' || !item.branchName) throw new Error('Only a parked item with a branch can be landed');
      if (item.parkReason === 'undoes-direct-change') {
        // Taking the job's version is James's alone and covers only the lines he was shown. A checked job keeps its PASS.
        if (approval.reference.actor !== 'page') throw new Error(UNDO_DIRECT_CHANGE_REFUSAL);
        this.host.history.recordDirectChangeFingerprints(item, 'approved', this.host.history.directChangeFingerprints(item.id, 'found'));
        if (item.verdict?.verdict === 'PASS') return this.landPassedAgain(item, false, allowed);
      }
      const reattached = await this.host.worktrees.reattach(item, this.host.getRun(item.runId).workspaceCwd);
      if (!allowed()) return;
      this.host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state,
        reason: LAND_ANYWAY_AUTHORISED, detailHead: JSON.stringify(approval.reference), round: item.round, tokens: 0 });
      this.host.transition(reattached, 'landing', { verifiedMainCommit: null, parkReason: null, detail: null, landAnyway: { by: approval.by, over: item.detail?.slice(0, 200) } });
      void this.enqueueLanding(itemId);
    });
  }

  /** Retry only a verified landing blockage; preserve its PASS and round. `automatic`: Harness's own retry (step 3.2). */
  retryLanding(itemId: string, options: { automatic?: boolean; allowed?: () => boolean } = {}): Promise<void> {
    return this.withItemLock(itemId, async () => {
      const item = this.host.getItem(itemId);
      const blocked = item.parkReason === 'land-blocked' || (options.automatic === true && item.parkReason === 'merge-conflict');
      if (item.state !== 'parked' || !blocked || item.verdict?.verdict !== 'PASS' || !item.branchName) throw new Error('Only a land-blocked parked item with a verifier PASS can retry landing');
      await this.landPassedAgain(item, options.automatic === true, options.allowed);
    });
  }

  /** A parked item with a PASS back to an ordinary, checked landing, without its park note. Lock held; `allowed` is asked after each wait. */
  private async landPassedAgain(item: PlanQueueItem, automatic: boolean, allowed: () => boolean = () => true): Promise<void> {
    const run = this.host.getRun(item.runId);
    const reattached = await this.host.worktrees.reattach(item, run.workspaceCwd);
    if (!allowed()) return;
    const stale = await dropParkNote(this.host, reattached, run);
    if (!allowed()) return;
    this.host.transition(reattached, 'landing', { parkReason: null, detail: null, landingAutomatic: automatic, ...(stale ? { landedCommit: null } : {}) });
    void this.enqueueLanding(item.id);
  }

  /** Resolve the live parent; missing parents leave children at the rail's top. */
  liveParentId(run: PlanQueueRun): string | undefined {
    return this.host.resolveRunParent(run);
  }

  /** Stop tracking and terminate one queue instance. Its transcript is archived by termination. */
  retireInstance(instanceId: string): void {
    void this.stopInstance(instanceId).catch((error: unknown) => {
      logger.warn('Plan queue: terminating an instance failed', { instanceId, error: errorMessage(error) });
    });
  }

  /** Await termination before checkpointing or reverting a writer's worktree. */
  stopInstance(instanceId: string): Promise<void> {
    const pending = this.stopping.get(instanceId);
    if (pending) return pending;
    this.workerSessions.forget(instanceId);
    this.retries.completed(instanceId); this.connection.forget(instanceId);
    recordSessionEnd(this.host, instanceId);
    this.pendingRetirements.add(instanceId);
    this.reminders.forget(instanceId);
    this.workerReports.forget(instanceId);
    this.host.tracker.untrack(instanceId);
    this.host.unregisterRole(instanceId);
    releaseReclaimHold(instanceId);
    const stopped = (this.host.instances.getInstance(instanceId)
      ? this.host.instances.terminateInstance(instanceId, true) : Promise.resolve())
      .then(() => { this.pendingRetirements.delete(instanceId); });
    this.stopping.set(instanceId, stopped);
    void stopped.finally(() => { this.stopping.delete(instanceId); }).catch(() => undefined);
    return stopped;
  }
}
