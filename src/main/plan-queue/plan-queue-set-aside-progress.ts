/**
 * How the jobs one press covered stand, worked out from the queue's own records: pure, so the page, the project's agent
 * and the follow-up all get the same answer. It never reads a status out of prose, and a job nobody has acted on says so.
 */
import { createHash } from 'node:crypto';
import type { PlanQueueSetAsideJob, PlanQueueSetAsideProgress, PlanQueueSetAsideQuestion, PlanQueueSetAsideRepair, PlanQueueSetAsideStatus } from '@contracts/schemas/plan-queue';
import { planQueueDocumentLabel, planQueueWaitsForTicketAnswer, stripAbsolutePaths } from '../../shared/utils/plan-queue-item-display';
import { countSetAsideGroups, SET_ASIDE_SETTLED_GROUPS, SET_ASIDE_STATUS, SET_ASIDE_STATUS_ORDER, setAsideHeadline } from '../../shared/utils/plan-queue-set-aside-status';
import { isSpareTimeRun, SPARE_TIME_APPROVE_AGAIN } from '../../shared/utils/spare-time-run';
import { heldForOwner, REPAIR_NEEDS_AUTHORITY } from './plan-queue-capability-store';
import { isHumanGap, jobActivity, jobHold, type CapabilityLink, type CorrectiveWork, type JobActivity, type JobHold } from './plan-queue-capability-links';
import type { JamesAnswer } from './plan-queue-james-answers-store';
import type { PlanQueueItemEvent } from './plan-queue-history-store';
import type { SetAsideMember, SetAsideRequest } from './plan-queue-set-aside-store';
import { personCancelledRun, personEndedAt } from './plan-queue-state';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

/** An agent is handed the same unchanged job at most this often: with the rest, by name, and once more in a fresh session. */
export const MAX_ASKS = 3;
/** The agent may resume, or send to merge again, one job this often while the same thing keeps failing. */
export const MAX_TRIES = 2;

export interface SetAsideJobFacts {
  member: SetAsideMember;
  /** Null when the queue no longer holds the job. */
  item: PlanQueueItem | null;
  run: PlanQueueRun | null;
  lastMove: PlanQueueItemEvent | null;
  links: readonly CapabilityLink[];
  label: string;
  /** A newer attempt at the same document merged. */
  landedLater: boolean;
  /** A newer attempt at the same document is under way. */
  triedAgain: boolean;
  /** It landed with nothing to merge, because its worker found the work already there. */
  landedUnchanged: boolean;
  /** It was merged without the final checks, so a PASS it holds may be for older work. */
  landedAnyway: boolean;
  /** When James or an agent, not Harness itself, last resumed it. */
  resumedAt: number | null;
  /** The earlier step of its plan that has to merge before this queued one can start. */
  waitsForStep: number | null;
  /** Why the place its work comes from, such as Linear, keeps it from starting. */
  sourceHold: JobHold | null;
  /** What James has answered about this job, oldest first. */
  answers: readonly JamesAnswer[];
  /** The job the agent said this one waits for; `move` is its last move once it has ended, null while it is under way. */
  waitsFor: { label: string; endedMove: string | null } | null;
}

export interface SetAsideAgentFacts {
  instanceId: string | null;
  status: PlanQueueSetAsideProgress['agent']['status'];
}

const clip = (text: string, max = 1500): string => { const plain = stripAbsolutePaths(text).trim(); return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain; };
const sentence = (text: string): string => /[.!?…]$/.test(text) ? text : `${text}.`;
export const setAsideDocumentKey = (member: Pick<SetAsideMember, 'sourceKind' | 'sourceRef'>): string => `${member.sourceKind}:${member.sourceRef}`;

/** A person stopped, skipped or discarded the job, or cancelled its run, after the press, whether or not it was already set aside. Only another press takes that back. */
export function stoppedSincePress({ item, run, member, lastMove }: Pick<SetAsideJobFacts, 'item' | 'run' | 'member' | 'lastMove'>): boolean {
  if (!item) return false;
  return (personEndedAt(item, lastMove) ?? 0) > member.addedAt || (item.state === 'parked' && personCancelledRun(run) && (run!.endedAt ?? 0) > member.addedAt);
}

const cancelledSincePress = (link: CapabilityLink, member: Pick<SetAsideMember, 'addedAt'>): boolean => link.cancelledAt !== null && link.cancelledAt > member.addedAt;

/** A person stopped the repair it waits for, or what that repair waits for, after the press, and it waits for nothing else. Only another press has it built after all. */
export function needCancelled({ item, member, links, lastMove }: Pick<SetAsideJobFacts, 'item' | 'member' | 'links' | 'lastMove'>): boolean {
  if (item?.state !== 'parked' || links.some((link) => link.open && !cancelledSincePress(link, member))) return false;
  return links.some((link) => cancelledSincePress(link, member) && (link.open || item.parkReason === 'needs-setup' || (lastMove?.at ?? 0) <= link.cancelledAt!));
}

/** True when a press must take this job on afresh: a person cancelled it, or something it waits for. */
export const cancelledByPerson = (facts: SetAsideJobFacts): boolean => stoppedSincePress(facts) || facts.links.some((link) => cancelledSincePress(link, facts.member));

/** Only for a job James has answered, so that every other job's code stays what it was. */
const latestAnswer = ({ answers }: Pick<SetAsideJobFacts, 'answers'>): string[] => answers.slice(-1).map(({ id }) => id);

/**
 * The job as it stands now, in one short code: its last move, its open repairs, James's last answer and the end of whatever it was waiting for.
 * A new note, a new time or another job's progress doesn't change it, so nothing is decided twice about the same facts.
 */
export function setAsideKey(facts: Pick<SetAsideJobFacts, 'lastMove' | 'links' | 'waitsFor' | 'answers'>): string {
  const repairs = facts.links.filter((link) => link.open).map(({ repair, job, corrective }) => [
    repair.id, repair.generation, repair.state, heldForOwner(repair), repair.furtherPrerequisite ?? null, job?.activity === 'set-aside',
    corrective ? [corrective.runId, corrective.open, corrective.done] : null,
  ]);
  return createHash('sha256').update(JSON.stringify([facts.lastMove?.id ?? null, repairs, facts.waitsFor?.endedMove ?? null, ...latestAnswer(facts)])).digest('hex').slice(0, 32);
}

/** The agent's reason, while nothing has happened that could change it. */
export function standingReason(facts: SetAsideJobFacts): SetAsideMember['record']['reason'] | null {
  const { reason } = facts.member.record;
  return reason && reason.key === setAsideKey(facts) ? reason : null;
}

/**
 * True while a person is being asked for what this link's check lacks. The check closes only when the job lands, so someone
 * resuming the job since it was reported is how Harness knows it was given: from then on it asks nobody, unless it is
 * reported again. Nor does an attempt whose newer one has merged. A resumed repair drops its need by itself.
 */
function asksPerson(link: CapabilityLink, { resumedAt, landedLater }: Pick<SetAsideJobFacts, 'resumedAt' | 'landedLater'>): boolean {
  if (!link.human || link.answered || landedLater) return false;
  return !isHumanGap(link.repair.gap) || resumedAt === null || link.origins.some((origin) => origin.reportedBy.at >= resumedAt);
}

/** The repairs this job still waits for. A repair's own job that stopped for a reason of its own waits for nothing: it has to be sorted out itself. */
const waitsOn = (facts: SetAsideJobFacts): CapabilityLink[] => facts.links.filter((link) => link.open && (!link.human || asksPerson(link, facts))
  && !(link.role === 'repair-job' && link.nextAction === 'resume-repair'));

/** True when only judgement can move this job on: it stopped, nothing is under way for it, and no reason stands. */
export function needsAgent(facts: SetAsideJobFacts): boolean {
  const { item, run, member } = facts;
  if (!item || !run || item.state !== 'parked' || item.discardedAt || planQueueWaitsForTicketAnswer(item) || run.status === 'paused' || isSpareTimeRun(run) || stoppedSincePress(facts) || needCancelled(facts)) return false;
  if (standingReason(facts)) return false;
  const open = waitsOn(facts);
  if (!open.length) return true;
  // Whatever only a person can give waits for James; the rest of the job's repairs carry on.
  const technical = open.filter((link) => !link.human && !cancelledSincePress(link, member));
  // A set-aside repair is dealt with through its own job, which is followed too.
  if (technical.some((link) => link.role === 'repair-job' ? link.nextAction !== 'wait' : AGENT_ARRANGES.has(link.nextAction))) return true;
  // The reviewer left only what James was already asked for.
  if (item.parkReason === 'needs-james' && open.some((link) => link.human)) return false;
  // Every repair merged and Harness's own rerun didn't free the job.
  return technical.length > 0 && technical.every((link) => link.nextAction === 'recheck');
}

const AGENT_ARRANGES: ReadonlySet<CapabilityLink['nextAction']> = new Set<CapabilityLink['nextAction']>(['authorise', 'hand-over', 'correct-repair']);

export function timesAsked(facts: SetAsideJobFacts): number {
  const { asked } = facts.member.record;
  return asked?.key === setAsideKey(facts) ? asked.times : 0;
}

/** What keeps failing: the reason it stopped, the checks and files that failed and the fixes made since. Wording and times are left out. */
export function failureCause(facts: Pick<SetAsideJobFacts, 'item' | 'member' | 'links' | 'answers'>): string {
  const { item, member, links } = facts;
  const findings = (item?.verdict?.findings ?? []).map((finding) => `${finding.kind ?? 'code'}:${(finding.file ?? '').replace(/[:#]L?\d[\d\s:,L-]*$/, '')}`).sort();
  const failedChecks = (item?.verdict?.gatesRun ?? []).filter((gate) => gate.exitCode !== 0).map((gate) => gate.command).sort();
  const landedRepairs = links.filter((link) => link.job?.activity === 'landed').map((link) => link.repair.id).sort();
  return createHash('sha256').update(JSON.stringify([item?.parkReason ?? null, [...new Set(findings)], [...new Set(failedChecks)], landedRepairs,
    links.flatMap((link) => link.repair.usedCorrectiveRuns ?? []).sort(), member.record.fixes ?? [], item?.answer ?? null, ...latestAnswer(facts)])).digest('hex').slice(0, 32);
}

const ACTIVE_STATUS: Partial<Record<JobActivity, PlanQueueSetAsideStatus>> = { working: 'working', reviewing: 'reviewing', merging: 'merging', queued: 'waiting-worker', paused: 'paused', 'waiting-for-edits': 'held-up' };

interface Standing { status: PlanQueueSetAsideStatus; reason: string; next: string; actor: PlanQueueSetAsideJob['actor']; question?: Omit<PlanQueueSetAsideQuestion, 'itemIds'> }

const humanNeed = (link: CapabilityLink): string => clip(link.repair.prerequisite && link.human ? link.repair.prerequisite.gap.requiredAction : link.origins[0]?.gap.requiredAction ?? link.repair.gap.requiredAction);

const FOLLOW_UP_STOPPED = 'Follow-up has stopped. Press Sort out again to go on.';
const WAITS_FOR_CHECK_AGAIN = 'Harness waits for you to press Check again.';
const NEED_CANCELLED = { status: 'stopped', reason: 'You stopped what it was waiting for.', next: 'Press Sort out again to have that built after all.', actor: 'you' } as const;

/** `named`: the agent is in a turn about this very job. `held`: nothing more happens until James presses Check again. */
interface Following { open: boolean; busy: boolean; named: boolean; held: boolean }

const holdStanding = ({ reason, next, needsJames }: JobHold, before = ''): Standing =>
  ({ status: needsJames ? 'needs-you' : 'waiting-worker', reason: `${before}${sentence(clip(reason))}`, next, actor: needsJames ? 'you' : 'harness' });

/** Where one repair stands, as this job sees it. Once James stops the follow-up, what only it would have done next is his to restart. */
function repairStanding(link: CapabilityLink, facts: SetAsideJobFacts, { open, held }: Following): Standing {
  if (cancelledSincePress(link, facts.member)) return NEED_CANCELLED;
  if (link.open && link.answered && !link.human && link.job?.activity === 'set-aside') return { status: 'blocked', reason: 'You answered what the repair needed.', ...(open ? { next: 'The project agent starts the repair again.', actor: 'agent' } : { next: FOLLOW_UP_STOPPED, actor: 'you' }) };
  if (link.open && link.human && !asksPerson(link, facts)) return { status: 'waiting-worker', reason: needsOf(link), next: 'Its next check says whether it has that now.', actor: 'harness' };
  const standing = followedRepairStanding(link, facts.item?.state === 'parked');
  if (held && standing.actor === 'agent') return { ...standing, next: WAITS_FOR_CHECK_AGAIN, actor: 'you' };
  const followUpActs = standing.actor === 'agent' || (standing.actor === 'harness' && (link.corrective?.open || link.corrective?.done));
  return open || !followUpActs ? standing : { ...standing, next: FOLLOW_UP_STOPPED, actor: 'you' };
}

const needsOf = ({ origins, repair }: CapabilityLink): string => sentence(`Needs: ${clip(origins[0]?.gap.requiredAction ?? repair.gap.requiredAction, 600)}`);

/** Harness paused it because every run that needs it is paused, and would pause it again if it were resumed by itself. */
const pausedWithItsJobs = (repair: CapabilityLink['repair']): boolean => repair.autoPaused === true && !repair.operatorPaused;
const PAUSED_WITH_ITS_JOBS = { status: 'paused', reason: 'The repair is paused because the runs that need it are.', next: 'Resume one of those runs on this page to carry on.', actor: 'you' } as const;

const building = (jobs: CorrectiveWork['jobs']): boolean => jobs.some(({ activity }) => activity === 'working' || activity === 'reviewing' || activity === 'merging');

/** What a repair needs first, when something other than a worker keeps it from being built. The repair waits for all of it. */
function correctiveHeld({ jobs }: CorrectiveWork): Standing | null {
  const subject = 'What the repair needs first', doing = (activity: JobActivity): boolean => jobs.some((job) => job.activity === activity);
  if (doing('question')) return { status: 'needs-you', reason: `${subject} has a question.`, next: 'Answer it on this page.', actor: 'you' };
  const holds = jobs.flatMap(({ hold }) => hold ?? []), hold = holds.find(({ needsJames }) => needsJames) ?? (doing('paused') || building(jobs) ? undefined : holds[0]);
  if (hold) return holdStanding(hold, `${subject} is held up. `);
  if (doing('paused')) return { status: 'paused', reason: `${subject} is paused.`, next: 'Resume its run on this page to carry on.', actor: 'you' };
  if (doing('waiting-for-edits') && !building(jobs)) return { status: 'held-up', reason: `${subject} is ready, but uncommitted changes are in its way.`, next: 'It merges once those changes are committed or put away.', actor: 'harness' };
  return null;
}

function followedRepairStanding(link: CapabilityLink, parked: boolean): Standing {
  const { repair, job, corrective } = link;
  const needs = needsOf(link);
  if (!link.open) {
    // The queue also closes a merged repair as cancelled, when a job it was for landed on newer code than its reviewer saw.
    if (repair.state === 'resolved' || job?.activity === 'landed' || link.origins.every((origin) => origin.state === 'passed')) return { status: 'landed', reason: 'The repair is done.', next: '', actor: 'nobody' };
    return { status: 'stopped', reason: repair.state === 'cancelled' ? 'The repair was cancelled.' : 'This job no longer waits for the repair.', next: '', actor: 'nobody' };
  }
  if (link.human) {
    const active = link.role === 'origin' && !parked;
    // What a repair needs is given to the repair: resuming the job that waits for it would only spend a turn.
    const forRepair = !isHumanGap(repair.gap), resume = forRepair && link.role === 'origin' ? `the repair, ${planQueueDocumentLabel(repair.planPath)}` : 'the job';
    return { status: 'needs-you', reason: forRepair ? sentence(`The repair needs something only you can give: ${humanNeed(link)}`) : needs, next: active ? 'Give what it asks for. If the job comes back to Set aside, Resume it then.' : `Give what it asks for, then Resume ${resume}.`, actor: 'you',
      question: { need: 'approval', question: humanNeed(link), recommendation: null, tried: clip(repair.gap.alternative), unlocks: clip(repair.gap.expectedResult) } };
  }
  if (corrective?.open) {
    const held = correctiveHeld(corrective);
    if (held) return held;
    return { status: 'blocked', reason: `The repair needs something else first: ${sentence(clip(repair.furtherPrerequisite ?? 'its earlier fix did not satisfy the check', 600))}`,
      next: building(corrective.jobs) ? 'That is being built now. The repair starts again when it lands.' : 'That is waiting for a worker. The repair starts again when it lands.', actor: 'harness' };
  }
  if (corrective?.done) return { status: 'blocked', reason: 'What the repair needed has landed.', next: 'Harness is starting the repair again.', actor: 'harness' };
  if (heldForOwner(repair)) return { status: 'blocked', reason: 'The repair merged, but the check still fails.', next: 'The project agent works out what is still wrong.', actor: 'agent' };
  if (repair.state === 'verifying-origin') return { status: 'waiting-worker', reason: 'The repair merged. The check that failed has to run again.', next: 'Harness runs it again.', actor: 'harness' };
  if (job?.hold) return holdStanding(job.hold, 'The repair is held up. ');
  switch (job?.activity) {
    case 'working': return { status: 'repairing', reason: needs, next: `A worker is building it on ${job.computer ?? 'this computer'}. The check runs again when it lands.`, actor: 'harness' };
    case 'reviewing': return { status: 'repairing', reason: needs, next: 'The repair is under review. The check runs again when it lands.', actor: 'harness' };
    case 'merging': return { status: 'repairing', reason: needs, next: 'The repair is merging. The check runs again after that.', actor: 'harness' };
    case 'queued': return { status: 'waiting-worker', reason: needs, next: 'The repair is waiting for a worker.', actor: 'harness' };
    case 'waiting-for-edits': return { status: 'held-up', reason: 'The repair is ready, but uncommitted changes are in its way.', next: 'It merges once those changes are committed or put away.', actor: 'harness' };
    case 'paused': return pausedWithItsJobs(repair) ? PAUSED_WITH_ITS_JOBS : { status: 'paused', reason: 'The repair is paused.', next: 'Resume its run on this page to carry on.', actor: 'you' };
    case 'question': return { status: 'needs-you', reason: 'The repair has a question.', next: 'Answer it on this page.', actor: 'you' };
    case 'set-aside': return { status: 'blocked', reason: repair.furtherPrerequisite ? `The repair needs something else first: ${sentence(clip(repair.furtherPrerequisite, 600))}` : 'The repair is itself set aside.',
      next: link.role === 'repair-job' ? 'The project agent has that built first.' : 'The repair has to be sorted out first.', actor: 'agent' };
    default: break;
  }
  if (repair.state === 'waiting') return { status: 'blocked', reason: repair.detail === REPAIR_NEEDS_AUTHORITY ? 'The repair has not been allowed to start yet.' : sentence(clip(repair.detail)), next: 'The project agent has to arrange it.', actor: 'agent' };
  return { status: 'waiting-worker', reason: needs, next: 'The repair is about to join the queue.', actor: 'harness' };
}

/** Checks left open on merged work; null when the merge was fully checked. */
function openAfterMerge(item: PlanQueueItem, anyway: boolean): string | null {
  const { verdict } = item;
  if (verdict?.verdict !== 'PASS') return 'It was merged without passing its final check.';
  const left = [...verdict.needJames.filter((entry) => entry.classification !== 'stale').map((entry) => entry.check), ...(verdict.deferredChecks ?? []).map((entry) => entry.title)];
  const still = left.length ? `Still to check: ${clip(left.join('; '), 1200)}` : null;
  if (anyway) return ['It was merged without the final checks.', ...(still ? [still] : [])].join(' ');
  if (still) return still;
  // A step never closes its plan, so its reviewer always leaves that open.
  return verdict.documentComplete || item.section != null ? null : 'Some checks in its document are still open.';
}

function activeStanding(facts: SetAsideJobFacts, item: PlanQueueItem, activity: JobActivity): Standing {
  const rerun = facts.links.some((link) => link.role === 'origin' && link.origins.some((origin) => origin.state === 'retrying'));
  const repairJob = facts.links.some((link) => link.role === 'repair-job' && link.open);
  if (activity === 'question') {
    return { status: 'needs-you', reason: 'It has a question for you.', next: 'Answer it on this page.', actor: 'you', question: {
      need: 'decision', question: clip(item.question?.question ?? 'Open the job to see what it asks.'), recommendation: null, tried: null, unlocks: 'The job carries on with your answer.' } };
  }
  if (activity === 'queued' && facts.waitsForStep !== null) return { status: 'held-up', reason: `Step ${facts.waitsForStep} of its plan has to merge first.`, next: 'It starts by itself after that.', actor: 'harness' };
  // The queue leaves its last note on a job while the source holds the whole run.
  const own = jobHold(item, facts.run), hold = own?.needsJames ? own : facts.sourceHold ?? own;
  if (hold) return holdStanding(hold);
  if (activity === 'paused') {
    if (facts.links.some((link) => link.role === 'repair-job' && link.open && pausedWithItsJobs(link.repair))) return PAUSED_WITH_ITS_JOBS;
    return { status: 'paused', reason: 'Its run is paused.', next: 'Resume the run on this page to carry on.', actor: 'you' };
  }
  if (activity === 'waiting-for-edits') {
    return { status: 'held-up', reason: `It passed its checks, but uncommitted changes are in its way: ${clip((item.landingWaitPaths ?? []).join(', '), 600)}.`,
      next: 'It merges by itself once those changes are committed or put away.', actor: 'harness' };
  }
  const status = activity === 'working' && repairJob ? 'repairing' : rerun && activity !== 'queued' ? 'rechecking' : ACTIVE_STATUS[activity] ?? 'unknown';
  if (status === 'waiting-worker') {
    const reason = item.state === 'awaiting-slot' ? 'It is waiting its turn to be checked.'
      : rerun ? 'The missing setup is in place. The original check is waiting to run again.' : 'It is in the queue.';
    return { status, reason, next: 'It starts by itself when a place is free.', actor: 'harness' };
  }
  const where = item.remote?.label ?? 'this computer';
  const doing: Partial<Record<PlanQueueSetAsideStatus, string>> = { repairing: `A worker is building the repair on ${where}.`, working: `A worker is on it, on ${where}.`, reviewing: 'A reviewer is checking it.',
    merging: 'It is being merged.', rechecking: 'The check that failed is running again.' };
  return { status, reason: doing[status] ?? 'It is under way.', next: 'Harness carries on by itself.', actor: 'harness' };
}

/** Being on the list the agent was first handed is not an attempt at the job. */
function agentNext(facts: SetAsideJobFacts, { busy, named, open, held }: Following): { next: string; canCheckAgain: boolean; actor: Standing['actor'] } {
  if (!open) return { next: FOLLOW_UP_STOPPED, canCheckAgain: false, actor: 'you' };
  if (held) return { next: WAITS_FOR_CHECK_AGAIN, canCheckAgain: true, actor: 'you' };
  const asked = timesAsked(facts);
  if (needsAgent(facts) && asked >= MAX_ASKS && !busy) return { next: 'The project agent looked and did not deal with it. Press Check again to have it looked at once more.', canCheckAgain: true, actor: 'you' };
  return { next: named ? 'The project agent is looking at it.' : 'The project agent looks at it next.', canCheckAgain: false, actor: 'agent' };
}

/** The queue refuses to resume an attempt whose newer one has merged. */
const answerNext = ({ landedLater }: SetAsideJobFacts, item: PlanQueueItem): string => !landedLater ? 'Give what it asks for, then Resume the job.'
  : `A newer attempt has merged, so this one can't be resumed. ${item.branchName ? 'Merge it without checks or discard it' : 'Discard it'} on this page.`;

/** Who did it, as the queue records it, without the id of the session. */
const withoutSessionId = (text: string): string => text.replace(/ \(session [^)]*\)/, '').replace(/\bby session [\w-]+/, 'by another session');

function setAsideStanding(facts: SetAsideJobFacts, following: Following): Standing & { canCheckAgain: boolean } {
  const { item, run, member } = facts;
  if (!item || !run) return { status: 'unknown', reason: 'The queue no longer has a record of this job.', next: 'Check its document to see what became of it.', actor: 'you', canCheckAgain: false };
  const settled = (status: PlanQueueSetAsideStatus, reason: string): ReturnType<typeof setAsideStanding> => ({ status, reason, next: '', actor: 'nobody', canCheckAgain: false });
  if (item.discardedAt && member.record.cleared === 'nothing' && !facts.landedLater) return settled('stopped', 'It held no work and its document needed nothing more from it, so it was cleared.');
  if (item.discardedAt) return member.record.cleared ? settled('already-included', 'It held nothing the main branch lacked, so it was cleared.') : settled('stopped', withoutSessionId(`It was discarded by ${clip(item.discardedBy ?? 'someone')}.`));
  if (item.state === 'landed' && facts.landedUnchanged && item.verdict?.verdict !== 'PASS') return settled('already-included', 'Its worker found the work already done, so there was nothing to merge.');
  if (item.state === 'landed') { const left = openAfterMerge(item, facts.landedAnyway); return left ? settled('merged-open-checks', left) : settled('landed', 'It was merged after passing its checks.'); }
  if (item.state === 'skipped') return settled('stopped', sentence(withoutSessionId(clip(item.detail ?? 'It was skipped'))));
  const activity = jobActivity(item, run);
  if (activity !== 'set-aside') return { ...activeStanding(facts, item, activity), canCheckAgain: false };
  if (stoppedSincePress(facts)) return settled('stopped', `${personCancelledRun(run) ? 'Its run was cancelled' : 'It was stopped'} after you pressed the button.`);
  if (planQueueWaitsForTicketAnswer(item)) return { status: 'needs-you', reason: 'It has a question only you can answer.', next: 'Answer it on this page.', actor: 'you', canCheckAgain: false,
    question: { need: 'decision', question: clip(item.question!.question), recommendation: null, tried: null, unlocks: 'The job carries on with your answer.' } };
  if (needCancelled(facts)) return { ...NEED_CANCELLED, canCheckAgain: false };
  // Harness and its agent may not touch it, so once it was approved again only the older attempt is left to clear.
  if (isSpareTimeRun(run) && facts.landedLater) return { status: 'held-up', reason: 'A newer attempt at this ticket has merged.', next: 'Discard this one on this page once you need nothing from it.', actor: 'you', canCheckAgain: false };
  if (isSpareTimeRun(run) && facts.triedAgain) return { status: 'held-up', reason: 'It was approved again, and the newer attempt is under way.', next: 'Nothing is needed until that ends.', actor: 'harness', canCheckAgain: false };
  if (isSpareTimeRun(run)) return { status: 'needs-you', reason: 'Harness ran this in spare time and handed the ticket back.', next: SPARE_TIME_APPROVE_AGAIN, actor: 'you', canCheckAgain: false,
    question: { need: 'approval', question: 'Should Harness try this ticket again?', recommendation: null, tried: null, unlocks: 'A new run of the ticket.' } };
  const reason = standingReason(facts);
  if (reason?.outcome === 'needs-james') return { status: 'needs-you', reason: sentence(clip(reason.explanation)), next: answerNext(facts, item), actor: 'you', canCheckAgain: false,
    question: { need: reason.need, question: reason.question, recommendation: reason.recommendation, tried: reason.tried, unlocks: reason.unlocks } };
  if (run.status === 'paused' && facts.links.some((link) => link.role === 'repair-job' && link.open && pausedWithItsJobs(link.repair))) return { ...PAUSED_WITH_ITS_JOBS, canCheckAgain: false };
  if (run.status === 'paused') return { status: 'paused', reason: 'Its run is paused.', next: 'Resume the run on this page to carry on.', actor: 'you', canCheckAgain: false };
  const attention = agentNext(facts, following);
  const repairs = waitsOn(facts).map((link) => repairStanding(link, facts, following)).sort((a, b) => SET_ASIDE_STATUS_ORDER.indexOf(a.status) - SET_ASIDE_STATUS_ORDER.indexOf(b.status));
  if (reason?.outcome === 'waiting-for-job') return { status: 'held-up', reason: sentence(clip(reason.explanation)), canCheckAgain: false,
    ...(following.held ? { next: WAITS_FOR_CHECK_AGAIN, actor: 'you' as const, canCheckAgain: true } : following.open ? { next: `Harness looks again when ${facts.waitsFor?.label ?? 'the job it waits for'} finishes.`, actor: 'harness' as const } : { next: FOLLOW_UP_STOPPED, actor: 'you' as const }) };
  if (reason?.outcome === 'cannot-observe') return { status: repairs.length ? 'blocked' : 'held-up', reason: sentence(clip(reason.explanation)),
    next: `Harness can't see when this changes: ${sentence(clip(reason.changesWhen))} ${following.open ? 'Press Check again once it has.' : FOLLOW_UP_STOPPED}`, actor: 'you', canCheckAgain: following.open };
  if (item.parkReason === 'needs-james' && !waitsOn(facts).length && facts.answers.some(({ typedAt }) => typedAt > (facts.lastMove?.at ?? item.updatedAt))) return { status: 'held-up', reason: 'You answered what this job needed.', ...attention };
  // Asked of James only once the agent has had its look: it may find the answer itself.
  if (item.parkReason === 'needs-james' && attention.actor === 'you' && !following.held && !waitsOn(facts).length) return { status: 'needs-you', reason: sentence(clip(item.detail ?? 'It needs an approval or a fact only you can give')),
    next: answerNext(facts, item), actor: 'you', canCheckAgain: false,
    question: { need: 'approval', question: clip(item.detail ?? 'It needs an approval or a fact only you can give.'), recommendation: null, tried: null, unlocks: facts.landedLater ? null : 'The job is resumed and checked again.' } };
  // A repair that merged without freeing its job is no longer moving by itself.
  const moving = repairs[0] && !(needsAgent(facts) && repairs[0].actor === 'harness');
  if (moving) return { ...repairs[0]!, ...(repairs[0]!.actor === 'agent' && attention.canCheckAgain ? { next: attention.next, actor: attention.actor } : {}), canCheckAgain: attention.canCheckAgain && (needsAgent(facts) || repairs[0]!.next === WAITS_FOR_CHECK_AGAIN) };
  const moved = (facts.lastMove?.id ?? null) !== member.addedMove;
  const touched = moved || facts.links.length > 0 || !!member.record.tries || !!member.record.reason;
  const spent = (member.record.tries?.[failureCause(facts)] ?? 0) >= MAX_TRIES;
  const why = sentence(clip(item.detail?.split('\n', 1)[0] || 'It stopped before it was merged', 400));
  if (touched) return { status: repairs.length ? 'blocked' : 'held-up', reason: spent ? `It was tried ${MAX_TRIES} times and the same thing failed. ${why}` : moved ? `It came back to Set aside. ${why}` : why, ...attention };
  return { status: following.named ? 'investigating' : 'not-attempted', reason: why, ...attention };
}

function toJob(facts: SetAsideJobFacts, latest: boolean, following: Following): { job: PlanQueueSetAsideJob; question?: Standing['question'] } {
  const standing = setAsideStanding(facts, following);
  const { member, item } = facts;
  const repairs: PlanQueueSetAsideRepair[] = facts.links.filter((link) => link.role === 'origin').map((link) => {
    const view = repairStanding(link, facts, following);
    return { repairId: link.repair.id, status: view.status, text: [view.reason, view.next].filter(Boolean).join(' '), checks: [...new Set(link.origins.map((origin) => origin.check))], open: link.open, jobId: link.repair.repairItemId };
  });
  const others = [...new Set(repairs.filter((repair) => repair.open).map((repair) => `${SET_ASIDE_STATUS[repair.status].label}: ${repair.text}`))]
    .filter((text) => !text.includes(standing.reason));
  if (item?.state === 'parked' && !item.discardedAt && facts.landedLater && !(facts.run && isSpareTimeRun(facts.run))) others.push('A newer attempt at this document has merged; this one may still hold work of its own.');
  return { question: standing.question, job: {
    itemId: member.itemId, runId: member.runId, role: member.role, documentKey: setAsideDocumentKey(member), label: facts.label, step: member.section,
    attempt: latest && !facts.landedLater ? 'latest' : 'earlier', status: standing.status, reason: standing.reason, next: standing.next, actor: standing.actor,
    changedAt: facts.lastMove?.at ?? null, onList: item?.state === 'parked' && !item.discardedAt, repairs, others, canCheckAgain: standing.canCheckAgain,
  } };
}

export function projectSetAsideProgress(request: SetAsideRequest, facts: readonly SetAsideJobFacts[], agent: SetAsideAgentFacts): PlanQueueSetAsideProgress {
  const newest = new Map<string, SetAsideJobFacts>();
  for (const entry of facts) {
    const key = `${setAsideDocumentKey(entry.member)}#${entry.member.section ?? ''}`, other = newest.get(key);
    if (!other || (entry.item?.createdAt ?? 0) >= (other.item?.createdAt ?? 0)) newest.set(key, entry);
  }
  const latest = new Set([...newest.values()].map((entry) => entry.member.itemId));
  const busy = agent.status === 'working' || agent.status === 'starting' || agent.status === 'asking';
  const stage = request.record.problem?.stage, held = request.state === 'open' && !busy && (stage === 'start' || stage === 'interrupted');
  const named = new Set(busy && request.record.turn?.kind === 'message' ? request.record.turn.itemIds : []);
  const rows = facts.map((entry) => toJob(entry, latest.has(entry.member.itemId), { busy, open: request.state === 'open', held, named: named.has(entry.member.itemId) }));
  const jobs = rows.map(({ job }) => job);
  const documents = new Map<string, PlanQueueSetAsideJob[]>();
  for (const job of jobs) if (job.role === 'original') documents.set(job.documentKey, [...documents.get(job.documentKey) ?? [], job]);
  const documentRows = [...documents].map(([key, own]) => {
    const status = setAsideHeadline(own.map((job) => job.status));
    return { key, label: own[0].label, status, group: SET_ASIDE_STATUS[status].group, itemIds: own.map((job) => job.itemId) };
  });
  // The same request from several jobs is one question; answering it once covers them all.
  const questions = new Map<string, PlanQueueSetAsideQuestion>();
  for (const { job, question } of rows) {
    if (!question) continue;
    const key = JSON.stringify([question.need, question.question]), known = questions.get(key);
    questions.set(key, known ? { ...known, itemIds: [...known.itemIds, job.itemId] } : { ...question, itemIds: [job.itemId] });
  }
  const linked = jobs.filter((job) => job.role === 'linked');
  return {
    workspaceCwd: request.folder, requestId: request.id, generation: request.generation, revision: request.revision, state: request.state,
    startedAt: request.startedAt, endedAt: request.endedAt, agent: { ...agent, threadId: request.ownerThreadId, problem: request.record.problem?.message ?? null },
    counts: countSetAsideGroups(documentRows.map((row) => row.status)), jobs, documents: documentRows,
    linked: { jobs: linked.length, counts: countSetAsideGroups(linked.map((job) => job.status)) }, questions: [...questions.values()],
  };
}

/** Every job, linked ones included, has reached an outcome nothing can change without a new press. */
export function setAsideSettled(progress: PlanQueueSetAsideProgress): boolean {
  return progress.jobs.every((job) => SET_ASIDE_SETTLED_GROUPS.has(SET_ASIDE_STATUS[job.status].group));
}
