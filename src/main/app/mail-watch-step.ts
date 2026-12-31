import * as fs from 'node:fs';
import * as os from 'node:os';
import { net, powerMonitor } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import type { MailFolderScope } from '../../shared/types/mail-watch.types';
import { getAutomationRunner, getAutomationStore, whenAutomationsRecovered } from '../automations';
import { getAutomationEvents } from '../automations/automation-events';
import { createCountingJobs } from '../automations/automation-counting-job';
import { createAutomationWithScheduling } from '../automations/automation-create-service';
import { createMailControlJobs } from '../automations/automation-mail-trigger';
import { createMailJobPort } from '../automations/automation-mail-runs';
import { getBrowserEmailWaits } from '../browser-gateway/browser-email-wait';
import { getCompactionCoordinator } from '../context/compaction-coordinator';
import { getGraphConnectorService } from '../graph/graph-connector-service';
import { getHomeBaseService } from '../home-base/home-base-runtime';
import { getActiveMailWait } from '../instance/instance-continuation-runtime';
import type { InstanceManager } from '../instance/instance-manager';
import { getInstanceProviderLimitHandler } from '../instance/instance-provider-limit-handler';
import { MCP_CONFIG_PATH } from '../instance/lifecycle/spawn-config-builder';
import { getLogger } from '../logging/logger';
import { GraphMailSource } from '../mail-watch/graph-mail-source';
import { createImapMailSource, type ImapAccount } from '../mail-watch/imap-mail-source';
import type { MailReaders } from '../mail-watch/mail-source';
import { getActiveMailDeviceAccess, MailDeviceAccess } from '../mail-watch/mail-device-access';
import { createMailboxPermission, MailWatchHost, setActiveMailWatch } from '../mail-watch/mail-watch-host';
import { MailWatchLink } from '../mail-watch/mail-watch-link';
import { MailWatchControl, noteMailWatchStartFailed, setActiveMailWatchControl } from '../mail-watch/mail-watch-control';
import type { MailSourceRow } from '../mail-watch/mail-watch-rows';
import type { MailWatchCipher } from '../mail-watch/mail-watch-vault';
import { connectorAccessRegistry } from '../mcp/connector-access';
import { getOrchestratorMcpRepository } from '../mcp/mcp-multi-provider-singletons';
import { getMcpSecretStorage } from '../mcp/secret-storage';
import { getMobileDeviceRegistry } from '../mobile-gateway/mobile-device-registry';
import { getPauseCoordinator } from '../pause/pause-coordinator';
import { getRLMDatabase } from '../persistence/rlm-database';
import { registerCleanup } from '../util/cleanup-registry';
import { getWorkAdmission } from '../work-admission/work-admission';
import type { WindowManager } from '../window-manager';
import type { AppInitializationStep } from './initialization-steps';
import { createMailConnections } from './mail-connections';

const logger = getLogger('MailWatchStep');

/** Every folder is off until James turns it on, so on a computer without one this starts and does nothing. */
export function createMailWatchInitializationStep(instanceManager: InstanceManager, windowManager: Pick<WindowManager, 'sendToRenderer'>): AppInitializationStep {
  return {
    name: 'Email watching',
    fn: () => {
      try {
        startMailWatch(instanceManager, windowManager);
      } catch (error) {
        // Harness carries on without it, so the checker on another computer has to be able to say so.
        noteMailWatchStartFailed(Date.now());
        throw error;
      }
    },
  };
}

function startMailWatch(instanceManager: InstanceManager, windowManager: Pick<WindowManager, 'sendToRenderer'>): void {
  const wait = getActiveMailWait();
  if (!wait) throw new Error('Email watching needs the continuation runtime to start first.');
  const imap = createImapReader();
  const limits = getInstanceProviderLimitHandler();
  const heldByProviderLimit = (instanceId: string): boolean => limits.isParked(instanceId) || limits.accountMoveSettled(instanceId) !== null;
  const db = getRLMDatabase().getRawDb();
  const changed = createChangeNotice(() => windowManager.sendToRenderer(IPC_CHANNELS.MAIL_WATCH_CHANGED, {}));
  const isPaused = (): boolean => getPauseCoordinator().isPaused() || !getWorkAdmission().check('timed-wakeup', { remote: true }).allowed;
  const host = new MailWatchHost({
    db,
    cipher: systemCipher(),
    readers: (assertGranted) => ({
      graph: new GraphMailSource({ client: (context) => getGraphConnectorService().mailFolderClient(context), assertGranted }),
      ...imap?.readers(assertGranted),
    }),
    connected,
    connectionName: (connectorId) => getOrchestratorMcpRepository().get(connectorId)?.record.name,
    callerMayUse: createMailboxPermission({
      deviceAllows: (caller, scopeRef) => getActiveMailDeviceAccess()?.allows(caller, scopeRef) ?? false,
      connectorsOf: (instanceId) => connectorAccessRegistry.list(instanceId),
    }),
    callerHasMailbox: (caller, source) => caller.instanceId !== undefined && source.provider === 'graph'
      && connectorAccessRegistry.list(caller.instanceId).includes(source.connector_id),
    isPaused,
    isOnline: () => net.isOnline(),
    changed: changed.notify,
    sessions: {
      wait,
      all: () => instanceManager.getAllInstances(),
      heldByProviderLimit,
      accountLimited: (instanceId) => limits.holdAutomatedTurn(instanceId, 'look'),
      isCompacting: (instanceId) => getCompactionCoordinator().isCompacting(instanceId),
    },
    jobs: createMailJobPort({ db: () => db, store: getAutomationStore, runner: getAutomationRunner }),
    signIn: getBrowserEmailWaits(),
  });
  const wake = (): void => { host.runtime.wake(); changed.notify(); };
  // Two roles, and a computer may have both: reading for paired computers, and asking a home base to read for it.
  const access = new MailDeviceAccess({ db, host, registry: getMobileDeviceRegistry() });
  const link = new MailWatchLink({ db, store: host.store, homeBases: getHomeBaseService(), isPaused, wake });
  const resumed = (): void => { host.runtime.wake({ retryNow: true }); link.reconnected(); };
  const unpaused = (): void => { wake(); link.reconnected(); };
  const jobChanged = ({ automationId, type }: { automationId: string; type: string }): void => {
    if (type === 'deleted') host.jobDeleted(automationId);
  };
  const stop = async (): Promise<void> => {
    powerMonitor.removeListener('resume', resumed);
    getPauseCoordinator().removeListener('resume', unpaused);
    getAutomationEvents().removeListener('automation:changed', jobChanged);
    getBrowserEmailWaits().connectWatcher(null);
    setActiveMailWatch(null);
    setActiveMailWatchControl(null);
    changed.stop();
    access.stop();
    await link.stop();
    await host.stop();
    imap?.dispose();
  };
  registerCleanup(stop);
  try {
    host.connectRemote(link);
    access.start();
    setActiveMailWatch(host);
    setActiveMailWatchControl(new MailWatchControl({
      db, host, access, isPaused, homeBases: () => getHomeBaseService().mailWatchHomeBases(),
      jobs: createMailControlJobs({ db: () => db, store: getAutomationStore }),
      countingJobs: createCountingJobs({ store: getAutomationStore, create: createAutomationWithScheduling, workingDirectory: os.homedir() }),
      connections: createMailConnections(async () => await imap?.accounts() ?? []),
      session: {
        idOfThread: (threadId) => host.openConversation(threadId)?.id ?? null, threadOf: (instanceId) => instanceManager.getInstance(instanceId)?.historyThreadId ?? null,
        stuck: (threadId) => {
          const found = host.openConversation(threadId);
          if (!found) return null;
          if (wait.needsPerson(found.id)) return { name: found.displayName, why: 'problem' };
          // A session that is held itself already says so.
          return !heldByProviderLimit(found.id) && limits.holdAutomatedTurn(found.id, 'look') ? { name: found.displayName, why: 'account-limit' } : null;
        },
      },
    }));
    host.start();
    link.start();
    getBrowserEmailWaits().connectWatcher({ foldersOf: (mailbox) => host.store.foldersOfMailbox(mailbox), wake });
    getAutomationEvents().on('automation:changed', jobChanged);
    powerMonitor.on('resume', resumed);
    getPauseCoordinator().on('resume', unpaused);
  } catch (error) {
    // Half of it running would look like all of it.
    void stop();
    throw error;
  }
  void whenAutomationsRecovered().then(() => host.startHandingOver());
}

/** The connection the folder was approved on still exists, for the same account, with mail allowed. */
function connected(source: MailSourceRow): boolean {
  if (source.provider === 'imap') return true;
  const record = getOrchestratorMcpRepository().get(source.connector_id)?.record;
  return record?.kind === 'microsoft365' && record.autoConnect && record.mailEnabled === true && record.accountId === source.account_key;
}

/** The operating system's own secure storage. Without it nothing is saved, and the folder reports why. */
function systemCipher(): MailWatchCipher {
  return {
    encrypt: (plain) => getMcpSecretStorage().encryptSecret(plain).payload,
    decrypt: (payload) => getMcpSecretStorage().decryptSecret({ status: 'encrypted', payload }),
  };
}

/** Several things usually change together. The window is told once, shortly after. */
function createChangeNotice(send: () => void): { notify(): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    notify: () => { timer ??= setTimeout(() => { timer = null; send(); }, 500); },
    stop: () => { if (timer) clearTimeout(timer); },
  };
}

/** The mail server set up for this computer's other mailboxes, started only when it is first needed. */
function createImapReader(): { readers(assertGranted: (scope: MailFolderScope) => void): MailReaders; accounts(): Promise<ImapAccount[]>; dispose(): void } | null {
  try {
    const config = JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, 'utf-8')) as { mcpServers?: Record<string, { command?: string; args?: string[] }> };
    const server = config.mcpServers?.['imap'];
    if (!server?.command) return null;
    let reader: ReturnType<typeof createImapMailSource> | null = null;
    return {
      readers: (assertGranted) => {
        reader = createImapMailSource({ server: { command: server.command!, args: server.args ?? [] }, assertGranted });
        return { imap: reader.source };
      },
      accounts: async () => await reader?.accounts() ?? [],
      dispose: () => reader?.dispose(),
    };
  } catch (error) {
    logger.warn('The local mail server is not set up, so only Microsoft 365 folders can be watched', { error: error instanceof Error ? error.name : 'unknown' });
    return null;
  }
}
