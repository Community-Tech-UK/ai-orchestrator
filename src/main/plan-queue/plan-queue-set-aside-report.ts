/**
 * `plan_queue_set_aside_report`: why a job is still set aside, in a form Harness can act on. A reason is kept only for a
 * job the agent has read as it stands now, and it lapses by itself once anything happens to that job. Nothing here moves
 * a job or marks a check as passed.
 */
import type { PlanQueueSetAsideReportArgs } from '@contracts/schemas/plan-queue';
import { redactValue } from '../diagnostics/redaction';
import { gitExec } from '../workspace/git/git-exec';
import { jobActivity, MOVING } from './plan-queue-capability-links';
import { QUEUE_LANDING_MARK } from './plan-queue-direct-changes';
import type { PlanQueueSetAsideFollowUp } from './plan-queue-set-aside-follow-up';
import { needsAgent, setAsideKey, type SetAsideJobFacts } from './plan-queue-set-aside-progress';
import type { PlanQueueSetAsideScope } from './plan-queue-set-aside-scope';
import type { SetAsideReason } from './plan-queue-set-aside-store';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueRun } from './plan-queue.types';

/** Fixes that each give one unchanged failure two more restarts. */
const MAX_FIXES = 3;

export interface SetAsideReportDeps {
  store: PlanQueueStore;
  scope: Pick<PlanQueueSetAsideScope, 'requestOf' | 'followed' | 'hasRead' | 'noteRead'>;
  followUp: Pick<PlanQueueSetAsideFollowUp, 'touch'>;
  now(): number;
}
export interface SetAsideReportResult { recorded: string[]; refused: { itemId: string; error: string }[]; unhandled: string[]; message: string }

type Report = PlanQueueSetAsideReportArgs['reports'][number];

export async function recordSetAsideReport(deps: SetAsideReportDeps, caller: string, args: PlanQueueSetAsideReportArgs): Promise<SetAsideReportResult> {
  const request = deps.scope.requestOf(caller);
  if (!request) throw new Error('Only the agent Harness started or messaged about James\'s press may report on its jobs. James can see your answer here instead');
  if (JSON.stringify(redactValue(args.reports, { homeDir: '' })) !== JSON.stringify(args.reports)) {
    throw new Error('A report must not hold a password, key or token. Describe it without the value');
  }
  const recorded: string[] = [], refused: SetAsideReportResult['refused'] = [], given = new Set<string>();
  for (const report of args.reports) {
    for (const itemId of report.item_ids) {
      try {
        if (given.has(itemId)) throw new Error('Give one reason per job');
        given.add(itemId);
        await record(deps, caller, request.id, itemId, report);
        recorded.push(itemId);
      } catch (error) { refused.push({ itemId, error: error instanceof Error ? error.message : String(error) }); }
    }
  }
  const facts = deps.scope.followed(caller) ?? [];
  if (recorded.length) deps.followUp.touch(request.id);
  const unhandled = facts.filter(needsAgent).map(({ member }) => member.itemId);
  return { recorded, refused, unhandled: unhandled.slice(0, 200), message: unhandled.length ? 'The jobs under unhandled still need an outcome.' : 'Every job has an outcome or is moving. You can end your turn; Harness messages you if one comes back.' };
}

async function record(deps: SetAsideReportDeps, caller: string, requestId: string, itemId: string, report: Report): Promise<void> {
  const { facts, run } = readable(deps, caller, itemId);
  // The job as it stands with this reason, not with the wait it replaces: the end of that wait is no longer part of it.
  const standing = { ...facts, waitsFor: null };
  const base = { key: setAsideKey(standing), at: deps.now(), explanation: report.explanation, evidence: report.evidence ?? null };
  const keep = (reason: SetAsideReason): void => {
    deps.store.setAside.patchMember(requestId, itemId, (current) => ({ ...current, reason }));
    deps.scope.noteRead(caller, [standing]);
  };
  switch (report.outcome) {
    case 'waiting-for-job': {
      const other = report.waits_for_item_id === itemId ? null : deps.store.getItem(report.waits_for_item_id), otherRun = other && deps.store.getRun(other.runId);
      if (!other || !otherRun) throw new Error('waits_for_item_id must be another Plan Queue job');
      if (otherRun.workspaceCwd !== run.workspaceCwd && !deps.store.setAside.member(requestId, other.id)) throw new Error('waits_for_item_id must be a job of this project or one linked to it');
      const activity = jobActivity(other, otherRun);
      if (!MOVING.has(activity) && activity !== 'question' && activity !== 'paused') throw new Error('The job it waits for is not under way, so Harness would wait for ever. Deal with that job first, or say what has to change');
      keep({ ...base, outcome: 'waiting-for-job', waitsFor: other.id });
      return;
    }
    case 'cannot-observe': keep({ ...base, outcome: 'cannot-observe', changesWhen: report.changes_when }); return;
    case 'needs-james':
      keep({ ...base, outcome: 'needs-james', need: report.need, question: report.question, recommendation: report.recommendation, tried: report.tried, unlocks: report.unlocks });
      return;
    case 'cause-fixed': {
      const commit = await fixOnBase(deps, run, facts, report.fix_commit);
      readable(deps, caller, itemId);
      deps.store.setAside.patchMember(requestId, itemId, (current) => ({ ...current, fixes: [...new Set([...current.fixes ?? [], commit])] }));
    }
  }
}

/** The job as it stands now, if the caller may still give a reason for it. */
function readable(deps: SetAsideReportDeps, caller: string, itemId: string): { facts: SetAsideJobFacts; run: PlanQueueRun } {
  const facts = deps.scope.followed(caller)?.find(({ member }) => member.itemId === itemId);
  if (!facts?.item || !facts.run) throw new Error('This is not one of the jobs you were given');
  if (facts.item.state !== 'parked' || facts.item.discardedAt) throw new Error('This job is no longer set aside, so it needs no reason');
  if (!deps.scope.hasRead(caller, facts)) throw new Error('This job has changed since you read it, or you have not read it. Read it with plan_queue_set_aside, passing its id in item_ids');
  return { facts, run: facts.run };
}

/** The full hash of a direct commit on the base branch made after the job was last set aside. */
async function fixOnBase({ store }: SetAsideReportDeps, run: PlanQueueRun, facts: SetAsideJobFacts, given: string): Promise<string> {
  const base = run.config.baseBranch;
  if (!base) throw new Error('Harness does not know this run\'s base branch, so it cannot check the commit');
  const commit = await gitExec(['rev-parse', '--verify', '--quiet', `${given}^{commit}`], run.workspaceCwd).catch(() => '');
  if (!commit) throw new Error('That commit is not in this project');
  await gitExec(['merge-base', '--is-ancestor', commit, base], run.workspaceCwd).catch(() => { throw new Error(`That commit is not on ${base}`); });
  const [seconds, ...message] = (await gitExec(['show', '-s', '--format=%ct%n%B', commit], run.workspaceCwd)).split('\n');
  if (message.join('\n').includes(QUEUE_LANDING_MARK)) throw new Error('That commit is a job the queue merged, not a fix you made. Harness already takes merges into account');
  const parkedAt = store.history.lastParkedAt(facts.member.itemId);
  if (parkedAt !== null && Number(seconds) * 1000 < Math.floor(parkedAt / 1000) * 1000) throw new Error('That commit is older than the failure, so it was already there when the job failed');
  const { fixes = [] } = facts.member.record;
  if (fixes.includes(commit)) throw new Error('That fix has already been counted');
  if (fixes.length >= MAX_FIXES) throw new Error(`${MAX_FIXES} fixes have been tried for this job. Report what still has to change instead`);
  return commit;
}
