import { app } from 'electron';
import { getSettingsManager } from '../core/config/settings-manager';
import { getLogger } from '../logging/logger';
import { registerCleanup } from '../util/cleanup-registry';
import { getGlobalPauseService } from './global-pause-service';
import { CONFIRMATION_TIMEOUT_MS, createOwnerControlHandler, startOwnerControlServer, type OwnerControlDeps } from './owner-control';
import { confirmOwnerCommandOnMac, type DialogParent } from './owner-pause-controls';
import { getSafeRestartService } from './safe-restart-runtime';

const logger = getLogger('OwnerControl');

/** Lets James pause, restart and resume from his own command line (`aio-mcp pause ...` outside a session). */
export async function startOwnerControl(window: {
  reloadWindow: OwnerControlDeps['reloadWindow'];
  parentWindow: DialogParent;
}): Promise<void> {
  const handle = createOwnerControlHandler({
    pause: getGlobalPauseService(),
    restart: getSafeRestartService(),
    reloadWindow: window.reloadWindow,
    agentRestartAllowed: () => getSettingsManager().get('agentSafeRestartEnabled') === true,
    confirmOnMac: (action, state) => confirmOwnerCommandOnMac(action, state, CONFIRMATION_TIMEOUT_MS, window.parentWindow),
    log: (message, details) => logger.info(message, details),
  });
  const server = await startOwnerControlServer({
    dataDir: app.getPath('userData'),
    handle,
    onUnavailable: (reason) => logger.info('Command-line pause channel is unavailable', { reason }),
  });
  if (server) registerCleanup(() => server.close());
}
