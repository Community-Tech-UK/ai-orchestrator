import * as path from 'node:path';
import { app } from 'electron';
import { MOBILE_OWNER_PROFILE_ID } from '../../shared/types/mobile-gateway.types';
import { getSettingsManager } from '../core/config/settings-manager';
import { getLogger } from '../logging/logger';
import { runMailCommand } from '../mail-watch/mail-watch-command';
import { getMobileDeviceRegistry } from '../mobile-gateway/mobile-device-registry';
import { registerCleanup } from '../util/cleanup-registry';
import { startHomeBaseControlServer } from './home-base-control';
import { issueHomeBaseCode, type HomeBasePairingDeps } from './home-base-pairing';
import { HomeBaseService } from './home-base-service';
import { HomeBaseStore, fileHomeBasePersistence, secureStorageCipher } from './home-base-store';
import { PhoneInvitations } from './phone-invitations';

const logger = getLogger('HomeBase');

let service: HomeBaseService | null = null;
let invitations: PhoneInvitations | null = null;

export function getHomeBaseService(): HomeBaseService {
  service ??= new HomeBaseService({
    store: new HomeBaseStore(fileHomeBasePersistence(path.join(app.getPath('userData'), 'home-bases.json')), secureStorageCipher()),
    fetch: (...args) => fetch(...args),
    enabled: () => getSettingsManager().get('homeBaseOperatorEnabled') === true,
    logger,
  });
  return service;
}

export function getPhoneInvitations(): PhoneInvitations {
  invitations ??= new PhoneInvitations({
    enabled: () => getSettingsManager().get('homeBaseOperatorEnabled') === true,
    hasPairedPhone: () => {
      const now = Date.now();
      return getMobileDeviceRegistry().listDevices().some((device) =>
        device.role !== 'operator' && device.profileId === MOBILE_OWNER_PROFILE_ID && device.expiresAt > now);
    },
    hasHomeBase: (name) => getHomeBaseService().has(name),
    requestPhoneCode: (homeBase, actor) => getHomeBaseService().requestPhonePairingCode(homeBase, actor),
    notify: (invitation) => {
      // Lazy: the gateway server imports this module through its invitation routes.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getMobileGatewayServer } = require('../mobile-gateway/mobile-gateway-server') as typeof import('../mobile-gateway/mobile-gateway-server');
      getMobileGatewayServer().notifyPairingInvitation(invitation);
    },
    logger,
  });
  return invitations;
}

/** What the phone connection needs to make a pairing code on this Harness, when it is the home base. */
export function homeBasePairingDeps(getGatewayStatus: HomeBasePairingDeps['gatewayStatus']): HomeBasePairingDeps {
  return {
    registry: getMobileDeviceRegistry(),
    enabled: () => getSettingsManager().get('homeBasePairingEnabled') === true,
    gatewayStatus: getGatewayStatus,
    logger,
  };
}

/** Lets this computer's own command line ask for an operator pairing code (`aio-mcp home-base code`) and about email watching (`aio-mcp email-watch`). */
export async function startHomeBaseControl(getGatewayStatus: HomeBasePairingDeps['gatewayStatus']): Promise<void> {
  const server = await startHomeBaseControlServer({
    dataDir: app.getPath('userData'),
    issueCode: () => issueHomeBaseCode(homeBasePairingDeps(getGatewayStatus), { role: 'operator', issuedBy: 'command line on this computer' }),
    emailWatch: (command) => runMailCommand(command),
    onUnavailable: (reason) => logger.info('The command line cannot reach this Harness for pairing or email watching', { reason }),
  });
  if (server) registerCleanup(() => server.close());
}

export function _resetHomeBaseForTesting(): void {
  service = null;
  invitations = null;
}
