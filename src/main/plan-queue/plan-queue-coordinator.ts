/**
 * PlanQueueCoordinator — works through plan or livetest documents with one
 * visibly-parented worker instance per document, a different-provider verifier
 * per round, and one squash commit per verified item.
 *
 * Deterministic by design: code decides what runs next, whether an item is
 * done and when it lands. LLMs only triage, work and judge, and report through
 * caller-checked MCP tools. See docs/plans/2026-09-18-plan-queue_spec_completed.md.
 *
 * Concurrency: worker slots per run (items holding a worktree), verification
 * slots shared by the runs in one project folder, and one landing at a time
 * (PlanQueueItemFlow).
 */
import { PlanQueueRemoteTurns, type PlanQueueRemoteDeps } from './remote/plan-queue-remote-turns';
import { getInstanceAsyncWorkRegistry } from '../instance/instance-async-work-registry';
import { randomUUID } from 'crypto';
import { preflightResumedRun, preflightRunRouting } from './plan-queue-run-preflight';
import { createPlanQueueRun } from './plan-queue-run-create';
import { createLinearRun, type LinearStartInput, type LinearStartSources } from './plan-queue-linear-run-create';
import { createSpareTimeRun, type SpareTimeRunInput, type SpareTimeRunSources } from './plan-queue-spare-time-run';
import { answeredOption, rememberJamesAnswer } from './plan-queue-triage-memory';
import { recheckReadiness } from './plan-queue-recheck-readiness';
import { getTicketRetention } from './plan-queue-ticket-retention';
import { answerTicketAsk, CONTROLS_THAT_START_WORK, refuseJamesOnlyAnswer, refuseWhileTicketAskOpen, type TicketAnswerInput } from './plan-queue-ticket-answer';
import { PlanQueueCapabilityService } from './plan-queue-capability-service';
import { parkWaitingForRepair } from './plan-queue-repair-wait';
import { capabilityAccountRulesFor, capabilityProviderExclusions, enableCapabilityRepairs, noteCapabilityControl, noteResumedCapabilityItem, retryCapabilityOrigin } from './plan-queue-capability-control';
import { EventEmitter } from 'events';
import * as os from 'os';
import {
  type PlanQueueAccountRules,
  type PlanQueueAlert,
  type PlanQueueAnswerChoice,
  type PlanQueueHealth,
  type PlanQueueControlPayload,
  type PlanQueueFolderChecklist,
  type PlanQueueItemState,
  type PlanQueueReportTriageArgs,
  type PlanQueueReportVerdictArgs,
  type PlanQueueRunDto,
  triageRecordRef,
} from '@contracts/schemas/plan-queue';
import { getLogger } from '../logging/logger';
import { describeRunVerdicts, recordAcceptedVerdictReceipt } from './plan-queue-verdict-receipts';
import { applyLiveAccountRules, liveQueueSessionsHost, type PlanQueueAccountRulesPort } from './plan-queue-account-rules-live';
import { getWorkAdmission } from '../work-admission/work-admission';
import { queueAdmission } from '../work-admission/queue-admission';
import { pumpPlanQueue } from './plan-queue-pump';
import { configForReopen, endRunsPastTheirWindow } from './plan-queue-run-window';
import { assertPlanQueueParent, authorizePlanQueueControl, authorizeSpareTimeStop, type PlanQueueControlAction } from './plan-queue-control-authority';
import { authorizeLandAnyway } from './plan-queue-land-anyway-authority';
import { getInputTurnRegistry, type InputTurnRegistry } from '../instance/input-turn-registry';
import { adoptRunParent } from './plan-queue-run-parent';
import { requestRunHandover, handoverRunParent } from './plan-queue-handover';
import { planQueueRunCanMove } from '../../shared/utils/plan-queue-run-movable';
import { PlanQueueParentMessenger } from './plan-queue-parent-messenger';
import { allWorkSources, workSourceForRun } from './plan-queue-work-sources';
import { THIS_REPOSITORY_ROOT_COMMIT } from './plan-queue-default-gates';
import { readSavedFolderChecklists } from './plan-queue-folder-checklists';
import { diffStat } from './plan-queue-git';
import {
  PlanQueueInstanceTracker,
  type PlanQueueInstanceEventSource,
  type PlanQueueTurnOutcome,
} from './plan-queue-instance-tracker';
import type { PlanQueueFlowHost, PlanQueueInstancePort, PlanQueueInterruptPort, PlanQueueRoleRecord, PlanQueueSessionTreePort } from './plan-queue-host';
import { LIVETEST_CHILD_OWNER_KEY } from './plan-queue-livetest-child';
import { guardParkedResume } from './plan-queue-parked-resume';
import { answersForPage } from './plan-queue-james-answer';
import { PlanQueueItemFlow } from './plan-queue-item-flow';
import { UNDO_DIRECT_CHANGE_REFUSAL } from './plan-queue-direct-changes';
import type { PlanQueueSetAsideDeps } from './plan-queue-set-aside';
import { PlanQueueSetAsideService } from './plan-queue-set-aside-service';
import { PlanQueueAnnouncer } from './plan-queue-announcer';
import { getPauseCoordinator } from '../pause/pause-coordinator';
import { hasPendingLandingCleanup } from './plan-queue-item-landing';
import { QueueLocalReviews, spawnQueueInstance } from './plan-queue-spawn';
import { PlanQueueRunControl, saveResumedRun } from './plan-queue-run-control';
import { buildRunSummaryMessage, runToDto, withOwnerToolNotice } from './plan-queue-messages';
import { itemStages } from './plan-queue-item-stage';
import { PlanQueueParentTracker } from './plan-queue-parent';
import { withTestMachine } from './plan-queue-test-machine';
import { PlanQueueTriage } from './plan-queue-triage';
import { PlanQueueUserClose } from './plan-queue-user-close';
import { reconcilePlanQueueWorktrees } from './plan-queue-reconciler';
import { recoverPlanQueue } from './plan-queue-recovery';
import { applyTriageRecords, PRE_START_STATES } from './plan-queue-readiness';
import type { PlanQueueRelaxation } from './plan-queue-relaxation';
import { defaultPlanQueueRoutingDeps, type PlanQueueRoutingDeps } from './plan-queue-routing';
import type { StartRunInput, StartRunResult } from './plan-queue-start.types';
import { LEFT_FOR_NOW, SET_ASIDE_AGENT_ACTOR, assertItemTransition, HARNESS_ACTOR, isHarnessActor, isTerminalItemState, itemHoldsWorktree, runCancelledDetail, skippedDetail } from './plan-queue-state';
import type { PlanQueueStore } from './plan-queue-store';
import { PlanQueueWorktreeService, type PlanQueueWorktreeCreator } from './plan-queue-worktree';
import { selectPlanQueueVerifier, type VerifierSelectInput, type VerifierSelection } from './plan-queue-verifier-select';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
const logger = getLogger('PlanQueueCoordinator');
const DEFAULT_PUMP_INTERVAL_MS = 30_000;
export type PlanQueueInstanceManagerPort = PlanQueueInstancePort & PlanQueueInterruptPort & PlanQueueSessionTreePort & Pick<PlanQueueInstanceEventSource, 'on'>;
export interface PlanQueueCoordinatorDeps extends Pick<PlanQueueSetAsideDeps, 'harnessSource'> {
  store: PlanQueueStore;
  /** Lets jobs run on other computers (plan items 3.1 to 3.5). Absent: every job runs here. */
  remote?: PlanQueueRemoteDeps;
  instances: PlanQueueInstanceManagerPort;
  worktreeCreator: PlanQueueWorktreeCreator;
  /** Tests only: skip dependency provisioning in new worktrees. */
  skipInstall?: boolean;
  selectVerifier?: (input: VerifierSelectInput) => Promise<VerifierSelection>;
  /** 1-, 5- and 15-minute load averages. */
  loadAverage?: () => number[];
  relaxation?: PlanQueueRelaxation | null;
  /** Saved routing and account lists; defaults to the settings manager. */
  routing?: PlanQueueRoutingDeps;
  /** James's account rules: changes reach running sessions; see plan-queue-account-rules-live.ts. */
  accountRules?: PlanQueueAccountRulesPort;
  folderChecklists?: () => PlanQueueFolderChecklist[]; // James's saved checklist per folder; defaults to the settings manager
  thisRepositoryRootCommit?: string; // first commit of the repository that gets the built-in checklists; tests pass a temporary repository's
  now?: () => number;
  newId?: () => string;
  /** Periodic re-check (load gate, missed events). `null` disables the timer. */
  pumpIntervalMs?: number | null;
  /** Wait until orchestrator-tools is listening before queue spawns (LT-700). */
  whenOrchestratorToolsListening?: () => Promise<void>;
  /** The live session restored from a gone parent's conversation; see plan-queue-parent.ts. */
  findRestoredSession?: (instanceId: string) => string | undefined;
  /** Which turn a person's message started (Land anyway from a session); defaults to the app's registry. */
  personTurns?: Pick<InputTurnRegistry, 'checkPersonTurn'>;
  postNote?: (parentId: string, text: string) => void; // a status line in the parent chat that starts no turn
  questionsToParent?: () => boolean; // James chose to have queue questions sent to the chat that started the run
}
interface ResolvedDeps {
  store: PlanQueueStore;
  instances: PlanQueueInstanceManagerPort;
  selectVerifier: (input: VerifierSelectInput) => Promise<VerifierSelection>;
  loadAverage: () => number[];
  relaxation: PlanQueueRelaxation | null;
  routing: PlanQueueRoutingDeps | undefined;
  accountRules: PlanQueueAccountRulesPort | undefined;
  folderChecklists: () => PlanQueueFolderChecklist[];
  thisRepositoryRootCommit: string;
  now: () => number;
  newId: () => string;
  personTurns: Pick<InputTurnRegistry, 'checkPersonTurn'>;
}


export class PlanQueueCoordinator extends EventEmitter implements PlanQueueFlowHost {
  private static instance: PlanQueueCoordinator | null = null;
  private deps: ResolvedDeps | null = null;
  private flow: PlanQueueItemFlow | null = null;
  private parentMessenger: PlanQueueParentMessenger | null = null;
  private trackerInstance: PlanQueueInstanceTracker | null = null;
  private worktreeService: PlanQueueWorktreeService | null = null;
  private remoteTurns: PlanQueueRemoteTurns | null = null;
  private parents: PlanQueueParentTracker | null = null;
  private setAsideService: PlanQueueSetAsideService | null = null;
  private readonly announcer = new PlanQueueAnnouncer({
    runEvent: (runId) => ({ runId, run: this.getRunDto(runId) }), changedProjects: () => this.setAsideService?.followUp.takeChanged() ?? [],
    emit: (event, payload) => { this.emit(event, payload); },
  });
  private readonly roles = new Map<string, PlanQueueRoleRecord>();
  private readonly answering = new Set<string>();
  private readonly localReviews = new QueueLocalReviews();
  /** Checkers whose verdict was recorded: tells a late second report from a stranger's. */
  private readonly reportedVerifiers = new Set<string>();
  private triage: PlanQueueTriage | null = null;
  private capabilityService: PlanQueueCapabilityService | null = null;
  private alerts: PlanQueueAlert[] = [];
  private pumping = false;
  private pumpAgain = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private whenOrchestratorToolsListening: () => Promise<void> = () => Promise.resolve();
  private toolsReady: Promise<void> | null = null;
  private userCloseEpoch = 0;
  private admissionCleanup: (() => void)[] = [];
  private readonly runControl = new PlanQueueRunControl();
  private accountRulesUnsubscribe: (() => void) | null = null;
  private readonly userClose = new PlanQueueUserClose(() => this.requireDeps().now());
  /** A landing turn recorded before this time ended with the previous app session. */
  private sessionStartedAt = 0;
  static getInstance(): PlanQueueCoordinator {
    if (!PlanQueueCoordinator.instance) PlanQueueCoordinator.instance = new PlanQueueCoordinator();
    return PlanQueueCoordinator.instance;
  }
  static _resetForTesting(): void {
    PlanQueueCoordinator.instance?.shutdown();
    PlanQueueCoordinator.instance = null;
  }
  initialize(deps: PlanQueueCoordinatorDeps): void {
    if (this.deps) return;
    this.deps = {
      store: deps.store,
      instances: deps.instances,
      selectVerifier: deps.selectVerifier ?? ((input) => selectPlanQueueVerifier(input)),
      loadAverage: deps.loadAverage ?? (() => os.loadavg()),
      relaxation: deps.relaxation ?? null,
      routing: deps.routing,
      accountRules: deps.accountRules,
      folderChecklists: deps.folderChecklists ?? readSavedFolderChecklists,
      thisRepositoryRootCommit: deps.thisRepositoryRootCommit ?? THIS_REPOSITORY_ROOT_COMMIT,
      now: deps.now ?? Date.now,
      newId: deps.newId ?? randomUUID,
      personTurns: deps.personTurns ?? getInputTurnRegistry(),
    };
    this.sessionStartedAt = this.deps.now();
    this.worktreeService = new PlanQueueWorktreeService({
      repoRootForItem: item => this.getRun(item.runId).workspaceCwd,
      history: deps.store.history,
      retainedWorktreePaths: () => deps.store.listItemsWithGitOwnership().flatMap(item => item.worktreePath ? [item.worktreePath] : []),
      creator: deps.worktreeCreator,
      saveItem: (item) => { this.save(item); },
      skipInstall: deps.skipInstall,
    });
    this.trackerInstance = new PlanQueueInstanceTracker(
      deps.instances as unknown as PlanQueueInstanceEventSource,
      (instanceId, outcome) => { void this.routeOutcome(instanceId, outcome); },
      getInstanceAsyncWorkRegistry(),
    );
    this.trackerInstance.attach();
    this.whenOrchestratorToolsListening = deps.whenOrchestratorToolsListening ?? (() => Promise.resolve());
    this.setAsideService = new PlanQueueSetAsideService({
      host: this, announceRun: (id) => this.announceRun(id), instances: deps.instances, now: this.deps.now, quietly: (work) => this.quietly(work), wake: () => this.announcer.wake(),
      discard: (id, actor, allowed) => this.requireFlow().discard(id, actor, allowed), harnessSource: deps.harnessSource, lastCheckOfUnfinishedRepair: (id) => this.capabilities.lastCheckOfUnfinishedRepair(id),
      defaultProvider: () => (this.requireDeps().routing ?? defaultPlanQueueRoutingDeps()).defaultProvider(), adopt: (runId, agentId) => this.control({ action: 'adopt', runId }, agentId),
      findRestoredSession: deps.findRestoredSession, isQueueInstance: (id) => this.isQueueInstance(id), checkPersonTurn: (id) => this.requireDeps().personTurns.checkPersonTurn(id),
      hasBackgroundWork: (id) => getInstanceAsyncWorkRegistry().hasInhibitor(id), mayDispatch: () => !this.tracker.isShuttingDown() && !getPauseCoordinator().isPaused(),
      resumeRepair: async (id, allowed) => {
        const item = this.getItem(id), run = this.getRun(item.runId);
        this.refuseIfNewerAttemptLanded(item);
        if (run.status === 'completed') await preflightResumedRun(run, input => this.selectVerifier(input));
        await this.resumeParked(item, 'Harness', null, () => allowed() && this.getRun(run.id).status !== 'paused' && this.getItem(id).state === 'parked' && !this.getItem(id).discardedAt);
      },
    });
    this.parentMessenger = new PlanQueueParentMessenger({
      instances: this.instances, isQueueInstance: (id) => this.isQueueInstance(id),
      getRun: (id) => this.getRun(id),
      setParent: (runId, parentInstanceId, parentHistoryThreadId) => {
        this.requireDeps().store.setRunParent(runId, parentInstanceId, parentHistoryThreadId);
        this.announceRun(runId);
      },
      listItems: (id) => this.store.listItems(id),
      postNote: deps.postNote, questionsToParent: deps.questionsToParent, ownerChanged: (run, items) => this.setAsideService?.agents.ownerChanged(run, items),
    });
    if (deps.remote) this.remoteTurns = new PlanQueueRemoteTurns(this, deps.remote, async (caller, report) => {
      for (const gap of report.capability_gaps ?? []) await this.capabilities.reportGap(caller, { item_id: report.item_id, gap });
    });
    this.flow = new PlanQueueItemFlow(this);
    this.parents = new PlanQueueParentTracker({
      instances: deps.instances,
      findRestoredSession: deps.findRestoredSession,
      // Ownership writes also tell the messenger, so questions waiting at a
      // takeover are replayed to the restored parent however it was found.
      store: {
        getRun: (id) => deps.store.getRun(id),
        listActiveRuns: () => deps.store.listActiveRuns(),
        setRunParent: (runId, parentInstanceId, parentHistoryThreadId) => {
          const changed = deps.store.getRun(runId)?.parentInstanceId !== parentInstanceId;
          deps.store.setRunParent(runId, parentInstanceId, parentHistoryThreadId);
          const run = changed ? deps.store.getRun(runId) : null;
          if (run) this.parentMessenger?.onParentChanged(run);
        },
      },
      announce: (runId) => this.announceRun(runId),
    });
    deps.instances.on('instance:event', ({ instanceId, event }) => {
      this.setAside.followUp.noteInstance(instanceId, event.kind === 'status_changed' ? event.status : undefined);
      if (event.kind === 'created' || (event.kind === 'status_changed' && event.status === 'superseded')) this.parents?.followActiveRuns();
    });
    deps.instances.on('instance:interrupt-requested', ({ instanceId, origin }) => this.setAside.followUp.noteInterrupt(instanceId, origin));
    this.triage = new PlanQueueTriage({
      instances: this.instances, tracker: this.tracker, remote: this.remote, save: item => this.save(item),
      getItem: (id) => this.getItem(id), getRun: (id) => this.getRun(id),
      selectVerifier: (input) => this.selectVerifier(input), now: () => this.requireDeps().now(),
      transition: (item, to, patch) => this.transition(item, to, patch),
      registerRole: (id, role) => this.registerRole(id, role),
      requestPump: () => this.requestPump(),
      consumeUserClose: (id) => this.consumeUserClose(id),
      liveParentId: (run) => this.requireFlow().liveParentId(run),
      retireInstance: (id) => this.requireFlow().stopInstance(id), breaker: () => this.requireFlow().breaker,
    });
    const interval = deps.pumpIntervalMs === undefined ? DEFAULT_PUMP_INTERVAL_MS : deps.pumpIntervalMs;
    this.capabilityService = new PlanQueueCapabilityService(this, {
      currentTriage: (runId: string, instanceId: string, ref: string) => this.triage?.isTriageFor(runId, instanceId) === true && this.triage.includesDocument(runId, ref),
      forgetTriage: (runId: string, itemId: string) => this.triage?.recheckItem(runId, itemId),
      accountRules: () => (this.requireDeps().routing ?? defaultPlanQueueRoutingDeps()).readAccountRules(),
      excludedProviders: () => capabilityProviderExclusions(this.requireDeps().routing),
      sourceSettled: (itemId: string) => !this.triage?.hasActiveWork(this.getItem(itemId).runId) && !this.requireFlow().hasActiveWork(itemId),
      controlRun: (runId: string, action: 'pause' | 'resume' | 'cancel') => this.control({ action, runId }, undefined, 'capability'),
      retryOrigin: (itemId: string) => retryCapabilityOrigin(this, itemId, (id, canResume) => this.requireFlow().resume(id, canResume, 'Harness'), run => this.reopen(run)),
    }, () => this.requireDeps().now());
    if (interval !== null) {
      this.timer = setInterval(() => this.requestPump(), interval);
      this.timer.unref?.();
    }
    this.accountRulesUnsubscribe = deps.accountRules?.onChanged((rules) => {
      this.applyAccountRules(rules).catch((error: unknown) => logger.warn('Plan queue account rules could not be applied to running sessions', {
        error: error instanceof Error ? error.message : String(error),
      }));
    }) ?? null;
    const admission = getWorkAdmission();
    const repump = (): void => this.requestPump();
    admission.on('admission-changed', repump);
    this.admissionCleanup.push(() => admission.off('admission-changed', repump));
    for (const [kind, state] of [['queue-job', 'working'], ['queue-check', 'verifying']] as const) {
      this.admissionCleanup.push(admission.registerCounter(kind, () => deps.store.listActiveRuns().flatMap(run => deps.store.listItems(run.id)).filter(item => state === 'working' ? itemHoldsWorktree(item.state) : item.state === state).length));
    }
    getTicketRetention().start();
    logger.info('PlanQueueCoordinator initialized');
  }
  isInitialized(): boolean { return this.deps !== null; }
  noteUserClosing(ids: readonly string[], scope: 'one' | 'all'): number {
    this.userClose.note(ids);
    if (scope === 'all') this.userCloseEpoch += 1;
    const running = scope === 'all' ? this.store.listActiveRuns().filter(run => run.status === 'running') : [];
    for (const run of running) this.saveRun({ ...run, status: 'paused' });
    return running.length;
  }
  consumeUserClose(id: string): boolean { return this.userClose.consume(id); }
  shutdown(): void {
    this.flow?.cancelChecks();
    this.remoteTurns?.shutdown();
    this.accountRulesUnsubscribe?.();
    this.accountRulesUnsubscribe = null;
    this.admissionCleanup.splice(0).forEach(cleanup => cleanup());
    this.trackerInstance?.noteAppShutdown();
    this.parentMessenger?.shutdown();
    getTicketRetention().stop();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.announcer.stop();
  }
  /** Tests only: wait for in-flight item operations, landings and scheduler passes. */
  async _whenSettledForTesting(): Promise<void> {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      await this.flow?.whenSettled();
      if (!this.pumping) break;
    }
    this.announcer.flush();
  }
  // PlanQueueFlowHost
  get instances(): PlanQueueInstancePort {
    const inner = this.requireDeps().instances;
    const ready = (this.toolsReady ??= this.whenOrchestratorToolsListening());
    return {
      createInstance: (config) => spawnQueueInstance(config, {
        ready, instances: inner, remote: this.remote, getRun: (id) => this.store.getRun(id),
        getItem: (id) => this.store.getItem(id),
        clearWorkerSession: (id) => { this.save({ ...this.getItem(id), workerSession: undefined }); },
        isShuttingDown: () => this.tracker.isShuttingDown(), userCloseEpoch: () => this.userCloseEpoch,
        isProviderExcluded: this.requireDeps().routing?.isProviderExcluded, routeUsage: this.requireDeps().routing?.routeUsage,
        readAccountRules: () => (this.requireDeps().routing ?? defaultPlanQueueRoutingDeps()).readAccountRules(),
        claimReview: (run, batch) => this.localReviews.claim(this, run, batch),
        reportVerdict: (caller, args) => this.reportVerdict(caller, args),
        reportTriage: (caller, args) => this.reportTriage(caller, args),
        ownsRole: (id, role, runId) => this.roles.get(id)?.role === role && this.roles.get(id)?.runId === runId,
        admitsRemoteReview: run => this.checksAdmitted(run, true),
      }),
      sendInput: (instanceId, message, attachments, options) => inner.sendInput(instanceId, message, attachments, options),
      terminateInstance: (id, graceful) => this.localReviews.terminate(inner, id, graceful),
      restartFreshInstance: instanceId => inner.restartFreshInstance(instanceId),
      getInstance: (instanceId) => inner.getInstance(instanceId),
      getAllInstances: () => inner.getAllInstances(),
    };
  }
  get routing() { return this.requireDeps().routing; }
  get worktrees(): PlanQueueWorktreeService { return this.require(this.worktreeService); }
  get remote(): PlanQueueRemoteTurns | undefined { return this.remoteTurns ?? undefined; }
  get tracker(): PlanQueueInstanceTracker { return this.require(this.trackerInstance); }
  get store(): PlanQueueStore { return this.requireDeps().store; }
  get capabilities(): PlanQueueCapabilityService { return this.require(this.capabilityService); }
  async authorizeCapabilityRepairs(caller: string, runId: string, repository: string): Promise<void> {
    const since = this.requireDeps().now();
    const allowed = (): string[] | undefined => { this.authorizeControl(this.getRun(runId), 'authorize-repairs', caller); return this.setAside.scope.repairableIn(caller, this.getRun(runId), since); };
    await enableCapabilityRepairs(this, runId, repository, allowed, allowed());
    this.requestPump();
  }
  get history() { return this.store.history; }
  setRunHold(runId: string, holdReason: string | null): void {
    const run = this.saveRun({ ...this.getRun(runId), holdReason });
    if (holdReason) this.notifyParent(run, `Plan Queue: ${holdReason}`);
  }
  checksAdmitted(run: PlanQueueRun, otherComputer = false, phase?: 'landing'): boolean {
    const status = this.getRun(run.id).status;
    return (status === 'running' || phase === 'landing' && status === 'completed') && !this.tracker.isShuttingDown()
      // The pump already reserved this check's slot; recheck Hold and host load.
      && getWorkAdmission().check('queue-check', { activeCount: 0, otherComputer }).allowed
      && (otherComputer || this.requireDeps().loadAverage().slice(0, 2).every(load => load <= queueAdmission(run.config, 0, 0).maxLoadAverage));
  }
  selectVerifier(input: VerifierSelectInput): Promise<VerifierSelection> {
    return this.requireDeps().selectVerifier(input);
  }
  getRun(runId: string): PlanQueueRun {
    const run = this.requireDeps().store.getRun(runId);
    if (!run) throw new Error(`Plan queue run not found: ${runId}`);
    return run;
  }
  getItem(itemId: string): PlanQueueItem {
    const item = this.requireDeps().store.getItem(itemId);
    if (!item) throw new Error(`Plan queue item not found: ${itemId}`);
    return item;
  }
  save(item: PlanQueueItem, historyDetail?: string): PlanQueueItem {
    const saved = { ...item, updatedAt: this.requireDeps().now() };
    this.requireDeps().store.upsertItem(saved, historyDetail);
    if (saved.sourceKind === 'linear') getTicketRetention().noteItem(saved);
    this.announceRun(saved.runId);
    return saved;
  }
  transition(item: PlanQueueItem, to: PlanQueueItemState, patch: Partial<PlanQueueItem> = {}, historyDetail?: string): PlanQueueItem {
    assertItemTransition(item.state, to);
    return this.save({ ...item, ...patch, state: to }, historyDetail);
  }
  registerRole(instanceId: string, record: PlanQueueRoleRecord): void { this.roles.set(instanceId, record); }
  unregisterRole(instanceId: string): void {
    this.roles.delete(instanceId);
    this.localReviews.forgetIfGone(this.requireDeps().instances, instanceId);
  }
  roleOf(instanceId: string): PlanQueueRoleRecord | undefined { return this.roles.get(instanceId); }
  /** James saved new account rules: running queue sessions take them now. */
  private async applyAccountRules(rules: PlanQueueAccountRules): Promise<void> {
    await applyLiveAccountRules(rules, liveQueueSessionsHost({
      getAllInstances: () => this.instances.getAllInstances(), getInstance: (id) => this.instances.getInstance(id),
      isQueueInstance: (id) => this.isQueueInstance(id), roleOf: (id) => this.roleOf(id),
      accountRulesFor: (id, current) => capabilityAccountRulesFor(this, id, current),
      itemFor: (id) => this.store.listActiveRuns().flatMap((run) => this.store.listItems(run.id))
        .find((item) => item.workerInstanceId === id || item.verifierInstanceId === id),
      pauseTriage: (runId) => this.triage?.pause(runId), hold: (itemId, reason, stillHeld) => this.requireFlow().hold(itemId, reason, stillHeld),
      requestPump: () => this.requestPump(), persistPreferences: this.requireDeps().accountRules?.persistPreferences,
    }));
  }
  notifyParent(run: PlanQueueRun, message: string, questions?: readonly PlanQueueItem[], modelVisible = false): void {
    this.require(this.parentMessenger).notify(run, message, questions, modelVisible);
  }
  livetestPortsInUse(exceptItemId: string): readonly number[] { return this.requireDeps().store.listLivetestPortsInUse(exceptItemId); }
  /** The run's parent session, followed across a restart; undefined while it is gone. */
  liveParentId(run: PlanQueueRun): string | undefined { return this.require(this.parents).liveParentId(run); }
  resolveRunParent(run: PlanQueueRun): string | undefined {
    return this.require(this.parentMessenger).resolve(run);
  }
  requestPump(): void {
    if (!this.deps || this.trackerInstance?.isShuttingDown()) return;
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    this.pumping = true;
    void this.pump()
      .catch((error: unknown) => logger.error('Plan queue scheduler pass failed', error instanceof Error ? error : undefined))
      .finally(() => {
        this.pumping = false;
        if (this.pumpAgain) {
          this.pumpAgain = false;
          this.requestPump();
        }
      });
  }
  // Public API (MCP tools and IPC)
  private runCreateHost() {
    return { ...this.requireDeps(), isQueueInstance: (id: string) => this.isQueueInstance(id),
      selectVerifier: (input: VerifierSelectInput) => this.selectVerifier(input), applyRelaxation: (run: PlanQueueRun) => this.applyRelaxation(run) };
  }
  private startedRun({ run, ...details }: Omit<StartRunResult, 'run'> & { run: PlanQueueRun }): StartRunResult {
    this.announceRun(run.id);
    this.requestPump();
    return { run: this.getRunDto(run.id)!, ...details };
  }
  async startRun(input: StartRunInput): Promise<StartRunResult> { return this.startedRun(await createPlanQueueRun(input, this.runCreateHost())); }
  /** A Linear run, started from the ticked tickets of a preview: by the Plan Queue page's handler, or `plan-queue-ticket-command-start.ts`. */
  async startLinearRun(input: LinearStartInput, sources: LinearStartSources): Promise<StartRunResult> { return this.startedRun(await createLinearRun(input, sources, this.runCreateHost())); }
  /** A spare-time run: one ticket, on one account, with no owning session. Only the spare-usage service calls this; no tool, command or RPC method does. */
  async startSpareTimeRun(input: SpareTimeRunInput, sources: SpareTimeRunSources): Promise<StartRunResult> { return this.startedRun(await createSpareTimeRun(input, sources, this.runCreateHost())); }
  /** Stops a spare-time run and sets its work aside, keeping the branch (the Cancel control, by the service). `reason` is Harness's own words: it is logged. */
  stopSpareTimeRun(runId: string, reason: string): Promise<void> {
    logger.info('Plan queue: the spare-time service stopped a run', { runId, reason });
    return this.control({ action: 'cancel', runId }, undefined, 'spare-time');
  }
  /** The folder a session works in, or null for an unknown session (the command-line Linear start loads that folder's list). */
  sessionFolder(instanceId: string): string | null { return this.requireDeps().instances.getInstance(instanceId)?.workingDirectory ?? null; }
  getRunDto(runId: string): PlanQueueRunDto | null {
    const run = this.requireDeps().store.getRun(runId);
    if (!run) return null;
    const items = this.requireDeps().store.listItems(run.id);
    return withOwnerToolNotice(runToDto(run, items, this.history.checksSummary(run.id), this.stagesOf(items), this.history.totalRoundsByDocument(), answersForPage(this.store, items)), this.requireDeps().instances);
  }
  listRunDtos(limit = 20): PlanQueueRunDto[] {
    const snapshots = this.requireDeps().store.listRunSnapshots(limit);
    const all = snapshots.flatMap(snapshot => snapshot.items), stages = this.stagesOf(all), rounds = this.history.totalRoundsByDocument(), answers = answersForPage(this.store, all);
    return snapshots.map(({ run, items, checks }) => withOwnerToolNotice(runToDto(run, items, checks, stages, rounds, answers), this.requireDeps().instances));
  }
  listRunEvents(runId: string, limit: number) { return this.history.listRunEvents(runId, limit); }
  listVerdictEvidence(runId: string) { return describeRunVerdicts(this.history, runId, this.store.listItems(runId)); }
  /** Steps with no session (checks, landing, waits), timed from stored history; see plan-queue-item-stage.ts. */
  private stagesOf(items: readonly PlanQueueItem[]) { return itemStages(this.history, items, this.sessionStartedAt, this.store.waits); }

  /** The "Queue health" measures for the recent window, from the stored events and verdicts. */
  getQueueHealth(): PlanQueueHealth { return withTestMachine(this.requireDeps().store.queueHealth(), Date.now()); }

  getAlerts(): PlanQueueAlert[] { return [...this.alerts]; }
  async refreshAlerts(): Promise<PlanQueueAlert[]> {
    const store = this.requireDeps().store;
    this.alerts = await reconcilePlanQueueWorktrees(store.listWorkspaceRoots(), store.listItemsWithGitOwnership());
    return this.getAlerts();
  }
  /** `git diff --shortstat` of an item's branch against its run's base branch. */
  async diffstat(itemId: string): Promise<string> {
    const item = this.getItem(itemId);
    const run = this.getRun(item.runId);
    if (!item.branchName || !run.config.baseBranch) return '';
    return diffStat(run.workspaceCwd, run.config.baseBranch, item.branchName);
  }
  get setAside(): PlanQueueSetAsideService { return this.require(this.setAsideService); }
  /** True for any instance the queue spawned (by role, or by provenance after a restart). */
  isQueueInstance(instanceId: string): boolean {
    if (this.roles.has(instanceId)) return true;
    const metadata = this.deps?.instances.getInstance(instanceId)?.metadata;
    return typeof metadata?.['planQueueRole'] === 'string' || typeof metadata?.[LIVETEST_CHILD_OWNER_KEY] === 'string';
  }
  /** @param callerInstanceId set for MCP callers, who must be the run's parent session. */
  answer(itemId: string, choice: PlanQueueAnswerChoice, callerInstanceId?: string): Promise<void> {
    return this.whileAnswering(itemId, () => this.answerOnce(itemId, choice, callerInstanceId));
  }
  /** James's answer to a question about a changed Linear ticket. Only the Plan Queue page's handler calls this (`plan-queue-ticket-answer.ts`). */
  answerTicketAsk(input: TicketAnswerInput): Promise<void> {
    return this.whileAnswering(input.itemId, () => answerTicketAsk(this, this.requireFlow(), input));
  }
  private whileAnswering(itemId: string, answer: () => Promise<void>): Promise<void> {
    if (this.answering.has(itemId)) return Promise.reject(new Error('This answer is already being applied. Wait for it to finish.'));
    this.answering.add(itemId);
    return answer().finally(() => { this.answering.delete(itemId); });
  }
  private async answerOnce(itemId: string, choice: PlanQueueAnswerChoice, callerInstanceId?: string): Promise<void> {
    const item = this.getItem(itemId);
    // Before the parent test: no session may answer a question only James can, the run's parent included.
    refuseJamesOnlyAnswer(item, callerInstanceId);
    const run = this.require(this.parents).follow(this.getRun(item.runId));
    this.resolveRunParent(run);
    assertPlanQueueParent(run, callerInstanceId);
    const right = this.setAside.scope.begin(callerInstanceId, 'answer', item), byProjectAgent = right?.limited === true;
    const { question, option } = answeredOption(item, choice);
    if (item.state === 'needs-answer') {
      if (option.id === 'resume-set-aside') {
        const previous = this.store.findLatestParkedItem(item.sourceRef, run.parentInstanceId);
        if (!previous) throw new Error('The earlier attempt is no longer set aside. Refresh this run before continuing.');
        const by = this.authorizeControl(this.getRun(previous.runId), 'resume-item', callerInstanceId, previous);
        this.refuseIfNewerAttemptLanded(previous);
        const attempt = this.setAside.scope.begin(callerInstanceId, 'resume-item', previous);
        try { await this.requireFlow().resume(previous.id, attempt?.allowed, by); attempt?.assertMoved(); } finally { attempt?.end(); }
        if (this.getItem(item.id).state !== 'needs-answer' || this.getRun(run.id).status === 'cancelled') {
          await this.requireFlow().park(previous.id, 'cancelled', 'The request to resume this work was cancelled. Resume it from Set aside when ready.');
          return;
        }
        noteResumedCapabilityItem(this, previous.runId, previous.id, null);
        this.reopen(this.getRun(previous.runId));
        this.transition(this.getItem(item.id), 'skipped', { question: null, detail: 'Resumed the earlier set-aside job.' });
        this.requestPump(); return;
      }
      rememberJamesAnswer(this.history, item, run.workspaceCwd, question.question, option, this.requireDeps().now());
      const answer = `${question.question} → ${option.label}`;
      if (option.id === 'skip') {
        this.transition(item, 'skipped', { workerSession: undefined, question: null, answer, detail: byProjectAgent ? skippedDetail(SET_ASIDE_AGENT_ACTOR) : LEFT_FOR_NOW });
      } else {
        this.transition(item, 'queued', { question: null, answer });
      }
      this.requestPump();
      return;
    }
    if (item.state === 'working' || item.state === 'fixing') {
      await this.requireFlow().answerWorker(item.id, choice, byProjectAgent, right?.allowed); right?.assertMoved();
      return;
    }
    throw new Error(`Item ${itemId} is ${item.state}; there is nothing to answer`);
  }
  async pauseRunsForGlobalPause(): Promise<string[]> {
    const ids = this.store.listActiveRuns().filter(run => run.status === 'running').map(run => run.id);
    for (const runId of ids) await this.control({ action: 'pause', runId });
    return ids;
  }
  async control(payload: PlanQueueControlPayload, callerInstanceId?: string, source: 'operator' | 'mobile' | 'capability' | 'spare-time' = 'operator', assertAllowed?: () => void): Promise<void> {
    const flow = this.requireFlow(), since = this.requireDeps().now();
    if (payload.action === 'pause-all' || payload.action === 'resume-all') {
      if (callerInstanceId) throw new Error('Only James in the Plan Queue page can control all runs');
      const status = payload.action === 'pause-all' ? 'running' : 'paused';
      await Promise.all(this.store.listActiveRuns().filter(run => run.status === status)
        .map(run => this.control({ action: status === 'running' ? 'pause' : 'resume', runId: run.id })));
      return;
    }
    if ('runId' in payload) {
      if (payload.action === 'set-routing' && this.getRun(payload.runId).config.capabilityRepairId) throw new Error('Capability repairs retain their original routing and account restrictions.');
      await this.runControl.control(payload, callerInstanceId, {
        getRun: (id) => this.require(this.parents).follow(this.getRun(id)),
        hasParkedWork: (run) => this.store.listItems(run.id).some(item => item.state === 'parked'),
        authorize: (run, action, caller) => { assertAllowed?.(); this.setAside.scope.assertRun(caller, run, action, since); const actor = source === 'spare-time' ? authorizeSpareTimeStop(run, action) : this.authorizeControl(run, action, caller); if (source === 'operator' && action !== 'resume') noteCapabilityControl(this, run.id, action, null); return source === 'capability' ? HARNESS_ACTOR : actor; },
        upsertRun: (run) => { this.setAside.scope.assertRun(callerInstanceId, run, payload.action, since); this.saveRun(run); },
        preflightRun: run => preflightRunRouting(run, input => this.selectVerifier(input)),
        resumeRun: (run, actor) => saveResumedRun(this, run, actor),
        preflightResume: run => preflightResumedRun(run, input => this.selectVerifier(input)),
        holdRun: async (run) => {
          const moving = run.status === 'running';
          if (moving) this.saveRun({ ...this.getRun(run.id), status: 'paused' });
          await Promise.all([this.triage?.pause(run.id), ...this.store.listItems(run.id).map(item => flow.hold(item.id))]);
          if (moving) this.saveRun({ ...this.getRun(run.id), status: 'running' });
        },
        parentRoute: (run) => {
          const parent = run.config.startingSessionRoute ?? this.instances.getInstance(run.parentInstanceId);
          if (!parent && payload.action === 'set-routing' && payload.routing.workers.length === 0) throw new Error('The starting session is unavailable; choose a worker provider explicitly.');
          return parent ?? {};
        },
        notifyParent: (run, message) => this.notifyParent(run, message), requestPump: () => this.requestPump(),
        cancel: (run, actor) => this.cancelRun(run, actor), routing: this.requireDeps().routing,
        requestHandover: (run, caller) => requestRunHandover(run, caller, { instances: this.instances, isQueueInstance: id => this.isQueueInstance(id) }),
        handover: (run, targetId, caller) => handoverRunParent(run, targetId, caller, {
          instances: this.instances, isQueueInstance: id => this.isQueueInstance(id),
          getRun: id => this.require(this.parents).follow(this.getRun(id)),
          hasActiveWork: id => !!this.triage?.hasActiveWork(id) || this.store.listItems(id).some(item => flow.hasActiveWork(item.id)),
          hasOwnerWork: id => planQueueRunCanMove({ status: this.getRun(id).status, items: this.store.listItems(id) }),
          setParent: (id, parentId, thread) => { this.store.setRunParent(id, parentId, thread); this.announceRun(id); },
          onParentChanged: updated => this.require(this.parentMessenger).onParentChanged(updated),
          notifyParent: (updated, message) => this.notifyParent(updated, message),
        }),
        adopt: (run, callerInstanceId) => { adoptRunParent(run, callerInstanceId, {
          instances: this.instances, isQueueInstance: (id) => this.isQueueInstance(id),
        getRun: (id) => this.getRun(id),
        setParent: (runId, parentInstanceId, parentHistoryThreadId) => {
          this.requireDeps().store.setRunParent(runId, parentInstanceId, parentHistoryThreadId);
          this.announceRun(runId);
        }, items: this.store.listItems(run.id),
        notifyParent: (adopted, message) => this.notifyParent(adopted, message),
        onParentChanged: (adopted) => this.require(this.parentMessenger).onParentChanged(adopted),
        }); },
      });
      return;
    }
    const item = this.getItem(payload.itemId);
    if (CONTROLS_THAT_START_WORK.has(payload.action)) refuseWhileTicketAskOpen(item);
    const run = this.require(this.parents).follow(this.getRun(item.runId));
    // Land anyway has its own, stricter rule; it runs first so its plain reasons win over the general refusal.
    // The Set aside agent skips the person-message rule on every run, its own included: James pressed Sort out to have it act.
    const setAsideCaller = callerInstanceId !== undefined && this.setAside.agents.folderOf(callerInstanceId) !== undefined;
    // No session, the starting one and the Set aside agent included, may take a job's version over a direct change.
    if (payload.action === 'land-anyway' && item.parkReason === 'undoes-direct-change' && callerInstanceId !== undefined) throw new Error(UNDO_DIRECT_CHANGE_REFUSAL);
    let landAnyway = payload.action === 'land-anyway' && !setAsideCaller
      ? this.authorizeLandAnyway(run, item, callerInstanceId)
      : null;
    const actor = this.authorizeControl(run, payload.action, callerInstanceId, item);
    if (payload.action === 'land-anyway' && setAsideCaller) {
      landAnyway = { by: `by ${actor}`, reference: { actor: 'set-aside', instanceId: callerInstanceId! } };
    }
    if (payload.action === 'resume-item' || payload.action === 'retry-landing') this.refuseIfNewerAttemptLanded(item);
    const checkResume = payload.action === 'resume-item' ? guardParkedResume(this, item, callerInstanceId, source === 'mobile') : undefined;
    // Resuming a job reopens its finished run: the same checks as resuming a run (step 5.3). A merge needs no new folder or install.
    if (payload.action === 'resume-item' && (run.status === 'completed' || run.status === 'cancelled')) await preflightResumedRun(run, input => this.selectVerifier(input));
    this.setAside.agents.checkRestart(callerInstanceId, payload.action, item);
    const attempt = this.setAside.scope.begin(callerInstanceId, payload.action, item, since);
    try { switch (payload.action) {
      case 'recheck-readiness':
        recheckReadiness(this, item.id, actor, { answering: this.answering.has(item.id), controllingRun: this.runControl.isControlling(run.id), triage: this.triage });
        break;
      case 'skip-item':
        if (this.answering.has(item.id)) throw new Error('This document is applying an answer. Wait for it to finish before skipping.');
        if (!PRE_START_STATES.has(item.state) || item.branchName || item.worktreePath) throw new Error(`Item is ${item.state}; only an item that has not started can be skipped`);
        this.transition(item, 'skipped', { workerSession: undefined, question: null, detail: skippedDetail(actor) });
        break;
      case 'resume-item':
        await this.resumeParked(item, actor, !setAsideCaller && !this.setAside.scope.sortsOut(callerInstanceId, item) ? null : attempt?.limited ? this.store.setAside.includedAt(item.id) : Infinity, () => (attempt?.allowed() ?? true) && checkResume!());
        attempt?.assertMoved();
        break;
      case 'land-anyway':
        // Landing can send the item back to a worker (a conflict or a failed
        // gate), which only the scheduler of an open run picks up.
        await flow.landAnyway(item.id, landAnyway!, attempt?.allowed);
        attempt?.assertMoved();
        this.reopen(this.getRun(run.id));
        noteCapabilityControl(this, run.id, payload.action, item.id);
        break;
      case 'discard-item':
        await flow.discard(item.id, actor, attempt?.allowed);
        attempt?.assertMoved();
        noteCapabilityControl(this, run.id, payload.action, item.id);
        break;
      case 'restore-discarded':
        await flow.restoreDiscarded(item.id, attempt?.allowed); attempt?.assertMoved();
        break;
      case 'retry-landing':
        await flow.retryLanding(item.id, { allowed: attempt?.allowed });
        attempt?.assertMoved();
        noteCapabilityControl(this, run.id, payload.action, item.id);
        this.reopen(this.getRun(run.id));
        break;
    } } finally { attempt?.end(); }
    this.requestPump();
  }
  private async resumeParked(item: PlanQueueItem, by: string, reopenCancelledBefore: number | null, allowed?: () => boolean): Promise<void> {
    await this.requireFlow().resume(item.id, allowed, by);
    if (this.getItem(item.id).state === 'parked') return;
    noteResumedCapabilityItem(this, item.runId, item.id, reopenCancelledBefore);
    this.reopen(this.getRun(item.runId));
  }
  private refuseIfNewerAttemptLanded(item: PlanQueueItem): void {
    if (!this.requireDeps().store.newerAttemptLanded(item)) return;
    throw new Error('A newer attempt at this document has already merged. Check this branch, then Discard it or use Merge without checks.');
  }
  assertCanPass(item: PlanQueueItem): void { this.capabilities.assertCanPass(item); }
  reportVerdict(callerInstanceId: string, args: PlanQueueReportVerdictArgs): { accepted: true; message: string } {
    const item = this.getItem(args.item_id);
    if (item.state !== 'verifying' || item.verifierInstanceId !== callerInstanceId) {
      throw new Error(this.reportedVerifiers.has(callerInstanceId)
        ? "This round's verdict was already recorded and the round is closed."
        : 'Only the verifier currently assigned to this item may report its verdict');
    }
    if (this.reportedVerifiers.has(callerInstanceId)) throw new Error("This round's verdict was already recorded and the round is closed.");
    if (args.verdict === 'PASS') this.assertCanPass(item);
    this.requireFlow().recordVerdict(item, callerInstanceId, {
      verdict: args.verdict,
      findings: args.findings,
      gatesRun: args.gates_run,
      documentComplete: args.document_complete,
      needJames: args.need_james, deferredChecks: args.deferred_checks, criteriaTotal: args.criteria_total,
      notChecked: args.not_checked,
      ...(args.stale_plan_text?.length ? { stalePlanText: args.stale_plan_text } : {}),
    });
    this.reportedVerifiers.add(callerInstanceId);
    recordAcceptedVerdictReceipt(this.history, item, callerInstanceId, args);
    return { accepted: true, message: 'Verdict recorded. End your turn now; the coordinator acts on it when you stop.' };
  }
  reportTriage(callerInstanceId: string, args: PlanQueueReportTriageArgs): { applied: number; unmatched: string[] } {
    const run = this.getRun(args.run_id);
    if (!this.triage?.isTriageFor(run.id, callerInstanceId)) {
      throw new Error('Only the triage agent for this run may report triage');
    }
    if (args.records.some((record) => !this.triage?.includesDocument(run.id, workSourceForRun(run).resolveRef(run, triageRecordRef(record))))) {
      throw new Error('Triage may report only documents in its current batch');
    }
    const result = applyTriageRecords(this, run, args);
    this.requestPump();
    return result;
  }
  // Boot recovery
  /** Boot recovery; see plan-queue-recovery.ts. */
  async recover(): Promise<void> {
    for (const source of allWorkSources()) await source.recoverInterruptedMerges(this.store);
    for (const run of this.store.listActiveRuns()) await workSourceForRun(run).reconcileWaiting(this, run);
    await recoverPlanQueue(this, this.requireFlow());
    for (const run of this.store.listActiveRuns()) for (const item of this.store.listItems(run.id)) if (item.remote?.awaySince && item.heldAt) this.requireFlow().watchAway(item.id);
    this.setAside.followUp.recover();
    this.requestPump();
  }
  // Scheduler
  private async pump(): Promise<void> {
    void this.remoteTurns?.retryRemovals();
    await this.capabilities.reconcile();
    await endRunsPastTheirWindow({ listActiveRuns: () => this.store.listActiveRuns(), listItems: id => this.store.listItems(id), getItem: id => this.getItem(id), getRun: id => this.getRun(id), now: () => this.requireDeps().now(), cancelRun: (run, actor) => this.cancelRun(run, actor), discard: (id, actor) => this.requireFlow().discard(id, actor), stillWanted: id => this.capabilities.lastCheckOfUnfinishedRepair(id) || this.store.setAside.followed(id) });
    await pumpPlanQueue({
      store: this.store, flow: this.requireFlow(), triage: this.triage, remote: this.remote,
      getRun: id => this.getRun(id), getItem: id => this.getItem(id),
      transition: (item, to, patch) => this.transition(item, to, patch),
      notifyParent: (run, message, questions) => this.notifyParent(run, message, questions),
      resolveRunParent: run => this.resolveRunParent(run),
      loadAverage: () => this.requireDeps().loadAverage(), followParent: run => this.require(this.parents).follow(run),
      isShuttingDown: () => this.tracker.isShuttingDown(), isControlling: id => this.runControl.isControlling(id),
      finishRun: (run, status) => this.finishRun(run, status), logItemError: (item, error) => this.logItemError(item, error),
      announceRun: runId => this.announceRun(runId), queueFolderLimit: () => this.worktrees.queueFolderLimit(),
    });
    this.setAside.followUp.reconcile(this.requireDeps().now());
  }
  private async routeOutcome(instanceId: string, outcome: PlanQueueTurnOutcome): Promise<void> {
    const role = this.roles.get(instanceId);
    if (!role) return;
    try {
      if (role.role !== 'triage' && outcome.kind === 'turn-complete' && this.capabilities.waitingForRepair(role.itemId)) { await parkWaitingForRepair(this.requireFlow(), this.capabilities, role, instanceId, outcome); this.requestPump(); return; }
      if (role.role === 'worker') await this.requireFlow().onWorkerOutcome(instanceId, outcome);
      else if (role.role === 'verifier') await this.requireFlow().onVerifierOutcome(instanceId, outcome);
      else this.triage?.onOutcome(instanceId, role.runId, outcome);
    } catch (error) {
      logger.error('Plan queue: handling an instance outcome failed', error instanceof Error ? error : undefined, {
        instanceId,
        role: role.role,
        outcome: outcome.kind,
      });
    }
  }
  // Runs
  private async cancelRun(run: PlanQueueRun, actor: string): Promise<void> {
    const flow = this.requireFlow();
    const detail = runCancelledDetail(actor);
    // Stop the scheduler first: parking below awaits, and a pump in between
    // must not start the next queued item.
    this.saveRun({ ...run, status: run.status === 'running' ? 'paused' : run.status, config: { ...run.config, cancelledByHarness: isHarnessActor(actor) || undefined } });
    await this.triage?.pause(run.id);
    for (const { id } of this.requireDeps().store.listItems(run.id)) {
      const item = this.getItem(id);
      if (hasPendingLandingCleanup(item)) await flow.hold(item.id);
      // A job Harness follows for James and cuts off itself stays set aside, where it can still be resumed.
      if (PRE_START_STATES.has(item.state) && !item.branchName && !item.worktreePath && !(isHarnessActor(actor) && this.store.setAside.followed(id))) {
        this.transition(item, 'skipped', { workerSession: undefined, question: null, heldAt: null, detail });
      } else if (!isTerminalItemState(item.state)) {
        await flow.park(item.id, 'cancelled', detail);
      }
      // Resuming one of its jobs reopens the run, and the others must still count as stopped then.
      if (!isHarnessActor(actor) && this.getItem(id).state === 'parked') this.history.noteStop(item, detail);
    }
    this.finishRun(this.getRun(run.id), 'cancelled');
  }
  private finishRun(run: PlanQueueRun, status: 'completed' | 'cancelled'): void {
    if (run.status === 'completed' || run.status === 'cancelled') return;
    if (this.triage && !this.triage.finish(run.id)) return;
    const ended = this.releaseRelaxation({ ...run, status, endedAt: this.requireDeps().now() });
    this.saveRun(ended);
    this.notifyParent(ended, buildRunSummaryMessage(ended, this.requireDeps().store.listItems(run.id), this.history.checksSummary(run.id)), undefined, true);
    this.parentMessenger?.clear(run.id);
    logger.info('Plan queue run ended', { runId: run.id, status });
  }
  /** A resumed item re-opens a finished run so the scheduler picks it up (a passed end time is dropped: configForReopen). */
  private reopen(run: PlanQueueRun): void {
    if (run.status === 'completed' || run.status === 'cancelled') {
      const reopened = this.saveRun({ ...run, config: configForReopen(run, this.requireDeps().now()), status: 'running', endedAt: null, holdReason: null });
      if (reopened.config.relaxSettings) this.applyRelaxation(reopened);
    }
  }
  private saveRun(run: PlanQueueRun): PlanQueueRun {
    this.requireDeps().store.upsertRun(run);
    if (run.kind === 'tickets' && run.status === 'cancelled') getTicketRetention().noteRunCancelled(run.id);
    this.announceRun(run.id);
    return run;
  }
  /**
   * Snapshot, persist, then apply this run's relaxed settings.
   *
   * Exactly one active run holds the snapshot of the true originals. A run that
   * starts while another relaxed run is active shares the settings already in
   * force rather than snapshotting them (its snapshot would record the relaxed
   * values as "originals"); `releaseRelaxation` hands the snapshot over when
   * the holder ends first.
   */
  applyRelaxation(run: PlanQueueRun): void {
    const relaxation = this.requireDeps().relaxation;
    if (!relaxation || run.relaxation) return;
    if (this.relaxationHolder(run.id)) return;
    const snapshot = relaxation.plan();
    // Persist the snapshot BEFORE writing any setting, so a crash in between
    // still leaves the originals recoverable on the next boot.
    this.saveRun({ ...run, relaxation: snapshot });
    relaxation.apply(snapshot);
  }
  /**
   * A run with relaxed settings is ending: if another active run still wants
   * them, hand it the snapshot and leave the settings in force; otherwise
   * restore them.
   */
  private releaseRelaxation(run: PlanQueueRun): PlanQueueRun {
    if (!run.relaxation) return run;
    const heir = this.requireDeps().store.listActiveRuns()
      .find((other) => other.id !== run.id && other.config.relaxSettings);
    if (!heir) return this.restoreRelaxation(run);
    this.saveRun({ ...heir, relaxation: run.relaxation });
    return this.saveRun({ ...run, relaxation: null });
  }
  private relaxationHolder(exceptRunId: string): PlanQueueRun | undefined {
    return this.requireDeps().store.listActiveRuns()
      .find((other) => other.id !== exceptRunId && other.relaxation !== null);
  }
  /** Put back this run's relaxed settings and clear its snapshot (run end, and every boot). */
  restoreRelaxation(run: PlanQueueRun): PlanQueueRun {
    const relaxation = this.requireDeps().relaxation;
    if (!run.relaxation) return run;
    if (relaxation) relaxation.restore(run.relaxation);
    return this.saveRun({ ...run, relaxation: null });
  }
  // Helpers
  private authorizeControl(run: PlanQueueRun, action: PlanQueueControlAction, caller: string | undefined, item?: PlanQueueItem): string {
    this.resolveRunParent(run);
    return authorizePlanQueueControl(run, action, caller, this.callerLookup(item));
  }
  private callerLookup(item?: PlanQueueItem) {
    return {
      instanceExists: (id: string) => {
        const instance = this.instances.getInstance(id);
        return instance !== undefined && instance.status !== 'superseded';
      },
      isQueueInstance: (id: string) => this.isQueueInstance(id),
      sortsSetAside: (id: string, action: PlanQueueControlAction) => this.setAside.agents.folderOf(id) !== undefined || (action !== 'land-anyway' && item !== undefined && this.setAside.scope.sortsOut(id, item)),
    };
  }
  private authorizeLandAnyway(run: PlanQueueRun, item: PlanQueueItem, caller: string | undefined) {
    this.resolveRunParent(run);
    return authorizeLandAnyway(run, item, caller, {
      ...this.callerLookup(),
      checkPersonTurn: (id) => this.requireDeps().personTurns.checkPersonTurn(id),
      lastParkedAt: (itemId) => this.store.history.lastParkedAt(itemId),
    });
  }
  private logItemError(item: PlanQueueItem, error: unknown): void {
    logger.error('Plan queue item step failed', error instanceof Error ? error : undefined, { itemId: item.id });
  }

  announceRun(runId: string): void {
    this.setAsideService?.followUp.noteRun(runId);
    this.announcer.run(runId);
  }

  quietly<T>(work: () => Promise<T>): Promise<T> { return this.announcer.quietly(work); }

  private requireDeps(): ResolvedDeps { return this.require(this.deps); }

  private requireFlow(): PlanQueueItemFlow { return this.require(this.flow); }

  private require<T>(value: T | null): T {
    if (value === null) throw new Error('PlanQueueCoordinator has not been initialized');
    return value;
  }
}
export function getPlanQueueCoordinator(): PlanQueueCoordinator {
  return PlanQueueCoordinator.getInstance();
}
