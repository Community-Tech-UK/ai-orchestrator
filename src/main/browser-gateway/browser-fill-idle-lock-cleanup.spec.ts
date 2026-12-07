import { describe, expect, it, vi } from 'vitest';
import type { BrowserGatewayResult } from '@contracts/types/browser';
import { AGENT_TAB_IDLE_MS, BrowserAgentTabLedger } from './browser-agent-tab-ledger';
import { readFieldOriginProbe } from './browser-credential-fill-targeting';
import type { BrowserExistingTabAttachment } from './browser-extension-tab-store';
import { fillCredentialOperation, type FillOperationDeps } from './browser-form-fill-operations';
import type { BrowserGatewayFillCredentialRequest } from './browser-gateway-service-types';
import { BrowserProtectedTabHygiene } from './browser-protected-tab-hygiene';

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

// LT-1207: a new tab on a site another tab still locks is protected at once. The
// fill used to look up its field with `read_control`, which a protected tab
// refuses, so it was denied before the clean-up of idle locked tabs could run.
// These specs wire the real fill and the real clean-up to a stand-in that behaves
// like the extension: `read_control` is refused on a protected tab and
// `probe_field_origin` answers.

const SITE = 'https://portal.example.test';
const NODE = 'node-placeholder';
const PROFILE = 'profilea0001';
const BLOCKED_READ = 'browser_secret_observation_blocked_for_tainted_origin: command not run. '
  + 'Secret protection is active because a saved secret was entered on this site and is still in the page.';

function tab(tabId: number): BrowserExistingTabAttachment {
  const profileId = `existing-tab:n.${NODE}:p.${PROFILE}:1:${tabId}`;
  return {
    profileId, targetId: `${profileId}:target`, tabId, windowId: 1, nodeId: NODE, extensionInstanceId: PROFILE,
    url: SITE, origin: SITE, title: 'Secret-filled tab', inspectionState: 'secret_tainted',
    allowedOrigins: [{ scheme: 'https', hostPattern: 'portal.example.test', includeSubdomains: false }],
    attachedAt: 1, updatedAt: 1,
  };
}

function setup(options: { live?: string[]; extensionHasProbe?: boolean; authorized?: boolean } = {}) {
  const filling = tab(1);
  const other = tab(2);
  const tabs = [filling, other];
  let now = 10_000_000;
  const ledger = new BrowserAgentTabLedger(() => now);
  const closeTab = vi.fn(async (request: { targetId: string }) => {
    tabs.splice(tabs.findIndex((candidate) => candidate.targetId === request.targetId), 1);
    return { decision: 'allowed', outcome: 'succeeded', data: { closed: true }, auditId: 'audit-placeholder' } as BrowserGatewayResult<unknown>;
  });
  const hygiene = new BrowserProtectedTabHygiene({
    tabs: {
      listTabs: () => tabs,
      getTab: (profileId, targetId) => tabs.find((candidate) => candidate.profileId === profileId && candidate.targetId === targetId) ?? null,
    },
    ledger,
    isSessionLive: (instanceId) => (options.live ?? []).includes(instanceId),
    closeTab,
    now: () => now,
  });

  // The extension: read_control refuses on a protected tab; the probe does not.
  const sentCommands: string[] = [];
  const extension = async (command: 'read_control' | 'probe_field_origin'): Promise<unknown> => {
    sentCommands.push(command);
    if (command === 'read_control') throw new Error(BLOCKED_READ);
    return { origin: SITE };
  };
  const resolveFieldFrameOrigin: NonNullable<FillOperationDeps['resolveFieldFrameOrigin']> = async () =>
    options.extensionHasProbe === false
      ? (await extension('read_control') as { frameOrigin?: string }).frameOrigin
      : readFieldOriginProbe(await extension('probe_field_origin'));

  const order: string[] = [];
  const deps: FillOperationDeps = {
    result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
    hasExistingTab: () => true,
    sharedTabCredentialFillAllowed: () => true,
    sharedTabSecureCredentialFillSupported: () => true,
    resolveCredentialProfileScope: () => 'node-1',
    type: vi.fn(),
    select: vi.fn(),
    click: vi.fn(),
    readControl: vi.fn(),
    resolveFieldFrameOrigin,
    driverType: vi.fn(async () => { order.push('write'); return { valueApplied: true }; }),
    httpAuthNavigate: vi.fn(),
    refreshTargetOrigin: vi.fn(async () => SITE),
    credentialVault: {
      getSecretForFill: vi.fn(async () => 'NON_SECRET_TEST_PLACEHOLDER'),
      createAgentCredential: vi.fn(),
      getGenericSecretForFill: vi.fn(),
    } as unknown as FillOperationDeps['credentialVault'],
    credentialAuthorizations: {
      check: vi.fn(() => (options.authorized === false
        ? { authorized: false as const, reason: 'origin_not_authorized' }
        : { authorized: true as const })),
    } as unknown as FillOperationDeps['credentialAuthorizations'],
    closeIdleLockHolders: async (profileId, targetId) => {
      order.push('cleanup');
      await hygiene.closeIdleLockHolders(profileId, targetId);
    },
    describeLockHolders: (profileId, targetId) => hygiene.lockAdvice(profileId, targetId),
  };
  const request: BrowserGatewayFillCredentialRequest = {
    profileId: filling.profileId,
    targetId: filling.targetId,
    vaultItemRef: 'opaque-vault-ref',
    fields: [{ selector: '#password', kind: 'password' }],
  };
  return {
    deps, request, filling, other, ledger, closeTab, order, sentCommands,
    fill: () => fillCredentialOperation(deps, request),
    advance: (ms: number) => { now += ms; },
  };
}

describe('a fill on a tab that is protected only because another tab locks the site', () => {
  it('closes the idle agent-opened lock holder, then fills', async () => {
    const t = setup({ live: ['session-a'] });
    t.ledger.recordOpened(t.other.targetId, 'session-old');
    t.advance(AGENT_TAB_IDLE_MS + 1);

    const result = await t.fill();

    expect(result).toMatchObject({ decision: 'allowed', outcome: 'succeeded', data: { filled: 1 } });
    expect(t.closeTab).toHaveBeenCalledOnce();
    expect(t.closeTab).toHaveBeenCalledWith({ instanceId: 'session-old', profileId: t.other.profileId, targetId: t.other.targetId });
    expect(t.order).toEqual(['cleanup', 'write']);
    // Nothing locks the site any more, so the result has nothing to name.
    expect(result).not.toHaveProperty('reason');
    // The field probe never used the read that a protected tab refuses.
    expect(t.sentCommands).toEqual(['probe_field_origin']);
  });

  it('keeps a lock holder a live session used in the last 15 minutes and names it in the result', async () => {
    const t = setup({ live: ['session-a'] });
    t.ledger.recordOpened(t.other.targetId, 'session-a');
    t.advance(AGENT_TAB_IDLE_MS - 1_000);

    const result = await t.fill();

    expect(result).toMatchObject({
      decision: 'allowed',
      outcome: 'succeeded',
      reason: expect.stringContaining(t.other.targetId),
    });
    expect(t.closeTab).not.toHaveBeenCalled();
    expect(t.order).toEqual(['cleanup', 'write']);
  });

  it('keeps a tab James opened (not in the ledger) and names no tab', async () => {
    const t = setup();
    t.advance(AGENT_TAB_IDLE_MS * 4);

    const result = await t.fill();

    expect(result).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
    expect(t.closeTab).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(t.other.targetId);
    expect(result).not.toHaveProperty('reason');
  });

  it('closes nothing when the fill is not authorized', async () => {
    const t = setup({ authorized: false });
    t.ledger.recordOpened(t.other.targetId, 'session-old');
    t.advance(AGENT_TAB_IDLE_MS + 1);

    const result = await t.fill();

    expect(result).toMatchObject({ decision: 'denied' });
    expect(t.closeTab).not.toHaveBeenCalled();
    expect(t.order).toEqual([]);
  });

  it('is what an extension without the probe still gets denied on, before any clean-up', async () => {
    const t = setup({ extensionHasProbe: false });
    t.ledger.recordOpened(t.other.targetId, 'session-old');
    t.advance(AGENT_TAB_IDLE_MS + 1);

    const result = await t.fill();

    expect(result).toMatchObject({
      decision: 'denied',
      reason: 'resolve_field_origin:browser_secret_observation_blocked_for_tainted_origin',
    });
    expect(t.closeTab).not.toHaveBeenCalled();
  });
});
