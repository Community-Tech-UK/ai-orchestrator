import { PlanQueueSpawnRoutingChanged } from './plan-queue-checker-routing';
import { workSourceFor } from './plan-queue-work-sources';
import { PlanQueueSpawnRunPaused } from './plan-queue-run-hold';
import { PlanQueueSpawnStoppedByUser } from './plan-queue-user-close';
import { PlanQueueReviewWait, PlanQueueSpawnOutOfUsage, USAGE_RECHECK_MS } from './plan-queue-spawn';
/** Batched, bounded readiness investigation. Failed starts do not spend a document's attempts. */
import type { InstanceProvider } from '../../shared/types/instance.types';
import { getLogger } from '../logging/logger';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueTurnOutcome } from './plan-queue-instance-tracker';
import { buildTriagePrompt } from './plan-queue-prompts';
import { excludedProvidersForRun, PlanQueueProviderNotAllowed, providersRefusedUnderOwner } from './plan-queue-linear-providers';
import { readPlanHeader } from './plan-queue-plan-extract';
import type { PlanQueueRunBreaker } from './plan-queue-run-breaker';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import type { VerifierChoice } from './plan-queue-verifier-select';

const logger = getLogger('PlanQueueTriage');
export const TRIAGE_BATCH_SIZE = 8;
const MAX_ATTEMPTS = 2;
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000];
type TriageHost = Pick<PlanQueueFlowHost,
  'remote' | 'instances' | 'transition' | 'registerRole' | 'tracker' | 'requestPump' | 'getItem' | 'getRun' | 'selectVerifier' | 'consumeUserClose'> & {
  liveParentId(run: PlanQueueRun): string | undefined;
  retireInstance(instanceId: string): void | Promise<void>;
  save?(item: PlanQueueItem): PlanQueueItem;
  now(): number;
  breaker(): Pick<PlanQueueRunBreaker, 'note' | 'succeeded'>;
};
interface Attempt {
  runId: string;
  attempts: number;
  /** Sessions that finished without answering. Only these count against a document. */
  unanswered: number;
  /** Provider and model of the first attempt; a retry checks with a different one. */
  provider: string;
  model: string | null;
  causes: string[];
}
interface Session {
  instanceId: string | null;
  itemIds: string[];
  provider: string;
  model: string | null;
}

export class PlanQueueTriage {
  private readonly triageByRun = new Map<string, Session>();
  private readonly attempts = new Map<string, Attempt>();
  private readonly spawnFailures = new Map<string, { count: number; notBefore: number }>();
  private readonly reviewWaits = new Map<string, { runId: string; until: number }>();
  private readonly pendingSpawns = new Map<string, Promise<void>>();
  private readonly pendingStops = new Map<string, Set<string>>();
  private readonly pendingRetirements = new Map<string, Promise<void>>();

  constructor(private readonly host: TriageHost) {}

  maybeStart(run: PlanQueueRun, items: readonly PlanQueueItem[]): void {
    if (this.host.tracker.isShuttingDown() || run.status !== 'running' || this.triageByRun.has(run.id) || this.pendingSpawns.has(run.id) || this.pendingStops.has(run.id)) return;
    if ((this.spawnFailures.get(run.id)?.notBefore ?? 0) > this.host.now()) return;
    const now = this.host.now();
    const undecided = items.filter(item => item.state === 'discovered' && (this.reviewWaits.get(item.id)?.until ?? 0) <= now).sort((a, b) => a.createdAt - b.createdAt);
    if (!undecided.length) return;
    // A batch that ended without answering could be one bad document, so each is then asked about alone.
    const alone = undecided.find((item) => (this.attempts.get(item.id)?.unanswered ?? 0) >= MAX_ATTEMPTS)
      ?? (this.reviewWaits.has(undecided[0].id) ? undecided[0] : undefined);
    const firstAttempt = this.attempts.get((alone ?? undecided[0]).id);
    // Keep retries with the same first provider together so every second attempt is diverse.
    const local = (item: PlanQueueItem) => this.host.remote?.mayReview(item, run);
    const batch = alone ? [alone] : undecided.filter((item) => {
      if (this.reviewWaits.has(item.id) || local(item) !== local(undecided[0])) return false;
      const attempt = this.attempts.get(item.id);
      return firstAttempt ? attempt?.provider === firstAttempt.provider : !attempt;
    }).slice(0, TRIAGE_BATCH_SIZE);
    const session: Session = { instanceId: null, itemIds: batch.map((item) => item.id), provider: run.workerProvider ?? '', model: null };
    this.triageByRun.set(run.id, session);
    const spawning = this.spawn(run, session, firstAttempt).catch((error: unknown) => {
      if ((error instanceof PlanQueueSpawnRunPaused || error instanceof PlanQueueSpawnStoppedByUser) && error.instanceId) this.rememberStop(run.id, error.instanceId);
      if (this.triageByRun.get(run.id) !== session) {
        // A hold awaits this operation. Its late termination failure must reach
        // that control, while the retained ID remains available for retry.
        if (this.pendingStops.has(run.id)) {
          throw (error instanceof PlanQueueSpawnRunPaused || error instanceof PlanQueueSpawnStoppedByUser)
            && error.cause instanceof Error ? error.cause : error;
        }
        return;
      }
      this.triageByRun.delete(run.id);
      if (this.host.tracker.isShuttingDown() || error instanceof PlanQueueSpawnStoppedByUser || error instanceof PlanQueueSpawnRunPaused) return;
      if (error instanceof PlanQueueReviewWait) {
        this.defer(run.id, session);
        return;
      }
      if (error instanceof PlanQueueProviderNotAllowed) {
        // No session started: set the documents aside for James with the refusal, and count no failed try.
        for (const id of session.itemIds) this.setAsideForJames(id, error.message);
        this.host.requestPump();
        return;
      }
      if (error instanceof PlanQueueSpawnOutOfUsage) {
        // A wait, not a failed try: it never counts toward parking the documents.
        this.spawnFailures.set(run.id, { count: this.spawnFailures.get(run.id)?.count ?? 0, notBefore: this.host.now() + USAGE_RECHECK_MS });
        logger.info('Plan queue: triage waits for usage', { runId: run.id, reason: error.message });
        this.host.requestPump();
        return;
      }
      const message = errorMessage(error).slice(0, 1500);
      this.backOff(run.id, message);
      logger.warn('Plan queue: triage failed to start', { runId: run.id, error: message });
      this.host.requestPump();
    });
    this.pendingSpawns.set(run.id, spawning);
    const settled = () => {
      if (this.pendingSpawns.get(run.id) === spawning) this.pendingSpawns.delete(run.id);
      this.host.requestPump();
    };
    // Attach both handlers immediately: holds can await rejection without an
    // unhandled background rejection when lifecycle invalidation had no caller.
    void spawning.then(settled, (error: unknown) => {
      settled();
      logger.warn('Plan queue: stopping an in-flight triage failed', { runId: run.id, error: errorMessage(error) });
    });
  }

  private async spawn(run: PlanQueueRun, session: Session, attempt?: Attempt): Promise<void> {
    for (;;) {
      try {
        await this.spawnWithCurrentRoute(this.host.getRun(run.id), session, attempt);
        return;
      } catch (error) {
        // Readiness can yield after selection. Refresh a refused stale choice
        // within this batch, without charging an attempt or failed-start backoff.
        if (!(error instanceof PlanQueueSpawnRoutingChanged)) throw error;
      }
    }
  }

  private async spawnWithCurrentRoute(run: PlanQueueRun, session: Session, attempt?: Attempt): Promise<void> {
    let choice: VerifierChoice | undefined;
    if (attempt) {
      // Selection yields to CLI detection. Recheck the route before spawning so
      // a change during that await cannot start a checker from the old list.
      for (;;) {
        run = this.host.getRun(run.id);
        if (this.triageByRun.get(run.id) !== session || this.host.tracker.isShuttingDown() || run.status !== 'running') return;
        const routingKey = JSON.stringify(run.config.routing);
        // The triage session starts under the run's owner, so a Linear run session owner rules out the same providers.
        const excludedProviders = [...new Set([...(excludedProvidersForRun(run) ?? []), ...providersRefusedUnderOwner(this.host, run)])];
        try {
          const selected = await this.host.selectVerifier({ workerProvider: attempt.provider,
            workerModel: attempt.model, workingDirectory: run.workspaceCwd,
            choices: run.config.routing?.verifiers,
            choicesOverrideLicence: run.config.routing?.checkersChosenBy === 'saved',
            ...(excludedProviders.length > 0 ? { excludedProviders } : {}),
            ...(run.config.capabilityRepairAccountRules ? { accountRules: run.config.capabilityRepairAccountRules } : {}) });
          choice = selected.ok ? selected.choice : undefined;
        } catch (error) {
          logger.warn('Plan queue: retry provider unavailable', { runId: run.id, error: errorMessage(error) });
          choice = undefined;
        }
        const current = this.host.getRun(run.id);
        if (JSON.stringify(current.config.routing) === routingKey) break;
      }
    }
    // Triage judges readiness from each plan's first 40 lines rather than reading every document whole.
    const documents = session.itemIds.map((id) => this.host.getItem(id).sourceRef);
    const headers = documents.map((documentPath) => ({ path: documentPath, header: readPlanHeader(documentPath) }));
    if (this.triageByRun.get(run.id) !== session || this.host.tracker.isShuttingDown()) return;
    session.provider = choice?.provider ?? run.workerProvider ?? '';
    const initialPrompt = buildTriagePrompt(run.id, documents, headers);
    const instance = await this.host.instances.createInstance({
      displayName: 'Queue triage', isRenamed: true, parentId: this.host.liveParentId(run), workingDirectory: run.workspaceCwd,
      initialPrompt,
      ...(this.host.remote?.strictPlacement()
        ? { queueInput: { role: 'triage' as const, ids: [...session.itemIds] } } : {}),
      ...(session.provider ? { provider: session.provider as InstanceProvider } : {}),
      ...(choice ? { ...(choice.modelOverride ? { modelOverride: choice.modelOverride } : {}),
        reasoningEffort: choice.reasoningEffort,
        ...(choice.copilotProfileId ? { copilotAccountProfileId: choice.copilotProfileId } : {}),
        ...(choice.accountProfileIds?.length ? { allowedAccountProfileIds: [...choice.accountProfileIds] } : {}) }
        : run.workerModel ? { modelOverride: run.workerModel } : {}),
      yoloMode: true, metadata: { planQueueLargeDocument: session.itemIds.some((id) => workSourceFor(this.host.getItem(id).sourceKind).isLarge(this.host.getItem(id))), planQueueRunId: run.id, planQueueRole: 'triage', ...(choice ? { planQueueTriageRetry: true, planQueueRouting: JSON.stringify(run.config.routing) } : {}) },
    });
    if (this.triageByRun.get(run.id) !== session || this.host.tracker.isShuttingDown()
      || this.host.getRun(run.id).status !== 'running') {
      this.rememberStop(run.id, instance.id);
      await this.stopPending(run.id);
      return;
    }
    session.instanceId = instance.id;
    const live = this.host.instances.getInstance(instance.id);
    session.provider = live?.provider ?? (session.provider || 'unknown provider');
    session.model = live?.currentModel ?? null;
    this.host.registerRole(instance.id, { role: 'triage', runId: run.id });
    if (instance.queueReadOnly) {
      session.provider = instance.queueProvider ?? session.provider;
      session.model = instance.queueModel ?? null;
      void instance.queueReadOnly().then(
        () => this.onOutcome(instance.id, run.id, { kind: 'turn-complete', lastAssistantOutput: null }),
        () => {
          if (this.triageByRun.get(run.id) !== session) return;
          this.triageByRun.delete(run.id);
          this.defer(run.id, session);
          this.retire(run.id, instance.id);
        },
      ).catch(() => logger.warn('Could not finish remote triage', { runId: run.id }));
    } else this.host.tracker.track(instance.id, initialPrompt);
  }

  private defer(runId: string, session: Session): void {
    // A new pump follows every settlement. Do not loop immediately on an unavailable computer.
    const until = this.host.now() + 30_000;
    for (const id of session.itemIds) {
      const item = this.host.getItem(id);
      const detail = 'Waiting for a computer to check whether this document is ready.';
      if (item.state !== 'discovered') continue;
      this.reviewWaits.set(id, { runId, until });
      if (!item.detail) this.host.save?.({ ...item, detail });
    }
  }

  isTriageFor(runId: string, instanceId: string): boolean {
    return this.triageByRun.get(runId)?.instanceId === instanceId;
  }

  includesDocument(runId: string, sourceRef: string): boolean {
    return this.triageByRun.get(runId)?.itemIds.some((id) => this.host.getItem(id).sourceRef === sourceRef) ?? false;
  }

  /** Rechecking is a fresh investigation; an old batch may no longer report this item. */
  recheckItem(runId: string, itemId: string): void {
    this.attempts.delete(itemId);
    this.reviewWaits.delete(itemId);
    const session = this.triageByRun.get(runId);
    if (!session) return;
    session.itemIds = session.itemIds.filter(id => id !== itemId);
    if (session.itemIds.length === 0) {
      this.triageByRun.delete(runId);
      // Keep the existing retirement ownership until termination is confirmed.
      // Pending stops (or an in-flight spawn) prevent a replacement from overlapping it.
      if (session.instanceId) this.retire(runId, session.instanceId);
    }
  }

  onOutcome(instanceId: string, runId: string, outcome: PlanQueueTurnOutcome): void {
    const session = this.triageByRun.get(runId);
    if (!session || session.instanceId !== instanceId) return;
    // Clear ownership before retiring: retirement can synchronously emit removal.
    this.triageByRun.delete(runId);
    if (this.host.consumeUserClose?.(instanceId)) {
      this.retire(runId, instanceId);
      this.host.requestPump();
      return;
    }
    // A failed session or a usage limit says nothing about the documents. They try another provider, but it never counts against them.
    const stoppedByHarness = outcome.kind === 'stopped-by-harness';
    const cause = outcome.kind === 'failed' ? `its session failed: ${outcome.reason.slice(0, 1500)}`
      : outcome.kind === 'provider-limit' ? "the provider's usage limit was reached"
        : outcome.kind === 'stopped-by-harness' ? outcome.notice.replace(/\.$/, '') : null;
    const answered = session.itemIds.some(id => this.host.getItem(id).state !== 'discovered');
    // A deliberate Harness stop is not the provider's fault, so it neither backs off nor counts towards a hold. It is parked below.
    if (!stoppedByHarness) {
      // The first retry goes straight away, because it goes to a different provider.
      if (cause) this.backOff(runId, cause, 1);
      else if (answered) { this.spawnFailures.delete(runId); this.host.breaker().succeeded(runId, null); }
      // A whole batch with no answer looks like the provider, not the documents, so it counts towards a hold too.
      else this.backOff(runId, 'it ended without answering', 1);
    }
    for (const id of session.itemIds) {
      this.reviewWaits.delete(id);
      if (this.host.getItem(id).state !== 'discovered') { this.attempts.delete(id); continue; }
      const attempt = this.attempts.get(id) ?? { runId, attempts: 0, unanswered: 0, provider: session.provider, model: session.model, causes: [] };
      attempt.attempts += 1;
      if (!cause) attempt.unanswered += 1;
      attempt.causes.push(`${cause ?? 'it ended without answering'} (${providerLabel(session.provider)})`);
      this.attempts.set(id, attempt);
      const held = Boolean(this.host.getRun(runId).holdReason);
      // A deliberate Harness stop is never retried: another attempt would spend the same tokens again.
      if (stoppedByHarness) this.park(id, attempt.causes.join(', then '), true);
      else if (!held && (attempt.unanswered > MAX_ATTEMPTS || (attempt.unanswered === MAX_ATTEMPTS && session.itemIds.length === 1))) this.park(id, attempt.causes.join(', then '));
    }
    this.retire(runId, instanceId);
    this.host.requestPump();
  }

  /** Invalidate ownership first, so late spawns/outcomes cannot spend an attempt. */
  async pause(runId: string): Promise<void> {
    const session = this.triageByRun.get(runId);
    this.triageByRun.delete(runId);
    this.spawnFailures.delete(runId);
    if (session?.instanceId) this.rememberStop(runId, session.instanceId);
    await this.pendingSpawns.get(runId);
    await this.pendingRetirements.get(runId);
    await this.stopPending(runId);
  }

  isStopping(runId: string): boolean { return this.pendingStops.has(runId); }

  /** Includes spawn and teardown gaps where no live instance has been assigned yet. */
  hasActiveWork(runId: string): boolean {
    return this.triageByRun.has(runId) || this.pendingSpawns.has(runId)
      || this.pendingStops.has(runId) || this.pendingRetirements.has(runId);
  }

  private rememberStop(runId: string, instanceId: string): void {
    const pending = this.pendingStops.get(runId) ?? new Set<string>();
    pending.add(instanceId);
    this.pendingStops.set(runId, pending);
  }

  private async stopPending(runId: string): Promise<void> {
    const pending = this.pendingStops.get(runId);
    if (!pending) return;
    for (const id of pending) {
      await this.host.retireInstance(id);
      pending.delete(id);
    }
    if (this.pendingStops.get(runId) === pending && pending.size === 0) this.pendingStops.delete(runId);
  }

  /** Start cleanup without blocking the pump; terminal status waits for all ownership to clear. */
  finish(runId: string): boolean {
    const session = this.triageByRun.get(runId);
    this.triageByRun.delete(runId);
    if (session?.instanceId) this.retire(runId, session.instanceId);
    if (this.pendingSpawns.has(runId) || this.pendingStops.has(runId)) return false;
    this.spawnFailures.delete(runId);
    for (const [id, wait] of this.reviewWaits) if (wait.runId === runId) this.reviewWaits.delete(id);
    for (const [id, attempt] of this.attempts) if (attempt.runId === runId) this.attempts.delete(id);
    return true;
  }

  private retire(runId: string, instanceId: string): void {
    // Outcome cleanup remains owned after the active batch has been invalidated.
    this.rememberStop(runId, instanceId);
    const retiring = this.stopPending(runId);
    this.pendingRetirements.set(runId, retiring);
    const settled = () => {
      if (this.pendingRetirements.get(runId) === retiring) this.pendingRetirements.delete(runId);
      this.host.requestPump();
    };
    void retiring.then(settled, (error: unknown) => {
      settled();
      logger.warn('Plan queue: stopping triage failed', { instanceId, error: errorMessage(error) });
    });
  }

  /** Waits longer each time, and tells the breaker, which holds the run if this keeps happening. */
  private backOff(runId: string, message: string, freeRetries = 0): void {
    const count = (this.spawnFailures.get(runId)?.count ?? 0) + 1;
    const waitMs = count <= freeRetries ? 0 : BACKOFF_MS[Math.min(count - freeRetries, BACKOFF_MS.length) - 1];
    this.spawnFailures.set(runId, { count, notBefore: this.host.now() + waitMs });
    this.host.breaker().note(runId, null, message);
  }

  private setAsideForJames(id: string, detail: string): void {
    const item = this.host.getItem(id);
    if (item.state !== 'discovered' || !['running', 'paused'].includes(this.host.getRun(item.runId).status)) return;
    this.host.transition(item, 'parked', { parkReason: 'needs-james', question: null, detail });
    this.attempts.delete(id);
  }

  private park(id: string, cause: string, stoppedByHarness = false): void {
    const item = this.host.getItem(id);
    if (item.state !== 'discovered' || !['running', 'paused'].includes(this.host.getRun(item.runId).status)) return;
    const reason = cause.replace(/\.$/, '');
    this.host.transition(item, 'parked', { parkReason: stoppedByHarness ? 'stopped-by-harness' : 'triage-failed', question: null,
      detail: stoppedByHarness ? `${reason}. Resume starts work on it without the check.`
        : `Harness couldn't check whether this document is ready to work on: ${reason}. Resume starts work on it without the check.` });
    this.attempts.delete(id);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function providerLabel(provider: string): string {
  return provider ? provider[0].toUpperCase() + provider.slice(1) : 'Unknown provider';
}
