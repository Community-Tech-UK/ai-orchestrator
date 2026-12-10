import * as fs from 'node:fs';
import {
  getLocalIpv4Addresses,
  getTailscaleIpv4Address,
  getTailscaleIpv6Address,
  readTailscaleSelfStatus,
  type TailscaleSelfStatus,
} from '../util/network-addresses';
import { formatHostForUrl, isAllInterfacesHost } from '../../shared/remote-node/host-address';
import { extractCertHostname } from '../mobile-gateway/mobile-gateway-http-utils';
import type { RemoteNodeConfig } from './remote-node-config';

/** Upper bound on URLs sent to a worker; mirrors the RPC schema's limit. */
export const MAX_ADVERTISED_COORDINATOR_URLS = 16;

export interface CoordinatorUrlHosts {
  tailscaleDnsName: string | null;
  tailscaleIp: string | null;
  tailscaleIpv6?: string | null;
  localIps: string[];
}

/**
 * Every host a worker could use to reach this coordinator, best-first and
 * de-duplicated: Tailscale MagicDNS name, Tailscale IPv4, Tailscale IPv6, then
 * ranked LAN IPs. A specific listener advertises only that address and, when
 * it matches this computer's Tailscale address, its Tailscale name.
 */
export function orderCoordinatorHosts(serverHost: string, hosts: CoordinatorUrlHosts): string[] {
  const explicit = serverHost.trim().replace(/^\[|\]$/g, '');
  if (!isAllInterfacesHost(explicit)) {
    const ownTailscaleAddress = explicit === hosts.tailscaleIp || explicit === hosts.tailscaleIpv6;
    return [...new Set([ownTailscaleAddress ? hosts.tailscaleDnsName : null, explicit]
      .filter((host): host is string => typeof host === 'string' && host.length > 0))];
  }
  const candidates = [
    hosts.tailscaleDnsName,
    hosts.tailscaleIp,
    hosts.tailscaleIpv6,
    ...hosts.localIps,
  ].filter((host): host is string => typeof host === 'string' && host.trim().length > 0)
    .map((host) => host.trim());
  return [...new Set(candidates)];
}

/** The same hosts as URLs. IPv6 hosts are bracketed, as a URL requires. */
export function buildCoordinatorUrls(
  config: Pick<RemoteNodeConfig, 'serverHost' | 'serverPort' | 'tlsCertPath' | 'tlsKeyPath'>,
  hosts: CoordinatorUrlHosts,
): string[] {
  const protocol = config.tlsCertPath && config.tlsKeyPath ? 'wss' : 'ws';
  return orderCoordinatorHosts(config.serverHost, hosts)
    .map((host) => `${protocol}://${formatHostForUrl(host)}:${config.serverPort}`)
    .slice(0, MAX_ADVERTISED_COORDINATOR_URLS);
}

export interface ReadReachableHostsDeps {
  /** The TLS certificate workers connect to, when there is one. Its name is the one they must use. */
  tlsCertPath?: string;
  readCertificateDnsName?: (certPath: string) => string | null;
  readTailscaleStatus?: () => Promise<TailscaleSelfStatus | null>;
  getTailscaleIp?: () => string | null;
  getTailscaleIpv6?: () => string | null;
  getLocalIps?: () => string[];
}

export type ResolveAdvertisedUrlsDeps = ReadReachableHostsDeps;

/** The DNS name a TLS certificate file is issued for, or null when it has none or cannot be read. */
export function readTlsCertificateDnsName(certPath: string): string | null {
  try {
    return extractCertHostname(fs.readFileSync(certPath, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Every host this computer answers on right now. Async so the MagicDNS lookup
 * (a CLI call) never blocks the main thread.
 *
 * The MagicDNS name is only included while Tailscale is actually running; a
 * stopped backend still reports its last name, and advertising it would hand
 * the worker a route that cannot currently answer. When no Tailscale tool
 * answered at all (it is missing, or macOS refuses to let Harness run it) the
 * name on the TLS certificate stands in: it is the only name that certificate
 * accepts, and the certificate was issued for this computer's Tailscale name.
 */
export async function readCoordinatorReachableHosts(
  deps: ReadReachableHostsDeps = {},
): Promise<Required<CoordinatorUrlHosts>> {
  const tailscaleIp = (deps.getTailscaleIp ?? getTailscaleIpv4Address)();
  const tailscaleIpv6 = (deps.getTailscaleIpv6 ?? getTailscaleIpv6Address)();
  let tailscaleDnsName: string | null = null;
  if (tailscaleIp || tailscaleIpv6) {
    const status = await (deps.readTailscaleStatus ?? readTailscaleSelfStatus)();
    if (status) {
      tailscaleDnsName = status.backendState === 'Running' ? status.dnsName : null;
    } else if (deps.tlsCertPath) {
      tailscaleDnsName = (deps.readCertificateDnsName ?? readTlsCertificateDnsName)(deps.tlsCertPath);
    }
  }
  return {
    tailscaleDnsName,
    tailscaleIp,
    tailscaleIpv6,
    localIps: (deps.getLocalIps ?? getLocalIpv4Addresses)(),
  };
}

/** Current coordinator URLs for advertising to a connected worker. */
export async function resolveAdvertisedCoordinatorUrls(
  config: Pick<RemoteNodeConfig, 'serverHost' | 'serverPort' | 'tlsCertPath' | 'tlsKeyPath'>,
  deps: ResolveAdvertisedUrlsDeps = {},
): Promise<string[]> {
  return buildCoordinatorUrls(config, await readCoordinatorReachableHosts({ tlsCertPath: config.tlsCertPath, ...deps }));
}
