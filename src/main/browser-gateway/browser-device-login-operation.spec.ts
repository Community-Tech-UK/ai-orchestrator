import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserApprovalRequest } from '@contracts/types/browser';
import { BrowserDeviceLoginOperationController } from './browser-device-login-operation';
import { BrowserExtensionContactState } from './browser-extension-contact-state';
import { BrowserOneTimeCodeFillLedger } from './browser-one-time-code-submit';
import { CodexDeviceTransferRegistry } from '../remote-node/codex-device-transfer';
import type { CodexDeviceLoginHandoffParams } from '../remote-node/codex-device-login-rpc';
import type { BrowserApprovalRequestInput } from './browser-approval-store';
import type { BrowserExtensionSendCommandRequest } from './browser-extension-command-delivery';
const owner = { sessionId: 'test-owner', generation: 'test-generation' };
const handle = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const fill = { loginHandle: handle, profileId: 'browser-profile', targetId: 'target' };
const native = { provider: 'codex' as const, nodeId: 'native', profileId: 'fresh-profile' };
const refused = new Error('device_login_request_refused');
afterEach(() => vi.useRealTimers());
function setup() {
  vi.useFakeTimers(); vi.setSystemTime(1000);
  const snapshot = { object: {}, restartEpoch: 1, adapterGeneration: 1 };
  const view = { handle, ...native, provider: 'codex' as const, expectedIdentity: 'test@example.test', expiresAt: 61000, state: 'awaiting_handoff' as const };
  const requests = new Map<string, BrowserApprovalRequest>();
  const approvals = {
    createRequest: vi.fn((input: BrowserApprovalRequestInput) => {
      const request: BrowserApprovalRequest = { ...input, id: 'approval', requestId: 'approval', status: 'pending', createdAt: Date.now() };
      requests.set(request.requestId, request); return request;
    }),
    findDeviceLoginRequest: vi.fn(() => requests.get('approval') ?? null),
    invalidateDeviceLoginRequests: vi.fn(() => { for (const request of requests.values()) request.status = 'expired'; }),
    resolveDeviceLoginRequest: vi.fn((requestId: string, _metadata: unknown, decision: 'approved' | 'denied') => {
      const request = requests.get(requestId);
      if (!request || request.status !== 'pending') return null;
      request.status = decision; return request;
    }),
  };
  const standing = { granted: false };
  const signInUses = { record: vi.fn() };
  const contacts = new BrowserExtensionContactState();
  contacts.markExtensionContact('browser');
  contacts.markExtensionRuntime('browser', { extensionInstanceId: 'test-install', extensionStartedAt: 100, extensionVersion: '0.2.61' });
  const commands: string[] = [];
  const sendCommand = vi.fn(async (request: BrowserExtensionSendCommandRequest): Promise<unknown> => {
    commands.push(request.command); request.beforeDelivery?.();
    if (request.command === 'codex_device_context') return { documentId, extensionInstanceId: 'test-install', extensionGeneration: '100', identityMatches: true };
    if (request.command === 'codex_device_attest') return { completed: true, deviceDocumentId: documentId };
    if (request.command === 'codex_device_cancel') return { completed: true };
    return { completed: true, observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin' };
  });
  const transfers = new CodexDeviceTransferRegistry();
  const request = vi.fn(async (_node: string, method: string, params: unknown): Promise<unknown> => {
    if (method.endsWith('.handoff')) {
      const handoff = params as CodexDeviceLoginHandoffParams;
      await transfers.receive('native', { ...handoff, expiresAt: view.expiresAt, code: 'TESTCODEX' }, () => true);
      return { ...view, state: 'awaiting_login' };
    }
    return { ...view, ...(method.endsWith('.cancel') ? { state: 'cancelled' } : {}) };
  });
  const live = { tab: true, browser: true };
  const deps = { resolveOwner: vi.fn(() => snapshot), resolveNative: vi.fn(() => ({ ...native, computerName: 'Native', expectedIdentity: view.expectedIdentity })),
    resolveTarget: vi.fn(async () => ({ browserNodeId: 'browser', browserProfileId: fill.profileId, targetId: fill.targetId, tabId: 1,
      extensionInstanceId: 'test-install', extensionGeneration: '100', computerName: 'Browser', isCurrent: () => live.tab })),
    worker: { request }, captureConfidentialConnection: vi.fn((nodeId?: string): (() => boolean) => () => nodeId === 'browser' ? live.browser : true), approvals, transfers,
    commands: { sendCommand, cancelCommand: vi.fn(() => true) }, contacts, ledger: new BrowserOneTimeCodeFillLedger(), protectionEnabled: () => true,
    hasStandingSignInApproval: vi.fn((_provider: string, _profileId: string) => standing.granted), signInUses };
  const controller = new BrowserDeviceLoginOperationController(deps);
  return { controller, deps, requests, commands, view, snapshot, live, standing, signInUses };
}
describe('device login operation controller', () => {
  it('accepts the native five-minute lifetime after start transport delay', async () => {
    const s = setup();
    s.deps.worker.request.mockImplementationOnce(async () => {
      vi.setSystemTime(1001); return { ...s.view, state: 'starting', expiresAt: 301001 };
    });
    await expect(s.controller.start(native, owner)).resolves.toMatchObject({ expiresAt: 301001 });
    s.controller.shutdown();
  });
  it('tightens the deadline when the native prompt shortens its lifetime before approval', async () => {
    const s = setup();
    s.deps.worker.request.mockResolvedValueOnce({ ...s.view, state: 'starting', expiresAt: 301000 });
    await s.controller.start(native, owner);
    await expect(s.controller.read(handle, owner)).resolves.toEqual(s.view);
    await s.controller.fill(fill, owner);
    expect(s.requests.get('approval')!.expiresAt).toBe(61000);
    await vi.advanceTimersByTimeAsync(60000);
    expect(s.requests.get('approval')!.status).toBe('expired');
    s.controller.shutdown();
  });
  it('refuses expiry changes after browser approval binding', async () => {
    const s = setup(); await s.controller.start(native, owner); await s.controller.fill(fill, owner);
    s.deps.worker.request.mockResolvedValueOnce({ ...s.view, expiresAt: 60000 });
    await expect(s.controller.read(handle, owner)).rejects.toEqual(refused);
    expect(s.requests.get('approval')!.status).toBe('expired'); s.controller.shutdown();
  });
  it.each(['object', 'restartEpoch', 'adapterGeneration'] as const)('rejects stale owner %s on cancel and retained reads', async key => {
    const s = setup(); await s.controller.start(native, owner);
    const original = { ...s.snapshot };
    Object.assign(s.snapshot, { [key]: key === 'object' ? {} : 2 });
    await expect(s.controller.cancel(handle, owner)).rejects.toEqual(refused);
    expect(s.deps.worker.request).toHaveBeenCalledOnce();
    Object.assign(s.snapshot, original); await s.controller.cancel(handle, owner);
    Object.assign(s.snapshot, { [key]: key === 'object' ? {} : 2 });
    await expect(s.controller.read(handle, owner)).rejects.toEqual(refused);
    s.controller.shutdown();
  });
  it('releases capacity after starts fail without handles', async () => {
    const s = setup();
    for (let i = 0; i < 64; i++) {
      s.deps.worker.request.mockRejectedValueOnce(refused);
      await expect(s.controller.start(native, owner)).rejects.toEqual(refused);
    }
    await expect(s.controller.start(native, owner)).resolves.toEqual(s.view);
    s.controller.shutdown();
  });
  it('requires exact approval before private transfer, then submits only once', async () => {
    const s = setup(); await s.controller.start(native, owner);
    expect(await s.controller.fill(fill, owner)).toMatchObject({ status: 'requires_approval', requestId: 'approval' });
    expect(await s.controller.fill(fill, owner)).toMatchObject({ status: 'requires_approval' });
    expect(s.deps.approvals.createRequest).toHaveBeenCalledOnce();
    expect(s.commands).toEqual(['codex_device_context']);
    s.requests.get('approval')!.status = 'approved';
    const result = await s.controller.fill(fill, owner);
    expect(result).toMatchObject({ status: 'submitted', operation: { state: 'awaiting_login' } });
    expect(JSON.stringify(result)).not.toContain('TESTCODEX');
    expect(s.commands).toEqual(['codex_device_context', 'codex_device_attest', 'codex_device_fill', 'codex_device_submit']);
    await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
    s.controller.shutdown();
  });
  it.each(['denied', 'expired'] as const)('never renews %s approval', async status => {
    const s = setup(); await s.controller.start(native, owner); await s.controller.fill(fill, owner);
    s.requests.get('approval')!.status = status;
    await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
    await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
    expect(s.deps.approvals.createRequest).toHaveBeenCalledOnce(); s.controller.shutdown();
  });
  it('refuses another owner without cancelling the actual owner', async () => {
    const s = setup(); await s.controller.start(native, owner);
    await expect(s.controller.cancel(handle, { ...owner, generation: 'old' })).rejects.toEqual(refused);
    expect(await s.controller.read(handle, owner)).toEqual(s.view); s.controller.shutdown();
  });
  it.each(['expectedIdentity', 'nodeId', 'profileId'] as const)('refuses wrong native %s without exposing response', async key => {
    const s = setup(); s.deps.worker.request.mockResolvedValueOnce({ ...s.view, [key]: 'wrong@example.test' });
    await expect(s.controller.start(native, owner)).rejects.toEqual(refused);
    expect(s.deps.worker.request).toHaveBeenCalledOnce(); s.controller.shutdown();
  });
  it('cancels context in flight and prevents late approval creation', async () => {
    const s = setup(); await s.controller.start(native, owner);
    s.deps.commands.sendCommand.mockImplementationOnce(() => new Promise(() => undefined));
    const pending = s.controller.fill(fill, owner); const rejected = expect(pending).rejects.toEqual(refused);
    await Promise.resolve(); await s.controller.cancel(handle, owner); await rejected;
    expect(s.deps.approvals.createRequest).not.toHaveBeenCalled(); s.controller.shutdown();
  });
  it('refuses owner replacement and expiry', async () => {
    const s = setup(); await s.controller.start(native, owner);
    s.snapshot.restartEpoch++;
    await expect(s.controller.read(handle, owner)).rejects.toEqual(refused);
    s.controller.shutdown();
    const t = setup(); await t.controller.start(native, owner); await vi.advanceTimersByTimeAsync(60000);
    await expect(t.controller.fill(fill, owner)).rejects.toEqual(refused); t.controller.shutdown();
  });
  it('locks concurrent fills before target resolution', async () => {
    const s = setup(); await s.controller.start(native, owner);
    const first = s.controller.fill(fill, owner);
    await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
    await first;
    expect(s.deps.approvals.createRequest).toHaveBeenCalledOnce(); s.controller.shutdown();
  });
  it('reserves a native profile before its start response and cancels a late response after shutdown', async () => {
    const s = setup(); let complete!: (value: unknown) => void;
    s.deps.worker.request.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const first = s.controller.start(native, owner); const rejected = expect(first).rejects.toEqual(refused);
    await expect(s.controller.start(native, owner)).rejects.toEqual(refused);
    s.controller.shutdown(); await rejected;
    complete(s.view); await Promise.resolve();
    expect(s.deps.worker.request.mock.calls.map(call => call[1])).toEqual(['provider.codexDevice.start', 'provider.codexDevice.cancel']);
  });
  it('refuses modified approved metadata instead of creating a replacement approval', async () => {
    const s = setup(); await s.controller.start(native, owner); await s.controller.fill(fill, owner);
    s.requests.get('approval')!.status = 'approved';
    s.requests.get('approval')!.deviceLogin = { ...s.requests.get('approval')!.deviceLogin!, expectedIdentity: 'other@example.test' };
    await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
    expect(s.commands).not.toContain('codex_device_attest');
    expect(s.deps.approvals.createRequest).toHaveBeenCalledOnce(); s.controller.shutdown();
  });
  it('refuses owner change during attestation before native release', async () => {
    const s = setup(); await s.controller.start(native, owner); await s.controller.fill(fill, owner);
    s.requests.get('approval')!.status = 'approved';
    s.deps.commands.sendCommand.mockImplementationOnce(async () => {
      s.snapshot.adapterGeneration++; return { completed: true, deviceDocumentId: documentId };
    });
    await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
    expect(s.deps.worker.request.mock.calls.some(call => call[1].endsWith('.handoff'))).toBe(false); s.controller.shutdown();
  });
  it('invalidates approval on either node disconnect', async () => {
    const s = setup(); await s.controller.start(native, owner); await s.controller.fill(fill, owner);
    s.controller.invalidateNode('browser');
    expect(s.requests.get('approval')!.status).toBe('expired');
    await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused); s.controller.shutdown();
  });
  async function submitted() {
    const s = setup(); await s.controller.start(native, owner); await s.controller.fill(fill, owner);
    s.requests.get('approval')!.status = 'approved';
    await expect(s.controller.fill(fill, owner)).resolves.toMatchObject({ status: 'submitted' });
    return s;
  }
  it('keeps the native login alive when the tab or browser worker is lost after a verified submit', async () => {
    const s = await submitted();
    s.live.tab = false; s.live.browser = false;
    s.controller.invalidateNode('browser');
    const calls = s.deps.worker.request.mock.calls.length;
    await expect(s.controller.read(handle, owner)).resolves.toMatchObject({ handle });
    expect(s.deps.worker.request.mock.calls.slice(calls).map(call => call[1])).toEqual([expect.stringMatching(/read$/)]);
    s.controller.shutdown();
  });
  it('still refuses to read before submit once the tab is lost', async () => {
    const s = setup(); await s.controller.start(native, owner); await s.controller.fill(fill, owner);
    s.live.tab = false;
    await expect(s.controller.read(handle, owner)).rejects.toEqual(refused);
    s.controller.shutdown();
  });
  it('still stops a submitted login when the native connection is lost', async () => {
    const s = setup(); const nativeLease = vi.fn(() => true);
    s.deps.captureConfidentialConnection.mockReturnValueOnce(nativeLease);
    await s.controller.start(native, owner); await s.controller.fill(fill, owner);
    s.requests.get('approval')!.status = 'approved';
    await s.controller.fill(fill, owner);
    nativeLease.mockReturnValue(false);
    await expect(s.controller.read(handle, owner)).rejects.toEqual(refused);
    s.controller.shutdown();
  });
  it('still stops a submitted login when the owner changes or the deadline passes', async () => {
    const s = await submitted();
    s.snapshot.restartEpoch = 2;
    await expect(s.controller.read(handle, owner)).rejects.toEqual(refused);
    s.snapshot.restartEpoch = 1;
    const t = await submitted();
    await vi.advanceTimersByTimeAsync(61000);
    await expect(t.controller.read(handle, owner)).rejects.toEqual(refused);
    s.controller.shutdown(); t.controller.shutdown();
  });
  it('returns only a fixed error for private worker exceptions', async () => {
    const s = setup(); s.deps.worker.request.mockRejectedValueOnce(new Error('TESTCODEX'));
    await expect(s.controller.start(native, owner)).rejects.toEqual(refused); s.controller.shutdown();
  });

  it('aborts private delivery during fill and never submits after cancellation', async () => {
    const s = setup(); await s.controller.start(native, owner); await s.controller.fill(fill, owner);
    s.requests.get('approval')!.status = 'approved';
    const original = s.deps.commands.sendCommand.getMockImplementation()!;
    let entered!: () => void;
    const filling = new Promise<void>(resolve => { entered = resolve; });
    s.deps.commands.sendCommand.mockImplementation(request => {
      if (request.command === 'codex_device_fill') { entered(); return new Promise(() => undefined); }
      return original(request);
    });
    const pending = s.controller.fill(fill, owner); const rejected = expect(pending).rejects.toEqual(refused);
    await filling; await s.controller.cancel(handle, owner); await rejected;
    expect(s.commands).not.toContain('codex_device_submit');
    expect(s.requests.get('approval')!.status).toBe('expired'); s.controller.shutdown();
  });
  it('refuses loss of the captured native connection rather than acquiring a new lease', async () => {
    const s = setup(); const nativeLease = vi.fn(() => true);
    s.deps.captureConfidentialConnection.mockReturnValueOnce(nativeLease);
    await s.controller.start(native, owner); nativeLease.mockReturnValue(false);
    await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
    expect(s.commands).toEqual([]); s.controller.shutdown();
  });
  describe('standing sign-in approval', () => {
    const uses = (s: ReturnType<typeof setup>) => s.signInUses.record.mock.calls.map(call => call[0]);
    it('approves the exact operation by itself, records the use and still submits only once', async () => {
      const s = setup(); s.standing.granted = true; await s.controller.start(native, owner);
      const result = await s.controller.fill(fill, owner);
      expect(result).toMatchObject({ status: 'submitted', operation: { state: 'awaiting_login' } });
      expect(JSON.stringify(result)).not.toContain('TESTCODEX');
      expect(s.deps.approvals.resolveDeviceLoginRequest).toHaveBeenCalledWith('approval', s.requests.get('approval')!.deviceLogin, 'approved');
      expect(s.commands).toEqual(['codex_device_context', 'codex_device_attest', 'codex_device_fill', 'codex_device_submit']);
      expect(uses(s)).toEqual([{ tool: 'codex', profileId: 'fresh-profile', computer: 'Native', browserComputer: 'Browser', route: 'B',
        startedBy: { kind: 'session', id: 'test-owner' }, outcome: 'approved' }]);
      await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
      s.controller.shutdown();
    });
    it('shows the visible approval when the account has no standing approval', async () => {
      const s = setup(); await s.controller.start(native, owner);
      expect(await s.controller.fill(fill, owner)).toMatchObject({ status: 'requires_approval' });
      expect(s.deps.approvals.resolveDeviceLoginRequest).not.toHaveBeenCalled();
      expect(uses(s)).toEqual([]); s.controller.shutdown();
    });
    it('never overrides a denial', async () => {
      const s = setup(); await s.controller.start(native, owner); await s.controller.fill(fill, owner);
      s.requests.get('approval')!.status = 'denied'; s.standing.granted = true;
      await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
      expect(s.commands).not.toContain('codex_device_attest'); expect(uses(s).some(use => use.outcome === 'approved')).toBe(false);
      s.controller.shutdown();
    });
    it('refuses and leaves nothing approved when the use cannot be recorded', async () => {
      const s = setup(); s.standing.granted = true; s.signInUses.record.mockImplementationOnce(() => { throw new Error('disk full'); });
      await s.controller.start(native, owner);
      await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
      expect(s.requests.get('approval')!.status).toBe('expired');
      expect(s.deps.worker.request.mock.calls.some(call => call[1].endsWith('.handoff'))).toBe(false);
      expect(s.commands).not.toContain('codex_device_fill'); s.controller.shutdown();
    });
    it('writes no record of reliance when someone else decided the approval first', async () => {
      const s = setup(); s.standing.granted = true; await s.controller.start(native, owner);
      s.deps.approvals.resolveDeviceLoginRequest.mockReturnValueOnce(null);
      await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
      expect(uses(s)).toEqual([]); s.controller.shutdown();
    });
    it('stops before the code is released when the approval is withdrawn mid-operation', async () => {
      const s = setup(); s.standing.granted = true; await s.controller.start(native, owner);
      s.deps.commands.sendCommand.mockImplementation(async request => {
        request.beforeDelivery?.();
        if (request.command === 'codex_device_context') return { documentId, extensionInstanceId: 'test-install', extensionGeneration: '100', identityMatches: true };
        if (request.command === 'codex_device_attest') { s.standing.granted = false; return { completed: true, deviceDocumentId: documentId }; }
        return { completed: true };
      });
      await expect(s.controller.fill(fill, owner)).rejects.toEqual(refused);
      expect(s.deps.worker.request.mock.calls.some(call => call[1].endsWith('.handoff'))).toBe(false);
      expect(uses(s).map(use => use.outcome)).toEqual(['approved', 'failed']);
      s.controller.shutdown();
    });
    it('records a failed outcome once, with a code and no text from the tool', async () => {
      const s = setup(); s.standing.granted = true; await s.controller.start(native, owner); await s.controller.fill(fill, owner);
      await s.controller.cancel(handle, owner); await s.controller.cancel(handle, owner);
      expect(uses(s).filter(use => use.outcome === 'failed')).toEqual([expect.objectContaining({ reason: 'login_cancelled' })]);
      expect(JSON.stringify(uses(s))).not.toContain('TESTCODEX'); s.controller.shutdown();
    });
    it('records success once the native login is verified', async () => {
      const s = setup(); s.standing.granted = true; await s.controller.start(native, owner); await s.controller.fill(fill, owner);
      s.deps.worker.request.mockResolvedValueOnce({ ...s.view, state: 'authenticated' });
      await s.controller.read(handle, owner);
      expect(uses(s).map(use => use.outcome)).toEqual(['approved', 'succeeded']); s.controller.shutdown();
    });
  });
});
