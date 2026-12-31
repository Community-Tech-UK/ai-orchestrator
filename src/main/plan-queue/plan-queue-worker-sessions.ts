/** Provider conversation recording and one fresh-start retry for a failed reopen. */
import { getLogger } from '../logging/logger';
import type { PlanQueueFlowHost, PlanQueueInstancePort } from './plan-queue-host';
import { jamesAnswersNote } from './plan-queue-james-answer';
import { hasCheckout } from './plan-queue-orphan-checkout';
import { unresolvedMergeFiles } from './plan-queue-git';
import { allocateLivetestPort } from './plan-queue-livetest-port';
import { buildConflictPrompt, buildParkedCarryOver } from './plan-queue-prompts';
import { isLastStepJob } from './plan-queue-sections';
import type { PlanQueueRun, PlanQueueItem } from './plan-queue.types';
import { workSourceFor } from './plan-queue-work-sources';
import type { PlanQueueFinding } from '@contracts/schemas/plan-queue';
import type { WorkerPromptBase } from './plan-queue-work-source';
import { directChangesForItem } from './plan-queue-direct-changes';
import { recordNightlyResult, recordNightlyStart } from './plan-queue-nightly-events';
import { workerAdviceFor } from './plan-queue-review-advice';
const logger = getLogger('PlanQueueWorkerSessions');
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

interface WorkerSessionDeps {
  host: PlanQueueFlowHost;
  lock(id: string, action: () => Promise<void>): Promise<void>;
  stop(id: string): Promise<void>;
  spawn(item: PlanQueueItem, prompt: string): Promise<void>;
  failed(id: string, reason: string): Promise<void>;
}

export class PlanQueueWorkerSessions {
  private readonly reopeningWorkers = new Set<string>();
  private readonly startupFailures = new Map<string, string>();
  constructor(private readonly deps: WorkerSessionDeps) {}
  isReopening(id: string): boolean { return this.reopeningWorkers.has(id); }
  rememberFailure(id: string, reason: string): void { this.startupFailures.set(id, reason); }
  forget(id: string): void { this.reopeningWorkers.delete(id); this.startupFailures.delete(id); }
  /**
   * A livetest item's dev-app port, checked free and recorded before its worker is prompted.
   * Any other kind of item is returned untouched. `keepRecorded` leaves a port already recorded alone, for a
   * restart: the worker that died may still hold it, so checking it free would wrongly pick another.
   */
  async withLivetestPort(item: PlanQueueItem, run: PlanQueueRun, keepRecorded = false): Promise<PlanQueueItem> {
    if (run.kind !== 'livetests' || (keepRecorded && item.livetestPort)) return item;
    const { host } = this.deps;
    let saved = item;
    await allocateLivetestPort(item.id, item.livetestPort, {
      portsInUse: (except) => host.livetestPortsInUse(except),
      persist: (port) => { saved = host.save({ ...host.getItem(item.id), livetestPort: port }); },
    });
    return saved;
  }

  /** A nightly job's result line, when one of its check rounds ends with a verdict (`plan-queue-nightly-events.ts`). */
  recordNightlyResult(run: PlanQueueRun, item: PlanQueueItem): Promise<void> {
    return run.config.scheduledWindow ? recordNightlyResult(this.deps.host.store.history, item) : Promise.resolve();
  }

  /** The short continue nudge goes into a session that already has its first prompt, so it carries no plan brief. */
  continueContext(run: PlanQueueRun, item: PlanQueueItem) {
    const remote = this.deps.host.remote?.promptFor(item, run.workspaceCwd);
    return {
      ...(remote ? { remote } : {}),
      item,
      kind: run.kind,
      repoRoot: run.workspaceCwd,
      worktreePath: item.worktreePath ?? '',
      answer: this.answerFor(run, item),
    };
  }

  /** A step job has no readiness question of its own: it carries the answer given for the plan, which sits on the plan's first step. */
  private answerFor(run: PlanQueueRun, item: PlanQueueItem): string | null {
    if (item.answer || item.section == null) return item.answer;
    const first = this.deps.host.store.listItems(run.id)
      .filter(other => other.sourceRef === item.sourceRef && other.section != null)
      .sort((a, b) => a.section! - b.section!)[0];
    return first?.answer ?? null;
  }

  /**
   * What the work's own source needs, with what only this host knows, to build a worker prompt. The direct-change list is
   * rebuilt for every prompt: changes land on the base branch while a job runs.
   */
  private async promptBase(run: PlanQueueRun, item: PlanQueueItem): Promise<WorkerPromptBase> {
    return {
      ...this.continueContext(run, item),
      lastStepOfRun: run.kind === 'plans' && item.section != null && isLastStepJob(this.deps.host.store.listItems(run.id), item),
      directChanges: await directChangesForItem(run, item),
      reviewAdvice: workerAdviceFor(this.deps.host.store, run),
      ...(run.config.scheduledWindow ? { windowEndsAt: run.config.scheduledWindow.endsAt } : {}),
    };
  }

  /**
   * The worker's first prompt, a resume prompt and a step-up prompt. Each is built from the work as it is now: a plan's
   * Status and open work are read fresh from the root checkout, and a ticket's brief file is written again from the text
   * James approved.
   */
  async firstPrompt(run: PlanQueueRun, item: PlanQueueItem): Promise<string> {
    if (run.config.scheduledWindow) await recordNightlyStart(this.deps.host.store.history, item);
    return (await workSourceFor(item.sourceKind).workerPrompts.first(await this.promptBase(run, item))) + this.answersNote(item);
  }

  /** What James answered while the job was set aside. Every prompt that starts or reopens its worker carries it. */
  answersNote(item: PlanQueueItem): string { return jamesAnswersNote(this.deps.host.store.jamesAnswers.forItem(item.id)); }

  async resumePrompt(run: PlanQueueRun, item: PlanQueueItem, reason: string): Promise<string> {
    return (await workSourceFor(item.sourceKind).workerPrompts.resume(await this.promptBase(run, item), reason)) + this.answersNote(item);
  }

  async stepUpPrompt(run: PlanQueueRun, item: PlanQueueItem, failedRounds: number, findings: readonly PlanQueueFinding[]): Promise<string> {
    return (await workSourceFor(item.sourceKind).workerPrompts.stepUp(await this.promptBase(run, item), failedRounds, findings)) + this.answersNote(item);
  }

  /**
   * Resume clears a parked item's verdict and park note, which its next worker still needs:
   * keep them as the pending instruction (one that is already pending wins).
   */
  carryOverForResume(id: string): string | null {
    const item = this.deps.host.getItem(id);
    return item.pendingInstruction ?? (item.state === 'parked' ? buildParkedCarryOver(item) : null);
  }

  /** The conflict prompt again, when the worktree holds a merge the worker never finished. */
  async conflictAddendum(item: PlanQueueItem, run: PlanQueueRun): Promise<string> {
    if (!item.worktreePath || !(await hasCheckout(item.worktreePath))) return '';
    const conflicted = await unresolvedMergeFiles(item.worktreePath);
    if (!conflicted?.length || !run.config.baseBranch) return '';
    return `\n\n${buildConflictPrompt(run.config.baseBranch, conflicted)}`;
  }

  record(itemId: string, instanceId: string): void {
    const item = this.deps.host.getItem(itemId);
    if (item.workerInstanceId !== instanceId || ['landed', 'skipped'].includes(item.state)) return;
    const instance = this.deps.host.instances.getInstance(instanceId);
    if (!instance?.providerSessionId?.trim() || !instance.provider || !instance.workingDirectory) return;
    this.deps.host.save({ ...item, workerSession: {
      provider: instance.provider, model: instance.currentModel ?? null,
      accountProfileId: instance.accountProfileId ?? instance.copilotAccountProfileId ?? null,
      providerSessionId: instance.providerSessionId, workingDirectory: instance.workingDirectory, recordedAt: Date.now(),
    } });
  }

  /**
   * Close a worker whose conversation is saved, so it does not sit idle while its
   * work waits for a check; a fix round reopens that conversation. One that could
   * not be reopened stays open. True when the worker was closed; null when closing
   * failed and the item was parked, since an untracked worker would leave it stuck.
   */
  async closeIfSaved(item: PlanQueueItem, instanceId: string, always = false): Promise<boolean | null> {
    const sessionId = this.deps.host.instances.getInstance(instanceId)?.providerSessionId?.trim();
    // `always`: a job on another computer is collected from its folder there, so its session must be closed first.
    if (!always && (!sessionId || item.workerSession?.providerSessionId !== sessionId)) return false;
    try { await this.deps.stop(instanceId); }
    catch (error) {
      this.deps.host.transition(this.deps.host.getItem(item.id), 'parked', {
        parkReason: 'worker-error',
        detail: `Could not close the worker while its work waits for a check: ${errorMessage(error)}. Its session is retained. Resume retries stopping it before starting another worker.`,
      });
      return null;
    }
    return true;
  }

  /** `prompt` starts a fresh worker if a reopened conversation fails to come back; `sent` is what this session was given. */
  watch(instance: Awaited<ReturnType<PlanQueueInstancePort['createInstance']>>, item: PlanQueueItem, prompt: string, sent: string): void {
    if (instance.queueResumed) this.reopeningWorkers.add(instance.id);
    this.deps.host.tracker.track(instance.id, sent);
    void Promise.resolve(instance.readyPromise).then(() => {
      this.reopeningWorkers.delete(instance.id);
      this.record(item.id, instance.id);
      const failure = this.startupFailures.get(instance.id);
      this.startupFailures.delete(instance.id);
      if (failure) void this.deps.failed(instance.id, failure);
    }, (error: unknown) => {
      // The quit closed the runtime under a worker that was still on its first turn. That is not a failed worker: the job
      // stays as it is for restart recovery, as the tracker and the checker path leave it (LT-701, LT-1286).
      if (this.deps.host.tracker.isShuttingDown()) return;
      if (!instance.queueResumed) {
        void this.deps.failed(instance.id, `worker failed to start: ${errorMessage(error)}`);
        return;
      }
      void this.deps.lock(item.id, async () => {
        let current = this.deps.host.getItem(item.id);
        if (current.workerInstanceId !== instance.id || !['working', 'fixing'].includes(current.state)) return;
        logger.info('Plan queue: could not reopen the worker conversation; starting fresh', { itemId: item.id, provider: current.workerSession?.provider });
        try { await this.deps.stop(instance.id); }
        catch (stopError) {
          this.deps.host.transition(this.deps.host.getItem(item.id), 'parked', {
            parkReason: 'worker-error', pendingInstruction: item.pendingInstruction,
            detail: `Could not stop the worker after its conversation failed to reopen: ${errorMessage(stopError)}. Its session is retained. Resume retries stopping it before starting another worker.`,
          });
          return;
        }
        current = this.deps.host.save({ ...this.deps.host.getItem(item.id), workerSession: undefined, workerInstanceId: null,
          pendingInstruction: item.pendingInstruction });
        await this.deps.spawn(current, prompt);
      }).catch((failure: unknown) => logger.error('Plan queue resume fallback failed', failure instanceof Error ? failure : undefined));
    });
  }
}

/** The worker stopped to ask something: put it to James as a question on the item. */
export function askJamesForWorker(host: Pick<PlanQueueFlowHost, 'save' | 'notifyParent' | 'getRun'>, item: PlanQueueItem, lastAssistantOutput: string | null): void {
  const text = lastAssistantOutput?.trim() || 'The worker stopped and is waiting for input.';
  const saved = host.save({
    ...item,
    question: {
      question: text.slice(0, 2000),
      options: [
        { id: 'continue', label: 'Carry on using your best judgement' },
        { id: 'park', label: 'Stop and park this item' },
      ],
    },
  });
  host.notifyParent(
    host.getRun(saved.runId),
    `Plan Queue: the worker for ${workSourceFor(saved.sourceKind).displayName(saved)} is waiting for James.\n\n${text.slice(0, 1500)}\n\n`
      + `Ask James, then call plan_queue_answer with item_id "${saved.id}" and option_id "continue" or "park". James can also answer the worker directly in its own session.`,
    [saved],
  );
}
