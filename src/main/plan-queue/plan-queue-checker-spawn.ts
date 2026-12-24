/** The checker spawn and teardown protocol, separate from item transitions. */
import { requireOwnWorkFolder } from './plan-queue-spawn-guard';
import { InvalidQueueCheckoutError } from './plan-queue-orphan-checkout';
import type { PlanQueueParkReason } from '@contracts/schemas/plan-queue';
import type { InstanceProvider } from '../../shared/types/instance.types';
import { getLogger } from '../logging/logger';
import { classifyTurnEnding } from '../cli/turn-ending-classifier';
import { providerName } from '../../shared/display-names';
import { snapshotTree, type TreeSnapshot } from './plan-queue-git';
import { PlanQueueSpawnRoutingChanged } from './plan-queue-checker-routing';
import { noteCheckerStarted, noteCheckerStartFailed } from './plan-queue-checker-health';
import { assertNoProjectLinearServers } from '../cli/adapters/codex/codex-linear-servers';
import { isAccountRoutingError } from '../instance/lifecycle/account-routing-error';
import { isCopilotRoutingError } from '../instance/lifecycle/copilot-route-preflight';
import { parkAfterVerifierRestoreFailure, PlanQueueSpawnRunPaused, restoreVerifierTree } from './plan-queue-run-hold';
import { PlanQueueProviderNotAllowed } from './plan-queue-linear-providers';
import { PlanQueueTicketHeld } from './plan-queue-ticket-ask';
import { PlanQueueReviewWait, PlanQueueSpawnOutOfUsage } from './plan-queue-spawn';
import { moveCheck } from './plan-queue-usage-move';
import { PlanQueueSpawnStoppedByUser } from './plan-queue-user-close';
import type { PlanQueueFlowHost, PlanQueueInstanceRecord } from './plan-queue-host';
import type { PlanQueueUsageWaits } from './plan-queue-usage-wait';
import type { PlanQueueTurnOutcome } from './plan-queue-instance-tracker';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import type { VerifierSelection } from './plan-queue-verifier-select';
import { recordSessionStart } from './plan-queue-timings';
import { workSourceFor } from './plan-queue-work-sources';

const logger = getLogger('PlanQueueCheckerSpawn');

interface CheckerSpawnDeps {
  host: PlanQueueFlowHost;
  snapshots: Map<string, TreeSnapshot>;
  checkedBase(itemId: string): string;
  holdOff?(itemId: string, ms: number): void;
  reviewInput?(itemId: string): import('./remote/queue-review').QueueReviewEvidence;
  usageWaits: PlanQueueUsageWaits;
  prompt(item: PlanQueueItem, run: PlanQueueRun, baseBranch: string): Promise<string>;
  hold(item: PlanQueueItem): Promise<void>;
  select(item: PlanQueueItem, baseBranch: string): Promise<void>;
  stop(id: string): Promise<void>;
  forgetCheck(itemId: string): void;
  erroredRound(item: PlanQueueItem, reason: string): Promise<void>;
  park(item: PlanQueueItem, reason: PlanQueueParkReason, detail: string): Promise<void>;
  /** Hold the job: its Linear ticket changed or cannot be read, so no checker is started. */
  ticketHeld(item: PlanQueueItem, held: PlanQueueTicketHeld): Promise<void>;
  onVerifierOutcome(id: string, outcome: PlanQueueTurnOutcome): Promise<void>;
  starts: PlanQueueCheckerStarts;
  /** Runs `action` under the item's lock, as the flow's own transitions do. */
  lock(itemId: string, action: () => Promise<void>): Promise<void>;
}
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }

/**
 * Whether a reviewer session that rejects its first turn (`readyPromise`) was stopped by the queue on purpose (a pause, a cancel,
 * an end time, a move, a set-aside) or ended by itself. A deliberate stop says nothing about the provider, so it is not a failed
 * start. `stopInstance` is the only place a session's role is unregistered, so no role means the queue stopped it, unless the
 * session had first been reported failed (its process errored or exited): `finishVerification` then stops it as well.
 * What is remembered lives only while the start is pending.
 */
export class PlanQueueCheckerStarts {
  private readonly pending = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly refused = new Set<string>();
  constructor(private readonly hasRole: (instanceId: string) => boolean) {}

  begin(instanceId: string): void { this.pending.add(instanceId); }
  settle(instanceId: string): void { this.pending.delete(instanceId); this.failed.delete(instanceId); this.refused.delete(instanceId); }
  stoppedByQueue(instanceId: string): boolean { return !this.hasRole(instanceId) && !this.failed.has(instanceId); }
  /** The provider refused the content during the first turn the start covers (`reportFailed`). */
  refusedContent(instanceId: string): boolean { return this.refused.has(instanceId); }

  /**
   * The session was reported failed. Returns the pending start it failed in, as `failingStart` does. A provider that refused
   * the content had started and was reviewing, so that is remembered as a refusal, not a failed start: for Codex the start
   * covers the whole first turn.
   */
  reportFailed(instanceId: string, session: PlanQueueInstanceRecord | undefined, reason: string): Promise<unknown> | undefined {
    if (this.pending.has(instanceId)) (isProviderRefusal(reason) ? this.refused : this.failed).add(instanceId);
    return failingStart(session);
  }
}

/** Codex's own refusal codes, which its error text carries (`formatCodexAppServerError`), or any other provider's content filter. */
function isProviderRefusal(reason: string): boolean {
  return /\[codex_error_info: (?:cyberPolicy|misalignmentPolicyViolation)\]/i.test(reason)
    || classifyTurnEnding({ kind: 'error', error: reason }).reason === 'content_filter';
}

/**
 * The start of a checker that has just failed to start, while it is still settling: Harness adds a "could not start" notice and
 * marks the session `error` before the start rejects, and `spawnQueueChecker` reports the start itself, knowing an account
 * reason (LT-1277). Any other failure, including one in a first turn the start still covers, is reported at once.
 */
export function failingStart(session: PlanQueueInstanceRecord | undefined): Promise<unknown> | undefined {
  const last = session?.outputBuffer.at(-1);
  return last?.type === 'error' && last.metadata?.['source'] === 'session-start-failed' ? session?.readyPromise : undefined;
}

/**
 * A reviewer could not start because its account cannot (signed out, removed, not allowed). That says nothing about the
 * work or the reviewer's reliability, so no round is counted: the review stays off that provider
 * (`usageMove.avoidCheckers`, read by `verifierSelectInput`) and the next reviewer is chosen. `instanceId` is the session
 * that failed to start; without it the failure came before any session existed, inside the lock the check already holds.
 */
export function moveOffReviewer(deps: Pick<CheckerSpawnDeps, 'host' | 'snapshots' | 'stop' | 'forgetCheck' | 'lock'>, itemId: string,
  provider: string, reason: string, instanceId?: string): Promise<void> {
  const move = async (): Promise<void> => {
    let item = deps.host.getItem(itemId);
    if (item.state !== 'verifying' || item.verifierInstanceId !== (instanceId ?? null)) return;
    if (instanceId) await deps.stop(instanceId);
    item = deps.host.getItem(itemId);
    logger.info('Plan queue reviewer passed over: its account cannot start a session', { itemId, provider, reason });
    deps.snapshots.delete(itemId);
    deps.forgetCheck(itemId);
    deps.host.transition(item, 'awaiting-slot', {
      verifierInstanceId: null,
      usageMove: { ...item.usageMove, avoidCheckers: [...new Set([...(item.usageMove?.avoidCheckers ?? []), provider])] },
      detail: `The ${providerName(provider)} reviewer's account cannot start a session (${reason.replace(/\.$/, '')}). Another reviewer will check it.`,
    });
    deps.host.requestPump();
  };
  return instanceId ? deps.lock(itemId, move) : move();
}

/**
 * For a failed review that would set the job aside: when its provider refused the content, the review moves to another reviewer
 * that has usage now, which starts with no failed reviews counted against it. Asked only then because a provider often accepts
 * the same work on a second try, and a move keeps it off the job for good. False, with nothing changed, for any other ending
 * and when no other reviewer can take over: the job is then set aside, as for any other failure.
 */
export async function moveOffRefusal({ host, forgetCheck }: Pick<CheckerSpawnDeps, 'host' | 'forgetCheck'>, item: PlanQueueItem,
  provider: string | null, outcome: PlanQueueTurnOutcome): Promise<boolean> {
  if (outcome.kind !== 'failed' || !provider || !isProviderRefusal(outcome.reason)) return false;
  let to: string | null;
  try { to = await moveCheck(host, host.getRun(item.runId), item, provider); } catch (error) {
    logger.warn('Plan queue: could not look for another reviewer after a refused review', { itemId: item.id, provider, error: errorMessage(error) });
    return false;
  }
  if (!to) return false;
  logger.info('Plan queue review moved: its provider refused the content', { itemId: item.id, provider, to, reason: outcome.reason });
  forgetCheck(item.id);
  host.transition(host.getItem(item.id), 'awaiting-slot', { erroredRounds: 0, detail: `${providerName(provider)} refused to review this work. Another reviewer will check it.` });
  host.requestPump();
  return true;
}

/**
 * The reviewer's account cannot start a session (signed out, removed, not allowed): the provider itself is fine. Every
 * account at its limit is a usage wait, as `planQueueRouteUsage` treats it, so it is not one of these.
 */
function accountCannotStart(error: unknown): boolean {
  return isCopilotRoutingError(error) || (isAccountRoutingError(error) && error.code !== 'all-profiles-parked');
}

/** Failures that say nothing about the reviewer's provider: the run, the folder, the ticket, the usage left, the account, James or a routing edit. */
function notTheProvidersFault(error: unknown): boolean {
  return error instanceof PlanQueueReviewWait || isCopilotRoutingError(error) || isAccountRoutingError(error) || error instanceof PlanQueueSpawnRunPaused || error instanceof InvalidQueueCheckoutError || error instanceof PlanQueueSpawnRoutingChanged
    || error instanceof PlanQueueSpawnOutOfUsage || error instanceof PlanQueueTicketHeld || error instanceof PlanQueueProviderNotAllowed
    || error instanceof PlanQueueSpawnStoppedByUser;
}

/**
 * Whether a reviewer session that failed to start counts against its provider (`PlanQueueCheckerHealth`). Not while Harness
 * shuts down, not for the failures above, and not for Codex in a folder whose own Codex settings name a Linear server:
 * that is the folder's fault, and counting it would leave Codex out for every run.
 */
function failedStartCounts(host: PlanQueueFlowHost, provider: string, folder: string, error: unknown): boolean {
  if (host.tracker.isShuttingDown() || notTheProvidersFault(error)) return false;
  if (provider !== 'codex') return true;
  try { assertNoProjectLinearServers(folder); return true; } catch { return false; }
}
export async function spawnQueueChecker(deps: CheckerSpawnDeps, waiting: PlanQueueItem, run: PlanQueueRun,
  baseBranch: string, choice: Extract<VerifierSelection, { ok: true }>['choice']): Promise<void> {
    let item = waiting;
    try {
      const worktreePath = await requireOwnWorkFolder(item, run.workspaceCwd);
      const snapshot = await snapshotTree(worktreePath);
      deps.snapshots.set(item.id, snapshot);
      const mainTip = deps.checkedBase(item.id);
      item = deps.host.save({ ...item, verifiedMainCommit: mainTip });
      const initialPrompt = await deps.prompt(item, run, baseBranch);
      let instance: Awaited<ReturnType<typeof deps.host.instances.createInstance>>;
      try {
        instance = await deps.host.instances.createInstance({
          displayName: `Queue verifier · ${workSourceFor(item.sourceKind).displayName(item)} (round ${item.round + 1})`,
          isRenamed: true,
          parentId: deps.host.liveParentId(run),
          workingDirectory: worktreePath,
          initialPrompt,
          ...(deps.host.remote?.strictPlacement() && deps.reviewInput
            ? { queueInput: { role: 'review' as const, snapshot, ...deps.reviewInput(item.id) } } : {}),
          provider: choice.provider as InstanceProvider,
          reasoningEffort: choice.reasoningEffort,
          ...(choice.modelOverride ? { modelOverride: choice.modelOverride } : {}),
          ...(choice.copilotProfileId ? { copilotAccountProfileId: choice.copilotProfileId } : {}),
          ...(choice.accountProfileIds?.length ? { allowedAccountProfileIds: choice.accountProfileIds } : {}),
          yoloMode: true,
          metadata: { planQueueLargeDocument: workSourceFor(item.sourceKind).isLarge(item), planQueueRunId: run.id, planQueueItemId: item.id, planQueueRole: 'verifier', planQueueRound: item.round, planQueueRouting: JSON.stringify(run.config.routing),
            // Live tests and capability repairs are checked against the running app, through the Browser Gateway.
            ...(run.kind === 'livetests' || run.config.capabilityRepairId ? { planQueueLiveChecks: true } : {}) },
        });
      } catch (error) {
        if (failedStartCounts(deps.host, choice.provider, worktreePath, error)) noteCheckerStartFailed(deps.host, run, item.id, choice.provider);
        throw error;
      }
      deps.host.registerRole(instance.id, { role: 'verifier', runId: run.id, itemId: item.id });
      recordSessionStart(deps.host, item.id, 'checker', instance.id, choice.provider, choice.modelOverride ?? deps.host.instances.getInstance(instance.id)?.currentModel);
      deps.host.save({ ...deps.host.getItem(item.id), verifierInstanceId: instance.id, heldAt: null,
        detail: deps.host.remote?.strictPlacement() ? `Review on ${instance.queueComputer ?? 'this Mac'}.` : null });
      if (instance.queueReadOnly) {
        // There is no local process to watch. An incomplete read-only reply spends no round.
        void instance.queueReadOnly().then(
          () => deps.onVerifierOutcome(instance.id, { kind: 'turn-complete', lastAssistantOutput: null }),
          () => deps.lock(item.id, async () => {
            const current = deps.host.getItem(item.id);
            if (current.state !== 'verifying' || current.verifierInstanceId !== instance.id) return;
            await deps.stop(instance.id);
            deps.holdOff?.(item.id, 30_000);
            deps.snapshots.delete(item.id);
            deps.host.transition(deps.host.getItem(item.id), 'awaiting-slot', {
              verifierInstanceId: null, detail: 'Waiting for a fresh review. No round was used.',
            });
            deps.host.requestPump();
          }),
        ).catch(() => logger.warn('Could not finish a remote review', { itemId: item.id }));
        return;
      }
      // Registered before `track`: its first status check can already report the session failed, and only a pending start remembers that.
      deps.starts.begin(instance.id);
      deps.host.tracker.track(instance.id, initialPrompt);
      // An absent readyPromise means the session is already up, as it does for the worker sessions.
      void Promise.resolve(instance.readyPromise).then(() => { deps.starts.settle(instance.id); noteCheckerStarted(deps.host, run, item.id, choice.provider); }, (error: unknown) => {
        // A reviewer the queue stopped on purpose while its first turn ran is not a failed start. One that failed by itself still is.
        // One its provider refused had started, whichever of the refusal and the queue's stop came first.
        const refused = deps.starts.refusedContent(instance.id) || isProviderRefusal(errorMessage(error));
        const stopped = deps.starts.stoppedByQueue(instance.id);
        deps.starts.settle(instance.id);
        if (refused) noteCheckerStarted(deps.host, run, item.id, choice.provider);
        else if (!stopped && failedStartCounts(deps.host, choice.provider, worktreePath, error)) noteCheckerStartFailed(deps.host, run, item.id, choice.provider);
        // A signed-out or removed account is not an unreliable reviewer: the job's review moves to the next one.
        const handled = !deps.host.tracker.isShuttingDown() && accountCannotStart(error)
          ? moveOffReviewer(deps, item.id, choice.provider, errorMessage(error), instance.id)
          : deps.onVerifierOutcome(instance.id, { kind: 'failed', reason: `verifier failed to start: ${errorMessage(error)}` });
        void handled
          .catch((failure: unknown) => logger.warn('Plan queue: handling checker startup failure failed', { instanceId: instance.id, error: errorMessage(failure) }));
      });
    } catch (error) {
      if (deps.host.tracker.isShuttingDown()) {
        deps.snapshots.delete(item.id);
        return;
      }
      if (error instanceof PlanQueueReviewWait) {
        deps.holdOff?.(item.id, 30_000);
        deps.snapshots.delete(item.id);
        deps.host.transition(deps.host.getItem(item.id), 'awaiting-slot', { detail: error.message });
        return;
      }
      if (error instanceof PlanQueueSpawnRunPaused) {
        const current = deps.host.getItem(item.id);
        await deps.hold(error.instanceId ? deps.host.save({ ...current, verifierInstanceId: error.instanceId }) : current); return;
      }
      if (error instanceof InvalidQueueCheckoutError) {
        deps.snapshots.delete(item.id);
        parkAfterVerifierRestoreFailure(deps.host, deps.host.getItem(item.id), error, 'No reviewer was started: the saved work folder is not this job\'s own folder.');
        deps.forgetCheck(item.id);
        return;
      }
      if (error instanceof PlanQueueSpawnRoutingChanged) { await deps.select(deps.host.getItem(item.id), baseBranch); return; }
      if (error instanceof PlanQueueSpawnOutOfUsage) {
        // No checker started, so the tree is untouched and no round is counted.
        deps.snapshots.delete(item.id);
        await deps.usageWaits.holdOrMove(deps.host.getItem(item.id), error, 'check', async (current, note) => { deps.host.transition(current, 'awaiting-slot', { detail: note }); });
        return;
      }
      if (error instanceof PlanQueueTicketHeld) {
        // No checker started. The hold puts the tree back as the check found it and counts no round.
        await deps.ticketHeld(deps.host.getItem(item.id), error);
        return;
      }
      if (error instanceof PlanQueueProviderNotAllowed) {
        // No checker started, so the tree is untouched and no round is counted: set the job aside for James.
        deps.snapshots.delete(item.id);
        await deps.park(deps.host.getItem(item.id), 'needs-james', error.message);
        return;
      }
      if (error instanceof PlanQueueSpawnStoppedByUser) {
        if (error.instanceId) {
          item = deps.host.save({ ...deps.host.getItem(item.id), verifierInstanceId: error.instanceId });
          await deps.stop(error.instanceId);
        }
        try { await restoreVerifierTree(item, run.workspaceCwd, deps.snapshots.get(item.id)); }
        catch (restoreError) {
          const current = deps.host.getItem(item.id);
          if (current.workerInstanceId) await deps.stop(current.workerInstanceId);
          deps.snapshots.delete(item.id);
          parkAfterVerifierRestoreFailure(deps.host, current, restoreError, 'Its reviewer was closed.');
          deps.forgetCheck(item.id);
          return;
        }
      }
      if (accountCannotStart(error)) {
        await moveOffReviewer(deps, item.id, choice.provider, errorMessage(error));
        return;
      }
      deps.snapshots.delete(item.id);
      if (error instanceof PlanQueueSpawnStoppedByUser) {
        deps.host.transition(deps.host.getItem(item.id), 'awaiting-slot', { verifierInstanceId: null, detail: 'Its reviewer was closed; it will be checked again.' });
      } else await deps.erroredRound(deps.host.getItem(item.id), `Could not start the verifier: ${errorMessage(error)}`);
    }
}
