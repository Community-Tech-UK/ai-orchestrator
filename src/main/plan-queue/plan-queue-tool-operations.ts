/**
 * Maps the Plan Queue MCP tools onto the coordinator. Caller identity is the
 * RPC-authenticated instance id, never a tool argument.
 */

import { DEFAULT_PLAN_QUEUE_ACCOUNT_RULES, type PlanQueueControlArgs, type PlanQueueControlPayload, type PlanQueueItemDto, type PlanQueueItemState, type PlanQueueRunDto } from '@contracts/schemas/plan-queue';
import type { PlanQueueToolOperations } from '../mcp/plan-queue-tools';
import { getAutomationStore } from '../automations';
import { getSettingsManager } from '../core/config/settings-manager';
import { getLogger } from '../logging/logger';
import type { PlanQueueCoordinator } from './plan-queue-coordinator';
import { describeAccountRules, copilotLabel, poolLabel } from './plan-queue-account-rules';
import { describeRouting, routeChoiceFromArgs } from './plan-queue-routing';
import { recordWorkerReport } from './plan-queue-worker-report';
import { runMayCarryTicketText } from './plan-queue-set-aside';
import { readLinkedPlanQueueFolders, readSavedPlanQueueFolders, resolveListedWorkspace } from './plan-queue-saved-folders';
import { getLivetestChildService, isLivetestChild } from './plan-queue-livetest-child';
import { describeRunEvidence, PLAN_QUEUE_EVIDENCE_EVENT_LIMIT } from './plan-queue-run-evidence';
import { describeQueueHealth } from '../../shared/utils/plan-queue-health-lines';
import { planQueueRunCanMove } from '../../shared/utils/plan-queue-run-movable';
import { providerName } from '../../shared/display-names';
import { CHECKER_PUT_BACK } from './plan-queue-checker-health';
import { nextClockTimeInZone, nextLocalClockTime } from './plan-queue-run-window';
import { describeLeftOut } from './plan-queue-nightly-selection';

const logger = getLogger('PlanQueueToolOperations');

/** James's account rules as one line, labelled by account name; null when none are set. */
function accountRulesLine(): string | null {
  const settings = getSettingsManager().getAll();
  return describeAccountRules(settings.planQueueAccountRules ?? DEFAULT_PLAN_QUEUE_ACCOUNT_RULES, (ref) => (ref.provider === 'copilot'
    ? copilotLabel(settings.copilotAccountProfiles ?? [], ref.accountId)
    : poolLabel(settings.providerAccountProfiles ?? [], ref.provider, ref.accountId)));
}

/** When a run asked to end at `hhmm` ends: in the calling scheduled job's time zone, else on the app's own clock. */
function windowEndsAt(callerInstanceId: string, hhmm: string): number {
  const zone = getAutomationStore().getRunByInstance(callerInstanceId)?.configSnapshot?.schedule.timezone;
  return zone ? nextClockTimeInZone(Date.now(), hhmm, zone) : nextLocalClockTime(Date.now(), hhmm);
}

/** "workers, checkers and the step-up worker". */
function setAsideRoles(roles: readonly ('workers' | 'checkers' | 'step-up')[]): string {
  const names = roles.map((role) => (role === 'step-up' ? 'the step-up worker' : role));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join('');
}

function itemSummary(item: PlanQueueItemDto) {
  return {
    itemId: item.id,
    document: item.sourceRef,
    state: item.state,
    round: item.round,
    ...(item.question ? { question: item.question } : {}),
    ...(item.parkReason ? { parkReason: item.parkReason } : {}),
    ...(item.branchName ? { branch: item.branchName } : {}),
    ...(item.steppedUpAt ? { handedToStepUpAt: new Date(item.steppedUpAt).toISOString() } : {}),
    ...(item.detail ? { detail: item.detail } : {}),
    ...(item.discardedAt ? { discardedAt: item.discardedAt } : {}),
    ...(item.verdict ? { verdict: item.verdict.verdict, findings: item.verdict.findings } : {}),
  };
}

/**
 * A run of Linear tickets lists their titles and details, so a Set aside agent that is about to be handed one stops
 * being ticket-free first (`PlanQueueSetAsideAgents.clearTicketFreeMark`; no-op for any other caller).
 */
function clearTicketFreeMarkForTickets(coordinator: PlanQueueCoordinator, callerInstanceId: string, runs: readonly Pick<PlanQueueRunDto, 'kind' | 'config' | 'items'>[]): void {
  if (runs.some((run) => runMayCarryTicketText(run, run.items))) {
    coordinator.setAside.agents.clearTicketFreeMark(callerInstanceId);
  }
}

/** Names no command: moving a run to end a restriction on its own sessions is James's to do. */
const OWNER_WITHHOLDS_BROWSER = 'Sessions this run starts get no browser or desktop control, because its parent session counts as Linear ticket work '
  + '(every Set aside session does). This is intended. James can move the run to an ordinary session: Move on the Plan Queue page.';

function runSummary(run: PlanQueueRunDto) {
  const accountRules = accountRulesLine();
  return {
    runId: run.id,
    parentInstanceId: run.parentInstanceId,
    kind: run.kind,
    status: run.status,
    ...(run.ownerWithholdsBrowser ? { ownerNotice: OWNER_WITHHOLDS_BROWSER } : {}),
    workspace: run.workspaceCwd,
    baseBranch: run.config.baseBranch,
    ...(run.config.routing ? { routing: describeRouting(run.config.routing) } : {}),
    ...(accountRules ? { accountRules } : {}),
    relaxedSettings: run.relaxedSettings,
    items: run.items.map(itemSummary),
  };
}

function toControlPayload(args: Exclude<PlanQueueControlArgs, { action: 'put-checker-back' }>): PlanQueueControlPayload {
  switch (args.action) {
    case 'handover':
      return { action: 'handover', runId: args.run_id, targetInstanceId: args.target_instance_id };
    case 'set-routing':
      return { action: 'set-routing', runId: args.run_id, routing: {
        workers: args.routing.workers.map(routeChoiceFromArgs),
        verifiers: args.routing.verifiers.map(routeChoiceFromArgs),
        ...(args.routing.step_up ? { stepUp: routeChoiceFromArgs(args.routing.step_up) } : {}),
      }, ...(args.move_in_progress !== undefined ? { moveInProgress: args.move_in_progress } : {}) };
    case 'pause':
    case 'resume':
    case 'cancel':
    case 'adopt':
    case 'request-handover':
      if (!args.run_id) throw new Error(`${args.action} needs run_id`);
      return { action: args.action, runId: args.run_id };
    default:
      if (!args.item_id) throw new Error(`${args.action} needs item_id`);
      return { action: args.action, itemId: args.item_id };
  }
}

/**
 * Puts a reviewer Harness left out back into use. Not a run or item action, so it does not go to the coordinator's control.
 * A queue session may not do it, as with `moveRun`: its own run's reviewers are not for it to change.
 */
function putCheckerBack(queue: PlanQueueCoordinator, callerInstanceId: string, providerAsGiven: string) {
  if (queue.isQueueInstance(callerInstanceId) || isLivetestChild(callerInstanceId)) throw new Error('Plan Queue workers, checkers and triage cannot put a reviewer back.');
  const provider = providerAsGiven.toLowerCase();
  const name = providerName(provider);
  const health = queue.store.checkerHealth;
  const job = health.latestNoticeJob(provider);
  if (!health.putCheckerBack(provider)) return { done: true, message: `The ${name} reviewer was not left out, so there was nothing to put back.` };
  // From and to the same state: a null "from" would read as the job entering that state.
  if (job) queue.history.recordEvent({ itemId: job.itemId, runId: job.runId, fromState: job.state as PlanQueueItemState, toState: job.state as PlanQueueItemState, reason: CHECKER_PUT_BACK, round: job.round, tokens: 0,
    detailHead: `The ${name} reviewer was put back by hand, so it is back in use.` });
  logger.info('Plan queue reviewer put back through aio-mcp', { provider, requestedBy: callerInstanceId });
  return { done: true, message: `The ${name} reviewer is back in use in the Plan Queue.` };
}

export function createPlanQueueToolOperations(coordinator: () => PlanQueueCoordinator): PlanQueueToolOperations {
  return {
    livetestChildStart: (caller, args) => getLivetestChildService().start(caller, args),
    livetestChildRead: (caller, args) => getLivetestChildService().read(caller, args.child_id, args.last_n),
    livetestChildMessage: (caller, args) => getLivetestChildService().message(caller, args.child_id, args.message),
    livetestChildRemove: (caller, args) => getLivetestChildService().remove(caller, args.child_id),
    reportCapabilityGap: (caller, args) => coordinator().capabilities.reportGap(caller, args),
    reportCapabilityProbe: (caller, args) => coordinator().capabilities.reportProbe(caller, args),
    reportCapabilityCheck: (caller, args) => coordinator().capabilities.reportCheck(caller, args),
    async authorizeCapabilityRepairs(caller, args) {
      await coordinator().authorizeCapabilityRepairs(caller, args.run_id, args.repository);
      return { authorised: true, message: 'Repairs may run in this repository under the existing restrictions. Original checks remain open until independently verified.' };
    },
    async start(callerInstanceId, args) {
      if (args.window_ends_at !== undefined && args.kind !== 'livetests') throw new Error('window_ends_at is only for livetests runs.');
      // Checked before anything starts: a folder James has neither listed nor linked to a Linear project is refused,
      // in words the session can pass on. The two settings are read side by side; neither is copied into the other.
      const workspaceCwd = args.workspace === undefined
        ? undefined
        : await resolveListedWorkspace(args.workspace, [...readSavedPlanQueueFolders(), ...readLinkedPlanQueueFolders()]);
      const queue = coordinator();
      const following = queue.setAside.scope.prepareStart(callerInstanceId, { workspaceCwd, glob: args.glob, correctsItemId: args.corrects_item_id });
      if (following?.sharedRunId) return { runId: following.sharedRunId, message: 'That is already being built for another repair, so no second run was started. Harness resumes this repair by itself when that run has merged.' };
      const start = async () => queue.startRun({
        ...(following ? { recheck: following.recheck } : {}),
        ...(following?.correctsRepairId ? { correctsRepairId: following.correctsRepairId } : {}),
        parentInstanceId: callerInstanceId,
        ...(workspaceCwd === undefined ? {} : { workspaceCwd }),
        kind: args.kind,
        glob: args.glob,
        config: {
          ...(args.capability_repair_repository ? { capabilityRepairRepository: args.capability_repair_repository } : {}),
          ...(args.worker_slots ? { workerSlots: args.worker_slots } : {}),
          ...(args.verification_slots ? { verificationSlots: args.verification_slots } : {}),
          ...(args.check_batch_size !== undefined ? { checkBatchSize: args.check_batch_size } : {}),
          ...(args.max_rounds ? { maxRounds: args.max_rounds } : {}),
          ...(args.relax_settings !== undefined ? { relaxSettings: args.relax_settings } : {}),
          ...(args.keep_on_this_mac !== undefined ? { keepOnThisMac: args.keep_on_this_mac } : {}),
          ...(args.verifier_gates ? { verifierGates: args.verifier_gates } : {}),
          ...(args.post_merge_gate ? { postMergeGate: args.post_merge_gate } : {}),
          ...(args.window_ends_at ? { scheduledWindow: { endsAt: windowEndsAt(callerInstanceId, args.window_ends_at) } } : {}),
        },
        routing: {
          ...(args.workers ? { workers: args.workers.map(routeChoiceFromArgs) } : {}),
          ...(args.verifiers ? { verifiers: args.verifiers.map(routeChoiceFromArgs) } : {}),
          ...(args.step_up ? { stepUp: routeChoiceFromArgs(args.step_up) } : {}),
        },
      });
      const { run, excluded, routingSetAside, accountNotes, checklistSetAside, leftOut } = await start().finally(() => following?.end());
      following?.started(run.id);
      return {
        ...runSummary(run),
        excluded,
        message: (run.items.length === 0
          ? (leftOut?.length ? 'No file was left to run.' : 'No matching documents were found.')
          : 'The run has started. Workers appear nested under this session. ' + (getSettingsManager().get('planQueueQuestionsDestination') === 'parent-chat'
            ? 'Documents that need James will arrive as a message with questions to ask him'
            : 'Documents that need James wait on the Plan Queue page for him to answer; plan_queue_status lists them')
            + '; a summary arrives when the run ends. Use plan_queue_status to check progress.')
          + (excluded.length ? ' Some documents belong to another active run. Use resume for a paused run or resume-item for a parked job. You only need to adopt a stranded run to take ownership.' : '')
          + (routingSetAside.length ? ` James's saved Plan Queue choice for ${setAsideRoles(routingSetAside)} was used instead of the one you passed.` : '')
          + (checklistSetAside ? ' James\'s saved checklist for this folder was used instead of the verifier_gates and post_merge_gate you passed.' : '')
          + accountNotes.map((note) => ` ${note}`).join('')
          + (leftOut?.length ? ` ${describeLeftOut(leftOut)}` : ''),
      };
    },
    status(callerInstanceId, runId, evidence) {
      if (evidence && !runId) throw new Error('evidence needs run_id');
      if (runId) {
        const run = coordinator().getRunDto(runId);
        if (!run) throw new Error(`Plan queue run not found: ${runId}`);
        clearTicketFreeMarkForTickets(coordinator(), callerInstanceId, [run]);
        const capabilities = coordinator().capabilities.summaries(runId);
        if (!evidence) return { ...runSummary(run), capabilityRepairs: capabilities };
        const events = coordinator().listRunEvents(runId, PLAN_QUEUE_EVIDENCE_EVENT_LIMIT + 1);
        return { ...runSummary(run), capabilityRepairs: capabilities, evidence: describeRunEvidence(run, events, Date.now(), coordinator().listVerdictEvidence(runId)) };
      }
      // Nine short lines for the whole queue, in the same words as the Plan Queue page; not repeated per run.
      const health = describeQueueHealth(coordinator().getQueueHealth());
      const runs = coordinator().listRunDtos(10);
      clearTicketFreeMarkForTickets(coordinator(), callerInstanceId, runs);
      return { runs: runs.map(runSummary), alerts: coordinator().getAlerts(),
        queueHealth: { heading: health.heading, ...(health.notice ? { notice: health.notice } : {}),
          ...Object.fromEntries(health.lines.map(line => [line.label, line.value])) } };
    },
    async answer(callerInstanceId, itemId, optionId) {
      await coordinator().answer(itemId, { optionId }, callerInstanceId);
      return { recorded: true };
    },
    async control(callerInstanceId, args) {
      if (args.action === 'put-checker-back') return putCheckerBack(coordinator(), callerInstanceId, args.provider);
      await coordinator().control(toControlPayload(args), callerInstanceId);
      return { done: true };
    },
    // One page update per run, and a job that fails does not stop the rest.
    discardItems: (callerInstanceId, itemIds) => coordinator().quietly(async () => {
      const discarded: string[] = [];
      const leftInPlace: { itemId: string; what: string[] }[] = [];
      const failed: { itemId: string; error: string }[] = [];
      const assertKept = coordinator().setAside.scope.watchKept(callerInstanceId);
      for (const itemId of itemIds) {
        try {
          assertKept();
          await coordinator().control({ action: 'discard-item', itemId }, callerInstanceId);
          discarded.push(itemId);
          const { branchName, worktreePath } = coordinator().getItem(itemId);
          const what = [branchName, worktreePath].filter((left) => left !== null);
          if (what.length > 0) leftInPlace.push({ itemId, what });
        } catch (error) {
          failed.push({ itemId, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return { discarded, leftInPlace, failed };
    }),
    setAside: (callerInstanceId, args) => coordinator().setAside.agents.review(callerInstanceId, args),
    clearSetAside: (callerInstanceId) => coordinator().setAside.agents.clear(callerInstanceId),
    takeOverSetAside: (callerInstanceId, args) => coordinator().setAside.takeOver(callerInstanceId, args.workspace),
    answerSetAside: (callerInstanceId, args) => coordinator().setAside.answer(callerInstanceId, args),
    reportSetAside: (callerInstanceId, args) => coordinator().setAside.report(callerInstanceId, args),
    reportVerdict: (callerInstanceId, args) => coordinator().reportVerdict(callerInstanceId, args),
    reportTriage: (callerInstanceId, args) => coordinator().reportTriage(callerInstanceId, args),
    async reportReady(callerInstanceId, args) {
      const result = recordWorkerReport(coordinator(), callerInstanceId, args);
      for (const gap of args.capability_gaps ?? []) await coordinator().capabilities.reportGap(callerInstanceId, { item_id: args.item_id, gap });
      return result;
    },
    async moveRun(callerInstanceId, runId, targetInstanceId) {
      const queue = coordinator();
      // A queue session may not own a run (see startRun and requireSession), so it may not take or give one.
      if (queue.isQueueInstance(callerInstanceId)) throw new Error('Plan Queue workers, checkers and triage cannot move a run.');
      const run = queue.getRunDto(runId);
      if (!run) throw new Error(`Plan queue run not found: ${runId}`);
      const assertAllowed = queue.setAside.scope.watchRun(callerInstanceId, () => queue.getRun(runId), 'handover');
      if (!planQueueRunCanMove(run)) throw new Error(`Plan Queue run ${runId} has finished and holds no set-aside work; there is nothing to move.`);
      // No caller: the move carries James's authority, like the panel. The MCP handover stays owner-only.
      await queue.control({ action: 'handover', runId, targetInstanceId }, undefined, 'operator', assertAllowed);
      logger.info('Plan queue run moved through aio-mcp', { runId, requestedBy: callerInstanceId, ownerInstanceId: targetInstanceId });
      return { ownerInstanceId: targetInstanceId };
    },
    // A live-test child is offered no queue controls, exactly like the queue's own sessions.
    isQueueInstance: (instanceId) => coordinator().isInitialized() && (coordinator().isQueueInstance(instanceId) || isLivetestChild(instanceId)),
  };
}
