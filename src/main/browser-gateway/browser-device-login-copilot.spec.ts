/**
 * The device-login operation for a second tool (Copilot): everything the controller does is bound to the tool's own
 * website, account name and worker messages.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserApprovalRequest } from '@contracts/types/browser';
import { BrowserDeviceLoginMetadataSchema } from '@contracts/schemas/browser';
import { BrowserDeviceLoginOperationController } from './browser-device-login-operation';
import { BrowserExtensionContactState } from './browser-extension-contact-state';
import { BrowserOneTimeCodeFillLedger } from './browser-one-time-code-submit';
import { CodexDeviceTransferRegistry } from '../remote-node/codex-device-transfer';
import type { BrowserApprovalRequestInput } from './browser-approval-store';
import type { BrowserExtensionSendCommandRequest } from './browser-extension-command-delivery';

const owner = { sessionId: 'test-owner', generation: 'test-generation' };
const handle = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const fill = { loginHandle: handle, profileId: 'browser-profile', targetId: 'target' };
const native = { provider: 'copilot' as const, nodeId: 'native', profileId: 'work-1a2b' };
afterEach(() => { vi.useRealTimers(); });

function setup() {
  vi.useFakeTimers(); vi.setSystemTime(1000);
  const view = { handle, ...native, expectedIdentity: 'octo-account', expiresAt: 61000, state: 'awaiting_handoff' as const };
  const requests = new Map<string, BrowserApprovalRequest>();
  const approvals = {
    createRequest: vi.fn((input: BrowserApprovalRequestInput) => {
      const request: BrowserApprovalRequest = { ...input, id: 'approval', requestId: 'approval', status: 'pending', createdAt: Date.now() };
      requests.set(request.requestId, request); return request;
    }),
    findDeviceLoginRequest: vi.fn(() => requests.get('approval') ?? null),
    invalidateDeviceLoginRequests: vi.fn(),
    resolveDeviceLoginRequest: vi.fn(),
  };
  const contacts = new BrowserExtensionContactState();
  contacts.markExtensionContact('browser');
  contacts.markExtensionRuntime('browser', { extensionInstanceId: 'test-install', extensionStartedAt: 100, extensionVersion: '0.2.62' });
  const sendCommand = vi.fn(async (request: BrowserExtensionSendCommandRequest): Promise<unknown> => {
    request.beforeDelivery?.();
    return { documentId, extensionInstanceId: 'test-install', extensionGeneration: '100', identityMatches: true };
  });
  const request = vi.fn(async (_node: string, method: string): Promise<unknown> => ({ ...view, ...(method.endsWith('.cancel') ? { state: 'cancelled' } : {}) }));
  const snapshot = { object: {}, restartEpoch: 1, adapterGeneration: 1 };
  const standing = vi.fn((_provider: string, _profileId: string) => true);
  const deps = {
    resolveOwner: vi.fn(() => snapshot),
    resolveNative: vi.fn(() => ({ ...native, computerName: 'Native', expectedIdentity: view.expectedIdentity })),
    resolveTarget: vi.fn(async () => ({ browserNodeId: 'browser', browserProfileId: fill.profileId, targetId: fill.targetId, tabId: 1,
      extensionInstanceId: 'test-install', extensionGeneration: '100', computerName: 'Browser', isCurrent: () => true })),
    worker: { request }, captureConfidentialConnection: vi.fn((): (() => boolean) => () => true), approvals,
    transfers: new CodexDeviceTransferRegistry(),
    commands: { sendCommand, cancelCommand: vi.fn(() => true) }, contacts, ledger: new BrowserOneTimeCodeFillLedger(), protectionEnabled: () => true,
    hasStandingSignInApproval: standing, signInUses: { record: vi.fn() },
  };
  return { controller: new BrowserDeviceLoginOperationController(deps), deps, requests, request, standing };
}

describe('device login for Copilot', () => {
  it('names the tool on every worker message and binds the approval to GitHub and the GitHub account', async () => {
    const s = setup();
    await s.controller.start(native, owner);
    expect(s.deps.resolveNative).toHaveBeenCalledWith(native, owner);
    expect(s.request).toHaveBeenCalledWith('native', 'provider.codexDevice.start', { provider: 'copilot', profileId: 'work-1a2b', owner });
    await expect(s.controller.read(handle, owner)).resolves.toMatchObject({ provider: 'copilot' });
    expect(s.request).toHaveBeenLastCalledWith('native', 'provider.codexDevice.read', { provider: 'copilot', handle, owner });
    // Without the account's standing approval, asking must not approve anything.
    s.standing.mockReturnValue(false);
    expect(await s.controller.fill(fill, owner)).toMatchObject({ status: 'requires_approval' });
    expect(s.deps.resolveTarget).toHaveBeenCalledWith({ provider: 'copilot', profileId: 'browser-profile', targetId: 'target' }, owner);
    const approval = s.requests.get('approval')!;
    expect(approval).toMatchObject({ provider: 'copilot', origin: 'https://github.com' });
    expect(approval.deviceLogin).toMatchObject({ origin: 'https://github.com', expectedIdentity: 'octo-account', nativeProfileId: 'work-1a2b' });
    expect(approval.proposedGrant.allowedOrigins).toEqual([{ scheme: 'https', hostPattern: 'github.com', includeSubdomains: false }]);
    s.controller.shutdown();
    expect(s.request).toHaveBeenLastCalledWith('native', 'provider.codexDevice.cancel', { provider: 'copilot', handle, owner });
  });

  it('refuses a worker reply that names the other tool', async () => {
    const s = setup();
    s.request.mockResolvedValueOnce({ ...s.deps.resolveNative(), handle, nodeId: 'native', profileId: 'work-1a2b', provider: 'codex', expectedIdentity: 'octo-account', expiresAt: 61000, state: 'starting' });
    await expect(s.controller.start(native, owner)).rejects.toThrow('device_login_request_refused');
    s.controller.shutdown();
  });

  it('keeps the approval record to one kind of account name per website', () => {
    const base = { operationHandle: 'h', ownerSessionId: 's', ownerGeneration: 'g', nativeNodeId: 'n', nativeProfileId: 'p', nativeComputerName: 'N',
      browserNodeId: 'b', browserProfileId: 'bp', browserComputerName: 'B', targetId: 't', extensionInstanceId: 'i', extensionGeneration: 'g', documentId: 'd', expiresAt: 5 };
    const parse = (origin: string, expectedIdentity: string) => BrowserDeviceLoginMetadataSchema.safeParse({ ...base, origin, expectedIdentity }).success;
    expect(parse('https://github.com', 'octo-account')).toBe(true);
    expect(parse('https://auth.openai.com', 'account@example.test')).toBe(true);
    expect(parse('https://github.com', 'account@example.test')).toBe(false);
    expect(parse('https://auth.openai.com', 'octo-account')).toBe(false);
    expect(parse('https://example.invalid', 'octo-account')).toBe(false);
  });
});
