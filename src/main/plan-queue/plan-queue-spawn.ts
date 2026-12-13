/** Run-status fences before and after asynchronous instance creation. */
import type { PlanQueueAccountRules, PlanQueueRouteChoice } from '@contracts/schemas/plan-queue';
import type { InstanceCreateConfig } from '../../shared/types/instance.types';
import { isPooledProvider } from '../../shared/types/provider-account.types';
import type { PlanQueueInstancePort } from './plan-queue-host';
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
import type { PlanQueueReportVerdictArgs } from '@contracts/schemas/plan-queue';
import { isLinearRunSession, linearRunSessionMark } from '../../shared/utils/linear-run-session';

/** How long work that found no usage left waits before the queue looks again. */
export const USAGE_RECHECK_MS = 5 * 60_000;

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
  config: InstanceCreateConfig,
  host: {
    ready: Promise<void>; instances: PlanQueueInstancePort;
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
  await host.ready;
  assertAllowed();
  const itemId = config.metadata?.['planQueueItemId'];
  const role = config.metadata?.['planQueueRole'];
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
    if (!session) throw error;
    getLogger('PlanQueueSpawn').info('Plan queue: could not reopen the worker conversation; starting fresh', { itemId, provider: route.provider });
    host.clearWorkerSession(String(itemId));
    assertAllowed();
    // Time has passed since the first check, so the ticket is checked again before this second session.
    await checkTicket();
    instance = await host.instances.createInstance(resolveRoute());
  }
  await refuseIfStoppedDuringCreation(host, instance, assertAllowed);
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
