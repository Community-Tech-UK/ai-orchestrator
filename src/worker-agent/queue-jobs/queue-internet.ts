import { Resolver } from 'node:dns/promises';
import { isNetworkReachable, NETWORK_PROBE_TIMEOUT_MS } from '../../main/runtime/network-readiness';

/**
 * Whether this computer's own internet works: the same test the Mac makes (`isNetworkReachable`, any AI provider's host
 * resolving), through Node's DNS client, which asks the DNS servers directly. It neither reads a cache that predates a
 * sleep nor holds a thread while a query hangs, as `dns.lookup` would.
 */
export function isInternetReachableHere(): Promise<boolean> {
  const resolver = new Resolver({ timeout: NETWORK_PROBE_TIMEOUT_MS, tries: 1 });
  return isNetworkReachable({ resolver: (host) => resolver.resolve(host) });
}
