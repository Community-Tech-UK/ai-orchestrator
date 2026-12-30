import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import type { Instance } from '../../../shared/types/instance.types';
import { defaultProviderAccountPools } from '../../../shared/types/provider-account.types';

const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string; message: string } }>>();

const copied = vi.hoisted(() => [] as string[]);
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<never>) => {
      handlers.set(channel, fn);
    },
  },
  clipboard: { writeText: (text: string) => { copied.push(text); } },
}));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
const bindingState = vi.hoisted(() => ({ state: 'authenticated', observedIdentity: 'b@example.com' as string | undefined, loginExpiresAt: 1_800_000_000_000 }));
vi.mock('../../providers/account-pool/provider-account-binding-service', () => ({
  getProviderAccountBindingService: () => ({
    checkBinding: async (profile: ProviderAccountProfile) => ({
      provider: profile.provider, profileId: profile.id, nodeId: 'local', state: bindingState.state,
      checkedAt: 1, loginExpiresAt: bindingState.loginExpiresAt,
      ...(bindingState.observedIdentity ? { observedIdentity: bindingState.observedIdentity } : {}),
    }),
    invalidate: vi.fn(),
    rememberObservedIdentity: vi.fn(),
  }),
}));
const launched = vi.hoisted(() => [] as unknown[]);
const LOGIN_COMMAND = "CLAUDE_CONFIG_DIR='/state/claude-cli-profiles/max-b' claude auth login";
vi.mock('../../providers/provider-login-launcher', () => ({
  copyAccountProfileLoginCommand: (_request: unknown, writeText: (text: string) => void) => {
    writeText(LOGIN_COMMAND);
    return { hint: 'Sign in' };
  },
  launchProviderLogin: async (...args: unknown[]) => {
    launched.push(args);
    return { provider: 'claude', command: LOGIN_COMMAND, terminal: 'Terminal', hint: 'Sign in' };
  },
}));
vi.mock('../../providers/account-pool/codex-account-probe', () => ({ probeCodexAccount: vi.fn() }));
vi.mock('../../providers/account-pool/provider-account-doctor', () => ({ buildProviderAccountDoctorReport: vi.fn() }));
const previewRequests = vi.hoisted(() => [] as unknown[]);
vi.mock('../../providers/account-pool/provider-account-routing-service', () => ({
  getProviderAccountRoutingService: () => ({
    preview: async (request: unknown) => {
      previewRequests.push(request);
      return { outcome: { ok: true, route: { provider: 'claude', profileId: 'legacy', source: 'legacy', executionNodeId: 'local' } }, considered: [] };
    },
  }),
}));

import { IPC_CHANNELS } from '@contracts/channels';
import { assertNoAccountPathOrSecret, registerProviderAccountHandlers } from './provider-account-handlers';
import { ProviderAccountStore } from '../../providers/account-pool/provider-account-store';

function legacy(provider: 'claude' | 'codex'): ProviderAccountProfile {
  return {
    id: 'legacy', provider, label: `Existing ${provider}`, expectedIdentity: null, expectedAccountKey: null, planLabel: null,
    priority: 0, enabled: true, automationPolicy: 'allow-routed', isLegacy: true, createdAt: 1, updatedAt: 1,
  };
}

let state: { profiles: ProviderAccountProfile[]; pools: ReturnType<typeof defaultProviderAccountPools> };
type TestInstance = Pick<Instance, 'id' | 'provider' | 'accountProfileId' | 'status' | 'currentModel'>;
let instances: TestInstance[];
const requestRuntimeChange = vi.fn(async () => undefined);
const quotaLogin = { connect: vi.fn(async () => undefined), disconnect: vi.fn(async () => undefined) };
const usageSessions = { exists: vi.fn(() => false) };
const token = { ipcAuthToken: 'renderer-token' };

beforeEach(() => {
  handlers.clear();
  launched.length = 0;
  copied.length = 0;
  previewRequests.length = 0;
  requestRuntimeChange.mockClear();
  quotaLogin.connect.mockClear();
  quotaLogin.disconnect.mockClear();
  usageSessions.exists.mockReset().mockReturnValue(false);
  bindingState.state = 'authenticated';
  state = { profiles: [legacy('claude'), legacy('codex')], pools: defaultProviderAccountPools() };
  instances = [{ id: 'inst-1', provider: 'claude', status: 'idle', accountProfileId: 'max-b-ab12' }];
  const store = new ProviderAccountStore({
    read: () => ({ profiles: state.profiles, pools: state.pools }),
    write: (update) => {
      if (update.profiles) state.profiles = update.profiles;
      if (update.pools) state.pools = update.pools;
    },
    randomSuffix: () => 'ab12',
  });
  registerProviderAccountHandlers({
    store,
    getInstances: () => instances,
    requestRuntimeChange,
    quotaLogin,
    usageSessions,
  });
});

async function call(channel: string, payload: unknown) {
  return handlers.get(channel)!({}, payload);
}

describe('provider-account IPC handlers', () => {
  it('says which listed account is a temporary live-test one, so pickers can leave it out', async () => {
    state.profiles = [...state.profiles, { ...legacy('codex'), id: 'lt-codex-a', label: 'lt-codex-a', isLegacy: false, liveTestFixture: true }];
    const listed = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_LIST, { ...token, provider: 'codex' });
    const profiles = (listed.data as { profiles: { id: string; liveTestFixture?: true }[] }).profiles;
    expect(profiles.map((profile) => [profile.id, profile.liveTestFixture])).toEqual([['legacy', undefined], ['lt-codex-a', true]]);
  });

  it('opens a MiMo usage login through the separate account-scoped action without returning credentials', async () => {
    const created = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'opencode', label: 'Work', region: 'ams' });
    const id = (created.data as { id: string }).id;
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_QUOTA_SESSION, { ...token, provider: 'opencode', profileId: id, action: 'connect' });
    expect(response).toMatchObject({ success: true, data: { opened: true } });
    expect(quotaLogin.connect).toHaveBeenCalledWith(expect.objectContaining({ id, label: 'Work' }));
    expect(copied).toEqual([]);
    expect(launched).toEqual([]);
    expect(JSON.stringify(response)).not.toMatch(/cookie|token|password/i);
  });

  it('disconnects usage and cleans up the saved session when removing a MiMo account', async () => {
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'opencode', label: 'Keep', region: 'ams' });
    const created = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'opencode', label: 'Work', region: 'ams' });
    const id = (created.data as { id: string }).id;
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_QUOTA_SESSION, { ...token, provider: 'opencode', profileId: id, action: 'disconnect' });
    expect(response.success).toBe(true);
    expect(quotaLogin.disconnect).toHaveBeenCalledWith(id);
    expect(await call(IPC_CHANNELS.PROVIDER_ACCOUNT_REMOVE, { ...token, provider: 'opencode', profileId: id })).toMatchObject({ success: true });
    expect(quotaLogin.disconnect).toHaveBeenCalledTimes(2);
  });

  it('counts only MiMo sessions with no account recorded as using the existing MiMo sign-in', async () => {
    state.profiles.push({ ...legacy('claude'), provider: 'opencode', label: 'SuasMimo', region: 'ams' });
    state.pools = { ...state.pools, opencode: { ...state.pools.opencode, acknowledgedOwnershipAt: 1 } };
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'opencode', label: 'ComTechMimo', region: 'ams' });
    const remove = () => call(IPC_CHANNELS.PROVIDER_ACCOUNT_REMOVE, { ...token, provider: 'opencode', profileId: 'legacy' });

    instances = [{ id: 'mimo', provider: 'opencode', status: 'idle', currentModel: 'xiaomi-token-plan-ams/mimo-v2.5-pro' }];
    expect(await remove()).toMatchObject({ success: false, error: { message: expect.stringMatching(/in use/) } });
    instances = [{ id: 'unknown-model', provider: 'opencode', status: 'idle' }];
    expect(await remove()).toMatchObject({ success: false, error: { message: expect.stringMatching(/in use/) } });

    instances = [{ id: 'other-backend', provider: 'opencode', status: 'busy', currentModel: 'anthropic/claude-sonnet' }];
    expect(await remove()).toMatchObject({ success: true });
    expect(state.profiles.some((profile) => profile.provider === 'opencode' && profile.isLegacy)).toBe(false);
  });

  it('rejects non-MiMo and missing accounts for usage login', async () => {
    expect(await call(IPC_CHANNELS.PROVIDER_ACCOUNT_QUOTA_SESSION, { provider: 'claude', profileId: 'legacy', action: 'connect' })).toMatchObject({ success: false });
    expect(await call(IPC_CHANNELS.PROVIDER_ACCOUNT_QUOTA_SESSION, { provider: 'opencode', profileId: 'missing', action: 'connect' })).toMatchObject({ success: false });
    expect(quotaLogin.connect).not.toHaveBeenCalled();
  });

  it('rejects an untrusted sender before opening the Xiaomi login', async () => {
    registerProviderAccountHandlers({
      ensureTrustedSender: () => ({ success: false, error: { code: 'UNTRUSTED', message: 'Untrusted sender', timestamp: 1 } }),
      quotaLogin, usageSessions,
    });
    expect(await call(IPC_CHANNELS.PROVIDER_ACCOUNT_QUOTA_SESSION, { provider: 'opencode', profileId: 'legacy', action: 'connect' }))
      .toMatchObject({ success: false, error: { code: 'UNTRUSTED' } });
    expect(quotaLogin.connect).not.toHaveBeenCalled();
  });

  it('reports saved login presence as metadata for MiMo accounts only', async () => {
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'opencode', label: 'Work', region: 'ams' });
    usageSessions.exists.mockReturnValue(true);
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_LIST, {});
    const profiles = (response.data as { profiles: Array<{ provider: string; quotaSessionConnected?: boolean }> }).profiles;
    expect(profiles.filter((profile) => profile.provider === 'opencode').every((profile) => profile.quotaSessionConnected)).toBe(true);
    expect(profiles.filter((profile) => profile.provider !== 'opencode').every((profile) => profile.quotaSessionConnected === undefined)).toBe(true);
  });
  it('accepts the preload auth token and lists profiles with bindings and pools', async () => {
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_LIST, { ...token });
    expect(response.success).toBe(true);
    expect((response.data as { profiles: unknown[] }).profiles).toHaveLength(2);
  });

  it('creates, verifies (adopting the first identity) and refuses removal while in use', async () => {
    const created = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'claude', label: 'Max B' });
    expect(created).toMatchObject({ success: true, data: { id: 'max-b-ab12', enabled: false } });
    const verified = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_VERIFY, { ...token, provider: 'claude', profileId: 'max-b-ab12' });
    expect(verified).toMatchObject({ success: true, data: { expectedIdentity: 'b@example.com', binding: { state: 'authenticated', loginExpiresAt: 1_800_000_000_000 } } });
    const removal = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_REMOVE, { ...token, provider: 'claude', profileId: 'max-b-ab12' });
    expect(removal).toMatchObject({ success: false, error: { message: expect.stringMatching(/in use/) } });
  });

  it('copies the login command and does not open a terminal by default', async () => {
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'claude', label: 'Max B' });
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_LAUNCH_LOGIN, { ...token, provider: 'claude', profileId: 'max-b-ab12' });
    expect(response).toEqual({ success: true, data: { copied: true, openedTerminal: false, hint: 'Sign in' } });
    expect(copied).toEqual([LOGIN_COMMAND]);
    expect(launched).toEqual([]);
    expect(JSON.stringify(response)).not.toContain('claude-cli-profiles');
  });

  it('opens a Harness terminal only when asked, still without returning the command', async () => {
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'claude', label: 'Max B' });
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_LAUNCH_LOGIN, {
      ...token, provider: 'claude', profileId: 'max-b-ab12', openTerminal: true,
    });
    expect(response).toEqual({ success: true, data: { copied: true, openedTerminal: true, terminal: 'Terminal', hint: 'Sign in' } });
    expect(launched[0]).toEqual(['claude', undefined, { provider: 'claude', profileId: 'max-b-ab12' }]);
    expect(JSON.stringify(response)).not.toContain('claude-cli-profiles');
  });

  it('acknowledges ownership and updates pool policy', async () => {
    const ack = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_ACKNOWLEDGE_OWNERSHIP, { ...token, provider: 'codex', acknowledged: true });
    expect(ack).toMatchObject({ success: true, data: { failoverMode: 'automatic' } });
    const update = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_POOL_UPDATE, { ...token, provider: 'codex', continuation: 'replay', preemptive: { thresholdPct: 80 } });
    expect(update).toMatchObject({ success: true, data: { continuation: 'replay', preemptive: { thresholdPct: 80, newSessions: true } } });
  });

  it('gives and withdraws the standing sign-in approval from Settings, and returns only its date', async () => {
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'codex', label: 'Pro B' });
    const given = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'codex', profileId: 'pro-b-ab12', signInApproval: true });
    expect(given).toMatchObject({ success: true, data: { id: 'pro-b-ab12', signInApprovedAt: expect.any(Number) } });
    const listed = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_LIST, { ...token, provider: 'codex' });
    expect((listed.data as { profiles: { id: string; signInApprovedAt?: number }[] }).profiles.find((p) => p.id === 'pro-b-ab12')?.signInApprovedAt).toEqual(expect.any(Number));
    const withdrawn = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'codex', profileId: 'pro-b-ab12', signInApproval: false });
    expect(withdrawn.success).toBe(true);
    expect(withdrawn.data).not.toHaveProperty('signInApprovedAt');
    // Withdrawing signs nothing out: the account stays as it was.
    expect(state.profiles.find((p) => p.id === 'pro-b-ab12')).toMatchObject({ enabled: false, expectedIdentity: null });
  });

  it('switches a Claude account\'s one-year token on and off from Settings, and returns only its dates', async () => {
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'claude', label: 'Max B' });
    const early = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'claude', profileId: 'max-b-ab12', claudeTokenSwitchedOver: true });
    expect(early.success).toBe(false);
    state.profiles = state.profiles.map((profile) => (profile.id === 'max-b-ab12' ? { ...profile, claudeToken: { mintedAt: 10, expiresAt: 20, switchedOver: false } } : profile));
    const on = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'claude', profileId: 'max-b-ab12', claudeTokenSwitchedOver: true });
    expect(on).toMatchObject({ success: true, data: { claudeToken: { mintedAt: 10, expiresAt: 20, switchedOver: true } } });
    const off = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'claude', profileId: 'max-b-ab12', claudeTokenSwitchedOver: false });
    expect(off).toMatchObject({ success: true, data: { claudeToken: { switchedOver: false } } });
    expect(JSON.stringify(off)).not.toContain('sk-ant');
  });

  it('round-trips the spare-usage switch through update, list and the stored record', async () => {
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'codex', label: 'Pro B' });
    const profilesOf = async () => ((await call(IPC_CHANNELS.PROVIDER_ACCOUNT_LIST, { ...token })).data as { profiles: { id: string; provider: string; useSpareUsage?: boolean }[] }).profiles;
    expect((await profilesOf()).some((p) => 'useSpareUsage' in p)).toBe(false);

    // An update carrying only this field passes the payload schema and reaches the store.
    const on = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'codex', profileId: 'pro-b-ab12', useSpareUsage: true });
    expect(on).toMatchObject({ success: true, data: { id: 'pro-b-ab12', useSpareUsage: true } });
    const originalOn = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'claude', profileId: 'legacy', useSpareUsage: true });
    expect(originalOn).toMatchObject({ success: true, data: { id: 'legacy', provider: 'claude', useSpareUsage: true } });

    const listed = await profilesOf();
    expect(listed.find((p) => p.provider === 'codex' && p.id === 'pro-b-ab12')?.useSpareUsage).toBe(true);
    expect(listed.find((p) => p.provider === 'claude' && p.id === 'legacy')?.useSpareUsage).toBe(true);
    expect(listed.find((p) => p.provider === 'codex' && p.id === 'legacy')).not.toHaveProperty('useSpareUsage');
    expect(state.profiles.find((p) => p.provider === 'codex' && p.id === 'pro-b-ab12')?.useSpareUsage).toBe(true);

    // Off removes the field everywhere; it is never returned or stored as false.
    const off = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'codex', profileId: 'pro-b-ab12', useSpareUsage: false });
    expect(off.success).toBe(true);
    expect(off.data).not.toHaveProperty('useSpareUsage');
    expect(state.profiles.find((p) => p.provider === 'codex' && p.id === 'pro-b-ab12')).not.toHaveProperty('useSpareUsage');
    expect((await profilesOf()).find((p) => p.provider === 'codex' && p.id === 'pro-b-ab12')).not.toHaveProperty('useSpareUsage');
  });

  it('refuses a spare-usage value that is not a yes or no', async () => {
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'codex', profileId: 'legacy', useSpareUsage: 'yes' });
    expect(response.success).toBe(false);
  });

  it('refuses a one-year token switch for a Codex account', async () => {
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'codex', profileId: 'legacy', claudeTokenSwitchedOver: true });
    expect(response.success).toBe(false);
  });

  it('refuses a sign-in approval value that is not a yes or no', async () => {
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'codex', profileId: 'legacy', signInApproval: 'yes' });
    expect(response.success).toBe(false);
  });

  it('requests an explicit confirmed handoff for a session switch', async () => {
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'claude', label: 'Max B' });
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_ACKNOWLEDGE_OWNERSHIP, { ...token, provider: 'claude', acknowledged: true });
    await call(IPC_CHANNELS.PROVIDER_ACCOUNT_UPDATE, { ...token, provider: 'claude', profileId: 'max-b-ab12', enabled: true });
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_SWITCH_SESSION, { ...token, instanceId: 'inst-1', profileId: 'legacy', confirmed: true });
    expect(response.success).toBe(true);
    expect(requestRuntimeChange).toHaveBeenCalledWith('inst-1', {
      provider: 'claude', accountProfileId: 'legacy', accountHandoffKind: 'explicit', accountHandoffConfirmed: true,
    });
  });

  it('previews the route for the draft model and target worker node', async () => {
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_RESOLVE_PREVIEW, {
      ...token, provider: 'claude', model: 'opus', executionNodeId: 'node-1',
    });
    expect(response.success).toBe(true);
    expect(previewRequests).toEqual([{ provider: 'claude', model: 'opus', executionNodeId: 'node-1', origin: 'interactive' }]);
  });

  it('rejects payloads carrying paths or unknown fields', async () => {
    const response = await call(IPC_CHANNELS.PROVIDER_ACCOUNT_CREATE, { ...token, provider: 'claude', label: 'X', home: '/tmp' });
    expect(response).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
  });

  it('gates responses that would leak a profile home or token shape', () => {
    expect(assertNoAccountPathOrSecret({ success: true, data: { x: '/u/claude-cli-profiles/a' } }).success).toBe(false);
    expect(assertNoAccountPathOrSecret({ success: false, error: { code: 'e', message: 'refresh_token rejected', timestamp: 1 } }).success).toBe(false);
    expect(assertNoAccountPathOrSecret({ success: true, data: { label: 'Max / Work' } }).success).toBe(true);
  });
});
