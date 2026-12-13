import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BrowserApprovalRequest,
  BrowserGatewayResult,
  BrowserPermissionGrant,
} from '@contracts/types/browser';
import { BrowserGatewayActionGuard, type BrowserGatewayActionGuardOptions, type BrowserGatewayPreparedMutation } from './browser-gateway-action-guard';
import type { BrowserExistingTabAttachment } from './browser-extension-tab-store';
import type { BrowserGatewayResultInput } from './browser-gateway-result';
import { autoApproveBrowserApproval } from './browser-auto-approve';
import { BrowserSignInTabs, CONNECTOR_SIGN_IN_REASON, getBrowserSignInTabs } from './browser-sign-in-tabs';

const PROFILE = 'existing-tab:n.node-pc:1:2';
const TARGET = 'existing-tab:n.node-pc:1:2:target';
const ORIGIN = 'https://auth.example.test';
const URL_ = 'https://auth.example.test/consent';
const REQUEST = { instanceId: 'i1', provider: 'orchestrator', profileId: PROFILE, targetId: TARGET };

/** Everything a session could hold for the provider's site: a forever grant, credential consent, hands-off. */
const STANDING_GRANT: BrowserPermissionGrant = {
  id: 'standing',
  mode: 'persistent',
  instanceId: 'i1',
  provider: 'orchestrator',
  nodeId: 'node-pc',
  allowedOrigins: [{ scheme: 'https', hostPattern: 'auth.example.test', includeSubdomains: false }],
  allowedActionClasses: ['input', 'submit', 'credential', 'unknown'],
  allowExternalNavigation: false,
  autonomous: true,
  userApprovedCredentials: true,
  requestedBy: 'i1',
  decidedBy: 'user',
  decision: 'allow',
  expiresAt: 4_102_444_800_000,
  createdAt: 0,
};

function makeGuard(options: { grants?: BrowserPermissionGrant[]; approvals?: BrowserApprovalRequest[] } = {}) {
  const attachment: BrowserExistingTabAttachment = {
    profileId: PROFILE,
    targetId: TARGET,
    tabId: 2,
    windowId: 1,
    nodeId: 'node-pc',
    url: URL_,
    origin: ORIGIN,
    allowedOrigins: [{ scheme: 'https', hostPattern: 'auth.example.test', includeSubdomains: false }],
    attachedAt: 0,
    updatedAt: 0,
  };
  const createRequest = vi.fn((input: Record<string, unknown>) => ({ ...input, requestId: 'new-request', status: 'pending' }));
  const autoApproveRequests = vi.fn(() => true);
  const result = vi.fn(<T>(params: BrowserGatewayResultInput<T>) => params as unknown as BrowserGatewayResult<T>);
  const guard = new BrowserGatewayActionGuard({
    profileStore: { getProfile: vi.fn(() => undefined) },
    targetRegistry: { listTargets: vi.fn(() => []) },
    driver: { refreshTarget: vi.fn(), inspectElement: vi.fn() },
    extensionTabStore: { getTab: vi.fn(() => attachment) },
    grantStore: { listGrants: vi.fn(() => options.grants ?? []), createGrant: vi.fn(), consumeGrant: vi.fn() },
    approvalStore: {
      createRequest,
      getRequest: vi.fn((id: string) => options.approvals?.find((approval) => approval.requestId === id) ?? null),
      listRequests: vi.fn(() => []),
      resolveRequest: vi.fn(),
    },
    autoApproveRequests,
    result: result as unknown as BrowserGatewayActionGuardOptions['result'],
  } as unknown as BrowserGatewayActionGuardOptions);
  return { guard, createRequest, autoApproveRequests };
}

function click(guard: BrowserGatewayActionGuard, requestId?: string, instanceId = 'i1') {
  return guard.prepareMutatingAction(
    { ...REQUEST, instanceId, ...(requestId ? { requestId } : {}) },
    'click',
    'browser.click',
    '#allow',
    'Allow access',
    { actionClass: 'submit', hardStop: false },
  );
}

describe('connector sign-in tabs', () => {
  beforeEach(() => {
    BrowserSignInTabs._resetForTesting();
  });

  it('asks James for a click on a sign-in tab whatever grants the session holds, and never auto-approves it', async () => {
    const hold = getBrowserSignInTabs().hold({ profileId: PROFILE, targetId: TARGET, instanceId: 'i1' }, URL_);
    const { guard, createRequest, autoApproveRequests } = makeGuard({ grants: [STANDING_GRANT] });

    const prepared = await click(guard);

    expect(prepared).toMatchObject({ result: { decision: 'requires_user', reason: CONNECTOR_SIGN_IN_REASON, actionClass: 'credential' } });
    expect(createRequest).toHaveBeenCalledWith(expect.objectContaining({
      actionClass: 'credential',
      proposedGrant: expect.objectContaining({ mode: 'per_action', autonomous: false }),
    }));
    expect(autoApproveRequests).not.toHaveBeenCalled();

    hold.release();
    const after = await click(guard);
    expect((after as BrowserGatewayPreparedMutation).grant?.id).toBe('standing');
  });

  it('lets an approval James gave for that exact click run it once', async () => {
    getBrowserSignInTabs().hold({ profileId: PROFILE, targetId: TARGET, instanceId: 'i1' }, URL_);
    const oneUse: BrowserPermissionGrant = { ...STANDING_GRANT, id: 'one-use', mode: 'per_action', autonomous: false, userApprovedCredentials: false, allowedActionClasses: ['credential'] };
    const approved: BrowserApprovalRequest = {
      id: 'row',
      requestId: 'approved-click',
      instanceId: 'i1',
      provider: 'orchestrator',
      profileId: PROFILE,
      targetId: TARGET,
      toolName: 'browser.click',
      action: 'click',
      actionClass: 'credential',
      origin: ORIGIN,
      url: URL_,
      selector: '#allow',
      proposedGrant: { mode: 'per_action', allowedOrigins: oneUse.allowedOrigins, allowedActionClasses: ['credential'], allowExternalNavigation: false, autonomous: false },
      status: 'approved',
      grantId: 'one-use',
      createdAt: 1,
      expiresAt: 4_102_444_800_000,
      decidedAt: 2,
    };
    // Listed first, the standing grant is what an ordinary grant match picks; the approval must still use its own.
    const newerOneUse: BrowserPermissionGrant = { ...oneUse, id: 'newer-one-use', createdAt: 5 };
    const { guard, createRequest } = makeGuard({ grants: [STANDING_GRANT, newerOneUse, oneUse], approvals: [approved] });

    const prepared = await click(guard, 'approved-click');

    expect((prepared as BrowserGatewayPreparedMutation).grant.id).toBe('one-use');
    expect(createRequest).not.toHaveBeenCalled();
    expect(await click(guard, 'approved-click')).toMatchObject({ result: { reason: 'approval_redemption_in_progress' } });
  });

  it('does not run an approval given for a different click', async () => {
    getBrowserSignInTabs().hold({ profileId: PROFILE, targetId: TARGET, instanceId: 'i1' }, URL_);
    const oneUse: BrowserPermissionGrant = { ...STANDING_GRANT, id: 'one-use', mode: 'per_action', autonomous: false, allowedActionClasses: ['credential'] };
    const elsewhere = {
      id: 'row', requestId: 'other-click', instanceId: 'i1', provider: 'orchestrator', profileId: PROFILE, targetId: TARGET,
      toolName: 'browser.click', action: 'click', actionClass: 'credential', origin: ORIGIN, url: URL_, selector: '#deny',
      proposedGrant: { mode: 'per_action', allowedOrigins: oneUse.allowedOrigins, allowedActionClasses: ['credential'], allowExternalNavigation: false, autonomous: false },
      status: 'approved', grantId: 'one-use', createdAt: 1, expiresAt: 4_102_444_800_000, decidedAt: 2,
    } as BrowserApprovalRequest;
    const { guard } = makeGuard({ grants: [oneUse], approvals: [elsewhere] });

    expect(await click(guard, 'other-click')).toMatchObject({ result: { decision: 'requires_user', reason: CONNECTOR_SIGN_IN_REASON } });
  });

  it('asks James for the same session\'s click in another tab on a website the sign-in tab has shown', async () => {
    const hold = getBrowserSignInTabs().hold({ profileId: 'other-profile', targetId: 'other-tab', instanceId: 'i1' }, 'https://start.example.test/authorize');
    const { guard } = makeGuard({ grants: [STANDING_GRANT] });
    expect((await click(guard) as BrowserGatewayPreparedMutation).grant?.id).toBe('standing');

    hold.noteAddress(`${URL_}?client_id=placeholder`);
    expect(await click(guard)).toMatchObject({ result: { decision: 'requires_user', reason: CONNECTOR_SIGN_IN_REASON } });
    expect(await click(guard, undefined, 'i2')).not.toMatchObject({ result: { reason: CONNECTOR_SIGN_IN_REASON } });
  });

  it('never lets the session on a held website through unasked when a managed page cannot be inspected', async () => {
    const allowedOrigins = STANDING_GRANT.allowedOrigins;
    const approvals: BrowserApprovalRequest[] = [];
    const createRequest = vi.fn((input: Omit<BrowserApprovalRequest, 'id' | 'requestId' | 'status' | 'createdAt'>) => {
      const created = { ...input, id: `row-${approvals.length}`, requestId: `request-${approvals.length}`, status: 'pending', createdAt: 1 } as BrowserApprovalRequest;
      approvals.push(created);
      return created;
    });
    const autoApproveRequests = vi.fn(() => true);
    const grants: BrowserPermissionGrant[] = [];
    const createGrant = vi.fn((input: Partial<BrowserPermissionGrant>) => {
      const grant = { ...STANDING_GRANT, ...input, id: `grant-${grants.length}` } as BrowserPermissionGrant;
      grants.push(grant);
      return grant;
    });
    const approvalStore = {
      createRequest,
      getRequest: vi.fn((id: string) => approvals.find((approval) => approval.requestId === id) ?? null),
      listRequests: vi.fn(() => approvals),
      resolveRequest: vi.fn(),
    };
    const guard = new BrowserGatewayActionGuard({
      profileStore: { getProfile: vi.fn(() => ({ id: 'managed', allowedOrigins, executionNodeId: 'local' })) },
      targetRegistry: { listTargets: vi.fn(() => [{ id: 'page' }]) },
      driver: {
        refreshTarget: vi.fn(async () => ({ id: 'page', url: URL_, origin: ORIGIN })),
        inspectElement: vi.fn(async () => { throw new Error('detached'); }),
      },
      extensionTabStore: { getTab: vi.fn(() => undefined) },
      grantStore: { listGrants: vi.fn(() => grants), createGrant, consumeGrant: vi.fn() },
      approvalStore,
      autoApproveRequests,
      result: vi.fn((params) => params),
    } as unknown as BrowserGatewayActionGuardOptions);
    const run = (requestId?: string) => guard.prepareMutatingAction(
      { instanceId: 'i1', provider: 'orchestrator', profileId: 'managed', targetId: 'page', ...(requestId ? { requestId } : {}) },
      'click', 'browser.click', '#allow');

    const hold = getBrowserSignInTabs().hold({ profileId: PROFILE, targetId: TARGET, instanceId: 'i1' }, URL_);
    expect(await run()).toMatchObject({ result: { decision: 'requires_user', reason: CONNECTOR_SIGN_IN_REASON, actionClass: 'credential' } });
    // The approvals page's own auto-approval refuses it as well, so nothing approves it for the session.
    const pending = approvals[0];
    expect(pending.proposedGrant.allowedActionClasses).toEqual(['credential']);
    expect(autoApproveBrowserApproval({ approval: pending, approvalStore, grantStore: { createGrant }, autoApproveRequests })).toBeNull();
    expect(await run(pending.requestId)).toMatchObject({ result: { decision: 'requires_user' } });

    // James approves that exact click: it is let through (its one-use grant is spent when it runs).
    const jamesGrant = createGrant({ mode: 'per_action', autonomous: false, allowedActionClasses: ['credential'], decidedBy: 'user', nodeId: undefined, profileId: 'managed', targetId: 'page' });
    Object.assign(pending, { status: 'approved', grantId: jamesGrant.id, decidedAt: 2 });
    expect((await run(pending.requestId) as BrowserGatewayPreparedMutation).grant.id).toBe(jamesGrant.id);

    hold.release();
    expect(await run()).toMatchObject({ grant: expect.objectContaining({ allowedActionClasses: ['unknown'] }) });
  });

  it('keeps each hold separate and ignores Harness\'s own loopback callback', () => {
    const tabs = new BrowserSignInTabs();
    const first = tabs.hold({ profileId: 'p', targetId: 't', instanceId: 's1' }, 'https://auth.example.test/a');
    const second = tabs.hold({ profileId: 'p', targetId: 't', instanceId: 's1' }, 'https://auth.example.test/a');
    first.noteAddress('http://127.0.0.1:5555/callback?state=x');
    first.release();
    first.release();
    expect(tabs.classify({ profileId: 'p', targetId: 't', origin: 'https://elsewhere.test' })).not.toBeNull();
    second.release();
    expect(tabs.classify({ profileId: 'p', targetId: 't', origin: 'https://auth.example.test', instanceId: 's1' })).toBeNull();
    const third = tabs.hold({ profileId: 'p', targetId: 't', instanceId: 's1' }, 'http://127.0.0.1:5555/callback');
    expect(tabs.classify({ profileId: 'q', targetId: 'u', origin: 'http://127.0.0.1:5555', instanceId: 's1' })).toBeNull();
    third.release();
  });
});
