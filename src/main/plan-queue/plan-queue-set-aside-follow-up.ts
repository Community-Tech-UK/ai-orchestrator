/**
 * Follows the jobs one press of "Go with your recommendations" covered until each has an outcome.
 *
 * `press` records the jobs before any agent, Git or file work, then starts or joins one agent per project. `reconcile`
 * runs at the end of each scheduler pass. It asks a model only when a job stopped and nothing is under way for it, and
 * hands the same unchanged job over at most MAX_ASKS times. Everything it decides comes from the queue's records, so it
 * survives a restart; it starts, merges and retries nothing itself except a repair whose missing prerequisite has landed.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { InstanceStatus, InterruptOrigin } from '@contracts/types/instance-events';
import { normalizeChecklistFolder, PlanQueueSetAsideProgressSchema, type PlanQueueSetAsideProgress, type PlanQueueSetAsideProject, type PlanQueueSetAsideStartResult } from '@contracts/schemas/plan-queue';
import { AUTOMATION_FAILURE_STATUSES } from '../../shared/types/instance-status-policy';
import { generateId } from '../../shared/utils/id-generator';
import { planQueueIsDiscarded } from '../../shared/utils/plan-queue-discarded';
import { pluralise } from '../../shared/utils/plan-queue-item-display';
import { getInputTurnRegistry, type PersonTurnCheck } from '../instance/input-turn-registry';
import { getLogger } from '../logging/logger';
import type { CapabilityRepair } from './plan-queue-capability-store';
import type { PlanQueueInstancePort, PlanQueueInterruptPort } from './plan-queue-host';
import { planQueueParentSendOptions } from './plan-queue-parent-send';
import type { PlanQueueSetAsideAgents } from './plan-queue-set-aside';
import { setAsideFollowUpMessage, setAsideTakeOverNote, type SetAsideHandedJob } from './plan-queue-set-aside-brief';
import { awaitsSource, loadSetAsideFacts, stoppedIn } from './plan-queue-set-aside-facts';
import { readyToResume, resumeCorrectedRepair } from './plan-queue-set-aside-prerequisites';
import { MAX_ASKS, cancelledByPerson, needsAgent, projectSetAsideProgress, setAsideKey, setAsideSettled, timesAsked, type SetAsideJobFacts } from './plan-queue-set-aside-progress';
import type { SetAsideMemberRecord, SetAsideRequest, SetAsideRequestRecord } from './plan-queue-set-aside-store';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { workSourceForRun } from './plan-queue-work-sources';

const logger = getLogger('PlanQueueSetAsideFollowUp');
/** How long a vanished agent's session has to come back, and how long a failed message or repair restart waits, before Harness tries again. */
const WAIT_BEFORE_RETRY_MS = 5 * 60_000;
/** A sent message whose turn has not been seen to begin in this long is taken to have begun and ended unseen. */
const TURN_START_MS = 2 * 60_000;
/** A provider that cannot be interrupted refuses every time. */
const MAX_INTERRUPTS = 5;
const IDLE: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['idle', 'ready', 'hibernated']);
/** It stopped mid-turn for a person's answer or permission, and carries on once it has it. */
const ASKING: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['waiting_for_input', 'waiting_for_permission']);
const BUSY_AGAIN: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['busy', 'processing', 'thinking_deeply']);
/** A person pressed Stop. A message typed to steer the agent, a pause, a restart or a usage limit is not that. */
const PERSON_STOPS: ReadonlySet<InterruptOrigin> = new Set<InterruptOrigin>(['renderer-ipc', 'mobile-gateway', 'channel-command', 'thin-client']);
/** A second interruption goes through the last two. */
const STOPPING: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['interrupting', 'cancelling', 'interrupt-escalating', 'cancelled']);
const inTurn = (state: AgentState): boolean => state === 'starting' || state === 'working' || state === 'asking';
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 1500);

type Problem = NonNullable<SetAsideRequestRecord['problem']>;
type AgentState = PlanQueueSetAsideProgress['agent']['status'];
export interface SetAsideBegun { folder: string; request: SetAsideRequest | null; jobs: number; added: number; fresh: boolean; error: string | null }

export interface SetAsideFollowUpDeps {
  store: PlanQueueStore;
  agents: Pick<PlanQueueSetAsideAgents, 'folderOf' | 'working' | 'launch' | 'handing'>;
  instances: Pick<PlanQueueInstancePort, 'getInstance' | 'getAllInstances' | 'sendInput'> & PlanQueueInterruptPort;
  findRestoredSession?: (instanceId: string) => string | undefined;
  /** An idle session still waiting for a command or helper it started. */
  hasBackgroundWork(instanceId: string): boolean;
  checkPersonTurn(instanceId: string): PersonTurnCheck;
  /** Lets the runs of these jobs build what the jobs are missing, the agent adopting any whose owner has gone. */
  authoriseRepairs(itemIds: string[], agentId: string): Promise<void>;
  withdrawRepairAuthority(itemIds: string[]): void;
  /** Resumes a repair's own job through the queue's ordinary control path; `allowed` is asked again after each wait. */
  resumeRepair(itemId: string, allowed: () => boolean): Promise<void>;
  releaseRepair(repair: CapabilityRepair): void;
  /** False while Harness is shutting down or paused: nothing may start a session's turn. */
  mayDispatch(): boolean;
  requestPump(): void;
  /** The page has something new to show. */
  wake(): void;
  now(): number;
}

export class PlanQueueSetAsideFollowUp {
  /** Off until the queue has recovered after a restart, so no decision is made from half-recovered jobs. */
  private recovered = false;
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private readonly launching = new Set<string>();
  /** Sessions whose start has not settled: idle now is not yet a finished turn, and a failure is a failed start. */
  private readonly starting = new Set<string>();
  /** Sessions sent a message whose turn has not begun, and when that was: they still look idle. */
  private readonly turnDue = new Map<string, number>();
  private readonly resuming = new Set<string>();
  /** Repairs that could not be started again, and when: nothing says when that may have changed, so it is tried now and then. */
  private readonly resumeFailed = new Map<string, { requestId: string; at: number }>();
  /** Jobs an agent's resume is being applied to at this moment. */
  readonly attempts = new Set<string>();
  private readonly changed = { runs: new Set<string>(), repairs: new Set<string>(), requests: new Set<string>() };
  private readonly unannounced = new Set<string>();
  private readonly unchecked = new Set<string>();
  /** Runs a request depends on without following a job of theirs: one it waits for, or another repair's corrective run. */
  private readonly watched = new Map<string, Set<string>>();
  private readonly owners = new Map<string, { requestId: string; state: AgentState }>();
  /** What the source of a waiting job's work last gave as its reason to hold new work, by request: nothing says when that changes. */
  private readonly sourceReasons = new Map<string, { run: PlanQueueRun; reason: string | null }>();
  /** Sessions a person asked to stop, and whether that turn has stopped; a new turn of theirs clears it. */
  private readonly personStops = new Map<string, 'asked' | 'stopped'>();
  /** Sessions Stop reached before their turn had begun, and how often Harness has tried to end it since. */
  private readonly ending = new Map<string, number>();
  /** Sessions whose turn Harness itself ended, until they are idle or busy again. */
  private readonly ended = new Set<string>();
  /** The revision each request's listeners last had. */
  private readonly announced = new Map<string, number>();

  constructor(private readonly deps: SetAsideFollowUpDeps) {
    deps.store.capabilities.onChanged = (repairId) => { this.changed.repairs.add(repairId); deps.wake(); };
  }

  // What changed

  noteRun(runId: string): void { this.changed.runs.add(runId); }

  touch(requestId: string): void {
    this.changed.requests.add(requestId);
    this.deps.wake();
  }

  /** Called just before an interruption is tried, by whoever tries it. */
  noteInterrupt(instanceId: string, origin: InterruptOrigin): void {
    if (this.owners.has(instanceId) && PERSON_STOPS.has(origin) && inTurn(this.stateOf(instanceId)) && !this.personStops.has(instanceId)) this.personStops.set(instanceId, 'asked');
  }

  /** Every session event of the app arrives here, so it looks only at the sessions that own a request. */
  noteInstance(instanceId: string, status: InstanceStatus | undefined): void {
    const begun = status !== undefined && BUSY_AGAIN.has(status);
    if (begun) this.turnDue.delete(instanceId);
    if (begun && this.ending.has(instanceId)) this.deps.requestPump();
    if (begun || (status && IDLE.has(status))) this.ended.delete(instanceId);
    const owner = this.owners.get(instanceId);
    if (!owner) {
      // A new session may be a vanished agent restored.
      if (status === undefined && this.owners.size > 0) this.deps.requestPump();
      return;
    }
    // It carries on by itself after this, such as when a permission is given, and looks idle for a moment in between.
    if (status === 'respawning' && this.personStops.get(instanceId) !== 'stopped' && !this.ended.has(instanceId)) this.turnDue.set(instanceId, this.deps.now());
    if (status !== undefined && STOPPING.has(status) && this.personStops.has(instanceId)) this.personStops.set(instanceId, 'stopped');
    if (begun) {
      this.personStops.delete(instanceId);
      // Such as by typing to it: the follow-up goes on from there.
      if (this.store.get(owner.requestId)?.record.problem?.stage === 'interrupted') this.patch(owner.requestId, { problem: undefined });
    }
    if (this.stateOf(instanceId) === owner.state) return;
    this.touch(owner.requestId);
    this.deps.requestPump();
  }

  /** After ordinary boot recovery: every open request is read once, then only those that change. */
  recover(): void {
    this.recovered = true;
    for (const request of this.store.listOpen()) this.touch(request.id);
  }

  // The page

  list(): PlanQueueSetAsideProject[] {
    return this.store.listLatest().map((request) => {
      try { return { ok: true, progress: this.snapshot(request) }; }
      catch (error) {
        logger.warn('Could not work out the progress of a followed project', { folder: request.folder, error: errorText(error) });
        return { ok: false, workspaceCwd: request.folder, message: 'Could not check progress.' };
      }
    });
  }

  /** The projects whose progress changed since the last call, each once and whole. */
  takeChanged(): PlanQueueSetAsideProject[] {
    this.collect();
    const ids = [...this.unannounced];
    this.unannounced.clear();
    return ids.flatMap((id): PlanQueueSetAsideProject[] => {
      const request = this.store.get(id);
      if (!request || this.store.latest(request.folder)?.id !== id) return [];
      try {
        const progress = this.snapshot(request);
        if (progress.revision === this.announced.get(id)) return [];
        this.announced.set(id, progress.revision);
        return [{ ok: true, progress }];
      } catch (error) {
        // The page now shows the failure, so the next good read is news even if nothing else has changed.
        this.announced.delete(id);
        logger.warn('Could not work out the progress of a followed project', { folder: request.folder, error: errorText(error) });
        return [{ ok: false, workspaceCwd: request.folder, message: 'Could not check progress.' }];
      }
    });
  }

  private snapshot(request: SetAsideRequest): PlanQueueSetAsideProgress {
    const facts = loadSetAsideFacts(this.deps.store, request.id), held = facts.find(({ item, run }) => run?.kind === 'tickets' && awaitsSource(item, run))?.run;
    if (held) this.sourceReasons.set(request.id, { run: held, reason: workSourceForRun(held).reasonToHold(held) });
    else this.sourceReasons.delete(request.id);
    const { revision, ...shown } = this.project(request, facts);
    const digest = createHash('sha256').update(JSON.stringify(shown)).digest('hex');
    return PlanQueueSetAsideProgressSchema.parse({ ...shown, revision: digest === request.digest ? revision : this.store.noteDigest(request.id, digest).revision });
  }

  private project(request: SetAsideRequest, facts: readonly SetAsideJobFacts[]): PlanQueueSetAsideProgress {
    return projectSetAsideProgress(request, facts, { instanceId: request.ownerInstanceId, status: this.agentOf(request) });
  }

  // The press

  /** With no folder, every project that has set-aside work. One project's failure never hides another's result. */
  async press(folder?: string): Promise<PlanQueueSetAsideStartResult[]> {
    const begun = this.begin(folder === undefined ? this.deps.store.listSetAsideFolders() : [folder], this.deps.now());
    return Promise.all(begun.map(async (project) => {
      try { return await this.startOrJoin(project); }
      catch (error) {
        logger.warn('The Set aside agent could not be started for a project', { folder: project.folder, error: errorText(error) });
        return { workspaceCwd: project.folder, outcome: 'failed' as const, jobs: project.jobs, added: project.added, instanceId: null, message: errorText(error) };
      }
    }));
  }

  /** Records what the press covers, one transaction per project, with nothing awaited in between. Starts nothing. */
  begin(folders: readonly string[], now: number): SetAsideBegun[] {
    const { store } = this.deps, pressId = randomUUID();
    const roots = new Map(store.listWorkspaceRoots().map((root) => [normalizeChecklistFolder(root), root]));
    return [...new Set(folders.map(normalizeChecklistFolder))].map((wanted) => {
      const folder = roots.get(wanted);
      if (!folder) return { folder: wanted, request: null, jobs: 0, added: 0, fresh: false, error: 'The Plan Queue has never run in that folder.' };
      try {
        return store.inTransaction((): SetAsideBegun => {
          const parked = store.listParkedInFolder(folder).map(({ item }) => item).filter((item) => !planQueueIsDiscarded(item));
          const latest = this.store.latest(folder), open = latest?.state === 'open' ? latest : null;
          if (!parked.length && !open) return { folder, request: null, jobs: 0, added: 0, fresh: false, error: null };
          const request = open ?? this.store.open(folder, pressId, now);
          if (open) this.reopenJobs(open);
          const moves = store.history.lastMoves(parked.map((item) => item.id));
          const added = this.store.addMembers(request.id, pressId, 'original', parked.map((item) => ({ ...item, move: moves.get(item.id)?.id ?? null })), now);
          this.changed.requests.add(request.id);
          return { folder, request: this.store.get(request.id)!, jobs: parked.length, added, fresh: !open, error: null };
        });
      } catch (error) {
        logger.warn('A press of Go with your recommendations could not be recorded for a project', { folder, error: errorText(error) });
        return { folder, request: null, jobs: 0, added: 0, fresh: false, error: `The jobs could not be recorded: ${errorText(error)}` };
      }
    });
  }

  /** Another press, or Check again: gives another look to what Harness had stopped trying. Resumes already used still count. */
  private reopenJobs(request: SetAsideRequest, itemId?: string, stoppedToo = true): void {
    for (const facts of loadSetAsideFacts(this.deps.store, request.id)) {
      const { member } = facts;
      if (itemId !== undefined && member.itemId !== itemId) continue;
      if (stoppedToo && cancelledByPerson(facts)) this.store.restartMember(request.id, member.itemId, facts.lastMove?.id ?? null, this.deps.now());
      if (timesAsked(facts) >= MAX_ASKS || member.record.reason?.outcome === 'cannot-observe') {
        this.store.patchMember(request.id, member.itemId, ({ asked: _asked, reason, ...rest }) => ({ ...rest, ...(reason && reason.outcome !== 'cannot-observe' ? { reason } : {}) }));
      }
    }
    this.resumeFailed.clear();
    if (request.record.problem) this.patch(request.id, { problem: undefined });
    if (request.ownerInstanceId) this.personStops.delete(request.ownerInstanceId);
  }

  private async startOrJoin(begun: SetAsideBegun): Promise<PlanQueueSetAsideStartResult> {
    const { folder, jobs, added, fresh } = begun;
    const result = (outcome: PlanQueueSetAsideStartResult['outcome'], instanceId: string | null, message: string | null = null): PlanQueueSetAsideStartResult =>
      ({ workspaceCwd: folder, outcome, jobs, added, instanceId, message });
    if (begun.error) return result('failed', null, begun.error);
    if (!begun.request) return result('empty', null, 'Nothing is set aside here.');
    const request = begun.request, joined = fresh ? 'started' : added > 0 ? 'joined' : 'already-active';
    this.deps.wake();
    // The same press twice, or one while an earlier start is under way: both get that start's session. A message is not
    // waited for: with most tools it is settled only when the agent's whole turn ends.
    const earlier = this.inFlight.get(request.id), messaging = earlier !== undefined && request.record.turn?.kind === 'message';
    if (earlier && !messaging) return result(joined, await earlier);
    const facts = this.followLinked(request);
    const attention = facts.filter((entry) => needsAgent(entry) && this.leads(request, entry));
    const state = this.agentOf(request);
    const working = messaging || inTurn(state) ? request.ownerInstanceId : this.deps.agents.working(folder);
    if (working) {
      this.bind(request.id, working);
      await this.authorise(request.id, facts, working);
      return result(joined, working);
    }
    if (!attention.length) {
      const waiting = facts.filter(({ item }) => item?.state === 'parked' && !item.discardedAt);
      if (waiting.length && waiting.every(({ run }) => run?.status === 'paused')) return result('paused', null, 'Its runs were paused, so nothing was started. Harness carries on once a run is resumed on this page.');
      return result(joined, request.ownerInstanceId, 'Every job here is already moving or waiting for something Harness watches, so no agent was needed.');
    }
    if (state === 'idle' && !fresh) {
      await this.authorise(request.id, facts, request.ownerInstanceId!);
      this.touch(request.id);
      this.deps.requestPump();
      return result(joined, request.ownerInstanceId);
    }
    const instanceId = await this.track(request.id, () => this.launch(request, facts, attention, false));
    if (instanceId) return result(joined, instanceId);
    const after = this.store.get(request.id);
    return result('failed', null, after?.state === 'open' ? after.record.problem?.message ?? 'The agent could not be started.' : 'Follow-up was stopped while the agent was starting.');
  }

  /** Ends the follow-up. Queued and running jobs carry on; nothing new is started for them. */
  stop(folder: string): void {
    const request = this.openRequest(folder);
    const facts = loadSetAsideFacts(this.deps.store, request.id);
    const working = inTurn(this.agentOf(request));
    this.store.end(request.id, 'stopped', this.deps.now());
    this.deps.withdrawRepairAuthority(facts.map(({ member }) => member.itemId));
    if (request.ownerInstanceId && working) this.interruptOwnTurn(request.ownerInstanceId);
    // Another project's follow-up may now lead on work the two share.
    for (const other of this.store.listFollowing([], facts.map(({ member }) => member.itemId))) this.touch(other.id);
    this.touch(request.id);
    this.deps.requestPump();
    logger.info('Stopped following a project\'s set-aside jobs', { folder: request.folder, requestId: request.id });
  }

  /** Looks once more at one job, or at every job of the project, that Harness had stopped trying. */
  checkAgain(folder: string, itemId?: string): void {
    const request = this.openRequest(folder);
    this.reopenJobs(request, itemId, false);
    this.touch(request.id);
    this.deps.requestPump();
  }

  private openRequest(folder: string): SetAsideRequest {
    const wanted = normalizeChecklistFolder(folder);
    const request = this.store.listOpen().find((candidate) => normalizeChecklistFolder(candidate.folder) === wanted);
    if (!request) throw new Error('Harness is not following that project. Press Sort out again to go on.');
    return request;
  }

  // The scheduler

  /** One pass: only requests that changed, or whose agent did, are read in full. Never awaits a session, worker or Git. */
  reconcile(now: number): void {
    for (const instanceId of [...this.ending.keys()]) {
      const status = this.deps.instances.getInstance(instanceId)?.status;
      if (!status) this.ending.delete(instanceId);
      else if (BUSY_AGAIN.has(status)) this.interruptOwnTurn(instanceId);
    }
    if (!this.recovered || !this.deps.mayDispatch()) return;
    for (const [requestId, { run, reason }] of this.sourceReasons) if (workSourceForRun(run).reasonToHold(run) !== reason) this.touch(requestId);
    this.collect();
    const open = this.store.listOpen(), before = new Map(this.owners);
    this.owners.clear();
    for (const listed of open) {
      const state = this.agentOf(listed), request = this.store.get(listed.id)!, owner = request.ownerInstanceId;
      if (owner) {
        this.owners.set(owner, { requestId: request.id, state });
        // Background work can end, or a hold be lifted, with no event of its own.
        if (before.get(owner)?.state !== state) { this.unchecked.add(request.id); this.unannounced.add(request.id); this.deps.wake(); }
      }
      const waiting = request.record.ownerGoneAt !== undefined || request.record.problem?.stage === 'message' || [...this.resumeFailed.values()].some((failure) => failure.requestId === request.id);
      if (!this.unchecked.delete(request.id) && !waiting) continue;
      try { this.check(request, state, now); }
      catch (error) {
        logger.error('Following a project\'s set-aside jobs failed', error instanceof Error ? error : undefined, { folder: request.folder });
      }
    }
    // The agent's turn can outlast the follow-up, and the page still shows it at work until it is seen to end.
    for (const [instanceId, owner] of before) {
      if (this.owners.has(instanceId) || !inTurn(owner.state)) continue;
      const state = this.stateOf(instanceId);
      if (state !== owner.state) { this.unannounced.add(owner.requestId); this.deps.wake(); }
      if (inTurn(state)) this.owners.set(instanceId, { ...owner, state });
    }
  }

  private check(request: SetAsideRequest, state: AgentState, now: number): void {
    const facts = this.followLinked(request);
    this.resumeCorrected(request, facts, now);
    if (this.inFlight.has(request.id) || inTurn(state)) return;
    const { problem, turn, ownerGoneAt } = request.record;
    // The turn is over: what it left undone shows as jobs that still need the agent.
    // A start with no session recorded: Harness stopped in between, so the session may yet come back.
    const missing = state === 'gone' || (state === 'none' && turn?.kind === 'start');
    if ((turn && !missing) || (!missing && ownerGoneAt)) this.patch(request.id, { turn: undefined, ownerGoneAt: undefined });
    const attention = facts.filter((entry) => needsAgent(entry) && this.leads(request, entry));
    if (!attention.length) {
      if (problem?.stage === 'agent' || problem?.stage === 'message' || problem?.stage === 'repairs') this.patch(request.id, { problem: undefined });
      // Nobody is waited for, so nothing has to be looked at again until something changes.
      if (ownerGoneAt) this.patch(request.id, { ownerGoneAt: undefined });
      if (setAsideSettled(this.project(request, facts)) && this.store.end(request.id, 'finished', now)) {
        logger.info('Every set-aside job a press covered has an outcome', { folder: request.folder, requestId: request.id });
        this.touch(request.id);
      }
      return;
    }
    if (request.ownerInstanceId && this.personStops.get(request.ownerInstanceId) === 'stopped' && problem?.stage !== 'interrupted') {
      this.problem(request.id, 'interrupted', 'The project agent was stopped part-way. Press Check again to carry on.');
      return;
    }
    if (problem?.stage === 'start' || problem?.stage === 'interrupted') return;
    if (problem?.stage === 'message' && now - problem.at < WAIT_BEFORE_RETRY_MS) return;
    const left = attention.filter((entry) => timesAsked(entry) < MAX_ASKS);
    if (!left.length) {
      const message = `The project agent did not deal with ${pluralise(attention.length, 'job')}, and a second one did not either. Press Check again to have them looked at once more.`;
      if (problem?.message !== message) this.problem(request.id, 'agent', message);
      return;
    }
    if (missing) {
      if (!ownerGoneAt) { this.patch(request.id, { ownerGoneAt: now }); return; }
      if (now - ownerGoneAt < WAIT_BEFORE_RETRY_MS) return;
    }
    const again = Math.max(...left.map(timesAsked));
    const replace = state !== 'idle' || again >= MAX_ASKS - 1;
    if (again > 0 && replace && state === 'idle') logger.warn('A project agent did not deal with its jobs after being asked again; starting another', { folder: request.folder, jobs: left.length });
    void this.track(request.id, () => replace ? this.launch(request, facts, left, state !== 'none', state === 'failed') : this.message(request, facts, left, again > 0));
  }

  /** One job wanted by two projects' follow-ups, such as a shared repair, is acted on by one: its own project's first, unless James stopped the job there. */
  leads(request: SetAsideRequest, { member, run }: Pick<SetAsideJobFacts, 'member' | 'run'>): boolean {
    if (member.role === 'original') return true;
    const others = this.store.listFollowing([], [member.itemId]).filter((other) => other.state === 'open');
    const rank = (other: SetAsideRequest): string => `${other.folder === run?.workspaceCwd ? 0 : 1}${other.folder}`;
    return others.every((other) => other.id === request.id || rank(request) < rank(other) || stoppedIn(this.deps.store, other.id, member.itemId));
  }

  /** Adds the repairs and corrective jobs these jobs now wait for, settles resumes a restart cut short, and reads the jobs. */
  followLinked(request: SetAsideRequest): SetAsideJobFacts[] {
    for (;;) {
      const facts = loadSetAsideFacts(this.deps.store, request.id);
      const known = new Set(facts.map(({ member }) => member.itemId));
      const open = facts.flatMap(({ links }) => links).filter((link) => link.open);
      const wanted = [...new Set(open.flatMap(({ repair, corrective }) => [...(repair.repairItemId ? [repair.repairItemId] : []), ...(corrective?.jobs.map((job) => job.itemId) ?? [])]))]
        .filter((id) => !known.has(id));
      if (this.addLinked(request.id, this.deps.store.getItems(wanted)) > 0) continue;
      const watched = [...facts.flatMap(({ member }) => member.record.reason?.outcome === 'waiting-for-job' ? this.deps.store.getItem(member.record.reason.waitsFor)?.runId ?? [] : []),
        ...open.flatMap(({ corrective }) => corrective?.runId ?? [])];
      this.watched.set(request.id, new Set(watched));
      const cutShort = facts.filter(({ member }) => member.record.pending && !this.attempts.has(member.itemId));
      if (!cutShort.length) return facts;
      for (const { member, lastMove } of cutShort) this.settleAttempt(request.id, member.itemId, lastMove?.id ?? null);
    }
  }

  addLinked(requestId: string, items: readonly PlanQueueItem[]): number {
    if (!items.length) return 0;
    const moves = this.deps.store.history.lastMoves(items.map((item) => item.id)), request = this.store.get(requestId)!;
    // As of the last press, so that James cancelling the work before it was linked still counts as his stop.
    const pressedAt = Math.max(request.startedAt, ...this.store.members(requestId).filter(({ role }) => role === 'original').map(({ addedAt }) => addedAt));
    const added = this.store.addMembers(requestId, request.pressId, 'linked', items.map((item) => ({ ...item, move: moves.get(item.id)?.id ?? null })), pressedAt);
    if (added) this.touch(requestId);
    return added;
  }

  /** An agent's resume counts only once the job is seen to have moved. */
  settleAttempt(requestId: string, itemId: string, move: string | null): void {
    this.store.patchMember(requestId, itemId, ({ pending, ...record }): SetAsideMemberRecord => pending && pending.move !== move
      ? { ...record, tries: { ...record.tries, [pending.cause]: (record.tries?.[pending.cause] ?? 0) + 1 } } : record);
  }

  private resumeCorrected({ id: requestId, record }: SetAsideRequest, facts: readonly SetAsideJobFacts[], now: number): void {
    const allowed = (): boolean => this.store.get(requestId)?.state === 'open' && this.deps.mayDispatch();
    const ready = readyToResume(facts.flatMap(({ links }) => links));
    // One that no longer needs Harness to start it again, such as because James did, is no trouble any more.
    for (const [id, failure] of this.resumeFailed) if (failure.requestId === requestId && !ready.some(({ repair }) => repair.id === id)) this.resumeFailed.delete(id);
    if (record.problem?.stage === 'resume' && !ready.some(({ repair }) => this.resumeFailed.has(repair.id))) { this.patch(requestId, { problem: undefined }); this.touch(requestId); }
    for (const { repair, runId } of ready) {
      const failedAt = this.resumeFailed.get(repair.id)?.at;
      if (this.resuming.has(repair.id) || (failedAt !== undefined && now - failedAt < WAIT_BEFORE_RETRY_MS)) continue;
      this.resuming.add(repair.id);
      void resumeCorrectedRepair(this.deps.store, repair.id, runId, {
        resume: (itemId) => this.deps.resumeRepair(itemId, allowed), release: (held) => this.deps.releaseRepair(held), allowed,
      }).then((started) => {
        this.resuming.delete(repair.id);
        const recovered = this.resumeFailed.delete(repair.id);
        if (recovered) this.touch(requestId);
        if (started || recovered) this.deps.requestPump();
      }, (error: unknown) => {
        logger.warn('A repair could not be started again after its prerequisite landed', { repairId: repair.id, error: errorText(error) });
        this.resuming.delete(repair.id);
        this.resumeFailed.set(repair.id, { requestId, at: this.deps.now() });
        this.problem(requestId, 'resume', `A repair could not be started again after what it needed had landed. Harness tries again every few minutes. ${errorText(error)}`);
      });
    }
  }

  // The agent

  /** Runs one start or message at a time per request; the request is read again when it ends. */
  private track(requestId: string, work: () => Promise<string | null>): Promise<string | null> {
    const running = work().catch((error: unknown) => {
      logger.error('A Set aside agent could not be started or messaged', error instanceof Error ? error : undefined, { requestId });
      this.problem(requestId, 'start', errorText(error));
      return null;
    }).finally(() => {
      this.inFlight.delete(requestId);
      this.touch(requestId);
      this.deps.requestPump();
    });
    this.inFlight.set(requestId, running);
    return running;
  }

  /** Counted before anything is sent, so a crash in between can cost a turn but never repeat one without end. */
  private hand(requestId: string, kind: 'start' | 'message', jobs: readonly SetAsideJobFacts[], last = false): void {
    for (const facts of jobs) {
      const key = setAsideKey(facts), times = last ? MAX_ASKS : timesAsked(facts) + 1;
      this.store.patchMember(requestId, facts.member.itemId, (record) => ({ ...record, asked: { key, times } }));
    }
    this.patch(requestId, { turn: { kind, at: this.deps.now(), itemIds: jobs.map(({ member }) => member.itemId), delivered: false }, problem: undefined, ownerGoneAt: undefined });
    this.touch(requestId);
  }

  private delivered(requestId: string): void {
    this.store.patchRecord(requestId, (record) => record.turn ? { ...record, turn: { ...record.turn, delivered: true } } : record);
  }

  private handed(request: SetAsideRequest, facts: readonly SetAsideJobFacts[], jobs: readonly SetAsideJobFacts[]): SetAsideHandedJob[] {
    const shown = new Map(this.project(request, facts).jobs.map((job) => [job.itemId, job]));
    return jobs.map(({ member, label }) => ({ itemId: member.itemId, label, why: shown.get(member.itemId)?.reason ?? '' }));
  }

  private async launch(request: SetAsideRequest, facts: readonly SetAsideJobFacts[], jobs: readonly SetAsideJobFacts[], takeOver: boolean, last = false): Promise<string | null> {
    const items = facts.flatMap(({ item }) => item?.state === 'parked' && !item.discardedAt ? [item] : []);
    const note = takeOver ? setAsideTakeOverNote(this.handed(request, facts, jobs)) : '';
    this.hand(request.id, 'start', jobs, last);
    this.launching.add(request.id);
    let instanceId: string;
    try { instanceId = await this.deps.agents.launch(request.folder, items, note); }
    catch (error) {
      this.problem(request.id, 'start', `The agent could not be started: ${errorText(error)}`);
      this.patch(request.id, { turn: undefined });
      return null;
    } finally { this.launching.delete(request.id); }
    this.watchStart(request.id, instanceId);
    if (this.store.get(request.id)?.state !== 'open') {
      // Stopped while it was starting: it has no right to act, and its first turn is ended, unless a new press already took it on.
      if (!this.store.listOpen().some((other) => other.ownerInstanceId === instanceId)) this.interruptOwnTurn(instanceId);
      return null;
    }
    this.bind(request.id, instanceId);
    this.delivered(request.id);
    await this.authorise(request.id, facts, instanceId);
    return instanceId;
  }

  private watchStart(requestId: string, instanceId: string): void {
    const ready = this.deps.instances.getInstance(instanceId)?.readyPromise;
    if (!ready) return;
    this.starting.add(instanceId);
    void ready.then(() => undefined, (error: unknown) => {
      if (this.store.get(requestId)?.state === 'open') this.problem(requestId, 'start', `The agent could not be started: ${errorText(error)}`);
    }).finally(() => { this.starting.delete(instanceId); this.touch(requestId); this.deps.requestPump(); });
  }

  private async message(request: SetAsideRequest, facts: readonly SetAsideJobFacts[], jobs: readonly SetAsideJobFacts[], again: boolean): Promise<string | null> {
    const owner = request.ownerInstanceId!;
    const text = setAsideFollowUpMessage(this.handed(request, facts, jobs), again);
    this.hand(request.id, 'message', jobs);
    if (jobs.some(({ links }) => links.some((link) => link.nextAction === 'authorise'))) await this.authorise(request.id, facts, owner);
    const current = this.store.get(request.id);
    if (current?.state !== 'open' || current.ownerInstanceId !== owner || !this.deps.mayDispatch()) return null;
    this.deps.agents.handing(owner, jobs.flatMap(({ item }) => item ? [item] : []));
    const userMessageId = generateId();
    getInputTurnRegistry().expectNotice(owner, userMessageId);
    this.turnDue.set(owner, this.deps.now());
    try {
      await this.deps.instances.sendInput(owner, text, undefined, planQueueParentSendOptions({ userMessageId }));
      this.delivered(request.id);
      if (this.store.get(request.id)?.state !== 'open') this.interruptOwnTurn(owner);
    } catch (error) {
      getInputTurnRegistry().dropNotice(owner, userMessageId);
      this.turnDue.delete(owner);
      this.problem(request.id, 'message', `The project agent could not be reached: ${errorText(error)}`);
    }
    return owner;
  }

  /** The only part of a start that can be left undone: the session is kept, and the next press or message completes it. */
  private async authorise(requestId: string, facts: readonly SetAsideJobFacts[], agentId: string): Promise<void> {
    const jobs = facts.filter(({ item }) => item?.state === 'parked' && !item.discardedAt).map(({ member }) => member.itemId);
    try {
      await this.deps.authoriseRepairs(jobs, agentId);
      if (this.store.get(requestId)?.state !== 'open') this.deps.withdrawRepairAuthority(jobs);
      else if (this.store.get(requestId)?.record.problem?.stage === 'repairs') this.patch(requestId, { problem: undefined });
    } catch (error) { this.problem(requestId, 'repairs', `The agent is running, but repairs could not be allowed yet: ${errorText(error)}`); }
  }

  /** Never ends a turn a person's message started. A turn that has not begun yet is ended by `reconcile` once it has. */
  private interruptOwnTurn(instanceId: string): void {
    const tries = this.ending.get(instanceId) ?? 0, person = this.deps.checkPersonTurn(instanceId);
    this.ending.delete(instanceId);
    if (person.ok || person.reason === 'turn-not-started') return;
    this.ended.add(instanceId);
    try { if (this.deps.instances.interruptInstance(instanceId, 'plan-queue-stop')) return; }
    catch (error) { logger.warn('A stopped Set aside agent\'s turn could not be ended', { instanceId, error: errorText(error) }); }
    this.ended.delete(instanceId);
    if (tries < MAX_INTERRUPTS) this.ending.set(instanceId, tries + 1);
  }

  private bind(requestId: string, instanceId: string): void {
    const request = this.store.get(requestId);
    // A new press takes on a session an earlier Stop was still ending.
    this.ending.delete(instanceId);
    this.personStops.delete(instanceId);
    if (!request || request.ownerInstanceId === instanceId) return;
    this.store.setOwner(requestId, instanceId, this.deps.instances.getInstance(instanceId)?.historyThreadId?.trim() || null);
    if (request.record.ownerGoneAt) this.patch(requestId, { ownerGoneAt: undefined });
    this.owners.set(instanceId, { requestId, state: this.stateOf(instanceId) });
    this.touch(requestId);
  }

  /** The session allowed to act for this request, following it across a restart or an edited message; null while there is none. */
  ownerOf(request: SetAsideRequest, caller?: string): string | null {
    // The agent's first call can arrive before its own start has returned.
    if (caller && this.launching.has(request.id) && caller !== request.ownerInstanceId && this.startedSince(caller, request)) this.bind(request.id, caller);
    const { ownerInstanceId, ownerThreadId } = this.store.get(request.id) ?? request;
    const live = (id: string | null | undefined): boolean => !!id && this.isLive(id);
    if (live(ownerInstanceId)) return ownerInstanceId;
    if (request.state !== 'open') return null;
    const restored = this.deps.instances.getAllInstances().filter((candidate) => candidate.id !== ownerInstanceId && this.deps.agents.folderOf(candidate.id) === request.folder && this.isLive(candidate.id)
      && !AUTOMATION_FAILURE_STATUSES.has(candidate.status)
      // With no owner recorded, Harness stopped between starting the session and noting it.
      && (ownerInstanceId ? !!ownerThreadId && candidate.historyThreadId?.trim() === ownerThreadId : request.record.turn?.kind === 'start' && !this.launching.has(request.id)))
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0]?.id ?? (ownerInstanceId ? this.deps.findRestoredSession?.(ownerInstanceId) : undefined);
    if (!restored || this.deps.agents.folderOf(restored) !== request.folder) return null;
    this.bind(request.id, restored);
    return restored;
  }

  private startedSince(instanceId: string, request: SetAsideRequest): boolean {
    return (this.deps.instances.getInstance(instanceId)?.createdAt ?? 0) >= (this.store.get(request.id)?.record.turn?.at ?? Infinity);
  }

  private isLive(instanceId: string): boolean {
    const instance = this.deps.instances.getInstance(instanceId);
    return instance !== undefined && instance.status !== 'superseded' && instance.status !== 'terminated';
  }

  private agentOf(request: SetAsideRequest): AgentState {
    if (this.launching.has(request.id)) return 'starting';
    const owner = this.ownerOf(request);
    if (owner) return this.stateOf(owner);
    return (this.store.get(request.id) ?? request).ownerInstanceId ? 'gone' : 'none';
  }

  private stateOf(instanceId: string): AgentState {
    const instance = this.deps.instances.getInstance(instanceId);
    if (!instance || instance.status === 'superseded' || instance.status === 'terminated') return 'gone';
    if (AUTOMATION_FAILURE_STATUSES.has(instance.status)) return this.starting.has(instanceId) ? 'starting' : 'failed';
    if (ASKING.has(instance.status)) return 'asking';
    // Held for a usage limit or its own background command: Harness or the session carries on by itself.
    if (!IDLE.has(instance.status) || instance.waitReason || this.deps.hasBackgroundWork(instanceId)) return 'working';
    // Harness marks a session idle before it sends the first prompt.
    if (this.starting.has(instanceId)) return 'starting';
    const due = this.turnDue.get(instanceId);
    if (due !== undefined && this.deps.now() - due < TURN_START_MS) return 'working';
    this.turnDue.delete(instanceId);
    return 'idle';
  }

  // Records

  private get store(): PlanQueueStore['setAside'] { return this.deps.store.setAside; }

  private patch(requestId: string, change: Partial<SetAsideRequestRecord>): void {
    this.store.patchRecord(requestId, (record) => ({ ...record, ...change }));
  }

  private problem(requestId: string, stage: Problem['stage'], message: string): void {
    const current = this.store.get(requestId)?.record.problem?.stage;
    // Trouble with a repair must not hide, or lift, what keeps the agent itself from going on.
    if ((stage === 'repairs' || stage === 'resume') && (current === 'start' || current === 'interrupted' || current === 'message')) return;
    this.patch(requestId, { problem: { stage, message, at: this.deps.now() } });
    this.touch(requestId);
  }

  private collect(): void {
    const { runs, repairs, requests } = this.changed;
    if (!runs.size && !repairs.size && !requests.size) return;
    const items = this.deps.store.capabilities.jobsOf([...repairs]);
    const ids = new Set([...requests, ...this.store.listFollowing([...runs], items).map((request) => request.id)]);
    for (const [requestId, watched] of this.watched) if ([...watched].some((runId) => runs.has(runId))) ids.add(requestId);
    runs.clear(); repairs.clear(); requests.clear();
    for (const id of ids) { this.unannounced.add(id); this.unchecked.add(id); }
  }
}
