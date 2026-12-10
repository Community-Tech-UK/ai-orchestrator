import { describe, expect, it, vi } from 'vitest';
import {
  buildCoordinatorUrls,
  MAX_ADVERTISED_COORDINATOR_URLS,
  orderCoordinatorHosts,
  readCoordinatorReachableHosts,
  resolveAdvertisedCoordinatorUrls,
} from './coordinator-advertised-urls';

const config = { serverHost: '0.0.0.0', serverPort: 4878, tlsCertPath: undefined, tlsKeyPath: undefined };

describe('buildCoordinatorUrls', () => {
  it('orders MagicDNS, Tailscale IP, then LAN IPs, de-duplicated', () => {
    expect(buildCoordinatorUrls(config, {
      tailscaleDnsName: 'macbook-pro.tail4fc107.ts.net',
      tailscaleIp: '100.68.10.5',
      localIps: ['192.168.0.156', '192.168.0.96', '100.68.10.5'],
    })).toEqual([
      'ws://macbook-pro.tail4fc107.ts.net:4878',
      'ws://100.68.10.5:4878',
      'ws://192.168.0.156:4878',
      'ws://192.168.0.96:4878',
    ]);
  });

  it('puts the Tailscale IPv6 address after the Tailscale IPv4 address, in brackets', () => {
    expect(buildCoordinatorUrls(config, {
      tailscaleDnsName: 'mac.ts.net',
      tailscaleIp: '100.68.10.5',
      tailscaleIpv6: 'fd7a:115c:a1e0::1234',
      localIps: ['192.168.0.156'],
    })).toEqual([
      'ws://mac.ts.net:4878',
      'ws://100.68.10.5:4878',
      'ws://[fd7a:115c:a1e0::1234]:4878',
      'ws://192.168.0.156:4878',
    ]);
  });

  it('brackets an explicit IPv6 bind host and treats `::` as all interfaces', () => {
    expect(buildCoordinatorUrls(
      { serverHost: 'fd00::5', serverPort: 9000, tlsCertPath: undefined, tlsKeyPath: undefined },
      { tailscaleDnsName: null, tailscaleIp: null, localIps: [] },
    )).toEqual(['ws://[fd00::5]:9000']);
    expect(buildCoordinatorUrls(
      { serverHost: '::', serverPort: 9000, tlsCertPath: undefined, tlsKeyPath: undefined },
      { tailscaleDnsName: null, tailscaleIp: null, localIps: [] },
    )).toEqual([]);
  });

  it('uses wss when TLS is configured and includes an explicit bind host', () => {
    expect(buildCoordinatorUrls(
      { serverHost: '10.1.2.3', serverPort: 9000, tlsCertPath: '/c.pem', tlsKeyPath: '/k.pem' },
      { tailscaleDnsName: null, tailscaleIp: null, localIps: [] },
    )).toEqual(['wss://10.1.2.3:9000']);
  });

  it('caps the list at the schema limit', () => {
    const localIps = Array.from({ length: 30 }, (_, i) => `192.168.1.${i + 1}`);
    expect(buildCoordinatorUrls(config, { tailscaleDnsName: null, tailscaleIp: null, localIps }))
      .toHaveLength(MAX_ADVERTISED_COORDINATOR_URLS);
  });
});

describe('resolveAdvertisedCoordinatorUrls', () => {
  it('includes the MagicDNS name only while Tailscale reports Running', async () => {
    const running = await resolveAdvertisedCoordinatorUrls(config, {
      getTailscaleIp: () => '100.68.10.5',
      getTailscaleIpv6: () => null,
      readTailscaleStatus: async () => ({ backendState: 'Running', dnsName: 'mac.ts.net' }),
      getLocalIps: () => ['192.168.0.156'],
    });
    expect(running[0]).toBe('ws://mac.ts.net:4878');

    const starting = await resolveAdvertisedCoordinatorUrls(config, {
      getTailscaleIp: () => '100.68.10.5',
      getTailscaleIpv6: () => null,
      readTailscaleStatus: async () => ({ backendState: 'Starting', dnsName: 'mac.ts.net' }),
      getLocalIps: () => ['192.168.0.156'],
    });
    expect(starting).not.toContain('ws://mac.ts.net:4878');
  });

  it('skips the Tailscale CLI entirely when there is no Tailscale interface', async () => {
    const readTailscaleStatus = vi.fn();
    const urls = await resolveAdvertisedCoordinatorUrls(config, {
      getTailscaleIp: () => null,
      getTailscaleIpv6: () => null,
      readTailscaleStatus,
      getLocalIps: () => ['192.168.0.156'],
    });
    expect(readTailscaleStatus).not.toHaveBeenCalled();
    expect(urls).toEqual(['ws://192.168.0.156:4878']);
  });

  it('advertises the Tailscale IPv6 address even when only IPv6 is present', async () => {
    const urls = await resolveAdvertisedCoordinatorUrls(config, {
      getTailscaleIp: () => null,
      getTailscaleIpv6: () => 'fd7a:115c:a1e0::1234',
      readTailscaleStatus: async () => ({ backendState: 'Running', dnsName: 'mac.ts.net' }),
      getLocalIps: () => ['192.168.0.156'],
    });
    expect(urls).toEqual([
      'ws://mac.ts.net:4878',
      'ws://[fd7a:115c:a1e0::1234]:4878',
      'ws://192.168.0.156:4878',
    ]);
  });
});

describe('readCoordinatorReachableHosts', () => {
  it('drops the MagicDNS name when Tailscale is stopped but keeps its addresses', async () => {
    await expect(readCoordinatorReachableHosts({
      getTailscaleIp: () => '100.68.10.5',
      getTailscaleIpv6: () => 'fd7a:115c:a1e0::1234',
      readTailscaleStatus: async () => ({ backendState: 'Stopped', dnsName: 'mac.ts.net' }),
      getLocalIps: () => ['192.168.0.156'],
    })).resolves.toEqual({
      tailscaleDnsName: null,
      tailscaleIp: '100.68.10.5',
      tailscaleIpv6: 'fd7a:115c:a1e0::1234',
      localIps: ['192.168.0.156'],
    });
  });
});

describe('readCoordinatorReachableHosts when no Tailscale tool answers', () => {
  const noTool = {
    getTailscaleIp: () => '100.68.10.5',
    getTailscaleIpv6: () => 'fd7a:115c:a1e0::1234',
    readTailscaleStatus: async () => null,
    getLocalIps: () => ['192.168.1.8'],
  };

  it('uses the name on the TLS certificate, so the pairing offers the one name the certificate accepts', async () => {
    const readCertificateDnsName = vi.fn(() => 'macbook-pro.tail4fc107.ts.net');
    const hosts = await readCoordinatorReachableHosts({ ...noTool, tlsCertPath: '/certs/harness.crt', readCertificateDnsName });

    expect(readCertificateDnsName).toHaveBeenCalledWith('/certs/harness.crt');
    expect(hosts.tailscaleDnsName).toBe('macbook-pro.tail4fc107.ts.net');
    expect(buildCoordinatorUrls(
      { ...config, tlsCertPath: '/certs/harness.crt', tlsKeyPath: '/certs/harness.key' },
      hosts,
    )[0]).toBe('wss://macbook-pro.tail4fc107.ts.net:4878');
  });

  it('has no name when there is no certificate or it names nothing', async () => {
    await expect(readCoordinatorReachableHosts(noTool)).resolves.toMatchObject({ tailscaleDnsName: null });
    await expect(readCoordinatorReachableHosts({
      ...noTool,
      tlsCertPath: '/certs/harness.crt',
      readCertificateDnsName: () => null,
    })).resolves.toMatchObject({ tailscaleDnsName: null });
  });

  it('does not use the certificate name when Tailscale answered that it is stopped, or there is no Tailscale', async () => {
    const readCertificateDnsName = vi.fn(() => 'mac.ts.net');
    await expect(readCoordinatorReachableHosts({
      ...noTool,
      tlsCertPath: '/certs/harness.crt',
      readCertificateDnsName,
      readTailscaleStatus: async () => ({ backendState: 'Stopped', dnsName: 'mac.ts.net' }),
    })).resolves.toMatchObject({ tailscaleDnsName: null });
    await expect(readCoordinatorReachableHosts({
      tlsCertPath: '/certs/harness.crt',
      readCertificateDnsName,
      getTailscaleIp: () => null,
      getTailscaleIpv6: () => null,
      getLocalIps: () => ['192.168.1.8'],
    })).resolves.toMatchObject({ tailscaleDnsName: null });
    expect(readCertificateDnsName).not.toHaveBeenCalled();
  });
});

// A worker pinned to a private listener must never be sent a LAN fallback.
describe('orderCoordinatorHosts explicit listen address', () => {
  const hosts = { tailscaleDnsName: 'home.ts.net', tailscaleIp: '100.64.0.2', tailscaleIpv6: 'fd7a:115c:a1e0::2', localIps: ['192.168.1.2'] };
  it('only advertises the chosen Tailscale address and its name', () => {
    expect(orderCoordinatorHosts('100.64.0.2', hosts)).toEqual(['home.ts.net', '100.64.0.2']);
    expect(orderCoordinatorHosts('fd7a:115c:a1e0::2', hosts)).toEqual(['home.ts.net', 'fd7a:115c:a1e0::2']);
  });
  it('does not advertise Tailscale for a LAN or loopback listener', () => {
    expect(orderCoordinatorHosts('192.168.1.2', hosts)).toEqual(['192.168.1.2']);
    expect(orderCoordinatorHosts('127.0.0.1', hosts)).toEqual(['127.0.0.1']);
  });
  it('does not attach the local Tailscale name to an unrelated address', () => {
    expect(orderCoordinatorHosts('100.64.0.99', hosts)).toEqual(['100.64.0.99']);
  });
});
