import * as fs from 'node:fs/promises';
import { repositoryRoot } from './plan-queue-git';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';
import { heldForOwner, landedInOwnerRun, type CapabilityRepair } from './plan-queue-capability-store';
import { findProjectFiles } from './plan-queue-source-presence';
import { resumedByLabel } from './plan-queue-resume-base';
import type { PlanQueueAccountRules } from '@contracts/schemas/plan-queue';
import { mergePlanQueueAccountRules } from './plan-queue-account-rules';
import { AUTOMATION_PROVIDER_IDS } from '../../shared/types/automation-provider.types';
import { defaultPlanQueueRoutingDeps, type PlanQueueRoutingDeps } from './plan-queue-routing';
import { getLogger } from '../logging/logger';

const logger = getLogger('PlanQueueCapabilityControl');

export function capabilityProviderExclusions(routing: PlanQueueRoutingDeps | undefined): string[] {
  return AUTOMATION_PROVIDER_IDS.filter(provider => (routing ?? defaultPlanQueueRoutingDeps()).isProviderExcluded(provider));
}

export function capabilityAccountRulesFor(host: PlanQueueFlowHost, instanceId: string, current: PlanQueueAccountRules): PlanQueueAccountRules {
  const metadataRun = host.instances.getInstance(instanceId)?.metadata?.['planQueueRunId'];
  const runId = host.roleOf(instanceId)?.runId ?? (typeof metadataRun === 'string' ? metadataRun : undefined);
  return mergePlanQueueAccountRules(current, runId ? host.store.getRun(runId)?.config.capabilityRepairAccountRules : undefined);
}

/**
 * A control on a repair's run or job moves the repair with it. A job is found as the repair's own job, which covers a
 * repair built in an owner's ordinary run in another repository (`adoptOwnerRun`); a control on the whole run finds
 * only a repair run the queue started, as an owner's run is never paused or cancelled for its repair.
 */
export function noteCapabilityControl(host: PlanQueueFlowHost, runId: string, action: string, itemId: string | null): void {
  const id = host.getRun(runId).config.capabilityRepairId;
  const repair = (itemId && host.store.capabilities.forRepairItem(itemId)) || (id && host.store.capabilities.get(id));
  if (repair && action === 'discard-item') {
    // A discarded repair job no longer waits for what it reported; the owner can still restore it.
    if (repair.furtherPrerequisite) host.store.capabilities.save({ ...repair, furtherPrerequisite: undefined });
    return;
  }
  if (!repair || !['pause', 'resume', 'resume-item', 'retry-landing', 'land-anyway', 'cancel'].includes(action)) return;
  // Sending a set-aside repair to merge makes it active again, so a clash its worker fixes is not re-parked as waiting.
  // A cancelled or finished repair stays as it is.
  if ((action === 'retry-landing' || action === 'land-anyway') && repair.state !== 'waiting') return;
  const resumed = action !== 'pause' && action !== 'cancel';
  host.store.capabilities.save({ ...repair, autoPaused: false, operatorPaused: action === 'pause',
    state: action === 'cancel' ? 'cancelled' : resumed ? 'running' : repair.state, heldForOwner: resumed ? false : repair.heldForOwner,
    furtherPrerequisite: resumed ? undefined : repair.furtherPrerequisite });
}

/** Resuming an original job is its owner's release for a landed repair held after a failed rerun or an error. */
export function releaseHeldCapabilityRepairs(host: PlanQueueFlowHost, itemId: string): void {
  for (const repair of host.store.capabilities.forOrigin(itemId)) {
    if (repair.state === 'cancelled' || repair.state === 'resolved' || !heldForOwner(repair) || !repair.repairItemId || host.store.getItem(repair.repairItemId)?.state !== 'landed') continue;
    host.store.capabilities.save({ ...repair, heldForOwner: false, state: 'verifying-origin',
      detail: 'Its owner resumed the original job. Rechecking the original acceptance criteria.' });
  }
}

/**
 * A resumed job: an active repair again if it is one, and the owner's release for any held repair it waits on. The Sort
 * out agent's resume also lets a cancelled repair it waited on be built again, as at the press: a repair can be
 * cancelled while the agent works, such as when it discards the repair's own job.
 */
export function noteResumedCapabilityItem(host: PlanQueueFlowHost, runId: string, itemId: string, bySortOut: boolean): void {
  noteCapabilityControl(host, runId, 'resume-item', itemId);
  releaseHeldCapabilityRepairs(host, itemId);
  if (bySortOut) reopenCancelledRepairs(host, itemId);
}

/** The job stops waiting on its cancelled repairs, and the gap it reports again starts a fresh repair (`attach`). */
function reopenCancelledRepairs(host: PlanQueueFlowHost, itemId: string): void {
  const store = host.store.capabilities;
  for (const repair of store.forOrigin(itemId)) {
    if (repair.state !== 'cancelled') continue;
    if (!repair.reopenOnReport) store.save({ ...repair, reopenOnReport: true });
    for (const origin of store.origins(repair.id)) {
      if (origin.itemId === itemId && origin.state !== 'withdrawn' && origin.state !== 'passed') store.setOriginState(origin, 'withdrawn');
    }
  }
}

/** A missing control or setup this repository builds itself; a human boundary or another repository's repair is not. */
const buildableHere = (repair: CapabilityRepair): boolean => (repair.gap.classification === 'capability' || repair.gap.classification === 'setup')
  && (!repair.gap.repairRepository || repair.gap.repairRepository === repair.repository);

/** Called only after the ordinary parent-control check, and checked again after canonicalising paths. */
export async function enableCapabilityRepairs(host: PlanQueueFlowHost, runId: string, repository: string, authorize: () => unknown): Promise<void> {
  const target = await fs.realpath(await repositoryRoot(repository));
  const root = await fs.realpath(host.getRun(runId).workspaceCwd);
  authorize();
  const run = host.getRun(runId);
  if (run.config.capabilityRepairId) throw new Error('A repair run cannot authorise another repair.');
  if (run.status === 'cancelled') throw new Error('A cancelled source run cannot authorise capability repairs.');
  if (target !== root) throw new Error('Automatic capability repairs are restricted to this run’s repository. Cross-project repairs require an owner handoff.');
  recordRepairAuthorisation(host, run, target, 'The owner authorised this repository; the existing repair plan will be attempted again.');
}

/**
 * Sort out on the Set aside tab is James's go-ahead to build whatever the folder's set-aside jobs are missing (12 Dec
 * 2026: "write the test stuff or cli stuff or whatever it needs to actually finish the task"). So each run those jobs
 * belong to may repair its own repository, a cancelled run included, and so may the run that first reported a repair
 * one of them waits on that has not started. A repair starts only under a live owner, so the Sort out agent adopts
 * such a first reporter, or a run with a job set aside for a missing control, whose starting session has gone. A
 * cancelled repair a set-aside job waited on is marked, and the job stops waiting on it however it was cancelled:
 * resuming the job reopens its run, and the check that reports the gap again starts a fresh repair. A run whose folder
 * is not its repository's root, or is no longer a Git repository, is left as it is, as the owner's authorisation would
 * refuse it; a repair run never authorises another repair.
 */
export async function authoriseSetAsideRepairs(host: PlanQueueFlowHost, runIds: Iterable<string>, adopt: (runId: string) => Promise<void>): Promise<void> {
  const store = host.store.capabilities;
  const waitingJobs = (runId: string) => host.store.listItems(runId).filter(item => item.state === 'parked' && !item.discardedAt
    && (item.parkReason === 'needs-setup' || store.forOrigin(item.id).length > 0));
  // First the runs, each with its repository root, and the first reporters of repairs their jobs wait on.
  const roots = new Map<string, string>(), sources = new Set<string>(), pending = [...new Set(runIds)], seen = new Set<string>();
  for (let runId = pending.shift(); runId !== undefined; runId = pending.shift()) {
    if (seen.has(runId) || !host.store.getRun(runId) || host.getRun(runId).config.capabilityRepairId) continue;
    seen.add(runId);
    const { workspaceCwd } = host.getRun(runId);
    const root = await fs.realpath(workspaceCwd).catch(() => null);
    const repository = await repositoryRoot(workspaceCwd).then(found => fs.realpath(found)).catch(() => null);
    if (!root || repository !== root) {
      logger.info('Sort out left a run without repair authority: its folder is not a repository root', { runId, workspaceCwd });
      continue;
    }
    roots.set(runId, root);
    for (const item of waitingJobs(runId)) for (const repair of store.forOrigin(item.id)) {
      // A repair this job still waits on that has not started, and that its first reporter's authority would start.
      if (repair.repository !== root || repair.sourceRunId === runId || !buildableHere(repair)) continue;
      if ((repair.state !== 'waiting' && repair.state !== 'planned') || (repair.repairRunId && host.store.getRun(repair.repairRunId))) continue;
      if (!store.origins(repair.id).some(origin => origin.itemId === item.id && origin.state === 'waiting')) continue;
      sources.add(repair.sourceRunId);
      pending.push(repair.sourceRunId);
    }
  }
  // Then owners, before any authority: a repair the queue tries to start without a live owner waits for a new press.
  // Only runs a repair may start under: a first reporter, or a run with a job whose check lacks a control.
  for (const runId of roots.keys()) {
    if (!sources.has(runId) && !waitingJobs(runId).some(item => item.parkReason === 'needs-setup')) continue;
    if (host.liveParentId(host.getRun(runId))) continue;
    await adopt(runId).catch(error => logger.warn('Sort out could not adopt a run whose owner has gone', { runId, error: String(error) }));
  }
  // Last the authority, each run read again after the awaits: the agent may have reopened it, and it is saved whole.
  for (const [runId, root] of roots) {
    recordRepairAuthorisation(host, host.getRun(runId), root, 'Sort out authorised this repository; the existing repair plan will be attempted again.');
    for (const item of waitingJobs(runId)) reopenCancelledRepairs(host, item.id);
  }
  host.requestPump();
}

/**
 * Only a missing control or setup in this repository is built. A human boundary stays waiting for its owner, and a repair
 * that belongs to another repository waits for that repository's run (`adoptOwnerRun`).
 */
function recordRepairAuthorisation(host: PlanQueueFlowHost, run: PlanQueueRun, repository: string, detail: string): void {
  host.store.upsertRun({ ...run, config: { ...run.config, capabilityRepairRepository: repository } });
  for (const item of host.store.listItems(run.id)) for (const repair of host.store.capabilities.forOrigin(item.id)) {
    if ((!repair.repairRunId || !host.store.getRun(repair.repairRunId)) && repair.state === 'waiting' && repair.sourceRunId === run.id && buildableHere(repair)) {
      host.store.capabilities.save({ ...repair, state: 'planned', detail });
    }
  }
}

/**
 * A job parked on a missing setup is not sent back to a checkout with no application in it: it would find the same
 * gap and report it again. Only a `setup` gap is judged (a missing control does not depend on this checkout), and the
 * owner's own resume of the job is never blocked. The reason names where the application lives when the report did.
 */
async function missingSourceProblem(host: PlanQueueFlowHost, itemId: string): Promise<string | null> {
  const waiting = host.store.capabilities.forOrigin(itemId).filter(repair => repair.gap.classification === 'setup'
    && host.store.capabilities.origins(repair.id).some(origin => origin.itemId === itemId && origin.state === 'waiting'));
  if (!waiting.length) return null;
  const workspace = host.getRun(host.getItem(itemId).runId).workspaceCwd;
  if ((await findProjectFiles(workspace)).length) return null;
  const owners = [...new Set(waiting.map(repair => repair.gap.repairRepository).filter((repository): repository is string => !!repository && repository !== workspace))];
  return `The original check was not sent again: ${workspace} holds no application to run it on (no package.json or similar project file), so it would report the same missing setup.`
    + (owners.length ? ` The application is in ${owners.join(' or ')}: start a run there with plan_queue_start.` : ' Start a run in the folder that holds the application.');
}

export async function retryCapabilityOrigin(host: PlanQueueFlowHost, itemId: string,
  resume: (id: string, canResume: () => boolean) => Promise<void>, reopen: (run: PlanQueueRun) => void): Promise<boolean> {
  const admitted = (): boolean => {
    const item = host.getItem(itemId), run = host.getRun(item.runId);
    if (run.status === 'paused' || run.status === 'cancelled' || item.discardedAt || item.state === 'skipped') return false;
    // A repair whose check for this job was withdrawn, such as one cancelled with its run, no longer holds the job back.
    return host.store.capabilities.forOrigin(itemId).filter(repair => (repair.gap.classification === 'capability' || repair.gap.classification === 'setup')
      && host.store.capabilities.origins(repair.id).some(origin => origin.itemId === itemId && origin.state !== 'withdrawn'))
      .every(repair => (repair.state === 'verifying-origin' || repair.state === 'resolved')
        && (!repair.repairRunId || landedInOwnerRun(repair, host.getItem(repair.repairItemId!).state)
          || !['paused', 'cancelled'].includes(host.getRun(repair.repairRunId).status)));
  };
  if (!admitted()) return false;
  const item = host.getItem(itemId);
  const intended = host.store.capabilities.forOrigin(itemId).some(repair => host.store.capabilities.origins(repair.id)
    .some(origin => origin.itemId === itemId && origin.state === 'waiting' && origin.retryIntent));
  if (!intended) throw new Error('The original item has no recorded capability retry.');
  if (item.state === 'parked') {
    if (item.parkReason !== 'needs-setup') return false;
    const problem = await missingSourceProblem(host, item.id);
    if (problem) throw new Error(problem);
    if (item.branchName || item.worktreePath) await resume(item.id, () => admitted() && host.getItem(itemId).state === 'parked'
      && host.getItem(itemId).parkReason === 'needs-setup');
    else host.transition(item, 'discovered', { question: null, parkReason: null, detail: `Resumed by ${resumedByLabel('Harness')}. Its capability repair passed. Investigate current readiness and rerun the original check; no check has been marked passed.` });
  }
  // Resume can be interrupted by operator control during retained-work I/O.
  // An already queued/discovered item is a successful replay, never resumed twice.
  if (!admitted() || host.getItem(itemId).state === 'parked') return false;
  reopen(host.getRun(item.runId));
  return true;
}
