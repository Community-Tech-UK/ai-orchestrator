/**
 * A Plan Queue job's turns on another computer (plan items 3.2 to 3.5). The item flow calls this at five moments:
 * a turn starts (`arrange`), the session starts (`spawnConfig`), the turn ends (`storeReport`), the work is saved
 * (`saveRound`), and the job leaves the computer (`remove`). Nothing here moves the job between states: the flow
 * does that. Spec: docs/specs/2026-11-08-plan-queue-jobs-on-other-computers_spec_planned.md.
 *
 * Round order: arrange (send, prepare) -> session -> storeReport -> [session closed] -> saveRound (collect,
 * checkpoint unchanged, send, prepare, deleteLeftOut).
 */
import { randomUUID } from 'node:crypto';
import type { InstanceCreateConfig } from '../../../shared/types/instance.types';
import { PlanQueueReportReadyArgsSchema, type PlanQueueReportReadyArgs } from '@contracts/schemas/plan-queue';
import { providerName } from '../../../shared/display-names';
import { getLogger } from '../../logging/logger';
import { gitText } from './queue-job-git';
import { unresolvedMergeFiles } from '../plan-queue-git';
import { QueueJobLinkError } from './queue-job-link';
import type { RemoteComputer, RemoteQueueJobs } from './queue-job-remote';
import type { RemoteJobPrompt } from '../plan-queue-report-prompts';
import type { PlanQueueFlowHost } from '../plan-queue-host';
import { TIMING_REASONS, recordTiming } from '../plan-queue-timings';
import { recordWorkerReport } from '../plan-queue-worker-report';
import type { PlanQueueItem, PlanQueueRemoteJob, PlanQueueRun } from '../plan-queue.types';
import { placeJob, type Placement, type QueueJobNodeView } from './plan-queue-remote-placement';
import { isRemoteJobTool, type QueueJobAccount } from './plan-queue-remote-account';
import { AWAY_CHECK_MS, AWAY_LIMIT_MS, AwayWatch, PendingRemovals } from './plan-queue-remote-away';
import type { QueueJobComputer, QueueJobComputerSource } from '../../../shared/types/plan-queue-computers.types';
import { isUsableSignIn, nodeSignInState, type NodeSignInState } from '../../remote-node/node-eligibility';
import { QUEUE_JOBS_PROTOCOL } from '../../remote-node/queue-job-rpc-schemas';
import { RemoteDefectReservationRequestSchema, reserveRemoteDefectIdentifiers } from './remote-defect-reservation';

const logger = getLogger('PlanQueueRemoteTurns');

/** A failed project check is run again after this long, in case what failed has been fixed there. */
const RECHECK_FAILED_MS = 60 * 60_000;
/** A project check that couldn't be started (the computer didn't answer) is tried again after this long. */
const RETRY_PROJECT_CHECK_MS = 10 * 60_000;

export const ACTIVE_JOB_STATES: ReadonlySet<string> = new Set(['queued', 'preparing', 'working', 'fixing', 'awaiting-slot', 'verifying', 'landing']);

export interface PlanQueueRemoteDeps {
  jobs: Pick<RemoteQueueJobs, 'projectKey' | 'send' | 'prepare' | 'collect' | 'readReport' | 'deleteLeftOut' | 'remove' | 'forget' | 'internetReachable'>;
  computers: () => QueueJobComputerSource;
  nodes: QueueJobNodeView;
  /** The Computers page's switch for this Mac as a backup (`readUseThisMac`). Read at each decision, so a change applies at once. */
  useThisMac: () => boolean;
  /** The Computers page's project check: sends the project to the computer, runs its checks there and saves the result placement reads. */
  checkProject: (nodeId: string, repoRoot: string) => Promise<void>;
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
  private readonly paths = new Map<string, RemoteTurnPaths>();
  private readonly reservationTurns = new Map<string, string>();
  /** Why the last report file of a job's turn could not be used, for the reminder that follows (item id to reason). */
  private readonly reportProblems = new Map<string, string>();
  /** Jobs the scheduler has sent to start on a computer whose place `arrange` has not saved yet (item id to node id). */
  private readonly reserved = new Map<string, string>();
  private readonly removals: PendingRemovals;
  /** Placement decisions go one at a time, so two jobs started together cannot both take a computer's last place. */
  private placing: Promise<unknown> = Promise.resolve();
  /** Project checks running now, and when each was last started (key: node id and project key). */
  private readonly projectChecks = new Map<string, Promise<void>>();
  private readonly projectCheckTries = new Map<string, number>();
  private readonly watch: AwayWatch;
  constructor(private readonly host: Pick<PlanQueueFlowHost, 'getItem' | 'save' | 'getRun' | 'store' | 'history' | 'transition'>, private readonly deps: PlanQueueRemoteDeps,
    private readonly captureCapabilities: (caller: string, report: PlanQueueReportReadyArgs) => Promise<void>) {
    this.removals = new PendingRemovals(deps.removalsFile);
    this.watch = new AwayWatch(deps.awayCheckMs ?? AWAY_CHECK_MS);
  }

  /** How many jobs hold a place on this computer, across every run, and those just sent to start there except `excluding`. */
  jobsOn(nodeId: string, excluding?: string): number {
    const items = this.host.store.listActiveRuns().flatMap(run => this.host.store.listItems(run.id));
    const saved = items.filter(item => item.remote?.nodeId === nodeId && ACTIVE_JOB_STATES.has(item.state));
    // A place counts only while its job is still being prepared: one that failed to prepare and went back to waiting holds none.
    const preparing = new Set(items.filter(item => item.state === 'preparing' && !item.remote).map(item => item.id));
    const pending = [...this.reserved].filter(([id, node]) => node === nodeId && id !== excluding && preparing.has(id)).length;
    return saved.length + pending;
  }

  /** The prompt's view of the current turn's folders, or undefined for a job that runs here. */
  promptFor(item: Pick<PlanQueueItem, 'id'>, repoRoot: string): RemoteJobPrompt | undefined {
    const paths = this.paths.get(item.id);
    const reportProblem = this.reportProblems.get(item.id);
    return paths ? { ...paths, repoRoot, ...(reportProblem ? { reportProblem } : {}) } : undefined;
  }

  /**
   * Session settings for a job on another computer: the node, the folder there, and the account just checked, so the pool
   * can't pick one the computer lacks. Throws when the computer would refuse the worker; the caller then carries on here.
   */
  spawnConfig(item: Pick<PlanQueueItem, 'id'>, provider: string | undefined): Partial<InstanceCreateConfig> | undefined {
    const current = this.host.getItem(item.id);
    const remote = current.remote;
    const paths = this.paths.get(item.id);
    if (!remote || !paths) return undefined;
    const accounts = this.deps.jobAccounts(current, this.host.getRun(current.runId), paths.jobFolder);
    const refusal = this.refusedThere(remote, accounts);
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

  /** The Mac-side id the worker's session on the computer has, so a restart or a return from away can stop it there. */
  noteSession(item: Pick<PlanQueueItem, 'id'>, instanceId: string): void {
    const current = this.host.getItem(item.id);
    if (current.remote) this.host.save({ ...current, remote: { ...current.remote, instanceId } });
  }

  private computerOf(remote: PlanQueueRemoteJob): RemoteComputer { return { nodeId: remote.nodeId, label: remote.label }; }

  /** Whether the internet works on the computer this job runs on; null when that computer cannot say (`internetReachable`). */
  internetReachable(remote: PlanQueueRemoteJob): Promise<boolean | null> { return this.deps.jobs.internetReachable(this.computerOf(remote)); }

  private placementFor(item: PlanQueueItem, run: PlanQueueRun): Placement {
    try {
      const computers = this.deps.computers().list();
      const projectKey = this.deps.jobs.projectKey(run.workspaceCwd);
      const mayLeave = run.kind === 'plans' && run.config.keepOnThisMac !== true;
      const accounts = mayLeave && computers.some(computer => computer.takesJobs) ? this.deps.jobAccounts(item, run) : [];
      const tools = [...new Set(accounts.map(account => account.provider))];
      // The tool placement checks: the one no other computer can run if there is one, else the only one, else either.
      const workerProvider = accounts.length ? tools.find(tool => !isRemoteJobTool(tool)) ?? (tools.length === 1 ? tools[0]! : null) : run.workerProvider;
      const placement = placeJob({ run: { ...run, workerProvider }, item, computers, nodes: this.nodesFor(accounts),
        jobsOn: nodeId => this.jobsOn(nodeId, item.id), projectKey, useThisMac: this.deps.useThisMac() });
      if (placement.kind !== 'there' && mayLeave) this.checkProjectWhereMissing(computers, run.workspaceCwd, projectKey);
      return placement;
    } catch (error) {
      // The saved Computers settings could not be read: run here rather than guess.
      return { kind: 'here', reason: `This job runs on this Mac because the Computers settings could not be read (${error instanceof Error ? error.message : String(error)}).` };
    }
  }

  /**
   * The computers as this job sees them: only the sign-ins of the accounts it could run on count, and one that is missing
   * rules the computer out. A computer signed in to another account of the same tool refuses the worker's session.
   */
  private nodesFor(accounts: readonly QueueJobAccount[]): QueueJobNodeView {
    const { nodes } = this.deps;
    if (!accounts.length) return nodes;
    return {
      isConnected: nodeId => nodes.isConnected(nodeId),
      capabilities: nodeId => {
        const capabilities = nodes.capabilities(nodeId);
        if (!capabilities) return undefined;
        const signIns: NonNullable<typeof capabilities.signIns> = [];
        for (const { provider, profileId } of accounts) {
          if (!isRemoteJobTool(provider)) continue;
          const state: NodeSignInState = profileId === null ? 'signed-out' : nodeSignInState(capabilities, provider, profileId);
          if (state === 'unreported') return { ...capabilities, signIns: undefined };
          signIns.push({ provider, profileId: profileId ?? '', state });
        }
        const missing = signIns.filter(entry => !isUsableSignIn(entry.state));
        return { ...capabilities, signIns: missing.length ? missing : signIns };
      },
    };
  }

  /**
   * Why the job's computer would refuse the worker about to start, or null. Asked as the session starts, because the
   * account or tool can have changed since the job was placed (a limit, a usage move, a stronger worker). A computer
   * that can't say, or an account that can't run anywhere now, is left to the start itself.
   */
  private refusedThere(remote: PlanQueueRemoteJob, accounts: readonly QueueJobAccount[]): string | null {
    const capabilities = this.deps.nodes.capabilities(remote.nodeId);
    for (const { provider, profileId } of accounts) {
      if (!isRemoteJobTool(provider)) return `it only runs Claude and Codex jobs, and this one uses ${providerName(provider)}`;
      const state = capabilities && profileId ? nodeSignInState(capabilities, provider, profileId) : 'unknown';
      if (state === 'signed-out' || state === 'expired') return `it isn't signed in to the ${providerName(provider)} account this job would use`;
    }
    return null;
  }

  /**
   * A computer set to take jobs, here and able to, that has never been checked for this project, or failed its check
   * over an hour ago, is checked now in the background, so nobody has to press Check on the Computers page. The job
   * being placed doesn't wait for it; jobs placed after the result is saved can go there. A check that couldn't be
   * started is tried again after ten minutes.
   */
  private checkProjectWhereMissing(computers: readonly QueueJobComputer[], repoRoot: string, projectKey: string): void {
    const now = (this.deps.now ?? Date.now)();
    for (const computer of computers) {
      const key = `${computer.nodeId}\n${projectKey}`;
      const check = computer.projects[projectKey];
      if (!computer.takesJobs || computer.paused || this.projectChecks.has(key)) continue;
      if (check && (check.ok || now - check.checkedAt < RECHECK_FAILED_MS)) continue;
      if ((this.projectCheckTries.get(key) ?? -Infinity) > now - RETRY_PROJECT_CHECK_MS) continue;
      if (!this.deps.nodes.isConnected(computer.nodeId) || this.deps.nodes.capabilities(computer.nodeId)?.queueJobs !== QUEUE_JOBS_PROTOCOL) continue;
      this.projectCheckTries.set(key, now);
      const running = this.deps.checkProject(computer.nodeId, repoRoot)
        .then(() => logger.info('Checked a project for Plan Queue jobs', { nodeId: computer.nodeId, projectKey }))
        .catch((error: unknown) => logger.warn('Could not check a project for Plan Queue jobs', { nodeId: computer.nodeId, projectKey, error: error instanceof Error ? error.message : String(error) }))
        .finally(() => this.projectChecks.delete(key));
      this.projectChecks.set(key, running);
    }
  }

  /** Waits for the project checks started so far (tests). */
  async projectChecksSettled(): Promise<void> { await Promise.all(this.projectChecks.values()); }

  /**
   * Where this job's next turn would go. `there`: another computer, so the scheduler counts it apart from this Mac's own
   * limits. `here`: this Mac. `wait`: this Mac is switched off for jobs and every computer that could take the job is
   * busy, paused or away, so it must not start yet; or the job is held for its own away computer. A job already on a
   * computer stays there (its away rules apply).
   */
  computerPlacement(item: PlanQueueItem, run: PlanQueueRun): { kind: 'there' | 'here' } | { kind: 'wait'; reason: string } {
    if (item.remote) {
      if (!this.isAway(item)) return { kind: 'there' };
      // Held for its computer while the away check runs: a start here would find it away, hold it again and restart that check,
      // so the ten minutes would never end. Once the check is gone (an app restart) one start sets it up again.
      return this.watch.isWatching(item.id) ? { kind: 'wait', reason: `${item.remote.label} went away; waiting for it` } : { kind: 'here' };
    }
    const placement = this.placementFor(item, run);
    return placement.kind === 'wait' ? placement : { kind: placement.kind };
  }

  /**
   * The scheduler is starting this job: if it goes to another computer, count its place now, because `arrange` only
   * saves it after the job's folder is made, and the next job decided in the same pass would otherwise see the place free.
   */
  reservePlace(item: PlanQueueItem, run: PlanQueueRun): void {
    if (item.remote) return;
    const placement = this.placementFor(item, run);
    if (placement.kind === 'there') this.reserved.set(item.id, placement.computer.nodeId);
  }

  /**
   * A turn is about to start. A job with no computer yet is placed (or told to run here, with the reason on its
   * timeline); a job already on one has the current commit sent again and its folders prepared for a new report file.
   * A round with a merge to resolve stays on this Mac, because a conflicted merge's state lives in this folder's index.
   * Anything that goes wrong sending sends the job here instead, from the last checkpoint.
   */
  async arrange(item: PlanQueueItem, run: PlanQueueRun): Promise<PlanQueueItem> {
    if (!item.worktreePath || !item.branchName) return item;
    if ((await unresolvedMergeFiles(item.worktreePath))?.length) return this.keepRoundHere(item, run);
    let current = item;
    if (!current.remote) {
      const placed = await this.serially(async () => {
        const placement = this.placementFor(item, run);
        this.reserved.delete(item.id);
        if (placement.kind === 'wait' && item.state === 'preparing') {
          // The computers filled up (or went away) after the scheduler chose this job. This Mac is switched off for jobs, so the
          // job goes back to waiting, with the reason, and the caller (`PlanQueueRemoteFlow.arrange`) sees it is queued and stops.
          return this.host.transition(this.host.getItem(item.id), 'queued', { detail: placement.reason });
        }
        if (placement.kind !== 'there') {
          // 'wait' reaches here only for a job already running (a restart or a new worker): its folder is made and it has
          // work in progress, so it carries on here this turn and says so.
          if (placement.reason) recordTiming(this.host.history, item, TIMING_REASONS.placement, { where: 'here', note: placement.kind === 'wait' ? `This turn runs on this Mac because the computers filled up as it started. ${placement.reason}` : placement.reason });
          return null;
        }
        // Saved before the next placement decides, so the next sees this place taken.
        const saved = this.host.save({ ...this.host.getItem(item.id), remote: { nodeId: placement.computer.nodeId, label: placement.computer.label, branch: item.branchName!,
          lastExchangedCommit: null, turnStartCommit: null, turnId: null, instanceId: null } });
        recordTiming(this.host.history, saved, TIMING_REASONS.placement, { where: 'computer', label: placement.computer.label,
          note: `This job runs on ${placement.computer.label}.` });
        // A removal queued when this job last left that computer must not delete what it is about to send.
        this.removals.delete(item.id, placement.computer.nodeId);
        return saved;
      });
      if (!placed) return item;
      if (placed.state === 'queued') return placed;
      current = placed;
    }
    try { return await this.send(current, run, true); }
    catch (error) {
      this.paths.delete(current.id);
      return this.fallBackHere(current, `could not send the job to ${current.remote!.label}: ${error instanceof Error ? error.message : String(error)}`);
    }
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
    const computer = this.computerOf(remote);
    const commit = await gitText(['rev-parse', 'HEAD'], item.worktreePath!);
    const baseBranch = run.config.baseBranch;
    await this.deps.jobs.send({ computer, repoRoot: run.workspaceCwd, item, commit, baseBranch: baseBranch ?? 'HEAD',
      startCommit: item.baseCommit ?? commit, lastExchanged: remote.lastExchangedCommit });
    const turnId = (this.deps.newTurnId ?? randomUUID)();
    if (newTurn) this.reportProblems.delete(item.id);
    const prepared = await this.deps.jobs.prepare({ computer, repoRoot: run.workspaceCwd, item, commit, turnId });
    this.paths.set(item.id, { computerLabel: computer.label, jobFolder: prepared.jobFolder,
      planningFolder: prepared.planningFolder, reportFile: prepared.reportFile });
    // Between turns nothing runs there: no turn id, so a pause or park then has nothing to collect.
    return this.host.save({ ...this.host.getItem(item.id), remote: { ...remote, lastExchangedCommit: commit,
      turnStartCommit: commit, turnId: newTurn ? turnId : null, awaySince: null, ...(newTurn ? { instanceId: null } : {}) } });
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
    try { text = await this.deps.jobs.readReport({ computer: this.computerOf(remote), item, turnId: remote.turnId }); }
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

  /**
   * Save a turn's work. Here: collect (code into the job's folder, planning documents into the main checkout), then
   * the existing `checkpoint` unchanged, then send the result back out and move the far folder to it. The caller has
   * already closed the session. A computer that is away saves nothing new and says so. `hold` is the text to hold the
   * job with when the plan changed here meanwhile.
   */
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
    const stored = this.host.save({ ...saved, remote: { ...(saved.remote ?? remote), lastExchangedCommit: saved.remote?.lastExchangedCommit ?? remote.lastExchangedCommit } });
    try {
      const sent = await this.send(stored, run, false);
      await this.deps.jobs.deleteLeftOut({ computer: this.computerOf(remote), repoRoot: run.workspaceCwd, item: sent, files: leftOut });
      return { item: this.host.getItem(item.id), hold };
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
    const result = await this.deps.jobs.collect({ computer: this.computerOf(remote), repoRoot: run.workspaceCwd, item, jobFolder: item.worktreePath, expectedParent: expected });
    if (result.outcome === 'refused') throw new RemoteCollectRefused(`${result.message} Its work is kept on ${remote.label}.`, result.reason);
    return { leftOut: result.leftOut, hold: result.documents.hold?.text ?? null, summary: result.summary };
  }

  /** The job leaves its computer (landed, set aside, discarded): remove the far copy, or queue its removal for when it is back. */
  async release(item: PlanQueueItem, run: Pick<PlanQueueRun, 'workspaceCwd'>): Promise<PlanQueueItem> {
    const remote = item.remote;
    if (!remote) return item;
    this.watch.stop(item.id);
    if (!await this.remove(item, run)) {
      this.removals.add({ nodeId: remote.nodeId, label: remote.label, repoRoot: run.workspaceCwd,
        item: { id: item.id, sourceRef: item.sourceRef, branchName: remote.branch } });
    }
    return this.host.save({ ...this.host.getItem(item.id), remote: null });
  }

  /** True when the job's computer cannot be reached now. */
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
      const removed = await this.deps.jobs.remove({ computer: this.computerOf(remote), repoRoot: run.workspaceCwd, item: { ...item, branchName: remote.branch } });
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
    for (const entry of [...this.removals.list()]) {
      if (!this.deps.nodes.isConnected(entry.nodeId)) continue;
      try {
        const removed = await this.deps.jobs.remove({ computer: { nodeId: entry.nodeId, label: entry.label }, repoRoot: entry.repoRoot,
          item: { id: entry.item.id, sourceRef: entry.item.sourceRef, branchName: entry.item.branchName } });
        if (removed) { await this.deps.jobs.forget({ repoRoot: entry.repoRoot, item: entry.item }); this.removals.delete(entry.item.id, entry.nodeId); }
      } catch (error) {
        logger.info('Plan queue: could not remove an old job from a computer yet', { itemId: entry.item.id, error: String(error) });
      }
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
    if (!this.deps.useThisMac()) return false;
    const since = item.remote?.awaySince;
    return since !== undefined && since !== null && (this.deps.now ?? Date.now)() - since >= (this.deps.awayLimitMs ?? AWAY_LIMIT_MS);
  }

  /** The job is back with its computer or has left it: stop checking. */
  stopWatching(itemId: string): void { this.watch.stop(itemId); }
  isWatching(itemId: string): boolean { return this.watch.isWatching(itemId); }
  shutdown(): void { this.watch.stopAll(); }
}
