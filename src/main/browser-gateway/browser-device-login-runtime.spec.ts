import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserApprovalRequest } from '@contracts/types/browser';
import type { ProviderAccountProfile } from '../../shared/types/provider-account.types';
import type { BrowserApprovalRequestInput } from './browser-approval-store';
import { BrowserExtensionContactState } from './browser-extension-contact-state';
import { BrowserExtensionTabStore } from './browser-extension-tab-store';
import { BrowserTargetRegistry } from './browser-target-registry';
import { BrowserOneTimeCodeFillLedger } from './browser-one-time-code-submit';
import { CodexDeviceTransferRegistry } from '../remote-node/codex-device-transfer';
import type { CodexDeviceLoginHandoffParams } from '../remote-node/codex-device-login-rpc';
import type { BrowserExtensionSendCommandRequest } from './browser-extension-command-delivery';
import { mintBrowserDeviceLoginCapability, verifyBrowserDeviceLoginCapability } from './browser-device-login-capability';
import { createBrowserDeviceLoginRuntime, type BrowserDeviceLoginRuntimeOwner } from './browser-device-login-runtime';
import { createRouteBSignInExecutor } from '../providers/account-pool/route-b-sign-in-executor';

const handle = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); });
function setup() {
  vi.useFakeTimers(); vi.setSystemTime(1000);
  let instance: BrowserDeviceLoginRuntimeOwner | undefined = { restartEpoch: 1, adapterGeneration: 1,
    status: 'busy', executionLocation: { type: 'local' } };
  let pending = false;
  const instances = Object.assign(new EventEmitter(), { getInstance: () => instance, hasRuntimeInstance: () => !!instance || pending });
  const node = { id: 'native', name: 'Native', status: 'connected' as const, capabilities: { codexDeviceLogin: 1 as const } };
  const browser = { ...node, id: 'browser', name: 'Browser' };
  const nodes = Object.assign(new EventEmitter(), { getNode: (id: string) => id === 'native' ? node : id === 'browser' ? browser : undefined });
  const profile: ProviderAccountProfile = { id: 'test-profile', provider: 'codex', label: 'Test', enabled: true,
    isLegacy: false, automationPolicy: 'allow-routed', expectedIdentity: 'account@example.test', expectedAccountKey: null,
    planLabel: null, priority: 0, createdAt: 1, updatedAt: 1 };
  const settings = { browserAllowSharedTabCredentialFill: true, browserSecretObservationProtectionEnabled: true };
  const contacts = new BrowserExtensionContactState();
  contacts.markExtensionContact('browser');
  contacts.markExtensionRuntime('browser', { extensionInstanceId: 'test-install', extensionStartedAt: 100, extensionVersion: '0.2.61' });
  const targets = new BrowserTargetRegistry();
  const tabs = new BrowserExtensionTabStore({ targetRegistry: targets, reliabilityEvents: { record: vi.fn() } });
  const tab = tabs.attachTab({ tabId: 1, windowId: 2, url: 'https://auth.openai.com/codex/device' }, { nodeId: 'browser', extensionInstanceId: 'test-install' });
  const requests = new Map<string, BrowserApprovalRequest>();
  const approvals = { createRequest: vi.fn((input: BrowserApprovalRequestInput) => {
    const value: BrowserApprovalRequest = { ...input, id: 'approval', requestId: 'approval', status: 'pending', createdAt: Date.now() };
    requests.set('approval', value); return value;
  }), findDeviceLoginRequest: vi.fn(() => requests.get('approval') ?? null),
  invalidateDeviceLoginRequests: vi.fn(() => { for (const request of requests.values()) request.status = 'expired'; }),
  resolveDeviceLoginRequest: vi.fn((requestId: string, _metadata: unknown, decision: 'approved' | 'denied') => {
      const request = requests.get(requestId);
      if (!request || request.status !== 'pending') return null;
      request.status = decision; return request;
    }), };
  const commands = { sendCommand: vi.fn(async (request: BrowserExtensionSendCommandRequest): Promise<unknown> => {
    request.beforeDelivery?.();
    if (request.command === 'codex_device_context') return { documentId, identityMatches: true, extensionInstanceId: 'test-install', extensionGeneration: '100' };
    if (request.command === 'codex_device_attest') return { completed: true, deviceDocumentId: documentId };
    if (request.command === 'codex_device_cancel') return { completed: true };
    return { completed: true, observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin' };
  }), cancelCommand: vi.fn(() => true) };
  const transfers = new CodexDeviceTransferRegistry();
  const view = { handle, nodeId: 'native', profileId: profile.id, provider: 'codex', expectedIdentity: profile.expectedIdentity,
    expiresAt: 61000, state: 'awaiting_handoff' };
  let confidential = true;
  const connection = { captureConfidentialConnection: vi.fn(() => confidential ? () => confidential : null),
    sendRpc: vi.fn(async (_node: string, method: string, params?: unknown) => {
      if (method.endsWith('.handoff')) {
        const handoff = params as CodexDeviceLoginHandoffParams;
        await transfers.receive('native', { ...handoff, expiresAt: view.expiresAt, code: 'TESTCODEX' }, () => true);
        return { ...view, state: 'awaiting_login' };
      }
      return { ...view };
    }) };
  const ledger = new BrowserOneTimeCodeFillLedger();
  const signInUses = { record: vi.fn() };
  const runtime = createBrowserDeviceLoginRuntime({ instances, nodes, connection, transfers, profiles: { getProfile: () => profile }, copilotProfiles: { listProfiles: () => [] },
    settings: () => settings, tabs, targets, contacts, commands, approvals, ledger, signInUses });
  stops.push(runtime.stop);
  const token = mintBrowserDeviceLoginCapability('owner')!;
  const owner = { sessionId: 'owner', generation: verifyBrowserDeviceLoginCapability('owner', token)! };
  const start = () => runtime.controller.start({ nodeId: 'native', profileId: profile.id }, owner);
  const fill = () => runtime.controller.fill({ loginHandle: handle, profileId: tab.profileId, targetId: tab.targetId }, owner);
  return { runtime, instances, nodes, profile, settings, tabs, targets, tab, contacts, commands, approvals, requests, connection, ledger, signInUses,
    owner, token, start, fill, setInstance: (next: BrowserDeviceLoginRuntimeOwner | undefined) => { instance = next; },
    instance: instance!, setPending: () => { pending = true; instance = undefined; }, loseTls: () => { confidential = false; } };
}
describe('device login runtime composition', () => {
  it('uses service scope, trusted account identity, exact transfer registry and mandatory approval', async () => {
    const s = setup(); await s.start();
    expect(s.connection.sendRpc).toHaveBeenCalledWith('native', 'provider.codexDevice.start',
      { provider: 'codex', profileId: s.profile.id, owner: s.owner }, 300000, 'service');
    expect(await s.fill()).toMatchObject({ status: 'requires_approval' });
    expect(s.requests.get('approval')?.deviceLogin?.expectedIdentity).toBe(s.profile.expectedIdentity);
    expect(s.commands.sendCommand.mock.calls.map(([request]) => request.command)).toEqual(['codex_device_context']);
    s.requests.get('approval')!.status = 'approved';
    expect(await s.fill()).toMatchObject({ status: 'submitted' });
    expect(s.commands.sendCommand.mock.calls.map(([request]) => request.command)).toContain('codex_device_submit');
  });
  it('approves by the account\'s standing sign-in approval, read live, and records the use', async () => {
    const s = setup(); s.profile.signInApprovedAt = 1; await s.start();
    expect(await s.fill()).toMatchObject({ status: 'submitted' });
    expect(s.signInUses.record).toHaveBeenCalledWith(expect.objectContaining({ tool: 'codex', profileId: s.profile.id, route: 'B', outcome: 'approved' }));
  });
  it('stops a standing-approved sign-in before release when the approval is withdrawn', async () => {
    const s = setup(); s.profile.signInApprovedAt = 1; await s.start();
    const original = s.commands.sendCommand.getMockImplementation()!;
    s.commands.sendCommand.mockImplementation(async request => {
      if (request.command === 'codex_device_attest') delete s.profile.signInApprovedAt;
      return original(request);
    });
    await expect(s.fill()).rejects.toThrow('device_login_request_refused');
    expect(s.connection.sendRpc.mock.calls.some(([, method]) => method.endsWith('.handoff'))).toBe(false);
  });
  it.each(['disabled', 'legacy', 'manual', 'identity'] as const)('refuses untrusted native account policy: %s', async kind => {
    const s = setup();
    if (kind === 'disabled') s.profile.enabled = false;
    if (kind === 'legacy') s.profile.isLegacy = true;
    if (kind === 'manual') s.profile.automationPolicy = 'manual-only';
    if (kind === 'identity') s.profile.expectedIdentity = null;
    await expect(s.start()).rejects.toThrow('device_login_request_refused');
    expect(s.connection.sendRpc).not.toHaveBeenCalled();
  });
  it.each(['optout', 'protection', 'suspended', 'closed', 'origin', 'runtime', 'tls'] as const)('refuses invalid browser authority: %s', async kind => {
    const s = setup(); await s.start();
    if (kind === 'optout') s.settings.browserAllowSharedTabCredentialFill = false;
    if (kind === 'protection') s.settings.browserSecretObservationProtectionEnabled = false;
    if (kind === 'suspended') s.tabs.suspendNode('browser');
    if (kind === 'closed') s.targets.markClosed(s.tab.targetId);
    if (kind === 'origin') s.tabs.attachTab({ tabId: 1, windowId: 2, url: 'https://example.test/' }, { nodeId: 'browser', extensionInstanceId: 'test-install' });
    if (kind === 'runtime') s.contacts.markExtensionDisconnect('browser', 'test');
    if (kind === 'tls') s.loseTls();
    await expect(s.fill()).rejects.toThrow('device_login_request_refused');
    expect(s.commands.sendCommand).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'identity'] as const)('rechecks trusted native policy after approval: %s', async kind => {
    const s = setup(); await s.start(); await s.fill();
    s.requests.get('approval')!.status = 'approved';
    if (kind === 'disabled') s.profile.enabled = false;
    else s.profile.expectedIdentity = 'replacement@example.test';
    await expect(s.fill()).rejects.toThrow('device_login_request_refused');
    expect(s.connection.sendRpc.mock.calls.some(([, method]) => method.endsWith('.handoff'))).toBe(false);
    expect(s.commands.sendCommand.mock.calls.map(([request]) => request.command)).not.toContain('codex_device_fill');
  });
  it.each(['status', 'replacement'] as const)('refuses superseded owners identified by %s', async kind => {
    const s = setup();
    if (kind === 'status') s.instance.status = 'superseded';
    else Object.assign(s.instance, { supersededBy: 'replacement-instance' });
    await expect(s.start()).rejects.toThrow('device_login_request_refused');
    expect(s.connection.sendRpc).not.toHaveBeenCalled();
  });
  it('uses the shared ledger to burn ordinary OTP submission when a device code is filled', async () => {
    const s = setup(); await s.start(); await s.fill();
    const ordinary = { instanceId: 'owner', profileId: s.tab.profileId, targetId: s.tab.targetId, origin: s.tab.origin };
    s.ledger.record(ordinary); expect(s.ledger.has(ordinary)).toBe(true);
    s.requests.get('approval')!.status = 'approved'; await s.fill();
    expect(s.ledger.has(ordinary)).toBe(false);
  });
  it('invalidates owner snapshots and denies stale forwarders after respawn', async () => {
    const s = setup(); await s.start(); await s.fill();
    s.instance.adapterGeneration = 2;
    s.instances.emit('instance:state-update', { instanceId: 'owner' });
    expect(s.requests.get('approval')?.status).toBe('expired');
    mintBrowserDeviceLoginCapability('owner');
    expect(verifyBrowserDeviceLoginCapability('owner', s.token)).toBeNull();
    await expect(s.runtime.controller.read(handle, s.owner)).rejects.toThrow('device_login_request_refused');
  });
  it('mints unpublished recovery spawns but refuses operations until published', async () => {
    const s = setup(); s.setPending();
    const token = mintBrowserDeviceLoginCapability('owner'); expect(token).not.toBeNull();
    const owner = { sessionId: 'owner', generation: verifyBrowserDeviceLoginCapability('owner', token)! };
    await expect(s.runtime.controller.start({ nodeId: 'native', profileId: s.profile.id }, owner)).rejects.toThrow();
    s.setInstance(s.instance);
    await expect(s.runtime.controller.start({ nodeId: 'native', profileId: s.profile.id }, owner)).resolves.toMatchObject({ handle });
  });
  it('cleans node/owner operations, listeners and caller capabilities on stop', async () => {
    const s = setup(); await s.start(); await s.fill();
    s.nodes.emit('node:disconnected', { id: 'browser' });
    expect(s.requests.get('approval')?.status).toBe('expired');
    s.instances.emit('instance:removed', 'owner');
    expect(verifyBrowserDeviceLoginCapability('owner', s.token)).toBeNull();
    s.runtime.stop();
    expect(s.instances.eventNames()).toEqual([]); expect(s.nodes.eventNames()).toEqual([]);
    expect(mintBrowserDeviceLoginCapability('owner')).toBeNull();
  });
  describe('the repair loop\'s internal owner', () => {
    it('signs in under the standing approval with no session, and audits it as the repair loop', async () => {
      const s = setup(); s.profile.signInApprovedAt = 1;
      s.setInstance(undefined);
      const held = s.runtime.createInternalOwner('repair-abc')!;
      expect(held.owner.sessionId).toMatch(/^route-b-repair-abc-/);
      await expect(s.runtime.controller.start({ nodeId: 'native', profileId: s.profile.id }, held.owner)).resolves.toMatchObject({ handle });
      expect(await s.runtime.controller.fill({ loginHandle: handle, profileId: s.tab.profileId, targetId: s.tab.targetId }, held.owner))
        .toMatchObject({ status: 'submitted' });
      expect(s.signInUses.record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'approved', startedBy: { kind: 'repair', id: 'repair-abc' } }));
    });
    it('still needs the standing approval: without it the fill waits for a visible decision', async () => {
      const s = setup();
      const held = s.runtime.createInternalOwner('repair-abc')!;
      await s.runtime.controller.start({ nodeId: 'native', profileId: s.profile.id }, held.owner);
      expect(await s.runtime.controller.fill({ loginHandle: handle, profileId: s.tab.profileId, targetId: s.tab.targetId }, held.owner))
        .toMatchObject({ status: 'requires_approval' });
    });
    const permissions = [
      ['standing approval', 'route-b-approval'],
      ['shared-tab sign-in', 'route-b-shared-tab'],
    ] as const;
    const permissionListeners = new Set<() => void>();
    /** Withdraws one, then says so, as saving the setting does. */
    const withdraw = (s: ReturnType<typeof setup>, permission: typeof permissions[number][0]) => {
      if (permission === 'standing approval') delete s.profile.signInApprovedAt;
      else s.settings.browserAllowSharedTabCredentialFill = false;
      const snapshot = [...permissionListeners];
      for (const listener of snapshot) listener();
    };
    const sentMethods = (s: ReturnType<typeof setup>) => s.connection.sendRpc.mock.calls.map(([, method]) => method);
    /** Runs one Route B attempt against the real controller and returns what it sent the worker. */
    async function repairAttempt(s: ReturnType<typeof setup>) {
      // The clock moves only when the executor waits, so a wait that never ends times out instead of spinning.
      let clock = 0;
      const executor = createRouteBSignInExecutor({
        controller: () => s.runtime.controller,
        acquireOwner: id => s.runtime.createInternalOwner(id),
        nodeCanSignIn: () => true,
        sharedTabSignInAllowed: () => s.settings.browserAllowSharedTabCredentialFill,
        hasStandingApproval: () => s.profile.signInApprovedAt !== undefined,
        onPermissionChange: listener => { permissionListeners.add(listener); return () => permissionListeners.delete(listener); },
        listDeviceTabs: () => [{ profileId: s.tab.profileId, targetId: s.tab.targetId }],
        openDevicePage: async () => 'failed',
        now: () => clock,
        sleep: async ms => { clock += ms; },
      });
      const result = await executor.run({ tool: 'codex', profileId: s.profile.id, nodeId: 'native', computerName: 'Native', route: 'B', attemptId: 'repair-abc' });
      return { result, methods: sentMethods(s) };
    }
    it.each(permissions)('asks for the %s withdrawn before the code is released, not for another tab', async (permission, cause) => {
      const s = setup(); s.profile.signInApprovedAt = 1;
      const original = s.commands.sendCommand.getMockImplementation()!;
      s.commands.sendCommand.mockImplementation(async request => {
        if (request.command === 'codex_device_attest') withdraw(s, permission);
        return original(request);
      });
      const { result, methods } = await repairAttempt(s);
      expect(result).toMatchObject({ outcome: 'needs-you', cause });
      expect(methods.filter(method => method.endsWith('.start'))).toHaveLength(1);
      expect(methods.some(method => method.endsWith('.handoff'))).toBe(false);
      expect(methods.some(method => method.endsWith('.cancel'))).toBe(true);
    });
    it.each(permissions)('cancels the worker\'s login when the %s is withdrawn while the worker prepares it', async (permission, cause) => {
      const s = setup(); s.profile.signInApprovedAt = 1;
      const original = s.connection.sendRpc.getMockImplementation()!;
      s.connection.sendRpc.mockImplementation(async (node, method, params) => {
        if (method.endsWith('.read')) withdraw(s, permission);
        return { ...await original(node, method, params), state: 'starting' };
      });
      const { result, methods } = await repairAttempt(s);
      expect(result).toMatchObject({ outcome: 'needs-you', cause });
      expect(methods.filter(method => method.endsWith('.read'))).toHaveLength(1);
      expect(methods.some(method => method.endsWith('.handoff'))).toBe(false);
      expect(methods.some(method => method.endsWith('.cancel'))).toBe(true);
      expect(s.commands.sendCommand).not.toHaveBeenCalled();
    });
    describe.each(['start', 'read', 'handoff'] as const)('while the worker has not answered the %s request', step => {
      it.each(permissions)('cancels the login and asks at once when the %s is withdrawn', async (permission, cause) => {
        const s = setup(); s.profile.signInApprovedAt = 1;
        const original = s.connection.sendRpc.getMockImplementation()!;
        let answer: (() => void) | undefined;
        s.connection.sendRpc.mockImplementation(async (node, method, params) => {
          if (method.endsWith(`.${step}`)) await new Promise<void>(resolve => { answer = resolve; });
          const view = await original(node, method, params);
          return step === 'read' ? { ...view, state: 'starting' } : view;
        });
        const running = repairAttempt(s);
        await vi.waitFor(() => expect(answer).toBeDefined());
        withdraw(s, permission);
        const { result, methods } = await running;
        expect(result).toMatchObject({ outcome: 'needs-you', cause });
        // A login with no handle yet can only be cancelled when the worker names it.
        expect(methods.filter(method => method.endsWith('.cancel'))).toHaveLength(step === 'start' ? 0 : 1);

        answer!();
        await vi.waitFor(() => expect(sentMethods(s).filter(method => method.endsWith('.cancel'))).toHaveLength(1));
        await vi.advanceTimersByTimeAsync(1000);
        expect(sentMethods(s).filter(method => method.endsWith('.start'))).toHaveLength(1);
        const commands = s.commands.sendCommand.mock.calls.map(([request]) => request.command);
        expect(commands).not.toContain('codex_device_fill');
        expect(commands).not.toContain('codex_device_submit');
      });
    });
    it('cancels the native login and its approval on release, and refuses the owner afterwards', async () => {
      const s = setup(); s.profile.signInApprovedAt = 1;
      const held = s.runtime.createInternalOwner('repair-abc')!;
      await s.runtime.controller.start({ nodeId: 'native', profileId: s.profile.id }, held.owner);
      held.release();
      expect(s.connection.sendRpc.mock.calls.some(([, method]) => method.endsWith('.cancel'))).toBe(true);
      await expect(s.runtime.controller.read(handle, held.owner)).rejects.toThrow('device_login_request_refused');
      await expect(s.runtime.controller.start({ nodeId: 'native', profileId: s.profile.id }, held.owner)).rejects.toThrow('device_login_request_refused');
    });
    it('refuses a stale generation, an unknown id and a session capability presented as an internal owner', async () => {
      const s = setup(); const held = s.runtime.createInternalOwner('repair-abc')!;
      const start = (owner: { sessionId: string; generation: string }) => s.runtime.controller.start({ nodeId: 'native', profileId: s.profile.id }, owner);
      await expect(start({ ...held.owner, generation: 'stale' })).rejects.toThrow('device_login_request_refused');
      await expect(start({ sessionId: 'route-b-unknown', generation: held.owner.generation })).rejects.toThrow('device_login_request_refused');
      expect(s.connection.sendRpc).not.toHaveBeenCalled();
      expect(verifyBrowserDeviceLoginCapability(held.owner.sessionId, held.owner.generation)).toBeNull();
    });
    it('is not affected by session events, and is dropped by stop', async () => {
      const s = setup(); const held = s.runtime.createInternalOwner('repair-abc')!;
      await s.runtime.controller.start({ nodeId: 'native', profileId: s.profile.id }, held.owner);
      s.instances.emit('instance:state-update', { instanceId: 'owner' });
      s.instances.emit('instance:removed', 'owner');
      await expect(s.runtime.controller.read(handle, held.owner)).resolves.toMatchObject({ handle });
      s.runtime.stop();
      expect(s.runtime.createInternalOwner('repair-def')).toBeNull();
    });
    it('refuses an attempt id that is not a plain lowercase code', () => {
      const s = setup();
      expect(s.runtime.createInternalOwner('Has Spaces')).toBeNull();
      expect(s.runtime.createInternalOwner('')).toBeNull();
    });
  });
});
