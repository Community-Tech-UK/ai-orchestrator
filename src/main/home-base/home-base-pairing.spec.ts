import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileDeviceRegistry, type MobileDevicePersistence } from '../mobile-gateway/mobile-device-registry';
import type { MobileGatewayStatus } from '../../shared/types/mobile-gateway.types';
import { issueHomeBaseCode, type HomeBasePairingDeps } from './home-base-pairing';

function memoryPersistence(): MobileDevicePersistence {
  let devices: string | undefined;
  let profiles: string | undefined;
  return { load: () => devices, save: (json) => { devices = json; }, loadProfiles: () => profiles, saveProfiles: (json) => { profiles = json; } };
}

const RUNNING: MobileGatewayStatus = {
  running: true, port: 4879, tailscaleIp: '100.64.0.9', secure: false, tlsHostname: null,
  connectedClientCount: 0, pairedDeviceCount: 0, pushConfigured: false,
};

describe('pairing another Harness with a home base', () => {
  let registry: MobileDeviceRegistry;
  let logLines: string[];
  let enabled: boolean;
  let status: MobileGatewayStatus;
  let deps: HomeBasePairingDeps;

  beforeEach(() => {
    registry = new MobileDeviceRegistry(memoryPersistence());
    logLines = [];
    enabled = true;
    status = RUNNING;
    deps = {
      registry,
      enabled: () => enabled,
      gatewayStatus: () => status,
      logger: { info: (message, data) => { logLines.push(JSON.stringify({ message, data })); } },
    };
  });

  afterEach(() => vi.useRealTimers());

  it('refuses to make a code while the home base setting is off', () => {
    enabled = false;
    expect(() => issueHomeBaseCode(deps, { role: 'operator', issuedBy: 'command line' })).toThrow(/off/);
    expect(logLines).toEqual([]);
  });

  it('refuses when the phone connection is not running, because there is no address to give', () => {
    status = { ...RUNNING, running: false };
    expect(() => issueHomeBaseCode(deps, { role: 'operator', issuedBy: 'command line' })).toThrow(/not running/);
  });

  it('gives the address and a code that pairs the other Harness as an operator, once', () => {
    const issued = issueHomeBaseCode(deps, { role: 'operator', issuedBy: 'command line' });
    expect(issued.baseUrl).toBe('http://100.64.0.9:4879');
    const paired = registry.pair({ pairingToken: issued.pairingToken, label: 'Main Mac' });
    expect(paired.status).toBe('paired');
    if (paired.status !== 'paired') return;
    expect(paired.device.role).toBe('operator');
    expect(registry.validateToken(paired.device.token)?.deviceId).toBe(paired.device.deviceId);
    expect(registry.listDevices()[0]?.role).toBe('operator');
    // Reused code.
    expect(registry.pair({ pairingToken: issued.pairingToken }).status).toBe('rejected');
  });

  it('refuses a missing or wrong code', () => {
    issueHomeBaseCode(deps, { role: 'operator', issuedBy: 'command line' });
    expect(registry.pair({ pairingToken: '' }).status).toBe('rejected');
    expect(registry.pair({ pairingToken: 'not-the-code' }).status).toBe('rejected');
    expect(registry.deviceCount()).toBe(0);
  });

  it('refuses a code after it has expired', () => {
    vi.useFakeTimers();
    const issued = issueHomeBaseCode(deps, { role: 'operator', issuedBy: 'command line' });
    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    expect(registry.pair({ pairingToken: issued.pairingToken }).status).toBe('rejected');
    expect(registry.deviceCount()).toBe(0);
  });

  it('pairs a phone as an ordinary phone when the code is for a phone', () => {
    const issued = issueHomeBaseCode(deps, { role: 'phone', issuedBy: 'paired Harness abc' });
    const paired = registry.pair({ pairingToken: issued.pairingToken });
    expect(paired.status === 'paired' && paired.device.role).toBeUndefined();
  });

  it('lets the home base remove the pairing with its existing device revoke', () => {
    const issued = issueHomeBaseCode(deps, { role: 'operator', issuedBy: 'command line' });
    const paired = registry.pair({ pairingToken: issued.pairingToken });
    if (paired.status !== 'paired') throw new Error('expected pairing');
    expect(registry.revokeDevice(paired.device.deviceId)).toBe(true);
    expect(registry.validateToken(paired.device.token)).toBeNull();
  });

  it('records who asked and when, without the code or the token', () => {
    const issued = issueHomeBaseCode(deps, { role: 'operator', issuedBy: 'command line on this computer' });
    const paired = registry.pair({ pairingToken: issued.pairingToken });
    if (paired.status !== 'paired') throw new Error('expected pairing');
    expect(logLines.join('\n')).toContain('command line on this computer');
    expect(logLines.join('\n')).not.toContain(issued.pairingToken);
    expect(logLines.join('\n')).not.toContain(paired.device.token);
  });
});
