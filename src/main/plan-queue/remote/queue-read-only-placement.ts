import type { InstanceCreateConfig } from '../../../shared/types/instance.types';
import { canonicalProvider } from '../../../shared/utils/plan-queue-provider-id';
import { isUsableSignIn } from '../../remote-node/node-eligibility';
import { getWorkAdmission } from '../../work-admission/work-admission';
import { portableLive } from './queue-live';
import { windowHasEnded } from '../plan-queue-run-window';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';
import type { PlanQueueRemoteDeps } from './plan-queue-remote-turns';
import type { QueueWorkerPlaces } from './queue-worker-places';
import { QUEUE_JOBS_PROTOCOL } from '../../remote-node/queue-job-rpc-schemas';

export type ReadOnlyRole = 'review' | 'triage' | 'live';
export interface ReadOnlyComputer {
  nodeId: string;
  label: string;
  nodeName: string;
  profileId: string;
}
export type ReadOnlyDestination = { kind: 'here' } | { kind: 'wait'; reason: string }
  | ({ kind: 'there'; send(input: string, binding: string): Promise<string> } & ReadOnlyComputer);

// The only remote reader cannot independently review its own provider's work.
// Use the actual author of this turn. A run's preferred worker can change.
const REMOTE_READER = 'claude';
export function needsLocalPlanReview(item: PlanQueueItem, run: PlanQueueRun): boolean {
  return run.kind === 'plans' && (item.state === 'awaiting-slot' || item.state === 'verifying')
    && !!item.workerProvider && canonicalProvider(item.workerProvider) === REMOTE_READER;
}

export function independentReader(route: InstanceCreateConfig): boolean {
  return !!route.provider && route.provider !== 'auto' && canonicalProvider(route.provider) !== REMOTE_READER;
}

/** Only independent plan reviews use the additional check places at higher workloads.
 * Triage, live checks and the lighter workload levels still share one place. */
export function localReviewLimit(item: PlanQueueItem, run: PlanQueueRun): number {
  return needsLocalPlanReview(item, run) ? getWorkAdmission().getLimits().queueCheckMinimum ?? 1 : 1;
}

/** No forwarded sign-in. Only the tool and account available on the worker itself can run these tasks. */
export function readOnlyComputer(deps: PlanQueueRemoteDeps, run: PlanQueueRun, item: PlanQueueItem,
  role: ReadOnlyRole, places: QueueWorkerPlaces, started: (node: string, at: number) => boolean,
  revision: string | null | undefined, route?: InstanceCreateConfig, allowedLiveProfiles?: ReadonlySet<string>): ReadOnlyComputer | undefined {
  if (run.kind === 'livetests' && (role === 'review' || !portableLive(item))) return;
  const pair = deps.loadPair?.();
  if (!pair || !deps.jobs.queueReadOnly || !deps.sessions || run.status !== 'running' || run.holdReason
    || windowHasEnded(run, (deps.now ?? Date.now)()) || (deps.revision && !revision)) return;
  const kind = role === 'live' ? 'queue-job' : role === 'review' ? 'queue-check' : 'queue-triage';
  if (!getWorkAdmission().check(kind, { otherComputer: true, activeCount: 0 }).allowed) return;
  const profile = route && deps.readOnlyProfile?.(route, run);
  if (route && (route.provider !== REMOTE_READER || !profile || route.accountProfileId && route.accountProfileId !== profile
    || route.allowedAccountProfileIds?.length && !route.allowedAccountProfileIds.includes(profile)
    || route.accountPreferences?.avoid.includes(profile))) return;
  const tests = role === 'live' ? deps.testMachines?.() : undefined;
  const project = deps.jobs.projectKey(run.workspaceCwd);
  let best: ReadOnlyComputer | undefined;
  let lowest = 80;
  for (const computer of deps.computers().list()) {
    const { nodeId, label } = computer;
    if (!pair.includes(nodeId) || computer.paused || !computer.takesJobs || !deps.nodes.isConnected(nodeId)) continue;
    const sample = deps.processor?.(nodeId);
    if (!sample || sample.percent >= lowest || started(nodeId, sample.at)) continue;
    const machine = tests?.get(nodeId);
    if (role === 'live' && (!machine?.nodeName || !machine.testRuns || machine.paused)) continue;
    const caps = deps.nodes.capabilities(nodeId);
    const check = computer.projects[project];
    if (caps?.queueReadOnly !== 1 || caps.queueJobs !== QUEUE_JOBS_PROTOCOL || !check?.ok
      || deps.revision && (check.revision !== revision || caps.queueProjectCheck !== 2)) continue;
    const excluding = role === 'live' ? item.id : undefined;
    if (places.jobs(nodeId, excluding) >= computer.jobsAtOnce || !caps.maxConcurrentInstances
      || deps.sessions(nodeId) + places.pending(nodeId, excluding) >= caps.maxConcurrentInstances) continue;
    const signIn = caps.signIns?.find(entry => entry.provider === REMOTE_READER && isUsableSignIn(entry.state)
      && (!profile || entry.profileId === profile) && (!allowedLiveProfiles || allowedLiveProfiles.has(entry.profileId)));
    if (!signIn) continue;
    best = { nodeId, label, nodeName: machine?.nodeName ?? '', profileId: signIn.profileId };
    lowest = sample.percent;
  }
  return best;
}
