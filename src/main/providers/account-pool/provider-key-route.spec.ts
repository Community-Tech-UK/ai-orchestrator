import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = `github_pat_${'A'.repeat(40)}`;
const state = vi.hoisted(() => ({
  items: new Map<string, { secret: string; fields: Record<string, string> }>(),
  reads: 0,
  cleanups: [] as (() => void)[],
  notices: [] as { title: string; body: string }[],
  rpcs: [] as { nodeId: string; method: string }[],
}));

vi.mock('../../browser-gateway/browser-unattended-services', () => ({
  getBrowserCredentialVault: () => ({
    providerSecrets: {
      read: async (name: string) => { state.reads += 1; return state.items.get(name) ?? null; },
      save: async (name: string, _user: string, secret: string, fields: Record<string, string>) => { state.items.set(name, { secret, fields }); },
    },
  }),
}));
vi.mock('../../notifications/notification-service', () => ({
  getNotificationService: () => ({ notify: (notice: { title: string; body: string }) => { state.notices.push(notice); return { delivery: 'shown' }; }, resolve: vi.fn() }),
}));
vi.mock('../../storage/low-disk-space-watcher', () => ({ wasNotificationShown: () => true }));
vi.mock('../copilot/copilot-account-routing-service', () => ({
  getCopilotAccountRoutingService: () => ({ listProfiles: () => [{ id: 'work-1a2b', label: 'Work', expectedLogin: 'octo-user', host: 'github.com' }] }),
}));
vi.mock('../../util/cleanup-registry', () => ({ registerCleanup: (cleanup: () => void) => { state.cleanups.push(cleanup); } }));
vi.mock('./provider-key-identity', () => ({ probeGithubLogin: async () => ({ outcome: 'login', login: 'octo-user' }) }));
vi.mock('./provider-sign-in-repair', () => ({ SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND: 'sign-in-needs-you' }));

import { resolveProviderKey, setProviderKeySource } from './provider-key-source';
import { handInProviderKeyBeforeSpawn, prepareProviderKeyForSpawn, setProviderKeyHandIn } from './provider-key-hand-in';
import { getProviderKeyService, initializeProviderKeyRoute } from './provider-key-route';

function start(capable = true) {
  initializeProviderKeyRoute({
    registry: { getNode: () => ({ capabilities: capable ? { providerKey: 1 } : {} }) } as never,
    connection: {
      captureConfidentialConnection: () => () => true,
      sendRpc: async (nodeId: string, method: string) => { state.rpcs.push({ nodeId, method }); return { held: true }; },
    } as never,
  });
}

beforeEach(() => {
  state.items = new Map();
  state.reads = 0;
  state.notices = [];
  state.rpcs = [];
});
afterEach(() => { state.cleanups.splice(0).forEach((cleanup) => cleanup()); setProviderKeySource(null); setProviderKeyHandIn(null); });

describe('provider key route wiring', () => {
  it('stores a pasted Copilot key in the vault and gives it to a session started here', async () => {
    start();
    expect(await getProviderKeyService().save('copilot', 'work-1a2b', KEY)).toMatchObject({ ok: true });
    expect(state.items.get('aio/provider-key/copilot/work-1a2b')?.secret).toBe(KEY);
    expect(await resolveProviderKey('copilot', 'work-1a2b')).toBe(KEY);
    expect(await resolveProviderKey('copilot', 'nobody-1a2b')).toBeNull();
  });

  it('hands the key to a worker that holds the policy, and nothing to one that does not', async () => {
    start();
    await getProviderKeyService().save('copilot', 'work-1a2b', KEY);
    expect(await handInProviderKeyBeforeSpawn('pc', 'copilot', 'work-1a2b')).toBe('held');
    expect(state.rpcs).toEqual([{ nodeId: 'pc', method: 'provider.key.handIn' }]);
    state.cleanups.splice(0).forEach((cleanup) => cleanup());
    state.rpcs = [];
    start(false);
    expect(await handInProviderKeyBeforeSpawn('pc', 'copilot', 'work-1a2b')).toBe('unsupported');
    expect(state.rpcs).toEqual([]);
  });

  it('tells James once, naming the key and where, when a session starts with no key saved', async () => {
    start();
    await prepareProviderKeyForSpawn('pc', 'copilot', 'work-1a2b');
    await prepareProviderKeyForSpawn('pc', 'copilot', 'work-1a2b');
    expect(state.notices).toHaveLength(1);
    expect(state.notices[0]!.body).toContain('https://github.com/settings/personal-access-tokens/new');
  });

  it('removes everything it installed when the app shuts down', async () => {
    start();
    await getProviderKeyService().save('copilot', 'work-1a2b', KEY);
    state.cleanups.splice(0).forEach((cleanup) => cleanup());
    expect(await resolveProviderKey('copilot', 'work-1a2b')).toBeNull();
    expect(await handInProviderKeyBeforeSpawn('pc', 'copilot', 'work-1a2b')).toBe('unsupported');
    expect(() => getProviderKeyService()).toThrow();
  });
});
