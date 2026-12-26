/**
 * What a project's Set aside agent may act on, checked before every effect.
 *
 * While Harness follows a press, the agent may act only on the jobs that press covered, the repairs and corrective work
 * linked to them, and other attempts at the same documents. The right belongs to one session and one press: it ends when
 * James stops the follow-up, every job has an outcome, or another session takes over. A turn James's own typed message
 * started is his instruction, so it keeps the agent's ordinary rights unless he pressed Stop after typing it, as does an
 * agent from before presses were recorded.
 */
import { resolve } from 'node:path';
import { normalizeChecklistFolder, type PlanQueueControlPayload } from '@contracts/schemas/plan-queue';
import { pathCompareKey } from '../util/path-helpers';
import type { PersonTurnCheck } from '../instance/input-turn-registry';
import { isExactPlanQueueSelection } from './plan-queue-discovery-paths';
import type { PlanQueueSetAsideFollowUp } from './plan-queue-set-aside-follow-up';
import { loadSetAsideFacts, stoppedIn } from './plan-queue-set-aside-facts';
import { planCorrectiveRun, shareCorrectiveRun } from './plan-queue-set-aside-prerequisites';
import { failureCause, MAX_TRIES, setAsideKey, type SetAsideJobFacts } from './plan-queue-set-aside-progress';
import type { SetAsideRequest } from './plan-queue-set-aside-store';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

export interface SetAsideScopeDeps {
  store: PlanQueueStore;
  followUp: Pick<PlanQueueSetAsideFollowUp, 'ownerOf' | 'leads' | 'followLinked' | 'addLinked' | 'settleAttempt' | 'attempts' | 'touch'>;
  folderOf(instanceId: string): string | undefined;
  checkPersonTurn(instanceId: string): PersonTurnCheck;
}

type Action = PlanQueueControlPayload['action'];

/** One control by the agent, from the check that allows it to the queue's record of it. */
export interface SetAsideAttempt {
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

  /** The open request that limits this caller, or null for a caller with no such limit. Throws once its right has ended. */
  requestOf(caller: string | undefined): SetAsideRequest | null {
    const folder = caller === undefined ? undefined : this.deps.folderOf(caller);
    if (caller === undefined || folder === undefined) return null;
    const request = this.deps.store.setAside.latest(folder), person = this.deps.checkPersonTurn(caller);
    if (!request || (person.ok && !(request.state === 'stopped' && request.endedAt !== null && request.endedAt >= person.typedAt))) return null;
    if (request.state === 'stopped') throw new Error('James stopped Harness following this project, so this session may not act on its jobs any more. End your turn now');
    if (request.state === 'finished') throw new Error('Every job from James\'s press has an outcome, so there is nothing left for this session to act on. End your turn now');
    if (this.deps.followUp.ownerOf(request, caller) !== caller) throw new Error('Another session is now sorting out this project, so this one may not act on its jobs. End your turn now');
    return request;
  }

  /** Throws unless the caller may act on this job. */
  assertItem(caller: string | undefined, item: PlanQueueItem): SetAsideRequest | null {
    const request = this.requestOf(caller);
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
    const request = this.requestOf(caller);
    return !!request && this.stopped(request, item.id);
  }

  private stopped(request: SetAsideRequest, itemId: string): boolean {
    return stoppedIn(this.deps.store, request.id, itemId);
  }

  /**
   * Whole-run actions reach jobs the press did not cover, so the agent may only take over a run that holds covered work
   * or first reported one of its repairs. Pausing, resuming, cancelling, moving and rerouting stay with James.
   */
  assertRun(caller: string | undefined, run: PlanQueueRun, action: Action): void {
    const request = this.requestOf(caller);
    if (!request) return;
    if (action !== 'adopt' && action !== 'request-handover') throw new Error('While Harness follows James\'s press, only James pauses, resumes, cancels, moves or reroutes a whole run. Act on its jobs one at a time');
    if (this.coveredIn(request, run).length) return;
    const members = this.deps.store.setAside.members(request.id).map((member) => member.itemId);
    if (this.deps.store.capabilities.linkedTo(members).some(({ repair }) => repair.sourceRunId === run.id || repair.repairRunId === run.id)) return;
    throw new Error('That run holds none of the jobs James\'s press covered. Leave it alone');
  }

  /** The run's jobs this caller may have repairs built for; undefined when it is not limited. */
  repairableIn(caller: string, run: PlanQueueRun): string[] | undefined {
    const request = this.requestOf(caller);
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
    if (setAside.member(request.id, item.id)) return true;
    const folder = this.deps.store.getRun(item.runId)?.workspaceCwd;
    const sameWork = setAside.members(request.id).some((member) => member.sourceKind === (item.sourceKind ?? 'markdown') && member.sourceRef === item.sourceRef
      // A job for the whole document overlaps a job for any of its steps.
      && (member.section === null || item.section == null || member.section === item.section)
      && this.deps.store.getRun(member.runId)?.workspaceCwd === folder);
    if (sameWork) this.deps.followUp.addLinked(request.id, [item]);
    return sameWork;
  }

  /**
   * Checks one control that changes a job's work and, for a restart, counts it. The same unchanged failure is restarted twice, however many turns,
   * sessions or presses it takes; merging without the final checks is one further way out, once. The intent is saved
   * first, so a crash can't hide a restart that took effect.
   */
  begin(caller: string | undefined, action: Action, item: PlanQueueItem): SetAsideAttempt | null {
    const request = this.assertItem(caller, item);
    if (!request) return null;
    const allowed = (): boolean => { try { return this.requestOf(caller)?.id === request.id && !this.stopped(request, item.id); } catch { return false; } };
    const assertMoved = (): void => {
      const now = this.deps.store.getItem(item.id);
      if (now?.state !== 'parked' || now.discardedAt) return;
      this.assertItem(caller, now);
      throw new Error('Nothing was done to the job. Read it again before trying anything else');
    };
    if (action === 'discard-item') return { allowed, assertMoved, end: () => this.deps.followUp.touch(request.id) };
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
      allowed, assertMoved,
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
    const request = this.requestOf(caller);
    if (input.correctsItemId !== undefined && this.deps.folderOf(caller) === undefined) throw new Error('corrects_item_id is only for the agent started from the Set aside tab on the Plan Queue page');
    if (!request && input.correctsItemId === undefined) return null;
    const document = (): string => resolve(input.workspaceCwd ?? request!.folder, input.glob!.trim());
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

  /** The jobs the caller deals with; null when it is not limited. A shared job another project's agent deals with is left out. */
  followed(caller: string): SetAsideJobFacts[] | null {
    const request = this.requestOf(caller);
    return request && this.deps.followUp.followLinked(request).filter((entry) => this.deps.followUp.leads(request, entry));
  }

  noteRead(caller: string, facts: readonly SetAsideJobFacts[]): void {
    const seen = this.read.get(caller) ?? new Map<string, string>();
    for (const entry of facts) seen.set(entry.member.itemId, setAsideKey(entry));
    this.read.set(caller, seen);
  }

  hasRead(caller: string, facts: SetAsideJobFacts): boolean { return this.read.get(caller)?.get(facts.member.itemId) === setAsideKey(facts); }

  noteCleared(caller: string, itemId: string, held: 'nothing' | 'nothing-new'): void {
    const request = this.requestOf(caller);
    if (request) this.deps.store.setAside.patchMember(request.id, itemId, (record) => ({ ...record, cleared: held }));
  }
}
