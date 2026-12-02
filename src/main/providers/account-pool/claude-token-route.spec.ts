import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';
const state = vi.hoisted(() => ({
  profiles: [] as { id: string; claudeToken?: { mintedAt: number; expiresAt: number; switchedOver: boolean } }[],
  items: new Map<string, { secret: string; fields: Record<string, string> }>(),
  reads: 0,
  cleanups: [] as (() => void)[],
  registered: [] as { route: string; tools: string[]; executor: unknown }[],
}));

vi.mock('../../browser-gateway/browser-unattended-services', () => ({
  getBrowserCredentialVault: () => ({
    providerSecrets: {
      read: async (name: string) => { state.reads += 1; return state.items.get(name) ?? null; },
      save: async () => undefined,
    },
  }),
}));
vi.mock('../../browser-gateway/browser-gateway-service', () => ({ getBrowserGatewayService: () => ({}) }));
vi.mock('../../browser-gateway/browser-extension-tab-store', () => ({ getBrowserExtensionTabStore: () => ({ getTab: () => null }) }));
vi.mock('../../notifications/notification-service', () => ({ getNotificationService: () => ({ notify: () => ({ delivery: 'shown' }), resolve: vi.fn() }) }));
vi.mock('../../storage/low-disk-space-watcher', () => ({ wasNotificationShown: () => true }));
vi.mock('./provider-account-store', () => ({
  getProviderAccountStore: () => ({
    getProfile: (_provider: string, id: string) => state.profiles.find((profile) => profile.id === id) ?? null,
    listProfiles: () => state.profiles,
    recordClaudeToken: vi.fn(),
  }),
}));
vi.mock('./provider-sign-in-audit', () => ({ getProviderSignInAudit: () => ({ record: vi.fn() }) }));
vi.mock('./provider-sign-in-repair', () => ({
  SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND: 'sign-in-needs-you',
  getProviderSignInRepair: () => ({ registerExecutor: (route: string, tools: string[], executor: unknown) => { state.registered.push({ route, tools, executor }); } }),
}));
vi.mock('../../util/cleanup-registry', () => ({ registerCleanup: (cleanup: () => void) => { state.cleanups.push(cleanup); } }));

import { resolveClaudeOneYearToken, setClaudeTokenSource } from './claude-token-source';
import { nodeSignInState } from '../../remote-node/node-eligibility';
import { initializeClaudeTokenRoute } from './claude-token-route';

const NOW = Date.now();
const record = (switchedOver: boolean, over: Partial<{ mintedAt: number; expiresAt: number }> = {}) =>
  ({ mintedAt: NOW - 1000, expiresAt: NOW + 300 * 86_400_000, switchedOver, ...over });

function start() {
  initializeClaudeTokenRoute({
    registry: { getNode: () => undefined, getHealthyNodes: () => [] } as never,
    connection: { captureConfidentialConnection: () => null, sendRpc: vi.fn() } as never,
    mints: {} as never,
  });
}

beforeEach(() => {
  state.profiles = [{ id: 'max-a-1a2b', claudeToken: record(true) }];
  state.items = new Map([['aio/claude-token/max-a-1a2b', { secret: TOKEN, fields: { mintedAt: String(NOW - 1000) } }]]);
  state.reads = 0;
  state.registered = [];
});
afterEach(() => { state.cleanups.splice(0).forEach((cleanup) => cleanup()); setClaudeTokenSource(null); });

describe('Claude one-year token route wiring', () => {
  it('gives a session the token of a switched-over account, reading the vault once for a few minutes', async () => {
    start();
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBe(TOKEN);
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBe(TOKEN);
    expect(state.reads).toBe(1);
  });

  it('gives nothing once the account is switched off or its token has ended, and asks the vault again after a re-mint', async () => {
    start();
    await resolveClaudeOneYearToken('max-a-1a2b');
    state.profiles[0]!.claudeToken = record(false);
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBeNull();
    state.profiles[0]!.claudeToken = record(true, { expiresAt: NOW - 1 });
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBeNull();
    state.profiles[0]!.claudeToken = record(true, { mintedAt: NOW });
    state.items.set('aio/claude-token/max-a-1a2b', { secret: TOKEN, fields: { mintedAt: String(NOW) } });
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBe(TOKEN);
    expect(state.reads).toBe(2);
  });

  it('gives nothing when the vault has no token for the account', async () => {
    state.items.clear();
    start();
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBeNull();
  });

  it('counts a switched-over account as signed in on a computer that can hold the token', () => {
    start();
    expect(nodeSignInState({ claudeToken: 1, signIns: [] }, 'claude', 'max-a-1a2b')).toBe('signed-in');
    expect(nodeSignInState({ signIns: [] }, 'claude', 'max-a-1a2b')).toBe('signed-out');
  });

  it('registers the Route A executor with the repair loop', () => {
    start();
    expect(state.registered).toEqual([{ route: 'A', tools: ['claude'], executor: expect.objectContaining({ run: expect.any(Function) }) }]);
  });

  it('removes everything it installed when the app shuts down', async () => {
    start();
    state.cleanups.splice(0).forEach((cleanup) => cleanup());
    expect(await resolveClaudeOneYearToken('max-a-1a2b')).toBeNull();
    expect(nodeSignInState({ claudeToken: 1, signIns: [] }, 'claude', 'max-a-1a2b')).toBe('signed-out');
  });
});
