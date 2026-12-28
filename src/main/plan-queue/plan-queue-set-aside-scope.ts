/**
 * What the session sorting out a project's Set aside list may act on, checked before every effect.
 *
 * That session is the agent Harness started for James's press, or any session he told to take the list over. While Harness
 * follows a press, it may act only on the jobs that press covered, the repairs and corrective work linked to them, and
 * other attempts at the same documents. The right belongs to one session and one press: it ends when James stops the
 * follow-up, every job has an outcome, or another session takes over. A turn James's own typed message started is his
 * instruction, so it keeps the session's ordinary rights unless he pressed Stop, or moved the list, after typing it. So
 * does an agent from before presses were recorded. A session that took the list over is limited only on the list's own
 * jobs: the rest of what it does has nothing to do with the list.
 */
import { resolve } from 'node:path';
import { normalizeChecklistFolder, type PlanQueueControlPayload } from '@contracts/schemas/plan-queue';
import { pathCompareKey } from '../util/path-helpers';
import { describePersonTurnRefusal, type PersonTurnCheck } from '../instance/input-turn-registry';
import { getLogger } from '../logging/logger';
import { isExactPlanQueueSelection } from './plan-queue-discovery-paths';
import type { PlanQueueSetAsideFollowUp } from './plan-queue-set-aside-follow-up';
import { loadSetAsideFacts, stoppedIn } from './plan-queue-set-aside-facts';
import { planCorrectiveRun, shareCorrectiveRun } from './plan-queue-set-aside-prerequisites';
import { failureCause, MAX_TRIES, setAsideKey, type SetAsideJobFacts } from './plan-queue-set-aside-progress';
import type { SetAsideRequest } from './plan-queue-set-aside-store';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

const logger = getLogger('PlanQueueSetAsideScope');
const TAKE_OVER_HINT = 'James can send a message here telling this session to take over sorting the list, or use the Set aside tab on the Plan Queue page.';
const MOVED = 'James told another session to take over sorting out this project while this call was under way, so nothing more was done';

export interface SetAsideScopeDeps {
  store: PlanQueueStore;
  followUp: Pick<PlanQueueSetAsideFollowUp, 'requestsFor' | 'leftAt' | 'ownerOf' | 'leads' | 'followLinked' | 'addLinked' | 'settleAttempt' | 'attempts' | 'touch'>;
  folderOf(instanceId: string): string | undefined;
  checkPersonTurn(instanceId: string): PersonTurnCheck;
  now(): number;
}

type Action = PlanQueueControlPayload['action'];

/** One control by a session, from the check that allows it to the queue's record of it. */
export interface SetAsideAttempt {
  /** The session acts for the press, so it may act only on the press's own jobs. False in its reply to James's typed message. */
  limited: boolean;
  /** Asked again by the queue after each of its own waits. */
  allowed(): boolean;
  /** Throws when nothing was done to the job because the agent lost its right to while the queue was getting it ready. */
  assertMoved(): void;
  end(): void;
}

/** What `plan_queue_start` does for an agent that is following a press; `sharedRunId`: the work is already under way elsewhere. */
export interface SetAsideStart { correctsRepairId?: string; sharedRunId?: string; recheck(): void; started(runId: string): void; end(): void }

export class PlanQueueSetAsideScope {
  /** Per session, each job as it stood when the agent last read it: a reason may be given only for what it has seen. */
  private readonly read = new Map<string, Map<string, string>>();
  private readonly correcting = new Set<string>();

  constructor(private readonly deps: SetAsideScopeDeps) {}

  /**
   * The open request that limits this caller, or null for a caller with no such limit. Throws once its right has ended.
   * An ordinary session can have had several lists: `touches` picks those that what it is doing has to do with.
   */
  requestOf(caller: string | undefined, touches: (request: SetAsideRequest) => boolean = () => true): SetAsideRequest | null {
    if (caller === undefined) return null;
    const requests = this.deps.followUp.requestsFor(caller);
    for (const request of this.deps.folderOf(caller) === undefined ? requests.filter(touches) : requests) {
      const limits = this.limiting(caller, request);
      // Its open list, which comes first, gives it the right to act whatever happened to its others.
      if (limits || (request.state === 'open' && this.deps.followUp.leftAt(request, caller) === null)) return limits;
    }
    return null;
  }

  private limiting(caller: string, request: SetAsideRequest): SetAsideRequest | null {
    const person = this.deps.checkPersonTurn(caller), stopped = request.state === 'stopped';
    const endedAt = stopped ? request.endedAt : this.deps.followUp.leftAt(request, caller);
    if (person.ok && (endedAt === null || endedAt < person.typedAt)) return null;
    // A list with nothing left to do limits only the agent started for it.
    if (request.state === 'finished' && this.deps.folderOf(caller) === undefined) return null;
    const refuse = (what: string): never => {
      logger.info('Refused a session that was sorting out a project', { caller, folder: request.folder, state: request.state, reason: person.ok ? 'typed-before-that' : person.reason });
      throw new Error(`${what}. ${person.ok ? 'He did that after he typed the message this reply answers, so ask him to send a new one if he still wants it' : describePersonTurnRefusal(person.reason, TAKE_OVER_HINT)}`);
    };
    if (stopped) return refuse('James stopped Harness following this project, so this session may not act on its jobs any more');
    if (request.state === 'finished') return refuse('Every job from James\'s press has an outcome, so there is nothing left for this session to act on by itself');
    if (this.deps.followUp.ownerOf(request, caller) !== caller) return refuse('Another session is now sorting out this project, so this one may not act on its jobs by itself');
    return request;
  }

  /** The open list this session is sorting out, whoever started its turn; null when it has none. */
  owned(caller: string): SetAsideRequest | null {
    return this.deps.followUp.requestsFor(caller).find((request) => request.state === 'open' && this.deps.followUp.ownerOf(request, caller) === caller) ?? null;
  }

  /** The folder whose list this session may read and clear. Throws, with the reason and what James can do, for any other session. */
  folderFor(caller: string): string {
    const folder = this.deps.folderOf(caller) ?? this.owned(caller)?.folder;
    if (folder !== undefined) return folder;
    this.requestOf(caller);
    throw new Error(this.notSorting(caller));
  }

  notSorting(caller: string): string {
    const person = this.deps.checkPersonTurn(caller);
    logger.info('Refused a session that has no set-aside list', { caller, reason: person.ok ? 'not-taken-over' : person.reason });
    return `This session is not sorting out a Set aside list. ${person.ok ? 'If James\'s message asks for that, call plan_queue_set_aside_take_over first' : describePersonTurnRefusal(person.reason, TAKE_OVER_HINT)}`;
  }

  /** True when a session that took the list over is acting on one of the list's jobs, or on any of the project's in its reply to James: it has the agent's rights to it. */
  sortsOut(caller: string | undefined, item: PlanQueueItem): boolean {
    const request = caller === undefined || this.deps.folderOf(caller) !== undefined ? null : this.owned(caller);
    if (request === null) return false;
    return this.holds(request, item) || (this.deps.checkPersonTurn(caller!).ok && this.deps.store.getRun(item.runId)?.workspaceCwd === request.folder);
  }

  /** Throws once James has moved a list away from the caller since a call of its own began. */
  assertKept(caller: string, since: number): void {
    if (this.lostSince(caller, since, () => true)) this.moved(caller);
  }

  private moved(caller: string): never {
    logger.info('Stopped a call because the list moved to another session while it was under way', { caller });
    throw new Error(MOVED);
  }

  /** For a call that acts more than once or waits its turn: throws, each time it is asked, once the list has moved away since now. */
  watchKept(caller: string): () => void {
    const since = this.deps.now();
    return () => { this.assertKept(caller, since); };
  }

  /** The same for one whole run. Throws now if the caller may not do this at all. */
  watchRun(caller: string, run: () => PlanQueueRun, action: Action): () => void {
    const since = this.deps.now(), assertAllowed = (): void => { this.assertRun(caller, run(), action, since); };
    assertAllowed();
    return assertAllowed;
  }

  /** James moved the list with this job on it away from the caller at or after `since`. */
  private lostSince(caller: string, since: number, touches: (request: SetAsideRequest) => boolean): boolean {
    return this.deps.store.setAside.listLatest().some((request) => (this.deps.followUp.leftAt(request, caller) ?? -1) >= since && touches(request));
  }

  /**
   * For a caller the press does not limit: the call still changes nothing once James has moved the job's list to another
   * session, even when it began before that.
   */
  private unlessMoved(caller: string, item: PlanQueueItem, since: number): SetAsideAttempt {
    let lost = false;
    return {
      limited: false,
      allowed: () => !(lost ||= this.lostSince(caller, since, (request) => this.holds(request, item))),
      assertMoved: () => { if (lost) this.moved(caller); },
      end: () => undefined,
    };
  }

  /** Throws once a call that began at `since` may change nothing more. */
  assertActive(caller: string, since: number): void {
    this.requestOf(caller);
    this.assertKept(caller, since);
  }

  /** Throws unless the caller may act on this job. */
  assertItem(caller: string | undefined, item: PlanQueueItem): SetAsideRequest | null {
    const request = this.requestOf(caller, (own) => this.holds(own, item));
    if (!request) return null;
    if (!this.covers(request, item)) {
      throw new Error('This job is not one James\'s press covered, a repair linked to one, or another attempt at the same document. Leave it alone. James can add it by pressing Sort out again');
    }
    const member = this.deps.store.setAside.member(request.id, item.id)!;
    if (!this.deps.followUp.leads(request, { member, run: this.deps.store.getRun(item.runId) })) throw new Error('Another project\'s agent is dealing with this shared job. Leave it alone');
    if (this.stopped(request, item.id)) throw new Error('James stopped this job, or work it was waiting for, after he pressed the button, so leave the job as it is. He can include it again by pressing Sort out');
    return request;
  }

  stoppedByJames(caller: string, item: PlanQueueItem): boolean {
    const request = this.requestOf(caller, (own) => this.holds(own, item));
    return !!request && this.stopped(request, item.id);
  }

  private stopped(request: SetAsideRequest, itemId: string): boolean {
    return stoppedIn(this.deps.store, request.id, itemId);
  }

  /**
   * Whole-run actions reach jobs the press did not cover, so the agent may only take over a run that holds covered work
   * or first reported one of its repairs. Pausing, resuming, cancelling, moving and rerouting stay with James.
   */
  assertRun(caller: string | undefined, run: PlanQueueRun, action: Action, since = Infinity): void {
    if (caller === undefined) return;
    const request = this.requestOf(caller, (own) => this.limitsRun(own, run, caller));
    if (this.lostSince(caller, since, (other) => this.touchesRun(other, run))) this.moved(caller);
    if (!request) return;
    if (action !== 'adopt' && action !== 'request-handover') throw new Error('While Harness follows James\'s press, only James pauses, resumes, cancels, moves or reroutes a whole run. Act on its jobs one at a time');
    if (this.touchesRun(request, run)) return;
    throw new Error('That run holds none of the jobs James\'s press covered. Leave it alone');
  }

  /** For a session with no folder marker. A run it owns itself is its own to control, until it has lost the list. */
  private limitsRun(request: SetAsideRequest, run: PlanQueueRun, caller: string): boolean {
    return (run.parentInstanceId !== caller || this.deps.followUp.leftAt(request, caller) !== null) && this.touchesRun(request, run);
  }

  private touchesRun(request: SetAsideRequest, run: PlanQueueRun): boolean {
    if (this.coveredIn(request, run).length) return true;
    const members = this.deps.store.setAside.members(request.id).map((member) => member.itemId);
    return this.deps.store.capabilities.linkedTo(members).some(({ repair }) => repair.sourceRunId === run.id || repair.repairRunId === run.id);
  }

  /** The run's jobs this caller may have repairs built for; undefined when it is not limited. */
  repairableIn(caller: string, run: PlanQueueRun, since = Infinity): string[] | undefined {
    const request = this.requestOf(caller, (own) => this.limitsRun(own, run, caller));
    if (this.lostSince(caller, since, (other) => this.touchesRun(other, run))) this.moved(caller);
    if (!request) return undefined;
    const covered = this.coveredIn(request, run);
    if (!covered.length) throw new Error('That run holds none of the jobs James\'s press covered, so no repair may be allowed there');
    return covered;
  }

  private coveredIn(request: SetAsideRequest, run: PlanQueueRun): string[] {
    const members = new Set(this.deps.store.setAside.members(request.id).map((member) => member.itemId));
    return this.deps.store.listItems(run.id).filter((item) => members.has(item.id)).map((item) => item.id);
  }

  private covers(request: SetAsideRequest, item: PlanQueueItem): boolean {
    const { setAside } = this.deps.store;
    if (setAside.member(request.id, item.id)) return true;
    this.deps.followUp.followLinked(request);
    if (!this.holds(request, item)) return false;
    this.deps.followUp.addLinked(request.id, [item]);
    return true;
  }

  /** The list has this job, or another attempt at the same document. Changes nothing. */
  private holds(request: SetAsideRequest, item: PlanQueueItem): boolean {
    const { setAside } = this.deps.store;
    if (setAside.member(request.id, item.id)) return true;
    const folder = this.deps.store.getRun(item.runId)?.workspaceCwd;
    return setAside.members(request.id).some((member) => member.sourceKind === (item.sourceKind ?? 'markdown') && member.sourceRef === item.sourceRef
      // A job for the whole document overlaps a job for any of its steps.
      && (member.section === null || item.section == null || member.section === item.section)
      && this.deps.store.getRun(member.runId)?.workspaceCwd === folder);
  }

  /**
   * Checks one control that changes a job's work and, for a restart, counts it. The same unchanged failure is restarted twice, however many turns,
   * sessions or presses it takes; merging without the final checks is one further way out, once. The intent is saved
   * first, so a crash can't hide a restart that took effect. `since`: when the call began, before any wait of its own.
   */
  begin(caller: string | undefined, action: Action | 'answer', item: PlanQueueItem, since = this.deps.now()): SetAsideAttempt | null {
    if (caller === undefined) return null;
    const request = this.assertItem(caller, item);
    if (this.lostSince(caller, since, (other) => this.holds(other, item))) this.moved(caller);
    if (!request) return this.unlessMoved(caller, item, since);
    const allowed = (): boolean => { try { return this.requestOf(caller)?.id === request.id && !this.stopped(request, item.id); } catch { return false; } };
    const assertMoved = (): void => {
      const now = this.deps.store.getItem(item.id);
      if (now?.state !== 'parked' || now.discardedAt) return;
      this.assertItem(caller, now);
      throw new Error('Nothing was done to the job. Read it again before trying anything else');
    };
    if (action === 'answer' || action === 'restore-discarded') {
      let lost = false;
      return { limited: true, allowed: () => !(lost ||= !allowed()), assertMoved: () => { if (lost) { this.assertItem(caller, item); this.moved(caller); } }, end: () => this.deps.followUp.touch(request.id) };
    }
    if (action === 'discard-item') return { limited: true, allowed, assertMoved, end: () => this.deps.followUp.touch(request.id) };
    if (action !== 'resume-item' && action !== 'retry-landing' && action !== 'land-anyway') return null;
    const facts = loadSetAsideFacts(this.deps.store, request.id).find(({ member }) => member.itemId === item.id)!;
    const cause = failureCause(facts), tries = facts.member.record.tries?.[cause] ?? 0;
    if (tries >= (action === 'land-anyway' ? MAX_TRIES + 1 : MAX_TRIES)) {
      throw new Error(`This job has been restarted ${tries} times and the same thing still fails. Find the cause. If you can fix it, commit the fix and report cause-fixed with plan_queue_set_aside_report, then resume the job. Otherwise report what has to change`);
    }
    if (this.deps.followUp.attempts.has(item.id)) throw new Error('This job is already being restarted');
    this.deps.followUp.attempts.add(item.id);
    this.deps.store.setAside.patchMember(request.id, item.id, (record) => ({ ...record, pending: { cause, move: facts.lastMove?.id ?? null } }));
    return {
      limited: true, allowed, assertMoved,
      end: () => {
        this.deps.followUp.attempts.delete(item.id);
        this.deps.followUp.settleAttempt(request.id, item.id, this.deps.store.history.lastMoves([item.id]).get(item.id)?.id ?? null);
        this.deps.followUp.touch(request.id);
      },
    };
  }

  /**
   * A run the agent starts for the jobs it follows: one named document, in this project or in a repository one of their
   * repairs names. Its jobs are followed from the start, so the new work can't drop out of sight.
   */
  prepareStart(caller: string, input: { workspaceCwd?: string; glob?: string; correctsItemId?: string }): SetAsideStart | null {
    const since = this.deps.now(), sorting = this.owned(caller);
    const notMoved = (): void => { this.assertKept(caller, since); };
    if (input.correctsItemId !== undefined && this.deps.folderOf(caller) === undefined && !sorting) throw new Error(this.notSorting(caller));
    const documentIn = (folder: string): string => resolve(input.workspaceCwd ?? folder, input.glob?.trim() ?? '');
    /** The run could build one of the list's documents: it names one, or names no single document in the list's project. */
    const reaches = ({ id, folder, state }: SetAsideRequest): boolean => isExactPlanQueueSelection(input.glob)
      ? this.deps.store.setAside.members(id).some((member) => pathCompareKey(member.sourceRef) === pathCompareKey(documentIn(folder)))
      : state === 'open' && (input.workspaceCwd === undefined || normalizeChecklistFolder(input.workspaceCwd) === normalizeChecklistFolder(folder));
    const request = this.requestOf(caller, input.correctsItemId === undefined ? reaches : undefined);
    if (!request && input.correctsItemId === undefined) return sorting && { recheck: notMoved, started: () => undefined, end: () => undefined };
    const document = (): string => documentIn(request!.folder);
    if (request) {
      if (!isExactPlanQueueSelection(input.glob)) throw new Error('While Harness follows James\'s press, a run you start must name one document: pass its path as glob');
      const allowed = [request.folder, ...loadSetAsideFacts(this.deps.store, request.id).flatMap(({ links }) => links)
        .flatMap(({ repair }) => [repair.repository, repair.gap.repairRepository, repair.prerequisite?.gap.repairRepository])].flatMap((folder) => folder ? [normalizeChecklistFolder(folder)] : []);
      if (input.workspaceCwd !== undefined && !allowed.includes(normalizeChecklistFolder(input.workspaceCwd))) throw new Error('A run may start only in this project or in a repository named by a repair of one of its jobs');
      if (input.correctsItemId === undefined) this.assertMayStart(request, document());
    }
    let correctsRepairId: string | undefined;
    if (input.correctsItemId !== undefined) {
      const item = this.deps.store.getItem(input.correctsItemId);
      if (!item) throw new Error('corrects_item_id is not a Plan Queue job');
      this.assertItem(caller, item);
      const plan = planCorrectiveRun(this.deps.store, item.id);
      if (this.correcting.has(plan.repairId)) throw new Error('A run for that repair is already being started');
      if (plan.share) {
        shareCorrectiveRun(this.deps.store, plan.repairId, plan.share.runId);
        return { sharedRunId: plan.share.runId, recheck: () => undefined, started: () => undefined, end: () => undefined };
      }
      correctsRepairId = plan.repairId;
      // A shared run that came to nothing must not stand in front of this one.
      const repair = this.deps.store.capabilities.get(correctsRepairId)!;
      if (repair.sharedCorrectiveRunId) this.deps.store.capabilities.save({ ...repair, sharedCorrectiveRunId: undefined });
      this.correcting.add(correctsRepairId);
    }
    return {
      ...(correctsRepairId ? { correctsRepairId } : {}),
      recheck: () => {
        notMoved();
        if (request && this.requestOf(caller)?.id !== request.id) throw new Error('James changed what this session may act on while the run was being prepared');
        if (input.correctsItemId === undefined) return request ? this.assertMayStart(request, document()) : undefined;
        this.assertItem(caller, this.deps.store.getItem(input.correctsItemId)!);
        // Another repair's run for the same thing may have started since.
        const { repairId, share } = planCorrectiveRun(this.deps.store, input.correctsItemId);
        if (!share) return;
        shareCorrectiveRun(this.deps.store, repairId, share.runId);
        throw new Error(`Run ${share.runId} started building the same thing for another repair meanwhile, so no second run was started. Harness resumes this repair by itself when that run has merged`);
      },
      started: (runId) => { if (request) this.deps.followUp.addLinked(request.id, this.deps.store.listItems(runId)); },
      end: () => { if (correctsRepairId) this.correcting.delete(correctsRepairId); },
    };
  }

  /** A fresh run of a document the press already covers: never of one James cancelled since, and as limited as any other restart. */
  private assertMayStart(request: SetAsideRequest, document: string): void {
    const same = this.deps.store.setAside.members(request.id).filter((member) => pathCompareKey(member.sourceRef) === pathCompareKey(document));
    if (same.some((member) => this.stopped(request, member.itemId))) throw new Error('James stopped the job for that document, or work it was waiting for, after he pressed the button, so do not start it again. He can include it again by pressing Sort out');
    const started = same.filter((member) => member.role === 'linked' && (this.deps.store.getItem(member.itemId)?.createdAt ?? 0) >= request.startedAt);
    if (started.length >= MAX_TRIES) throw new Error(`That document has been started again ${started.length} times since James's press. Deal with the job it already has, or report what has to change`);
  }

  /**
   * The list's jobs for the session sorting it out, and whether it may act on nothing else now. `facts` is null for an
   * agent whose list has ended, in its reply to James. A shared job another project's agent deals with is left out.
   */
  followed(caller: string): { facts: SetAsideJobFacts[] | null; limited: boolean } {
    const limited = this.requestOf(caller) !== null;
    return { facts: this.owned(caller) && this.sorting(caller).facts, limited };
  }

  /** Every job on the list this session is sorting out, in any of its turns. Throws, with the reason, for any other session. */
  sorting(caller: string): { request: SetAsideRequest; facts: SetAsideJobFacts[] } {
    const request = this.owned(caller);
    if (!request) { this.requestOf(caller); throw new Error(this.notSorting(caller)); }
    return { request, facts: this.deps.followUp.followLinked(request).filter((entry) => this.deps.followUp.leads(request, entry)) };
  }

  noteRead(caller: string, facts: readonly SetAsideJobFacts[]): void {
    const seen = this.read.get(caller) ?? new Map<string, string>();
    for (const entry of facts) seen.set(entry.member.itemId, setAsideKey(entry));
    this.read.set(caller, seen);
  }

  hasRead(caller: string, facts: SetAsideJobFacts): boolean { return this.read.get(caller)?.get(facts.member.itemId) === setAsideKey(facts); }

  noteCleared(caller: string, itemId: string, held: 'nothing' | 'nothing-new'): void {
    const request = this.owned(caller);
    if (request) this.deps.store.setAside.patchMember(request.id, itemId, (record) => ({ ...record, cleared: held }));
  }
}
