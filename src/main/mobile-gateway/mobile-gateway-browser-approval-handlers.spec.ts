import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserApproveRequestPayloadSchema } from '@contracts/schemas/browser';
import type { BrowserActionClass, BrowserApprovalRequest, BrowserGrantMode } from '@contracts/types/browser';
import type { MobilePromptDto } from '../../shared/types/mobile-gateway.types';

const service = vi.hoisted(() => ({
  listApprovalRequests: vi.fn(),
  approveRequest: vi.fn(),
  denyRequest: vi.fn(),
  getApprovalRequest: vi.fn(),
  secretRecoveryCompletion: vi.fn(),
}));
const admitAutomatedWrite = vi.hoisted(() => vi.fn(() => ({ kind: 'admitted', admissionId: 'admission' })));

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock('../browser-gateway/browser-gateway-service', () => ({ getBrowserGatewayService: () => service }));
vi.mock('../remote-node/remote-node-roster-service', () => ({
  getRemoteNodeRosterService: () => ({ get: (id: string) => (id === 'node-win' ? { name: 'windows-pc', platform: 'win32' } : undefined) }),
}));
vi.mock('../session/session-admission-service', () => ({
  getSessionAdmissionService: () => ({ admitAutomatedWrite, markDelivered: vi.fn(), markFailed: vi.fn() }),
}));
vi.mock('../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { MobileGatewayBrowserApprovalHandlers, presentPhoneBrowserApproval } from './mobile-gateway-browser-approval-handlers';
import { createLiveBrowserApprovalSource } from './mobile-gateway-browser-approval-source';

const ctx = {
  node: (id: string) => (id === 'node-win' ? { name: 'windows-pc', platform: 'win32' } : undefined),
  localName: 'Studio-Mac',
  formatTime: (timestamp: number) => `at ${timestamp}`,
};

function request(overrides: Partial<BrowserApprovalRequest> = {}): BrowserApprovalRequest {
  return {
    id: 'request-1', requestId: 'request-1', instanceId: 'session-1', provider: 'claude',
    profileId: 'existing-tab:n.node-win:1:2', targetId: 'target-1', computerId: 'node-win',
    toolName: 'browser.click', action: 'click', actionClass: 'input', origin: 'https://www.example.test',
    proposedGrant: {
      mode: 'per_action', allowedOrigins: [{ scheme: 'https', hostPattern: 'www.example.test', includeSubdomains: false }],
      allowedActionClasses: ['input'], allowExternalNavigation: false, autonomous: false,
    },
    status: 'pending', createdAt: 1_000, expiresAt: 5_000, ...overrides,
  };
}

function grantRequest(mode: BrowserGrantMode, allowedActionClasses: BrowserActionClass[], actionClass = allowedActionClasses[0]) {
  return request({
    toolName: 'browser.request_grant', action: 'request_grant', actionClass,
    proposedGrant: { ...request().proposedGrant, mode, allowedActionClasses, autonomous: mode === 'autonomous' },
  });
}

/** The request in James's screenshot of 21 December 2026: "Open on your Mac / request_user_login", with no buttons. */
const signIn = request({
  toolName: 'browser.request_user_login', action: 'request_user_login', actionClass: 'credential',
  requestReason: 'Check the account balance',
  proposedGrant: { ...request().proposedGrant, allowedActionClasses: ['read'] },
});
const savedLogin = request({
  toolName: 'browser.request_credential_access', action: 'request_credential_access', actionClass: 'credential',
  proposedGrant: { ...request().proposedGrant, mode: 'session', allowedActionClasses: ['credential'] },
  credentialAccess: {
    taskScope: 'conversation:placeholder', sessionName: 'Placeholder session', reason: 'Finish the sign-in',
    origin: 'https://www.example.test', computerName: 'windows-pc', computerId: 'node-win', scope: 'placeholder-scope',
    vaultItemRef: 'placeholder-item', itemTitle: 'Example login', vaultFolder: 'AgentVault', moveIntoFolder: false,
    purposes: ['login'], permission: 'task',
  },
});
const recovery = request({
  toolName: 'browser.recover_secret_observation', action: 'recover_secret_observation', actionClass: 'credential',
  secretRecovery: {
    operationId: '00000000-0000-4000-8000-000000000001', ownerSessionId: 'session-1', nodeId: 'node-win',
    computerName: 'windows-pc', targetId: 'target-1', origins: ['https://www.example.test'], affectedTabCount: 1,
    writeGeneration: 'generation-test-only', expiresAt: 5_000,
  },
});

describe('presentPhoneBrowserApproval', () => {
  it('lets the phone answer a "sign in yourself" request, in the same words as the Mac', () => {
    const { prompt, approve } = presentPhoneBrowserApproval(signIn, ctx);
    expect(prompt).toMatchObject({
      kind: 'browser', title: 'Wait while you sign in yourself on www.example.test (windows-pc)',
      allowLabel: 'Done, carry on', denyLabel: 'Deny',
    });
    expect(prompt.message).toBe([
      'Reason: Check the account balance.', 'Computer: windows-pc.', 'Reply before: at 5000.',
      "Approving only tells the agent to carry on. It doesn't allow anything else.",
    ].join('\n'));
    // Phone apps already installed hide the buttons when they see the credential class.
    expect(prompt).not.toHaveProperty('actionClass');
    expect(approve?.grant).toEqual(signIn.proposedGrant);
  });

  it('allows a saved login for this session only, naming the login, reason and computer', () => {
    const { prompt, approve } = presentPhoneBrowserApproval(savedLogin, ctx);
    expect(prompt).toMatchObject({ title: "Sign in to www.example.test with 'Example login' (windows-pc)", allowLabel: 'Allow for this session' });
    expect(prompt.message).toContain('Reason: Finish the sign-in.');
    expect(prompt.message).toContain('Lasts: Until this session ends.');
    expect(prompt).not.toHaveProperty('actionClass');
    expect(approve?.credentialAccess).toEqual({ permission: 'task' });
  });

  it('allows one vault field for this session only, naming the website, item, field and box', () => {
    const { prompt, approve } = presentPhoneBrowserApproval(request({
      ...savedLogin,
      credentialAccess: {
        ...savedLogin.credentialAccess!, itemTitle: 'Example portal', purposes: ['secret_fill'],
        secretField: { name: 'Portal recovery phrase', selector: '#userIdentificationAnswer' },
      },
    }), ctx);
    expect(prompt).toMatchObject({
      title: "Fill in 'Portal recovery phrase' from 'Example portal' on https://www.example.test (windows-pc)",
      allowLabel: 'Allow for this session', denyLabel: 'Deny',
    });
    for (const line of [
      'Computer: windows-pc.', 'Vault item: Example portal.',
      'Vault field: Portal recovery phrase.', 'Goes into: #userIdentificationAnswer.', '8 hours at most.',
    ]) expect(prompt.message).toContain(line);
    expect(approve?.credentialAccess).toEqual({ permission: 'task' });
  });

  it('allows one browser access recovery with the unchanged proposal, and states the risk', () => {
    const { prompt, approve } = presentPhoneBrowserApproval(recovery, ctx);
    expect(prompt).toMatchObject({ allowLabel: 'Recover access', denyLabel: 'Keep protected' });
    expect(prompt.message).toContain('Risk: ');
    expect(approve).toMatchObject({ secretRecovery: { permission: 'operation' }, grant: recovery.proposedGrant });
  });

  it('allows one device sign-in with the unchanged proposal', () => {
    const device = request({
      toolName: 'browser.fill_device_login', action: 'fill_device_login', actionClass: 'credential', origin: 'https://github.com',
      deviceLogin: { origin: 'https://github.com', expectedIdentity: 'placeholder-account', nativeComputerName: 'Studio-Mac',
        nativeProfileId: 'default', browserComputerName: 'windows-pc', expiresAt: 5_000 } as BrowserApprovalRequest['deviceLogin'],
    });
    const { prompt, approve } = presentPhoneBrowserApproval(device, ctx);
    expect(prompt.allowLabel).toBe('Allow this sign-in');
    expect(prompt.message).toContain('Account: placeholder-account.');
    expect(approve).toMatchObject({ deviceLogin: { permission: 'operation' }, grant: device.proposedGrant });
  });

  it.each<BrowserActionClass>(['payment', 'financial_identity', 'sensitive_identity'])('can only deny %s', (actionClass) => {
    const { prompt, approve } = presentPhoneBrowserApproval(request({ actionClass }), ctx);
    expect(prompt).toMatchObject({ actionClass, allowLabel: null, denyLabel: 'Deny' });
    expect(approve).toBeNull();
  });

  it('can only deny a wider permission that includes payments', () => {
    expect(presentPhoneBrowserApproval(grantRequest('session', ['input', 'payment']), ctx).approve).toBeNull();
  });

  it.each([
    ['per_action', ['input'], 'per_action', 'Allow this once'],
    ['session', ['input', 'read'], 'session', 'Allow for this session'],
    ['session', ['submit', 'input'], 'per_action', 'Allow this once'],
    ['session', ['destructive', 'submit'], 'per_action', 'Allow this once'],
    ['autonomous', ['input', 'read'], 'session', 'Allow for this session'],
    ['autonomous', ['submit', 'input'], 'per_action', 'Allow this once'],
  ] as const)('turns a %s request for %j into %s', (mode, classes, allowed, label) => {
    const { prompt, approve } = presentPhoneBrowserApproval(grantRequest(mode, [...classes]), ctx);
    expect(approve?.grant).toMatchObject({ mode: allowed, autonomous: false });
    expect(prompt.allowLabel).toBe(label);
  });

  it('says every website, link and folder a request reaches beyond the one in the headline', () => {
    const wide = grantRequest('session', ['input', 'file-upload']);
    wide.filePath = '/Users/placeholder/notes.txt';
    wide.proposedGrant = {
      ...wide.proposedGrant, allowExternalNavigation: true, uploadRoots: ['/Users/placeholder'],
      allowedOrigins: [...wide.proposedGrant.allowedOrigins, { scheme: 'https', hostPattern: 'other.example', includeSubdomains: true }],
    };
    const { message } = presentPhoneBrowserApproval(wide, ctx).prompt;
    expect(message).toContain('Websites covered: www.example.test, other.example and all its subdomains.');
    expect(message).toContain('Other websites: It may also follow links to any other website.');
    expect(message).toContain('File: /Users/placeholder/notes.txt.');
    expect(message).toContain('Can upload from: /Users/placeholder.');
    expect(presentPhoneBrowserApproval(request(), ctx).prompt.message).not.toMatch(/Websites covered|Other websites|File:|upload/);
  });

  it('names the Mac by its own name, because the reader is not sitting at it', () => {
    expect(presentPhoneBrowserApproval(request({ computerId: 'local' }), ctx).prompt.title).toContain('(Studio-Mac)');
  });

  it.each([signIn, savedLogin, recovery, request()])('sends a payload the gateway accepts: $toolName', (item) => {
    expect(() => BrowserApproveRequestPayloadSchema.parse(presentPhoneBrowserApproval(item, ctx).approve)).not.toThrow();
  });
});

describe('answering browser requests from the phone', () => {
  const sendInput = vi.fn(async () => undefined);
  let prompts: Map<string, MobilePromptDto>;
  let handlers: MobileGatewayBrowserApprovalHandlers;

  beforeEach(() => {
    vi.clearAllMocks();
    prompts = new Map();
    handlers = new MobileGatewayBrowserApprovalHandlers({
      getSource: () => createLiveBrowserApprovalSource(() => ({ sendInput }) as never),
      prompts: {
        syncBrowser: (next) => { prompts = new Map(next.map((prompt) => [prompt.id, prompt])); },
        get: (id) => prompts.get(id),
        clear: (id) => { prompts.delete(id); },
      },
    });
  });

  async function pending(item: BrowserApprovalRequest): Promise<void> {
    service.listApprovalRequests.mockResolvedValue({ decision: 'allowed', outcome: 'succeeded', data: [item] });
    await handlers.refresh();
  }

  async function answer(decisionAction: 'allow' | 'deny'): Promise<{ status: number; body: unknown }> {
    const req = new EventEmitter() as IncomingMessage;
    const sent = { status: 0, body: undefined as unknown };
    const res = {
      writeHead(status: number) { sent.status = status; },
      end(payload: string) { sent.body = JSON.parse(payload); },
    } as unknown as ServerResponse;
    const done = handlers.handle(req, res, ['api', 'browser-approvals', 'request-1', 'respond'], 'POST');
    req.emit('data', Buffer.from(JSON.stringify({ decisionAction })));
    req.emit('end');
    await done;
    return sent;
  }

  it('carries on after "sign in yourself" and wakes the session once', async () => {
    await pending(signIn);
    service.approveRequest.mockResolvedValue({ decision: 'allowed', outcome: 'succeeded', data: { instanceId: 'session-1' } });
    expect(await answer('allow')).toEqual({ status: 200, body: { ok: true } });
    expect(service.approveRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: 'request-1', grant: signIn.proposedGrant }));
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(prompts.size).toBe(0);
  });

  it('does not wake the session itself for a refused saved login, which has its own notice', async () => {
    await pending(savedLogin);
    service.denyRequest.mockResolvedValue({ decision: 'allowed', outcome: 'succeeded', data: savedLogin });
    expect((await answer('deny')).status).toBe(200);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('refuses to allow a payment but takes a denial', async () => {
    await pending(request({ actionClass: 'payment' }));
    await expect(answer('allow')).rejects.toThrow(/can't allow this one from your phone/);
    expect(service.approveRequest).not.toHaveBeenCalled();
    service.denyRequest.mockResolvedValue({ decision: 'allowed', outcome: 'succeeded', data: request() });
    expect((await answer('deny')).status).toBe(200);
  });

  it('keeps the request and says why in plain words when the approval did not apply', async () => {
    await pending(savedLogin);
    service.approveRequest.mockResolvedValue({ decision: 'denied', outcome: 'not_run', reason: 'computer_offline', data: null });
    await expect(answer('allow')).rejects.toThrow(/browser computer for this tab is offline/);
    expect(prompts.size).toBe(1);
  });

  it.each(['allow', 'deny'] as const)('leaves an answer already given on the Mac alone: %s', async (decision) => {
    await pending(signIn);
    service.listApprovalRequests.mockResolvedValue({ decision: 'allowed', outcome: 'succeeded', data: [] });
    await expect(answer(decision)).rejects.toThrow(/no longer waiting/);
    expect(service.approveRequest).not.toHaveBeenCalled();
    expect(service.denyRequest).not.toHaveBeenCalled();
  });
});
