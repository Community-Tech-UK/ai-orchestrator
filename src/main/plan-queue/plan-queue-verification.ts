/** Machine checks, durable round memory and pinned criteria for the queue flow. */
import { cleanCheckFolder, QueueCheckProgress } from './remote/queue-check-progress';
import { PlanQueueReviewWait } from './plan-queue-spawn';
import type { DocumentReview } from './plan-queue-document-review';
import type { PlanQueueVerdict } from '@contracts/schemas/plan-queue';
import { gitExec } from '../workspace/git/git-exec';
import { branchHoldsNoChange } from './plan-queue-git';
import { changesDocumentsOnly, describeChangeScope } from './plan-queue-change-scope';
import { ChecklistTurns } from './plan-queue-checklist-turns';
import { blockingGateReceipts, NOT_RUN_RETRY_MS, notRunCause, notRunReasonOf, onlyTimedOut, type PlanQueueGateRunner, type PlanQueueGateReceipt } from './plan-queue-gate-receipts';
import { CHECK_HUNG_DETAIL, recordCheckTimeout, recordComputerFault } from './plan-queue-check-timeouts';
import { jamesAnswersNote } from './plan-queue-james-answer';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { buildGateFailurePrompt, dataBlock } from './plan-queue-prompts';
import { decideNoProgress, progressFingerprint, recordRepeatedFindingObservation, repeatedFindingIds } from './plan-queue-progress';
import { buildEarlierRoundsBlock } from './plan-queue-earlier-rounds';
import { workSourceFor } from './plan-queue-work-sources';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { PlanQueueCheckGroups, type CheckGroupFlow } from './plan-queue-check-groups';
import { deferredPassProblems } from './plan-queue-deferred-checks';
import { canStepUp } from './plan-queue-step-up';
import { directChangesForItem } from './plan-queue-direct-changes';
import { recordTiming, TIMING_REASONS } from './plan-queue-timings';
import { reviewerAdviceFor } from './plan-queue-review-advice';

/** `retryMs` holds the job back that long before the pump tries again. */
type Preparation = { kind: 'ready' } | { kind: 'wait'; detail: string; retryMs?: number }
  | { kind: 'fix'; prompt: string; detail: string } | { kind: 'park'; detail: string; reason: 'no-progress' | 'round-limit' | 'check-hung' }
  /** Out of rounds with Harness's own checks red, and the run has a stronger worker to hand the document to. */
  | { kind: 'step-up'; round: number; verdict: PlanQueueVerdict };

/** What `record` stored, with what it found wrong with the checks or the document, and whether the checks were left out on purpose. */
export interface RecordedVerdict { verdict: PlanQueueVerdict; machineProblem: string | null; checksLeftOut: boolean }

/** The event `finishVerification` records when a setup-only FAIL meets checks that were left out: the full set runs before it can land. */
export const FULL_CHECKS_OWED = 'full-checks-owed';

export class PlanQueueVerification {
  /** In-flight evidence lives until the round is recorded or its review stops. */
  private readonly receipts = new Map<string, PlanQueueGateReceipt[]>();
  /** Jobs whose checks were left out on purpose, so their reviewer's PASS is not turned into a FAIL for missing receipts. */
  private readonly checksLeftOut = new Set<string>();
  hasSavedChecks(id: string): boolean { return this.receipts.has(id) && this.checkedBases.has(id); }
  private readonly checkedBases = new Map<string, string>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly checkedDocuments = new Map<string, DocumentReview>();
  private readonly thoroughReviews = new Set<string>();
  readonly progress = new QueueCheckProgress();
  readonly groups: PlanQueueCheckGroups;
  constructor(private readonly host: PlanQueueFlowHost, private readonly gates: PlanQueueGateRunner, flow: CheckGroupFlow,
    private readonly turns = new ChecklistTurns()) {
    this.groups = new PlanQueueCheckGroups(host, gates, flow, turns);
  }

  cancel(itemId: string): void { this.groups.cancel(itemId); this.controllers.get(itemId)?.abort(); }
  /** Runs other check work for the job so that Pause and Cancel stop it the way they stop its checks. */
  async cancellable<T>(itemId: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    this.controllers.set(itemId, controller);
    try { return await work(controller.signal); }
    finally { this.controllers.delete(itemId); }
  }
  /** Called under the item lock once its review has stopped. */
  forgetResults(head: string): void { this.gates.forgetCommit(head); }
  forgetCheck(itemId: string): void {
    this.progress.forget(itemId); this.groups.forget(itemId); this.checkedBases.delete(itemId);
    this.checkedDocuments.delete(itemId); this.receipts.delete(itemId); this.checksLeftOut.delete(itemId); this.thoroughReviews.delete(itemId);
  }
  cancelAll(): void { this.groups.cancelAll(); for (const controller of this.controllers.values()) controller.abort(); }

  rememberWorkerClaim(item: PlanQueueItem, text: string): void {
    if (!text.trim()) return;
    this.host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state,
      reason: 'worker-claim', detailHead: text, round: item.round, tokens: 0 });
  }

  stepBack(item: PlanQueueItem): string {
    const repeated = repeatedFindingIds(this.host.history.listVerdicts(item.id));
    return repeated.twice.size ? '\n\nThe same finding failed twice.\nReproduce it and find the cause before another fix.\nIf the finding is wrong, explain why with file:line evidence.' : '';
  }

  async pin(item: PlanQueueItem): Promise<void> {
    if (this.host.history.getPin(item.id)) return;
    const pin = await workSourceFor(item.sourceKind).readPin(item, Date.now());
    if (!pin) throw new Error('The source document could not be read before starting work');
    this.host.history.recordPinIfAbsent(pin);
  }

  reviewInput(id: string) {
    return { receipts: this.receipts.get(id) ?? [], document: this.checkedDocuments.get(id), thorough: this.thoroughReviews.has(id) };
  }

  checkedBase(itemId: string): string {
    const base = this.checkedBases.get(itemId);
    if (!base) throw new Error('The reviewer has no prepared base commit.');
    return base;
  }

  async prepareGrouped(item: PlanQueueItem): Promise<Preparation | undefined> {
    const receipts = await this.groups.pendingReceipts(item);
    return receipts ? this.prepareChecks(item, receipts) : undefined;
  }

  prepare(item: PlanQueueItem): Promise<Preparation> { return this.prepareChecks(item, undefined); }

  /** A whole-plan job (not a close-out) whose branch adds nothing has no code for checks to run on; its reviewer still reads the plan against the base. */
  private async changedNothing(item: PlanQueueItem, run: PlanQueueRun): Promise<boolean> {
    if (run.kind !== 'plans' || item.section != null || item.closeIt || item.remote || !item.worktreePath || !run.config.baseBranch) return false;
    return branchHoldsNoChange(item.worktreePath, run.config.baseBranch);
  }

  /** Another computer checks the saved commit only, so a file left since then is saved first. The rest is named: it can't be sent. */
  private async saveLeftovers(item: PlanQueueItem): Promise<PlanQueueItem> {
    if (await cleanCheckFolder(item.worktreePath!)) return item;
    const saved = await this.host.worktrees.checkpoint(item, 'files left before the checks');
    if (await cleanCheckFolder(item.worktreePath!)) return saved;
    throw new Error(`The work folder has files that could not be saved. ${saved.planningNote ?? ''}`.trim());
  }

  private async prepareChecks(item: PlanQueueItem, grouped: PlanQueueGateReceipt[] | undefined): Promise<Preparation> {
    const previousDocument = this.checkedDocuments.get(item.id);
    this.checkedDocuments.delete(item.id);
    this.checksLeftOut.delete(item.id);
    const run = this.host.getRun(item.runId);
    const fingerprint = JSON.stringify(progressFingerprint(item.checkpointCommit, await workSourceFor(item.sourceKind).contentHash(item), item.round));
    const events = this.host.history.listEvents(item.id, 1000);
    const warned = events.some(event => event.reason === 'no-progress-warning' && event.detailHead === fingerprint);
    const progress = await decideNoProgress(this.host.history.listVerdicts(item.id), item, warned);
    if (progress.kind === 'park') return { ...progress, reason: 'no-progress' };
    if (progress.kind === 'reprompt') {
      this.host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state,
        reason: 'no-progress-warning', detailHead: fingerprint, round: item.round, tokens: 0 });
      return { kind: 'fix', prompt: progress.prompt, detail: 'Nothing changed since the last failed check.' };
    }
    const fullOwed = events.some(event => event.reason === FULL_CHECKS_OWED);
    const leaveOut = !grouped && !fullOwed && run.config.verifierGates.length > 0 && (await this.changedNothing(item, run) || await changesDocumentsOnly(item, run));
    if (leaveOut) this.checksLeftOut.add(item.id);
    if (!run.config.verifierGates.length || leaveOut) {
      this.receipts.set(item.id, []);
      this.checkedBases.set(item.id, await gitExec(['rev-parse', `refs/heads/${run.config.baseBranch}`], run.workspaceCwd));
      return { kind: 'ready' };
    }
    const controller = this.groups.controllerFor(item.id) ?? new AbortController();
    this.controllers.set(item.id, controller);
    try {
      const strict = this.host.remote?.strictPlacement() === true;
      if (!grouped && !strict && this.turns.isElsewhere(item.id)) item = await this.saveLeftovers(item);
      const head = await gitExec(['rev-parse', 'HEAD'], item.worktreePath!);
      if (grouped && (grouped.some((receipt, index) => receipt.head !== head || receipt.command !== run.config.verifierGates[index])
        || !this.groups.pendingStillIntact(item.id))) return { kind: 'wait', detail: 'The work changed while checks ran; waiting to check it again.' };
      const baseSha = grouped?.[0]?.checkGroup?.baseTip ?? await gitExec(['rev-parse', `refs/heads/${run.config.baseBranch}`], run.workspaceCwd);
      const source = workSourceFor(item.sourceKind);
      const document = strict ? await source.reviewFingerprint(item) : undefined;
      const fingerprintBefore = document && JSON.stringify(document);
      if (document && !grouped && !await cleanCheckFolder(item.worktreePath!)) {
        this.forgetCheck(item.id);
        // Tried again at once, a paused job would take the last free work folder on every pass.
        return { kind: 'wait', detail: 'The work folder has unsaved changes. Waiting for a clean copy before checks.', retryMs: NOT_RUN_RETRY_MS };
      }
      const previous = this.receipts.get(item.id);
      if (!grouped && document && document.documentSha256 && previous && !previous[0]?.checkGroup
        && previous.length === run.config.verifierGates.length && this.checkedBases.get(item.id) === baseSha
        && fingerprintBefore === JSON.stringify(previousDocument)
        && previous.every((receipt, index) => receipt.head === head && receipt.command === run.config.verifierGates[index])
        && !blockingGateReceipts(previous).length) {
        this.checkedDocuments.set(item.id, document);
        return { kind: 'ready' };
      }
      this.receipts.delete(item.id);
      const split = !grouped && this.progress.split(this.host, item, run);
      // The scheduler chose the computer. With the 80% option, processor use may have changed that since.
      const placement = strict ? this.host.remote!.checkPlacement(item, run, split ? this.progress.next(item, run) : undefined, this.turns)
        : this.turns.placement(item.id);
      if (!grouped && placement?.kind === 'wait') return { kind: 'wait', detail: placement.reason };
      if (strict && !grouped) this.turns.take(item.id, placement!);
      if (!this.host.checksAdmitted(run, placement?.kind === 'there')) return { kind: 'wait', detail: 'Checks are paused or the computer is busy.' };
      const destination = placement?.kind === 'there' ? placement.nodeName : placement?.kind === 'here' ? 'this Mac' : undefined;
      if (destination && !grouped) this.host.remote?.checking?.set(item.id, placement?.kind === 'there' ? placement.nodeName : '');
      this.host.save({ ...this.host.getItem(item.id), detail: destination && !grouped ? `Checks assigned to ${destination}.` : 'Running checks' });
      const input = { cwd: item.worktreePath!, head, commands: run.config.verifierGates,
        signal: controller.signal, baseSha, documentKey: fingerprintBefore, scope: run.workspaceCwd,
        extraEnv: placement?.kind === 'there' ? { AIO_QUEUE_CHECK_NODE: placement.nodeName } as Record<string, string>
          : placement?.kind === 'here' ? { AIO_REMOTE_CHECKS: 'off' } as Record<string, string> : undefined,
        onExecution: () => this.host.history.recordChecklistRun(item, [item.id]),
        onConfirmed: (node: string | null) => recordTiming(this.host.history, item, TIMING_REASONS.placement, {
          role: 'checks', phase: 'confirmed', where: node ? 'computer' : 'here', label: node,
          note: `${node || 'This Mac'} returned a check result.`,
        }),
        withBaseline: <T>(action: (cwd: string) => Promise<T>) => this.host.worktrees.withBaseline(run.workspaceCwd, baseSha, action) };
      const receipts = split ? await this.progress.run(this.host, this.gates, item, run, input, this.turns)
        : grouped ?? this.gates.cached(input) ?? await this.groups.run(item, run, input) ?? await this.gates.run(input);
      if (!Array.isArray(receipts)) return receipts;
      controller.signal.throwIfAborted();
      if (fingerprintBefore && !grouped && (!await cleanCheckFolder(item.worktreePath!) || fingerprintBefore !== JSON.stringify(await source.reviewFingerprint(item))
        || await gitExec(['rev-parse', `refs/heads/${run.config.baseBranch}`], run.workspaceCwd) !== baseSha)) {
        this.progress.forget(item.id);
        this.gates.forget(input);
        return { kind: 'wait', detail: 'The plan or the base branch changed during checks. Waiting to check again.' };
      }
      if (await gitExec(['rev-parse', 'HEAD'], item.worktreePath!) !== head) {
        return { kind: 'wait', detail: 'The work changed while checks ran; waiting to check it again.' };
      }
      if (document && !grouped) this.checkedDocuments.set(item.id, document);
      if (grouped) {
        const documentReview = await this.groups.confirmPending(item.id, grouped);
        if (!documentReview) return { kind: 'wait', detail: 'The work changed while checks ran; waiting to check it again.' };
        controller.signal.throwIfAborted();
        this.checkedDocuments.set(item.id, documentReview);
      }
      const notRun = notRunReasonOf(receipts);
      // Nothing ran, so nothing is known about the work: hold the job, never send it back to fix anything.
      if (notRun) {
        const cause = this.turns.isElsewhere(item.id) ? notRunCause(notRun) : null;
        if (cause === 'no-place' || cause === 'fault') this.turns.restComputerOf(item.id, cause);
        // Waiting changes nothing here, so it counts as checks that could not start, which sets the job aside if it repeats.
        if (cause === 'work' || cause === 'fault' && recordComputerFault(this.host, item, notRun)) throw new Error(notRun);
        // A full or absent computer rests instead of the job, which can go to another at once.
        return { kind: 'wait', detail: `Waiting for a test machine: ${notRun}`, ...(cause ? {} : { retryMs: NOT_RUN_RETRY_MS }) };
      }
      if (onlyTimedOut(receipts)) {
        if (recordCheckTimeout(this.host, item, receipts) >= 2) return { kind: 'park', reason: 'check-hung', detail: CHECK_HUNG_DETAIL };
        return { kind: 'wait', detail: 'The checks did not finish in time, which says nothing about the work. They will run again.' };
      }
      this.receipts.set(item.id, receipts);
      this.checkedBases.set(item.id, baseSha);
      const red = blockingGateReceipts(receipts).filter(receipt => !receipt.timedOut);
      if (!red.length) return { kind: 'ready' };
      // A worker may find the failure was not its own and change no code, so its next check must run, not repeat this one.
      this.gates.forgetCommit(head);
      const round = item.round + 1;
      const verdict: PlanQueueVerdict = { verdict: 'FAIL', findings: red.map(receipt => ({ severity: 'high', kind: 'code', confidence: 100,
        summary: `Harness's own gate run failed: ${receipt.command}`, evidence: receipt.tail })),
        gatesRun: receipts, documentComplete: false,
        needJames: [], notChecked: ['Independent review was not started because Harness checks did not pass.'] };
      await this.record(item, verdict);
      this.host.save({ ...this.host.getItem(item.id), round, verdict });
      if (round >= run.config.maxRounds) {
        return canStepUp(run, item, verdict) ? { kind: 'step-up', round, verdict }
          : { kind: 'park', reason: 'round-limit', detail: `Checks still fail after ${round} rounds: ${red[0].command}` };
      }
      // The receipt holds only the end of the output, so every failing test's name goes with it.
      return { kind: 'fix', prompt: red.map(receipt => buildGateFailurePrompt(receipt.command, receipt.tail, receipt.failingTests?.length
        ? `Failing tests:\n${dataBlock('failing_tests', receipt.failingTests.join('\n'))}` : undefined)).join('\n\n'),
        detail: 'Harness checks did not pass; the worker is fixing them.' };
    } catch (error) {
      if (controller.signal.aborted) return { kind: 'wait', detail: 'Checks were stopped.' };
      throw error;
    } finally { this.controllers.delete(item.id); this.host.remote?.checking?.delete(item.id); }
  }

  async record(item: PlanQueueItem, reported: PlanQueueVerdict): Promise<RecordedVerdict> {
    const receipts = this.receipts.get(item.id) ?? [];
    const head = item.worktreePath ? await gitExec(['rev-parse', 'HEAD'], item.worktreePath) : item.checkpointCommit;
    const configured = this.host.getRun(item.runId).config.verifierGates;
    const red = blockingGateReceipts(receipts);
    const missing = configured.length > 0 && !this.checksLeftOut.has(item.id) && (receipts.length !== configured.length || receipts.some(receipt => receipt.head !== head));
    const currentReview = await workSourceFor(item.sourceKind).reviewFingerprint(item);
    const documentHash = currentReview.documentSha256;
    const checkedHash = this.checkedDocuments.get(item.id);
    const changedDocument = !documentHash || (checkedHash !== undefined && JSON.stringify(checkedHash) !== JSON.stringify(currentReview));
    const machineProblem = changedDocument ? 'The source document changed while the checker was reviewing it.'
      : red.length || missing ? `Harness's own gate run failed: ${red[0]?.command ?? 'missing checks for the current commit'}`
      : checkedHash === undefined ? 'The checker did not record which source document it reviewed.' : null;
    // A deferred check (plans only) must be in the worker's report and written down beside the plan, or the PASS cannot stand.
    const deferredProblems = this.host.getRun(item.runId).kind === 'plans'
      ? await deferredPassProblems(reported, item.workerReport, item.sourceRef, Boolean(item.remote)) : [];
    const problems = machineProblem ? [{ severity: 'high' as const, kind: 'code' as const, confidence: 100, summary: machineProblem }] : deferredProblems;
    const validated: PlanQueueVerdict = reported.verdict === 'PASS' && problems.length
      ? { ...reported, verdict: 'FAIL', documentComplete: false, findings: [...reported.findings, ...problems] }
      : reported;
    const gatesRun = receipts.map(({ failureKeyCounts: _keys, ...receipt }) => receipt);
    const verdict = { ...validated, ...(receipts.length ? { gatesRun } : {}) };
    // A review describes the bytes the checker saw. Storing the replacement
    // document here would make that fresh input look like an unchanged failure.
    const reviewedHash = checkedHash?.documentSha256 ?? documentHash;
    this.host.history.recordVerdict({ itemId: item.id, runId: item.runId, round: item.round + 1, verdict: verdict.verdict,
      findings: verdict.findings, gatesRun: verdict.gatesRun,
      notChecked: verdict.notChecked ?? [], worktreeHead: head, documentSha256: reviewedHash, ...(checkedHash ? { documentReview: checkedHash } : {}) });
    const checksLeftOut = this.checksLeftOut.has(item.id);
    this.forgetCheck(item.id);
    recordRepeatedFindingObservation(this.host.history, item, item.round + 1);
    return { verdict, machineProblem, checksLeftOut };
  }

  async prompt(item: PlanQueueItem, run: PlanQueueRun, baseBranch: string): Promise<string> {
    const rows = this.host.history.listVerdicts(item.id);
    const last = rows.at(-1)?.worktreeHead;
    const diff = last ? await gitExec(['diff', `${last}..HEAD`, '--stat'], item.worktreePath!) : '';
    const events = this.host.history.listEvents(item.id, 1000);
    const earlier = rows.filter(row => row.verdict === 'FAIL').map(row => ({ round: row.round, findings: row.findings,
      workerClaim: events.find(event => event.reason === 'worker-claim' && event.round === row.round)?.detailHead ?? null }));
    const source = workSourceFor(item.sourceKind);
    const receipts = this.receipts.get(item.id) ?? [];
    if (this.checkedDocuments.has(item.id) && receipts[0]?.checkGroup) {
      // Selection and the read-only snapshot await after preparation. Recheck here,
      // retaining the original group source identity rather than capturing its replacement.
      if (!await this.groups.confirmPending(item.id, receipts)) {
        throw new Error('The work or source document changed before its reviewer started; it will be checked again.');
      }
    } else {
      const current = await source.reviewFingerprint(item);
      const checked = this.checkedDocuments.get(item.id);
      if (checked && this.checkedBases.has(item.id) && JSON.stringify(current) !== JSON.stringify(checked)) {
        this.forgetCheck(item.id);
        throw new PlanQueueReviewWait('The source changed. Waiting for fresh checks.');
      }
      this.checkedDocuments.set(item.id, current);
    }
    // "No code checks ran" is said only when this job's checks were left out; a documents-only job checked in a group did get receipts.
    const scope = run.kind === 'plans' ? await describeChangeScope(item.worktreePath!, item.verifiedMainCommit ?? baseBranch) : undefined;
    if (scope?.depth === 'thorough') this.thoroughReviews.add(item.id);
    else this.thoroughReviews.delete(item.id);
    return await source.checkerPrompt({ run, item, baseBranch, receipts,
      diffStat: await gitExec(['diff', '--stat', `${baseBranch}...HEAD`], item.worktreePath!),
      earlierRounds: rows.length ? buildEarlierRoundsBlock(earlier, diff) : undefined, pin: this.host.history.getPin(item.id) ?? undefined,
      directChanges: await directChangesForItem(run, item), ownsRepair: !!this.host.store.capabilities.forRepairItem(item.id),
      reviewAdvice: reviewerAdviceFor(this.host.store, run),
      ...(scope ? { changeScope: { ...scope, documentsOnly: scope.documentsOnly && this.checksLeftOut.has(item.id) } } : {}) }) + jamesAnswersNote(this.host.store.jamesAnswers.forItem(item.id));
  }
}
