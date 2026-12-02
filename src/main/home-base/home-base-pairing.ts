import type { MobileDeviceRole, MobileGatewayStatus, MobilePairingCredential } from '../../shared/types/mobile-gateway.types';
import { formatHostForUrl } from '../../shared/remote-node/host-address';
import type { HomeBaseCodeReply } from './home-base-control';

const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;

export interface HomeBasePairingDeps {
  registry: { issuePairing(options: { ttlMs?: number; role?: MobileDeviceRole }): MobilePairingCredential };
  /** Whether the "Let another of my Harnesses control this one" setting is on. */
  enabled(): boolean;
  gatewayStatus(): MobileGatewayStatus;
  logger: { info(message: string, data?: Record<string, unknown>): void };
}

/**
 * Make one one-time pairing code on this Harness (the home base), with the address the other side connects to.
 * `issuedBy` names who asked, for the log; the code itself is never logged.
 */
export function issueHomeBaseCode(
  deps: HomeBasePairingDeps,
  request: { role: MobileDeviceRole; issuedBy: string },
): HomeBaseCodeReply {
  if (!deps.enabled()) {
    throw new Error('Pairing another Harness is off. Turn on "Let another of my Harnesses control this one" in Settings first.');
  }
  const baseUrl = gatewayBaseUrl(deps.gatewayStatus());
  const credential = deps.registry.issuePairing({
    ttlMs: PAIRING_CODE_TTL_MS,
    ...(request.role === 'operator' ? { role: 'operator' as const } : {}),
  });
  deps.logger.info('Home base pairing code issued', {
    issuedBy: request.issuedBy,
    pairsAs: request.role,
    expiresAt: credential.expiresAt,
  });
  return { baseUrl, pairingToken: credential.pairingToken, expiresAt: credential.expiresAt };
}

/** The address a paired Harness or phone uses for the plain web side of the phone connection. */
function gatewayBaseUrl(status: MobileGatewayStatus): string {
  const host = status.secure ? (status.tlsHostname ?? status.tailscaleIp) : status.tailscaleIp;
  if (!status.running || !host || !status.port) {
    throw new Error('The phone connection is not running here. Turn it on under Settings, Mobile, and make sure Tailscale is connected.');
  }
  return `${status.secure ? 'https' : 'http'}://${formatHostForUrl(host)}:${status.port}`;
}
