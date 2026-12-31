import { initializeBrowserDeviceLoginRuntime } from '../browser-gateway/browser-device-login-runtime';
import { initializeRouteBSignInRoute } from '../providers/account-pool/route-b-sign-in-route';
import { initializeClaudeTokenRoute } from '../providers/account-pool/claude-token-route';
import { initializeProviderKeyRoute } from '../providers/account-pool/provider-key-route';
import { isMissingTailscaleHost } from '../util/tailscale-listener-start';
import { resolveBindHost } from '../mobile-gateway/tailscale-interface';
import { getSettingsManager } from '../core/config/settings-manager';
import type { ComputerChoice } from '../../shared/types/settings.types';
import { getThinClientWsServer } from '../event-bus/thin-client-ws-server';
import { getLogger } from '../logging/logger';
import { getNotificationService } from '../notifications/notification-service';
import { getMobileGatewayServer } from '../mobile-gateway/mobile-gateway-server';
import { reservedWorkerNodeIds } from '../mobile-gateway/mobile-device-registry';
import { startHomeBaseControl } from '../home-base/home-base-runtime';
import { setBrowserEscalationNotifyHook } from '../browser-gateway/browser-unattended-services';
import { IPC_CHANNELS } from '../../shared/types/ipc.types';
import {
  getWorkerNodeRegistry,
  getWorkerNodeConnectionServer,
  handleNodeFailover,
  handleLateNodeReconnect,
  handleWorkerRestart,
  RpcEventRouter,
  getRemoteNodeConfig,
  hydrateRemoteNodeConfig,
  getDiscoveryService,
} from '../remote-node';
import { getRemoteAuthService } from '../auth/remote-auth';
import { advertiseCoordinatorAddresses } from '../remote-node/coordinator-address-advertiser';
import { resolveAdvertisedCoordinatorUrls } from '../remote-node/coordinator-advertised-urls';
import {
  CoordinatorTailscaleWatcher,
  setActiveCoordinatorTailscaleWatcher,
} from '../remote-node/coordinator-tailscale-watcher';
import { NodeOutageTracker, formatRecoveryNotification } from '../remote-node/node-outage-tracker';
import type { InstanceManager } from '../instance/instance-manager';
import type { WindowManager } from '../window-manager';
import type { AppInitializationContext, AppInitializationStep } from './initialization-steps';
import type { RemoteFsEventNotification } from '../../shared/types/remote-fs.types';

const logger = getLogger('AppInitialization');

export function createWorkerNodeSubsystemStep(
  context: AppInitializationContext,
): AppInitializationStep {
  const { instanceManager, windowManager } = context;
  return {
    name: 'Worker node subsystem',
    fn: async () => {
      hydrateRemoteNodeConfig(getSettingsManager().getAll());
      const config = getRemoteNodeConfig();
      // Wire the RPC router and registry listeners even when the server starts
      // later from Settings or pair-both. Otherwise authenticated sockets have
      // no registration handler and every worker appears disconnected.
      const registry = getWorkerNodeRegistry();
      // The Computers page's order, pauses and agent-session switches, kept current.
      registry.setComputerChoices(getSettingsManager().get('computers'));
      getSettingsManager().on('setting:computers', (choices: ComputerChoice[]) => registry.setComputerChoices(choices));
      // A computer kept for a phone-app member is never chosen for anyone else's work.
      registry.setReservedNodeIds(reservedWorkerNodeIds(getSettingsManager().get('mobileGatewayProfiles')));
      getSettingsManager().on('setting:mobileGatewayProfiles', (profilesJson: unknown) => registry.setReservedNodeIds(reservedWorkerNodeIds(profilesJson)));
      const connection = getWorkerNodeConnectionServer();
      const rpcRouter = new RpcEventRouter(connection, registry);
      rpcRouter.start();
      initializeBrowserDeviceLoginRuntime({ instanceManager, registry, connection, transfers: rpcRouter.codexDeviceTransfers });
      initializeRouteBSignInRoute();
      initializeClaudeTokenRoute({ registry, connection, mints: rpcRouter.claudeTokenMints });
      initializeProviderKeyRoute({ registry, connection });

      // A worker whose only working route is this Mac's Tailscale looks dead
      // when Tailscale is switched off, although it is healthy and retrying.
      // Say so directly (2026-09-22: 3.5h outage blamed on the worker).
      const tailscaleWatcher = new CoordinatorTailscaleWatcher({
        listPairedNodes: () => getRemoteAuthService().listSessions()
          .map((session) => ({ id: session.nodeId, name: session.nodeName })),
        notify: ({ title, body }) => getNotificationService().notify({
          kind: 'coordinator-tailscale-down',
          title,
          body,
          // Critical for the same reason as node-disconnected below: it explains
          // an outage that otherwise runs unnoticed. One alert per transition to
          // stopped; the fixed fingerprint collapses a flapping tunnel.
          urgency: 'critical',
          fingerprintFields: {},
        }),
        // Roster hints derive from this state; nudge open node views to refetch.
        onStateChange: (state) => windowManager.sendToRenderer('remote-node:event', {
          type: 'coordinator-route',
          coordinatorTailscale: state,
        }),
      });
      setActiveCoordinatorTailscaleWatcher(tailscaleWatcher);
      registry.on('node:connected', (node) => {
        if (typeof node === 'string') return;
        tailscaleWatcher.noteNodeConnected(node);
        // Keep the worker's fallback routes current (LAN IPs change under DHCP).
        void advertiseCoordinatorAddresses(node.id, {
          resolveUrls: () => resolveAdvertisedCoordinatorUrls(getRemoteNodeConfig()),
          sendNotification: (nodeId, method, params, scope) =>
            connection.sendNotification(nodeId, method, params, scope),
        });
      });

      // Surface connection flap storms to the renderer so a flapping node is
      // visible to the operator instead of silently churning through work.
      connection.on('node:flap-storm', (info: {
        nodeId: string;
        nodeName?: string;
        replacesInWindow?: number;
        windowMs?: number;
      }) => {
        windowManager.sendToRenderer('remote-node:event', {
          type: 'flap-storm',
          nodeId: info.nodeId,
          nodeName: info.nodeName,
          replacesInWindow: info.replacesInWindow,
          windowMs: info.windowMs,
        });
      });

      registry.on('node:disconnected', (node) => {
        const nodeId = typeof node === 'string' ? node : node.id;
        // Pause the per-instance stuck watchdog first: a network-starved node's
        // instances go silent on the coordinator but keep running locally, and
        // the watchdog would otherwise respawn them out from under live work.
        instanceManager.pauseStuckTrackingForNode(nodeId);
        tailscaleWatcher.noteNodeDisconnected();
        handleNodeFailover(nodeId, instanceManager);
        context.syncRemoteNodeMetricsToLoadBalancer(nodeId);
      });

      registry.on('node:worker-restarted', (nodeId: string) => {
        handleWorkerRestart(nodeId, instanceManager);
      });

      // Pairs each announced disconnect with its reconnect so the operator
      // hears how long a node was away and why (2026-10-07: six drops of the
      // browser computer, none noticed).
      const outageTracker = new NodeOutageTracker();
      registry.on('node:connected', (node) => {
        windowManager.sendToRenderer('remote-node:event', { type: 'connected', node });
        const nodeId = typeof node === 'string' ? node : node.id;
        getNotificationService().resolve(`node:${nodeId}`);
        instanceManager.resumeStuckTrackingForNode(nodeId);
        handleLateNodeReconnect(nodeId, instanceManager);
        // Diagnostic only: a bad worker report must not break node registration,
        // which emits this event synchronously.
        try {
          const recovery = typeof node === 'string' ? null : outageTracker.noteConnected(node);
          if (!recovery) return;
          logger.info('Worker node back online', { ...recovery });
          if (getSettingsManager().get('notifyOnNodeDisconnect') === false) return;
          getNotificationService().notify({
            kind: 'node-reconnected',
            ...formatRecoveryNotification(recovery),
            // Critical, like the disconnect it closes: otherwise quiet hours
            // drop it outright and the per-kind cooldown folds a second node's
            // recovery into a digest that loses the duration and cause. The
            // {nodeId} fingerprint still collapses one node flapping within
            // five minutes into a single alert.
            urgency: 'critical',
            fingerprintFields: { nodeId },
          });
        } catch (err) {
          logger.warn('Could not report worker node recovery', {
            nodeId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
      registry.on('node:disconnected', (node) => {
        const nodeId = typeof node === 'string' ? node : node.id;
        const nodeName = typeof node === 'string' ? node : node.name;
        if (typeof node !== 'string') {
          try {
            outageTracker.noteDisconnected(node);
          } catch (err) {
            logger.warn('Could not record worker node outage', {
              nodeId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        windowManager.sendToRenderer('remote-node:event', {
          type: 'disconnected',
          nodeId,
        });
        // Nothing else tells the operator. On 2026-09-07 a node dropped at 09:31
        // and was noticed nearly four hours later only because someone happened
        // to ask. The name has to come off the event: deregisterNode() removes
        // the node from the registry BEFORE it emits, so getNode() here is
        // always undefined.
        if (getSettingsManager().get('notifyOnNodeDisconnect') === false) return;
        getNotificationService().notify({
          kind: 'node-disconnected',
          resolveKey: `node:${nodeId}`,
          title: 'Worker node disconnected',
          // The browser promise holds only while the offload guard is active
          // (browser-remote-offload-policy.ts guardOfflineBrowserComputer).
          body: typeof node !== 'string' && node.capabilities.hasBrowserMcp && getRemoteNodeConfig().autoOffloadBrowser
            ? `${nodeName} is no longer connected. Agents will not use this Mac's browser without asking you first.`
            : `${nodeName} is no longer connected`,
          // Critical on purpose: it bypasses quiet hours and the per-kind
          // cooldown. An overnight drop is precisely the case worth waking
          // someone for — the incident this exists for ran from 09:31 to 13:28
          // unnoticed, and a night-time one would simply run longer.
          // Fingerprint dedupe is checked BEFORE the urgency branches
          // (notification-service.ts:162), so ONE flapping node still collapses
          // into a single alert rather than a stream.
          //
          // Accepted tradeoff: that dedupe is per {kind, nodeId}, while the
          // cooldown critical skips is per kind. So N *different* nodes dropping
          // together produce N alerts with no digest. That is deliberate — a
          // simultaneous multi-node drop is a bigger event than a single one,
          // not a smaller one, and silently collapsing it would hide the blast
          // radius. Revisit if this ever runs against a large fleet.
          urgency: 'critical',
          fingerprintFields: { nodeId },
        });
      });
      registry.on('node:updated', (node) => {
        context.syncRemoteNodeMetricsToLoadBalancer(node.id);
        windowManager.sendToRenderer('remote-node:event', { type: 'updated', node });
      });
      registry.on('remote:fs-event', (event: RemoteFsEventNotification) => {
        windowManager.sendToRenderer(IPC_CHANNELS.REMOTE_FS_EVENT, event);
      });

      if (!config.enabled) {
        logger.info('Remote node subsystem initialized; server disabled');
        return;
      }

      const startListener = async (): Promise<void> => {
        await connection.start(config.serverPort, config.serverHost);
        // Advertise over mDNS here, not only from the Settings "start server" IPC
        // handler. Workers keep a discovery browser running for their whole
        // lifetime and fall back to a discovered address when their pinned
        // coordinator URL stops answering — but only if something is advertising.
        // Publishing solely from the IPC path meant a normally-started coordinator
        // never advertised, so on 2026-09-07 a worker pinned to a dead Tailscale
        // address retried it for four hours with a working LAN path available.
        getDiscoveryService().publish(config.serverPort, config.namespace, config.namespace);
        tailscaleWatcher.start();
        logger.info('Worker node subsystem started', {
          port: config.serverPort,
          host: config.serverHost,
        });
      };
      await startOrWaitForTailscale('Worker listener', startListener, isMissingTailscaleHost(config.serverHost));
    },
  };
}

export function createThinClientWsStep(): AppInitializationStep {
  return {
    name: 'Thin-client WebSocket',
    fn: async () => {
      const settings = getSettingsManager();
      if (!settings.get('thinClientWsEnabled')) {
        logger.info('Thin-client WebSocket disabled');
        return;
      }

      const status = await getThinClientWsServer().start({
        host: settings.get('thinClientWsHost'),
        port: settings.get('thinClientWsPort'),
      });
      logger.info('Thin-client WebSocket started from boot', {
        host: status.host,
        port: status.port,
      });
    },
  };
}

export function createMobileGatewayStep(
  instanceManager: InstanceManager,
  windowManager: WindowManager,
): AppInitializationStep {
  return {
    name: 'Mobile gateway',
    fn: async () => {
      const settings = getSettingsManager();
      // Always initialize so the runtime start/stop IPC handlers work even
      // when the gateway is toggled on later from Settings -> Mobile.
      const gateway = getMobileGatewayServer();
      gateway.initialize({
        instanceManager,
        // The phone opened or dismissed a session: clear the desktop's unread dot too.
        onCompletionViewed: (instanceId) =>
          windowManager.sendToRenderer(IPC_CHANNELS.MOBILE_GATEWAY_COMPLETION_VIEWED, { instanceId }),
      });
      // Lets this computer's own command line ask for a one-time pairing code (home base setup over SSH), which is refused
      // unless the home base setting is on, and set up email watching within the limits in `runMailCommand`.
      await startHomeBaseControl(() => gateway.getStatus()).catch((error: unknown) =>
        logger.warn('The command line cannot reach this Harness for pairing or email watching', { error: error instanceof Error ? error.message : String(error) }));
      // Unattended browser campaigns page the phone when they park a hard
      // stop (captcha, failed re-login, …). Wired here — not inside the
      // escalation service — so the browser gateway stays free of a
      // mobile-gateway import. No-op when APNs is not configured.
      setBrowserEscalationNotifyHook((escalation) => {
        gateway.notifyBrowserEscalation({
          escalationId: escalation.id,
          kind: escalation.kind,
          profileId: escalation.profileId,
          ...(escalation.campaignId ? { campaignId: escalation.campaignId } : {}),
          reason: escalation.reason,
        });
      });
      if (!settings.get('mobileGatewayEnabled')) {
        logger.info('Mobile gateway disabled (initialized, not started)');
        return;
      }
      const startListener = async (): Promise<void> => {
        await gateway.start({
          port: settings.get('mobileGatewayPort'),
          bindInterface: settings.get('mobileGatewayBindInterface'),
          tlsCertPath: settings.get('mobileGatewayTlsCertPath'),
          tlsKeyPath: settings.get('mobileGatewayTlsKeyPath'),
        });
        logger.info('Mobile gateway started from boot');
      };
      await startOrWaitForTailscale('Phone gateway', startListener,
        resolveBindHost(settings.get('mobileGatewayBindInterface')) === null);
    },
  };
}

/** Local automations and the window must start even while Tailscale is starting. */
async function startOrWaitForTailscale(name: string, start: () => Promise<void>, waiting: boolean): Promise<void> {
  if (!waiting) {
    await start();
    return;
  }
  logger.info(`${name} is waiting for Tailscale`);
  void start().catch(error => {
    if (error instanceof Error && error.name === 'AbortError') return;
    logger.error(`${name} could not start after waiting for Tailscale`, error instanceof Error ? error : undefined);
  });
}
