/**
 * The app's one spare-usage service, wired to the real usage service, account store, settings, Plan Queue, Linear queue
 * and live ticket read, claim and outbox tables, "Pause everything"/workload gates and sessions. Kept apart from the
 * service so its tests never load the app's singletons. This is the one place the service meets Linear (the live read of
 * a ticket and of its status) and the Plan Queue's spare-time start, so it is on the "not reachable by an agent" lists on
 * purpose (`linear-not-agent-reachable.spec.ts`).
 *
 * `startSpareUsageService` is the one line the late start-up list calls; it handles its own errors, so a failure here
 * never stops Harness opening. `stopSpareUsageService` is called where the Plan Queue's own shutdown is.
 */
import { DEFAULT_PLAN_QUEUE_ACCOUNT_RULES } from '@contracts/schemas/plan-queue';
import { getAutomationRunner, getAutomationScheduler, getAutomationStore } from '../automations';
import { getAutomationEvents } from '../automations/automation-events';
import { getSettingsManager } from '../core/config/settings-manager';
import { getProviderQuotaService } from '../core/system/provider-quota-service';
import { hasConfiguredInitialPrompt } from '../instance/lifecycle/initial-prompt-dispatch';
import { resolveModelCandidate } from '../instance/lifecycle/model-selection-resolver';
import type { InstanceManager, InstanceStateChangedEvent } from '../instance/instance-manager';
import { getLogger } from '../logging/logger';
import { isActiveLoopChat } from '../observation/active-loop-chat';
import { getLinearConnectionService } from '../plan-queue/linear/linear-connection-singleton';
import { isProviderAllowedForTeam } from '../plan-queue/linear/linear-team-checks';
import { isLinearTeamReady } from '../plan-queue/linear/linear-team-rules-singleton';
import { readLiveTicket } from '../plan-queue/linear/linear-ticket-live-read';
import { readTicketStatus } from '../plan-queue/linear/linear-ticket-status';
import { getPlanQueueCoordinator } from '../plan-queue/plan-queue-coordinator';
import { setSpareTimeChangeHandler } from '../plan-queue/plan-queue-linear-source';
import { getPlanQueueLinearTicketStore } from '../plan-queue/plan-queue-linear-ticket-store-singleton';
import { getProviderAccountStore } from '../providers/account-pool/provider-account-store';
import { getWorkAdmission } from '../work-admission/work-admission';
import type { ProviderId } from '../../shared/types/provider-quota.types';
import type { CliType } from '../cli/cli-detection';
import { announceSpareTimeChanged } from './spare-time-changes';
import { getSpareTimeClaimStore, getSpareTimeOutboxStore } from './spare-time-claim-store-singleton';
import { getSpareTimeOutboxSender } from './spare-time-outbox-sender-singleton';
import { readSpareQueue } from './spare-time-queue-singleton';
import type { SpareUsageDependencies } from './spare-usage-service-types';
import { NO_STORE_NOTE, SpareUsageService } from './spare-usage-service';

const logger = getLogger('SpareUsage');

let instance: SpareUsageService | null = null;

function realDependencies(instanceManager: InstanceManager): SpareUsageDependencies {
  const settings = getSettingsManager();
  const events = getAutomationEvents();
  const quota = getProviderQuotaService();
  return {
    now: () => Date.now(),
    claims: getSpareTimeClaimStore,
    queue: { read: readSpareQueue },
    linear: {
      readTicket: (identifier) => readLiveTicket(identifier),
      noteReadFailure: () => getLinearConnectionService().noteCallFailure(),
    },
    outbox: {
      sendDue: () => getSpareTimeOutboxSender(readTicketStatus)?.sendDue() ?? Promise.resolve(),
      openWrites: (linearId) => (getSpareTimeOutboxStore()?.listForTicket(linearId) ?? [])
        .filter((row) => row.state === 'pending' || row.state === 'sending')
        .map((row) => ({ claimId: row.claimId, op: row.op })),
      gaveUpWrites: (linearId) => (getSpareTimeOutboxStore()?.listForTicket(linearId) ?? [])
        .filter((row) => row.state === 'dropped' && row.result === 'gave-up')
        .map((row) => ({ claimId: row.claimId, op: row.op })),
    },
    planQueue: {
      startRun: async (input) => {
        const claims = getSpareTimeClaimStore();
        if (!claims) throw new Error(NO_STORE_NOTE);
        await getPlanQueueCoordinator().startSpareTimeRun(input, {
          readTeams: () => settings.getAll().planQueueLinearTeams ?? [],
          isTeamReady: (teamId) => isLinearTeamReady(teamId),
          connectionReason: () => getLinearConnectionService().reasonToHold(),
          claims,
        });
      },
      stopRun: (runId, reason) => getPlanQueueCoordinator().stopSpareTimeRun(runId, reason),
      getRun: (runId) => getPlanQueueCoordinator().store.getRun(runId),
      getItem: (itemId) => getPlanQueueCoordinator().store.getItem(itemId),
      ticketRecord: (itemId) => {
        const record = getPlanQueueLinearTicketStore()?.get(itemId);
        return record && { approvedHash: record.approvedHash, approvedTitle: record.approvedTitle, teamId: record.teamId, projectId: record.projectId };
      },
      onChanged: (listener) => {
        const coordinator = getPlanQueueCoordinator();
        coordinator.on('state-changed', listener);
        return () => { coordinator.off('state-changed', listener); };
      },
      setChangeHandler: setSpareTimeChangeHandler,
    },
    quota: {
      snapshot: (provider, accountProfileId) => quota.getSnapshot(provider as ProviderId, accountProfileId),
      refresh: (provider, accountProfileId) => quota.refresh(provider as ProviderId, accountProfileId, { force: true }),
      onUpdated: (listener) => {
        quota.on('quota-updated', listener);
        return () => { quota.off('quota-updated', listener); };
      },
    },
    accounts: () => getProviderAccountStore().listProfiles(),
    settings: {
      paidCreditsAllowed: () => settings.get('sessionAllowProviderOverage') === true,
      // A spare run's worker spawns locally with no model and no agent: these are the spawn's own inputs, with retired
      // ids replaced and tiers expanded as the spawn does them.
      workerModel: (provider) => {
        const all = settings.getAll();
        return resolveModelCandidate({ provider: provider as CliType, defaultModelByProvider: all.defaultModelByProvider, defaultModel: all.defaultModel }).model;
      },
      accountRules: () => settings.getAll().planQueueAccountRules ?? DEFAULT_PLAN_QUEUE_ACCOUNT_RULES,
      teams: () => settings.getAll().planQueueLinearTeams ?? [],
      providerAllowed: (team, provider) => team !== undefined && isProviderAllowedForTeam(team, provider),
    },
    // Only to clear up what stage 1 left behind: spare time makes no automation now.
    automations: {
      listTied: async () => (await getAutomationStore().list()).filter((automation) => wasTiedToAnAccount(automation.action)),
      remove: async (automationId) => {
        // The page's own delete, in its order.
        const { runningInstanceIds } = await getAutomationStore().delete(automationId);
        getAutomationRunner().untrackInstances(runningInstanceIds);
        getAutomationScheduler().deactivate(automationId);
        events.emitChanged({ automation: null, automationId, type: 'deleted' });
      },
      runsOf: (automationId) => getAutomationStore().listRuns({ automationId, limit: 20 }),
      stopRun: (runId, reason) => getAutomationRunner().stopRun(runId, reason),
    },
    instances: {
      get: (instanceId) => instanceManager.getInstance(instanceId),
      all: () => instanceManager.getAllInstances(),
      hasFirstMessage: (instanceId) => {
        const session = instanceManager.getInstance(instanceId);
        return session !== undefined && hasConfiguredInitialPrompt(session) === true;
      },
      stop: (instanceId) => instanceManager.terminateInstance(instanceId, false),
      isMachineSession: isActiveLoopChat,
      onInputStarted: (listener) => {
        instanceManager.on('instance:input-started', listener);
        return () => { instanceManager.off('instance:input-started', listener); };
      },
      onCreated: (listener) => {
        const onCreated = (payload: { id?: unknown }): void => { if (typeof payload.id === 'string') listener(payload.id); };
        instanceManager.on('instance:created', onCreated);
        return () => { instanceManager.off('instance:created', onCreated); };
      },
      onStateChanged: (listener) => {
        const onChanged = (event: InstanceStateChangedEvent): void => listener(event.instanceId);
        instanceManager.on('instance:state-changed', onChanged);
        return () => { instanceManager.off('instance:state-changed', onChanged); };
      },
    },
    // The same two gates as before a scheduled job: "Pause everything" and the workload level.
    admission: () => {
      const decision = getWorkAdmission().check('automation-run', {});
      return decision.allowed ? { allowed: true } : { allowed: false, reason: decision.detail };
    },
  };
}

/** The running service, or null before it started. The Spare time page's IPC handlers read it. */
export function getSpareUsageService(): SpareUsageService | null {
  return instance;
}

/**
 * Whether a stored automation is one spare time's first version made: its saved action carries the `accountProfileId`
 * key, which only that version wrote and which is no longer part of `AutomationAction`. Read from the raw stored action.
 */
function wasTiedToAnAccount(action: object): boolean {
  const accountProfileId = (action as { accountProfileId?: unknown }).accountProfileId;
  return typeof accountProfileId === 'string' && accountProfileId !== '';
}

/** Starts the service with the app. Handles its own errors: a failure is logged and Harness carries on. */
export async function startSpareUsageService(instanceManager: InstanceManager): Promise<void> {
  try {
    instance?.shutdown();
    instance = new SpareUsageService(realDependencies(instanceManager));
    instance.on('changed', announceSpareTimeChanged);
    await instance.start();
  } catch (error) {
    logger.warn('Spare usage service failed to start; spare time will not start any work', { errorName: error instanceof Error ? error.name : 'unknown' });
  }
}

/** Stops the service at quit. A run already going is left to the Plan Queue. */
export function stopSpareUsageService(): void {
  instance?.shutdown();
}

export function _resetSpareUsageServiceForTesting(): void {
  instance?.shutdown();
  instance = null;
}
