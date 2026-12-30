import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { CapabilityRepair } from './plan-queue-capability-store';
import { mayBuildRepair } from './plan-queue-capability-control';
import { ensureCapabilityPlan } from './plan-queue-capability-plan';
import { preflightResumedRun } from './plan-queue-run-preflight';
import { assertRoutingInstalled, defaultPlanQueueRoutingDeps } from './plan-queue-routing';
import { configForReopen } from './plan-queue-run-window';
import { newPlanQueueItem } from './plan-queue-state';
import type { PlanQueueRunConfig } from '@contracts/schemas/plan-queue';
import type { PlanQueueRun } from './plan-queue.types';
import { getLinearProviderPolicy } from './plan-queue-linear-providers';
import { repositoryRoot } from './plan-queue-git';
import { defaultRunConfigFor, THIS_REPOSITORY_ROOT_COMMIT } from './plan-queue-default-gates';
import { readSavedFolderChecklists, resolveRunGates, savedChecklistFor } from './plan-queue-folder-checklists';

/**
 * A repair for a job from a Linear ticket, or from a run a Linear run session started, holds words from that job, so it
 * runs as a Linear run session's run does (`linearRunSession`): its sessions get no Linear tools and use only the
 * providers that can run without them. A repair for a ticket job also records that job's Linear teams
 * (`capabilityRepairLinearTeams`), so its sessions use only the providers every team allows, read live as a ticket run's
 * are. A repair shared with such a job counts too.
 */
function linearWorkOf(host: PlanQueueFlowHost, repair: CapabilityRepair, source: PlanQueueRun): Pick<PlanQueueRunConfig, 'linearRunSession' | 'capabilityRepairLinearTeams'> {
  const runs = [source, ...host.store.capabilities.origins(repair.id).flatMap((origin) => {
    const item = host.store.getItem(origin.itemId);
    const run = item && host.store.getRun(item.runId);
    return run ? [run] : [];
  })];
  if (!runs.some((run) => run.kind === 'tickets' || run.config.linearRunSession === true)) return {};
  const ticketRuns = runs.filter((run) => run.kind === 'tickets');
  if (ticketRuns.length === 0) return { linearRunSession: true };
  const policy = getLinearProviderPolicy();
  const teams = new Map(ticketRuns.flatMap((run) => policy.teamsOf(run.id)).map((team) => [team.teamId, team]));
  if (teams.size === 0) throw new Error('The Linear tickets this repair is for are no longer recorded, so Harness cannot tell which providers may see it. The repair was not started.');
  return { linearRunSession: true, capabilityRepairLinearTeams: [...teams.values()] };
}

/** Internal derived run: fixed original policy, normal scheduling and landing, never fresh parent defaults. */
export async function launchCapabilityRun(host: PlanQueueFlowHost, repair: CapabilityRepair, sourcesSettled: () => boolean): Promise<void> {
  const source = host.getRun(repair.sourceRunId);
  const parent = host.liveParentId(source);
  if (!parent) throw new Error('The owning session is unavailable; the repair keeps its original owner.');
  if (source.config.capabilityRepairId) throw new Error('A capability repair cannot start another repair.');
  if (repair.gap.repairRepository && repair.gap.repairRepository !== repair.repository) throw new Error('A cross-project capability repair requires its owner’s handoff.');
  if (await fs.realpath(await repositoryRoot(source.workspaceCwd)) !== repair.repository) throw new Error('The source repository moved; its repair authority does not follow a different folder.');
  const defaults = await defaultRunConfigFor(repair.repository, 'plans', THIS_REPOSITORY_ROOT_COMMIT);
  const gates = resolveRunGates(defaults, undefined, savedChecklistFor(readSavedFolderChecklists(), repair.repository, repair.repository));
  // Persist intent before launch side effects. Recovery reuses these exact identities.
  repair = { ...repair, repairRunId: repair.repairRunId ?? randomUUID(), repairItemId: repair.repairItemId ?? randomUUID() };
  host.store.capabilities.save(repair);
  const run: PlanQueueRun = {
    ...source, id: repair.repairRunId!, parentInstanceId: parent, kind: 'plans', status: 'running',
    workspaceCwd: repair.repository, startedAt: Date.now(), endedAt: null, holdReason: null, relaxation: null,
    // An end time that has passed would end the repair as soon as it began.
    config: { ...configForReopen({ config: repair.config }, Date.now()), cancelledByHarness: undefined, capabilityRepairId: repair.id, capabilityRepairRepository: undefined, capabilityRepairItemIds: undefined, correctsRepairId: undefined,
      capabilityRepairAccountRules: repair.accountRules, relaxSettings: false, ...linearWorkOf(host, repair, source),
      verifierGates: [...new Set([...gates.verifierGates, ...repair.config.verifierGates])],
      postMergeGate: [...new Set([...gates.postMergeGate, ...repair.config.postMergeGate])],
      glob: path.relative(repair.repository, repair.planPath).split(path.sep).join('/') },
  };
  await assertRoutingInstalled(run.config.routing ?? { workers: [], verifiers: [] }, defaultPlanQueueRoutingDeps());
  await preflightResumedRun(run, input => host.selectVerifier(input));
  await ensureCapabilityPlan(repair);
  // An owner may pause/cancel while preflight awaits. Do not commit an unwanted launch.
  if (await fs.realpath(await repositoryRoot(host.getRun(source.id).workspaceCwd)) !== repair.repository) throw new Error('The authorised repository changed during repair preflight.');
  const current = host.store.capabilities.get(repair.id)!;
  if (host.liveParentId(host.getRun(source.id)) !== parent) throw new Error('The source owner changed during repair preflight; its current owner must retry the existing plan.');
  if (host.store.capabilities.origins(repair.id).some(origin => (origin.state === 'waiting' || origin.state === 'rechecking') && host.getItem(origin.itemId).state !== 'parked')) return;
  if (!sourcesSettled() || current.state === 'cancelled' || !host.store.capabilities.origins(repair.id).some(origin => {
    const item = host.store.getItem(origin.itemId);
    const run = item && host.store.getRun(item.runId);
    return origin.state === 'waiting' && run && run.status !== 'paused' && run.status !== 'cancelled';
  })) return;
  // Stop on the Set aside tab takes back what its press allowed. A repair already begun carries on.
  if (!host.store.getRun(run.id) && !mayBuildRepair(host.getRun(source.id), current, host.store.capabilities.origins(repair.id).map(origin => origin.itemId))) return;
  host.store.capabilities.atomic(() => {
    if (!host.store.getRun(run.id)) host.store.upsertRun(run);
    if (!host.store.getItem(repair.repairItemId!)) host.store.upsertItem(newPlanQueueItem(repair.repairItemId!, run.id, repair.planPath, Date.now(), { state: 'queued' }));
    host.store.capabilities.save({ ...current, state: 'running', detail: 'The bounded repair plan is running under the original account and computer restrictions.' });
  });
  host.notifyParent(source, `A missing test control has its own repair plan: ${repair.planPath}. The original check is still unverified.`);
  host.requestPump();
}
