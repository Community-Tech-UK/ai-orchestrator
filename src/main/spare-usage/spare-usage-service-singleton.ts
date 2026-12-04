/**
 * The app's one spare-usage service, wired to the real usage service, account store, settings, automation runner,
 * "Pause everything"/workload gates, sessions, confirm service and folder links. Kept apart from the service so its
 * tests never load the app's singletons.
 *
 * `startSpareUsageService` is the one line the late start-up list calls; it handles its own errors, so a failure here
 * never stops Harness opening. `stopSpareUsageService` is called where the Plan Queue's own shutdown is.
 */
import { app } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_PLAN_QUEUE_ACCOUNT_RULES } from '@contracts/schemas/plan-queue';
import { getAutomationRunner, getAutomationScheduler, getAutomationStore } from '../automations';
import { isAccountTied } from '../automations/automation-account-tied';
import { getAutomationEvents } from '../automations/automation-events';
import { getSettingsManager } from '../core/config/settings-manager';
import { getProviderQuotaService } from '../core/system/provider-quota-service';
import { hasConfiguredInitialPrompt } from '../instance/lifecycle/initial-prompt-dispatch';
import type { InstanceManager, InstanceStateChangedEvent } from '../instance/instance-manager';
import { getLogger } from '../logging/logger';
import { isActiveLoopChat } from '../observation/active-loop-chat';
import { getLinearFolderLinkService } from '../plan-queue/linear/linear-folder-links-singleton';
import { getProviderAccountStore } from '../providers/account-pool/provider-account-store';
import { getWorkAdmission } from '../work-admission/work-admission';
import type { ProviderId } from '../../shared/types/provider-quota.types';
import type { AutomationRun } from '../../shared/types/automation.types';
import { announceSpareTimeChanged } from './spare-time-changes';
import { getSpareTimeConfirmService } from './spare-time-confirm-singleton';
import { realSpareJobFolderOperations, resolveSpareJobFolder } from './spare-time-job';
import { getSpareTimeTicketStore } from './spare-time-ticket-store-singleton';
import type { SpareUsageDependencies } from './spare-usage-service-types';
import { SpareUsageService } from './spare-usage-service';

const logger = getLogger('SpareUsage');
const OUTPUT_FOLDER_NAME = 'automation-run-output';

let instance: SpareUsageService | null = null;

/** The run's final answer, read from its output file. Only a file inside the runner's own output folder is read. */
async function readFinalAnswer(run: AutomationRun): Promise<string | null> {
  if (!run.outputFullRef) return null;
  const folder = path.join(app.getPath('userData'), OUTPUT_FOLDER_NAME) + path.sep;
  const file = path.resolve(run.outputFullRef);
  if (!file.startsWith(folder)) return null;
  try {
    const text: unknown = (JSON.parse(await readFile(file, 'utf-8')) as { lastAssistantOutput?: unknown }).lastAssistantOutput;
    return typeof text === 'string' && text.trim() ? text : null;
  } catch {
    return null;
  }
}

function realDependencies(instanceManager: InstanceManager): SpareUsageDependencies {
  const settings = getSettingsManager();
  const events = getAutomationEvents();
  const quota = getProviderQuotaService();
  return {
    now: () => Date.now(),
    store: getSpareTimeTicketStore,
    confirm: getSpareTimeConfirmService(),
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
      accountRules: () => settings.getAll().planQueueAccountRules ?? DEFAULT_PLAN_QUEUE_ACCOUNT_RULES,
      teams: () => settings.getAll().planQueueLinearTeams ?? [],
    },
    automations: {
      create: async (input) => {
        // No next fire time: the scheduler never picks the job up. Announced as the Automations page's create does.
        const automation = await getAutomationStore().create(input, null);
        events.emitChanged({ automation, automationId: automation.id, type: 'created' });
        return automation;
      },
      get: (automationId) => getAutomationStore().get(automationId),
      remove: async (automationId) => {
        // The page's own delete, in its order.
        const { runningInstanceIds } = await getAutomationStore().delete(automationId);
        getAutomationRunner().untrackInstances(runningInstanceIds);
        getAutomationScheduler().deactivate(automationId);
        events.emitChanged({ automation: null, automationId, type: 'deleted' });
      },
      listTied: async () => (await getAutomationStore().list()).filter((automation) => isAccountTied(automation.action)),
      runsOf: (automationId) => getAutomationStore().listRuns({ automationId, limit: 5 }),
      getRun: (runId) => getAutomationStore().getRun(runId),
      cancelPending: (automationId) => {
        for (const run of getAutomationStore().cancelPending(automationId)) events.emitRunChanged({ automationId, run });
      },
      fire: (automationId, options) => getAutomationRunner().fire(automationId, options),
      stopRun: (runId, reason) => getAutomationRunner().stopRun(runId, reason),
      onRunTerminal: (listener) => {
        events.on('automation:run-terminal', listener);
        return () => { events.off('automation:run-terminal', listener); };
      },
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
    // A job tied to one account never runs elsewhere and never waits for a computer, so the runner's own check for it
    // carries no computer context: the same two gates, "Pause everything" and the workload level.
    admission: () => {
      const decision = getWorkAdmission().check('automation-run', {});
      return decision.allowed ? { allowed: true } : { allowed: false, reason: decision.detail };
    },
    resolveFolder: (ticket) => resolveSpareJobFolder(ticket, {
      readLinks: () => getLinearFolderLinkService().readAll(),
      userDataPath: () => app.getPath('userData'),
      ...realSpareJobFolderOperations,
    }),
    readAnswer: readFinalAnswer,
  };
}

/** The running service, or null before it started. The Spare time page's IPC handlers read it. */
export function getSpareUsageService(): SpareUsageService | null {
  return instance;
}

/** Starts the service with the app. Handles its own errors: a failure is logged and Harness carries on. */
export async function startSpareUsageService(instanceManager: InstanceManager): Promise<void> {
  try {
    instance?.shutdown();
    instance = new SpareUsageService(realDependencies(instanceManager));
    instance.on('changed', announceSpareTimeChanged);
    await instance.start();
  } catch (error) {
    logger.warn('Spare usage service failed to start; spare time jobs will not run', { errorName: error instanceof Error ? error.name : 'unknown' });
  }
}

/** Stops the service at quit. A job already running is left to the runner. */
export function stopSpareUsageService(): void {
  instance?.shutdown();
}

export function _resetSpareUsageServiceForTesting(): void {
  instance?.shutdown();
  instance = null;
}
