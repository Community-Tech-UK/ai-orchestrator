import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logs = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../logging/logger', () => ({ getLogger: () => logs }));

import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/types/settings.types';
import type { PermissionDecision, PermissionRequest } from '../../shared/types/permission-registry.types';
import { PermissionRegistry, getPermissionRegistry } from '../orchestration/permission-registry';
import { dispatchSettingsProposalRpc, type SettingsProposalDeps } from './orchestrator-tools-rpc-settings-proposal';
import type { SettingsToolContext } from './orchestrator-settings-tools';

const KEY = 'providersExcludedFromAutomation';
const SESSION = 'session-1';
const NEXT = ['copilot'];
const OTHER = ['grok'];

/** A settings store that records every write, so "unchanged" can be asserted rather than assumed. */
function fakeManager(initial: Partial<AppSettings> = {}) {
  const values = { ...DEFAULT_SETTINGS, ...initial } as Record<string, unknown>;
  const writes: [string, unknown][] = [];
  return {
    writes,
    values,
    manager: {
      getAll: () => values as unknown as AppSettings,
      get: (key: string) => values[key],
      set: (key: string, value: unknown) => { writes.push([key, value]); values[key] = value; },
      resetOne: () => undefined,
    } as unknown as NonNullable<SettingsToolContext['settingsManager']>,
  };
}

/** The real approval queue, answered the way the given decision source would. */
function answerNext(granted: boolean, decidedBy: PermissionDecision['decidedBy'], beforeAnswer?: () => void): Promise<PermissionRequest> {
  return new Promise((resolve) => {
    getPermissionRegistry().once('permission:requested', (request: PermissionRequest) => {
      beforeAnswer?.();
      getPermissionRegistry().resolve(request.id, granted, decidedBy);
      resolve(request);
    });
  });
}

function realQueueDeps(enabled = true): SettingsProposalDeps {
  return {
    isEnabled: () => enabled,
    requestApproval: (request) => getPermissionRegistry().requestPermission(request),
  };
}

describe('agent proposals for operator-only settings', () => {
  const rules = DEFAULT_SETTINGS[KEY];
  beforeEach(() => { PermissionRegistry._resetForTesting(); Object.values(logs).forEach((fn) => fn.mockClear()); });
  afterEach(() => { PermissionRegistry._resetForTesting(); });

  const propose = (context: SettingsToolContext, payload: Record<string, unknown>, deps = realQueueDeps()) =>
    dispatchSettingsProposalRpc(SESSION, payload, context, undefined, deps);

  it('shows the exact before and after on the card, and applies only the approved change when James approves', async () => {
    const { manager, writes } = fakeManager();
    const broadcast = vi.fn();
    const asked = answerNext(true, 'user');
    const next = NEXT;
    const result = await propose({ settingsManager: manager, broadcastSettingsChange: broadcast }, { key: KEY, value: next });
    const request = await asked;

    expect(request).toMatchObject({ instanceId: SESSION, action: 'settings_change_proposal' });
    expect(request.details).toEqual({ setting: KEY, before: JSON.stringify(rules), after: JSON.stringify(next) });
    expect(writes).toEqual([[KEY, next]]);
    expect(broadcast).toHaveBeenCalledWith({ key: KEY, value: next });
    expect(result).toMatchObject({ ok: true, key: KEY, oldValue: rules, newValue: next });
    expect(logs.info).toHaveBeenCalledWith('Setting changed by an agent proposal that James approved', expect.objectContaining({ key: KEY, approvedBy: 'James', instanceId: SESSION }));
  });

  it.each<[boolean, PermissionDecision['decidedBy'], string]>([
    [false, 'user', 'did not approve'],
    [false, 'timeout', 'expired'],
    [false, 'cancelled', 'did not approve'],
    [false, 'parent_deny', 'did not approve'],
    [true, 'auto_approve', 'did not approve'],
  ])('leaves the setting unchanged when the answer is granted=%s by %s', async (granted, decidedBy, words) => {
    const { manager, writes, values } = fakeManager();
    void answerNext(granted, decidedBy);
    await expect(propose({ settingsManager: manager }, { key: KEY, value: NEXT })).rejects.toThrow(words);
    expect(writes).toEqual([]);
    expect(values[KEY]).toEqual(rules);
  });

  it('does not apply an approval if the setting moved while the card was open', async () => {
    const { manager, writes, values } = fakeManager();
    void answerNext(true, 'user', () => { values[KEY] = OTHER; });
    await expect(propose({ settingsManager: manager }, { key: KEY, value: NEXT })).rejects.toThrow('changed while the card was open');
    expect(writes).toEqual([]);
  });

  it('shows nothing and asks nothing while the power is off', async () => {
    const { manager, writes } = fakeManager();
    await expect(propose({ settingsManager: manager }, { key: KEY, value: NEXT }, realQueueDeps(false))).rejects.toThrow('Setting proposals are off');
    expect(getPermissionRegistry().getPendingCount()).toBe(0);
    expect(writes).toEqual([]);
  });

  it.each([
    ['agentSettingProposalsEnabled', true, 'switches on an agent power'],
    ['agentSafeRestartEnabled', true, 'switches on an agent power'],
    ['agentAdminActionsEnabled', true, 'switches on an agent power'],
    ['agentDeviceSignInGithubAccount', 'octo-user', 'switches on an agent power'],
    ['homeBasePairingEnabled', true, 'switches on an agent power'],
    ['homeBaseOperatorEnabled', true, 'switches on an agent power'],
    ['theme', 'light', 'not operator-only'],
    // Opened to the settings command on 2026-12-04, so they are no longer proposals (`aio-mcp settings set` changes them).
    ['providerAccountProfiles', [], 'not operator-only'],
    ['providerAccountPools', {}, 'not operator-only'],
    ['planQueueRouting', {}, 'not operator-only'],
    ['planQueueAccountRules', { never: [], last: [] }, 'not operator-only'],
    ['planQueueFolderChecklists', [], 'not operator-only'],
    ['planQueueLinearConnection', null, 'not operator-only'],
    ['planQueueLinearTeams', [], 'not operator-only'],
    ['planQueueLinearFolderLinks', [], 'not operator-only'],
    ['codexBackupKeepThree', true, 'not operator-only'],
    ['contextEvidenceModeByProvider', {}, 'not operator-only'],
    ['localAiGuardDefaultFallbackPolicy', 'require-confirmation', 'not operator-only'],
    ['localAiGuardDailyFallbackBudgetUsd', 1, 'not operator-only'],
    ['localAiGuardConfirmAboveInputTokens', 1, 'not operator-only'],
    ['notARealSetting', 1, 'Unknown setting key'],
  ])('refuses %s before any card is shown', async (key, value, words) => {
    const { manager, writes } = fakeManager();
    await expect(propose({ settingsManager: manager }, { key, value })).rejects.toThrow(words);
    expect(getPermissionRegistry().getPendingCount()).toBe(0);
    expect(writes).toEqual([]);
  });

  it('refuses a value the setting\'s own schema would reject, and one that changes nothing', async () => {
    const { manager, writes } = fakeManager();
    await expect(propose({ settingsManager: manager }, { key: 'allowPrCreation', value: 'yes' })).rejects.toThrow();
    await expect(propose({ settingsManager: manager }, { key: KEY, value: rules })).rejects.toThrow('already has that value');
    expect(getPermissionRegistry().getPendingCount()).toBe(0);
    expect(writes).toEqual([]);
  });

  it('refuses a value too long to show on the card in full', async () => {
    const { manager, writes } = fakeManager();
    await expect(propose({ settingsManager: manager }, { key: 'computerUseAllowedAppsJson', value: 'x'.repeat(5_000) })).rejects.toThrow('too long');
    expect(getPermissionRegistry().getPendingCount()).toBe(0);
    expect(writes).toEqual([]);
  });

  it('withdraws the card when the agent gives up', async () => {
    const { manager, writes } = fakeManager();
    const abort = new AbortController();
    const deps: SettingsProposalDeps = {
      isEnabled: () => true,
      requestApproval: (request, signal) => {
        signal?.addEventListener('abort', () => getPermissionRegistry().resolve(request.id, false, 'cancelled'), { once: true });
        return getPermissionRegistry().requestPermission(request);
      },
    };
    const pending = dispatchSettingsProposalRpc(SESSION, { key: KEY, value: NEXT }, { settingsManager: manager }, abort.signal, deps);
    await vi.waitFor(() => expect(getPermissionRegistry().getPendingCount()).toBe(1));
    abort.abort();
    await expect(pending).rejects.toThrow();
    expect(getPermissionRegistry().getPendingCount()).toBe(0);
    expect(writes).toEqual([]);
  });
});
