/** Run-status fences before and after asynchronous instance creation. */
import type { PlanQueueAccountRules, PlanQueueRouteChoice } from '@contracts/schemas/plan-queue';
import type { InstanceCreateConfig } from '../../shared/types/instance.types';
import { isPooledProvider } from '../../shared/types/provider-account.types';
import type { PlanQueueFlowHost, PlanQueueInstancePort } from './plan-queue-host';
import { PlanQueueSpawnRoutingChanged } from './plan-queue-checker-routing';
import { PlanQueueSpawnRunPaused } from './plan-queue-run-hold';
import { chooseQueueWorker, queueWorkerChoices, routeQueueSpawn } from './plan-queue-routing';
import { defaultPlanQueueRouteUsage, type PlanQueueRouteUsage, type PlanQueueRouteUsageCheck } from './plan-queue-route-usage';
import { getLogger } from '../logging/logger';
import { logQueuePrompt } from './plan-queue-prompt-surface';
import type { PlanQueueItem, PlanQueueWorkerSession, PlanQueueRun } from './plan-queue.types';
import { PlanQueueSpawnStoppedByUser } from './plan-queue-user-close';
import { isProviderExcludedFromAutomation } from '../providers/automation-provider-exclusions';
import { mergePlanQueueAccountRules } from './plan-queue-account-rules';
import { assertLinearRunSessionProvider, getLinearProviderPolicy, linearTeamsOfRun } from './plan-queue-linear-providers';
import { workSourceFor } from './plan-queue-work-sources';
import { scriptedCheckerForRun } from './plan-queue-livetest-fixture';
import { startScriptedChecker } from './plan-queue-livetest-scripted-checker';
import { isForcedWorkerUnavailableError } from '../instance/lifecycle/forced-worker-unavailable-error';
import { QueuePlacementWait } from './remote/plan-queue-remote-turns';
import { localReviewLimit } from './remote/queue-read-only-placement';
import { runQueueLive } from './remote/queue-live';
import { runQueueReview } from './remote/queue-review';
import { randomUUID } from 'node:crypto';
import { windowHasEnded } from './plan-queue-run-window';
import type { PlanQueueReportTriageArgs, PlanQueueReportVerdictArgs } from '@contracts/schemas/plan-queue';
import { isLinearRunSession, linearRunSessionMark } from '../../shared/utils/linear-run-session';

/** How long work that found no usage left waits before the queue looks again. */
export const USAGE_RECHECK_MS = 5 * 60_000;
export class PlanQueueReviewWait extends Error {}

/** Count local starts until confirmed termination, including in-flight creates.
 * A single-place task such as triage stays exclusive even if the next job allows more. */
export class QueueLocalReviews {
  private readonly places = new Map<string | symbol, number>();

  claim(host: Pick<PlanQueueFlowHost, 'remote' | 'checksAdmitted'>, run: PlanQueueRun, batch: PlanQueueItem[]): (id?: string) => void {
    const remote = host.remote;
    const limit = batch.length === 1 ? localReviewLimit(batch[0], run) : 1;
    if (remote?.strictPlacement() && (this.places.size >= Math.min(limit, ...this.places.values()) || !host.checksAdmitted(run)
      || !batch.length || !batch.every(job => remote.mayReview(job, run)))) {
      throw new PlanQueueReviewWait('Waiting for a reviewer. No review round has been used.');
    }
    const pending = Symbol();
    this.places.set(pending, limit);
    return id => {
      this.places.delete(pending);
      if (id) this.places.set(id, limit);
    };
  }

  forgetIfGone(instances: PlanQueueInstancePort, id: string): void {
    if (this.places.has(id) && !instances.getInstance(id)) this.places.delete(id);
  }

  async terminate(instances: PlanQueueInstancePort, id: string, graceful?: boolean): Promise<void> {
    await instances.terminateInstance(id, graceful);
    this.places.delete(id);
  }
}

/**
 * No queue session starts on a route with no usage left: it would only hit the
 * limit and fail. The work waits instead and is tried again later. The same
 * holds for a route no account can start on; `blocked` is then that reason
 * (`PlanQueueRouteUsage.blocked`), and the message gives it in place of a limit.
 */
export class PlanQueueSpawnOutOfUsage extends Error {
  /** True when an account fault, not a usage limit, stops the session. */
  readonly noAccount: boolean;
  constructor(readonly resumeAt: number | null, route: string, blocked?: string, readonly provider: string | null = null) {
    super(blocked
      ? `${route} cannot start. ${blocked}`
      : `${route} has no usage left${resumeAt ? ` until ${new Date(resumeAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}`);
    this.noAccount = Boolean(blocked);
  }
}

export async function spawnQueueInstance(
  { queueInput, ...config }: Parameters<PlanQueueInstancePort['createInstance']>[0],
  host: {
    ready: Promise<void>; instances: PlanQueueInstancePort;
    remote?: import('./remote/plan-queue-remote-turns').PlanQueueRemoteTurns;
    claimReview?(run: PlanQueueRun, batch: PlanQueueItem[]): (id?: string) => void;
    ownsRole?(id: string, role: string, runId: string): boolean;
    admitsRemoteReview?(run: PlanQueueRun): boolean;
    reportTriage?(caller: string, args: PlanQueueReportTriageArgs): unknown;
    getRun(id: string): PlanQueueRun | null;
    getItem(id: string): PlanQueueItem | null;
    clearWorkerSession(id: string): void;
    isShuttingDown(): boolean; userCloseEpoch(): number;
    isProviderExcluded?: (provider: string) => boolean;
    readAccountRules: () => PlanQueueAccountRules;
    routeUsage?: PlanQueueRouteUsageCheck;
    /** The queue's verdict tool; only a scripted checker of a test queue run reports through it (live-test copies). */
    reportVerdict?: (callerInstanceId: string, args: PlanQueueReportVerdictArgs) => unknown;
  },
): ReturnType<PlanQueueInstancePort['createInstance']> {
  const epoch = host.userCloseEpoch();
  const runId = config.metadata?.['planQueueRunId'];
  const runOf = () => (typeof runId === 'string' ? host.getRun(runId) : null);
  const accountRules = () => mergePlanQueueAccountRules(host.readAccountRules(), runOf()?.config.capabilityRepairAccountRules);
  // Capture the run snapshot only when ready to dispatch; routeQueueSpawn reads it once.
  const assertAllowed = (checkRouting = true) => {
    if (host.isShuttingDown()) throw new Error('Plan Queue is shutting down');
    if (epoch !== host.userCloseEpoch()) throw new PlanQueueSpawnStoppedByUser();
    const run = runOf();
    if (run?.status === 'paused') throw new PlanQueueSpawnRunPaused();
    if (run && run.status !== 'running') throw new PlanQueueSpawnStoppedByUser();
    const retry = config.metadata?.['planQueueRole'] === 'triage' && config.metadata?.['planQueueTriageRetry'] === true;
    if (checkRouting && run && (config.metadata?.['planQueueRole'] === 'verifier' || retry)
      && config.metadata && Object.hasOwn(config.metadata, 'planQueueRouting')
      && config.metadata['planQueueRouting'] !== JSON.stringify(run.config.routing)) throw new PlanQueueSpawnRoutingChanged();
  };
  const itemId = config.metadata?.['planQueueItemId'];
  const role = config.metadata?.['planQueueRole'];
  const reservedLive = role === 'worker' && typeof itemId === 'string' && runOf()?.kind === 'livetests' && host.remote?.isLiveReservation(itemId);
  await host.ready;
  assertAllowed();
  // A test queue run made with a scripted checker gets a stand-in session in place of the real checker: no provider, route or
  // account is used, so none is chosen or checked. Every other run, and every other role, takes the ordinary path below.
  const scripted = role === 'verifier' ? scriptedCheckerForRun(runOf()) : null;
  if (scripted) {
    if (!host.reportVerdict) throw new Error('A scripted checker needs the queue\'s verdict tool, and this host gave none.');
    const standIn = await startScriptedChecker({ instances: host.instances, reportVerdict: host.reportVerdict }, scripted, config);
    await refuseIfStoppedDuringCreation(host, standIn, assertAllowed);
    return standIn;
  }
  // A Linear ticket is checked against what James approved as the last wait before each session is created, so a change
  // made while the route or its usage is being worked out is still seen. A change opens a question and throws
  // `PlanQueueTicketHeld`: the caller holds the job and no session starts.
  const checkTicket = async () => {
    const run = runOf();
    const item = typeof itemId === 'string' ? host.getItem(itemId) : null;
    if (run?.kind !== 'tickets' || !item || (role !== 'worker' && role !== 'verifier')) return;
    await workSourceFor(item.sourceKind).assertReadyForSession(item, run);
    assertAllowed();
  };
  const checkUsage = host.routeUsage ?? defaultPlanQueueRouteUsage();
  const usage: PlanQueueRouteUsageCheck = (choice, origin, options) => checkUsage(choice, origin, {
    ...options, ...(runOf()?.config.capabilityRepairAccountRules ? { accountRules: accountRules() } : {}),
  });
  const isExcluded = (provider: string) => Boolean(runOf()?.config.capabilityRepairExcludedProviders?.includes(provider))
    || (host.isProviderExcluded ?? isProviderExcludedFromAutomation)(provider);
  let worker: PlanQueueRouteChoice | null;
  const resolveRoute = () => {
    const chosenRoute = routeQueueSpawn(config, host.getRun, worker, isExcluded, accountRules());
    if (runOf()?.config.capabilityRepairExcludedProviders !== undefined) {
      if (!chosenRoute.provider || chosenRoute.provider === 'auto') throw new Error('A capability repair needs a fixed provider so its original exclusions can be enforced.');
      if (isExcluded(chosenRoute.provider)) throw new Error(`${chosenRoute.provider} is on this repair's never auto-pick list.`);
    }
    // A Linear run's text, and a repair of one, goes only to providers every one of its teams allows, as that list stands now. Every role,
    // a respawn and a reopened conversation pass through here, and a missing or `auto` provider is refused.
    // A run a Linear run session started runs only on `LINEAR_RUN_PROVIDERS`, like a ticket run. So does a run one owns,
    // such as a Set aside agent that took it over: its sessions start under the owner and take its mark
    // (`instance-create-builder.ts`), and only those providers can run with it.
    const run = runOf();
    const parent = chosenRoute.parentId ? host.instances.getInstance(chosenRoute.parentId) : undefined;
    const teams = run ? linearTeamsOfRun(run) : null;
    if (teams) {
      getLinearProviderPolicy().assertProviderAllowed(teams, chosenRoute.provider);
    } else if (run?.config.linearRunSession || isLinearRunSession(parent?.metadata)) {
      assertLinearRunSessionProvider(chosenRoute.provider);
    }
    // The kind mark stops a live move to another provider (`linear-session-provider-guard.ts`); the Linear run mark
    // takes Linear's tools away from the session and every session it starts (`linear-run-session.ts`). The run's own
    // record carries the mark, so a session started after the starting session has gone gets it too.
    const kindMark = run?.kind === 'tickets'
      ? { planQueueRunKind: 'tickets', ...linearRunSessionMark(true) }
      : linearRunSessionMark(run?.config.linearRunSession === true);
    return { ...chosenRoute, metadata: { ...chosenRoute.metadata, unattended: true, ...kindMark } };
  };
  // Choosing and checking usage yield; repeat them if James changes the run's
  // routing meanwhile, so the spawn never uses a stale list.
  for (;;) {
    const routing = JSON.stringify(runOf()?.config.routing);
    const rules = JSON.stringify(accountRules());
    const changed = () => JSON.stringify(runOf()?.config.routing) !== routing || JSON.stringify(accountRules()) !== rules;
    worker = await chooseQueueWorker(queueWorkerChoices(config, runOf(), isExcluded, typeof itemId === 'string' ? host.getItem(itemId) : null), usage, String(runId), runOf()?.workspaceCwd);
    assertAllowed();
    const route = resolveRoute();
    const left = await usageLeft(route, usage);
    assertAllowed();
    if (changed()) continue;
    if (!left.usable) throw new PlanQueueSpawnOutOfUsage(left.resumeAt, route.modelOverride ? `${route.provider} (${route.modelOverride})` : String(route.provider), left.blocked, String(route.provider));
    await checkTicket();
    if (changed()) continue;
    break;
  }
  // Nothing is awaited from the ticket check to the session's creation.
  const route = resolveRoute();
  const item = typeof itemId === 'string' ? host.getItem(itemId) : null;
  const checkDestination = (candidate: InstanceCreateConfig) => {
    if (role === 'worker' && item) host.remote?.beforeLaunch(item, candidate);
  };
  const latest = runOf();
  const reviewing = role === 'verifier' || role === 'triage';
  const live = role === 'worker' && item && latest?.kind === 'livetests' && host.remote?.isLiveReservation(item.id);
  if (reservedLive && !live) throw new QueuePlacementWait('Waiting for a new test computer.');
  const batch = queueInput?.role === 'triage' ? queueInput.ids.map(id => host.getItem(id)).filter((job): job is PlanQueueItem => !!job)
    : item ? [item] : [];
  if (latest && host.remote && (live || reviewing && host.remote.strictPlacement())) {
    if (!batch.length || batch.some(job => job.runId !== latest.id)
      || !live && (!queueInput || (role === 'triage' ? queueInput.role !== 'triage' || queueInput.ids.length !== batch.length : queueInput.role !== 'review'))) {
      throw new PlanQueueReviewWait('Waiting for the current review instructions.');
    }
    // A thorough review needs tools to follow callers. Check local permission after account selection.
    if (queueInput?.role === 'review' && queueInput.thorough && !host.remote.mayReview(batch[0], latest)) {
      throw new PlanQueueReviewWait('This change needs a thorough review on this Mac. Waiting for both other computers to reach 80%.');
    }
    const destination = host.remote.readOnlyDestination(batch, latest, route, live ? 'live' : role === 'triage' ? 'triage' : 'review');
    if (destination.kind === 'wait') {
      if (live) throw new QueuePlacementWait(destination.reason);
      throw new PlanQueueReviewWait(destination.reason);
    }
    if (destination.kind === 'there') {
      const id = 'queue-readonly-' + randomUUID();
      const rules = JSON.stringify(accountRules());
      const current = () => {
        const run = runOf();
        return !!run && run.status === 'running' && !run.holdReason && !windowHasEnded(run, Date.now())
          && !host.isShuttingDown() && host.userCloseEpoch() === epoch && host.ownsRole?.(id, String(role), run.id) === true
          && JSON.stringify(run.config) === JSON.stringify(latest.config) && rules === JSON.stringify(accountRules())
          && !!route.provider && !isExcluded(route.provider)
          && (live || host.admitsRemoteReview?.(run) === true)
          && batch.every(original => {
            const job = host.getItem(original.id);
            if (!job || job.runId !== run.id || job.round !== original.round || job.sourceRef !== original.sourceRef
              || job.worktreePath !== original.worktreePath || job.section !== original.section || job.heldAt != null) return false;
            if (live) return job.workerInstanceId === id && (job.state === 'working' || job.state === 'fixing');
            if (role === 'triage') return job.state === 'discovered' && original.updatedAt === job.updatedAt;
            return job.state === 'verifying' && job.verifierInstanceId === id && job.verifiedMainCommit === original.verifiedMainCommit
              && job.workerProvider === original.workerProvider && job.checkpointCommit === original.checkpointCommit;
          });
      };
      let started = false;
      return { id, queueProvider: route.provider, queueModel: route.modelOverride, queueComputer: destination.label, queueReadOnly: async () => {
        if (started || !current()) throw new PlanQueueReviewWait('Waiting for a new assignment.');
        started = true;
        if (live && item) return runQueueLive(item, latest, destination, current);
        if (!queueInput || !host.reportVerdict || !host.reportTriage) throw new PlanQueueReviewWait('Waiting for the queue to accept reports.');
        const worker = item?.workerInstanceId ? host.instances.getInstance(item.workerInstanceId) : undefined;
        return runQueueReview({ id, batch, run: latest, destination, current, input: queueInput,
          provider: route.provider, author: worker?.provider ?? item?.workerProvider ?? latest.workerProvider,
          verdict: host.reportVerdict, triage: host.reportTriage });
      } };
    }
    if (live) throw new QueuePlacementWait('Waiting for the reserved test computer.');
  }
  checkDestination(route);
  const settleReview = reviewing && latest ? host.claimReview?.(latest, batch) : undefined;
  const session = role === 'worker' ? continuableWorkerSession(item, route) : null;
  let instance: Awaited<ReturnType<PlanQueueInstancePort['createInstance']>>;
  try {
    instance = await host.instances.createInstance(session ? {
      ...route, sessionId: session.providerSessionId, resume: true,
      ...(session.accountProfileId ? { allowedAccountProfileIds: [session.accountProfileId] } : {}),
      // The reopened conversation keeps the account it ran on, so account routing checks that account (never-use, use-last)
      // instead of treating the unstamped resume as the legacy account. A Copilot seat rides on `copilotAccountProfileId`.
      ...(session.accountProfileId && isPooledProvider(route.provider) ? { accountProfileId: session.accountProfileId } : {}),
      ...(typeof config.metadata?.['planQueueContinuePrompt'] === 'string'
        ? { initialPrompt: config.metadata['planQueueContinuePrompt'] } : {}),
    } : route);
    if (session) instance = { ...instance, queueResumed: true };
  } catch (error) {
    settleReview?.();
    if (item && role === 'worker' && route.forceNodeId && isForcedWorkerUnavailableError(error)) {
      host.remote?.refusedStart(item);
      throw new QueuePlacementWait('Waiting for the selected computer to reconnect.');
    }
    if (!session || route.forceNodeId) throw error;
    getLogger('PlanQueueSpawn').info('Plan queue: could not reopen the worker conversation; starting fresh', { itemId, provider: route.provider });
    host.clearWorkerSession(String(itemId));
    assertAllowed();
    // Time has passed since the first check, so the ticket is checked again before this second session.
    await checkTicket();
    const retryRoute = resolveRoute();
    checkDestination(retryRoute);
    instance = await host.instances.createInstance(retryRoute);
  }
  try {
    if (role === 'worker' && item && route.forceNodeId) host.remote?.noteSession(item, instance.id, host.instances.getInstance(instance.id)?.sessionId);
    await refuseIfStoppedDuringCreation(host, instance, assertAllowed);
    settleReview?.(instance.id);
  } catch (error) {
    settleReview?.(error instanceof PlanQueueSpawnRunPaused || error instanceof PlanQueueSpawnStoppedByUser ? error.instanceId : undefined);
    throw error;
  }
  // What the session actually receives: the short continue prompt when its own conversation was reopened.
  const continuePrompt = config.metadata?.['planQueueContinuePrompt'];
  logQueuePrompt(instance.queueResumed && typeof continuePrompt === 'string' ? continuePrompt : route.initialPrompt, instance.id);
  return instance;
}

/** A pause can land while createInstance is awaiting its adapter. Never leak its session. */
async function refuseIfStoppedDuringCreation(
  host: { instances: PlanQueueInstancePort }, instance: Awaited<ReturnType<PlanQueueInstancePort['createInstance']>>, assertAllowed: (checkRouting?: boolean) => void,
): Promise<void> {
  try { assertAllowed(false); }
  catch (error) {
    instance.readyPromise?.catch(() => undefined);
    try { await host.instances.terminateInstance(instance.id, true); }
    catch (stopError) {
      // Preserve ownership until cleanup succeeds, including when Pause races Close all.
      if (error instanceof PlanQueueSpawnRunPaused) throw new PlanQueueSpawnRunPaused(instance.id, { cause: stopError });
      if (error instanceof PlanQueueSpawnStoppedByUser) throw new PlanQueueSpawnStoppedByUser(instance.id, { cause: stopError });
      throw stopError;
    }
    throw error;
  }
}

/** Usage left on the route a session would start on. A session with no named provider yet is not checked. */
function usageLeft(config: InstanceCreateConfig, usage: PlanQueueRouteUsageCheck): Promise<PlanQueueRouteUsage> {
  if (!config.provider || config.provider === 'auto') return Promise.resolve({ usable: true, resumeAt: null });
  return usage({
    provider: config.provider,
    ...(config.modelOverride ? { model: config.modelOverride } : {}),
    ...(config.allowedAccountProfileIds?.length ? { accountProfileIds: [...config.allowedAccountProfileIds] } : {}),
    ...(config.copilotAccountProfileId ? { copilotProfileId: config.copilotAccountProfileId } : {}),
  }, config.accountRouteOrigin === 'verification' ? 'verification' : 'automation', {
    allowLast: true, ...(config.workingDirectory ? { workingDirectory: config.workingDirectory } : {}),
  });
}

/** Only reopen a conversation on its original provider, model, account and checkout. */
export function continuableWorkerSession(item: PlanQueueItem | null | undefined, route: InstanceCreateConfig): PlanQueueWorkerSession | null {
  const session = item?.workerSession;
  if (!session || !session.providerSessionId || session.provider !== route.provider
    || session.model !== (route.modelOverride ?? null) || session.workingDirectory !== route.workingDirectory) return null;
  const accounts = route.allowedAccountProfileIds;
  if (session.accountProfileId
    ? !(accounts?.includes(session.accountProfileId) || route.copilotAccountProfileId === session.accountProfileId)
    : Boolean(accounts?.length || route.copilotAccountProfileId)) return null;
  return session;
}
