/** The admitted check operation, under the leader's item lock. */
import { NO_CHANGE_LANDED } from './plan-queue-history-store';
import { gitExec } from '../workspace/git/git-exec';
import { branchHoldsNoChange } from './plan-queue-git';
import { syncItemWithBase } from './plan-queue-landing';
import { mayPass } from './plan-queue-setup-landing';
import { sinceWorkerRan } from './plan-queue-check-timeouts';
import { hasCheckout } from './plan-queue-orphan-checkout';
import { workSourceFor } from './plan-queue-work-sources';
import { buildConflictPrompt } from './plan-queue-prompts';
import { rerunRequestedSpecs } from './plan-queue-spec-rerun';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueVerification } from './plan-queue-verification';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import type { PlanQueueParkReason, PlanQueueVerdict } from '@contracts/schemas/plan-queue';

interface StartVerificationContext {
  host: PlanQueueFlowHost;
  verification: PlanQueueVerification;
  hold(item: PlanQueueItem): Promise<void>;
  park(item: PlanQueueItem, reason: PlanQueueParkReason, detail: string): Promise<void>;
  fix(item: PlanQueueItem, prompt: string, detail: string): Promise<void>;
  /** Hand the item to the run's step-up worker: its Harness checks are red after `round` rounds. */
  stepUp(item: PlanQueueItem, round: number, verdict: PlanQueueVerdict): Promise<void>;
  spawn(item: PlanQueueItem, baseBranch: string): Promise<void>;
  /** Queue the landing of a job already moved to `landing`. */
  land(itemId: string): void;
  /** The commands are done, so the checker's review doesn't hold a computer's checklist turn. `ran` is false for a wait. */
  checksFinished(ran: boolean): void;
  /** Checks could not start. The breaker decides whether this is one job's trouble or everyone's. */
  checksFailed(message: string): void;
  /** Keep the pump away from this job for `ms`, for a wait that would only repeat if tried sooner. */
  holdOff(itemId: string, ms: number): void;
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

const CHECK_START_FAILED = 'check-start-failed';
const CHECK_START_TRIES = 3;

/** Usually the computer, not the job (`npm: command not found`), so the job waits. It only parks if this keeps happening. */
async function checksCouldNotStart(ctx: StartVerificationContext, stale: PlanQueueItem, error: unknown): Promise<void> {
  const { host } = ctx;
  const item = host.getItem(stale.id);
  // A Cancel or a park can land while checks are failing. It stands; this has nothing left to do.
  if (item.state !== 'verifying') return;
  ctx.checksFailed(message(error));
  host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state, reason: CHECK_START_FAILED,
    detailHead: message(error).slice(0, 500), round: item.round, tokens: 0 });
  if (sinceWorkerRan(host, item, CHECK_START_FAILED) >= CHECK_START_TRIES) { await ctx.park(item, 'worktree-error', `Could not run Harness checks: ${message(error)}`); return; }
  host.transition(item, 'awaiting-slot', { detail: `Harness could not start its checks and will try again: ${message(error).slice(0, 300)}` });
}

/**
 * A step job whose worker said everything was already on the base branch and whose branch adds nothing lands without
 * checks or a reviewer. The report is needed as well as the clean branch: a worker that stopped on a "check first" box
 * leaves the branch clean too, and landing it would tick a step that was never built. A whole-plan job keeps its
 * reviewer, a job with an earlier review keeps its checks, and a job on another computer is not looked at here. So does a
 * job with a check a repair was for: only a reviewer can prove that one.
 */
async function holdsNothingToLand(host: PlanQueueFlowHost, item: PlanQueueItem, run: PlanQueueRun, baseBranch: string): Promise<boolean> {
  if (run.kind !== 'plans' || item.section == null || item.closeIt || item.remote) return false;
  if (item.workerReport?.nothingToChange !== true || !item.worktreePath || host.history.listVerdicts(item.id).length || !mayPass(host, item)) return false;
  return branchHoldsNoChange(item.worktreePath, baseBranch);
}

export async function startQueueVerification(ctx: StartVerificationContext, itemId: string): Promise<void> {
  const { host, verification } = ctx;
  let item = host.getItem(itemId);
  if (item.state !== 'verifying' || item.verifierInstanceId) return;
  if (host.getRun(item.runId).status === 'paused') { await ctx.hold(item); return; }
  const run = host.getRun(item.runId);
  const baseBranch = run.config.baseBranch;
  if (!baseBranch) throw new Error(`Plan queue run ${run.id} has no base branch`);
  const gone = await workSourceFor(item.sourceKind).missingNote(item, run);
  if (gone) { await ctx.park(item, 'missing-document', gone); return; }
  if (!item.worktreePath || !(await hasCheckout(item.worktreePath))) {
    try { item = await host.worktrees.reattach(item, run.workspaceCwd); }
    catch (error) {
      await ctx.park(host.getItem(item.id), 'worktree-error', `The item worktree is missing and could not be checked out again from its branch: ${message(error)}`);
      return;
    }
  }
  if (await holdsNothingToLand(host, item, run, baseBranch)) {
    // The tip is read now so landing does not merge the base and check the merge again; if the base moves first, it does.
    const tip = await gitExec(['rev-parse', `refs/heads/${baseBranch}`], run.workspaceCwd);
    ctx.checksFinished(false);
    item = host.getItem(item.id);
    if (item.state !== 'verifying') return;
    if (host.getRun(item.runId).status === 'paused') { await ctx.hold(item); return; }
    host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state,
      reason: NO_CHANGE_LANDED, detailHead: tip, round: item.round, tokens: 0 });
    host.transition(item, 'landing', { verifiedMainCommit: tip, detail: 'The worker found nothing to change; landed without checks.' });
    ctx.land(item.id);
    return;
  }
  if (item.workerReport?.rerunSpecs?.length) {
    let rerun;
    try { rerun = await verification.cancellable(item.id, signal => rerunRequestedSpecs(host, item, run, signal)); }
    catch (error) { await checksCouldNotStart(ctx, item, error); return; }
    item = host.getItem(item.id);
    // A Cancel or a park can land during a run that takes minutes. It stands; this has nothing left to do.
    if (item.state !== 'verifying') return;
    if (host.getRun(item.runId).status === 'paused') { await ctx.hold(item); return; }
    if (rerun.kind !== 'none') {
      ctx.checksFinished(false);
      if (rerun.kind === 'fix') { await ctx.fix(item, rerun.prompt, rerun.detail); return; }
      if (rerun.retryMs) ctx.holdOff(item.id, rerun.retryMs);
      host.transition(item, 'awaiting-slot', { detail: rerun.detail });
      return;
    }
  }
  let shared;
  try { shared = await verification.prepareGrouped(item); }
  catch (error) { await checksCouldNotStart(ctx, item, error); return; }
  if (!shared) {
    try {
      const sync = await syncItemWithBase(item, baseBranch, run.workspaceCwd);
      if (sync.status === 'conflict') {
        await ctx.fix(item, buildConflictPrompt(baseBranch, sync.conflictFiles),
          `Merging ${baseBranch} before verification conflicted (${sync.conflictFiles.join(', ')}); sent back to the worker.`);
        return;
      }
      if (sync.status === 'merged') item = await host.worktrees.checkpoint(item, `merge ${baseBranch}`);
    } catch (error) {
      await ctx.park(host.getItem(item.id), 'merge-conflict', `Keeping the branch current failed: ${message(error)}`);
      return;
    }
  }
  const checks = shared ?? await verification.prepare(item).catch(async (error: unknown) => {
    await checksCouldNotStart(ctx, item, error);
    return null;
  });
  if (!checks) return;
  ctx.checksFinished(checks.kind !== 'wait');
  item = host.getItem(item.id);
  if (host.getRun(item.runId).status === 'paused') { await ctx.hold(item); return; }
  if (checks.kind === 'wait') {
    if (checks.retryMs) ctx.holdOff(item.id, checks.retryMs);
    host.transition(item, 'awaiting-slot', { detail: checks.detail });
    return;
  }
  if (checks.kind === 'park') { await ctx.park(item, checks.reason, checks.detail); return; }
  if (checks.kind === 'step-up') { await ctx.stepUp(item, checks.round, checks.verdict); return; }
  if (checks.kind === 'fix') { await ctx.fix(item, checks.prompt, checks.detail); return; }
  await ctx.spawn(item, baseBranch);
}
