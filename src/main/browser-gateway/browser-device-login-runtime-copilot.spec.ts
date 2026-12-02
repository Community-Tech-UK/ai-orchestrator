/**
 * Runtime composition for a Copilot sign-in: the account comes from Harness's own Copilot profiles, the worker must
 * have opted in for Copilot, and the approval page must be GitHub's. The standing approval is the Copilot account's own.
 */
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserApprovalRequest } from '@contracts/types/browser';
import type { ProviderAccountProfile } from '../../shared/types/provider-account.types';
import type { CopilotAccountProfile } from '../../shared/types/copilot-account.types';
import type { BrowserApprovalRequestInput } from './browser-approval-store';
import { BrowserExtensionContactState } from './browser-extension-contact-state';
import { BrowserExtensionTabStore } from './browser-extension-tab-store';
import { BrowserTargetRegistry } from './browser-target-registry';
import { BrowserOneTimeCodeFillLedger } from './browser-one-time-code-submit';
import { CodexDeviceTransferRegistry } from '../remote-node/codex-device-transfer';
import type { BrowserExtensionSendCommandRequest } from './browser-extension-command-delivery';
import { mintBrowserDeviceLoginCapability, verifyBrowserDeviceLoginCapability } from './browser-device-login-capability';
import { createBrowserDeviceLoginRuntime } from './browser-device-login-runtime';

const handle = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); });

type Profile = Pick<CopilotAccountProfile, 'id' | 'expectedLogin' | 'host' | 'isLegacy' | 'automationPolicy' | 'signInApprovedAt'>;
const copilot: Profile = { id: 'work-1a2b', expectedLogin: 'octo-account', host: 'github.com', isLegacy: false, automationPolicy: 'allow-routed' };

function setup(options: { capability?: boolean; profiles?: Profile[]; url?: string; version?: string } = {}) {
  vi.useFakeTimers(); vi.setSystemTime(1000);
  const instance = { restartEpoch: 1, adapterGeneration: 1, status: 'busy', executionLocation: { type: 'local' as const } };
  const instances = Object.assign(new EventEmitter(), { getInstance: () => instance, hasRuntimeInstance: () => true });
  const native = { id: 'native', name: 'Native', status: 'connected' as const,
    capabilities: options.capability === false ? {} : { copilotDeviceLogin: 1 as const } };
  const browser = { id: 'browser', name: 'Browser', status: 'connected' as const, capabilities: {} };
  const nodes = Object.assign(new EventEmitter(), { getNode: (id: string) => id === 'native' ? native : id === 'browser' ? browser : undefined });
  const contacts = new BrowserExtensionContactState();
  contacts.markExtensionContact('browser');
  contacts.markExtensionRuntime('browser', { extensionInstanceId: 'test-install', extensionStartedAt: 100, extensionVersion: options.version ?? '0.2.62' });
  const targets = new BrowserTargetRegistry();
  const tabs = new BrowserExtensionTabStore({ targetRegistry: targets, reliabilityEvents: { record: vi.fn() } });
  const tab = tabs.attachTab({ tabId: 1, windowId: 2, url: options.url ?? 'https://github.com/login/device' }, { nodeId: 'browser', extensionInstanceId: 'test-install' });
  const requests = new Map<string, BrowserApprovalRequest>();
  const approvals = { createRequest: vi.fn((input: BrowserApprovalRequestInput) => {
    const value: BrowserApprovalRequest = { ...input, id: 'approval', requestId: 'approval', status: 'pending', createdAt: Date.now() };
    requests.set('approval', value); return value;
  }), findDeviceLoginRequest: vi.fn(() => requests.get('approval') ?? null), invalidateDeviceLoginRequests: vi.fn(), resolveDeviceLoginRequest: vi.fn() };
  const commands = { sendCommand: vi.fn(async (request: BrowserExtensionSendCommandRequest): Promise<unknown> => {
    request.beforeDelivery?.();
    return { documentId, identityMatches: true, extensionInstanceId: 'test-install', extensionGeneration: '100' };
  }), cancelCommand: vi.fn(() => true) };
  const view = { handle, nodeId: 'native', profileId: copilot.id, provider: 'copilot', expectedIdentity: 'octo-account', expiresAt: 61000, state: 'awaiting_handoff' };
  const connection = { captureConfidentialConnection: vi.fn(() => () => true), sendRpc: vi.fn(async () => ({ ...view })) };
  const getProfile = vi.fn((): ProviderAccountProfile | null => null);
  const signInUses = { record: vi.fn() };
  const runtime = createBrowserDeviceLoginRuntime({ instances, nodes, connection, transfers: new CodexDeviceTransferRegistry(),
    profiles: { getProfile }, copilotProfiles: { listProfiles: () => options.profiles ?? [copilot] },
    settings: () => ({ browserAllowSharedTabCredentialFill: true, browserSecretObservationProtectionEnabled: true }),
    tabs, targets, contacts, commands, approvals, ledger: new BrowserOneTimeCodeFillLedger(), signInUses });
  stops.push(runtime.stop);
  const token = mintBrowserDeviceLoginCapability('owner')!;
  const owner = { sessionId: 'owner', generation: verifyBrowserDeviceLoginCapability('owner', token)! };
  return { runtime, connection, requests, tab, getProfile, approvals, signInUses,
    start: (profileId = copilot.id) => runtime.controller.start({ provider: 'copilot', nodeId: 'native', profileId }, owner),
    fill: () => runtime.controller.fill({ loginHandle: handle, profileId: tab.profileId, targetId: tab.targetId }, owner) };
}

describe('Copilot sign-in runtime composition', () => {
  it('starts from Harness\'s own profile, with the worker told the tool and the account taken from the profile', async () => {
    const s = setup();
    await expect(s.start()).resolves.toMatchObject({ provider: 'copilot', expectedIdentity: 'octo-account' });
    expect(s.connection.sendRpc).toHaveBeenCalledWith('native', 'provider.codexDevice.start',
      { provider: 'copilot', profileId: 'work-1a2b', owner: expect.any(Object) }, 300000, 'service');
    expect(s.getProfile).not.toHaveBeenCalled();
  });

  it.each([
    ['a worker that has not opted in for Copilot', { capability: false }],
    ['an account with no verified GitHub login yet', { profiles: [{ ...copilot, expectedLogin: null }] }],
    ['the legacy profile', { profiles: [{ ...copilot, isLegacy: true }] }],
    ['a profile automation may not use', { profiles: [{ ...copilot, automationPolicy: 'manual-only' as const }] }],
    ['a profile on another GitHub host', { profiles: [{ ...copilot, host: 'ghe.example.invalid' }] }],
    ['a profile that does not exist', { profiles: [] }],
  ])('refuses %s, and sends the worker nothing', async (_name, options) => {
    const s = setup(options);
    await expect(s.start()).rejects.toThrow('device_login_request_refused');
    expect(s.connection.sendRpc).not.toHaveBeenCalled();
  });

  it('asks for a visible approval on GitHub\'s page when the account has no standing approval', async () => {
    const s = setup();
    await s.start();
    expect(await s.fill()).toMatchObject({ status: 'requires_approval' });
    expect(s.requests.get('approval')?.deviceLogin).toMatchObject({ origin: 'https://github.com', expectedIdentity: 'octo-account' });
    expect(s.getProfile).not.toHaveBeenCalled();
  });

  it('relies on the Copilot account\'s own standing approval, never a Codex one', async () => {
    const approved = setup({ profiles: [{ ...copilot, signInApprovedAt: 5 }] });
    await approved.start();
    const signInUses = vi.mocked(approved.signInUses.record);
    approved.approvals.resolveDeviceLoginRequest.mockImplementation(() => {
      const request = approved.requests.get('approval')!;
      request.status = 'approved';
      return request;
    });
    // The approval is resolved for this exact operation, and the use is logged against the Copilot account.
    await approved.fill().catch(() => undefined);
    expect(approved.approvals.resolveDeviceLoginRequest).toHaveBeenCalledWith('approval', expect.objectContaining({ origin: 'https://github.com' }), 'approved');
    expect(signInUses).toHaveBeenCalledWith(expect.objectContaining({ tool: 'copilot', profileId: 'work-1a2b', route: 'B', outcome: 'approved' }));
    expect(approved.getProfile).not.toHaveBeenCalled();
  });

  it('refuses a browser whose extension only knows Codex\'s page', async () => {
    const s = setup({ version: '0.2.61' });
    await s.start();
    await expect(s.fill()).rejects.toThrow('device_login_request_refused');
    expect(s.requests.size).toBe(0);
  });

  it('refuses a browser tab that is not on GitHub\'s own sign-in website', async () => {
    const s = setup({ url: 'https://auth.openai.com/codex/device' });
    await s.start();
    await expect(s.fill()).rejects.toThrow('device_login_request_refused');
    expect(s.requests.size).toBe(0);
  });
});
