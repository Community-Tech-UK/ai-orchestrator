/** Remote turns reserve a computer, send and prepare the folder, then collect the worker's report
 * and changes. A saved checkpoint can wait for a new placement without occupying a worker place. */
import { workerRun, type rankedQueueWorker } from './queue-job-worker-choice';
import { loadavg } from 'node:os';
import { queueAdmission } from '../../work-admission/queue-admission';
import { queueActivity, recordQueuePlacement } from './queue-activity';
import { accountsOn, confirmAccount, nodesFor, refusedThere } from './queue-job-sign-ins';
import { portableLive } from './queue-live';
import { QueueProjectProbes } from './queue-project-probes';
import { QueueCopyRecovery } from './queue-copy-recovery';
import { independentReader, needsLocalPlanReview, readOnlyComputer, type ReadOnlyDestination, type ReadOnlyRole } from './queue-read-only-placement';
import { getWorkAdmission } from '../../work-admission/work-admission';
import { bothBusy, QueueCheckPlacement, type pairedTestMachines } from './queue-check-placement';
import type { CheckPlacement, CheckRoom } from '../plan-queue-checklist-turns';
import { QueueWorkScope } from './queue-work-scope';
import { copyAfterWait, MERGE_COPY_WAIT, QueuePlacementPreview, QueueWorkerPlaces, safelyReturned, waitingForMergeCopy } from './queue-worker-places';
import type { QueueProcessorSample } from '../../remote-node/queue-processor-samples';
import { randomUUID } from 'node:crypto';
import type { InstanceCreateConfig } from '../../../shared/types/instance.types';
import { PlanQueueReportReadyArgsSchema, type PlanQueueReportReadyArgs, type PlanQueueRouteChoice } from '@contracts/schemas/plan-queue';
import { getLogger } from '../../logging/logger';
import { gitText } from './queue-job-git';
import { unresolvedMergeFiles } from '../plan-queue-git';
import { QueueJobLinkError } from './queue-job-link';
import type { RemoteQueueJobs } from './queue-job-remote';
import type { RemoteJobPrompt } from '../plan-queue-report-prompts';
import type { PlanQueueFlowHost } from '../plan-queue-host';
import { TIMING_REASONS, recordTiming } from '../plan-queue-timings';
import { recordWorkerReport } from '../plan-queue-worker-report';
import type { PlanQueueItem, PlanQueueRemoteJob, PlanQueueRun } from '../plan-queue.types';
import { placeJob, type Placement, type QueueJobNodeView } from './plan-queue-remote-placement';
import { isRemoteJobTool, type QueueJobAccount } from './plan-queue-remote-account';
import { AWAY_CHECK_MS, AWAY_LIMIT_MS, AwayWatch, PendingRemovals } from './plan-queue-remote-away';
import type { QueueJobComputerSource } from '../../../shared/types/plan-queue-computers.types';
import { RemoteDefectReservationRequestSchema, reserveRemoteDefectIdentifiers } from './remote-defect-reservation';

export class QueuePlacementWait extends Error {}
const logger = getLogger('PlanQueueRemoteTurns');

export interface PlanQueueRemoteDeps {
  jobs: Pick<RemoteQueueJobs, 'projectKey' | 'send' | 'prepare' | 'collect' | 'matchesCheckpoint' | 'readReport' | 'deleteLeftOut' | 'remove' | 'forget' | 'internetReachable'> & Partial<Pick<RemoteQueueJobs, 'queueReadOnly'>>;
  readOnlyProfile?: (route: InstanceCreateConfig, run: PlanQueueRun) => string | null;
  computers: () => QueueJobComputerSource;
  nodes: QueueJobNodeView;
  /** The Computers page's switch for this Mac as a backup (`readUseThisMac`). Read at each decision, so a change applies at once. */
  useThisMac: () => boolean;
  protectedOwner?: (run: PlanQueueRun) => boolean;
  loadPair?: () => [string, string] | null;
  processor?: (id: string) => QueueProcessorSample | undefined;
  sessions?: (id: string) => number;
  testMachines?: typeof pairedTestMachines;
  /** Whether the test machines may take the queue's own checks (`readQueueChecksElsewhere`). */
  queueChecksElsewhere?: () => boolean;
  revision?: (repoRoot: string, branch: string) => Promise<string | null>;
  rankedWorker?: (run: PlanQueueRun) => ReturnType<typeof rankedQueueWorker>;
  wake?: () => void;
  /** The Computers page's project check: sends the project to the computer, runs its checks there and saves the result placement reads. */
  checkProject: (nodeId: string, repoRoot: string, baseBranch: string) => Promise<void>;
  /** The account of each worker choice the job's next worker could take (`queueJobAccounts`); empty when the run leaves the tool open. */
  jobAccounts: (item: PlanQueueItem, run: PlanQueueRun, jobFolder?: string) => QueueJobAccount[];
  newTurnId?: () => string;
  /** Where jobs still to be removed from a computer are kept, so a restart doesn't forget them. Memory only when absent. */
  removalsFile?: string;
  now?: () => number;
  awayLimitMs?: number;
  awayCheckMs?: number;
}

/** A collect the computer refused, or that this Mac refused to apply. The job parks with this text; its work stays there. */
export class RemoteCollectRefused extends Error {
  /** The worker's reason, or `folder-moved` / `nothing-sent` for this Mac's own refusals. */
  constructor(message: string, readonly reason: string) { super(message); this.name = 'RemoteCollectRefused'; }
}

/** The computer has no copy of the job (it was reinstalled or cleaned): the job carries on here, which is not a fault. */
export const hasNoCopy = (error: unknown): boolean => error instanceof RemoteCollectRefused && (error.reason === 'no-copy' || error.reason === 'not-prepared');

/** Where a job's folders are on its computer for the turn now running. */
export type RemoteTurnPaths = Omit<RemoteJobPrompt, 'repoRoot'>;

export interface SavedRound { item: PlanQueueItem; hold: string | null }

export class PlanQueueRemoteTurns {
  private readonly paths = new Map<string, { folders: RemoteTurnPaths; unstarted: string | null }>();
  private readonly reservationTurns = new Map<string, string>();
  /** Why the last report file of a job's turn could not be used, for the reminder that follows (item id to reason). */
  private readonly reportProblems = new Map<string, string>();
  private readonly removing = new Set<string>();
  private readonly mergeHere = new Set<string>();
  private readonly reserved = new Map<string, string>();
  private readonly ranked = new Map<string, PlanQueueRouteChoice>();
  private readonly revisions = new Map<string, string | null>();
  private readonly lastStart = new Map<string, { id: string; at: number }>();
  private readonly scope: QueueWorkScope;
  private readonly checks: QueueCheckPlacement;
  private readonly removals: PendingRemovals;
  /** Placement decisions go one at a time, so two jobs started together cannot both take a computer's last place. */
  private placing: Promise<unknown> = Promise.resolve();
  private readonly probes: QueueProjectProbes;
  private readonly recovery: QueueCopyRecovery;
  private readonly readOnly = new Map<string, { node: string; at: number }>();
  private readonly watch: AwayWatch;
  constructor(private readonly host: Pick<PlanQueueFlowHost, 'getItem' | 'save' | 'getRun' | 'store' | 'history' | 'transition'>, private readonly deps: PlanQueueRemoteDeps,
    private readonly captureCapabilities: (caller: string, report: PlanQueueReportReadyArgs) => Promise<void>) {
    this.probes = new QueueProjectProbes(deps);
    this.recovery = new QueueCopyRecovery(host, deps);
    this.scope = new QueueWorkScope(host.history, host.store, deps.protectedOwner);
    this.checks = new QueueCheckPlacement(deps, this.scope);
    this.removals = new PendingRemovals(deps.removalsFile);
    this.watch = new AwayWatch(deps.awayCheckMs ?? AWAY_CHECK_MS);
  }

  places(items = this.host.store.listActiveRuns().flatMap(run => this.host.store.listItems(run.id))): QueueWorkerPlaces {
    const places = new QueueWorkerPlaces(items, this.reserved);
    for (const [id, { node, at }] of this.readOnly) places.add(id, node, (this.deps.processor?.(node)?.at ?? at) <= at);
    return places;
  }

  jobsOn(nodeId: string, excluding?: string): number { return this.places().jobs(nodeId, excluding); }
  isConnectionRepair(item: PlanQueueItem, run: PlanQueueRun): boolean {
    try { return this.scope.forJob(item, run) === 'link'; }
    catch { return false; } // Placement still checks the restriction and waits if it cannot be read.
  }

  strictPlacement(): boolean {
    try { return !!this.deps.loadPair?.(); }
    catch { return true; }
  }

  async refreshProject(run: PlanQueueRun): Promise<void> {
    if (!this.strictPlacement() || !this.deps.revision || !run.config.baseBranch) return;
    const root = run.workspaceCwd;
    try {
      if (this.deps.rankedWorker && (run.config.routing?.workers.length ?? 0) > 1) {
        const chosen = await this.deps.rankedWorker(run);
        if (chosen) this.ranked.set(run.id, chosen); else this.ranked.delete(run.id);
      }
      const revision = await this.deps.revision(root, run.config.baseBranch);
      this.revisions.set(run.id, revision);
    } catch {
      this.ranked.delete(run.id);
      this.revisions.delete(run.id);
    }
  }

  learnProject(run: PlanQueueRun): Promise<void> { return this.checks.learnProject(run); }

  /** `turns` is given when the checklist is about to start, so a computer with no room for it is passed over. */
  checkPlacement(item: PlanQueueItem, run: PlanQueueRun, commands = run.config.verifierGates, turns?: CheckRoom): CheckPlacement {
    return this.checks.choose(item, run, commands, this.strictPlacement(), turns);
  }

  mayReview(item: PlanQueueItem, run: PlanQueueRun): boolean {
    try {
      if (!this.deps.loadPair?.()) return true;
      const scope = this.scope.forJob(item, run);
      return scope !== 'unclear' && (scope !== 'portable' || needsLocalPlanReview(item, run) || bothBusy(this.deps));
    } catch { return false; }
  }

  finishLive(id: string, instanceId: string): void {
    const current = this.host.getItem(id);
    if (current.workerInstanceId === instanceId || !current.workerInstanceId && current.state !== 'preparing') this.reserved.delete(id);
  }

  isLiveReservation(id: string): boolean {
    return this.reserved.has(id) && this.host.getRun(this.host.getItem(id).runId).kind === 'livetests';
  }

  private readOnlyCandidate(item: PlanQueueItem, run: PlanQueueRun, role: ReadOnlyRole, places: QueueWorkerPlaces, route?: InstanceCreateConfig, profiles?: ReadonlySet<string>) {
    return readOnlyComputer(this.deps, run, item, role, places, (node, at) => this.justStarted(item.id, node, at), this.revisions.get(run.id), route, profiles);
  }

  mayStartReview(item: PlanQueueItem, run: PlanQueueRun, places = this.places()): boolean {
    if (this.mayReview(item, run)) return true;
    try {
      if (this.scope.forJob(item, run) !== 'portable') return false;
      const role = item.state === 'discovered' ? 'triage' : 'review';
      this.placementFor(item, run, places); // Refresh stale project checks for waiting reviews too.
      return !!this.readOnlyCandidate(item, run, role, places);
    } catch { return false; }
  }

  readOnlyDestination(items: PlanQueueItem[], run: PlanQueueRun, route: InstanceCreateConfig, role: ReadOnlyRole): ReadOnlyDestination {
    const wait = { kind: 'wait' as const, reason: 'Waiting for an approved computer with a free session and the required sign-in.' };
    const item = items[0];
    if (!item) return wait;
    if (!this.strictPlacement()) return { kind: 'here' };
    if (needsLocalPlanReview(item, run) && (role !== 'review' || !independentReader(route))) return wait;
    if (role !== 'live' && items.every(candidate => this.mayReview(candidate, run))) return { kind: 'here' };
    const routing = JSON.stringify(run.config.routing);
    const choose = () => {
      const current = this.host.getRun(run.id);
      if (JSON.stringify(current.config.routing) !== routing || !this.strictPlacement()) return;
      for (const original of items) {
        const fresh = this.host.getItem(original.id);
        if (fresh.runId !== run.id || fresh.round !== original.round || this.scope.forJob(fresh, current) !== 'portable'
          || role === 'live' && !portableLive(fresh)) return;
      }
      return this.readOnlyCandidate(item, current, role, this.places(), route);
    };
    try {
      const chosen = choose();
      if (!chosen || role === 'live' && chosen.nodeId !== this.reserved.get(item.id)) return wait;
      const key = role === 'live' ? item.id : role + ':' + item.id;
      let used = false;
      return { kind: 'there', ...chosen, send: async (input, binding) => {
        const now = choose();
        if (used || this.readOnly.has(key) || !now || now.nodeId !== chosen.nodeId || now.nodeName !== chosen.nodeName
          || now.profileId !== chosen.profileId || !this.deps.jobs.queueReadOnly) throw new QueuePlacementWait(wait.reason);
        used = true;
        this.readOnly.set(key, { node: now.nodeId, at: this.deps.processor?.(now.nodeId)?.at ?? Infinity });
        this.takeReading(item, now.nodeId);
        recordQueuePlacement(this.host.history, this.deps, item, { kind: 'there', computer: now }, role, 'chosen');
        try {
          const answer = await this.deps.jobs.queueReadOnly({ nodeId: now.nodeId, profileId: now.profileId, input, role, binding,
            ...(route.modelOverride ? { model: route.modelOverride } : {}) });
          recordQueuePlacement(this.host.history, this.deps, item, { kind: 'there', computer: now }, role, 'confirmed');
          return answer;
        } finally { this.readOnly.delete(key); this.deps.wake?.(); }
      } };
    } catch { return wait; }
  }

  private takeReading(item: PlanQueueItem, nodeId: string): void {
    const sample = this.deps.processor?.(nodeId);
    if (sample) this.lastStart.set(nodeId, { id: item.id, at: sample.at });
  }

  private justStarted(id: string, node: string, at: number): boolean {
    const previous = this.lastStart.get(node);
    return previous?.at === at && (previous.id !== id || !this.reserved.has(id));
  }

  private accounts(item: PlanQueueItem, run: PlanQueueRun, folder?: string): QueueJobAccount[] {
    const selected = this.strictPlacement() && this.deps.rankedWorker ? workerRun(item, run, this.ranked.get(run.id)) : run;
    return this.deps.jobAccounts(item, selected, folder);
  }

  /** The prompt's view of the current turn's folders, or undefined for a job that runs here. */
  promptFor(item: Pick<PlanQueueItem, 'id'>, repoRoot: string): RemoteJobPrompt | undefined {
    const paths = this.paths.get(item.id)?.folders;
    const reportProblem = this.reportProblems.get(item.id);
    return paths ? { ...paths, repoRoot, ...(reportProblem ? { reportProblem } : {}) } : undefined;
  }

  /** Pin the approved computer, folder and account. */
  spawnConfig(item: Pick<PlanQueueItem, 'id'>, provider: string | undefined): Partial<InstanceCreateConfig> | undefined {
    const current = this.host.getItem(item.id);
    const remote = current.remote;
    const paths = this.paths.get(item.id)?.folders;
    if (!remote || !paths) {
      if (remote) throw new Error('The job folder on the other computer is not ready.');
      return undefined;
    }
    const accounts = accountsOn(this.deps.nodes, remote.nodeId, this.accounts(current, this.host.getRun(current.runId), paths.jobFolder));
    const refusal = refusedThere(this.deps.nodes, remote, accounts);
    if (refusal) throw new Error(refusal);
    // A tool with one sign-in has nothing to hold in place, and naming its account would stop the next round from
    // reopening the conversation (`continuableWorkerSession` matches one saved without an account).
    const [only] = accounts;
    const pin = accounts.length === 1 && only?.pooled ? only.profileId : null;
    return {
      ...(pin ? { accountProfileId: pin } : {}),
      forceNodeId: remote.nodeId, workingDirectory: paths.jobFolder,
      ...(provider === 'opencode' ? { additionalDirectories: [paths.planningFolder, paths.reportFile.replace(/[\\/][^\\/]*$/, '')] } : {}),
    };
  }

  /** Last synchronous guard after routing, usage and ticket checks. */
  beforeLaunch(item: PlanQueueItem, route: InstanceCreateConfig): void {
    const prepared = this.paths.get(item.id);
    const target = route.forceNodeId;
    const strict = this.strictPlacement();
    if (!strict && (!target || !route.accountProfileId)) {
      if (prepared) prepared.unstarted = null;
      return;
    }
    this.assertDestination(item, target);
    if (!target) return;
    if (!item.remote || item.remote.nodeId !== target || !item.remote.turnId || item.remote.launchPending
      || !route.provider || !isRemoteJobTool(route.provider)) throw new QueuePlacementWait('Waiting for a confirmed worker and folder.');
    const accounts = this.accounts(item, this.host.getRun(item.runId), route.workingDirectory);
    if (!confirmAccount(this.deps.nodes, target, accounts, route)) throw new QueuePlacementWait('Waiting for an approved account on the selected computer.');
    if (strict) this.host.save({ ...item, remote: { ...item.remote, launchPending: true } });
    if (prepared) prepared.unstarted = null;
  }

  /** Only the location resolver can prove that creation stopped before contacting the worker. */
  refusedStart(item: PlanQueueItem): void {
    const current = this.host.getItem(item.id), remote = current.remote;
    if (!remote?.launchPending || remote.turnId !== item.remote?.turnId || remote.instanceId) return;
    this.reserved.delete(item.id);
    this.host.save({ ...current, remote: { ...remote, turnId: null, launchPending: false, returned: true } });
  }

  noteSession(item: Pick<PlanQueueItem, 'id'>, instanceId: string, sessionId?: string): void {
    const current = this.host.getItem(item.id);
    if (current.remote) {
      this.takeReading(current, current.remote.nodeId);
      this.host.save({ ...current, remote: { ...current.remote, instanceId, sessionId: sessionId ?? null, launchPending: false } });
    }
    this.reserved.delete(item.id);
  }

  internetReachable(remote: PlanQueueRemoteJob): Promise<boolean | null> { return this.deps.jobs.internetReachable(remote); }

  private placementFor(item: PlanQueueItem, run: PlanQueueRun, places = this.places(), probe = true, preview = new QueuePlacementPreview()): Placement {
    try {
      const pair = this.deps.loadPair?.();
      if (item.remote?.launchPending) return { kind: 'wait', reason: 'Waiting for confirmation that the previous worker stopped. Its copy has been kept.' };
      if (this.removing.has(item.id)) return { kind: 'wait', reason: 'Waiting for the previous copy to be removed.' };
      const scope = this.scope.forJob(item, run);
      if (scope === 'unclear') return { kind: 'wait', reason: 'Waiting for a clear work scope. Check the plan and the files this step changes.' };
      if (scope !== 'portable') {
        if (item.remote && !safelyReturned(item)) return { kind: 'wait', reason: 'Waiting for the saved copy to be recovered before this job can run on this Mac.' };
        if (pair && places.localBusy(item.id)) return { kind: 'wait', reason: 'Waiting for the current job on this Mac to finish.' };
        const reason = scope === 'link' ? 'This job changes the connection to another computer.'
          : scope === 'protected' ? 'This job needs the ticket permissions on this Mac.' : pair ? 'This run is kept on this Mac.' : null;
        return { kind: 'here', reason };
      }
      const all = (preview.computers ??= this.deps.computers().list());
      const projectKey = this.deps.jobs.projectKey(run.workspaceCwd);
      const live = pair && run.kind === 'livetests' && this.checks.isHarness(run.workspaceCwd) && portableLive(item);
      const mayLeave = run.kind === 'plans' || live;
      const revision = this.revisions.get(run.id);
      if (pair && mayLeave && this.deps.revision && !revision) return { kind: 'wait', reason: 'Waiting for the current project revision.' };
      const computers = pair && revision ? all.map(c => {
        const check = c.projects[projectKey];
        return check?.revision === revision && this.deps.nodes.capabilities(c.nodeId)?.queueProjectCheck === 2
          ? c : { ...c, projects: {} };
      }) : item.remote && !pair ? all.filter(c => c.nodeId === item.remote!.nodeId) : all;
      const folder = this.paths.get(item.id)?.folders.jobFolder;
      const accounts = mayLeave && computers.some(computer => computer.takesJobs) ? preview.accounts(item, folder, () => this.accounts(item, run, folder)) : [];
      if (pair && mayLeave && !accounts.length) return { kind: 'wait', reason: 'Waiting for a worker with an approved account.' };
      const tools = [...new Set(accounts.map(account => account.provider))];
      const workerProvider = accounts.length ? tools.find(tool => !isRemoteJobTool(tool)) ?? (tools.length === 1 ? tools[0]! : null) : run.workerProvider;
      const liveComputer = live && this.readOnlyCandidate(item, run, 'live', places, undefined,
        new Set(accounts.flatMap(a => a.provider === 'claude' && a.profileId ? [a.profileId] : [])));
      const balance = { sample: (node: string) => this.deps.processor?.(node), started: (node: string, at: number) => this.justStarted(item.id, node, at) };
      const placement = placeJob({ run: { ...run, workerProvider }, item, computers, nodes: nodesFor(this.deps.nodes, accounts),
        jobsOn: node => places.jobs(node, item.id), projectKey, useThisMac: pair ? false : this.deps.useThisMac(),
        sessions: node => (this.deps.sessions?.(node) ?? Infinity) + places.pending(node, item.id),
        balance: { ...balance, reserved: this.reserved.get(item.id) },
        load: pair ? { pair, ...balance,
          localBusy: places.localBusy(item.id), retained: safelyReturned(item) ? undefined : item.remote?.nodeId,
          requiresCoordinator: mayLeave && (!live || liveComputer) ? undefined : 'This live check needs the test controls on this Mac',
        } : undefined });
      if (probe && mayLeave && (!pair || getWorkAdmission().check('queue-job', { otherComputer: true, activeCount: 0 }).allowed)) this.probes.checkProjectWhereMissing(computers.filter(c => !pair || pair.includes(c.nodeId)
        && (!this.deps.revision || this.deps.nodes.capabilities(c.nodeId)?.queueProjectCheck === 2)), run.workspaceCwd, projectKey, run.config.baseBranch ?? 'HEAD', revision);
      if (live && liveComputer && placement.kind === 'there') {
        return { kind: 'there', computer: liveComputer };
      }
      return placement;
    } catch {
      return { kind: 'wait', reason: 'Waiting for computer settings. Check the saved choices in Settings, Computers.' };
    }
  }

  projectChecksSettled(): Promise<void> { return this.probes.projectChecksSettled(); }
  /** Predict the next start without consuming a place. A disconnected writer retains ownership. */
  computerPlacement(item: PlanQueueItem, run: PlanQueueRun, places?: QueueWorkerPlaces): { kind: 'there' | 'here' } | { kind: 'wait'; reason: string } {
    if (this.recovery.waiting(item, run)) return { kind: 'wait', reason: 'Waiting for the previous computer to confirm that all changes are saved here.' };
    if (item.remote?.awaySince && this.watch.isWatching(item.id)) return { kind: 'wait',
      reason: this.isAway(item) ? `${item.remote.label} went away; waiting for it` : 'Waiting for the previous worker to stop and return its work.' };
    if (waitingForMergeCopy(item, (this.deps.now ?? Date.now)())) return { kind: 'wait', reason: MERGE_COPY_WAIT };
    if (item.remote && item.remote.turnId && !safelyReturned(item) && !this.strictPlacement()) {
      if (!this.isAway(item)) return { kind: 'there' };
      // Held for its computer while the away check runs: a start here would find it away, hold it again and restart that check,
      // so the ten minutes would never end. Once the check is gone (an app restart) one start sets it up again.
      return this.watch.isWatching(item.id) ? { kind: 'wait', reason: `${item.remote.label} went away; waiting for it` } : { kind: 'here' };
    }
    const placement = this.placementFor(item, run, places, true, places?.previewFor(run));
    if (placement.kind === 'wait' && item.detail !== placement.reason) recordQueuePlacement(this.host.history, this.deps, item, placement, 'worker', 'chosen');
    return placement.kind === 'wait' ? placement : { kind: placement.kind };
  }
  /** Count starts while the scheduler is still preparing their folders. */
  reservePlace(item: PlanQueueItem, run: PlanQueueRun, places?: QueueWorkerPlaces): void {
    places?.clearPreview();
    this.reserved.delete(item.id);
    const placement = this.placementFor(item, run, places, false);
    if (placement.kind === 'there') {
      const node = placement.computer.nodeId;
      this.reserved.set(item.id, node);
      places?.add(item.id, node, true);
      this.takeReading(item, node);
    } else if (placement.kind === 'here') {
      if (item.remote) this.reserved.set(item.id, ''); // local preparation with a retained remote copy
      places?.local.add(item.id);
    }
  }

  readonly checking = new Map<string, string>();
  activity() {
    const items = this.host.store.listActiveRuns().flatMap(run => this.host.store.listItems(run.id));
    return queueActivity(this.deps, items, this.reserved, this.readOnly, this.checking);
  }

  waitForComputer(item: PlanQueueItem, reason: string): PlanQueueItem {
    const current = this.host.getItem(item.id);
    if (current.remote?.turnId && current.remote.turnId !== item.remote?.turnId) return current;
    const remote = copyAfterWait(current, this.paths.get(item.id)?.unstarted);
    this.reserved.delete(item.id);
    this.paths.delete(item.id);
    recordQueuePlacement(this.host.history, this.deps, item, { kind: 'wait', reason }, 'worker', 'chosen');
    return this.host.transition(current, 'queued', { detail: reason, workerInstanceId: null, remote });
  }

  /** Recheck under the placement lock, including a retained copy starting another turn. */
  async arrange(item: PlanQueueItem, run: PlanQueueRun): Promise<PlanQueueItem> {
    if (!item.worktreePath || !item.branchName) return item;
    this.mergeHere.delete(item.id);
    if (item.remote?.launchPending) return this.waitForComputer(item, 'Waiting for confirmation that the previous worker stopped. Its copy has been kept.');
    if ((await unresolvedMergeFiles(item.worktreePath))?.length) {
      if (item.remote && !safelyReturned(item)) return this.waitForComputer(item, MERGE_COPY_WAIT);
      this.mergeHere.add(item.id);
      this.reserved.delete(item.id);
      return this.keepRoundHere(item, run);
    }
    if (this.strictPlacement()) await this.refreshProject(run);
    const current = await this.serially(async () => {
      let fresh = this.host.getItem(item.id);
      const placement = this.placementFor(fresh, run);
      if (placement.kind === 'wait') return this.waitForComputer(fresh, placement.reason);
      if (fresh.remote && !this.strictPlacement() && placement.kind === 'here' && !run.config.keepOnThisMac
        && this.scope.forJob(fresh, run) === 'portable' && this.deps.useThisMac() && safelyReturned(fresh)) {
        return this.fallBackHere(fresh, placement.reason ?? 'this computer can no longer run the job');
      }
      if (fresh.remote && (placement.kind !== 'there' || placement.computer.nodeId !== fresh.remote.nodeId)) {
        if (!safelyReturned(fresh)) return this.waitForComputer(fresh, 'Waiting for the computer holding this job to have room again.');
        // The checkpoint is authoritative. Never resume a provider session in another checkout.
        this.removals.add({ nodeId: fresh.remote.nodeId, label: fresh.remote.label, repoRoot: run.workspaceCwd,
          item: { id: fresh.id, sourceRef: fresh.sourceRef, branchName: fresh.remote.branch } });
        this.paths.delete(fresh.id);
        fresh = this.host.save({ ...fresh, remote: null, workerSession: undefined });
      }
      recordQueuePlacement(this.host.history, this.deps, fresh, placement, 'worker', 'chosen');
      if (placement.kind === 'here') { this.reserved.delete(item.id); return fresh; }
      const { nodeId, label } = placement.computer;
      this.reserved.set(fresh.id, nodeId);
      this.takeReading(fresh, nodeId);
      if (run.kind === 'livetests') return fresh;
      this.removals.delete(fresh.id, nodeId);
      const remote = fresh.remote ?? { nodeId, label, branch: item.branchName!, lastExchangedCommit: null,
        turnStartCommit: null, turnId: null, instanceId: null };
      return this.host.save({ ...fresh, remote: { ...remote, returned: false } });
    });
    if (!current.remote || current.state === 'queued') return current;
    try { return await this.send(current, run, true); }
    catch (error) {
      this.paths.delete(current.id);
      if (this.strictPlacement() || error instanceof QueuePlacementWait) {
        // No create was attempted. A failed preparation cannot have a writer.
        this.host.save({ ...this.host.getItem(current.id), remote: { ...current.remote, returned: true } });
        return this.waitForComputer(current, 'Waiting for the other computer to prepare this job. Its copy has been kept.');
      }
      return this.fallBackHere(current, `could not send the job to ${current.remote.label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  assertDestination(item: PlanQueueItem, target?: string): void {
    const run = this.host.getRun(item.runId);
    if (!this.strictPlacement()) {
      if (target && (run.status !== 'running' || this.scope.forJob(item, run) !== 'portable'
        || !this.deps.computers().list().some(c => c.nodeId === target && c.takesJobs && !c.paused))) {
        throw new QueuePlacementWait('Waiting for an approved computer before sending this job.');
      }
      return;
    }
    if (!target && this.isLiveReservation(item.id)) target = this.reserved.get(item.id);
    const decision = getWorkAdmission().check('queue-job', { activeCount: 0, otherComputer: !!target });
    if (!target && loadavg().slice(0, 2).some(load => load > queueAdmission(run.config, 0, 0).maxLoadAverage)) {
      throw new QueuePlacementWait('Waiting for this Mac to be less busy.');
    }
    if (!decision.allowed || run.status !== 'running') throw new QueuePlacementWait('Waiting for the queue to allow new work.');
    const places = this.places();
    if (!target && this.mergeHere.has(item.id) && !places.localBusy(item.id)) return;
    const placement = this.placementFor(item, run, places, false);
    if (placement.kind === 'wait' || (placement.kind === 'there' ? placement.computer.nodeId : undefined) !== target) {
      throw new QueuePlacementWait(placement.kind === 'wait' ? placement.reason : 'Waiting for a new computer choice before starting this job.');
    }
    if (target) this.takeReading(item, target);
  }

  private serially<T>(work: () => Promise<T>): Promise<T> {
    const result = this.placing.then(work, work);
    this.placing = result.catch(() => undefined);
    return result;
  }

  /** The merge here must be resolved in this folder, so this round runs here; the next one can go out again once it is saved. */
  private async keepRoundHere(item: PlanQueueItem, run: PlanQueueRun): Promise<PlanQueueItem> {
    this.paths.delete(item.id);
    if (!item.remote) return item;
    recordTiming(this.host.history, item, TIMING_REASONS.placement, { where: 'here', label: item.remote.label,
      note: 'This round runs on this Mac because a merge has to be resolved in this job\'s folder here.' });
    return this.release(item, run);
  }

  /** Send the folder's commit and prepare the far folders. `newTurn` names a report file for the worker about to start. */
  private async send(item: PlanQueueItem, run: PlanQueueRun, newTurn: boolean): Promise<PlanQueueItem> {
    const remote = item.remote!;
    const commit = await gitText(['rev-parse', 'HEAD'], item.worktreePath!);
    const baseBranch = run.config.baseBranch;
    const check = () => {
      if (!newTurn && this.strictPlacement()) throw new QueuePlacementWait('Waiting for the next turn.');
      this.assertDestination(this.host.getItem(item.id), remote.nodeId);
    };
    check();
    await this.deps.jobs.send({ computer: remote, repoRoot: run.workspaceCwd, item, commit, baseBranch: baseBranch ?? 'HEAD',
      startCommit: item.baseCommit ?? commit, lastExchanged: remote.lastExchangedCommit });
    const turnId = (this.deps.newTurnId ?? randomUUID)();
    if (newTurn) this.reportProblems.delete(item.id);
    check();
    const prepared = await this.deps.jobs.prepare({ computer: remote, repoRoot: run.workspaceCwd, item, commit, turnId });
    if (remote.leftOut?.length) {
      check();
      await this.deps.jobs.deleteLeftOut({ computer: remote, repoRoot: run.workspaceCwd, item, files: remote.leftOut });
    }
    this.paths.set(item.id, { unstarted: newTurn ? turnId : null, folders: { computerLabel: remote.label,
      jobFolder: prepared.jobFolder, planningFolder: prepared.planningFolder, reportFile: prepared.reportFile } });
    // Between turns nothing runs there: no turn id, so a pause or park then has nothing to collect.
    return this.host.save({ ...this.host.getItem(item.id), remote: { ...remote, leftOut: undefined, lastExchangedCommit: commit,
      turnStartCommit: commit, turnId: newTurn ? turnId : null, awaySince: null, ...(newTurn ? { instanceId: null, sessionId: null } : {}) } });
  }

  /**
   * The turn ended: read its report file only (an earlier turn's is never read) and store it as the worker's report,
   * so the gate, the checker and the deferred-check rule see it as a tool report. A missing or malformed file is no
   * report; a malformed one is named in the job's note.
   */
  async storeReport(item: PlanQueueItem, instanceId: string, run: PlanQueueRun): Promise<{ item: PlanQueueItem; reservationResponse?: string }> {
    const remote = item.remote;
    if (!remote?.turnId) return { item };
    let text: string | null;
    try { text = await this.deps.jobs.readReport({ computer: remote, item, turnId: remote.turnId }); }
    catch (error) {
      logger.warn('Plan queue: could not read the report file; the turn counts as having none', { itemId: item.id, error: error instanceof Error ? error.message : String(error) });
      return { item };
    }
    if (text === null) { this.reportProblems.delete(item.id); return { item }; }
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { raw = undefined; }
    if (raw && typeof raw === 'object' && 'reserve_defect_ids' in raw) {
      const current = this.host.getItem(item.id);
      if ((current.state !== 'working' && current.state !== 'fixing') || current.workerInstanceId !== instanceId
        || current.remote?.turnId !== remote.turnId) throw new Error('Only the worker currently assigned to this turn may request defect identifiers');
      const request = RemoteDefectReservationRequestSchema.safeParse(raw);
      if (!request.success || request.data.item_id !== item.id || this.reservationTurns.get(item.id) === remote.turnId) {
        throw new Error('Invalid or repeated defect reservation request. Keep unnumbered evidence; this is not a completion report.');
      }
      this.reservationTurns.set(item.id, remote.turnId);
      const identifiers = await reserveRemoteDefectIdentifiers(run.workspaceCwd, request.data.reserve_defect_ids);
      const reservationResponse = `The coordinator reserved these defect identifiers for this job: ${identifiers.join(', ')}. Use each at most once for a reproduced defect and keep unused numbers unused. Continue your work in the existing folders. Replace the reservation request in your report file with the normal completion report when finished. This request did not complete the job. No further reservation request is allowed in this turn; retain additional unnumbered evidence in your report follow_ups.`;
      return { item: current, reservationResponse };
    }
    const parsed = PlanQueueReportReadyArgsSchema.safeParse(raw);
    if (!parsed.success || parsed.data.item_id !== item.id) {
      const named = parsed.success ? 'it names another job' : parsed.error.issues.slice(0, 3).map(issue => `${issue.path.join('.') || 'the file'}: ${issue.message}`).join('; ');
      this.reportProblems.set(item.id, raw === undefined ? 'it is not valid JSON' : named);
      return { item: this.host.save({ ...item, detail: `The report file from ${remote.label} could not be used (${named}), so this turn counts as having no report.` }) };
    }
    this.reportProblems.delete(item.id);
    recordWorkerReport(this.host, instanceId, parsed.data);
    await this.captureCapabilities(instanceId, parsed.data);
    return { item: this.host.getItem(item.id) };
  }

  /** Checkpoint after closing the session. Under processor placement only another reservation can send work back. */
  async saveRound(item: PlanQueueItem, run: PlanQueueRun, label: string, checkpoint: (item: PlanQueueItem, label: string) => Promise<PlanQueueItem>,
    options: { copyBack?: boolean } = {}): Promise<SavedRound> {
    const remote = item.remote;
    if (!remote) return { item: await checkpoint(item, label), hold: null };
    let leftOut: string[] = [];
    let hold: string | null = null;
    let current = item;
    if (options.copyBack !== false) {
      const collected = await this.collect(current, run);
      leftOut = collected.leftOut;
      hold = collected.hold;
      current = this.host.getItem(item.id);
    }
    const saved = await checkpoint(current, label);
    this.reserved.delete(item.id);
    const stored = this.host.save({ ...saved, remote: { ...(saved.remote ?? remote), turnId: null, instanceId: null, sessionId: null, returned: !hold, leftOut } });
    if (hold || this.strictPlacement()) return { item: stored, hold };
    try {
      return { item: await this.send(stored, run, false), hold };
    } catch (error) {
      logger.warn('Plan queue: could not send the saved work back out', { itemId: item.id, error: error instanceof Error ? error.message : String(error) });
      return { item: this.host.getItem(item.id), hold };
    }
  }

  /** Take the agent's changes back. Throws `RemoteCollectRefused` or `QueueJobLinkError`; the caller decides what each means. */
  async collect(item: PlanQueueItem, run: PlanQueueRun): Promise<{ leftOut: string[]; hold: string | null; summary: string }> {
    const remote = item.remote!;
    const expected = remote.lastExchangedCommit;
    if (!expected || !item.worktreePath) throw new RemoteCollectRefused(`Nothing was sent to ${remote.label} for this job yet, so there is nothing to take back.`, 'nothing-sent');
    const head = await gitText(['rev-parse', 'HEAD'], item.worktreePath);
    if (head !== (remote.turnStartCommit ?? expected)) {
      throw new RemoteCollectRefused(`This job's folder on this Mac moved while ${remote.label} was working on it, so its changes were not copied back, rather than undo what changed here. Its work is kept on ${remote.label}.`, 'folder-moved');
    }
    const result = await this.deps.jobs.collect({ computer: remote, repoRoot: run.workspaceCwd, item, jobFolder: item.worktreePath, expectedParent: expected });
    if (result.outcome === 'refused') throw new RemoteCollectRefused(`${result.message} Its work is kept on ${remote.label}.`, result.reason);
    if (result.documents.failed.length || result.documents.rejected.length) {
      throw new RemoteCollectRefused('Some documents could not be returned. Both copies have been kept for recovery.', 'partial-return');
    }
    return { leftOut: result.leftOut, hold: result.documents.hold?.text ?? null, summary: result.summary };
  }

  /** The job leaves its computer (landed, set aside, discarded): remove the far copy, or queue its removal for when it is back. */
  async release(item: PlanQueueItem, run: Pick<PlanQueueRun, 'workspaceCwd'>): Promise<PlanQueueItem> {
    const remote = item.remote;
    if (!remote || remote.launchPending) return item;
    this.reserved.delete(item.id);
    this.watch.stop(item.id);
    if (!await this.remove(item, run)) {
      this.removals.add({ nodeId: remote.nodeId, label: remote.label, repoRoot: run.workspaceCwd,
        item: { id: item.id, sourceRef: item.sourceRef, branchName: remote.branch } });
    }
    return this.host.save({ ...this.host.getItem(item.id), remote: null });
  }

  isAway(item: PlanQueueItem): boolean {
    const nodeId = item.remote?.nodeId;
    return nodeId !== undefined && !this.deps.nodes.isConnected(nodeId);
  }

  /** Ask the computer to remove its copy of the job; the bare repository stays. Failure is reported, not thrown. */
  async remove(item: PlanQueueItem, run: Pick<PlanQueueRun, 'workspaceCwd'>): Promise<boolean> {
    const remote = item.remote;
    this.paths.delete(item.id);
    this.reservationTurns.delete(item.id);
    if (!remote) return true;
    try {
      const removed = await this.deps.jobs.remove({ computer: remote, repoRoot: run.workspaceCwd, item: { ...item, branchName: remote.branch } });
      if (removed) await this.deps.jobs.forget({ repoRoot: run.workspaceCwd, item });
      return removed;
    } catch (error) {
      logger.info('Plan queue: could not remove a job from its computer now', { itemId: item.id, error: error instanceof QueueJobLinkError ? error.kind : String(error) });
      return false;
    }
  }

  /** The job carries on here from its last checkpoint; the far copy is removed when the computer is back. Returns the item with no computer. */
  async fallBackHere(item: PlanQueueItem, reason: string): Promise<PlanQueueItem> {
    const remote = item.remote;
    this.reserved.delete(item.id);
    this.paths.delete(item.id);
    this.watch.stop(item.id);
    if (!remote) return item;
    this.removals.add({ nodeId: remote.nodeId, label: remote.label, repoRoot: this.host.getRun(item.runId).workspaceCwd,
      item: { id: item.id, sourceRef: item.sourceRef, branchName: remote.branch } });
    recordTiming(this.host.history, item, TIMING_REASONS.placement, { where: 'here', label: remote.label, note: `Carrying on here: ${reason}.` });
    return this.host.save({ ...item, remote: null, detail: `Carrying on here from the last saved point: ${reason}.` });
  }

  /** Remove what computers still hold for jobs that carried on here. Called by the scheduler; an away computer waits. */
  async retryRemovals(): Promise<void> {
    for (const entry of this.removals.list()) {
      const id = entry.item.id;
      if (!this.deps.nodes.isConnected(entry.nodeId) || this.removing.has(id) || this.reserved.has(id)) continue;
      const current = this.host.store.getItem?.(id);
      if (current?.remote?.nodeId === entry.nodeId) {
        this.removals.delete(id, entry.nodeId);
        continue;
      }
      if (current?.remote) continue;
      this.removing.add(id);
      try {
        const removed = await this.deps.jobs.remove({ computer: { nodeId: entry.nodeId, label: entry.label }, repoRoot: entry.repoRoot,
          item: { id: entry.item.id, sourceRef: entry.item.sourceRef, branchName: entry.item.branchName } });
        if (removed) { await this.deps.jobs.forget({ repoRoot: entry.repoRoot, item: entry.item }); this.removals.delete(entry.item.id, entry.nodeId); }
      } catch (error) {
        logger.info('Plan queue: could not remove an old job from a computer yet', { itemId: entry.item.id, error: String(error) });
      } finally { this.removing.delete(id); }
    }
  }

  /** Record when the computer was found away (once) and start checking on it. `tick` is the flow's check. */
  markAway(item: PlanQueueItem, tick: () => Promise<'again' | 'done'>): PlanQueueItem {
    const saved = item.remote?.awaySince ? item : this.host.save({ ...item, remote: { ...item.remote!, awaySince: (this.deps.now ?? Date.now)() } });
    this.watch.start(item.id, tick);
    return saved;
  }

  /** Ten minutes away: the job carries on here, unless this Mac is switched off for jobs, when it keeps waiting for its computer. */
  awayExpired(item: PlanQueueItem): boolean {
    try { if (this.strictPlacement() || !this.deps.useThisMac()) return false; }
    catch { return false; }
    const since = item.remote?.awaySince;
    return since !== undefined && since !== null && (this.deps.now ?? Date.now)() - since >= (this.deps.awayLimitMs ?? AWAY_LIMIT_MS);
  }

  /** The job is back with its computer or has left it: stop checking. */
  stopWatching(itemId: string): void { this.watch.stop(itemId); }
  isWatching(itemId: string): boolean { return this.watch.isWatching(itemId); }
  shutdown(): void { this.recovery.shutdown(); this.watch.stopAll(); }
}
