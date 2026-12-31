/**
 * Plan Queue DTOs and the messages sent to the parent session.
 *
 * The parent session is the one that called `plan_queue_start`. It gets one
 * summary when the run ends, and quiet notes that start no turn. Questions wait
 * on the Plan Queue page for James; they are sent to the parent (so it can ask
 * James with its own structured-question tool) only when the setting
 * `planQueueQuestionsDestination` says so. The panel shows the same data and is
 * authoritative.
 */

import type {
  PlanQueueItemDto,
  PlanQueueItemStage,
  PlanQueueNeedJamesEntry,
  PlanQueueQuestion,
  PlanQueueRunDto,
} from '@contracts/schemas/plan-queue';
import type { JobAnswers } from './plan-queue-james-answer';
import { workSourceFor, workSourceForRun } from './plan-queue-work-sources';
import { planQueueChecksLabel } from '../../shared/utils/plan-queue-item-display';
import { isNotReachedItem } from '../../shared/utils/plan-queue-item-outcome';
import { planQueueRunCanMove } from '../../shared/utils/plan-queue-run-movable';
import { isLinearRunSession } from '../../shared/utils/linear-run-session';
import type { PlanQueueInstancePort } from './plan-queue-host';
import { relaxedSettingsFor } from './plan-queue-relaxation';
import { usageHoldOf } from './plan-queue-run-hold';
import { roundsKey, stepLabelFor } from './plan-queue-sections';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

/** A held job waiting for usage or an account says so, with its next try; a pause by James sends nothing. */
function heldForOf(item: PlanQueueItem): Pick<PlanQueueItemDto, 'heldFor'> {
  const held = usageHoldOf(item.detail);
  return held ? { heldFor: held } : {};
}

/** `stage` is sent only while it applies, so the many finished items cost nothing extra. */
export function itemToDto(item: PlanQueueItem, stage: PlanQueueItemStage | undefined, totalRounds = 0, step?: PlanQueueItemDto['step'], answers?: JobAnswers): PlanQueueItemDto {
  const rowTitle = workSourceFor(item.sourceKind).rowTitle(item);
  return {
    ...(step ? { step } : {}),
    ...(totalRounds > item.round ? { totalRounds } : {}),
    roundActivity: item.roundActivity ?? [],
    ...(item.spend ? { spend: item.spend } : {}),
    ...(stage ? { stage } : {}),
    id: item.id,
    runId: item.runId,
    sourceRef: item.sourceRef,
    sourceKind: item.sourceKind ?? 'markdown',
    ...(rowTitle ? { title: rowTitle } : {}),
    heldAt: item.heldAt ?? null,
    ...(item.heldAt != null ? heldForOf(item) : {}),
    pendingInstruction: item.pendingInstruction ?? null,
    steppedUpAt: item.steppedUpAt ?? null,
    state: item.state,
    round: item.round,
    erroredRounds: item.erroredRounds,
    branchName: item.branchName,
    worktreePath: item.worktreePath,
    baseCommit: item.baseCommit,
    checkpointCommit: item.checkpointCommit,
    landedCommit: item.landedCommit,
    workerInstanceId: item.workerInstanceId,
    verifierInstanceId: item.verifierInstanceId,
    question: item.question,
    answer: item.answer,
    ...(answers?.settled ? { jamesAnswered: true } : {}),
    ...(answers ? { jamesAnswers: answers.given.slice(-50).map(({ question, words, typedAt }) => ({ question, words, at: typedAt })) } : {}),
    parkReason: item.parkReason,
    detail: item.detail,
    ...(item.planningNote ? { planningNote: item.planningNote } : {}),
    discardedAt: item.discardedAt ?? null,
    discardedBy: item.discardedBy ?? null,
    discardRefExpiresAt: item.discardRefExpiresAt ?? null,
    verdict: item.verdict,
    workerReport: item.workerReport ?? null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

/**
 * Where a hold shows: the run's own hold text, or else the source's reason it may not start new work (a Linear run
 * whose connection is not usable). Only a running run is asked: a paused or ended run starts nothing anyway, and
 * asking can raise the one notice that says why.
 */
function heldReasonFor(run: PlanQueueRun): string | null {
  if (run.holdReason) return run.holdReason;
  return run.status === 'running' ? workSourceForRun(run).reasonToHold(run) : null;
}

export function runToDto(run: PlanQueueRun, items: readonly PlanQueueItem[], checks: PlanQueueRunDto['checks'],
  stages: ReadonlyMap<string, PlanQueueItemStage>, totalRounds: ReadonlyMap<string, number>, answers: ReadonlyMap<string, JobAnswers>): PlanQueueRunDto {
  const spends = [run.spend, ...items.map(item => item.spend)].filter(spend => spend !== undefined);
  const spend = spends.length ? spends.reduce((total, entry) => ({ tokens: total.tokens + entry.tokens, costUsd: total.costUsd + entry.costUsd, exactUsd: total.exactUsd + entry.exactUsd, unpricedTokens: (total.unpricedTokens ?? 0) + (entry.unpricedTokens ?? 0) }), { tokens: 0, costUsd: 0, exactUsd: 0, unpricedTokens: 0 }) : undefined;
  return {
    ...(spend ? { spend } : {}),
    ...(checks?.runs ? { checks } : {}),
    id: run.id,
    parentInstanceId: run.parentInstanceId,
    kind: run.kind,
    workspaceCwd: run.workspaceCwd,
    status: run.status,
    holdReason: heldReasonFor(run),
    config: run.config,
    workerProvider: run.workerProvider,
    workerModel: run.workerModel,
    relaxedSettings: relaxedSettingsFor(run),
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    items: items.map(item => itemToDto(item, stages.get(item.id), totalRounds.get(roundsKey(item.sourceRef, item.section)), stepLabelFor(items, item), answers.get(item.id))),
  };
}

/**
 * A job session takes its parent's Linear mark, and a marked session gets no browser or desktop control
 * (`mcp-role-policy.ts`). A run that is not itself Linear work loses them only through its parent session, so moving it
 * to an ordinary session gives its later sessions both back: say so. A run that is Linear work (`linearRunSession`, or
 * tickets) keeps the restriction wherever it moves, so it carries no notice. This grants and moves nothing.
 */
export function withOwnerToolNotice(run: PlanQueueRunDto, instances: Pick<PlanQueueInstancePort, 'getInstance'>): PlanQueueRunDto {
  const withheld = run.kind !== 'tickets' && !run.config.linearRunSession && planQueueRunCanMove(run)
    && isLinearRunSession(instances.getInstance(run.parentInstanceId)?.metadata);
  return withheld ? { ...run, ownerWithholdsBrowser: true } : run;
}

/** Every readiness question offers a way to leave the document alone. */
export function withSkipOption(question: PlanQueueQuestion): PlanQueueQuestion {
  if (question.options.some((option) => option.id === 'skip') || question.options.length >= 4) return question;
  return { ...question, options: [...question.options, { id: 'skip', label: 'Leave this document for now' }] };
}

/**
 * A question the run's parent session may be given and may answer. A question only James can answer (a Linear ticket that
 * changed) is neither listed here nor sent: its one fixed sentence goes to the parent as a quiet note, and the question
 * waits on the Plan Queue page.
 */
export function parentCanAnswer(item: PlanQueueItem): boolean {
  return !!item.question && item.question.jamesOnly !== true;
}

export function buildQuestionsMessage(items: readonly PlanQueueItem[]): string {
  const asked = items.filter(parentCanAnswer);
  const lines = asked.map((item, index) => {
    const question = item.question!;
    const options = question.options.map((option) => `option_id "${option.id}": ${option.label}`).join('; ');
    return `${index + 1}. ${question.question}\n   item_id "${item.id}" — ${options}`;
  });
  return [
    `Plan Queue needs James to decide on ${asked.length} document(s) before they can start. The other documents are running.`,
    '',
    'These questions remain manual because they require human authority, missing human input, or have no validated technical recommendation. Investigate legacy questions before escalating routine choices. Ask James only for the remaining human decision, then record his answer with plan_queue_answer (item_id, option_id). An automatic technical recommendation never grants new authority. James can also answer in the Plan Queue panel.',
    '',
    ...lines,
  ].join('\n');
}

function needJamesLines(items: readonly PlanQueueItem[]): { real: string[]; policyGated: number } {
  const real: string[] = [];
  let policyGated = 0;
  for (const item of items) {
    const entries: PlanQueueNeedJamesEntry[] = item.verdict?.needJames ?? [];
    for (const entry of entries) {
      if (entry.classification === 'real') {
        real.push(`- ${workSourceFor(item.sourceKind).displayName(item)}: ${entry.check} — ${entry.reason}`);
      } else if (entry.classification === 'policy-gated') {
        policyGated += 1;
      }
    }
  }
  return { real, policyGated };
}

export function buildRunSummaryMessage(run: PlanQueueRun, items: readonly PlanQueueItem[], checks: PlanQueueRunDto['checks']): string {
  const count = (state: PlanQueueItem['state']) => items.filter((item) => item.state === state).length;
  const parked = items.filter((item) => item.state === 'parked');
  const notReached = items.filter(isNotReachedItem).length;
  const lines = [
    `Plan Queue run ${run.id} (${run.kind}) ended: ${run.status}. Landed ${count('landed')}, parked ${parked.length}, skipped ${count('skipped') - notReached}, not reached ${notReached}.`,
  ];
  const checksLabel = planQueueChecksLabel(checks);
  if (checksLabel) lines.push(`${checksLabel}.`);
  if (parked.length) {
    lines.push('', 'Parked (retained branches are named below; Resume, Land anyway or Discard in the Plan Queue panel):');
    for (const item of parked) {
      lines.push(`- ${workSourceFor(item.sourceKind).displayName(item)}: ${item.parkReason ?? 'unknown'}${item.branchName ? ` on \`${item.branchName}\`` : ''}${item.detail ? ` — ${item.detail.slice(0, 300)}` : ''}`);
    }
  }
  if (run.kind === 'livetests') {
    const { real, policyGated } = needJamesLines(items);
    lines.push('', real.length ? 'Checks that genuinely need James:' : 'No check genuinely needs James.');
    lines.push(...real);
    if (policyGated) {
      lines.push(`${policyGated} further check(s) are policy-gated (blocked by a setting or approval rule, not by James himself); they are listed in the panel.`);
    }
  }
  return lines.join('\n');
}

