import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserGatewayRpcServer } from './browser-gateway-rpc-server';
import { BrowserExtensionCommandStore } from './browser-extension-command-store';
import { currentBrowserSessionOwner, withBrowserSession } from './browser-session-context';
import * as unattendedServices from './browser-unattended-services';
import { InMemoryLoginRecipeStore, LoginFingerprintStore } from './browser-login-recipe-store';
import { BrowserEscalationService } from './browser-escalation-store';

const userData = mkdtempSync(join(tmpdir(), 'aio-session-owner-'));
const otherUserData = mkdtempSync(join(tmpdir(), 'aio-session-owner-other-'));
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
  rmSync(otherUserData, { recursive: true, force: true });
});

describe('authenticated browser session command ownership', () => {
  afterEach(() => vi.restoreAllMocks());

  it('preserves tab ownership when the Harness process starts again or the computer is renamed', async () => {
    const before = withBrowserSession(userData, 'SESSION_A_PLACEHOLDER', currentBrowserSessionOwner);
    vi.resetModules();
    // A Mac that changes network can change its name; that must not change who owns a tab.
    vi.doMock('node:os', async (original) => ({ ...await original<typeof import('node:os')>(), hostname: () => 'RENAMED_HOST_PLACEHOLDER' }));
    try {
      const fresh = await import('./browser-session-context');
      expect(fresh.withBrowserSession(userData, 'SESSION_A_PLACEHOLDER', fresh.currentBrowserSessionOwner)).toBe(before);
      expect(fresh.withBrowserSession(otherUserData, 'SESSION_A_PLACEHOLDER', fresh.currentBrowserSessionOwner)).not.toBe(before);
    } finally {
      vi.doUnmock('node:os');
    }
  });

  it('keeps one private id per Harness data folder and replaces a damaged one', async () => {
    const file = join(userData, 'browser-gateway', 'session-owner-id');
    withBrowserSession(userData, 'SESSION_A_PLACEHOLDER', currentBrowserSessionOwner);
    expect(readFileSync(file, 'utf8')).toMatch(/^[0-9a-f-]{36}$/);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const before = withBrowserSession(otherUserData, 'SESSION_A_PLACEHOLDER', currentBrowserSessionOwner);
    writeFileSync(join(otherUserData, 'browser-gateway', 'session-owner-id'), '');
    vi.resetModules();
    const fresh = await import('./browser-session-context');
    const after = fresh.withBrowserSession(otherUserData, 'SESSION_A_PLACEHOLDER', fresh.currentBrowserSessionOwner);
    expect(after).not.toBe(before);
    expect(readFileSync(join(otherUserData, 'browser-gateway', 'session-owner-id'), 'utf8')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps async sessions apart and never exposes a caller outside its scope', async () => {
    const owners = await Promise.all(['SESSION_A_PLACEHOLDER', 'SESSION_B_PLACEHOLDER'].map(instanceId =>
      withBrowserSession(userData, instanceId, async () => {
        await Promise.resolve();
        return currentBrowserSessionOwner();
      })));
    expect(owners[0]).toBeTruthy();
    expect(owners[0]).not.toEqual(owners[1]);
    expect(withBrowserSession(userData, 'SESSION_A_PLACEHOLDER', currentBrowserSessionOwner)).toBe(owners[0]);
    expect(currentBrowserSessionOwner()).toBeUndefined();
  });

  it('stamps the authenticated RPC owner onto commands instead of accepting a tool-supplied one', async () => {
    const store = new BrowserExtensionCommandStore();
    const snapshot = vi.fn().mockImplementation(async () => store.sendCommand({
      command: 'snapshot', target: { tabId: 7 },
    }));
    const server = new BrowserGatewayRpcServer({
      service: { snapshot }, extensionCommandStore: store, userDataPath: userData,
      isKnownLocalInstance: () => true, registerCleanup: vi.fn(),
      routeBrowserRequest: (_method, payload) => payload,
    });
    const request = (payload: Record<string, unknown>) => server.handleRequest({
      method: 'browser.snapshot', params: { instanceId: 'SESSION_A_PLACEHOLDER', payload },
    });
    const pending = request({ profileId: 'PROFILE_PLACEHOLDER', targetId: 'TARGET_PLACEHOLDER' });
    const command = await store.pollCommand({ timeoutMs: 0, allowSessionClaims: true });
    expect(command?.sessionOwner).toBe(withBrowserSession(userData, 'SESSION_A_PLACEHOLDER', currentBrowserSessionOwner));
    store.resolveCommand({ commandId: command!.id, ok: true, result: { done: true } });
    await pending;
    const forged = request({
      profileId: 'PROFILE_PLACEHOLDER', targetId: 'TARGET_PLACEHOLDER', sessionOwner: 'FORGED_OWNER_PLACEHOLDER',
    });
    const second = await store.pollCommand({ timeoutMs: 0, allowSessionClaims: true });
    expect(second?.sessionOwner).toBe(command?.sessionOwner);
    expect(second?.sessionOwner).not.toBe('FORGED_OWNER_PLACEHOLDER');
    store.resolveCommand({ commandId: second!.id, ok: true, result: { done: true } });
    await forged;
    expect(snapshot.mock.calls[1]?.[0]).not.toHaveProperty('sessionOwner');
  });

  it.each(['browser.check_session', 'browser.remember_login_fingerprint'])(
    'stamps commands from %s with the authenticated caller across async service work',
    async method => {
      vi.spyOn(unattendedServices, 'getBrowserLoginRecipeStore')
        .mockReturnValue(new LoginFingerprintStore(new InMemoryLoginRecipeStore()));
      vi.spyOn(unattendedServices, 'getBrowserEscalationService')
        .mockReturnValue(new BrowserEscalationService());
      const store = new BrowserExtensionCommandStore();
      const snapshot = vi.fn().mockImplementation(async () => {
        await Promise.resolve();
        return store.sendCommand({ command: 'snapshot', target: { tabId: 7 } });
      });
      const server = new BrowserGatewayRpcServer({
        service: { snapshot, queryElements: vi.fn(), navigate: vi.fn(), fillCredential: vi.fn(), click: vi.fn(), waitFor: vi.fn() },
        extensionCommandStore: store, userDataPath: userData,
        isKnownLocalInstance: () => true, registerCleanup: vi.fn(),
        routeBrowserRequest: (_method, payload) => payload,
      });
      const owners: (string | undefined)[] = [];
      for (const instanceId of ['SESSION_A_PLACEHOLDER', 'SESSION_B_PLACEHOLDER']) {
        const pending = server.handleRequest({
          method,
          params: {
            instanceId,
            payload: {
              profileId: 'PROFILE_PLACEHOLDER', targetId: 'TARGET_PLACEHOLDER',
              ...(method === 'browser.remember_login_fingerprint' ? {
                origin: 'https://example.test', loginUrl: 'https://example.test/login', loggedInMarkers: ['Log out'],
              } : {}),
            },
          },
        });
        const completed = method === 'browser.check_session'
          ? expect(pending).resolves.toMatchObject({ state: 'unknown', reason: 'snapshot_unavailable' })
          : expect(pending).rejects.toThrow('Cannot record login markers');
        const command = await store.pollCommand({ timeoutMs: 1_000, allowSessionClaims: true });
        store.resolveCommand({
          commandId: command!.id, ok: true,
          result: { decision: 'denied', outcome: 'not_run', auditId: 'AUDIT_PLACEHOLDER' },
        });
        await completed;
        expect(command?.sessionOwner).toBe(withBrowserSession(userData, instanceId, currentBrowserSessionOwner));
        owners.push(command?.sessionOwner);
      }
      expect(owners[0]).not.toBe(owners[1]);
      expect(currentBrowserSessionOwner()).toBeUndefined();
    },
  );
});
