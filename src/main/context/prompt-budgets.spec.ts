import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONSENSUS_RULES, HARNESS_GUIDE, buildSchedulingRules, generateChildPrompt,
} from '../orchestration/orchestration-protocol.prompts';
import {
  buildActiveDocumentsPrompt, buildConflictPrompt, buildContinuePrompt, buildFixPrompt, buildGateFailurePrompt,
  buildResumePrompt, buildStepUpPrompt, buildTriagePrompt, buildVerifierPrompt, buildVerifierReminderPrompt, buildWorkerPrompt, WORKER_WAIT_RULE,
} from '../plan-queue/plan-queue-prompts';
import {
  buildTicketCheckerPrompt, buildTicketFixPrompt, buildTicketResumePrompt, buildTicketStepUpPrompt, buildTicketWorkerPrompt,
} from '../plan-queue/plan-queue-ticket-prompts';
import { QUEUE_WORKER_RETRY_PROMPT } from '../plan-queue/plan-queue-turn-retry';
import { buildReviewerAdvice, buildWorkerAdvice } from '../plan-queue/plan-queue-review-advice';
import { buildWorkerReminderPrompt } from '../plan-queue/plan-queue-report-prompts';
import type { PlanQueueItem } from '../plan-queue/plan-queue.types';
import { LoopStageMachine } from '../orchestration/loop-stage-machine';
import { defaultLoopConfig } from '../../shared/types/loop.types';
import {
  REVIEW_ANGLES, buildReviewFormatRepairPrompt, buildReviewReaskPrompt, buildStructuredReviewPrompt, buildTieredReviewPrompt,
} from '../orchestration/review-prompts';
import { buildFormatRepairPrompt, buildPrompt as buildPingPongReviewPrompt, type PingPongReviewerInput } from '../orchestration/agentic-pingpong-reviewer';
import { LOCAL_REVIEW_REPAIR_PROMPT, buildLocalReviewPrompt } from '../review/local-reviewer';
import { wrapRtkAwareness } from '../cli/rtk/rtk-awareness';
import { toolLoopStopNote } from '../orchestration/tool-loop-stop-note';
import { SUMMARIZE_SYSTEM_PROMPT, SUBQUERY_SYSTEM_PROMPT } from '../rlm/llm-service.constants';
import { buildTitleUserPrompt, TITLE_SYSTEM_PROMPT } from '../instance/auto-title-prompt';
import { CodexStandingNotes } from '../cli/adapters/codex/codex-standing-notes';
import { PROMPT_SURFACES } from '../logging/prompt-surfaces';
import { WATCHER_JUDGE_SYSTEM_PROMPT } from '../session-watcher/watcher-judge-prompt';
import { buildWaitingCheckInPrompt } from '../instance/instance-waiting-check-in';
import { buildSecondOpinionFollowUp } from '../../shared/utils/second-opinion-follow-up';
import { loopPromptSurface } from '../orchestration/loop-child-invoker';
import { queuePromptSurface } from '../plan-queue/plan-queue-prompt-surface';
import type { MailDeliveryItem } from '../mail-watch/mail-delivery-store';
import { buildMailJobNote, buildMailMatchPrompt } from '../mail-watch/mail-wait-prompts';
import { CONNECTOR_TOOL_DESCRIPTIONS } from '../mcp/connector-agent-tools';
import { appendRunReplyContract } from '../automations/automation-run-reply-ending';

const item: PlanQueueItem = {
  id: 'item-budget', runId: 'run-budget', sourceRef: '/workspace/docs/fixture_plan.md',
  state: 'queued', round: 1, erroredRounds: 0, baseConflicts: 0, landingRefusals: 0, branchName: 'queue/fixture',
  worktreePath: '/workspace/.worktrees/fixture', baseCommit: null, checkpointCommit: null,
  verifiedMainCommit: null, landedCommit: null, workerInstanceId: null, verifierInstanceId: null,
  question: null, answer: null, parkReason: null, detail: null, verdict: null, createdAt: 0, updatedAt: 0,
};
const queue = { item, kind: 'plans' as const, repoRoot: '/workspace', worktreePath: '/workspace/.worktrees/fixture' };
const verifier = { ...queue, baseBranch: 'main', gates: ['npm run lint', 'npm run test:quiet'] };
// A close-out job (a plan with no step left to run) has longer worker and reviewer text than an ordinary job.
const closeOut = { ...queue, item: { ...item, closeIt: true } };
const closeOutVerifier = { ...verifier, item: closeOut.item };
const findings = [{ severity: 'high' as const, confidence: 90, summary: 'The fixture retry is missing.', file: 'fixture.ts:1', evidence: 'Pinned evidence.' }];
// A small fixture brief: a ticket's own text rides in its block on top of these fixed parts, up to 12,000 characters.
const ticketPrompt = {
  item, repoRoot: '/workspace', worktreePath: '/workspace/.worktrees/fixture', briefPath: '/data/plan-queue/briefs/item-budget.md',
  ticket: { identifier: 'ORC-1', title: 'Fix the fixture', text: { description: 'The fixture retry is missing.', comments: [], labels: ['Harness'], priority: 2, projectName: null, relatedTickets: [], attachmentNames: [] } },
};
const conflictAddendum = () => `\n\n${buildConflictPrompt('main', ['fixture.ts'])}`;
const loopConfig = defaultLoopConfig('/workspace', 'Implement the fixture plan');
const loop = (iterationSeq: number, reanchorGoal: boolean, reviewDriven = false): string => {
  const machine = new LoopStageMachine('/workspace', 'budget-fixture');
  const args = { config: loopConfig, iterationSeq, pendingInterventions: [], reanchorGoal, includeSessionReplay: iterationSeq === 0 };
  return reviewDriven ? machine.buildReviewDrivenPrompt(args) : machine.buildPrompt(args);
};
const pingPong: PingPongReviewerInput = {
  loopRunId: 'loop-budget', workspaceCwd: '/workspace', goal: 'Review the fixture', subject: 'impl',
  builderProvider: 'claude', reviewerProviderSetting: 'auto', triedReviewerProviders: [], ledger: [],
  roundNumber: 1, maxRounds: 3, diff: 'diff --git a/fixture.ts b/fixture.ts', blockingSeverities: ['critical', 'high'], timeoutMs: 60_000,
};
const pingPongChangedFiles = Array.from({ length: 60 }, (_, index) => `src/main/some/long/path/segment/file-${index}.ts`);
const standingNotes = (note: string, count = 1): string => {
  const notes = new CodexStandingNotes();
  for (let index = 0; index < count; index++) notes.record('thread-budget', 'plan-queue', note);
  return notes.buildInjectionText('thread-budget')!;
};

// A full advice block: five kinds with 100-character examples, and twelve labels of 40 characters.
const adviceLabels = Array.from({ length: 12 }, (_, index) => `${String(index).padStart(2, '0')}${'x'.repeat(38)}`);
const adviceFaults = adviceLabels.slice(0, 5).map((fault) => ({ fault, findings: 999, jobs: 99, example: 'x'.repeat(100), lastSeenAt: 0 }));

// One table, real production renderers, fixed payloads. Initial ceilings are
// measured from this checkout and rounded to 100 chars for platform path variance.
// Every later increase needs a reason comment; prompt cuts lower the same entry.
// Oct-2 Phase D Step 8: measured on the merged checkout (6 Nov 2026). The always-on guide is Phase 1's
// 1,515-character HARNESS_GUIDE; the scheduling and consensus rules ride in the message that asks for them.
function secondOpinionFollowUp(notes: string[]): string {
  const score = { score: 4, issues: [], reasoning: 'Checked' };
  return buildSecondOpinionFollowUp({ reviews: [{ reviewerId: 'codex', reviewType: 'structured', overallVerdict: 'CONCERNS', summary: '',
    timestamp: 0, durationMs: 1, parseSuccess: true, criticalIssues: notes,
    scores: { correctness: score, completeness: score, security: score, consistency: score } }] }) ?? '';
}
function mailMatch(): string {
  const item = (purpose: string, end_reason: string) => ({ purpose, end_reason, watch_purpose: 'application' }) as MailDeliveryItem;
  return buildMailMatchPrompt({ batchId: '00000000-0000-0000-0000-000000000000', items: [
    item('application', 'matched'), item('timeout', 'no-match'), item('timeout', 'incomplete-check'), item('timeout', 'permission-lost'),
  ] });
}
const BUDGET = {
  guide: { chars: 1600, render: () => HARNESS_GUIDE },
  // 9 Dec 2026 (scheduled jobs plan 07, Step 6): the scheduling rules now say new jobs use missedRunPolicy "runOnce" and a
  // job that runs more often than every 30 minutes uses "skip" (124 characters added). Measured: 1,687; rounded up to 100.
  // 10 Dec 2026 (scheduled jobs plan 07, Step 7): the scheduling rules gain the one-date rule ("A job for one date is
  // one-time with runAt, never a cron with a fixed day and month", 88 characters). Measured: 1,775; rounded up to 100.
  schedulingReminder: { chars: 1800, render: () => buildSchedulingRules(new Date('2026-10-20T12:00:00.000Z'), 'UTC') },
  consensusReminder: { chars: 1000, render: () => CONSENSUS_RULES },
  child: { chars: 2600, render: () => generateChildPrompt('child-budget', 'parent-budget', 'Inspect fixture.ts', 'task-budget', 'Pinned parent context') },
  childWindows: { chars: 2900, render: () => generateChildPrompt('child-budget', 'parent-budget', 'Inspect fixture.ts', 'task-budget', 'Pinned parent context', { executionPlatform: 'win32', workerName: 'windows-pc' }) },
  loopFirst: { chars: 8400, render: () => loop(0, true) },
  loopContinuation: { chars: 2200, render: () => loop(1, false) },
  loopReanchor: { chars: 8400, render: () => loop(10, true) },
  reviewLoopFirst: { chars: 5000, render: () => loop(0, true, true) },
  reviewLoopContinuation: { chars: 2000, render: () => loop(1, false, true) },
  reviewLoopReanchor: { chars: 5000, render: () => loop(10, true, true) },
  // Oct-30 merge: main's cleanup rule now preserves installed dependencies for the
  // verifier. Actual worker/livetest/fix renders are 3,368 / 3,333 / 919 characters.
  // 14 Nov: live-test capability repair puts the capability-gap rules (investigate before asking a human, the
  // report tool and its field list with one example payload, authority and cross-project limits) on every worker,
  // triage and checker prompt, plus the checker's repair-probe rules. Measured: worker 7,718, livetest worker 7,818,
  // resume 8,160, resume + conflicts 8,736, step-up 9,750, livetest step-up 9,850, verifier 10,134,
  // livetest verifier 8,604, triage 7,457 before compaction. Removed 451 characters of repeated field
  // descriptions and prose per prompt while preserving the complete example and authority rules.
  // The allocator ownership rule adds 131 chars to livetest workers/step-up. New measures:
  // 7,267 / 7,498 / 7,709 / 8,285 / 9,299 / 9,530 / 9,683 / 8,153 / 7,006.
  // 17 Nov (queue must not undo James's direct changes): every worker report instruction names `stale_plan_text`, the
  // conflict and step-up prompts carry the keep-the-direct-change rule, and the checker's PASS example shows one stale
  // sentence. (The direct-change list itself is data, absent from these fixtures.) Measured: worker 7,373, conflict 757,
  // resume 7,815, continue + conflicts 926, resume + conflicts 8,574, step-up 9,535, livetest step-up 9,614, worker
  // reminder 2,217, verifier 9,830, ticket worker 6,067, ticket resume 6,428, ticket step-up 8,090; rounded up to 100.
  // 9 Dec 2026 (queue keeps going, Step 6): a close-out job's task and goal text is longer, and it is logged under the same
  // key, so the logged key carries the close-out case (worker 8,133, resume 8,575, resume + conflicts 9,597, step-up 10,295, verifier
  // 10,331 before rounding up to 100). The ordinary-job entries beside them keep the earlier ceilings.
  // 9 Dec 2026 (queue keeps going, Step 7): the report instruction gained the `nothing_to_change` line (209 characters on every
  // worker prompt). Measured: worker 8,342, ordinary worker 7,582, livetest worker 7,870, resume 8,784 / 8,024, resume + conflicts
  // 9,806 / 9,046, step-up 10,504 / 9,744, livetest step-up 10,032, reminder 2,426, ticket worker 6,276, ticket resume 6,637,
  // ticket step-up 8,299; rounded up to 100.
  // 9 Dec 2026 (leaner sessions, Step 7): the missing-tool rules (report, schema, example, authority, cross-project) moved
  // into the description of `plan_queue_report_capability_gap`; a local queue prompt keeps one pointer line (the remote
  // variant keeps the full text and is not logged here). About 1,516 characters shorter on every prompt that carried them.
  // Measured: worker 6,826 / 6,066 ordinary, livetest worker 6,354, resume 7,268 / 6,508, resume + conflicts 8,290 / 7,530,
  // step-up 8,988 / 8,228, livetest step-up 8,516, verifier 8,815 / 8,480, livetest verifier 6,811, triage 6,365, ticket
  // worker 4,760, ticket resume 5,121, ticket step-up 6,783; each ceiling is the new size rounded up to 100.
  // 15 Dec 2026 (Copilot check A, LT-1368): the first worker prompts (plans, live checks, tickets) now carry the tool discovery
  // steps in front of the report instruction (about 560 characters, repeated in resume and step-up prompts). Measured: worker 7,407 /
  // 6,647 ordinary, livetest worker 7,514, resume 7,849 / 7,089, resume + conflicts 8,871 / 8,111, step-up 9,569 / 8,809, livetest
  // step-up 9,676, ticket worker 5,341, ticket resume 5,702, ticket step-up 7,364; each ceiling is the new size rounded up to 100.
  queueWorker: { chars: 7500, render: () => buildWorkerPrompt(closeOut) },
  queueWorkerOrdinary: { chars: 6700, render: () => buildWorkerPrompt(queue) },
  // 13 Nov: the livetest worker starts its dev app on the test Mac with a named command and port, instead of building
  // here. Measured: livetest worker 5,289, livetest step-up 7,321 before the capability-gap rules. 14 Nov (Step 8): it
  // no longer repeats the autonomy rules in its own bullet; ceilings round up to 100 (see the 14 Nov note above).
  // 9 Dec 2026 (upkeep plan 13, Step 2): the register-archive line added 209 characters to the livetest worker and so to the
  // livetest step-up that contains it. Measured: livetest worker 7,661, livetest step-up 9,823; rounded up to 100.
  // 11 Dec 2026 (queue keeps going, Step 15): the nightly-run marking rule (Needs you / Failed / Passed lines, and which checks
  // a night leaves alone) replaced a one-line rule. Measured: livetest worker 6,933, livetest step-up 9,095; rounded up to 100.
  queueLivetestWorker: { chars: 7600, render: () => buildWorkerPrompt({ ...queue, kind: 'livetests' }) },
  queueFix: { chars: 1400, render: () => buildFixPrompt(1, 3, [{ severity: 'high', confidence: 90, summary: 'The fixture retry is missing.', file: 'fixture.ts:1', evidence: 'Pinned evidence.' }]) },
  // 26 Nov: the conflict prompt gained Phase B Step 8(i) (prefer the base branch; regenerate generated files with the repository's own generators). Measured: conflict 1,020, continue + conflict 1,189, resume + conflicts 8,837; ceilings round up to 100.
  queueConflict: { chars: 1100, render: () => buildConflictPrompt('main', ['fixture.ts']) },
  queueGateFailure: { chars: 500, render: () => buildGateFailurePrompt('npm run lint', 'Pinned failure output') },
  queueActiveDocuments: { chars: 1000, render: () => buildActiveDocumentsPrompt(['/workspace/docs/fixture_plan.md']) },
  // The resumed worker carries that same dependency-preserving rule (3,759 chars).
  queueResume: { chars: 7900, render: () => buildResumePrompt(closeOut, 'Continue verified earlier work') },
  queueResumeOrdinary: { chars: 7100, render: () => buildResumePrompt(queue, 'Continue verified earlier work') },
  // Nov-07: every worker turn now ends with the plan_queue_report_ready instruction (about 650 characters; later turns
  // add a shorter "report again" clause). Renders: worker 4,510, livetest worker 5,010, fix 1,352, conflict 574,
  // gate failure 452, active documents 983, resume 4,901, continue + conflicts 743, resume + conflicts 5,477,
  // step-up 6,463, livetest step-up 6,963; ceilings round up to 100.
  // Newly accounted complete queue turns, measured Oct-31 and rounded to 100:
  // continue 167, continue + conflicts 575, resume + conflicts 4,167,
  // step-up 4,888 (livetest 4,853), verifier reminder 1,284. Existing caps stay.
  // 8 Nov (replay onto main with the Oct-2 stack): the stack's Status-block, root-history, foreground-checks and step-scope rules sit on top of main's deferred-checks wording. Measured: worker 5,189, resume 5,631, resume + conflicts 6,207, step-up 7,221, livetest step-up 7,224, triage 4,763; ceilings round up to 100.
  queueContinue: { chars: 200, render: () => buildContinuePrompt(queue, 'Continue verified earlier work') },
  queueContinueConflict: { chars: 1300, render: () => buildContinuePrompt(queue, 'Continue verified earlier work') + conflictAddendum() },
  queueResumeConflict: { chars: 8900, render: () => buildResumePrompt(closeOut, 'Continue verified earlier work') + conflictAddendum() },
  queueResumeConflictOrdinary: { chars: 8200, render: () => buildResumePrompt(queue, 'Continue verified earlier work') + conflictAddendum() },
  queueStepUp: { chars: 9600, render: () => buildStepUpPrompt(closeOut, 3, findings) },
  queueStepUpOrdinary: { chars: 8900, render: () => buildStepUpPrompt(queue, 3, findings) },
  // 9 Dec 2026 (upkeep plan 13, Step 2): same register-archive line; measure given above the livetest worker entry.
  queueLivetestStepUp: { chars: 9700, render: () => buildStepUpPrompt({ ...queue, kind: 'livetests' }, 3, findings) },
  queueWorkerReminder: { chars: 2500, render: () => buildWorkerReminderPrompt(item.id, 1, 2, WORKER_WAIT_RULE) },
  queueWorkerRetry: { chars: 100, render: () => QUEUE_WORKER_RETRY_PROMPT },
  queueVerifierReminder: { chars: 1300, render: () => buildVerifierReminderPrompt(item.id, 1, 2) },
  // Main's verifier handoff requires waiting for background gates, Harness tool
  // discovery, an accepted verdict receipt and (Oct-30) installing missing dependencies
  // from the lockfile. Actual renders match main: 3,790 / 4,126 chars, rounded to 100.
  // 8 Nov (deferred checks): the report instruction now says each deferred check must also be written in the
  // _livetest.md (~110 chars on every worker prompt; measured: 4,623 / 5,123 / 5,014 / 5,590 / 6,576 / 7,076). The verifier gained
  // the finding-kind rules, the plan deferral rules and the PASS/FAIL example calls: 7,080 / 5,550.
  // 26 Nov (October follow-ups 4c): one rating rule tells the verifier when a finding is critical or high (about 195 characters). Measured: 9,996 / 8,327, rounded up to 100.
  // 10 Dec 2026 (queue keeps going, step 13): the finding-kind rule now says a plan job with only setup findings lands,
  // adding about 160 characters to the verifier and ticket-checker prompts. Measured: ordinary 8,565, live-check 6,969, ticket checker 6,258.
  // 23 Dec 2026 (Harness learns, step 1): findings could not be counted by kind, so the plan and ticket checkers are told to give
  // each code finding a `fault` and, when it could recur, a `lesson`, with both in the example call (about 570 characters).
  // Measured: close-out 9,470, ordinary 9,135, ticket checker 6,828. The live-check prompt did not change.
  queueVerifier: { chars: 9500, render: () => buildVerifierPrompt(closeOutVerifier) },
  queueVerifierOrdinary: { chars: 9200, render: () => buildVerifierPrompt(verifier) },
  queueLivetestVerifier: { chars: 7000, render: () => buildVerifierPrompt({ ...verifier, kind: 'livetests' }) },
  // 17 Nov (Linear step 4): the five ticket prompts, measured with the small fixture brief above (worker 5,956, fix 1,806, resume 6,317, step-up 7,849, checker 6,100) and rounded up to 100.
  // They share the plan prompts' rules by import; a ticket's own text adds up to 12,000 characters inside its block.
  queueTicketWorker: { chars: 5400, render: () => buildTicketWorkerPrompt(ticketPrompt) },
  queueTicketFix: { chars: 2050, render: () => buildTicketFixPrompt(ticketPrompt, 1, 3, findings) },
  queueTicketResume: { chars: 5800, render: () => buildTicketResumePrompt(ticketPrompt, 'Continue verified earlier work') },
  queueTicketStepUp: { chars: 7400, render: () => buildTicketStepUpPrompt(ticketPrompt, 3, findings) },
  queueTicketChecker: { chars: 6900, render: () => buildTicketCheckerPrompt({ ...ticketPrompt, baseBranch: 'main', gates: ['npm run lint', 'npm run test:quiet'] }) },
  // 16 Nov (merge): main's capability-gap triage wording plus the tool-discovery steps (LT-722): 7,881 chars, rounded to 100.
  // 10 Dec 2026 (Step 14): the `live-only` answer's line, 6,624 chars, rounded to 100.
  queueTriage: { chars: 6700, render: () => buildTriagePrompt('run-budget', ['/workspace/docs/fixture_plan.md']) },
  // 30 Dec 2026 (Harness learns, step 3): a worker never heard what Reviewers failed earlier jobs for, and a Reviewer named one
  // mistake several ways. The worker block's ceiling is its own limit (measured 1,156); the labels measured 643, rounded up to 100.
  queueWorkerAdvice: { chars: 2100, render: () => buildWorkerAdvice({ faults: adviceFaults, lessons: [] }).lines.join('\n') },
  queueReviewerAdvice: { chars: 700, render: () => buildReviewerAdvice({ labels: adviceLabels, lessons: [] }).lines.join('\n') },
  structuredReview: { chars: 3700, render: () => buildStructuredReviewPrompt('Review the fixture', 'Pinned implementation', REVIEW_ANGLES[0], ['fixture.ts']) },
  tieredReview: { chars: 4600, render: () => buildTieredReviewPrompt('Review the fixture', 'Pinned implementation', REVIEW_ANGLES[0], ['fixture.ts']) },
  structuredRepair: { chars: 1300, render: () => buildReviewFormatRepairPrompt('structured', 'Pinned invalid response') },
  tieredRepair: { chars: 1800, render: () => buildReviewFormatRepairPrompt('tiered', 'Pinned invalid response') },
  // 26 Dec 2026: the review prompt plus one closing line, sent once to a reviewer whose reply was blank. Measured 3,748 and 4,662.
  structuredReask: { chars: 3800, render: () => buildReviewReaskPrompt(buildStructuredReviewPrompt('Review the fixture', 'Pinned implementation', REVIEW_ANGLES[0], ['fixture.ts'])) },
  tieredReask: { chars: 4700, render: () => buildReviewReaskPrompt(buildTieredReviewPrompt('Review the fixture', 'Pinned implementation', REVIEW_ANGLES[0], ['fixture.ts'])) },
  // Fresh-eyes ping-pong reviewer (agentic-pingpong-reviewer.ts) and its one format repair. The logged keys `pingPongReview`
  // and `pingPongRepair` carry their largest real case, as `titleRequest` does. A review prompt admits a diff of up to
  // MAX_REVIEW_DIFF_CHARS (60,000) in which every character can be escaped, plus the truncation note naming 40 paths: a diff
  // made of "</diff" costs 72,575, and 74,467 over the cap with 60 changed files. The repair carries the previous answer
  // cut at 40,000 characters: 42,105. The goal, ledger and delta note are not capped by the reviewer, so these ceilings
  // assume ordinary ones (a short goal, an empty ledger); a logged size above them points at one of those. The three small
  // fixtures below keep the fixed wording of each prompt under its own ceiling (measured 2,844 / 2,611 / 2,128).
  pingPongReview: { chars: 75000, render: () => buildPingPongReviewPrompt({ ...pingPong, diff: '</diff'.repeat(20_000), changedFiles: pingPongChangedFiles }) },
  pingPongReviewNoDiff: { chars: 2900, render: () => buildPingPongReviewPrompt({ ...pingPong, diff: '' }) },
  pingPongReviewDiff: { chars: 2700, render: () => buildPingPongReviewPrompt(pingPong) },
  pingPongRepair: { chars: 42200, render: () => buildFormatRepairPrompt(pingPong, 'x'.repeat(50_000)) },
  pingPongRepairShort: { chars: 2200, render: () => buildFormatRepairPrompt(pingPong, 'Pinned invalid response') },
  // Local reviewer: the structured/tiered prompt plus the read-only evidence contract, and its one format repair (measured 3,767 / 4,681 / 168).
  localStructuredReview: { chars: 3800, render: () => buildLocalReviewPrompt({ workspaceRoot: '/workspace', taskDescription: 'Review the fixture', content: 'Pinned implementation', reviewDepth: 'structured' }) },
  localTieredReview: { chars: 4700, render: () => buildLocalReviewPrompt({ workspaceRoot: '/workspace', taskDescription: 'Review the fixture', content: 'Pinned implementation', reviewDepth: 'tiered' }) },
  localReviewRepair: { chars: 200, render: () => LOCAL_REVIEW_REPAIR_PROMPT },
  // Complete production resend at the retained-body cap (6,000), including wrappers,
  // closing-tag escaping and separators: 6,399 / 6,639 / 12,398 chars on Oct-31.
  // The logged key `codexStandingNotes` covers every resend, so its ceiling is the largest case: many
  // single-character notes, which maximize separators. The other two cases are fixtures, not logged keys.
  codexStandingNotes: { chars: 12400, render: () => standingNotes('x', 6000) },
  codexStandingNotesOneNote: { chars: 6400, render: () => standingNotes('x'.repeat(6000)) },
  codexStandingNotesEscaped: { chars: 6700, render: () => standingNotes('</harness_standing_notes>'.repeat(240)) },
  rtk: { chars: 1400, render: () => wrapRtkAwareness() },
  // The carry-on note after Harness stops a repeating turn: worst case is a tool label at its 60-character cap
  // (measured 417 on 16 Nov 2026; an ordinary 'bash' note is 341).
  toolLoopStopNote: { chars: 500, render: () => toolLoopStopNote({ detector: 'ping-pong', toolName: `${'x'.repeat(200)}/${'x'.repeat(200)}`, count: 6 }) },
  // Check-in on a session that stopped to wait: the quoted wait is cut to 160 characters (measured 593 on 24 Nov 2026).
  waitingCheckIn: { chars: 650, render: () => buildWaitingCheckInPrompt('x'.repeat(160)) },
  // An email a session waited for: the worst case is one batch with every kind of news in it.
  mailMatch: { chars: 1100, render: () => mailMatch() },
  // Added to a job that an email started, or that reviews collected email. The longer of the two.
  mailJobNote: { chars: 700, render: () => (['matched', 'review'] as const).map(buildMailJobNote).sort((a, b) => b.length - a.length)[0] },
  // A second opinion's concerns handed back to the agent; the button and the automatic send share the text. The logged
  // key covers every send, so its ceiling is the worst case: notes that exactly fill the 24,000-character ceiling plus
  // the "left out" line (measured 24,419 on 25 Dec 2026). An ordinary review with three notes measures 692.
  secondOpinionFollowUp: { chars: 24500, render: () => secondOpinionFollowUp(Array.from({ length: 12 }, (_, index) => `${String(index).padStart(3, '0')}${'x'.repeat(2994)}`)) },
  secondOpinionFollowUpOrdinary: { chars: 700, render: () => secondOpinionFollowUp(['a'.repeat(100), 'b'.repeat(100), 'c'.repeat(100)]) },
  summaryHelper: { chars: 400, render: () => SUMMARIZE_SYSTEM_PROMPT },
  subqueryHelper: { chars: 300, render: () => SUBQUERY_SYSTEM_PROMPT },
  titleSystem: { chars: 700, render: () => TITLE_SYSTEM_PROMPT },
  // Session watcher judge, measured 16 Nov 2026 at 3,144 characters; its input is bounded by watcher-brief.spec.ts.
  watcherJudgeSystem: { chars: 3200, render: () => WATCHER_JUDGE_SYSTEM_PROMPT },
  // Auto-title cuts the message to 2,000 characters plus '...' (MAX_INPUT_LENGTH), then JSON-escapes it: every '<'
  // becomes 6 characters. The logged key `titleRequest` covers every title request, so its ceiling is that worst
  // case (12,239 chars); ordinary 2,000-character prose renders 2,239 and a short message 260.
  titleRequest: { chars: 12300, render: () => buildTitleUserPrompt(`${'<'.repeat(2000)}...`, ['fixture.ts']) },
  titleRequestLongProse: { chars: 2300, render: () => buildTitleUserPrompt(`${'x'.repeat(2000)}...`, ['fixture.ts']) },
  titleRequestShort: { chars: 300, render: () => buildTitleUserPrompt('Apply the fixture change', ['fixture.ts']) },
  // A picture-only opener sends the opening and the assistant reply at 1,000 characters each, so the escaped
  // worst case stays inside the `titleRequest` ceiling above.
  titleRequestWithReply: { chars: 12300, render: () => buildTitleUserPrompt(`${'<'.repeat(1000)}...`, ['fixture.ts'], `${'<'.repeat(1000)}...`) },
  // Connector tools (13 Dec 2026): the six descriptions a session gets when it finds them, measured at 1,487 characters.
  connectorToolDescriptions: { chars: 1500, render: () => CONNECTOR_TOOL_DESCRIPTIONS.join('\n') },
  // 21 Dec 2026: the scheduled-run reply contract, with its nothing-to-do line (measured 729; the quiet-only one was 532).
  automationReplyContract: { chars: 800, render: () => appendRunReplyContract('', 'scheduled') },
};

describe('prompt character budgets', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...resolved, timeZone: 'UTC' });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it.each(Object.entries(BUDGET))('%s stays within its measured ceiling', (_surface, entry) => {
    expect(entry.render().length).toBeLessThanOrEqual(entry.chars);
  });
});

describe('logged prompt surfaces', () => {
  it.each(PROMPT_SURFACES)('%s is a key of the budget table', (surface) => {
    expect(Object.keys(BUDGET)).toContain(surface);
  });

  it.each([
    'queueWorker', 'queueLivetestWorker', 'queueResume', 'queueResumeConflict', 'queueContinue', 'queueContinueConflict',
    'queueStepUp', 'queueLivetestStepUp', 'queueFix', 'queueConflict', 'queueGateFailure', 'queueActiveDocuments', 'queueWorkerReminder', 'queueVerifierReminder',
    'queueVerifier', 'queueLivetestVerifier', 'queueTriage',
    'queueTicketWorker', 'queueTicketFix', 'queueTicketResume', 'queueTicketStepUp', 'queueTicketChecker',
  ] as const)('a rendered %s prompt is logged under that key', (surface) => {
    expect(queuePromptSurface(BUDGET[surface].render())).toBe(surface);
  });

  it('logs no surface for a queue prompt that has no ceiling', () => {
    expect(queuePromptSurface('James says: carry on using your best judgement.')).toBeUndefined();
  });

  it.each([
    ['loopFirst', { reviewDriven: false, seq: 0, reanchored: true }],
    ['loopContinuation', { reviewDriven: false, seq: 1, reanchored: false }],
    ['loopReanchor', { reviewDriven: false, seq: 10, reanchored: true }],
    ['reviewLoopFirst', { reviewDriven: true, seq: 0, reanchored: true }],
    ['reviewLoopContinuation', { reviewDriven: true, seq: 1, reanchored: false }],
    ['reviewLoopReanchor', { reviewDriven: true, seq: 10, reanchored: true }],
  ] as const)('a %s iteration is logged under that key', (surface, input) => {
    expect(loopPromptSurface(input)).toBe(surface);
  });
});
