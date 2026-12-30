/**
 * How every repair linked to a set of jobs stands, read in one go: the repairs a job waits on, those it once waited on,
 * and the repair a job is itself building. The page's progress, the follow-up and the Set aside agent all use this, so
 * they can't disagree about what a job is waiting for. Read only.
 */
import type { PlanQueueCapabilityGap } from '@contracts/schemas/plan-queue';
import { heldForOwner, onlyMergeLeft, wasLiveAt, type CapabilityOrigin, type CapabilityRepair } from './plan-queue-capability-store';
import { repairAsk } from './plan-queue-james-answers-store';
import { runHoldOf } from './plan-queue-run-breaker';
import { usageHoldOf } from './plan-queue-run-hold';
import { NO_CHANGE_LANDED } from './plan-queue-history-store';
import { isHeldForJames, isLandingWait, personCancelledRun, personEndedAt } from './plan-queue-state';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

/** What a job is doing. `queued` holds a place only: a run marked running says nothing about one of its jobs. */
export type JobActivity = 'queued' | 'working' | 'reviewing' | 'merging' | 'waiting-for-edits' | 'question' | 'paused' | 'set-aside' | 'landed' | 'ended' | 'gone';

export function jobActivity(item: PlanQueueItem | null | undefined, run: PlanQueueRun | null | undefined): JobActivity {
  if (!item || !run) return 'gone';
  if (item.state === 'landed') return 'landed';
  if (item.state === 'skipped' || item.discardedAt) return 'ended';
  if (item.state === 'parked') return 'set-aside';
  if (item.state === 'needs-answer' || item.question) return 'question';
  if (run.status === 'paused') return 'paused';
  // In a running run a held job starts again by itself, except one held for James to choose.
  if (item.heldAt != null) return isHeldForJames(item) ? 'paused' : 'queued';
  switch (item.state) {
    case 'preparing': case 'working': case 'fixing': return 'working';
    case 'verifying': return 'reviewing';
    case 'landing': return isLandingWait(item) ? 'waiting-for-edits' : 'merging';
    default: return 'queued';
  }
}

/** Why a job that holds a place cannot start yet, when it is more than waiting its turn. */
export interface JobHold { reason: string; next: string; needsJames: boolean }

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function jobHold(item: PlanQueueItem | null | undefined, run: PlanQueueRun | null | undefined): JobHold | null {
  if (!item || run?.status !== 'running') return null;
  const activity = jobActivity(item, run);
  if (activity === 'paused') return { reason: capital(item.detail ?? 'it is held for you to choose'), next: 'Decide which version of the plan to keep. Then cancel its run on this page and press Resume on the job.', needsJames: true };
  if (activity !== 'queued') return null;
  if (item.heldAt != null && item.remote?.awaySince) {
    return { reason: `${capital(item.remote.label)} went away while the job was on it.`, next: 'It carries on by itself when that computer is back, or from its last saved work after ten minutes.', needsJames: false };
  }
  const held = runHoldOf(run);
  if (held) {
    const reason = 'No new work is starting in its run, because three jobs failed the same way.';
    return held.gaveUp ? { reason: `${reason} The last error was: ${capital(held.error).slice(0, 400)}`, next: 'Harness has stopped trying. Fix the fault, then press Resume on its run.', needsJames: true }
      : { reason, next: 'Harness tries one job at a time and carries on once one works.', needsJames: false };
  }
  const usage = item.heldAt != null ? usageHoldOf(item.detail) : null;
  // Such as a busy or switched-off computer, a setting or a ticket that blocks this one.
  if (!usage) return item.detail?.startsWith('Waiting for ') ? { reason: item.detail, next: 'It starts by itself once that is settled.', needsJames: false } : null;
  return { reason: `${usage.kind === 'usage' ? 'Its provider has no usage left' : 'No account can start it yet'}${usage.nextTry ? `. Next try at ${usage.nextTry}` : ''}.`, next: 'It starts by itself when a place is free.', needsJames: false };
}

export const isHumanGap = (gap: PlanQueueCapabilityGap): boolean => gap.classification === 'human-authority' || gap.classification === 'human-input';

/** Moving by itself: nobody has to do anything for it to carry on. */
export const MOVING: ReadonlySet<JobActivity> = new Set<JobActivity>(['queued', 'working', 'reviewing', 'merging', 'waiting-for-edits']);

export interface CorrectiveWork {
  runId: string;
  jobs: { itemId: string; activity: JobActivity; hold: JobHold | null }[];
  /** Every job landed with an independent PASS, or found nothing left to change. */
  done: boolean;
  /** At least one job is still going, or waits for an answer or a pause to end. */
  open: boolean;
  /** Its jobs that are set aside, discarded or skipped. */
  halted: PlanQueueItem[];
}

export interface CapabilityLink {
  repair: CapabilityRepair;
  role: 'origin' | 'repair-job';
  /** This job's own checks; every check of the repair for its own job. */
  origins: CapabilityOrigin[];
  /** A check here is still to be proved. */
  open: boolean;
  /** Every job's checks, for a link of either role. */
  allOrigins: CapabilityOrigin[];
  /** Only a person can give what is missing. Nothing closes such a check when they have given it: see `asksPerson`. */
  human: boolean;
  /** What only a person can give and when that was last reported, whether or not James has answered since. */
  need: { gap: PlanQueueCapabilityGap; askedAt: number } | null;
  /** James has answered it, in words he typed after it was last reported. */
  answered: boolean;
  /** `computer` is set while its work runs on another one. */
  job: { itemId: string; activity: JobActivity; computer: string | null; hold: JobHold | null } | null;
  corrective: CorrectiveWork | null;
  /** When a person stopped, skipped or discarded its own job or the last work on what it still needs, or cancelled the run of either. Null for a repair that merged or has moved on since. */
  cancelledAt: number | null;
  /** What moves it on. `wait`: the queue does, by itself. */
  nextAction: 'wait' | 'authorise' | 'hand-over' | 'build-prerequisite' | 'resume-repair' | 'correct-repair' | 'recheck' | 'ask-james' | 'none';
}

export const openOrigin = (origin: CapabilityOrigin): boolean => origin.state !== 'passed' && origin.state !== 'withdrawn';

/** Of the corrective runs made for a repair, those that have not had their turn, oldest first, one shared with another repair last. */
const unusedRuns = (repair: CapabilityRepair, made: readonly PlanQueueRun[], shared: PlanQueueRun | null | undefined): PlanQueueRun[] =>
  [...made, ...(shared ? [shared] : [])].filter((run) => !repair.usedCorrectiveRuns?.includes(run.id));
const newestLive = (runs: readonly PlanQueueRun[]): PlanQueueRun | null => runs.filter((run) => run.status !== 'cancelled').at(-1) ?? null;

/** The corrective run now building what a repair needs: the newest one that has not had its turn and was not cancelled. */
export function correctiveRunOf(store: Pick<PlanQueueStore, 'getRun' | 'listCorrectiveRuns'>, repair: CapabilityRepair): PlanQueueRun | null {
  return newestLive(unusedRuns(repair, store.listCorrectiveRuns([repair.id]), repair.sharedCorrectiveRunId ? store.getRun(repair.sharedCorrectiveRunId) : null));
}

type CorrectiveWorkStore = Pick<PlanQueueStore, 'listItemsOfRuns'> & { history: Pick<PlanQueueStore['history'], 'landedWith'> };

/** How the work of each of these runs stands, by run. */
export function correctiveWorkOf(store: CorrectiveWorkStore, runs: readonly PlanQueueRun[]): Map<string, CorrectiveWork> {
  if (!runs.length) return new Map();
  const items = store.listItemsOfRuns(runs.map((run) => run.id)), unchanged = store.history.landedWith(items.map((item) => item.id), NO_CHANGE_LANDED);
  return new Map(runs.map((run) => [run.id, workOf(run, items.filter((item) => item.runId === run.id), unchanged)]));
}

function workOf(run: PlanQueueRun, items: readonly PlanQueueItem[], unchanged: ReadonlySet<string>): CorrectiveWork {
  const jobs = items.filter((item) => item.state !== 'skipped').map((item) => ({ itemId: item.id, activity: jobActivity(item, run), hold: jobHold(item, run) }));
  return {
    runId: run.id, jobs,
    done: jobs.length > 0 && items.every((item) => item.state === 'skipped' || (item.state === 'landed' && (item.verdict?.verdict === 'PASS' || unchanged.has(item.id)))),
    open: jobs.some(({ activity }) => MOVING.has(activity) || activity === 'question' || activity === 'paused'),
    halted: items.filter((item) => item.state === 'parked' || item.state === 'skipped'),
  };
}

function nextActionOf(repair: CapabilityRepair, open: boolean, human: boolean, answered: boolean, job: CapabilityLink['job'], corrective: CorrectiveWork | null): CapabilityLink['nextAction'] {
  if (!open || repair.state === 'cancelled' || repair.state === 'resolved') return 'none';
  if (human) return answered ? 'recheck' : 'ask-james';
  // A set-aside corrective job is followed itself, so the repair waits for that one.
  if (corrective?.open || corrective?.done || corrective?.jobs.some(({ activity }) => activity === 'set-aside')) return 'wait';
  if (heldForOwner(repair)) return 'correct-repair';
  if (repair.state === 'verifying-origin') return 'recheck';
  if (job?.activity === 'set-aside') return repair.furtherPrerequisite && !answered ? 'build-prerequisite' : 'resume-repair';
  if (job && job.activity !== 'gone') return 'wait';
  if (repair.gap.repairRepository && repair.gap.repairRepository !== repair.repository) return 'hand-over';
  return repair.state === 'waiting' ? 'authorise' : 'wait';
}

export type CapabilityLinkStore = CorrectiveWorkStore & Pick<PlanQueueStore, 'getItems' | 'getRuns' | 'listCorrectiveRuns'> & {
  history: Pick<PlanQueueStore['history'], 'lastMoves'>;
  capabilities: Pick<PlanQueueStore['capabilities'], 'linkedTo'>;
  jamesAnswers: Pick<PlanQueueStore['jamesAnswers'], 'forItems'>;
};

/** Every link of each job, oldest repair first. Passed and withdrawn checks stay in, marked closed. */
export function capabilityLinks(store: CapabilityLinkStore, itemIds: readonly string[]): Map<string, CapabilityLink[]> {
  const found = store.capabilities.linkedTo(itemIds);
  const items = new Map(store.getItems(itemIds).map((item) => [item.id, item]));
  const jobs = new Map(store.getItems(found.flatMap(({ repair }) => repair.repairItemId ? [repair.repairItemId] : [])).map((item) => [item.id, item]));
  const runs = new Map(store.getRuns([...new Set([...jobs.values()].map((item) => item.runId))]).map((run) => [run.id, run]));
  const waiting = found.filter(({ repair }) => repair.state === 'waiting').map(({ repair }) => repair);
  const made = waiting.length ? store.listCorrectiveRuns(waiting.map((repair) => repair.id)) : [];
  const shared = new Map(store.getRuns(waiting.flatMap((repair) => repair.sharedCorrectiveRunId ?? [])).map((run) => [run.id, run]));
  const correctiveRuns = new Map(waiting.map((repair) => [repair.id, unusedRuns(repair, made.filter((run) => run.config.correctsRepairId === repair.id), shared.get(repair.sharedCorrectiveRunId ?? ''))]));
  const current = new Map([...correctiveRuns].map(([id, all]) => [id, newestLive(all)]));
  const work = correctiveWorkOf(store, [...new Map([...current.values()].flatMap((run) => run ? [[run.id, run] as const] : [])).values()]);
  const halted = [...jobs.values(), ...[...work.values()].flatMap((entry) => entry.halted)].filter((item) => item.state === 'parked' || item.state === 'skipped');
  const moves = store.history.lastMoves(halted.map((item) => item.id));
  const endedAt = new Map(halted.map((item) => [item.id, personEndedAt(item, moves.get(item.id))]));
  const answers = [...store.jamesAnswers.forItems(found.flatMap(({ repair, origins }) => [...origins.map((origin) => origin.itemId), ...(repair.repairItemId ? [repair.repairItemId] : [])])).values()].flat();
  const answeredAt = (repairId: string, itemId: string | null): number => Math.max(0, ...answers.filter((answer) => answer.itemId === itemId && answer.ask === repairAsk(repairId)).map((answer) => answer.typedAt));
  const wanted = new Set(itemIds), links = new Map<string, CapabilityLink[]>();
  const add = (itemId: string, link: CapabilityLink): void => { links.set(itemId, [...links.get(itemId) ?? [], link]); };
  for (const { repair, origins } of found) {
    const item = repair.repairItemId ? jobs.get(repair.repairItemId) : undefined;
    const ownRun = item && runs.get(item.runId);
    const job = repair.repairItemId ? { itemId: repair.repairItemId, activity: jobActivity(item, ownRun), computer: item?.remote?.label ?? null, hold: jobHold(item, ownRun) } : null;
    const corrective = work.get(current.get(repair.id)?.id ?? '') ?? null, lastCorrective = correctiveRuns.get(repair.id)?.at(-1);
    const cancelled = [...[job?.activity === 'landed' ? undefined : ownRun, lastCorrective].filter(personCancelledRun).map((ended) => ended!.endedAt ?? 0),
      ...[job?.itemId ?? '', ...(corrective?.halted ?? []).map(({ id }) => id)].flatMap((id) => endedAt.get(id) ?? []).filter((at) => wasLiveAt(repair, at))];
    // Clearing away what is left of a repair that did its work, or had already been cancelled, stops nothing.
    const cancelledAt = cancelled.length && repair.state !== 'resolved' ? Math.max(...cancelled) : null;
    const link = (role: CapabilityLink['role'], own: CapabilityOrigin[]): CapabilityLink => {
      const needed = (origin: CapabilityOrigin): boolean => {
        const waiting = role === 'origin' ? items.get(origin.itemId) : undefined;
        return openOrigin(origin) && !(waiting && onlyMergeLeft(origin, waiting));
      };
      const open = own.some(needed) && repair.state !== 'cancelled' && repair.state !== 'resolved';
      const { prerequisite } = repair, forRepair = prerequisite !== undefined && isHumanGap(prerequisite.gap);
      const need = forRepair ? { gap: prerequisite.gap, askedAt: prerequisite.reportedAt }
        : isHumanGap(repair.gap) ? { gap: own[0]?.gap ?? repair.gap, askedAt: Math.max(repair.createdAt, ...own.map((origin) => origin.reportedBy.at)) } : null;
      // Jobs that share a repair can each have asked for something different, so each counts only the answers given for it.
      const answered = need !== null && (forRepair ? [repair.repairItemId ?? null] : own.map((origin) => origin.itemId)).every((itemId) => answeredAt(repair.id, itemId) > need.askedAt);
      // What a repair needed is given to the repair, which carries on with it. A job's own need is proved by its next check.
      const human = need !== null && !(answered && forRepair);
      return { repair, role, origins: own, allOrigins: origins, open, human, need, answered, job, corrective, cancelledAt, nextAction: nextActionOf(repair, open, human, answered, job, corrective) };
    };
    for (const itemId of new Set(origins.map((origin) => origin.itemId))) if (wanted.has(itemId)) add(itemId, link('origin', origins.filter((origin) => origin.itemId === itemId)));
    if (repair.repairItemId && wanted.has(repair.repairItemId)) add(repair.repairItemId, link('repair-job', origins));
  }
  return links;
}
